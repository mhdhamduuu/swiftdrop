# SwiftDrop — agent notes

**What it is:** wireless transfer of photos / videos / any files between iPhone, Android
and PC, in any direction, from any browser. WebRTC peer-to-peer over Wi-Fi (or Internet
via STUN when not on the same network) — **NOT Bluetooth**. Files move as original bytes:
no compression, no re-encode, no quality loss. Nothing is stored server-side.

Live URL: https://swiftdrop.area-directory.workers.dev/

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
