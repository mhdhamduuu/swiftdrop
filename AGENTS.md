# SwiftDrop — agent notes

**What it is:** wireless transfer of photos / videos / any files between iPhone, Android
and PC, in any direction, from any browser. WebRTC peer-to-peer over Wi-Fi (or Internet
via STUN when not on the same network) — **NOT Bluetooth**. Files move as original bytes:
no compression, no re-encode, no quality loss. Nothing is stored server-side.

Live URL: https://swiftdrop.area-directory.workers.dev/
IPA: https://swiftdrop.area-directory.workers.dev/SwiftDrop.ipa (and GitHub release
https://github.com/mhdhamduuu/swiftdrop/releases/latest/download/SwiftDrop.ipa)
Repo: https://github.com/mhdhamduuu/swiftdrop (public)

## Architecture (mirror of SwiftCast's proven pattern)
- `public/index.html` — the ENTIRE app, one file, no frameworks, no external assets.
- `src/worker.js` — Cloudflare Worker + `Session` Durable Object used ONLY for WebRTC
  signaling (`/api/s/<CODE>/offer|answer|cand-o|cand-a|reset`). Media never touches it.
  Sessions auto-expire after 30 min via DO alarm. DO name prefix `sd-` (SwiftCast uses `sc-`).
- `public/manifest.webmanifest`, icons (`tools/make-icons.mjs` regenerates them, zero deps).
- `smoke.js` — quality gate. Must print `SMOKE PASS` before any deploy.

## Data channel protocol (v1)
Control = JSON strings; file data = raw binary ArrayBuffers on the same ordered/reliable
data channel ("drop", binaryType arraybuffer). Per direction, files are sent strictly
sequentially, so the receiver always knows which file incoming chunks belong to.

- `{t:"hello", dev, rx}` — device label + announced max message size (WebKit=64 KiB,
  Chromium/Firefox=256 KiB), sent on open by both sides
- `{t:"meta", id, name, size, type}` — announce file → receiver replies `{t:"ready", id}`
- binary chunks, size negotiated per peer via hello `rx`: 64 KiB when either side is
  WebKit (Safari & every iOS browser), 256 KiB between Chromium/Firefox. Pipelined reads
  (4 slices ahead) overlap disk/decode with the send loop. Backpressure: pause while
  `bufferedAmount > bufLimit`, resume via `bufferedAmountLowThreshold = bufLow` (30 ms
  polling fallback). Window adapts: 4 MiB default → 8 MiB once getStats confirms a
  direct-LAN link.
- `{t:"done", id}` → receiver assembles Blob → Save button (+ auto-save toggle)
- `{t:"cancel", id}` — either side aborts that file
- `{t:"text", body}` / `{t:"ping", ts}` / `{t:"pong", ts}` (pong ECHOES the ts — RTT is
  measured with the sender's own clock, so device clock skew is irrelevant)
- Folders: picked with `webkitdirectory` or dragged in (webkitGetAsEntry walk); each file
  is sent separately with its relative path inside `meta.name`. Receiver's "Save all as
  ZIP" is a zero-dependency STORE zip writer (CRC32 table in-app) that preserves the
  structure. iOS hides folder picking (WebKit can't).

## Hard rules
- Do NOT add frameworks, CDNs, images, or audio files. Inline SVG / emoji / CSS only.
- Keep the honest-claims policy: say "P2P over Wi-Fi/Internet (STUN)". Do NOT claim
  offline/LAN-without-internet operation (signaling needs the Worker) and do NOT promise
  TURN relay — restrictive networks (carrier CGNAT, some hotel/office Wi-Fi) can block P2P.
- Keep 64 KiB as the base chunk — WebKit's hard limit. Larger (256 KiB) is allowed ONLY
  when hello negotiation confirms both peers are Chromium/Firefox (`pickChunkSize`).
- Keep the code alphabet without O/0/1/I/L (unambiguous when typed on a TV remote or phone).
- Quality gate before deploy: `node smoke.js` → `SMOKE PASS`.
- Deploy: `npx wrangler deploy` (assets-only worker + DO for signaling).

## iPad / iPhone IPA (v1.0.0)
- Thin Swift/UIKit **WKWebView wrapper** around the live site (`ios/`), NOT a rewrite.
  Transfer logic stays in `public/index.html` so web/PC/app share one codebase.
- `ios/project.yml` (XcodeGen): iOS **14.3** deployment target (first iOS whose
  WKWebView supports WebRTC), `TARGETED_DEVICE_FAMILY "1,2"` (iPhone+iPad), bundle id
  `com.mhdhamduuu.swiftdrop`, v1.0.0 (build 1), arm64, `SUPPORTS_MACCATALYST NO`.
- `ios/SwiftDrop/Sources/WebViewController.swift` = whole wrapper: WKWebView loads
  `https://swiftdrop.area-directory.workers.dev/`; `WKScriptMessageHandler` named
  `"swiftdrop"` receives `save-start` / `save-chunk` / `save-end` / `save-abort`
  (JS sends the received blob as 1 MiB base64 chunks; app writes under
  `tmp/swiftdrop-incoming/<id>/<name>` on `saveQueue`, then presents
  `UIActivityViewController` (iPad popover anchored centre; queue of share sheets);
  `WKUIDelegate` alert/confirm/prompt (WKWebView shows none otherwise); external +
  `.ipa` links open in Safari; native offline screen with Try again; reload on
  `webViewWebContentProcessDidTerminate`.
- `ios/SwiftDrop/Info.plist`: display name SwiftDrop, `NSLocalNetworkUsageDescription`,
  `NSPhotoLibraryUsageDescription` / Add, `UIUserInterfaceStyle Dark`,
  `UILaunchScreen` → `LaunchBackground` colorset, orientations (iPhone + `~ipad`).
- Icons: `node tools/make-icons.mjs` writes web icons + `AppIcon.appiconset/AppIcon-1024.png`.
- Web-side native bridge in `public/index.html`: `NATIVE` = `window.webkit.messageHandlers.swiftdrop`;
  `nativeSaveBlob(blob, name)` → `readAsBase64` chunks → `nativePost`; `triggerDownload`
  / `downloadBlob` use the bridge when present, else the original `<a download>`.
  In-app preview (`#preview`, `openPreview`/`closePreview`) replaced `window.open`
  (blocked in WKWebView). Never reintroduce `window.open` or `.click()` on hidden inputs.
- Touch rules (iPad): pickers are `<label class="pick">` wrapping a visible-to-tap
  `opacity:0` overlay `<input type=file>` (native trusted tap — JS `.click()` on hidden
  inputs is unreliable in iOS WebKit); `touch-action:manipulation`; 44px+ tap targets;
  hover styles only inside `@media (hover:hover)`; 16px+ inputs; `#joinCode.focus()`
  called synchronously in the Join tap; `blur()` on connect hides the iPad keyboard;
  Folder picker hidden on iOS (`IS_IOS`); `HAS_RTC` guard shows `#oldBanner`.
- Send list: finished sends go to `sendLog` (✓ Sent / Cancelled / Failed) and stay on
  screen until Leave; `resetState()` clears `sendLog` and revokes thumbs.
- Build: `.github/workflows/build-ipa.yml` (GitHub Actions, XcodeGen + xcodebuild
  unsigned arm64, verifies bundle id / MinimumOSVersion 14.3 / families 1,2 /
  Assets.car / AppIcon png / lipo, zips `Payload/SwiftDrop.app` → `SwiftDrop.ipa` +
  `.sha256`, artifact `SwiftDrop-ipa`). `workflow_dispatch` has a `runner` input:
  **use `macos-15-intel`** — `macos-15` (arm64) is often capacity-queued for 15+ min
  and gets cancelled with "not acquired by Runner"; `macos-14` was unavailable.
  Script: `powershell -ExecutionPolicy Bypass -File tools\build-ipa.ps1` (commit+push,
  dispatch default runner, watch, download to `dist\`, print SHA).
- Current IPA: **82,785 bytes**, SHA-256
  `ceb4d1a19d340774b7ed34a544a6c190e20b9974f57af6ee373fcdaf8f2fdfa7`; copied to
  `public/SwiftDrop.ipa` + `public/SwiftDrop.ipa.sha256`; GitHub release `v1.0.0`.
  After changing Swift code: rebuild, copy IPA+sha to `public/`, update the hash in
  README/INSTALL/smoke/release, `node smoke.js`, deploy.
- Hard platform limit (tell the truth): original iPad 2 maxes at iOS 9.3.5 — no
  WebRTC in any browser/app, Xcode 16 can't target < iOS 12 → impossible. iPadOS 14.3+
  works (iPad Air 2 / mini 4 / iPad 5th gen and newer). The IPA is unsigned; user signs
  with own Apple ID (Sideloadly/AltStore, 7-day free cert). No physical iPad/iOS test
  was possible on this Windows machine — the UI test emulates an iPad in Chrome
  (touch events, iPad UA, label picker chooser, 64 KiB chunks) and simulates the
  native bridge by injecting `window.webkit.messageHandlers.swiftdrop`.

## Quality gates
```bash
node smoke.js                    # → SMOKE PASS; includes IPA presence + SHA-256 checks
node tools/uitest.mjs [url]      # → UI TEST PASS (83 checks, headless Chrome, iPad emulation)
```
`tools/uitest.mjs` (raw CDP, screenshots in `screenshots/`): live IPA download + hash,
iPad portrait/landscape overflow, tap-target sizes, touch-action, `<label>` input
overlay, help modal with IPA link, two real touch sessions through the live Worker
relay (host + joiner, iPad UA → 64 KiB chunks), REAL touch on the pickers intercepted
via `Page.setInterceptFileChooserDialog` + `DOM.setFileInputFiles`, 256×256 PNG +
2.75 MiB binary transferred, byte-exact browser download compare (SHA-256), preview
overlay decoded image, text note, native bridge mock verifying `save-start` →
1 MiB base64 chunks → `save-end` reassembles to the exact SHA-256 without downloads,
old-browser banner, zero JS errors. `saveAndWaitDownload()` retries the tap once —
the Save tap can occasionally be swallowed on a busy machine (seen once live).
Local dev: `npx wrangler dev --ip 127.0.0.1 --port 8787 --local` then
`node tools/uitest.mjs http://127.0.0.1:8787` (IPA checks fail until built).
Live URL: https://swiftdrop.area-directory.workers.dev/
URLs: `/`, `/SwiftDrop.ipa`, `/SwiftDrop.ipa.sha256`, `/manifest.webmanifest`, icons.
