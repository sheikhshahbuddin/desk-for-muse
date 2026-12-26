# Desk for Muse

**Unofficial lightweight multi-account Linux desktop client for [muse.ai](https://muse.ai) and [meta.ai](https://meta.ai).**

One account in RAM. Isolated profiles. No telemetry. No automation.

> Desk for Muse is an independent open project. It is **not affiliated with,
> endorsed by, or connected to Meta**. Muse and Meta AI are services of Meta;
> this app simply opens them in a dedicated, hardened desktop window. Sign in
> with your own account, inside the app, on the genuine service pages.

## Why

Meta ships official Muse desktop apps for macOS and Windows, but not Linux.
Linux users are left with a browser tab — and browsers make multiple accounts
painful. Desk for Muse gives Linux users a proper desktop home for Muse:

- **Multiple accounts, fully isolated** — each profile has its own cookies,
  storage and login. Accounts can never mix.
- **One account in RAM** — only the active profile's page stays alive;
  switching destroys the previous view (login persists). Built for modest
  hardware: it runs comfortably on a 3.8 GB RAM laptop.
- **Account safety first** — encrypted cookie storage (Electron
  `EnableCookieEncryption` fuse + Linux keyring), truthful Linux identity
  (no browser impersonation), sandboxed pages, navigation allowlist,
  permission gating, and a real lock screen that tears the page down.
- **No risky machinery** — no proxy-per-account, no auto-clicking approvals,
  no session cloning, no quota scraping, no telemetry, no sync to third
  parties. Those features were deliberately removed, code and all.

## Features

### Available now (clean builds)

- Multi-account dock with groups, aliases, colors, pinning
- muse.ai / meta.ai switching (`Ctrl+Shift+M`)
- Quick chat popup (`Ctrl+Shift+Space`), tray icon, rebindable hotkeys
- Dark / Light / System themes
- Chat export to Markdown / HTML / JSON (private file permissions)
- Master-password lock with renderer teardown and idle auto-lock
- Downloads with save dialog, OAuth popup handling, WebRTC protection
- Sequential account switching with awaited cookie flush; no routine
  cache clearing
- Safe first-run defaults: system theme, English UI, lock off

### Coming next (see [ROADMAP.md](ROADMAP.md))

- Account rail + permanent identity header (never message from the wrong
  account again)
- Protected Profile for your main account
- Local Scratchpad so drafts survive account switches
- Quick chat reusing the live view (no second renderer)
- Security dashboard, cache manager, study-notes export templates
- `.rpm`, portable tarball, ARM64 builds, signed GitHub Releases

## Install

Prebuilt packages are published with SHA256 checksums. Verify before
installing: `sha256sum -c SHA256SUMS`.

**Debian / Ubuntu / Kali / Mint (.deb, recommended):**

```bash
sudo apt install ./muse-desktop_<version>_amd64.deb
```

**Any distro (AppImage):**

```bash
chmod +x Muse-<version>.AppImage
./Muse-<version>.AppImage
```

AppImage needs FUSE/libfuse2; without it use
`./Muse-<version>.AppImage --appimage-extract-and-run`.

**For real cookie encryption**, install a keyring (Kali/Debian/Ubuntu):

```bash
sudo apt install gnome-keyring libsecret-1-0
```

Then log out and back in once so the keyring unlocks with your session.

Data lives in `~/.config/Muse`. Never share that folder — it holds your
signed-in sessions.

## Security notes

- The wrapper makes no network requests of its own: no analytics, no update
  polling, no crash uploads, no remote configuration. The selected service
  (muse.ai / meta.ai) uses the network as it normally would.
- Remote pages run sandboxed with no Node access and no privileged bridge.
  Microphone/camera/notifications are gated to the service origins;
  clipboard-read is denied.
- The lock screen is a local privacy lock, not disk encryption. For a stolen
  laptop, use full-disk encryption (LUKS).
- Cookie encryption is one-way: once a profile has run with encryption on,
  do not open it with an old unencrypted build.

See [SECURITY.md](SECURITY.md) for the full model and
[docs/DESIGN.md](docs/DESIGN.md) for the design specification.

## Origins and license

Desk for Muse began as a cleaned-up fork of
[xusofty-cyber/muse-ai-Desktop](https://github.com/xusofty-cyber/muse-ai-Desktop)
(v1.5.34), with the automation, proxy, sync and session-transfer machinery
removed and the security model hardened. Upstream's README states MIT, but
the upstream repository contains no LICENSE file and its package metadata
says UNLICENSED, so redistribution rights are **not yet confirmed**. Until
that is clarified — or the implementation is replaced with an independent
one — treat this repository as source-available for inspection, not as
MIT-licensed. Attribution to the original author is preserved in the code
history.

## Status

Early, actively developed. Current clean build: **1.5.34-clean.2**
(Linux x86_64, .deb + AppImage). The clean codebase lives in this
repository on `main`; Phase 2 (account rail, scratchpad, protected
profile) is in progress. Releases will follow on the Releases page.
