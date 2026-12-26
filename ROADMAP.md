# Roadmap

Desk for Muse ships in phases. Each phase is independently installable
and usable. Account safety, low RAM and daily usability outrank features.

## Phase 1 — Secure clean edition ✅ (1.5.34-clean.2)

- [x] Remove Auto-Allow automation and its hotkey (code deleted)
- [x] Remove Mihomo/per-account proxy, subscriptions, exit-IP monitoring
- [x] Remove Feishu sync and embedded CLI
- [x] Remove session cloning, cookie backup export/import, clipboard dump
- [x] Truthful Linux user-agent; no browser impersonation
- [x] Restore Chromium defaults (no forced GPU/network/identity switches)
- [x] Sequential account switching, awaited cookie flush, no routine
      cache clearing, one resident profile window
- [x] Cookie-encryption fuse enabled and verified in packaged binaries
- [x] Allowlist state migration; removed settings cannot resurrect from
      old backups
- [x] Lock screen tears down remote views; tray limited while locked
- [x] .deb + AppImage with SHA256 checksums
- [ ] Code import into this repository
- [ ] Signed releases (detached signature over SHA256SUMS)
- [ ] License clarification with upstream, or independent reimplementation

## Phase 2 — Polished daily driver

- [ ] Account rail (56 px) at far left beside the website sidebar, accounts
      in the lower section (below the website's "+" line), add-account and
      app settings at the rail bottom; auto-hide by default with an
      always-on setting; theme-matched colors. Expanded profile drawer
      with groups/search
- [ ] Permanent identity header showing active account and host
- [ ] Protected Profile (extra confirmation for removal/sensitive settings)
- [ ] Quick chat reusing the live view (no duplicate renderer)
- [ ] Local Scratchpad: per-profile drafts that survive switching
- [ ] Security dashboard (keyring, cookie encryption, legacy data status)
- [ ] Cache manager with per-profile sizes
- [ ] Study-notes export (Markdown with course/topic/date)
- [ ] First-run onboarding (welcome, storage check, profile setup)
- [ ] XFCE desktop-lock integration, crash recovery
- [ ] Performance validation on low-end hardware
      (targets: ≤520 MiB idle PSS, ≤180 MiB locked/tray, ≤3 s switch)

## Phase 3 — Universal Linux + student tools

- [ ] `.rpm` (Fedora/openSUSE), portable tarball, ARM64 builds
- [ ] GitHub Releases with signed checksums and changelog
- [ ] Screenshot-to-chat with preview and redaction
- [ ] Local search over intentionally saved notes
- [ ] Accessibility pass (keyboard flow, 150% scaling, reduced motion)
- [ ] Rename/rebrand with data migration from `~/.config/Muse`
- [ ] Evaluate Tauri/WebKitGTK prototype against Electron baseline
      (adopt only if login/streaming/isolation pass and RAM improves ≥25%)

## Never

These will not be built, by design:

- Auto-clicking approvals or any account automation
- Per-account proxies, exit-IP monitoring, account rotation
- Session cloning, cookie import/export, full-session backups
- Quota/token-balance scraping
- Telemetry, analytics, remote configuration, silent updates
- User-agent impersonation or other identity tricks
- Unofficial local PC-control bridges for the cloud agent
