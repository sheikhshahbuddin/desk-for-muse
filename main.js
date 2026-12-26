const { app, BrowserWindow, Tray, Menu, MenuItem, globalShortcut, shell, nativeImage, clipboard, session, dialog, Notification, ipcMain, powerMonitor, webContents, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
// Clean fork: Auto-Allow automation, proxy/Mihomo,
// Feishu sync, exit-IP tooling, session-cloning backup import/export and
// clipboard-dump were removed entirely. Sessions use system network defaults.
// 状态默认值、清洗、加载与原子写入 (2026-11-22 main.js 拆分 第 2 步)
const {
  SAFE_ID_RE,
  DEFAULT_HOTKEYS,
  AVATAR_COLORS,
  sanitizeWindowBounds,
  defaultLock,
  defaultState,
  sanitizeAndMergeState,
  formatDateTime,
  statePath,
  initState,
  replaceState,
  saveState,
  saveStateDebounced,
  wasStateSafelyLoaded,
} = require('./src/state');
const { createChildWindowManager } = require('./src/child-windows');
const { ensureBoundsVisible, syncWindowStateAndBounds } = require('./src/window-geometry');
const { isPortableWindowsBuild, createUpdater } = require('./src/updater');
// 链接与导航判断规则 (纯函数, 无应用状态)。preload 在 sandbox 下无法 require 本地模块, 那边仍是一份拷贝,
// 两边一致性由 npm run check:links 校验 (2026-11-22 main.js 拆分 第 1 步)
const {
  extractExternalTargetUrl,
  isInternalSiteUrl,
  isAuthOrConnectorUrl,
  isTrackingOrAdUrl,
  isMetaAccountUrl,
  isMetaAccountCenterUrl,
  isProfileScopedUrl,
} = require('./src/link-rules');


// ---- 核心加固 1 & 2: 先定身份/UserData 再拿单例锁 + 统一 UserData 目录 -------------
// 顺序要点 (v1.5.15 修正评审 P1-11): Chromium 单例锁绑定获取时刻的 userData
// 目录。旧实现先拿锁、后改 userData, 便携版初始目录与目标目录不一致时, 安装版
// 与便携版可能各持一把不同的锁双双启动, 并发写同一 app-state.json 与 partition。
// 因此 setName 与 win32 的 setPath 必须在 requestSingleInstanceLock 之前完成;
// 锁本身仍在任何文件读写与业务初始化之前获取。
app.setName('Muse');
if (process.platform === 'linux') {
  // Linux 桌面身份 (v1.5.18): Wayland 下 GNOME 按 app_id 找 <app_id>.desktop
  // 归并窗口与图标; 不显式设置时 app_id 取 app 名 'Muse', 与 muse.desktop
  // 对不上 → Dock 齿轮图标。此处按 Electron 文档显式钉死为 'muse'。
  // (X11 侧 WM_CLASS class 实测为可执行名首字母大写 'Muse', 不受此 API
  // 影响, 由 package.json 中 desktop.entry.StartupWMClass='Muse' 对齐。)
  try { app.setDesktopName('muse'); } catch {}
}
if (process.platform === 'win32') {
  const fixedUserData = path.join(app.getPath('appData'), 'Muse');
  app.setPath('userData', fixedUserData);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

const APP_ICON_PATH = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
if (process.platform === 'win32') {
  if (app.isPackaged) {
    app.setAppUserModelId('ai.muse.desktop');
  } else {
    // 开发模式下使用 process.execPath 避免 Windows Toast 点击触发裸 electron.exe
    app.setAppUserModelId(process.execPath);
  }

  // 修复便携版或旧版本在开始菜单残留的死链快捷方式（指向已删除的 Temp 目录），防止任务栏图标回退到通用空白图标
  try {
    const startMenuLnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Muse.lnk');
    if (fs.existsSync(startMenuLnk)) {
      const lnk = shell.readShortcutLink(startMenuLnk);
      if (lnk && lnk.target && !fs.existsSync(lnk.target)) {
        const realExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
        if (realExe && fs.existsSync(realExe)) {
          shell.writeShortcutLink(startMenuLnk, 'update', {
            target: realExe,
            icon: realExe,
            iconIndex: 0,
            appUserModelId: 'ai.muse.desktop',
          });
        } else {
          fs.unlinkSync(startMenuLnk);
        }
      }
    }
  } catch (err) {
    // 忽略快捷方式容错异常
  }
}

const SITES = {
  muse: { name: 'Muse', url: 'https://muse.ai' },
  meta: { name: 'Meta AI', url: 'https://www.meta.ai/' },
};
// Global hotkeys, all user-remappable via the tray menu's "Customize hotkeys…".
const HOTKEY_LABELS = {
  en: {
    quick: 'Quick chat popup',
    site: 'Switch Muse / Meta AI',
    export: 'Export this chat',
    mic: 'Mute / unmute microphone',
    speaker: 'Mute / unmute app sound',
    metaAccount: 'Next account (Switch)',
    lock: 'Lock screen (Require password)',
  },
  'zh-CN': {
    quick: '快捷会话窗口 (Quick chat)',
    site: '切换 Muse / Meta AI',
    export: '导出当前会话记录',
    mic: '麦克风静音 / 开关',
    speaker: '应用声音静音 / 开关',
    metaAccount: '切换下一个账号',
    lock: '锁定屏幕 (需要密码解锁)',
  },
};

const I18N_MAIN = {
  en: {
    openMuse: 'Open Muse',
    quickChat: (hk) => `Quick chat  (${hk})`,
    switchTo: (name, hk) => `Switch to ${name}  (${hk})`,
    metaAccounts: 'Accounts',
    multiAccounts: 'Accounts',
    nextMetaAccount: (hk) => `Next account  (${hk})`,
    nextAccount: (hk) => `Next account  (${hk})`,
    addMetaAccount: 'Add account…',
    addAccount: 'Add account…',
    settingsKeybinds: 'Settings & Keybinds…',
    openAccountHub: '⊞ Open Account Hub (Grid View)…',
    sessionTools: 'Session & Media Tools',
    preferencesMenu: 'Preferences & Settings',
    profileMenu: (name) => `Profile: ${name}`,
    addProfile: 'Add profile…',
    signOutFrom: (site) => `Sign out of ${site}…`,
    exportChat: (hk) => `Export this chat as file…  (${hk})`,
    muteMic: (hk) => `Mute / unmute microphone  (${hk})`,
    muteSpeaker: (hk) => `Mute / unmute app sound  (${hk})`,
    customizeHotkeys: 'Customize hotkeys & settings…',
    openDataDir: 'Open local data folder (%APPDATA%\\Muse)…',
    resetGoogleSession: 'Reset Google Sign-in & Security Cache…',
    appearance: (cur) => `Appearance: ${cur}`,
    darkMode: 'Dark mode 🌙',
    lightMode: 'Light mode ☀️',
    systemMode: 'Follow system 💻',
    language: 'Language / 界面语言',
    langEn: 'English (US)',
    langZh: '简体中文 (Chinese)',
    autoHideButtons: 'Auto-hide floating buttons (Top-Right / Bottom-Right)',
    runOnStartup: 'Run on startup',
    checkUpdates: 'Check for updates',
    restartInstall: 'Restart and install update',
    quitMuse: 'Quit Muse',
    saveLinkAs: 'Save link as…',
    copyLinkAddress: 'Copy link address',
    saveImageAs: 'Save image as…',
    copyImageAddress: 'Copy image address',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    downloadComplete: 'Download complete',
    downloadSaved: 'saved. Click to open the folder.',
    downloadFailed: 'Download failed',
  },
  'zh-CN': {
    openMuse: '打开 Muse 主窗口',
    quickChat: (hk) => `快捷会话窗口  (${hk})`,
    switchTo: (name, hk) => `切换至 ${name}  (${hk})`,
    metaAccounts: '多账号管理',
    multiAccounts: '多账号管理',
    nextMetaAccount: (hk) => `下一个账号  (${hk})`,
    nextAccount: (hk) => `下一个账号  (${hk})`,
    addMetaAccount: '添加新账号…',
    addAccount: '添加新账号…',
    settingsKeybinds: '自动化与快捷键设置…',
    openAccountHub: '⊞ 打开账号总览看板 (九宫格全景)…',
    sessionTools: '会话与多媒体工具',
    preferencesMenu: '偏好与系统设置',
    profileMenu: (name) => `当前账号: ${name}`,
    addProfile: '添加新账号…',
    signOutFrom: (site) => `退出 ${site} 登录…`,
    exportChat: (hk) => `导出当前会话记录…  (${hk})`,
    muteMic: (hk) => `麦克风静音 / 开关  (${hk})`,
    muteSpeaker: (hk) => `应用声音静音 / 开关  (${hk})`,
    customizeHotkeys: '全局快捷键与高级偏好设置…',
    openDataDir: '打开本地数据与配置目录 (%APPDATA%\\Muse)…',
    resetGoogleSession: '重置 Google 登录与风控缓存…',
    appearance: (cur) => `主题外观: ${cur}`,
    darkMode: '深色模式 🌙',
    lightMode: '浅色模式 ☀️',
    systemMode: '跟随系统 💻',
    language: 'Language / 界面语言',
    langEn: 'English (US)',
    langZh: '简体中文 (Chinese)',
    autoHideButtons: '自动隐藏悬浮按钮 (右上/右下角)',
    runOnStartup: '开机自动启动',
    checkUpdates: '检查版本更新',
    restartInstall: '重启并安装更新',
    quitMuse: '彻底退出 Muse',
    saveLinkAs: '链接另存为…',
    copyLinkAddress: '复制链接地址',
    saveImageAs: '图片另存为…',
    copyImageAddress: '复制图片地址',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    downloadComplete: '下载完成',
    downloadSaved: '已保存，点击查看文件。',
    downloadFailed: '下载失败',
  },
};
const HOTKEY_ACTIONS = {
  quick: () => toggleQuickWindow(),
  site: () => toggleSite(),
  export: () => exportChat(),
  mic: () => toggleMic(),
  speaker: () => toggleSpeaker(),
  metaAccount: () => nextAccount(),
  lock: () => lockScreen(),
};

let mainWindow = null;
let quickWindow = null;
let tray = null;

// Clean fork (clean.2): Chromium defaults restored. The upstream forced
// GPU rasterization/zero-copy, disabled QUIC, disabled PostQuantumKeyAgreement
// + EncryptedClientHello, hid AutomationControlled and pinned ssl-version-min.
// All removed: supported defaults only, no identity/network overrides.
// (WebRTC IP handling policy below is kept: it restricts, not impersonates.)
//
// Truthful Linux user agent: real platform + real bundled Chromium version,
// no Windows/Firefox impersonation, no Electron token.
const APP_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
app.userAgentFallback = APP_UA;

// 安全 (v1.5.14): 已删除 ignore-certificate-errors 开关与 certificate-error
// 无条件放行回调。旧实现等于对所有域名废掉 TLS 校验, 承载 OAuth 登录与多账号
// 会话的客户端一旦走被劫持的代理/Wi-Fi 即可被中间人窃取全部 Cookie。
// 本地代理的证书问题应在系统信任库层面解决, 不在应用内全局关检。


function hashPassword(password, salt) {
  if (!salt) {
    salt = crypto.randomBytes(16).toString('hex');
  }
  const derivedKey = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return {
    hash: derivedKey.toString('hex'),
    salt: salt,
  };
}

function verifyPassword(password, salt, storedHash) {
  if (!password || !salt || !storedHash) return false;
  try {
    const derivedKey = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    const storedBuf = Buffer.from(storedHash, 'hex');
    if (derivedKey.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derivedKey, storedBuf);
  } catch {
    return false;
  }
}


// state 与 src/state.js 持有的是同一个对象; 整体替换必须用 replaceState
let state = initState();
// 一次性迁移 (v1.5.18): 站点选择会随 app-state.json 跨版本保留, 旧版本里切到
// Meta AI 的用户升级后每次启动仍直达 meta.ai, 而 Muse AI 的登录地址只有
// https://muse.ai 。首次运行本版时把站点强制扳回 muse; 落盘交给下方既有的
// 守卫首写 (仅安全加载时), 状态损坏时不覆盖现场、下一启动重试迁移。迁移标记
// 置位后不再干预, 用户之后主动切换站点的选择照常保存。
if (state.siteResetV1518 !== true) {
  state.site = 'muse';
  state.siteResetV1518 = true;
}
const { nativeTheme } = require('electron');
try {
  nativeTheme.themeSource = state.theme || 'system';
} catch {}
if (!state.profiles.some((p) => p.id === state.activeProfileId)) {
  state.activeProfileId = state.profiles[0].id;
}


// 仅在明确安全加载或全新初始安装时执行首写，避免覆盖损坏现场
if (wasStateSafelyLoaded() || !fs.existsSync(statePath())) {
  saveState();
}

const activeProfile = () => state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0];
const partitionFor = (profileId) => `persist:muse-${profileId}`;
const currentSite = () => SITES[state.site] || SITES.muse;

// ---- 核心加固 4 & 5: Session Cookie 强持久化与安全刷盘 -----------------------
let sessionFlushTimer = null;

function setupSessionPersistence(profileId) {
  if (!profileId) return;
  // 建立定时安全刷盘：每 5 分钟将持久分区的会话与认证 Cookie 落盘至 SQLite 存储
  // 严禁监听 cookies.on('changed') 篡改临时会话 Cookie 或 CSRF 令牌，避免破坏 OAuth 握手与被服务端踢出
  if (!sessionFlushTimer) {
    sessionFlushTimer = setInterval(() => {
      flushAllSessions().catch(() => {});
    }, 5 * 60 * 1000);
  }
}

async function flushAllSessions() {
  try {
    const promises = [];
    if (state && Array.isArray(state.profiles)) {
      for (const p of state.profiles) {
        try {
          const ses = session.fromPartition(partitionFor(p.id));
          if (ses && ses.cookies && typeof ses.cookies.flushStore === 'function') {
            promises.push(ses.cookies.flushStore().catch(() => {}));
          }
        } catch {}
      }
    }
    if (session.defaultSession && typeof session.defaultSession.cookies.flushStore === 'function') {
      promises.push(session.defaultSession.cookies.flushStore().catch(() => {}));
    }
    // 总超时兜底 (v1.5.15, 评审 P1-8): 任一分区存储层卡住时 Promise.all 永不
    // settle, before-quit 的 await 会让应用永远退不出 (只能强杀, 反而绕过刷盘)。
    await Promise.race([
      Promise.all(promises),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    console.log('[SessionFlush] All session cookies successfully flushed to disk.');
  } catch (err) {
    console.warn('[SessionFlush] Error flushing session cookies:', err);
  }
}

function notify(title, body, onClick) {
  try {
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    const n = new Notification({
      title,
      body,
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
    });
    if (onClick) {
      n.on('click', () => {
        try {
          showMainWindow();
          onClick();
        } catch (err) {
          console.error('[Notify] click callback error:', err);
        }
      });
    }
    n.show();
  } catch (err) {
    console.error('[Notify] show notification error:', err);
  }
}

// ---- windows ------------------------------------------------------------
const webPrefs = () => ({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  preload: path.join(__dirname, 'preload-chat-export.js'),
  partition: partitionFor(state.activeProfileId),
});

function attachZoomShortcuts(win) {
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if ((input.key === 'q' || input.key === 'Q') && (input.control || input.meta) && !input.alt) {
      e.preventDefault();
      app.quitting = true;
      app.quit();
      return;
    }
    if (!(input.control && !input.meta && !input.alt)) return;
    const z = win.webContents.getZoomFactor();
    if (input.key === '=' || input.key === '+') {
      win.webContents.setZoomFactor(Math.min(2.0, +(z + 0.1).toFixed(2)));
      e.preventDefault();
    } else if (input.key === '-') {
      win.webContents.setZoomFactor(Math.max(0.5, +(z - 0.1).toFixed(2)));
      e.preventDefault();
    } else if (input.key === '0') {
      win.webContents.setZoomFactor(1.0);
      e.preventDefault();
    }
  });
}


// ---- 账号子窗口 (授权弹窗登记、账号页面窗口) -----------------------------------
// 实现在 src/child-windows.js (2026-11-22 main.js 拆分 第 3 步)。这里注入 main.js 才有的
// 装饰函数; 它们都是函数声明 (已提升), 且只在窗口真正创建时才被调用。
const childWindows = createChildWindowManager({
  getProfileName: (profileId) => {
    const prof = (state.profiles || []).find((p) => p.id === profileId);
    return prof && prof.name ? prof.name : '';
  },
  iconPath: APP_ICON_PATH,
  userAgent: APP_UA,
  decorateWindow: (win, profileId) => {
    attachZoomShortcuts(win);
    attachContextMenu(win);
    setupExternalLinkHandler(win, profileId);
  },
});
const {
  childWindowsByProfile,
  trackChildWindow,
  setChildWindowsVisible,
  closeChildWindows,
  openProfileScopedWindow,
  openUrlForProfile,
} = childWindows;

// ---- 便携版自动更新 -----------------------------------------------------------
// 实现在 src/updater.js (2026-11-22 main.js 拆分 第 6 步)。notify / buildTrayMenu 是函数声明 (已提升)。
const { checkForUpdates, installUpdateAndRestart, setupAutoUpdate, isUpdateDownloaded } = createUpdater({
  notify,
  buildTrayMenu,
});

// ---- WebRTC 真实 IP 泄露防护 (2026-11-22) ------------------------------------------
// 账号会话只为 http/https 设置了代理, WebRTC 走 UDP 会绕过代理直连, 网页一段脚本就能拿到
// 真实公网 IP, 所有账号拿到的都是同一个, 足以把它们关联起来。disable_non_proxied_udp 让
// WebRTC 只能经代理走 TCP。可能影响依赖 WebRTC 的语音/视频通话, 因此可在设置里关闭。
const WEBRTC_SAFE_POLICY = 'disable_non_proxied_udp';
const currentWebRTCPolicy = () => (state.ui && state.ui.webrtcProtection === false ? 'default' : WEBRTC_SAFE_POLICY);
function applyWebRTCPolicy(wc) {
  try {
    if (wc && !wc.isDestroyed() && typeof wc.setWebRTCIPHandlingPolicy === 'function') {
      wc.setWebRTCIPHandlingPolicy(currentWebRTCPolicy());
    }
  } catch (err) {
    console.warn('[WebRTC] Failed to set IP handling policy:', err);
  }
}
// 覆盖所有渲染进程: 账号主窗口、快捷窗口、授权弹窗、账号页面窗口; 在页面加载前生效
app.on('web-contents-created', (_e, wc) => applyWebRTCPolicy(wc));

// 根据发起请求的 webContents 反查所属账号 (主窗口 / 快捷窗口 / 子弹窗)
function findProfileForWebContents(wc) {
  if (!wc) return null;
  const same = (w) => w && !w.isDestroyed() && (w.webContents === wc || w.webContents.id === wc.id);
  for (const [pid, w] of profileWindows) if (same(w)) return { profileId: pid, win: w };
  if (same(quickWindow)) return { profileId: quickWindowProfileId, win: quickWindow };
  return childWindows.findChildOwner(wc);
}

// 取消主框架跳转后的白屏自愈 (2026-11-22)。只在页面确实没有任何可见内容时才重新加载, 避免误伤。
const BLANK_PAGE_PROBE = `(() => {
  const body = document.body;
  if (!body) return true;
  const ours = (el) => /^(acct-|muse-)/.test(el.id || '') || el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'LINK';
  for (const el of body.children) {
    if (ours(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 50 && r.height > 50 && (el.innerText || '').trim().length > 0) return false;
  }
  return true;
})()`;
const blankRecoveryAt = new WeakMap(); // webContents -> 上次自愈时间, 防止反复重载
function scheduleBlankPageRecovery(win) {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  setTimeout(async () => {
    if (win.isDestroyed() || wc.isDestroyed() || wc.isLoading()) return;
    try {
      const blank = await wc.executeJavaScript(BLANK_PAGE_PROBE, true);
      const last = blankRecoveryAt.get(wc) || 0;
      if (blank && Date.now() - last > 30 * 1000) {
        blankRecoveryAt.set(wc, Date.now());
        const cur = wc.getURL();
        // 停在跳转中转页 (如 l.meta.ai/?u=...) 上时, 重新加载会再跳一次、再打开一次浏览器:
        // 改为返回上一页; 没有上一页就回到站点首页
        if (extractExternalTargetUrl(cur) || !isInternalSiteUrl(cur)) {
          const hist = wc.navigationHistory;
          const canBack = hist && typeof hist.canGoBack === 'function' ? hist.canGoBack() : (wc.canGoBack && wc.canGoBack());
          console.warn('[ExternalLink] Page went blank on a redirect page, going back:', cur);
          if (canBack) { if (hist && hist.goBack) hist.goBack(); else wc.goBack(); }
          else wc.loadURL(currentSite().url);
        } else {
          console.warn('[ExternalLink] Page went blank after a cancelled navigation, reloading:', cur);
          wc.reload();
        }
      }
    } catch (err) {
      console.warn('[ExternalLink] Blank-page check failed:', err && err.message);
    }
  }, 1500);
}

function setupExternalLinkHandler(win, profileId) {
  if (!win || win.isDestroyed()) return;

  // 1. 拦截 window.open() 或带 target="_blank" 的链接
  win.webContents.setWindowOpenHandler((details) => {
    const { url } = details;

    // 严禁向外部默认浏览器打开第三方统计、埋点与广告追踪链接
    if (isTrackingOrAdUrl(url)) {
      return { action: 'deny' };
    }

    // 允许身份验证、连接器弹窗（如 Google 登录、OAuth 授权弹窗）或空白占位弹窗在应用内完成
    const isAuth = isAuthOrConnectorUrl(url);
    const isBlank = url === 'about:blank' || url === '' || url.startsWith('about:');

    if (isAuth || isBlank) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          // 授权/连接器弹窗多为第三方页面 (Google/GitHub 等): 不再继承聊天页的
          // preload-chat-export.js (注入 UI、链接拦截、IPC 通道), 改用空的最小 preload。
          // session 仍自动继承打开者 (当前账号), 授权结果照常写回本账号。
          webPreferences: {
            preload: path.join(__dirname, 'preload-popup.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }

    // Meta 账户中心等账号页面: 在应用内用当前账号的 session 打开独立窗口
    if (isMetaAccountUrl(url) && !extractExternalTargetUrl(url)) {
      openProfileScopedWindow(win, profileId, url);
      return { action: 'deny' };
    }

    // 关键守卫：内部站点常规基础功能路由（如左侧栏的聊天 /chat、会话切换 /c/、设置等），绝不向外打开浏览器
    if (isInternalSiteUrl(url)) {
      try {
        // 此前只比较 pathname, 且 "/" 直接忽略: 指向首页、或同一路径不同参数 (如 /settings?tab=xx) 的链接
        // 点击后毫无反应。现在按完整地址 (忽略 #hash) 比较, 只要目标不同就在当前窗口跳转。
        const strip = (u) => String(u || '').split('#')[0].replace(/\/$/, '');
        const curUrl = win.webContents.getURL() || '';
        if (strip(url) !== strip(curUrl)) {
          win.loadURL(url);
        }
      } catch {}
      return { action: 'deny' };
    }

    // 站内分享/文档/附件等链接: 用当前账号的登录态在应用内打开, 而不是没有登录态的系统浏览器
    if (isProfileScopedUrl(url)) {
      openUrlForProfile(win, profileId, url);
      return { action: 'deny' };
    }

    // 所有外部链接及独立文档/分享链接（如聊天内分享链接、文档、GitHub 仓库等）：
    // 统一交由系统默认浏览器打开，绝不无响应丢弃或弹空白无头窗口
    const extracted = extractExternalTargetUrl(url);
    const finalExternalUrl = (extracted || url).trim().replace(/[，。；、？！）》」"',;!]+$/, '');

    if (finalExternalUrl && (finalExternalUrl.startsWith('http://') || finalExternalUrl.startsWith('https://') || finalExternalUrl.startsWith('mailto:'))) {
      console.log('[ExternalLink window.open] Opening external URL in default browser:', finalExternalUrl);
      shell.openExternal(finalExternalUrl).catch((err) => {
        console.warn('[ExternalLink] Failed to open external URL:', finalExternalUrl, err);
      });
      return { action: 'deny' };
    }

    return { action: 'deny' };
  });

  // 监听创建子窗口：支持快捷缩放，并在 Google 认证页面智能注入指引横幅及操作拦截
  win.webContents.on('did-create-window', (childWin) => {
    try {
      if (childWin && !childWin.isDestroyed()) {
        trackChildWindow(profileId, childWin);
        attachZoomShortcuts(childWin);

        // 使用干净标准的原生 Chrome UA，消除指纹特征冲突
        childWin.webContents.setUserAgent(APP_UA);

        const checkAndInjectGoogleBanner = (targetUrl) => {
          if (!childWin || childWin.isDestroyed()) return;
          const urlStr = String(targetUrl || '');
          if (urlStr.includes('accounts.google.com') || urlStr.includes('myaccount.google.com')) {
            childWin.webContents.executeJavaScript(getGoogleAuthBannerScript(state.locale || 'en')).catch(() => {});
          }
        };

        childWin.webContents.on('did-navigate', (event, navUrl) => checkAndInjectGoogleBanner(navUrl));
        childWin.webContents.on('did-navigate-in-page', (event, navUrl) => checkAndInjectGoogleBanner(navUrl));
        childWin.webContents.on('dom-ready', () => checkAndInjectGoogleBanner(childWin.webContents.getURL()));
        checkAndInjectGoogleBanner(childWin.webContents.getURL());

        // 拦截横幅操作链接
        childWin.webContents.on('will-navigate', async (e, navUrl) => {
          if (navUrl.startsWith('muse-action://open-browser')) {
            e.preventDefault();
            shell.openExternal('https://muse.ai');
            return;
          }
          if (navUrl.startsWith('muse-action://clear-google-cache')) {
            e.preventDefault();
            const ses = childWin.webContents.session;
            await clearGoogleAuthSession(ses);
            childWin.webContents.reload();
            return;
          }
        });
      }
    } catch (e) {
      console.warn('[Window] Failed to setup child window:', e);
    }
  });

  // 2. 拦截在主窗口内的普通超链接跳转（如 <a href="...">）及 302 重定向，防止主聊天窗口被覆盖或因阻止导航挂起黑屏
  const handleNavigation = (event, url, isInPlace, isMainFrame, isRedirect = false) => {
    // 关键守卫：严格忽略子框架 (iframe/subframe) 的所有导航与 302 重定向！
    // 页面内的第三方统计埋点（Snapchat Pixel, DoubleClick, Facebook Pixel 等）及后台嵌入 iframe 频繁重定向，
    // 若拦截子框架会导致 Blink Mojo 报错并误唤起外部系统浏览器打开后台资源。
    if (isMainFrame === false || (event && event.isMainFrame === false)) {
      return;
    }
    // 忽略第三方统计埋点与广告跟踪 URL
    if (isTrackingOrAdUrl(url)) {
      return;
    }
    // 允许身份验证流程导航
    if (isAuthOrConnectorUrl(url)) {
      return;
    }
    // 主聊天窗口内直接跳转到 Meta 账户中心: 不覆盖聊天页, 改为弹出当前账号的独立窗口。
    // 若当前窗口本身已在 meta.com 页面内 (即账户窗口自身的站内跳转), 正常放行。
    // 服务端 302 重定向 (登录/切号链路) 一律不改道, 保持原有行为
    if (!isRedirect && isMetaAccountCenterUrl(url) && !extractExternalTargetUrl(url)) {
      let curIsMeta = false;
      try { curIsMeta = isMetaAccountUrl(win.webContents.getURL()); } catch {}
      if (!curIsMeta) {
        event.preventDefault();
        openProfileScopedWindow(win, profileId, url);
      }
      return;
    }
    // 内部站点链接：主框架正常导航
    if (isInternalSiteUrl(url)) {
      return;
    }

    // 站内分享/文档/附件等: 不覆盖主聊天窗口, 也不交给没有登录态的系统浏览器, 改为当前账号窗口打开
    if (!isRedirect && isProfileScopedUrl(url)) {
      event.preventDefault();
      openUrlForProfile(win, profileId, url);
      return;
    }

    // 主框架点击的真正外部网络链接 (如 https://ulife.vip/):
    // 阻止应用内导航并由系统默认浏览器打开，绝不覆盖主聊天窗口
    event.preventDefault();
    const extracted = extractExternalTargetUrl(url);
    const finalExternalUrl = (extracted || url).trim().replace(/[，。；、？！）》」"',;!]+$/, '');

    if (finalExternalUrl && (finalExternalUrl.startsWith('http://') || finalExternalUrl.startsWith('https://') || finalExternalUrl.startsWith('mailto:'))) {
      console.log('[ExternalLink Navigation] Opening in default browser:', finalExternalUrl);
      shell.openExternal(finalExternalUrl).catch((err) => {
        console.warn('[ExternalLink] Failed to open external URL on nav:', finalExternalUrl, err);
      });
    }
    // 兜底 (2026-11-22): 页面整体跳转被中途取消时, 网站可能已开始卸载页面, 窗口只剩空白和账号栏。
    // 1.5 秒后检查页面上除本应用注入的元素外是否还有可见内容, 没有就重新加载当前页面。
    scheduleBlankPageRecovery(win);
  };

  win.webContents.on('will-navigate', (ev, url, isInPlace, isMainFrame) => handleNavigation(ev, url, isInPlace, isMainFrame, false));
  win.webContents.on('will-redirect', (ev, url, isInPlace, isMainFrame) => handleNavigation(ev, url, isInPlace, isMainFrame, true));
}


// ---- Google OAuth / Connector Session Reset & Helper ------------------------
async function clearGoogleAuthSession(targetSession) {
  const ses = targetSession || session.fromPartition(partitionFor(state.activeProfileId));
  try {
    const cookies = await ses.cookies.get({});
    for (const cookie of cookies) {
      if (cookie.domain && (cookie.domain.includes('google.com') || cookie.domain.includes('googleapis.com'))) {
        const protocol = cookie.secure ? 'https' : 'http';
        const host = cookie.domain.replace(/^\./, '');
        const cookieUrl = `${protocol}://${host}${cookie.path || '/'}`;
        await ses.cookies.remove(cookieUrl, cookie.name);
      }
    }
    await ses.clearStorageData({
      origins: [
        'https://accounts.google.com',
        'https://myaccount.google.com',
        'https://oauth2.googleapis.com',
      ],
      storages: ['cookies', 'localstorage', 'sessionstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage'],
    });
    console.log('[GoogleAuth] Google session cache successfully cleared.');
    return true;
  } catch (err) {
    console.error('[GoogleAuth] Failed to clear Google cache:', err);
    return false;
  }
}

function getGoogleAuthBannerScript(locale) {
  const isZh = locale === 'zh-CN';
  const title = isZh ? 'Google 账号连接与安全引导' : 'Google Account Connection & Security Guide';
  const tip = isZh
    ? 'Google 官方安全机制（RFC 8252）全面禁止在任何桌面客户端内嵌窗口中输入密码登录。'
    : 'Google security policy (RFC 8252) strictly blocks sign-in within embedded desktop windows.';
  const recommendation = isZh
    ? '官方推荐方案：在系统默认浏览器中登录 muse.ai 绑定 Google 账号，绑定后在客户端按 F5 刷新即可直接同步生效！'
    : 'Official Recommendation: Log in to muse.ai in your default browser to connect your Google account, then press F5 in Muse to sync!';
  const btnOpenBrowser = isZh ? '在默认浏览器打开 muse.ai' : 'Open muse.ai in Default Browser';
  const btnClearCache = isZh ? '重置 Google 登录缓存' : 'Reset Google Cache';
  const btnClose = isZh ? '关闭弹窗' : 'Close';

  return `(() => {
    if (document.getElementById('google-auth-guide')) return;
    const banner = document.createElement('div');
    banner.id = 'google-auth-guide';
    banner.innerHTML = \`
      <div style="display:flex;align-items:flex-start;gap:12px;max-width:980px;margin:0 auto;">
        <div style="font-size:20px;line-height:1;margin-top:2px;">⚠️</div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:600;font-size:13px;color:#f3f4f6;margin-bottom:3px;display:flex;align-items:center;gap:6px;">
            <span>\${${JSON.stringify(title)}}</span>
            <span style="font-size:10px;background:#374151;color:#9ca3af;padding:1px 6px;border-radius:4px;font-weight:normal;">RFC 8252 标准</span>
          </div>
          <div style="font-size:12px;color:#d1d5db;line-height:1.45;margin-bottom:4px;">
            \${${JSON.stringify(tip)}}
          </div>
          <div style="font-size:12px;color:#93c5fd;line-height:1.45;margin-bottom:8px;font-weight:500;">
            \${${JSON.stringify(recommendation)}}
          </div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
            <a href="muse-action://open-browser" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:5px 12px;border-radius:6px;font-size:12px;font-weight:500;display:inline-flex;align-items:center;gap:4px;box-shadow:0 1px 2px rgba(0,0,0,0.2);">
              <span>🌐</span> \${${JSON.stringify(btnOpenBrowser)}}
            </a>
            <a href="muse-action://clear-google-cache" style="background:#374151;color:#e5e7eb;text-decoration:none;padding:5px 12px;border-radius:6px;font-size:12px;border:1px solid #4b5563;display:inline-flex;align-items:center;gap:4px;">
              <span>🧹</span> \${${JSON.stringify(btnClearCache)}}
            </a>
            <button onclick="window.close()" style="background:transparent;color:#9ca3af;border:none;padding:5px 8px;font-size:12px;cursor:pointer;text-decoration:underline;">
              \${${JSON.stringify(btnClose)}}
            </button>
          </div>
        </div>
      </div>
    \`;
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;background:#18181b;color:#f3f4f6;padding:12px 16px;border-bottom:1px solid #3f3f46;box-shadow:0 4px 16px rgba(0,0,0,0.5);z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-sizing:border-box;';
    
    const mountBanner = () => {
      if (document.body && !document.getElementById('google-auth-guide')) {
        document.body.prepend(banner);
        document.body.style.paddingTop = '110px';
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountBanner);
    } else {
      mountBanner();
    }
  })();`;
}

async function promptResetGoogleSession() {
  const isZh = state.locale === 'zh-CN';
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: isZh ? '重置 Google 登录与风控缓存' : 'Reset Google Login Cache',
    message: isZh 
      ? '是否确认重置当前账号下的 Google 登录会话与风控缓存？'
      : 'Reset Google sign-in session and security cache for the current profile?',
    detail: isZh
      ? '此操作将清除所有 Google 域名的 Cookie 和本地存储，解除 Google 对此会话的风控锁定。'
      : 'This will clear all Google cookies and storage to unlock security flags on this session.',
    buttons: isZh ? ['立即重置', '取消'] : ['Reset Now', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });

  if (response === 0) {
    const curSes = session.fromPartition(partitionFor(state.activeProfileId));
    // 只清活动账号分区 (v1.5.17 一致性修正): defaultSession 不承载任何账号
    // 窗口, 此前顺带清它纯属无效动作, 还会误导「已重置」的判断
    await clearGoogleAuthSession(curSes);
    dialog.showMessageBox({
      type: 'info',
      title: isZh ? '重置完成' : 'Reset Completed',
      message: isZh ? 'Google 登录缓存与风控标记已成功重置。' : 'Google session cache and security flags have been successfully reset.',
      buttons: ['OK'],
    });
  }
}


// ---- 待生效导航 (v1.5.15, 评审 P1-12) ---------------------------------------
// 切站点/改代理此前对所有账号窗口无差别 loadURL/reload, 后台账号未发送的
// 输入、进行中的生成与 OAuth 流程被静默冲掉。改为: 可见窗口立即生效,
// 隐藏窗口只打脏标记, 等它下次被 show 时才真正导航/重载。
const pendingWindowNav = new Map(); // BrowserWindow -> 'site' | 'reload'

function markWindowNavPending(win, mode) {
  if (!win || win.isDestroyed()) return;
  if (mode === 'site') pendingWindowNav.set(win, 'site');
  else if (!pendingWindowNav.has(win)) pendingWindowNav.set(win, 'reload');
}

function applyPendingWindowNav(win) {
  if (!win || win.isDestroyed()) return;
  const mode = pendingWindowNav.get(win);
  if (!mode) return;
  pendingWindowNav.delete(win);
  try {
    if (mode === 'site') win.loadURL(currentSite().url);
    else win.webContents.reload();
  } catch {}
}

// ---- Multi-Window Tab Architecture (Zero-Reload Instant Switching) --------
const profileWindows = new Map(); // profileId -> BrowserWindow
const profileLastActive = new Map(); // profileId -> last shown timestamp
const rendererCrashLog = new Map(); // profileId -> [timestamps]
const MAX_RESIDENT_PROFILE_WINDOWS = 1;

// 渲染进程崩溃有界重建 (v1.5.15, 评审 P1-10): 此前 render-process-gone 零处理,
// renderer 被 OOM/GPU 崩溃杀掉后窗口对象还在、isVisible 仍为 true, 自愈永不
// 触发, 用户面对黑/白屏僵尸窗口。10 分钟内崩溃超过 3 次则停止自动重建并通知。
function handleProfileRendererGone(profileId, win, details) {
  const reason = (details && details.reason) || 'unknown';
  if (reason === 'clean-exit') return;
  console.warn(`[Renderer] profile ${profileId} renderer gone: ${reason}`);
  if (profileWindows.get(profileId) === win) profileWindows.delete(profileId);
  if (mainWindow === win) mainWindow = null;
  pendingWindowNav.delete(win);
  try { win.destroy(); } catch {}
  const now = Date.now();
  const recent = (rendererCrashLog.get(profileId) || []).filter((t) => now - t < 10 * 60 * 1000);
  recent.push(now);
  rendererCrashLog.set(profileId, recent);
  if (recent.length > 3) {
    notify('页面反复崩溃', '该账号页面短时间内多次崩溃, 已停止自动重建。请从托盘重新打开或切换账号。');
    return;
  }
  if (profileId === state.activeProfileId) {
    mainWindow = getOrCreateProfileWindow(profileId);
    showWindowSafely(mainWindow);
  }
}

// 常驻窗口 LRU 上限: 每个账号一个完整 Web 应用常驻, 账号越多内存线性增长。
// 超出上限时销毁最久未显示的隐藏窗口 (partition 在磁盘, 重建即恢复登录态)。
function enforceResidentWindowCap() {
  if (profileWindows.size <= MAX_RESIDENT_PROFILE_WINDOWS) return;
  const candidates = [...profileWindows.entries()]
    .filter(([id, w]) => id !== state.activeProfileId && w && !w.isDestroyed() && !w.isVisible())
    .sort((a, b) => (profileLastActive.get(a[0]) || 0) - (profileLastActive.get(b[0]) || 0));
  while (profileWindows.size > MAX_RESIDENT_PROFILE_WINDOWS && candidates.length) {
    const [id, w] = candidates.shift();
    profileWindows.delete(id);
    pendingWindowNav.delete(w);
    closeChildWindows(id);
    try { w.removeAllListeners('close'); w.destroy(); } catch {}
  }
}

function broadcastAccountChange() {
  const payload = {
    profiles: state.profiles,
    activeProfileId: state.activeProfileId,
    dockPinned: !!(state.ui && state.ui.dockPinned),
    accountGroups: state.accountGroups || ['Default'],
  };
  for (const win of profileWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('account:changed', payload);
    }
  }
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('account:changed', payload);
  }
}

function broadcastThemeChange() {
  const currentTheme = state.theme || 'system';
  for (const win of profileWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('theme:changed', currentTheme);
    }
  }
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('theme:changed', currentTheme);
  }
}

function broadcastUISettingsChange() {
  const currentUI = state.ui || { autoHideButtons: true };
  for (const win of profileWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('ui-settings:changed', currentUI);
    }
  }
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('ui-settings:changed', currentUI);
  }
}

function setAppTheme(theme) {
  state.theme = theme;
  try {
    nativeTheme.themeSource = theme;
  } catch {}
  saveState();
  buildTrayMenu();
  broadcastThemeChange();
}

function broadcastLocaleChange() {
  const currentLocale = state.locale || 'en';
  for (const win of profileWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('locale:changed', currentLocale);
    }
  }
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('locale:changed', currentLocale);
  }
  if (hotkeyWindow && !hotkeyWindow.isDestroyed()) {
    hotkeyWindow.webContents.send('locale:changed', currentLocale);
  }
}

function setAppLocale(locale) {
  if (locale !== 'zh-CN' && locale !== 'en') return;
  state.locale = locale;
  saveState();
  buildTrayMenu();
  broadcastLocaleChange();
}

function setUIAutoHide(enabled) {
  state.ui = { ...(state.ui || {}), autoHideButtons: !!enabled };
  saveState();
  buildTrayMenu();
  broadcastUISettingsChange();
}


function getOrCreateProfileWindow(profileId, targetBounds, wasMaximized, targetDisplay) {
  let win = profileWindows.get(profileId);
  if (win && !win.isDestroyed()) {
    if (wasMaximized !== undefined) {
      syncWindowStateAndBounds(win, targetBounds, wasMaximized, targetDisplay);
    } else if (targetBounds) {
      win.setBounds(ensureBoundsVisible(targetBounds, null, targetDisplay));
    }
    return win;
  }

  ensureSessionHandlers(profileId);

  const saved = ensureBoundsVisible(
    targetBounds || (state.windowByProfile && state.windowByProfile[profileId]) || state.window || {},
    null,
    targetDisplay
  );
  win = new BrowserWindow({
    width: saved.width || 1200,
    height: saved.height || 800,
    x: typeof saved.x === 'number' ? saved.x : undefined,
    y: typeof saved.y === 'number' ? saved.y : undefined,
    icon: APP_ICON_PATH,
    title: `${currentSite().name} (Muse desktop)`,
    autoHideMenuBar: true,
    backgroundColor: '#141414',
    show: false,
    webPreferences: {
      ...webPrefs(),
      partition: partitionFor(profileId),
    },
  });
  if (wasMaximized) {
    win.maximize();
  }
  if (process.platform !== 'darwin' && fs.existsSync(APP_ICON_PATH)) {
    win.setIcon(APP_ICON_PATH);
  }

  win.webContents.setUserAgent(APP_UA);
  win._isContentLoaded = false;
  win.webContents.on('dom-ready', () => {
    win._isContentLoaded = true;
  });
  win.loadURL(currentSite().url);
  win.webContents.on('did-finish-load', () => {
    win._failLoadRetries = 0;
    win._isContentLoaded = true;
    injectMicShim(win);
    broadcastAccountChange();
    broadcastThemeChange();
    broadcastUISettingsChange();
    broadcastLocaleChange();
  });

  // 网络错误处理：主框架加载失败时进行轻量重试并在必要时进入离线页（绝不静默弹窗扰民）
  win.webContents.on('did-fail-load', async (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // 仅在主框架（Main Frame）加载失败时触发诊断自愈，子框架/iframe/资源/第三方埋点失败绝不冲毁主界面
    if (isMainFrame === false) return;

    // 忽略 ERR_ABORTED (-3) 与 ERR_BLOCKED_BY_CSP (-30) 等无害或非致命错误
    if (errorCode === -3 || errorCode === -30) return;

    console.warn(`[Network] Main frame failed to load ${validatedURL}: [${errorCode}] ${errorDescription}`);
    if (validatedURL && validatedURL.includes('offline.html')) return;

    // 目标地址兜底：必须为内部合法站点（如 muse.ai / meta.ai），防止第三方外链或重定向劫持导致离线重试跳出客户端
    const safeTargetUrl = (validatedURL && isInternalSiteUrl(validatedURL)) ? validatedURL : currentSite().url;

    // 轻量瞬态容错重试：代理节点故障转移/网络抖动时会有毫秒级连接重置 (-100/-102/-7)
    // 自动重试 1 次 (延迟 1200ms 等待代理内核故障转移完成)，避免轻微波动直接将用户打入离线页
    win._failLoadRetries = (win._failLoadRetries || 0) + 1;
    if (win._failLoadRetries <= 1 && (errorCode === -100 || errorCode === -102 || errorCode === -7)) {
      console.log(`[Network] Transient connection drop [${errorCode}], retrying in 1200ms (${win._failLoadRetries}/1)...`);
      setTimeout(() => {
        if (win && !win.isDestroyed()) {
          win.loadURL(safeTargetUrl).catch(() => {});
        }
      }, 1200);
      return;
    }

    win.loadFile(path.join(__dirname, 'offline.html'), {
      query: {
        err: errorCode,
        desc: errorDescription,
        url: safeTargetUrl,
      },
    }).catch(() => {});
  });

  attachZoomShortcuts(win);
  attachContextMenu(win);
  setupExternalLinkHandler(win, profileId);

  const persistBounds = () => {
    if (!win || win.isDestroyed()) return;
    // 最小化/隐藏状态下的几何是假值 (合成器占位坐标), 绝不落盘;
    // 最大化时的尺寸也不是普通窗口几何, 一并跳过, 避免还原后得到近全屏窗口
    if (win.isMinimized() || !win.isVisible() || win.isMaximized()) return;
    const [width, height] = win.getSize();
    const [x, y] = win.getPosition();
    // 落盘存用户真实尺寸 (仅做有限性/退化过滤); 尺寸钳制只在加载与显示校验时做,
    // 否则用户的小窗口会被越存越大 (v1.5.13 的副作用, 本版修正)
    if (!(width >= 50 && height >= 50) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const clean = { width: Math.round(width), height: Math.round(height), x: Math.round(x), y: Math.round(y) };
    state.window = clean;
    if (!state.windowByProfile || typeof state.windowByProfile !== 'object') state.windowByProfile = {};
    state.windowByProfile[profileId] = clean;
    saveStateDebounced();
  };
  win.on('resize', persistBounds);
  win.on('move', persistBounds);

  win.on('close', (e) => {
    if (!app.quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    pendingWindowNav.delete(win);
    if (profileWindows.get(profileId) === win) profileWindows.delete(profileId);
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.on('render-process-gone', (event, details) => {
    handleProfileRendererGone(profileId, win, details);
  });

  profileWindows.set(profileId, win);
  profileLastActive.set(profileId, Date.now());
  enforceResidentWindowCap();
  return win;
}

// 统一的窗口唤回动作: 同步几何/最大化 -> 恢复最小化 -> show -> 置顶聚焦
function showWindowSafely(win, shouldMaximize, targetDisplay) {
  if (!win || win.isDestroyed()) return false;
  if (isScreenLocked) return false;

  // 核心多屏保护：若窗口为最大化状态，严禁调用 setBounds 引入系统边框负坐标！
  if (shouldMaximize || win.isMaximized()) {
    if (win.isMinimized()) win.restore();
    if (!win.isMaximized()) win.maximize();
  } else {
    try { win.setBounds(ensureBoundsVisible(win.getBounds(), null, targetDisplay)); } catch {}
    if (win.isMinimized()) win.restore();
  }

  win.show();
  try { win.moveTop(); } catch {}
  win.focus();
  if (win.isVisible()) {
    for (const [id, w] of profileWindows.entries()) {
      if (w === win) profileLastActive.set(id, Date.now());
    }
    applyPendingWindowNav(win);
  }
  return win.isVisible();
}

function createMainWindow() {
  const win = getOrCreateProfileWindow(state.activeProfileId);
  mainWindow = win;
  // 注意: 必须捕获本次创建的 win 本身; 引用全局 mainWindow 会在首屏未加载完
  // 就切账号时把 ready-to-show 的 show() 打到错误窗口上。
  win.once('ready-to-show', () => {
    if (mainWindow === win) showWindowSafely(win);
  });
}

let quickWindowProfileId = null;
function destroyQuickWindow() {
  if (quickWindow && !quickWindow.isDestroyed()) {
    try { quickWindow.removeAllListeners('closed'); } catch {}
    try { quickWindow.destroy(); } catch {}
  }
  quickWindow = null;
  quickWindowProfileId = null;
}

function createQuickWindow() {
  // partition 必须显式绑定创建瞬间的活动账号; 此前用 webPrefs() 的隐含值
  // 在创建后即冻结, 切账号后快捷窗仍以旧账号登录态工作 (串号, 评审 P0-4)
  quickWindowProfileId = state.activeProfileId;
  ensureSessionHandlers(quickWindowProfileId);
  quickWindow = new BrowserWindow({
    width: 430,
    height: 600,
    icon: APP_ICON_PATH,
    title: `${currentSite().name} quick chat`,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    show: false,
    backgroundColor: '#141414',
    webPreferences: { ...webPrefs(), partition: partitionFor(state.activeProfileId) },
  });
  quickWindow.webContents.setUserAgent(APP_UA);
  quickWindow.loadURL(currentSite().url);
  attachContextMenu(quickWindow);
  setupExternalLinkHandler(quickWindow, quickWindowProfileId);
  // Spotlight-style: hide when focus is lost.
  quickWindow.on('blur', () => { if (quickWindow) quickWindow.hide(); });
  quickWindow.on('closed', () => { quickWindow = null; quickWindowProfileId = null; });
}

function closeWindows() {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.removeAllListeners('closed');
    quickWindow.close();
    quickWindow = null;
    quickWindowProfileId = null;
  }
  for (const win of profileWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.removeAllListeners('close');
      win.close();
    }
  }
  profileWindows.clear();
  mainWindow = null;
}

let isScreenLocked = false;
let lockWindow = null;
let failedAttempts = 0;
let lockoutUntil = 0;
let lastUserActivityTime = Date.now();
let autoLockTimer = null;

function recordUserActivity() {
  lastUserActivityTime = Date.now();
}

function lockScreen() {
  if (!state.lock || !state.lock.enabled || !state.lock.hash) return;
  if (isScreenLocked) {
    if (lockWindow && !lockWindow.isDestroyed()) {
      lockWindow.show();
      lockWindow.focus();
    }
    return;
  }

  isScreenLocked = true;

  // 1. 隐藏快捷聊天浮窗
  if (quickWindow && !quickWindow.isDestroyed()) {
    try { quickWindow.hide(); } catch {}
  }

  // 2. 隐藏设置窗口
  if (hotkeyWindow && !hotkeyWindow.isDestroyed()) {
    try { hotkeyWindow.hide(); } catch {}
  }

  // 3. Conceal immediately, then destroy remote views (clean.2): locking
  // must not leave a live signed-in page running behind the lock screen.
  // Logins persist in their partitions; unlock recreates the active window.
  switchGeneration += 1; // invalidate any in-flight account switch
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win && win !== lockWindow && !win.isDestroyed()) {
        try { win.hide(); } catch {}
      }
    }
  } catch {}
  destroyQuickWindow();
  for (const profileId of [...profileWindows.keys()]) {
    try { closeChildWindows(profileId); } catch {}
    flushSessionBounded(session.fromPartition(partitionFor(profileId))).catch(() => {});
  }
  for (const win of [...profileWindows.values()]) {
    if (win && !win.isDestroyed()) {
      try { win.removeAllListeners('close'); win.destroy(); } catch {}
    }
  }
  profileWindows.clear();
  mainWindow = null;

  // 4. 更新托盘菜单为锁定保护模式
  buildTrayMenu();

  // 5. 弹出前置锁屏窗
  createLockWindow();
}

function createLockWindow() {
  if (lockWindow && !lockWindow.isDestroyed()) {
    lockWindow.show();
    lockWindow.focus();
    return;
  }

  let workArea = { width: 1280, height: 800 };
  try {
    const primaryDisplay = screen.getPrimaryDisplay();
    if (primaryDisplay && primaryDisplay.workAreaSize) {
      workArea = primaryDisplay.workAreaSize;
    }
  } catch {}

  lockWindow = new BrowserWindow({
    width: Math.min(420, workArea.width),
    height: Math.min(520, workArea.height),
    resizable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    alwaysOnTop: false,
    center: true,
    show: false,
    icon: APP_ICON_PATH,
    title: 'Muse - 屏幕锁定',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-lock.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });

  if (process.platform !== 'darwin' && fs.existsSync(APP_ICON_PATH)) {
    lockWindow.setIcon(APP_ICON_PATH);
  }

  lockWindow.loadFile(path.join(__dirname, 'lock.html'));

  lockWindow.once('ready-to-show', () => {
    if (lockWindow && !lockWindow.isDestroyed()) {
      lockWindow.show();
      lockWindow.focus();
    }
  });

  lockWindow.on('close', (e) => {
    if (isScreenLocked && !app.quitting) {
      e.preventDefault();
    }
  });

  lockWindow.on('closed', () => {
    lockWindow = null;
  });
}

function unlockScreen(password) {
  if (!isScreenLocked) return { ok: true };

  const now = Date.now();
  if (lockoutUntil > now) {
    const remainingSec = Math.ceil((lockoutUntil - now) / 1000);
    return { ok: false, error: 'lockout', remainingSec };
  }

  const valid = verifyPassword(password, state.lock.salt, state.lock.hash);
  if (!valid) {
    failedAttempts += 1;
    if (failedAttempts >= 5) {
      lockoutUntil = Date.now() + 30000; // 冷却锁定 30 秒
      failedAttempts = 0;
      return { ok: false, error: 'lockout', remainingSec: 30 };
    }
    return { ok: false, error: 'invalid-password', attemptsLeft: 5 - failedAttempts };
  }

  // 密码正确，解除锁定
  failedAttempts = 0;
  lockoutUntil = 0;
  isScreenLocked = false;
  recordUserActivity();

  if (lockWindow && !lockWindow.isDestroyed()) {
    lockWindow.destroy();
    lockWindow = null;
  }

  showMainWindow();
  buildTrayMenu();
  return { ok: true };
}

function startAutoLockTimer() {
  if (autoLockTimer) clearInterval(autoLockTimer);
  autoLockTimer = setInterval(() => {
    if (isScreenLocked) return;
    if (!state.lock || !state.lock.enabled || !state.lock.autoLockEnabled || !state.lock.hash) return;
    const idleLimitSec = (state.lock.idleMinutes || 15) * 60;
    let systemIdleSec = 0;
    try {
      if (powerMonitor && typeof powerMonitor.getSystemIdleTime === 'function') {
        systemIdleSec = powerMonitor.getSystemIdleTime();
      }
    } catch {}
    const inAppIdleSec = Math.floor((Date.now() - lastUserActivityTime) / 1000);
    const effectiveIdleSec = Math.max(systemIdleSec, inAppIdleSec);
    if (effectiveIdleSec >= idleLimitSec) {
      lockScreen();
    }
  }, 10000);
}

function toggleQuickWindow() {
  if (isScreenLocked) {
    if (lockWindow && !lockWindow.isDestroyed()) {
      lockWindow.show();
      lockWindow.focus();
    }
    return;
  }
  recordUserActivity();
  // 绑定的账号与当前活动账号不一致时先销毁, 下一句按当前账号重建
  if (quickWindow && quickWindowProfileId !== state.activeProfileId) destroyQuickWindow();
  if (!quickWindow) createQuickWindow();
  if (quickWindow.isVisible()) {
    quickWindow.hide();
  } else {
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const [w, h] = quickWindow.getSize();
    quickWindow.setPosition(
      Math.round(display.bounds.x + (display.bounds.width - w) / 2),
      Math.round(display.bounds.y + (display.bounds.height - h) / 2)
    );
    quickWindow.show();
    quickWindow.focus();
    applyPendingWindowNav(quickWindow);
  }
}

function showMainWindow() {
  if (isScreenLocked) {
    if (lockWindow && !lockWindow.isDestroyed()) {
      lockWindow.show();
      lockWindow.focus();
    } else {
      createLockWindow();
    }
    return;
  }
  recordUserActivity();
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = getOrCreateProfileWindow(state.activeProfileId);
  }
  if (showWindowSafely(mainWindow)) return;
  // 不能在 show() 的同一同步 tick 里以 isVisible() 判死: Wayland/VMware 合成器
  // 异步映射、窗口位于其他工作区时, 健康窗口也会短暂返回 false, 立即销毁会
  // 丢掉该账号未发送的输入 (v1.5.13 评审意见)。改为两段异步复查: 250ms 后
  // 仍不可见先居中重试, 再过 250ms 仍不可见才判定楔死并重建。
  const win = mainWindow;
  setTimeout(() => {
    if (isScreenLocked) return;
    if (!win || win.isDestroyed() || mainWindow !== win || win.isVisible()) return;
    try { win.setBounds(ensureBoundsVisible(win.getBounds())); } catch {}
    win.show();
    win.focus();
    setTimeout(() => {
      if (isScreenLocked) return;
      if (!win || win.isDestroyed() || mainWindow !== win || win.isVisible()) return;
      try {
        if (profileWindows.get(state.activeProfileId) === win) {
          profileWindows.delete(state.activeProfileId);
        }
        win.removeAllListeners('close');
        win.destroy();
      } catch {}
      if (mainWindow === win) mainWindow = null;
      mainWindow = getOrCreateProfileWindow(state.activeProfileId);
      showWindowSafely(mainWindow);
    }, 250);
  }, 250);
}

let currentSwitchTargetId = null;
let switchGeneration = 0;

// Bounded wait: cookie flush must finish (or time out) before the previous
// profile window is destroyed, so a switch cannot lose the login it leaves.
function flushSessionBounded(ses, timeoutMs = 2000) {
  if (!ses) return Promise.resolve();
  const jobs = [];
  try { if (ses.cookies && ses.cookies.flushStore) jobs.push(ses.cookies.flushStore().catch(() => {})); } catch {}
  try { if (typeof ses.flushStorageData === 'function') jobs.push(Promise.resolve(ses.flushStorageData()).catch(() => {})); } catch {}
  if (!jobs.length) return Promise.resolve();
  return Promise.race([
    Promise.all(jobs),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

// Sequential switch (clean.2): hide previous -> await cookie/storage flush
// (bounded 2s) -> destroy previous window -> only then create/load target.
// Never two resident profile windows, no routine cache clearing (HTTP cache
// is retained; clearing happens only on explicit sign-out/profile removal).
async function switchAccount(id) {
  if (isScreenLocked) return;
  recordUserActivity();
  if (!state.profiles.some((p) => p.id === id)) return;
  const prevWin = mainWindow;
  if (id === state.activeProfileId && prevWin && !prevWin.isDestroyed()) {
    showWindowSafely(prevWin);
    return;
  }
  const generation = ++switchGeneration;
  currentSwitchTargetId = id;

  let wasMaximized = false;
  let targetDisplay = null;
  let normalBounds = null;
  if (prevWin && !prevWin.isDestroyed()) {
    wasMaximized = prevWin.isMaximized();
    try {
      const scr = require('electron').screen;
      targetDisplay = scr.getDisplayMatching(prevWin.getBounds());
    } catch {}
    if (!wasMaximized) normalBounds = prevWin.getBounds();
  }

  const prevProfileId = state.activeProfileId;
  if (quickWindowProfileId !== id) destroyQuickWindow();
  if (prevWin && !prevWin.isDestroyed()) {
    setChildWindowsVisible(prevProfileId, false);
    prevWin.hide();
    await flushSessionBounded(session.fromPartition(partitionFor(prevProfileId)));
    // A lock (or a newer switch) during the flush wins: do not reveal target.
    if (isScreenLocked || generation !== switchGeneration) return;
    if (profileWindows.get(prevProfileId) === prevWin) profileWindows.delete(prevProfileId);
    try { prevWin.removeAllListeners('close'); prevWin.destroy(); } catch {}
    if (mainWindow === prevWin) mainWindow = null;
  }

  state.activeProfileId = id;
  saveState();
  const targetWin = getOrCreateProfileWindow(id, normalBounds, wasMaximized, targetDisplay);
  mainWindow = targetWin;
  setChildWindowsVisible(id, true);
  showWindowSafely(targetWin, wasMaximized, targetDisplay);
  targetWin.focus();
  buildTrayMenu();
  broadcastAccountChange();
}

function switchProfile(id) {
  switchAccount(id);
}

function nextAccount() {
  if (isScreenLocked) return;
  recordUserActivity();
  if (!state.profiles || state.profiles.length <= 1) return;
  const idx = state.profiles.findIndex((p) => p.id === state.activeProfileId);
  const nextIdx = (idx + 1) % state.profiles.length;
  switchAccount(state.profiles[nextIdx].id);
}

function addProfile(customName, customGroup, customPurpose) {
  // 账号 id 必须全局唯一 (v1.5.16, 评审 P2): 此前用 acc_${Date.now()}, 托盘与
  // 页面两入口同毫秒各触发一次即撞号, 两账号共用同一 partition 完全串号,
  // 删其一还会清掉另一个。改用 randomUUID 并做唯一性兜底。
  let id = `acc_${require('crypto').randomUUID()}`;
  while (state.profiles.some((prof) => prof.id === id)) {
    id = `acc_${require('crypto').randomUUID()}`;
  }
  const color = AVATAR_COLORS[state.profiles.length % AVATAR_COLORS.length];
  const name = (customName && customName.trim()) || `Account ${state.profiles.length + 1}`;
  const group = (customGroup && customGroup.trim()) || (state.accountGroups && state.accountGroups[0]) || 'Default';
  const purpose = (customPurpose && customPurpose.trim()) || '';
  const profile = {
    id,
    name,
    color,
    group,
    purpose,
    usagePercent: 0,
    usageText: '',
    tokenResetAt: '',
    status: 'normal',
    updatedAt: Date.now(),
  };
  state.profiles.push(profile);
  if (state.accountGroups && !state.accountGroups.includes(group)) {
    state.accountGroups.push(group);
  }
  saveState();
  ensureSessionHandlers(id);

  switchAccount(id);
  notify('新增账号', `${profile.name} 已创建，已就绪独立会话环境。`);
  return profile;
}

// ---- 会话清除工具 (v1.5.16, 评审 P1-13) -------------------------------------
// UI 文案承诺的是「退出当前站点登录」, 旧实现却对整个 partition 无范围
// clearStorageData, 同一账号在另一个站点的登录被一并销毁; 且三条清除路径
// 都漏了 clearCache/clearAuthCache, 缓存中的页面壳与接口响应在登出后仍存活。
async function clearSessionCaches(ses) {
  try { await ses.clearCache(); } catch {}
  try { await ses.clearAuthCache(); } catch {}
}

async function clearSiteSession(ses, site) {
  let origin = '';
  let host = '';
  try {
    const u = new URL(site.url);
    origin = u.origin;
    host = u.hostname.replace(/^www\./, '');
  } catch {}
  if (origin) {
    try { await ses.clearStorageData({ origin }); } catch {}
  }
  if (host) {
    try {
      const cookies = await ses.cookies.get({});
      for (const c of cookies) {
        const d = String(c.domain || '').replace(/^\./, '');
        if (d === host || d.endsWith('.' + host)) {
          await ses.cookies.remove(`https://${d}${c.path || '/'}`, c.name).catch(() => {});
        }
      }
    } catch {}
  }
  await clearSessionCaches(ses);
}

async function clearWholeSession(ses) {
  try { await ses.clearStorageData(); } catch {}
  await clearSessionCaches(ses);
}

async function signOut() {
  // 先关该账号全部子弹窗, 防止清除后弹窗回写 Cookie 让会话复活 (评审 P1-6)
  closeChildWindows(state.activeProfileId);
  const ses = session.fromPartition(partitionFor(state.activeProfileId));
  await clearSiteSession(ses, currentSite());
  const curWin = profileWindows.get(state.activeProfileId);
  if (curWin && !curWin.isDestroyed()) {
    curWin.loadURL(currentSite().url);
  }
  notify('Signed out', `Signed out of ${currentSite().name} on ${activeProfile().name}.`);
}

function toggleSite() {
  if (isScreenLocked) return;
  recordUserActivity();
  state.site = state.site === 'muse' ? 'meta' : 'muse';
  saveState();
  for (const [id, win] of profileWindows.entries()) {
    if (win && !win.isDestroyed()) {
      win.setTitle(`${currentSite().name} (Muse desktop)`);
      // 可见窗口立即切换; 隐藏窗口只打脏标记, 下次 show 时再导航,
      // 避免冲掉后台账号未发送的内容 (评审 P1-12)
      if (win.isVisible()) win.loadURL(currentSite().url);
      else markWindowNavPending(win, 'site');
    }
  }
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.setTitle(`${currentSite().name} quick chat`);
    if (quickWindow.isVisible()) quickWindow.loadURL(currentSite().url);
    else markWindowNavPending(quickWindow, 'site');
  }
  showMainWindow();
  buildTrayMenu();
  notify('切换站点', `已切换至 ${currentSite().name} (${currentSite().url})`);
}

function switchNextMetaAccount() {
  nextAccount();
}

function addMetaAccount() {
  addProfile();
}

function switchMetaAccount() {
  nextAccount();
}

function switchMetaAccountById(id) {
  switchProfile(id);
}

// ---- permissions ----------------------------------------------------------------
// meta.ai's voice chat needs the microphone. Electron denies permission
// requests by default, so grant audio capture, but only on our two sites.
const sessionHandlersReady = new Set();
function ensureSessionHandlers(profileId) {
  if (!profileId || sessionHandlersReady.has(profileId)) return;
  setupDownloadHandler(profileId);
  setupPermissions(profileId);
  setupSessionPersistence(profileId);
  sessionHandlersReady.add(profileId);
}

function setupPermissions(profileId) {
  const ses = session.fromPartition(partitionFor(profileId));
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // 归因优先用请求方 frame 的 URL (评审 P1-14), 回退顶层页面 URL
    let url = '';
    try { url = (details && details.requestingUrl) || webContents.getURL(); } catch { /* ignore */ }
    let hostname = '';
    try { hostname = new URL(url).hostname; } catch { /* ignore */ }
    const ours = url.startsWith('https://') && /(^|\.)(muse\.ai|meta\.ai)$/.test(hostname);
    if (!ours) { callback(false); return; }

    // 剪贴板读取默认拒绝: 页面可在无用户手势时静默读取剪贴板内容
    if (permission === 'clipboard-read') { callback(false); return; }
    // 净化写入是站点自身的复制按钮所需, 保持放行
    if (permission === 'clipboard-sanitized-write') { callback(true); return; }

    if (permission === 'media' || permission === 'audioCapture' || permission === 'videoCapture') {
      // 每次向用户询问, 不默认放行音视频采集
      const kind = permission === 'videoCapture' ? '摄像头' : (permission === 'audioCapture' ? '麦克风' : '麦克风/摄像头');
      const win = BrowserWindow.fromWebContents(webContents);
      const opts = {
        type: 'question',
        title: '权限请求',
        message: `${hostname} 请求使用${kind}`,
        detail: '仅在使用语音/视频功能时需要。拒绝后该功能不可用, 其他功能不受影响。',
        buttons: ['拒绝', '允许'],
        defaultId: 0,
        cancelId: 0,
      };
      const ask = win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
      ask.then(({ response }) => callback(response === 1)).catch(() => callback(false));
      return;
    }

    callback(false);
  });
}

// ---- microphone toggle ------------------------------------------------------
// The page owns its mic device, so the app can't pick it, but it can mute it:
// a tiny shim in the page's own JS world wraps getUserMedia, tracks the
// streams the site creates, and flips their audio tracks on/off.
const MIC_SHIM = `(() => {
  if (window.__micCtl) return;
  const st = { muted: false, streams: new Set() };
  const apply = () => st.streams.forEach((s) => {
    try { s.getAudioTracks().forEach((t) => { t.enabled = !st.muted; }); } catch {}
  });
  const md = navigator.mediaDevices;
  if (md && md.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (...args) => {
      const stream = await orig(...args);
      st.streams.add(stream);
      stream.getAudioTracks().forEach((t) => { t.enabled = !st.muted; });
      stream.addEventListener('inactive', () => st.streams.delete(stream));
      return stream;
    };
  }
  window.__micCtl = {
    toggle: () => { st.muted = !st.muted; apply(); return st.muted; },
    get: () => st.muted,
  };
})();`;

function injectMicShim(win) {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(MIC_SHIM).catch(() => {});
}

async function toggleMic() {
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!w) return;
  try {
    const muted = await w.webContents.executeJavaScript(
      '(() => { const m = window.__micCtl; return m ? m.toggle() : null; })()'
    );
    if (muted === null || muted === undefined) {
      notify('Mic control not ready', 'The page is still loading. Try again in a moment.');
      return;
    }
    notify(muted ? 'Microphone muted' : 'Microphone live', muted ? 'Voice chat cannot hear you.' : 'Voice chat can hear you.');
  } catch (e) {
    notify('Mic toggle failed', String((e && e.message) || e));
  }
}

function toggleSpeaker() {
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!w) return;
  const muted = !w.webContents.isAudioMuted();
  w.webContents.setAudioMuted(muted);
  notify(muted ? 'App sound muted' : 'App sound on', muted ? 'You will not hear replies.' : 'You will hear replies.');
}

// ---- hotkey registration & settings -----------------------------------------
function registerHotkeys() {
  for (const [id, acc] of Object.entries(state.hotkeys)) {
    const handler = HOTKEY_ACTIONS[id];
    if (!handler || !acc) continue;
    try {
      if (!globalShortcut.register(acc, handler)) console.warn('hotkey register failed:', id, acc);
    } catch (e) { console.warn('hotkey register threw:', id, acc, e.message); }
  }
}

// Applies a new binding map from the settings window. Returns {ok} or {ok, error}.
function applyHotkeys(bindings) {
  const seen = {};
  const currentLabels = HOTKEY_LABELS[state.locale] || HOTKEY_LABELS.en;
  for (const [id, acc] of Object.entries(bindings)) {
    if (!HOTKEY_ACTIONS[id]) return { ok: false, error: `Unknown action: ${id}` };
    if (!acc || !String(acc).trim()) return { ok: false, error: `Empty hotkey for "${currentLabels[id] || id}"` };
    const norm = String(acc).toLowerCase();
    if (seen[norm]) return { ok: false, error: `Duplicate hotkey: ${acc}` };
    seen[norm] = id;
  }
  globalShortcut.unregisterAll();
  for (const [id, acc] of Object.entries(bindings)) {
    let ok = false;
    try { ok = globalShortcut.register(acc, HOTKEY_ACTIONS[id]); } catch { ok = false; }
    if (!ok) {
      globalShortcut.unregisterAll();
      registerHotkeys(); // roll back to the previous working set
      return { ok: false, error: `Could not register ${acc} (taken by Windows or another app?)` };
    }
  }
  state.hotkeys = { ...bindings };
  saveState();
  buildTrayMenu();
  return { ok: true };
}

let hotkeyWindow = null;
function openHotkeySettings(initialTab) {
  if (isScreenLocked) return;
  recordUserActivity();
  if (hotkeyWindow && !hotkeyWindow.isDestroyed()) {
    hotkeyWindow.focus();
    if (initialTab) hotkeyWindow.webContents.send('switch-tab', initialTab);
    return;
  }
  hotkeyWindow = new BrowserWindow({
    width: 650,
    height: 750,
    icon: APP_ICON_PATH,
    title: 'Customize hotkeys & settings',
    resizable: true,
    minWidth: 540,
    minHeight: 640,
    maximizable: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-settings.js'),
      // 显式写明, 不依赖 Electron 默认值 (2026-11-22 审查 L4)
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (process.platform !== 'darwin' && fs.existsSync(APP_ICON_PATH)) {
    hotkeyWindow.setIcon(APP_ICON_PATH);
  }
  hotkeyWindow.loadFile(path.join(__dirname, 'hotkeys.html'));
  hotkeyWindow.webContents.on('did-finish-load', () => {
    if (initialTab) hotkeyWindow.webContents.send('switch-tab', initialTab);
  });
  hotkeyWindow.on('closed', () => { hotkeyWindow = null; });
}

// ---- IPC 来源校验 (v1.5.14, 评审 P0-3) --------------------------------------
// 此前全部 ipcMain 通道零 sender 校验, 且聊天 preload 把 automationAPI 等桥
// 暴露给网页主世界: 任何进入窗口的页面 (含弹窗放行的第三方站点) 都能调用
// 改代理/删账号/全开 Auto-Allow 等特权通道。现在统一门禁: 只接受本应用自有
// 窗口 (账号窗/快捷窗/设置窗, 不含 OAuth 等子弹窗) 的主 frame, 且页面必须是
// https 的 muse.ai/meta.ai 或本地 file:// 页面 (离线页/设置页)。
function isValidHostname(name) {
  if (!name || typeof name !== 'string') return false;
  const h = name.trim().toLowerCase();
  return h.length <= 253 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h);
}

function isTrustedIpcSender(e) {
  try {
    if (!e || !e.sender || (typeof e.sender.isDestroyed === 'function' && e.sender.isDestroyed())) return false;
    const frame = e.senderFrame;
    if (!frame || frame !== e.sender.mainFrame) return false;
    const owned = [mainWindow, quickWindow, hotkeyWindow, lockWindow, ...profileWindows.values()];
    if (!owned.some((w) => w && !w.isDestroyed() && w.webContents === e.sender)) return false;
    const raw = frame.url || '';
    if (raw.startsWith('file://')) return true;
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'muse.ai' || h.endsWith('.muse.ai') || h === 'meta.ai' || h.endsWith('.meta.ai');
  } catch { return false; }
}

const denyUntrusted = (e) => !isTrustedIpcSender(e);

ipcMain.handle('hotkeys-get', (e) => {
  if (denyUntrusted(e)) return undefined;
  const currentLabels = HOTKEY_LABELS[state.locale] || HOTKEY_LABELS.en;
  return {
    bindings: { ...state.hotkeys },
    labels: { ...currentLabels },
    defaults: { ...DEFAULT_HOTKEYS },
  };
});
ipcMain.handle('hotkeys-set', (e, bindings) => (denyUntrusted(e) ? { ok: false, error: 'untrusted sender' } : applyHotkeys(bindings || {})));

ipcMain.handle('open-settings', (e, tab) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  openHotkeySettings(tab);
  return { ok: true };
});

// 多账号管理 IPC handlers
ipcMain.handle('account:get-state', (e) => (denyUntrusted(e) ? undefined : ({
  profiles: state.profiles,
  activeProfileId: state.activeProfileId,
  dockPinned: !!(state.ui && state.ui.dockPinned),
  accountGroups: state.accountGroups || ['Default'],
})));

ipcMain.handle('dock:set-pinned', (e, { pinned }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (!state.ui) state.ui = { autoHideButtons: true, dockPinned: false };
  state.ui.dockPinned = !!pinned;
  saveState();
  broadcastAccountChange();
  return { ok: true, pinned: state.ui.dockPinned };
});

ipcMain.handle('account:switch', (e, { id }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  switchAccount(id);
  return { ok: true };
});

ipcMain.handle('account:add', (e, { name, group, purpose }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  const prof = addProfile(name, group, purpose);
  return { ok: true, profile: prof };
});

ipcMain.handle('account:update-meta', (e, { id, name, group, purpose, usagePercent, usageText, tokenResetAt, status }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  const p = state.profiles.find((item) => item.id === id);
  if (!p) return { ok: false, error: 'Account not found' };

  if (typeof name === 'string' && name.trim()) p.name = name.trim();
  if (typeof group === 'string' && group.trim()) {
    p.group = group.trim();
    if (!state.accountGroups.includes(p.group)) {
      state.accountGroups.push(p.group);
    }
  }
  if (typeof purpose === 'string') p.purpose = purpose.trim();
  if (typeof usagePercent === 'number') {
    p.usagePercent = Math.max(0, Math.min(100, Math.round(usagePercent)));
  }
  if (typeof usageText === 'string') p.usageText = usageText.trim();
  if (typeof tokenResetAt === 'string') p.tokenResetAt = formatDateTime(tokenResetAt.trim());
  if (['normal', 'warning', 'exhausted', 'idle'].includes(status)) {
    p.status = status;
  }
  p.updatedAt = Date.now();

  saveState();
  buildTrayMenu();
  broadcastAccountChange();
  return { ok: true, profile: p };
});

ipcMain.handle('account:rename', (e, { id, name }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  const p = state.profiles.find((item) => item.id === id);
  if (p) {
    p.name = (name && name.trim()) || p.name;
    saveState();
    buildTrayMenu();
    broadcastAccountChange();
    return { ok: true };
  }
  return { ok: false, error: 'Account not found' };
});

ipcMain.handle('account:reorder', (e, { orderedIds }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (!Array.isArray(orderedIds)) return { ok: false, error: 'orderedIds must be an array' };
  if (!Array.isArray(state.profiles) || state.profiles.length === 0) {
    return { ok: false, error: 'No profiles' };
  }

  const profileMap = new Map(state.profiles.map((p) => [p.id, p]));
  // 必须数量一致且包含全部现有 id，防止数据丢失或注入
  if (orderedIds.length !== state.profiles.length || !orderedIds.every((id) => profileMap.has(id))) {
    return { ok: false, error: 'Profiles mismatch or invalid ids' };
  }
  if (new Set(orderedIds).size !== orderedIds.length) {
    return { ok: false, error: 'Duplicate ids in orderedIds' };
  }

  state.profiles = orderedIds.map((id) => profileMap.get(id));
  saveState();
  buildTrayMenu();
  broadcastAccountChange();

  return { ok: true };
});

ipcMain.handle('account:sort-by-reset-time', (e) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (!Array.isArray(state.profiles) || state.profiles.length === 0) {
    return { ok: false, error: 'No profiles' };
  }
  state.profiles.sort((a, b) => {
    const ta = Date.parse(String((a && a.tokenResetAt) || '').replace(/-/g, '/')) || Number.MAX_SAFE_INTEGER;
    const tb = Date.parse(String((b && b.tokenResetAt) || '').replace(/-/g, '/')) || Number.MAX_SAFE_INTEGER;
    if (ta !== tb) return ta - tb;
    return String((a && a.name) || '').localeCompare(String((b && b.name) || ''));
  });
  saveState();
  buildTrayMenu();
  broadcastAccountChange();

  return { ok: true, profiles: state.profiles };
});

ipcMain.handle('account:sign-out', async (e, { id }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  const targetId = id || state.activeProfileId;
  closeChildWindows(targetId);
  const targetSession = session.fromPartition(partitionFor(targetId));
  try {
    await clearSiteSession(targetSession, currentSite());
    console.log(`[Account] Signed out of ${currentSite().name} for ${targetId}`);
  } catch (err) {
    console.warn('[Account] Sign-out clear error:', err);
  }
  const targetWin = profileWindows.get(targetId);
  if (targetWin && !targetWin.isDestroyed()) {
    targetWin.loadURL(currentSite().url);
  }
  return { ok: true };
});

ipcMain.handle('account:delete', async (e, { id }) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (state.profiles.length <= 1) {
    return { ok: false, error: '至少保留一个账号' };
  }
  const idx = state.profiles.findIndex((p) => p.id === id);
  if (idx === -1) return { ok: false, error: '账号不存在' };

  // 原子化删除 (v1.5.16, 评审 P2): 旧顺序先清数据、最后才从 profiles 摘除,
  // await 期间该账号仍可被切回使用并与清除竞态。改为先关弹窗与窗口, 立刻
  // 从状态中摘除并落盘 (账号即刻不可见、不可切回), 之后再清会话与磁盘目录。
  closeChildWindows(id);
  const win = profileWindows.get(id);
  if (win && !win.isDestroyed()) {
    win.removeAllListeners('close');
    win.close();
  }
  profileWindows.delete(id);
  pendingWindowNav.delete(win);

  const wasActive = state.activeProfileId === id;
  state.profiles.splice(idx, 1);
  if (state.windowByProfile) delete state.windowByProfile[id];
  if (wasActive) state.activeProfileId = state.profiles[0].id;
  saveState();
  buildTrayMenu();
  broadcastAccountChange();

  await clearWholeSession(session.fromPartition(partitionFor(id)));
  // partition 的磁盘目录一并删除, 不留孤儿会话残留 (失败忽略, 不阻塞结果)
  try {
    const partRoot = path.resolve(app.getPath('userData'), 'Partitions');
    const partDir = path.resolve(partRoot, partitionFor(id).replace(/^persist:/, ''));
    // 只删 Partitions 目录下的直接子目录, 防止异常 id 让递归删除越界 (审查 H2)
    if (SAFE_ID_RE.test(id) && path.dirname(partDir) === partRoot) {
      await fs.promises.rm(partDir, { recursive: true, force: true });
    }
  } catch {}

  if (wasActive) {
    mainWindow = getOrCreateProfileWindow(state.activeProfileId);
    showWindowSafely(mainWindow);
  }

  return { ok: true };
});

ipcMain.handle('config:open-data-dir', async (e) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  try {
    const dir = app.getPath('userData');
    await shell.openPath(dir);
    return { ok: true, path: dir };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 主题与外观配置 IPC handlers
ipcMain.handle('theme-get', (e) => {
  if (denyUntrusted(e)) return undefined;
  return state.theme || 'system';
});

ipcMain.handle('theme-set', (e, newTheme) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (['dark', 'light', 'system'].includes(newTheme)) {
    setAppTheme(newTheme);
    return { ok: true, theme: state.theme };
  }
  return { ok: false, error: 'Invalid theme' };
});

ipcMain.handle('ui-settings-get', (e) => {
  if (denyUntrusted(e)) return undefined;
  return state.ui || { autoHideButtons: true };
});

ipcMain.handle('ui-settings-set', (e, newUI) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (newUI && typeof newUI === 'object') {
    const webrtcChanged = Object.prototype.hasOwnProperty.call(newUI, 'webrtcProtection');
    state.ui = { ...(state.ui || {}), ...newUI };
    if (webrtcChanged) state.ui.webrtcProtection = newUI.webrtcProtection !== false;
    saveState();
    buildTrayMenu();
    broadcastUISettingsChange();
    // 对已打开的页面立即生效 (新建的 WebRTC 连接起作用; 已建立的通话需重新发起)
    if (webrtcChanged) for (const wc of webContents.getAllWebContents()) applyWebRTCPolicy(wc);
    return { ok: true, ui: state.ui };
  }
  return { ok: false, error: 'Invalid UI settings' };
});

ipcMain.handle('locale-get', (e) => {
  if (denyUntrusted(e)) return undefined;
  return state.locale || 'en';
});

// ---- Lock screen IPC handlers ------------------------------------------------
ipcMain.handle('lock:get-status', (e) => {
  if (denyUntrusted(e)) return undefined;
  recordUserActivity();
  const now = Date.now();
  const remainingSec = lockoutUntil > now ? Math.ceil((lockoutUntil - now) / 1000) : 0;
  return {
    enabled: !!(state.lock && state.lock.enabled && state.lock.hash),
    autoLockEnabled: !!(state.lock && state.lock.autoLockEnabled),
    idleMinutes: (state.lock && state.lock.idleMinutes) || 15,
    isLocked: isScreenLocked,
    lockoutRemainingSec: remainingSec,
    shortcut: state.hotkeys.lock || DEFAULT_HOTKEYS.lock,
  };
});

ipcMain.handle('lock:set-password', (e, pwd) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  recordUserActivity();
  if (!pwd || typeof pwd !== 'string' || pwd.length < 4) {
    return { ok: false, error: 'Password must be at least 4 characters' };
  }
  const { hash, salt } = hashPassword(pwd);
  state.lock = {
    ...(state.lock || defaultLock()),
    enabled: true,
    hash,
    salt,
  };
  saveState();
  buildTrayMenu();
  return { ok: true };
});

ipcMain.handle('lock:change-password', (e, oldPwd, newPwd) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  recordUserActivity();
  if (!state.lock || !state.lock.enabled || !state.lock.hash) {
    return { ok: false, error: 'Lock not enabled' };
  }
  const valid = verifyPassword(oldPwd, state.lock.salt, state.lock.hash);
  if (!valid) {
    return { ok: false, error: 'Current password incorrect' };
  }
  if (!newPwd || typeof newPwd !== 'string' || newPwd.length < 4) {
    return { ok: false, error: 'New password must be at least 4 characters' };
  }
  const { hash, salt } = hashPassword(newPwd);
  state.lock.hash = hash;
  state.lock.salt = salt;
  saveState();
  return { ok: true };
});

ipcMain.handle('lock:disable', (e, pwd) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  recordUserActivity();
  if (!state.lock || !state.lock.enabled) return { ok: true };
  const valid = verifyPassword(pwd, state.lock.salt, state.lock.hash);
  if (!valid) {
    return { ok: false, error: 'Password incorrect' };
  }
  state.lock.enabled = false;
  state.lock.hash = '';
  state.lock.salt = '';
  saveState();
  buildTrayMenu();
  return { ok: true };
});

ipcMain.handle('lock:update-config', (e, cfg) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  recordUserActivity();
  if (!state.lock) state.lock = defaultLock();
  if (cfg && typeof cfg.autoLockEnabled === 'boolean') {
    state.lock.autoLockEnabled = cfg.autoLockEnabled;
  }
  if (cfg && typeof cfg.idleMinutes === 'number' && [1, 5, 15, 30, 60].includes(cfg.idleMinutes)) {
    state.lock.idleMinutes = cfg.idleMinutes;
  }
  saveState();
  return { ok: true };
});

ipcMain.handle('lock:lock-now', (e) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  lockScreen();
  return { ok: true };
});

ipcMain.handle('lock:unlock', (e, pwd) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  return unlockScreen(pwd);
});

ipcMain.handle('locale-set', (e, newLocale) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  if (['en', 'zh-CN'].includes(newLocale)) {
    setAppLocale(newLocale);
    return { ok: true, locale: state.locale };
  }
  return { ok: false, error: 'Invalid locale' };
});

// 处理页面请求用系统默认浏览器打开外部链接
ipcMain.on('open-external-url', (e, rawUrl) => {
  if (typeof rawUrl !== 'string') return;
  // 安全校验：发送者必须属于本应用纳管窗口
  const senderWin = BrowserWindow.fromWebContents(e.sender);
  // 子弹窗不在名单内 (审查 L4): 授权弹窗用空 preload、账号页面窗口无 preload, 都不会发此 IPC;
  // 放进名单只会让第三方页面多一条唤起系统浏览器的通道
  const owned = [mainWindow, quickWindow, hotkeyWindow, lockWindow, ...profileWindows.values()];
  const isOwned = (senderWin && owned.includes(senderWin)) ||
                  owned.some((w) => w && !w.isDestroyed() && (w.webContents === e.sender || w.webContents.id === e.sender.id));
  if (!isOwned) {
    console.warn('[ExternalLink IPC] Rejected call from unowned webContents id:', e.sender && e.sender.id);
    return;
  }

  let trimmed = rawUrl.trim().replace(/[，。；、？！）》」"',;!]+$/, '');
  // 站内分享/文档/附件、Meta 账户页面: 用发起方所属账号的登录态在应用内打开
  if (isProfileScopedUrl(trimmed)) {
    const owner = findProfileForWebContents(e.sender);
    if (owner && owner.win) {
      openUrlForProfile(owner.win, owner.profileId, trimmed);
      return;
    }
  }
  const target = extractExternalTargetUrl(trimmed) || trimmed;
  // 严格白名单协议：仅放行普通网页外链（http/https/mailto），杜绝 file: 或危险 scheme
  if (typeof target === 'string' && (target.startsWith('http://') || target.startsWith('https://') || target.startsWith('mailto:'))) {
    console.log('[ExternalLink IPC] Opening external URL in default browser:', target);
    shell.openExternal(target).catch((err) => {
      console.warn('[ExternalLink] Failed to open external URL from IPC:', target, err);
    });
  }
});

// 第三方连接器引导与 Google 会话重置 IPC
ipcMain.handle('connector-open-muse', (e) => {
  if (denyUntrusted(e)) return undefined;
  return shell.openExternal('https://muse.ai');
});

ipcMain.handle('google-session-reset', async (e) => {
  if (denyUntrusted(e)) return { ok: false, error: 'untrusted sender' };
  // 优先清发起请求的窗口所属账号; 设置页等非账号窗口回退到活动账号 (审查 L2)
  const owner = findProfileForWebContents(e.sender);
  const targetId = (owner && owner.profileId) || state.activeProfileId;
  const curSes = session.fromPartition(partitionFor(targetId));
  const r1 = await clearGoogleAuthSession(curSes);
  return { ok: r1 };
});

// 下载文件交互与目录打开 IPC
ipcMain.handle('download:open-folder', (e, filePath) => {
  if (denyUntrusted(e)) return false;
  if (isKnownDownload(filePath) && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return true;
  }
  return false;
});

ipcMain.handle('download:open-file', async (e, filePath) => {
  if (denyUntrusted(e)) return false;
  if (isKnownDownload(filePath) && fs.existsSync(filePath)) {
    await shell.openPath(filePath);
    return true;
  }
  return false;
});

// ---- downloads & right-click menu -------------------------------------------
// Electron shows no context menu on its own, so links can only be clicked
// (navigating to them) rather than saved. This adds Save link/image as,
// copy link, and the standard edit items, plus real download handling.
// 本次运行中实际完成下载的文件路径 (审查 L1): download:open-* 只放行这些路径
const completedDownloads = new Set();
const isKnownDownload = (p) => typeof p === 'string' && completedDownloads.has(path.resolve(p));

function setupDownloadHandler(profileId) {
  const ses = session.fromPartition(partitionFor(profileId));
  ses.removeAllListeners('will-download');
  ses.on('will-download', (event, item) => {
    const fileName = item.getFilename() || 'download';
    item.setSaveDialogOptions({
      title: 'Save file',
      defaultPath: path.join(app.getPath('downloads'), fileName),
    });
    item.on('done', (e, downloadState) => {
      const savePath = item.getSavePath();
      const fileSize = item.getTotalBytes();
      const isSuccess = downloadState === 'completed';
      if (isSuccess && savePath) completedDownloads.add(path.resolve(savePath));
      const isForeground = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized();

      if (isForeground) {
        // 方案A：主窗口在前台且可见时，直接通过应用内精致 Toast 呈现，不打扰系统桌面
        mainWindow.webContents.send('download:completed', {
          state: downloadState,
          fileName,
          savePath,
          fileSize,
        });
      } else {
        // 方案A：主窗口处于后台或最小化到托盘时，使用 Windows 系统通知兜底
        const t = I18N_MAIN[state.locale] || I18N_MAIN['zh-CN'] || I18N_MAIN.en;
        if (isSuccess) {
          notify(
            t.downloadComplete,
            `${fileName} ${t.downloadSaved}`,
            () => {
              if (savePath && fs.existsSync(savePath)) {
                shell.showItemInFolder(savePath);
              }
            }
          );
        } else if (downloadState !== 'cancelled') {
          notify(
            t.downloadFailed,
            `${fileName} (${downloadState})`
          );
        }
      }
    });
  });
}

function attachContextMenu(win) {
  win.webContents.on('context-menu', (e, params) => {
    const t = I18N_MAIN[state.locale] || I18N_MAIN.en;
    const menu = new Menu();
    if (params.linkURL) {
      const url = params.linkURL;
      menu.append(new MenuItem({ label: t.saveLinkAs, click: () => win.webContents.downloadURL(url) }));
      menu.append(new MenuItem({ label: t.copyLinkAddress, click: () => clipboard.writeText(url) }));
      menu.append(new MenuItem({ type: 'separator' }));
    }
    if (params.hasImageContents && params.srcURL) {
      const src = params.srcURL;
      menu.append(new MenuItem({ label: t.saveImageAs, click: () => win.webContents.downloadURL(src) }));
      menu.append(new MenuItem({ label: t.copyImageAddress, click: () => clipboard.writeText(src) }));
      menu.append(new MenuItem({ type: 'separator' }));
    }
    if (params.isEditable) {
      menu.append(new MenuItem({ label: t.cut, role: 'cut' }));
      menu.append(new MenuItem({ label: t.copy, role: 'copy' }));
      menu.append(new MenuItem({ label: t.paste, role: 'paste' }));
    } else if (params.selectionText) {
      menu.append(new MenuItem({ label: t.copy, role: 'copy' }));
    }
    if (menu.items.length > 0) menu.popup({ window: win });
  });
}

// ---- chat export ------------------------------------------------------------
// Reads the open conversation out of the page (user's own chat, saved to
// their own disk). Markdown is the primary format: every AI reads it and it
// stays human-readable. JSON for structured use, HTML for visual fidelity.
function roleLabel(role) {
  return role === 'user' ? 'User' : role === 'assistant' ? 'Assistant' : 'Unknown';
}

// 导出完整性告警 (v1.5.17): 虚拟列表可能丢早期消息、发言人可能为推算,
// 这些不确定性必须写进导出文件本身, 而不是静默产出「看似完整」的数据
function exportWarnings(data) {
  const warnings = [];
  const stats = data && data.stats;
  if (stats) {
    if (stats.reachedTop === false) {
      warnings.push('未能确认已滚动到对话顶部, 早期消息可能缺失 (虚拟列表限制)。');
    }
    if (stats.guessedRoles > 0) {
      warnings.push(`有 ${stats.guessedRoles} 条消息的发言人是按对话交替规律推算的, 可能不准确。`);
    }
  }
  return warnings;
}

function exportMarkdown(data) {
  const lines = [
    `# ${data.title || 'Chat export'}`,
    '',
    `- Exported: ${data.scrapedAt}`,
    `- Site: ${data.url}`,
    `- Profile: ${activeProfile().name}`,
    `- Messages: ${data.messages.length}`,
    '',
    '---',
    '',
  ];
  for (const w of exportWarnings(data)) lines.push(`> ⚠ ${w}`, '');
  for (const m of data.messages) {
    lines.push(`## ${roleLabel(m.role)}${m.timestamp ? ` (${m.timestamp})` : ''}`, '', m.text, '');
  }
  return lines.join('\n');
}

function exportJSON(data) {
  return JSON.stringify(
    {
      meta: {
        title: data.title,
        url: data.url,
        profile: activeProfile().name,
        scrapedAt: data.scrapedAt,
        messageCount: data.messages.length,
        stats: data.stats || null,
        warnings: exportWarnings(data),
      },
      messages: data.messages,
    },
    null,
    2
  );
}

function escapeHTML(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function exportHTML(data) {
  const bubbles = data.messages
    .map((m) => {
      const cls = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : 'unknown';
      return `<div class="msg ${cls}"><div class="role">${roleLabel(m.role)}${m.timestamp ? ` <span class="ts">${escapeHTML(m.timestamp)}</span>` : ''}</div><div class="text">${escapeHTML(m.text).replace(/\n/g, '<br>')}</div></div>`;
    })
    .join('\n');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHTML(data.title || 'Chat export')}</title><style>
body{font-family:system-ui,sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem;background:#141414;color:#e8e8e8}
.msg{margin:1rem 0;padding:.75rem 1rem;border-radius:12px;white-space:normal}
.msg.user{background:#1e3a5f;margin-left:15%}
.msg.assistant{background:#242424;margin-right:15%}
.msg.unknown{background:#2a2a2a}
.role{font-size:.75rem;opacity:.7;margin-bottom:.4rem}
.ts{opacity:.6}
.text{line-height:1.5;overflow-wrap:anywhere}
.meta{opacity:.6;font-size:.8rem;margin-bottom:2rem}
</style></head><body><h1>${escapeHTML(data.title || 'Chat export')}</h1><div class="meta">Exported ${escapeHTML(data.scrapedAt)} from ${escapeHTML(data.url)} (${data.messages.length} messages)</div>${exportWarnings(data).map((w) => `<div class="meta">\u26a0 ${escapeHTML(w)}</div>`).join('')}${bubbles}</body></html>`;
}

async function exportChat() {
  if (isScreenLocked) return;
  recordUserActivity();
  // 永远导出活动账号的主窗口 (v1.5.17, 评审 P2): 旧实现取焦点窗口, 焦点在
  // 快速窗/设置窗时会导错会话或静默无结果且不给提示
  const win = profileWindows.get(state.activeProfileId);
  if (!win || win.isDestroyed()) {
    notify('Nothing to export', 'Open Muse first, then export the chat.');
    return;
  }
  const pageUrl = (() => { try { return win.webContents.getURL(); } catch { return ''; } })();
  if (!/^https:\/\/(.+\.)?(muse\.ai|meta\.ai)(\/|$)/.test(pageUrl)) {
    notify('当前页面不是聊天页', '活动账号窗口当前不在 Muse / Meta AI 聊天页面, 无法导出。');
    return;
  }
  let data = null;
  try {
    data = await scrapeChatViaPreload(win);
  } catch {
    data = null;
  }
  if (!data || !data.ok || !data.messages || !data.messages.length) {
    notify(
      'Export found no messages',
      'Could not detect chat messages on this page. Scroll the chat into view and try again.'
    );
    return;
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const { filePath, canceled } = await dialog.showSaveDialog(win, {
    title: 'Export chat',
    defaultPath: `muse-chat-${stamp}.md`,
    filters: [
      { name: 'Markdown (best for sharing with AIs)', extensions: ['md'] },
      { name: 'JSON', extensions: ['json'] },
      { name: 'HTML', extensions: ['html'] },
    ],
  });
  if (canceled || !filePath) return;
  const ext = path.extname(filePath).toLowerCase();
  const content =
    ext === '.json' ? exportJSON(data) : ext === '.html' ? exportHTML(data) : exportMarkdown(data);
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  notify(
    'Chat exported',
    `${data.messages.length} messages saved to ${path.basename(filePath)}. Click to open the folder.`,
    () => shell.showItemInFolder(filePath)
  );
}

// 经 preload 隔离世界执行聊天抓取 (v1.5.14): 此前主进程用 executeJavaScript
// 调主世界的 window.museExport, 等于必须把抓取桥暴露给网页主世界, 页面脚本
// 可见可调用。现在桥已删除, 改为主进程发请求、preload 在隔离世界抓取后回传。
function scrapeChatViaPreload(win, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const wc = win.webContents;
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcMain.removeListener('muse-export:result', onResult);
      resolve(val);
    };
    const onResult = (e, payload) => {
      if (e.sender !== wc) return;
      done(payload && payload.ok ? payload.data : null);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    ipcMain.on('muse-export:result', onResult);
    wc.send('muse-export:scrape');
  });
}

// ---- tray -----------------------------------------------------------------
const prettyHotkey = (acc) => String(acc || '').replace('CommandOrControl', 'Ctrl');
function buildTrayMenu() {
  if (!tray) return;
  const lang = state.locale || 'en';
  const t = I18N_MAIN[lang] || I18N_MAIN.en;

  if (isScreenLocked) {
    const templateLocked = [
      {
        label: lang === 'zh-CN' ? '🔒 解锁 Muse 客户端...' : '🔒 Unlock Muse Client...',
        click: () => {
          if (lockWindow && !lockWindow.isDestroyed()) {
            lockWindow.show();
            lockWindow.focus();
          } else {
            createLockWindow();
          }
        },
      },
      { type: 'separator' },
      {
        label: t.quitMuse || '退出',
        click: () => {
          app.quitting = true;
          app.quit();
        },
      },
    ];
    tray.setContextMenu(Menu.buildFromTemplate(templateLocked));
    return;
  }

  const otherSite = state.site === 'muse' ? SITES.meta : SITES.muse;
  const loginSettings = app.getLoginItemSettings();

  const profileItems = state.profiles.map((p) => ({
    label: p.name,
    type: 'radio',
    checked: p.id === state.activeProfileId,
    click: () => switchProfile(p.id),
  }));

  let currentHostname = 'muse.ai';
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      currentHostname = new URL(mainWindow.webContents.getURL()).hostname;
    }
  } catch { /* ignore */ }

  const template = [
    { label: t.openMuse, click: showMainWindow },
    { label: t.quickChat(prettyHotkey(state.hotkeys.quick)), click: toggleQuickWindow },
    { label: t.switchTo(otherSite.name, prettyHotkey(state.hotkeys.site)), click: toggleSite },
    ...(state.lock && state.lock.enabled ? [{
      label: lang === 'zh-CN' ? `🔒 锁定客户端  (${prettyHotkey(state.hotkeys.lock)})` : `🔒 Lock Client  (${prettyHotkey(state.hotkeys.lock)})`,
      click: () => lockScreen(),
    }] : []),
    { type: 'separator' },
    {
      label: lang === 'zh-CN' ? `账号管理 (当前: ${activeProfile().name})` : `Accounts (Current: ${activeProfile().name})`,
      submenu: [
        {
          label: t.openAccountHub,
          click: () => {
            showMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('account:open-hub');
            }
          },
        },
        { type: 'separator' },
        ...profileItems,
        { type: 'separator' },
        { label: t.nextAccount(prettyHotkey(state.hotkeys.metaAccount)), click: nextAccount },
        { label: t.addAccount, click: () => addProfile() },
        { label: t.signOutFrom(currentSite().name), click: signOut },
      ],
    },
    {
      label: t.sessionTools,
      submenu: [
        { label: t.exportChat(prettyHotkey(state.hotkeys.export)), click: exportChat },
        { type: 'separator' },
        { label: t.muteMic(prettyHotkey(state.hotkeys.mic)), click: toggleMic },
        { label: t.muteSpeaker(prettyHotkey(state.hotkeys.speaker)), click: toggleSpeaker },
      ],
    },
    { type: 'separator' },
    {
      label: t.preferencesMenu,
      submenu: [
        { label: t.customizeHotkeys, click: () => openHotkeySettings() },
        { label: t.openDataDir, click: () => shell.openPath(app.getPath('userData')) },
        { label: t.resetGoogleSession, click: promptResetGoogleSession },
        { type: 'separator' },
        {
          label: t.appearance(state.theme === 'light' ? t.lightMode : state.theme === 'system' ? t.systemMode : t.darkMode),
          submenu: [
            { label: t.darkMode, type: 'radio', checked: state.theme === 'dark', click: () => setAppTheme('dark') },
            { label: t.lightMode, type: 'radio', checked: state.theme === 'light', click: () => setAppTheme('light') },
            { label: t.systemMode, type: 'radio', checked: state.theme === 'system', click: () => setAppTheme('system') },
          ],
        },
        {
          label: t.language,
          submenu: [
            { label: t.langEn, type: 'radio', checked: (state.locale || 'en') === 'en', click: () => setAppLocale('en') },
            { label: t.langZh, type: 'radio', checked: state.locale === 'zh-CN', click: () => setAppLocale('zh-CN') },
          ],
        },
        {
          label: t.autoHideButtons,
          type: 'checkbox',
          checked: !!(state.ui && state.ui.autoHideButtons),
          click: (item) => setUIAutoHide(item.checked),
        },
        { type: 'separator' },
        {
          label: t.runOnStartup,
          type: 'checkbox',
          checked: loginSettings.openAtLogin,
          click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
        },
        { label: t.checkUpdates, click: () => checkForUpdates(true) },
        ...(isUpdateDownloaded()
          ? [{ label: t.restartInstall, click: installUpdateAndRestart }]
          : []),
      ],
    },
    { type: 'separator' },
    {
      label: t.quitMuse,
      accelerator: 'CmdOrCtrl+Q',
      click: () => {
        app.quitting = true;
        app.quit();
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  const iconPath = path.join(__dirname, 'assets', 'tray.png');
  let icon;
  try {
    icon = nativeImage.createFromPath(iconPath);
  } catch {
    icon = undefined;
  }
  tray = new Tray(icon);
  tray.setToolTip('Muse');
  buildTrayMenu();
  tray.on('click', showMainWindow);
}

// ---- app lifecycle ----------------------------------------------------------
app.on('second-instance', showMainWindow);

app.whenReady().then(async () => {
  createMainWindow();
  createTray();
  registerHotkeys();
  state.profiles.forEach((p) => ensureSessionHandlers(p.id));
  setupAutoUpdate();
  startAutoLockTimer();
  app.on('browser-window-focus', () => recordUserActivity());
  if (state.lock && state.lock.enabled && state.lock.hash) {
    lockScreen();
  }
});

app.on('window-all-closed', () => {
  // Keep running in the tray; quit explicitly from the tray menu.
});

let isFlushingOnQuit = false;
app.on('before-quit', async (e) => {
  if (!isFlushingOnQuit) {
    e.preventDefault();
    isFlushingOnQuit = true;
    console.log('[App] Flushing state and session cookies before exit...');
    saveState();
    await flushAllSessions();
    app.quitting = true;
    app.quit();
  }
});

app.on('will-quit', () => {
  if (autoLockTimer) clearInterval(autoLockTimer);
  globalShortcut.unregisterAll();
});

// 仅供本地冒烟测试引用内部纯函数; Electron 运行时忽略该导出。
try { module.exports = { sanitizeWindowBounds, ensureBoundsVisible, isValidHostname, isTrustedIpcSender, isPortableWindowsBuild, childWindowsByProfile, pendingWindowNav, MAX_RESIDENT_PROFILE_WINDOWS, sanitizeAndMergeState, defaultLock, hashPassword, verifyPassword, unlockScreen, lockScreen, isScreenLocked: () => isScreenLocked, getInternalState: () => state }; } catch {}
