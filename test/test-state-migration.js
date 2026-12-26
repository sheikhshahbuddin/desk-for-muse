'use strict';
// Personal-fork migration test: an old-shape app-state.json (with removed
// proxy/Mihomo/Feishu/automation/exit-monitor fields) must load without
// crashing, strip those fields (including secrets), and preserve profiles,
// lock settings and kept hotkeys.
const assert = require('assert');
const Module = require('module');
const origLoad = Module._load;
Module._load = function (request, ...args) {
  if (request === 'electron') {
    return { app: { getLocale: () => 'en-US', getPath: () => process.env.STATE_TEST_DIR || '/tmp' } };
  }
  return origLoad.call(this, request, ...args);
};
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sanitizeAndMergeState, DEFAULT_HOTKEYS, loadState } = require('../src/state');

const old = {
  site: 'muse',
  theme: 'light',
  locale: 'en',
  activeProfileId: 'acc_1',
  accountGroups: ['默认群组', 'Work'],
  profiles: [{
    id: 'acc_1', name: 'Main', color: '#3b82f6', group: 'Work', purpose: '',
    usagePercent: 10, usageText: '', tokenResetAt: '2026-12-27 10:00:00', status: 'normal',
    proxyQueue: ['node1'], proxyStrategy: 'fallback', proxyMode: 'mihomo',
    proxyCustom: { type: 'http', host: '127.0.0.1', port: 7897 },
  }],
  hotkeys: { quick: 'CommandOrControl+Shift+Space', automation: 'CommandOrControl+Shift+A' },
  automation: { enabled: true, autoAllowAll: true, actions: { code_execution: true }, sites: {}, siteActions: {} },
  proxy: { mode: 'custom', enabled: true, type: 'http', host: '127.0.0.1', port: 7897 },
  mihomo: { enabled: true, subscriptionUrl: 'https://example.invalid/sub?token=SECRET', sources: [], cachedProxies: [{ name: 'n' }] },
  feishu: { enabled: true, appSecret: 'SECRET', appId: 'x' },
  exitMonitor: { enabled: true, exits: { acc_1: '1.2.3.4' } },
  lock: { enabled: true, hash: 'abc', salt: 'def', autoLockEnabled: true, idleMinutes: 15 },
  ui: { autoHideButtons: true, dockPinned: false, webrtcProtection: true },
};

const merged = sanitizeAndMergeState(old);
for (const key of ['feishu', 'automation', 'proxy', 'mihomo', 'exitMonitor']) {
  assert.strictEqual(merged[key], undefined, `${key} must be stripped`);
}
assert.strictEqual(merged.hotkeys.automation, undefined, 'automation hotkey stripped');
assert.strictEqual(merged.hotkeys.quick, DEFAULT_HOTKEYS.quick);
assert.strictEqual(merged.profiles.length, 1);
assert.strictEqual(merged.profiles[0].name, 'Main');
for (const key of ['proxyQueue', 'proxyStrategy', 'proxyMode', 'proxyCustom']) {
  assert.strictEqual(merged.profiles[0][key], undefined, `profile ${key} stripped`);
}
assert.strictEqual(merged.lock.enabled, true);
assert.strictEqual(merged.lock.hash, 'abc');
assert.strictEqual(merged.theme, 'light');
assert.ok(!JSON.stringify(merged).includes('SECRET'), 'no legacy secrets carried forward');

// Empty / fresh state still works
const fresh = sanitizeAndMergeState({});
assert.strictEqual(fresh.profiles.length, 1);
assert.strictEqual(fresh.lock.enabled, false);


// --- clean.2: .bak/.bak2 fallback cannot resurrect removed features ---
function withStateDir(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-state-test-'));
  process.env.STATE_TEST_DIR = dir;
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  try { return fn(dir); } finally {
    delete process.env.STATE_TEST_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const legacyJson = JSON.stringify(old);

// Corrupted primary + legacy .bak (removed features enabled) -> stripped
withStateDir({ 'app-state.json': '{corrupt', 'app-state.json.bak': legacyJson }, (dir) => {
  const loaded = loadState();
  for (const key of ['feishu', 'automation', 'proxy', 'mihomo', 'exitMonitor']) {
    assert.strictEqual(loaded[key], undefined, `fallback ${key} must be stripped`);
  }
  assert.strictEqual(loaded.profiles[0].name, 'Main');
  assert.ok(!JSON.stringify(loaded).includes('SECRET'), 'fallback secrets stripped');
  const rewritten = fs.readFileSync(path.join(dir, 'app-state.json'), 'utf8');
  assert.ok(!rewritten.includes('SECRET'), 'rewritten primary has no legacy secrets');
});

// Corrupted primary + corrupted .bak + legacy .bak2 -> stripped
withStateDir({
  'app-state.json': '{corrupt',
  'app-state.json.bak': 'not json at all',
  'app-state.json.bak2': legacyJson,
}, () => {
  const loaded = loadState();
  assert.strictEqual(loaded.feishu, undefined);
  assert.strictEqual(loaded.profiles[0].proxyMode, undefined);
  assert.ok(!JSON.stringify(loaded).includes('SECRET'));
});

// Legacy primary loads fine and the .bak it writes is sanitized, not raw
withStateDir({ 'app-state.json': legacyJson }, (dir) => {
  const loaded = loadState();
  assert.strictEqual(loaded.automation, undefined);
  const bak = fs.readFileSync(path.join(dir, 'app-state.json.bak'), 'utf8');
  assert.ok(!bak.includes('SECRET'), '.bak written sanitized');
  assert.ok(!bak.includes('feishu'), '.bak has no removed-feature keys');
});

// Unknown top-level keys do not survive the allowlist
const withJunk = sanitizeAndMergeState({ ...old, someFutureSecret: 'SECRET', telemetry: { enabled: true } });
assert.strictEqual(withJunk.someFutureSecret, undefined);
assert.strictEqual(withJunk.telemetry, undefined);

console.log('test-state-migration: all assertions passed');
