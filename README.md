# SwiftDrop

Wireless photo / video / file transfer between **iPhone ↔ PC**, **Android ↔ PC** and
phone ↔ phone — from any browser, over **Wi-Fi / Internet (not Bluetooth)**, at
**original quality** (raw bytes, no compression, no re-encoding).

https://swiftdrop.area-directory.workers.dev/

## Use it (any combo, same 3 steps)
1. Open the site on **both** devices (PC browser, iPhone Safari, Android Chrome).
2. One side taps **Create a session** → a 6-letter code appears.
   The other side taps **Join with a code** and types it.
3. Connected. Either side can now send — photos, videos, or any files — plus text notes.

### Saving on each device
- **iPhone (Safari):** tap **Save** on the received file → it opens the preview →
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

## Honest limits
- Signaling needs the internet (the Worker brokers the handshake). Media itself is P2P.
- Very restrictive networks (some office/hotel Wi-Fi, carrier CGNAT) can block direct
  P2P — no TURN relay is provided, so transfer may fail there. Home Wi-Fi always works.
- iPhone: keep the Safari tab in the foreground while transferring; iOS suspends
  background tabs.

## Dev
- Whole app: `public/index.html` (one file, no frameworks).
- Quality gate: `node smoke.js` → must print `SMOKE PASS`.
- Icons: `node tools/make-icons.mjs`.
- Deploy: `npx wrangler deploy`.
