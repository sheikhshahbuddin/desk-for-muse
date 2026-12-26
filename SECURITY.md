# Security

Desk for Muse is an unofficial client. Its job is to keep your signed-in
sessions separate, encrypted at rest where possible, and boring.

## Model

- **Profile isolation.** Each account is a separate Chromium storage
  partition (`persist:muse-<id>`): cookies, local storage, IndexedDB,
  service workers and cache are independent per profile. This is browser
  storage isolation — it does not hide your network identity or protect
  against a compromised operating system.
- **One live workspace.** Only the active profile's page exists in memory.
  Switching flushes cookies (awaited, bounded), destroys the previous view,
  then loads the target. Locking destroys remote views immediately.
- **Sandboxed remote pages.** `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`, no privileged preload bridge for web content.
  IPC is sender-checked and role-scoped (shell / lock / site).
- **Navigation allowlist.** muse.ai, meta.ai and verified Meta sign-in
  endpoints stay in-app; other HTTPS links open in the system browser
  after confirmation; unsafe schemes and lookalike hosts are blocked.
  Certificate validation is never weakened.
- **Permissions default-deny.** Microphone/camera prompt per use on the
  verified service origin; clipboard-read, screen capture, USB/Bluetooth/
  serial denied; notifications off by default; WebRTC non-proxied UDP
  disabled.
- **No wrapper network traffic.** No analytics, probes, update polling,
  crash uploads or remote configuration. The service itself
  (muse.ai / meta.ai) communicates as it normally would in a browser.

## Storage

- Data directory: `~/.config/Muse` (mode 0700; private files 0600).
  **Never share this folder** — it contains your signed-in sessions.
- **Cookie encryption** is enabled at build time
  (`EnableCookieEncryption` fuse, verified in the packaged binaries).
  For OS-backed keys, run a Linux keyring (GNOME Keyring + libsecret,
  or KWallet). Without one, Chromium falls back to weak `basic_text`
  protection — the app cannot fix a missing keyring for you.
- Cookie encryption migration is **one-way**. Once a profile has run with
  encryption enabled, opening it with an old unencrypted build can corrupt
  the cookie store. Roll back only to a compatible encrypted build, or
  start a fresh profile.
- The master-password lock (salted scrypt verifier, retry delays) is a
  local privacy lock. It is not data encryption. Use LUKS full-disk
  encryption for a lost/stolen machine.
- Settings backups are sanitized: no credentials, cookies, lock hashes or
  removed-feature settings are ever written to backup files. There is no
  full-session backup or import, by design.

## Threats and limits

| Threat | Defense | Limit |
|---|---|---|
| Someone at your unlocked PC | Desktop lock + app lock | Lock protects the interface, not the files |
| Other local users | 0700/0600 permissions | Shared folders/ACLs can expose data |
| Stolen powered-off laptop | LUKS + keyring | Cache/downloads also need the encrypted disk |
| Malicious website | Sandbox + allowlist + default-deny | Page still acts within its own web session |
| Compromised release | SHA256 checksums; signed releases planned | Verify checksums before installing |
| Malicious script as your user / root | Separate OS session or VM for untrusted work | App isolation cannot contain a compromised OS; X11 clients have broad access |

## Reporting

Found a security issue? Please open a GitHub issue with details that do
**not** include cookies, tokens, passwords or session data. Never paste
the contents of `~/.config/Muse` anywhere.
