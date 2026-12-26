# Desk for Muse · Kali edition

**Product and engineering handoff · 26 December 2026 · Proposed v1**

Working name only. Use an original icon and the subtitle “Unofficial Linux client”. The goal is to put the right account in front of the student, keep a single site view alive, and make it clear when work might be lost. The first release is a private prebuilt application for Kali Rolling x86_64, X11 and XFCE. Nothing here requires a local build.

## 1. Product contract

- One shell owns profile selection, permissions, local files and lock state. One remote workspace is active. The only temporary second remote view allowed is a constrained login popup for that same profile.
- A profile is a separate browser storage container. The user chooses its alias. Neither the alias nor a star verifies which identity signed in. Never scrape account balances, guess login identity, rotate accounts or choose a paid account automatically.
- The wrapper makes no background network requests of its own. No analytics, online probes, external fonts, update polling, crash uploads or remote configuration. The selected site and its dependencies still use the network. A site may upload a file as soon as the user selects it. Explain this before attachment.
- A site task may continue in Meta’s cloud after a view closes. Switching, locking or quitting only affects the local client. No background notification promises for sleeping profiles.
- Default to the normal browser for the valuable account until terms, storage, signing and compatibility checks pass. Use synthetic test pages for automated testing. Use a lower-stakes, permitted account for manual sign-in checks. Keep all real profile data out of CI.

### Findings to act on before release

Review scope is selected source files on [andres-kali at 65ed703](https://github.com/sheikhshahbuddin/muse-ai-Desktop/commit/65ed7034782ad351216b31d529c87799b881583e). Recheck the final diff and unpacked packages. The owner measured about 495 MB total PSS, a one-core CPU snapshot, 363 MB installed, 87 MB data and 1–2 second returns. These are baseline reports, not fresh benchmarks.

| Area | Observed in the branch | Required change |
|---|---|---|
| [Main process](https://github.com/sheikhshahbuddin/muse-ai-Desktop/blob/andres-kali/main.js) | A new window can load before the previous one dies. Cookie flush and cache clearing run without waiting. Quick Chat loads another remote window. | Serialize switches, await flush, remove routine cache clearing and reuse the current view. |
| Runtime identity | Windows browser UA strings and overrides for GPU, QUIC, TLS features and AutomationControlled | Restore supported Chromium defaults throughout popup and login paths. If login is refused, offer the normal browser. No UA tricks. |
| IPC | A shared sender predicate accepts some owned remote main frames and local file URLs. | Assign different capabilities to shell, lock and site. Sender validation alone does not justify a privileged capability. |
| [Export preload](https://github.com/sheikhshahbuddin/muse-ai-Desktop/blob/andres-kali/preload-chat-export.js) | Contains proxy-related offline actions, automation code and history scrolling. | Remove the preload. Implement selection-only export from a native context menu. |
| [Settings](https://github.com/sheikhshahbuddin/muse-ai-Desktop/blob/andres-kali/src/state.js) | Removed modules participate in defaults and backup recovery. | Migrate via an allowlist. Apply the same validator to primary and fallback state. Never restore a removed option. |
| [Packaging](https://github.com/sheikhshahbuddin/muse-ai-Desktop/blob/andres-kali/package.json) | Old publish destination, bundled binaries and modules, UNLICENSED, three packaged locales. | Remove upstream publishing, legacy binaries and stale scripts. Audit [post-install](https://github.com/sheikhshahbuddin/muse-ai-Desktop/blob/andres-kali/scripts/linux-after-install.sh) including sandbox mode, alternatives and AppArmor changes. |

## 2. Screens and interaction

### Workspace

Design first for 1366 × 768 and verify 1024 × 600. Keep XFCE window controls, snapping and Alt+Tab. An opaque 44 px header stays outside the webpage. Left to right it shows “★ Main · Personal”, the actual top-level host, a Muse / Meta AI selector, then Compact, Notes and Lock. At narrow widths collapse optional commands into More. Show the actual origin during sign-in. Never let page content hide the identity strip. Disable page-initiated fullscreen by default.

When only one profile exists, show an account button with Add profile in its menu. Once a second profile exists, a 56 px rail holds 36 px monograms, Add and Settings. Its 224 px expanded drawer overlays the site with groups, searchable aliases and explicit Active / Sleeping / Needs sign-in states. Show Needs sign-in only when confirmed. Reorder manually. Keep pinned positions fixed. The main account gets a star, a name and a distinct border. No email addresses, balances, titles or profile names in OS-level UI by default.

Use system UI fonts at 14 px with 20 px line height, 8 px spacing, 8 px corner radii and visible 2 px focus rings. Light uses #F6F8FA, #16212D and #1557B0. Dark uses #15191F, #EDF2F7 and #8DBBFF. Check text contrast at 4.5:1. Follow system preference with explicit Light and Dark overrides. Change the shell and supported color preference only. Avoid site CSS injection. Allow 100–150% scaling, keyboard traversal and reduced motion. Animate the selection marker for 120 ms at most. Keep the shell still during loading.

### First run and exceptional states

| Screen | Copy and primary actions |
|---|---|
| Welcome | “Your accounts stay separate on this PC. Chats run on the selected service.” Explain unofficial status and local storage. Continue to Storage. |
| Storage | Separate rows for Keyring, Cookie protection and Existing data. Report Verified / Unavailable / Legacy data may remain. Offer Retry, Temporary session or Quit. Never ask for the desktop keyring password inside the app. |
| Existing installation | “One profile found. Keep the current sign-in or sign in again in new storage.” Explain migration trade-offs before opening the old partition. Preserve the existing lock gate. |
| No profiles | Add profile → alias and optional color → service → sign in on the genuine page → user confirms alias. Skip the tour. |
| Account switch | “Switch Main to College? Unsent text and uploads may be lost.” Stay is the default. Offer Save selection if text was explicitly selected, then Switch. For a known active transfer, offer Wait or Cancel transfer and switch. |
| Offline | “You’re offline. Nothing is queued.” Retry and Local drafts. Preserve an already loaded composer behind a banner where possible. Distinguish DNS, TLS, blocked redirect and expired session. Never retry a submission. |
| Locked | Plain neutral surface, password field, Unlock and Quit. No site, recent title, profile, thumbnail, notification text or tray action revealing identity. |
| Crash | “The page closed. Check the last message before retrying.” Reopen site home, Diagnostics or Quit. Never repeat an action. |

Quick Chat is compact mode of the current window, approximately 460 × 600, restoring monitor, bounds and maximized state on exit. If the site needs more width, expand it. Keep the account visible. Do not create a chat or send a prompt on open. Escape closes local overlays first. Never consume Escape intended for the website. Returning from the tray while locked shows the lock view only.

**Settings** group Profiles, Appearance, Privacy & lock, Shortcuts, Files & storage, and About & diagnostics. Include per-profile cache size, clear HTTP cache, sign out on site, and separately confirmed removal of local data. Explain the scope of both services. Closing the last window quits by default. Offer tray mode only when a tray is available. In tray mode, Close locks and unloads the page, with a prior warning for manual close. Ordinary minimize keeps the current page alive until idle lock.

| Binding | Scope and behavior |
|---|---|
| Ctrl+Shift+Space | Opt-in global Quick Chat. Show conflicts and allow rebinding. |
| Ctrl+Shift+L | App lock. Optional global binding. |
| Ctrl+Shift+P / Ctrl+1…9 | Local profile picker / select fixed position through the same switch guard. |
| Ctrl+Shift+M | Local service switch through the same guard. |
| Ctrl+Shift+E | Export current selection via review. Disable without a selection. |
| Ctrl+, / Ctrl+Q | Settings / full quit. |

Respect composition and website shortcuts. Provide menu equivalents and a shortcut editor. Remove Ctrl+Shift+A registration and old saved mappings.

## 3. Runtime design

### Process boundaries

Use the current supported Electron line with a pinned patched version. A BrowserWindow hosts the packaged local shell in a dedicated non-persistent session. Attach a sandboxed WebContentsView for remote content. In Phase 1 native menus and a single reused account window can provide the same controls while the shell is being built. Keep the native window manager frame. Do not hide a second browser behind the shell. Hide or detach a native child view before showing local overlays that cover its bounds. HTML z-index cannot be relied on across native views.

Main owns ProfileStore, WorkspaceController, SessionPolicy, LockController, FileBroker and Diagnostics. Implement these as modules in one process. Do not start daemons. Use the default Chromium GPU and network architecture. A single page can require multiple renderer processes. The useful invariant is one workspace, measured together with the full process tree.

Use the existing Linux userData path and stable app identity. Resolve the actual XDG location, normally `~/.config/Muse`, before the single-instance lock. Reject concurrent ownership by the other format. Keep existing `persist:muse-<id>` names exactly, including case. Validate legacy IDs against the existing safe grammar and require uniqueness. Use a random UUID for new IDs. Never bind storage to an alias, list position or email. Use separate non-persistent partitions for temporary profiles, forgotten on exit. Do not offer temporary-to-persistent cookie conversion.

A profile owns both services to preserve existing behavior. Muse and Meta AI may share sign-in state through identity providers within that profile. If independent identities are required, use separate profiles. Track last service by profile. Keep only a service enum by default, no arbitrary URLs. Keep schema version, ID, alias, color, group, order, starred status, last service, settings and lock verifier in validated local state. Main is the sole writer. Use private modes, exclusive temporary files, fsync, atomic rename and directory sync. Never silently reset unreadable lock or profile state. Offer recovery or quit. Keep one validated, sanitized prior settings generation. Do not copy legacy secrets into new backups.

### Switch protocol

1. Accept a local intention while unlocked. Acquire a switch mutex and mint a generation number. Ignore repeated clicks or retain only the latest unconfirmed request. A lock invalidates every outstanding generation.
2. Confirm source and target. Never infer that the website has saved a draft. Cancel returns to the same page. Abort an in-progress login only after confirmation.
3. Block new actions, dismiss pending grants and close owned popup windows. Resolve known transfers. Hide the old page behind a local “Opening College…” panel. Keep the committed identity unchanged.
4. Await cookies.flushStore() with a bounded deadline, initially two seconds. Request session.flushStorageData() for DOM storage. This is no guarantee for site drafts, in-flight requests, IndexedDB transactions or session-only cookies. On flush failure show Stay / Retry / Continue with possible sign-in loss. A security lock always wins.
5. Close the old webContents explicitly, await destruction and detach references. Close remaining old-session connections where appropriate. Do not clear HTTP cache here. Restrict inactive profile requests and deny worker permissions. Test previously registered workers and established sockets. Closing a view does not unload the entire Session.
6. Install handlers before the first target request. Bind the exact Session and load only the configured service home. Revalidate generation, ownership and origin on every async result. Commit active ID and header together with reveal. On failure show a local error labelled with the target and an explicit way back. No hidden second instance.
7. If strict inactivity cannot be verified, offer Lock & Quit for full process shutdown. If a later requirement demands zero background activity on every switch, evaluate a full application restart per switch with explicit measurements.

### IPC and origins

- Package a dedicated app scheme with a fixed resource map, no traversal or remote fetch, and a restrictive CSP. For remote pages use sandbox, contextIsolation and webSecurity, disable Node and webviewTag, and expose no privileged preload API. Deny arbitrary shell navigation and unexpected webContents creation.
- Shell preload exposes typed calls only. Examples are profiles.list(), workspace.select(id, service), lock.now(), files.exportSelection(format). Lock view can only request unlock and quit. No generic invoke, URL opener, filesystem path, cookie method or eval. Check exact owning webContents, current main frame, packaged origin, role, schema, size, generation and lock state in main. Recheck after dialogs and before side effects.
- Treat https://muse.ai and https://www.meta.ai as starting top-level origins. Verify redirects in a clean manual login before freezing policy. Compare parsed origin including port. Reject credentials and unapproved schemes. Check loadURL wrappers, navigation events, redirects, popups and final committed navigation. Restrict login exceptions to tested HTTPS origins and paths, a single initiating profile and a short lifetime. No blanket `*.meta.com` trust. No weakening certificate validation.
- Default-deny window creation. Use one managed same-session login popup with visible host and no bridge when necessary. Show a user-confirmed destination for ordinary external HTTPS links. Do not forward OAuth redirects, sensitive query strings or custom schemes to shell.openExternal. Browser fallback opens the clean service homepage in a separate browser session.
- Top-level navigation restrictions and subresource policy differ. The site may require CDNs, APIs, embedded frames and sockets. Measure required destinations on synthetic or permitted test accounts. Do not claim only two hosts receive traffic. No TLS interception.
- Install both permission check and request handlers on every session. Default deny, including clipboard read, screen capture, location, USB, serial, HID and untrusted frames. Allow microphone or camera only after an explicit prompt for a verified active top frame. Bind grants to the current document. No notification permission by default. Retain conservative WebRTC handling if tested with voice. Never silently loosen it.

## 4. Account protection and storage

### Two separate release checks

**First, verify the binary.** Set FuseV1Options.EnableCookieEncryption at packaging time and inspect the actual packaged Electron executable in both formats. The default is off. Consider disabling RunAsNode, EnableNodeOptionsEnvironmentVariable and EnableNodeCliInspectArguments after dependency tests. Disable remote debugging in production and refuse unsafe launch options. Avoid claiming Linux ASAR integrity based on Windows or macOS fuses.

**Second, verify the environment.** On Kali XFCE check for the Secret Service daemon, libsecret client and working unlock. Typical Debian packages are gnome-keyring, libsecret-1-0 and libpam-gnome-keyring. Password login with working PAM integration is preferable. Auto-login can leave the keyring locked. Never use an empty password or force plaintext. After Electron is ready, check the selected backend and encryption availability, then round-trip a non-secret test value across restarts. Treat basic_text, unknown, failed unlock and unavailable service as unverified. An app-secret round trip is distinct from testing Chromium’s cookie store.

Before a real profile opens, test each signed build on a disposable user account with a synthetic persistent cookie set by a local fixture. Quit cleanly, inspect only that fixture’s closed database for an empty plaintext value and populated encrypted value, restart with the right keyring and confirm the fixture works. Test a locked or missing keyring and verify the app refuses persistent opening. Do not read, display, copy, export or reinsert anyone’s real cookies. Database columns alone cannot establish key strength.

**Migration choice** is explicit, before creating the legacy session.

| Mode | Behavior |
|---|---|
| Fresh protected sign-in, recommended for Main | New random partition after checks. Reuse safe preferences and alias. Sign in manually. Leave the old partition untouched and marked as sensitive until the owner chooses cleanup. Verify the new sign-in, review old sessions through official controls, then offer scoped removal of old local data. |
| Preserve current login | Retain path, partition, storage identity and keyring identity. Explain the one-way change before first write. Old plaintext rows may remain until rewritten. No claim that all old data is protected. A new sign-in may be required. |
| Keyring unavailable | Leave persistent partitions untouched. Offer unlock guidance, temporary partition with a visible badge or browser fallback. No persistent local drafts. |

Never use an old encryption-disabled build against a migrated profile. Rollback means a compatible signed version with the same fuse and schema support, or a fresh profile. A startup lock must be enforced even when the previous run crashed. Uninstall keeps data by default. Removing a profile is distinct from revoking a server session. Avoid promises of secure erasure on SSDs.

### Lock and residual risk

When enabled, start locked before loading any remote content. Use an established salted password verifier such as scrypt with documented parameters, measured on this CPU, asynchronous verification, constant-time comparison and increasing retry delays. Preserve the legacy verifier if valid or require supervised re-enrollment after successful unlock. Never store the password or log unlock payloads.

Default idle interval is five minutes when lock is configured. Warn briefly before idle lock. A manual lock or suspend acts immediately, even with unsaved work. In main, invalidate all operations, conceal all surfaces and taskbar text, deny new IPC, cancel pending downloads and grants, stop captures, destroy remote views and children, clear the in-memory scratchpad, and limit tray commands to Unlock and Quit. Any non-cancelable native dialog must lose authority immediately. Recheck state on completion. Restart locked. Offer Lock & Quit as a stronger local shutdown. If a password is unset, offer setup or Quit instead of a fake lock.

Electron’s lock-screen event is unavailable on Linux. Probe the installed XFCE screensaver or logind session via D-Bus. Test the real desktop lock, suspend, resume and absent-service cases. Fall back to idleness and lock on resume before revealing a page. Never unlock just because the desktop unlocked.

| Threat | Useful boundary | Remaining limitation |
|---|---|---|
| Another non-root Linux user | Private user-owned directories 0700, files 0600, restrictive umask 077, normal non-root account | Shared folders, extra ACLs or an unlocked desktop can expose content. |
| Curious classmate at desk | XFCE screen lock plus app lock and generic notifications | App lock protects the interface. It cannot encrypt all files. |
| Lost powered-off laptop | LUKS covering profile data, exports and swap, protected login keyring | Cookies are only one data type. Cache, local storage, downloads, backups and hibernation may contain sensitive content. |
| Same-user script or root | Separate trusted OS session or VM for untrusted labs, no shared X display, home or clipboard | X11 clients and same-user code may access input, files or unlocked services. App isolation does not contain a compromised OS. |
| Compromised page or release | Sandboxing, zero privileged page API, narrow permissions, maintained runtime and verified signatures | Web content can still act within its own web session. A signing key compromise remains serious. |

### Files, notes and diagnostics

- **Drafts.** A local Scratchpad is scoped by profile and service. In-memory text survives ordinary switches. Display “Local only · cleared at lock or quit”. Paste into the site manually. Optional encrypted persistence uses a verified OS-backed secret store, 24-hour expiry, explicit deletion and no automatic submission. No keystroke listener, DOM polling, attachment copies or clipboard history. Warn that desktop clipboard managers can retain copied text.
- **Study notes.** Native context menu → Save selected text → preview → optional course, topic and date → Markdown, plain JSON or escaped standalone HTML. Show exact scope and allow editing before saving. Keep code blocks, omit tracking links, remote images, raw HTML execution and conversation IDs. A full conversation export depends on an official user-driven export route. No scrolling through history or hidden API calls.
- **Upload.** Prefer the site’s ordinary file picker. The wrapper cannot guarantee an extra review after a file is selected. A later screenshot helper uses explicit region selection, visible preview, crop and redaction, then a private file for manual attachment. No general desktop access for the remote page. No background capture or watching directories.
- **Download.** Check initiating contents, session, transfer type and origin in will-download. Block unexpected requests and repeated downloads. Let users choose a destination. For strict permissions stage in a private directory under an opaque name, then copy via exclusive non-following file creation with 0600. Sanitize names, decline traversal, symlinks and collisions, and never auto-run or auto-open. Explain weaker permission semantics on non-POSIX destinations. Remove canceled partials. On next start clean only known private staging entries.
- **Backup.** Keep only sanitized settings recovery. Optional JSON preferences export excludes credentials, account identifiers, chats, URLs, lock hashes, browser state and file paths. No full-session backups or imports. Private file permissions do not encrypt notes.
- **Diagnostics.** Bounded local event log, 2 × 256 KiB, 48-hour retention. Allowlist timestamp, build ID, component, coarse result code, duration and aggregate resource counts. Never serialize exceptions wholesale. Exclude aliases, URLs, paths, query strings, headers, dialogs, page text, cookies and tokens. Disable remote crash reporting and production network traces. Review OS core-dump policy separately. Export diagnostics only after local preview.
- **Recovery.** On a local shell crash, immediately conceal and close the remote view. Recreate the shell once, locked when configured. Otherwise return to the local picker. After two crashes in five minutes open local safe mode. Remote page crashes require explicit reopening. Never replay POST, payment, approval or upload. A blank page after a site change is a compatibility error, not a reason to reset session data.

## 5. Budget and release engineering

These are candidate targets to validate on the actual i5-4260U with 3.8 GB RAM and Intel HD 5000. Use the same measurement units for old and new builds. Treat a miss as a reason to investigate. Never terminate an active conversation solely to meet a target.

| Metric | Initial target | Measurement |
|---|---|---|
| Local picker / locked tray | ≤180 MiB total PSS after settling | Measure both cold and after five profiles. Offer full quit if memory stays high. |
| One idle text conversation | ≤520 MiB median, ≤650 MiB p95 | Wait 60 seconds, sample for five minutes. Stretch goal 450 MiB median. |
| Ordinary switch | <750 MiB sampled peak, ≤3 s p95 to usable page on comparable Wi-Fi | Twenty A/B switches after warm-up. Exclude human confirmation time. Measure peak at 100–250 ms intervals. |
| Retention | ≤50 MiB growth after 20 switches over warmed two-profile baseline | Compare the same page after settling. Also inspect five distinct profiles, workers and GPU memory. |
| CPU | Idle <3% of one logical CPU average, locked <1% | Sample all descendants. Isolate voice, streaming and animation workloads. |
| Disk | ≤420 MiB installed, aim ≤120 MiB per compressed download | Track HTTP cache separately, 64 MiB soft allowance per profile and 256 MiB aggregate. Warn at 1 GiB total profile data. |

Sum Pss from `/proc/<pid>/smaps_rollup` for the complete process tree using the same sampler for both builds. Record MemAvailable, swap activity and CPU time deltas. A snapshot cannot establish sustained load. Compare clean page, signed-in idle, long chat, streaming, voice, minimize and locked. Inspect renderer performance in a disposable development profile. Remove timers and injected observers before changing Chromium flags. Test stock GPU acceleration against app.disableHardwareAcceleration() on restart only if corruption or sustained stalls appear. Do not force GPU rasterization, ignore the driver blocklist or disable sandbox/site isolation. Keep background throttling. Trim cold HTTP caches while idle, never cookies, service data or IndexedDB. Disable speculative profile preloading. Retain en-US fallback and tested user locales. Locale pruning mainly reduces disk use.

**Runtime decision.** Electron is the first choice because this user already has a working Chromium session and an Electron codebase. Tauri uses WebKitGTK on Linux and can reduce package size. Measure actual whole-app PSS before any rewrite. A Tauri prototype must pass login, MFA, stream, file picker, audio, downloads, restart and profile separation on Kali, then improve median active PSS by at least 25% without hurting CPU or reliability. Compare against separate profiles in an already-running supported browser as the low-maintenance control.

**Delivery.** Build both amd64 .deb and x86_64 AppImage in isolated CI from a pinned reviewed commit and lockfile using npm ci. Require supported Electron patches. Test Electron 45 as the next baseline. Electron 44 has scheduled EOL on 2 March 2027. Do not float the package range between builds. Inspect final ASAR, unpacked files, scripts, fuses, dependencies, permissions and runtime versions. Generate a dependency inventory and third-party notices. Use separate signing credentials outside untrusted builds. Keep private builds private. Do not send source or user data to external scanning services.

Prefer .deb for integration. For direct files publish SHA256SUMS plus a detached signature covering exact filenames and hashes. Verify the signing fingerprint independently before first use. A local .deb does not inherit a signed repository’s metadata. If using an APT repository later, authenticate InRelease with a repository-scoped Signed-By key. For AppImage, verify before execution and replace only after quit. Document tested FUSE requirements and fall back to .deb if sandboxing fails. Never recommend --no-sandbox. No silent download or update. Show runtime version, support deadline and a user-opened release page. Check signatures before installation and reject incompatible downgrades.

### Release verification example

For a direct release containing both binaries, place the two packages and signed checksum manifest in an empty download folder. Start with the previously authenticated release keyring. Run the following from that folder. Both checks must succeed before installing either binary.

```bash
gpgv --keyring "$HOME/.local/share/desk-for-muse/release.gpg" SHA256SUMS.asc SHA256SUMS &&
  sha256sum --check --strict SHA256SUMS
```

This is the proposed release naming convention. Supply that public keyring separately and verify the fingerprint independently. For single-file downloads, supply individual signed checksum manifests. Never install an unlisted file.

## 6. Shippable sequence

| Phase | Deliverable | Release gate |
|---|---|---|
| 1 · Personal build | Delete automation, proxy, sync, IP monitoring, session transfer, old preloads and credentials from the active schema. Restore browser defaults. Retain profiles, native menus, compact mode, theme, selection export, lock, offline recovery and both formats. | Signed packages, sandbox verified as ordinary user, keyring matrix and migration tested, switch and lock invariants pass. Keep the paid account in the normal browser pending terms and security review. |
| 2 · Daily driver | Local header and rail, profile picker, shortcuts, visible lock integration status, Scratchpad, cache manager, Markdown templates and local diagnostics. | Real hardware budget, 20 switches, simulated disconnects, crash and resume, keyboard-only flow and 150% scaling. |
| 3 · Study tools | Optional screenshot review, search only intentionally saved notes within the selected profile, opt-in generic completion alerts for local downloads. Evaluate clean implementation if license stays unresolved. | Ship each tool separately only if it adds no idle resident service, silent upload or account scraping. Recheck license and branding before any distribution. |

### Minimum regression suite

1. Install each package as intended, launch unprivileged and verify sandbox enabled. No hidden updater, upstream publish path, legacy executable or removed shortcut. Test with an old state file containing removed features enabled and with corrupted fallback files.
2. On local HTTPS fixtures, set distinct harmless markers for A and B in cookies, local storage, IndexedDB and worker caches. Verify separation after switch, restart, logout, removal and alias rename. Never test by cloning a real session.
3. Rapid A → B → C, then lock during flush, login, file dialog, permission prompt and load. No stale grant, old view, revealed title, reopened popup, duplicate workspace or cross-account write. Test both package formats against the same single-instance lock.
4. Check denied frames, external schemes, deceptive hostnames, unapproved redirects, certificate errors, malformed IPC and a missing keyring. Every case fails closed with a recovery path.
5. Compare offline start and network loss during a send, interrupted download, slow DNS, renderer crash, full disk and power-resume. No queued send, automatic resend, profile reset or secret-bearing logs.
6. Verify no wrapper-initiated outbound traffic on the local-only screens. Inspect the final build with synthetic data. Record per-build compatibility and performance results. Do not record real session contents.

### Outstanding decisions

1. Can Main accept one fresh manual login to avoid inheriting plaintext browser data?
2. Do you normally enter a desktop password, and which XFCE locker is actually running?
3. Should closing quit immediately or keep a locked tray icon?
4. Is compact access to the current conversation enough or is a separate new conversation essential?
5. Should drafts disappear at lock, or may encrypted drafts survive up to 24 hours?

### Reference checks

- [Meta desktop download](https://ai.meta.com/muse/download/?locale=en_US), [Muse architecture](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) and [signed-in terms](https://muse.ai/terms). Public access to the terms required login during review. Ownership alone does not establish permission for multiple accounts, unofficial clients or automated extraction.
- [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses), [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage), [GNOME Keyring PAM](https://wiki.gnome.org/Projects/GnomeKeyring/Pam), [X11 trust model](https://www.x.org/guide/communication/).
- [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), [session](https://www.electronjs.org/docs/latest/api/session), [powerMonitor](https://www.electronjs.org/docs/latest/api/power-monitor), [view lifecycle](https://www.electronjs.org/docs/latest/api/base-window#resource-management).
- [Electron release schedule](https://releases.electronjs.org/schedule), [Linux update guidance](https://www.electronjs.org/docs/latest/api/auto-updater), [APT archive verification](https://manpages.debian.org/unstable/apt/apt-secure.8.en.html), [Tauri webview versions](https://v2.tauri.app/reference/webview-versions/).
- [Upstream README](https://github.com/xusofty-cyber/muse-ai-Desktop#-contributing--license) claims MIT. The reviewed fork manifest says UNLICENSED and the root LICENSE lookup returned 404. [GitHub licensing guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository) explains default rights. Obtain a clear license grant for the specific code and assets before public distribution, or implement independently from the functional specification with original assets and audited dependencies.
