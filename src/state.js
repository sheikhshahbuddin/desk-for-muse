// src/state.js
// 应用状态的默认值、合法性清洗 (sanitizeAndMergeState)、从磁盘加载 (含 .bak / .bak2 代际恢复)
// 与原子写入。由 main.js 引用 (2026-11-22 main.js 拆分 第 2 步, 函数体原样迁移)。
//
// 状态对象只有一份: initState() 加载后返回它, main.js 保存同一个引用并直接读写字段。
// 需要整体替换 (如导入备份) 时必须调用 replaceState(next), 否则 saveState 会继续写旧对象。
'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
// Clean fork: proxy/Feishu/automation/exit-monitor machinery
// removed. Legacy fields in an existing app-state.json are stripped on load
// in sanitizeAndMergeState so old installs migrate without crashing.

// Local replacement for the date formatter previously imported from the
// removed sync module: normalize a reset-time value to 'YYYY-MM-DD HH:mm:ss'.
function formatDateTime(val) {
  if (val === null || val === undefined) return '';
  const str = String(val).trim();
  if (!str) return '';
  let d = null;
  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    d = new Date(num < 1e11 ? num * 1000 : num);
  } else {
    d = new Date(str.replace(/-/g, '/'));
  }
  if (!d || isNaN(d.getTime()) || d.getFullYear() < 2000 || d.getFullYear() > 2100) return str;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 账号 id / 订阅源 id 会拼进会话分区名与磁盘路径 (Partitions/muse-<id>、sources/<id>.yaml),
// 只允许安全字符, 防止带 ..\ 的 id 越界读写或删除 (2026-11-22 审查 H2)
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const DEFAULT_HOTKEYS = {
  quick: 'CommandOrControl+Shift+Space',
  site: 'CommandOrControl+Shift+M',
  export: 'CommandOrControl+Shift+E',
  mic: 'CommandOrControl+Shift+U',
  speaker: 'CommandOrControl+Shift+O',
  metaAccount: 'CommandOrControl+Shift+N',
  lock: 'CommandOrControl+Shift+L',
};

// ---- persisted state ----------------------------------------------------
const AVATAR_COLORS = [
  '#3b82f6', '#10b981', '#f59e0b', '#ef4444',
  '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16',
  '#6366f1', '#14b8a6', '#f97316', '#d946ef',
  '#0284c7', '#16a34a', '#ea580c', '#9333ea',
];

// ---- 窗口几何安全 (Ubuntu 多账号窗口唤不回根治) --------------------------------
// 背景: 全部账号共用一份 state.window 且从不校验, 多窗口 resize/move 竞写、
// 最小化/隐藏瞬间或虚拟机分辨率变化都可能把屏幕外坐标/异常尺寸持久化,
// 之后 showMainWindow 只做 show/focus, 窗口逻辑上已显示、物理上永不可见。
// 因此: 加载时钳制 -> 落盘时过滤 -> 显示前按当前屏幕二次校验并居中兜底。
const MIN_WIN_WIDTH = 800;
const MIN_WIN_HEIGHT = 560;

function sanitizeWindowBounds(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  const w = Number(raw.width);
  const h = Number(raw.height);
  if (Number.isFinite(w)) out.width = Math.min(Math.max(Math.round(w), MIN_WIN_WIDTH), 7680);
  if (Number.isFinite(h)) out.height = Math.min(Math.max(Math.round(h), MIN_WIN_HEIGHT), 4320);
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (Number.isFinite(x) && Math.abs(x) < 20000) out.x = Math.round(x);
  if (Number.isFinite(y) && Math.abs(y) < 20000) out.y = Math.round(y);
  return out;
}

function detectDefaultLocale() {
  try {
    const sys = app.getLocale() || '';
    if (sys.toLowerCase().startsWith('zh')) return 'zh-CN';
  } catch {}
  return 'en';
}

function defaultLock() {
  return {
    enabled: false,
    hash: '',
    salt: '',
    autoLockEnabled: false,
    idleMinutes: 15,
  };
}

function defaultState() {
  return {
    window: {},
    windowByProfile: {},
    site: 'muse',
    profiles: [{
      id: 'default',
      name: 'Account 1',
      color: AVATAR_COLORS[0],
      group: 'Default',
      purpose: '',
      usagePercent: 0,
      usageText: '',
      tokenResetAt: '',
      status: 'normal',
    }],
    activeProfileId: 'default',
    accountGroups: ['Default'],
    hotkeys: { ...DEFAULT_HOTKEYS },
    theme: 'system', // 'dark' | 'light' | 'system'
    locale: 'en', // 'zh-CN' | 'en' (English first-run default)
    ui: {
      autoHideButtons: true, // 自动隐藏右上角与右下角按钮
      dockPinned: true, // 账号栏是否固定常态展开 (默认 true: 常驻展示，方便多账号切换)
      webrtcProtection: true, // 阻止 WebRTC 绕过代理泄露真实 IP (2026-11-22)
    },
    lock: defaultLock(),
  };
}
const statePath = () => path.join(app.getPath('userData'), 'app-state.json');
const stateBackupPath = () => path.join(app.getPath('userData'), 'app-state.json.bak');
const stateBackup2Path = () => path.join(app.getPath('userData'), 'app-state.json.bak2');

let isStateSafelyLoaded = false;
// 当前生效的状态对象。main.js 里的 state 变量与它是同一个对象 (引用相同),
// 因此 state.xxx 的读写两边都能看到; 只有整体替换时必须经过 replaceState。
let current = null;

const ALLOWED_STATE_KEYS = [
  'window', 'windowByProfile', 'site', 'profiles', 'activeProfileId',
  'accountGroups', 'hotkeys', 'theme', 'locale', 'ui', 'lock',
];

function sanitizeAndMergeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  // Allowlist migration (clean.2): only known keys survive, so removed-feature
  // state (proxy / Mihomo / Feishu / automation / exit-monitor, including any
  // stored secrets) can never be carried forward or resurrected from a
  // .bak/.bak2 fallback. Same sanitizer runs on primary and fallback files.
  const picked = {};
  for (const key of ALLOWED_STATE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) picked[key] = raw[key];
  }
  const merged = { ...defaultState(), ...picked };
  merged.hotkeys = { ...DEFAULT_HOTKEYS, ...(raw.hotkeys || {}) };
  delete merged.hotkeys.automation;
  merged.theme = ['dark','light','system'].includes(raw.theme) ? raw.theme : 'system';
  merged.locale = (raw.locale === 'zh-CN' || raw.locale === 'en') ? raw.locale : 'en';
  merged.ui = { ...defaultState().ui, ...(raw.ui || {}) };
  if (typeof merged.ui.dockPinned !== 'boolean') {
    merged.ui.dockPinned = false;
  }
  const rawLock = (raw && raw.lock) || {};
  merged.lock = {
    enabled: typeof rawLock.enabled === 'boolean' ? rawLock.enabled : false,
    hash: typeof rawLock.hash === 'string' ? rawLock.hash : '',
    salt: typeof rawLock.salt === 'string' ? rawLock.salt : '',
    autoLockEnabled: typeof rawLock.autoLockEnabled === 'boolean' ? rawLock.autoLockEnabled : false,
    idleMinutes: (typeof rawLock.idleMinutes === 'number' && [1, 5, 15, 30, 60].includes(rawLock.idleMinutes)) ? rawLock.idleMinutes : 15,
  };
  // 窗口几何必须钳制后再用: 历史坏值 (屏幕外/负尺寸) 不得重放进新会话
  merged.window = sanitizeWindowBounds(raw.window || {});
  const wbp = {};
  if (raw.windowByProfile && typeof raw.windowByProfile === 'object') {
    for (const [pid, b] of Object.entries(raw.windowByProfile)) {
      if (b && typeof b === 'object') wbp[pid] = sanitizeWindowBounds(b);
    }
  }
  merged.windowByProfile = wbp;
  if (!Array.isArray(merged.accountGroups) || !merged.accountGroups.some((g) => typeof g === 'string' && g.trim())) merged.accountGroups = ['Default'];
  // profiles 合法性校验 (v1.5.16, 评审 P2): 此前只补颜色, 不查 id。空/重复/
  // 非字符串 id 会让多个账号映射到同一 persist:muse-undefined 分区且不可拆分。
  // 现在过滤非法与重复 id (保留首个), 全部非法时回退默认账号。
  if (Array.isArray(merged.profiles) && merged.profiles.length > 0) {
    const seenIds = new Set();
    merged.profiles = merged.profiles
      .filter((prof) => {
        if (!prof || typeof prof.id !== 'string' || !prof.id.trim() || seenIds.has(prof.id)) return false;
        if (!SAFE_ID_RE.test(prof.id)) {
          console.warn('[State] Dropped profile with unsafe id:', JSON.stringify(prof.id).slice(0, 80));
          return false;
        }
        seenIds.add(prof.id);
        return true;
      })
      .map((prof, idx) => {
        const { proxyQueue, proxyStrategy, proxyMode, proxyCustom, ...rest } = prof;
        return {
        ...rest,
        color: prof.color || AVATAR_COLORS[idx % AVATAR_COLORS.length],
        group: typeof prof.group === 'string' && prof.group.trim() ? prof.group.trim() : ((Array.isArray(merged.accountGroups) && merged.accountGroups[0]) || 'Default'),
        purpose: typeof prof.purpose === 'string' ? prof.purpose : '',
        usagePercent: typeof prof.usagePercent === 'number' ? Math.max(0, Math.min(100, Math.round(prof.usagePercent))) : 0,
        usageText: typeof prof.usageText === 'string' ? prof.usageText : '',
        tokenResetAt: prof.tokenResetAt ? formatDateTime(prof.tokenResetAt) : '',
        status: ['normal', 'warning', 'exhausted', 'idle'].includes(prof.status) ? prof.status : 'normal',
        };
      });
  }
  if (!Array.isArray(merged.profiles) || merged.profiles.length === 0) {
    merged.profiles = [{
      id: 'default',
      name: 'Account 1',
      color: AVATAR_COLORS[0],
      group: 'Default',
      purpose: '',
      usagePercent: 0,
      usageText: '',
      tokenResetAt: '',
      status: 'normal',
    }];
  }
  // windowByProfile 只保留现存账号的条目, 防已删账号的几何记录无限堆积
  {
    const validIds = new Set(merged.profiles.map((prof) => prof.id));
    for (const pid of Object.keys(merged.windowByProfile)) {
      if (!validIds.has(pid)) delete merged.windowByProfile[pid];
    }
  }
  return merged;
}

function loadState() {
  const primaryPath = statePath();
  const backupPath = stateBackupPath();

  // 1. 优先尝试读取主状态文件
  try {
    if (fs.existsSync(primaryPath)) {
      const content = fs.readFileSync(primaryPath, 'utf8');
      if (content && content.trim()) {
        const raw = JSON.parse(content);
        const parsed = sanitizeAndMergeState(raw);
        isStateSafelyLoaded = true;
        // 成功读取且包含 profiles，维护备份
        if (parsed.profiles && parsed.profiles.length > 0) {
          // Write the SANITIZED state to .bak, never the raw file: a legacy
          // primary must not leave removed-feature secrets in the fallback.
          try { fs.writeFileSync(backupPath, JSON.stringify(parsed, null, 2), { encoding: 'utf8', mode: 0o600 }); } catch {}
        }
        return parsed;
      }
    }
  } catch (err) {
    console.warn('[State] Main app-state.json corrupted or unreadable, attempting backup recovery:', err);
  }

  // 2. 主文件损坏或空文件时，依次尝试 .bak / .bak2 代际备份恢复，绝不直接抹空账号
  for (const candidate of [backupPath, stateBackup2Path()]) {
    try {
      if (fs.existsSync(candidate)) {
        const backupContent = fs.readFileSync(candidate, 'utf8');
        if (backupContent && backupContent.trim()) {
          const rawBackup = JSON.parse(backupContent);
          const parsedBackup = sanitizeAndMergeState(rawBackup);
          console.log('[State] Successfully restored profiles and settings from backup file:', candidate);
          isStateSafelyLoaded = true;
          try { fs.writeFileSync(primaryPath, JSON.stringify(parsedBackup, null, 2), { encoding: 'utf8', mode: 0o600 }); } catch {}
          return parsedBackup;
        }
      }
    } catch (backupErr) {
      console.error('[State] Backup recovery failed for', candidate, backupErr);
    }
  }

  // 3. 首次启动主备均无时，采用默认状态
  isStateSafelyLoaded = false;
  return defaultState();
}

// 核心加固：原子写入与双备份，杜绝 0 字节截断损坏导致账号凭据与列表丢失
function saveState() {
  try {
    const filePath = statePath();
    const backupPath = stateBackupPath();
    const tmpPath = filePath + '.tmp';
    if (!current) return; // 尚未初始化时不写盘, 防止用空状态覆盖磁盘文件
    const content = JSON.stringify(current, null, 2);

    // 1. 代际轮换 (v1.5.16, 评审 P2): 旧实现每次保存后立刻用新内容覆盖 .bak,
    // 内存中的 state 一旦被写坏, 主备会一起坏。改为覆盖主文件之前, 先把磁盘上
    // 当前主文件 (最后一个可解析的已知良好版本) 轮为 .bak, 旧 .bak 轮为
    // .bak2; 当前主文件不可解析时不轮转, 防止坏内容污染备份链。
    try {
      const currentOnDisk = fs.readFileSync(filePath, 'utf8');
      const sanitizedCurrent = sanitizeAndMergeState(JSON.parse(currentOnDisk));
      try {
        if (fs.existsSync(backupPath)) {
          const sanitizedBak = sanitizeAndMergeState(JSON.parse(fs.readFileSync(backupPath, 'utf8')));
          fs.writeFileSync(stateBackup2Path(), JSON.stringify(sanitizedBak, null, 2), { encoding: 'utf8', mode: 0o600 });
        }
      } catch {}
      try { fs.writeFileSync(backupPath, JSON.stringify(sanitizedCurrent, null, 2), { encoding: 'utf8', mode: 0o600 }); } catch {}
    } catch {}

    // 2. 先安全落盘至临时文件
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });

    // 3. 原子重命名替换
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.copyFileSync(tmpPath, filePath);
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  } catch (err) {
    console.error('[State] Failed to save state atomically:', err);
  }
}

// 窗口 resize/move 等高频事件防抖版本，避免频繁磁盘 IO
let saveStateDebounceTimer = null;
function saveStateDebounced() {
  if (saveStateDebounceTimer) clearTimeout(saveStateDebounceTimer);
  saveStateDebounceTimer = setTimeout(() => {
    saveState();
  }, 300);
}

/** 启动时调用一次: 从磁盘加载 (失败则从备份恢复, 都没有则用默认值) 并设为当前状态 */
function initState() {
  current = loadState();
  return current;
}

/** 当前状态对象 */
function getState() {
  return current;
}

/** 整体替换当前状态 (导入备份等), 返回新对象; 调用方须把自己持有的引用也换成返回值 */
function replaceState(next) {
  if (!next || typeof next !== 'object') throw new Error('replaceState: invalid state');
  current = next;
  return current;
}

/** 本次启动的状态是否从磁盘文件安全读出 (决定是否允许首写覆盖) */
function wasStateSafelyLoaded() {
  return isStateSafelyLoaded;
}

module.exports = {
  SAFE_ID_RE,
  DEFAULT_HOTKEYS,
  AVATAR_COLORS,
  MIN_WIN_WIDTH,
  MIN_WIN_HEIGHT,
  sanitizeWindowBounds,
  formatDateTime,
  detectDefaultLocale,
  defaultLock,
  defaultState,
  sanitizeAndMergeState,
  statePath,
  stateBackupPath,
  stateBackup2Path,
  loadState,
  initState,
  getState,
  replaceState,
  saveState,
  saveStateDebounced,
  wasStateSafelyLoaded,
};
