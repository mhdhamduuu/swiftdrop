# SwiftDrop

Wireless photo / video / file transfer between **iPhone ↔ PC**, **Android ↔ PC** and
phone ↔ phone — from any browser, over **Wi-Fi / Internet (not Bluetooth)**, at
**original quality** (raw bytes, no compression, no re-encoding).

https://swiftdrop.area-directory.workers.dev/

**iPad / iPhone app (IPA):** https://swiftdrop.area-directory.workers.dev/SwiftDrop.ipa
(~81 KB unsigned IPA — sign with Sideloadly or AltStore, see [INSTALL.md](INSTALL.md)).
Requires iPadOS / iOS **14.3 or newer**; iPhone + iPad, portrait + landscape.

**Old iPad / iPhone (iPad 2, iOS 9–14.2, 32-bit):** there is **no 32-bit IPA** — WebRTC
does not exist on iOS 9 and current Xcode cannot build armv7/iOS 9 apps. Use
**Relay mode** instead in Safari: https://swiftdrop.area-directory.workers.dev/relay
(old browsers opened on the main page redirect there automatically). Relay mode is a
web page, not an app install; files pass through the SwiftDrop relay temporarily
(**not peer-to-peer**, max 64 MB per file, deleted after 30 minutes without activity
or when you tap **Done**). On iPad 2 you can tap **Share → Add to Home Screen** to get
an icon for it.

## Use it (any combo, same 3 steps)
1. Open the site on **both** devices (PC browser, iPhone Safari, Android Chrome).
2. One side taps **Create a session** → a 6-letter code appears.
   The other side taps **Join with a code** and types it.
3. Connected. Either side can now send — photos, videos, or any files — plus text notes.

### Saving on each device
- **iPad / iPhone app (SwiftDrop.ipa):** tap **Save** → the iOS share sheet opens
  directly → *Save Image* / *Save Video* (Photos), *Save to Files* or AirDrop.
  **View** previews photos & videos in-app. **Save all** queues the share sheet per file.
- **iPhone / iPad (Safari):** tap **Save** on the received file → it opens the preview →
  share sheet → *Save Image* / *Save Video* (goes to Photos) or *Save to Files*.
- **Android (Chrome):** tap **Save** → lands in `Download/` → gallery sees it.
- **PC:** tap **Save** → browser save dialog. Or use **Save all**.

## Features
- Photos **and** full-length videos at original quality — HEIC/JPEG stay HEIC/JPEG,
  4K videos stay 4K. Nothing is compressed or re-encoded.
- Both directions at once; queue multiple files; per-file progress, speed, cancel.
- Direct Wi-Fi path when both devices are on the same network (fastest, no Internet
  traffic); falls back to direct-over-Internet (STUN) otherwise. Encrypted (DTLS).
- Auto-save toggle, drag & drop on PC, text notes tab, live RTT + link-type display,
  Add to Home Screen (installable PWA), session codes expire in 30 min.
- **iPad touch support:** native label file pickers, 44px+ tap targets,
  `touch-action: manipulation`, in-page photo/video preview, 16px inputs (no iOS zoom),
  keyboard focus/dismiss handled, `-webkit-backdrop-filter` glass.

## Relay mode for old devices (iPad 2 / iOS 9+)

Open **https://swiftdrop.area-directory.workers.dev/relay** in Safari on **both** devices
(on iPad 2 / iOS 9 the main URL redirects there automatically because the main app's
WebRTC engine cannot run). One device taps **Create a code**, the other enters the same
6-letter code and taps **Join with code**. Pick photos/videos or any file; the other
device taps **Receive** when the file appears. **Done** deletes the relay copy.

- **Honest difference:** relay mode is store-and-forward, **not P2P**. Files are held
  temporarily in the SwiftDrop Cloudflare relay and auto-deleted after 30 minutes
  without activity (or immediately with **Done**). Max 64 MB per file, 64 files /
  256 MB per code.
- **What iPad 2 (iOS 9 Safari) can save/open:** photos — touch and hold the received
  preview (or tap **Open image**) → **Save Image** (goes to Photos). For documents tap
  **Open file** — received files are served from a normal HTTPS relay URL
  (`/api/r/<CODE>/view/<fid>`, with inline filename and range support), so Safari 9's
  native viewer can show PDFs, text, images and supported types instead of an unreliable
  `blob:` link. Videos stream with byte ranges but iOS 9 Safari cannot save them to
  Photos; arbitrary downloads (ZIP/APK/EXE/Office docs it can't preview) still cannot
  be saved on iOS 9 Safari — use a newer device/PC for those, or the IPA on iOS 14.3+.
- **Uploads from iPad 2:** the pickers open Safari's file chooser (Photos / other apps
  that provide files). Uploads are streamed in 256 KiB chunks, so the whole file is
  never held in page memory on the sending side.
- **Not tested on physical iOS 9 hardware:** this Windows machine has no iPad 2 to test
  with; the Relay page is ES5-only (checked with Acorn ECAMScript 5) and covered by a
  headless-Chrome test that emulates iPad 2's iOS 9.3.5 user agent and touch events.

## iOS app (SwiftDrop.ipa)

A tiny (~81 KB) native **WKWebView wrapper** around the same live web app — all
transfer logic stays in `public/index.html`, so web and app can never drift apart.

- `ios/project.yml` — XcodeGen spec: iOS 14.3+, iPhone + iPad (`TARGETED_DEVICE_FAMILY 1,2`),
  bundle id `com.mhdhamduuu.swiftdrop`, version 1.0.0, arm64.
- `ios/SwiftDrop/Sources/WebViewController.swift` — the whole wrapper: WKWebView,
  `WKScriptMessageHandler` `"swiftdrop"` save bridge (`save-start` / `save-chunk` /
  `save-end` / `save-abort`, 1 MiB base64 chunks → temp file → `UIActivityViewController`
  share sheet, iPad popover anchored; share sheets queued), JS alert/confirm/prompt
  panels (WKWebView shows none by default), native offline screen with retry, external
  links + `.ipa` links open in Safari, reload after web-content-process termination.
- `ios/SwiftDrop/Info.plist` — metadata, orientations, `NSLocalNetworkUsageDescription`,
  dark style, launch background `LaunchBackground`, arm64 only.
- `ios/SwiftDrop/Assets.xcassets` — `AppIcon` (1024 icon from `tools/make-icons.mjs`).
- `.github/workflows/build-ipa.yml` — builds unsigned arm64 IPA on GitHub Actions
  (`workflow_dispatch` with runner select: `macos-15` / `macos-15-intel` / `macos-14`),
  verifies bundle id / MinimumOSVersion 14.3 / families 1,2 / Assets.car / icon / lipo,
  zips `Payload/SwiftDrop.app` → `SwiftDrop.ipa` + `.sha256` artifact `SwiftDrop-ipa`.
- `tools/build-ipa.ps1` — one command: commit + push, dispatch, watch, download to `dist\`.

**Platform limit:** WebRTC inside WKWebView starts at **iOS 14.3**; an original iPad 2
(max iOS 9.3.5) cannot run WebRTC in any browser or app and cannot run this arm64 IPA.
Use Relay mode (above) on an iPad 2. See `INSTALL.md`.

Current IPA: **82,785 bytes**, SHA-256
`ceb4d1a19d340774b7ed34a544a6c190e20b9974f57af6ee373fcdaf8f2fdfa7`.

## Honest limits
- Signaling needs the internet (the Worker brokers the handshake). Media itself is P2P.
- Very restrictive networks (some office/hotel Wi-Fi, carrier CGNAT) can block direct
  P2P — no TURN relay is provided, so transfer may fail there. Home Wi-Fi always works.
- iPhone / iPad: keep the Safari tab or the app in the foreground while transferring;
  iOS suspends background apps/tabs.
- The IPA is unsigned (sign with your own Apple ID via Sideloadly/AltStore — 7-day
  free-account certificate). No App Store distribution.

## Dev
- Whole app: `public/index.html` (one file, no frameworks). Legacy relay page:
  `public/relay.html` (one ES5-only file, no frameworks/external assets).
- Worker `src/worker.js` + `Session` Durable Object: WebRTC signaling under
  `/api/s/<CODE>/...` (`sd-` DO prefix) and legacy relay storage under
  `/api/r/<CODE>/...` (`sr-` prefix; 256 KiB chunks, 64 MB/file, 256 MB/code cap,
  30-minute alarm). Finalized files can be streamed with GET/HEAD
  `/api/r/<CODE>/view/<fid>` (inline Content-Disposition, content type, single byte
  ranges via FixedLengthStream) for old Safari's native viewer; GETs never extend a
  relay's lifetime.
- Quality gates: `node smoke.js` → must print `SMOKE PASS` (includes IPA presence +
  SHA-256 checks and relay static checks); `node tools/uitest.mjs [url]` → must print
  `UI TEST PASS` (iPad-emulated headless Chrome: touch taps, real label pickers, real
  two-tab WebRTC transfer through the live relay, byte-exact downloads, preview, native
  bridge mock, old-browser redirect to Relay mode, zero JS errors; screenshots in
  `screenshots/`); `node tools/relaytest.mjs [url]` → must print `RELAY TEST PASS`
  (24 relay API checks + 33 headless-Chrome checks: streamed view endpoint with inline
  filename and byte ranges, pending view hidden, iPad 2 iOS 9.3.5 UA tab + modern tab,
  real touch pickers, 256 KiB multi-chunk upload/download, streamed link SHA-256
  compare, actual modern Download/Save byte compare, iOS-9 save guidance, Done clears
  server, old-browser redirect; screenshots in `screenshots/`).
- Icons: `node tools/make-icons.mjs` (web + iOS 1024 icon).
- IPA: `powershell -ExecutionPolicy Bypass -File tools\build-ipa.ps1` (GitHub Actions
  macOS → `dist\SwiftDrop.ipa`), then copy it + `.sha256` to `public/`.
- Local dev: `npx wrangler dev --ip 127.0.0.1 --port 8787`, test against
  `node tools/uitest.mjs http://127.0.0.1:8787` and
  `node tools/relaytest.mjs http://127.0.0.1:8787`.
- Deploy: `npx wrangler deploy`.
