// SwiftDrop quality gate. Run: node smoke.js   (must print SMOKE PASS)
// 1. The inline app script is extracted and syntax-checked with node --check.
// 2. src/worker.js is syntax-checked.
// 3. The pure protocol block (marked in the source) is executed in Node and
//    unit-tested: chunk size, code alphabet, formatters, name sanitizer.
// 4. Content checks for the critical wiring (relay path, data channel, pickers).
const fs = require("fs");
const path = require("path");
const os = require("os");
const cp = require("child_process");

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
};

const html = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");

// 1. extract + syntax-check the app script
const m = html.match(/<script>([\s\S]*)<\/script>\s*<\/body>/);
ok(m, "inline <script> block found");
if (m) {
  const tmp = path.join(os.tmpdir(), "swiftdrop-app.js");
  fs.writeFileSync(tmp, m[1]);
  const r = cp.spawnSync(process.execPath, ["--check", tmp]);
  ok(r.status === 0, "app script syntax: " + String(r.stderr).slice(0, 400));
}

// 2. worker syntax
const rw = cp.spawnSync(process.execPath, ["--check", path.join(__dirname, "src", "worker.js")]);
ok(rw.status === 0, "worker syntax: " + String(rw.stderr).slice(0, 400));

// 3. protocol block unit tests
const pm = m && m[1].match(/\/\/__PROTO_BEGIN__([\s\S]*?)\/\/__PROTO_END__/);
ok(pm, "protocol block (__PROTO_BEGIN__/__PROTO_END__) found");
if (pm) {
  try {
    const api = new Function(
      pm[1] + "\n;return {formatBytes,genCode,sanitizeName,CHUNK,CODE_ALPHABET,BUF_LIMIT,MSG_MAX,pickChunkSize};"
    )();
    ok(api.CHUNK === 65536, "CHUNK must be 64 KiB (Safari-safe)");
    ok(api.BUF_LIMIT === 4 * 1024 * 1024, "BUF_LIMIT must be 4 MiB");
    ok(api.MSG_MAX === 262144, "MSG_MAX must be 256 KiB");
    ok(api.pickChunkSize(262144, 262144) === 262144, "pickChunkSize: Chromium↔Chromium gets 256 KiB");
    ok(api.pickChunkSize(65536, 262144) === 65536, "pickChunkSize: Safari sender stays 64 KiB");
    ok(api.pickChunkSize(262144, 65536) === 65536, "pickChunkSize: sending TO Safari stays 64 KiB");
    ok(api.pickChunkSize(0, 0) === 65536, "pickChunkSize: unknown caps → safe 64 KiB");
    ok(api.pickChunkSize(131072, 999999) === 131072, "pickChunkSize respects the sender cap");
    const A = api.CODE_ALPHABET;
    ok(A.length === 31, "code alphabet must have 31 chars (23 unambiguous letters + 8 digits)");
    ok(!/[O01IL]/.test(A), "code alphabet must exclude ambiguous chars O/0/1/I/L");
    const c = api.genCode();
    ok(new RegExp("^[" + A + "]{6}$").test(c), "genCode format: " + c);
    ok(api.genCode() !== api.genCode(), "genCode should vary");
    ok(api.formatBytes(0) === "0 B", "formatBytes(0)");
    ok(api.formatBytes(1536) === "1.5 KB", "formatBytes(1536) got " + api.formatBytes(1536));
    ok(api.formatBytes(4.7 * 1024 * 1024) === "4.7 MB", "formatBytes MB");
    ok(api.formatBytes(1.3 * 1024 * 1024 * 1024) === "1.3 GB", "formatBytes GB");
    ok(api.sanitizeName("../../evil.mp4").indexOf("/") === -1, "sanitize strips path");
    ok(api.sanitizeName("a\\b.mp4").indexOf("\\") === -1, "sanitize strips backslash");
    ok(api.sanitizeName("my photo.HEIC") === "my photo.HEIC", "sanitize keeps normal names");
    ok(api.sanitizeName("Trip/day 1/IMG_01.jpg") === "Trip/day 1/IMG_01.jpg", "sanitize preserves folder paths");
    ok(api.sanitizeName("bad<>name|:.txt").indexOf("<") === -1, "sanitize strips illegal chars");
    ok(api.sanitizeName("folder/../secret.txt").indexOf("..") === -1, "sanitize drops .. traversal");
  } catch (e) {
    fails.push("protocol block eval failed: " + e.message);
  }
}

// 4. critical wiring present
for (const s of [
  "createDataChannel",
  "/api/s/",
  "manifest.webmanifest",
  "apple-touch-icon",
  'accept="image/*,video/*"',
  "RTCPeerConnection",
  "bufferedAmountLowThreshold",
]) {
  ok(html.includes(s), "index.html contains " + s);
}
ok(html.includes("stun:"), "STUN servers configured");

// 5. iPad / touch hardening + native-app bridge wiring
for (const s of [
  "touch-action:manipulation",
  "-webkit-backdrop-filter",
  "min-height:44px",
  'class="primary pick"',
  'class="secondary pick"',
  'id="pickMedia" accept="image/*,video/*"',
  "messageHandlers.swiftdrop",
  '"save-start"',
  '"save-chunk"',
  '"save-end"',
  '"save-abort"',
  'id="pvBody"',
  "pvBody",
  'setAttribute("playsinline", "")',
  "openPreview",
  "oldBanner",
  "HAS_RTC",
  'href="SwiftDrop.ipa"',
]) {
  ok(html.includes(s), "index.html contains " + s);
}
ok(!/<input[^>]*type="file"[^>]*\bhidden\b/.test(html), "file inputs are never display:none (iOS ignores .click() on hidden inputs)");
ok(!/pickMedia\.click\(\)|pickAny\.click\(\)|pickFolder\.click\(\)/.test(html), "no JS .click() on file pickers (native label activation instead)");
ok(html.includes('$("#joinCode").focus();'), "join code input is focused synchronously (iOS keyboard needs a trusted gesture)");
ok(!/setTimeout\(\(\) => \$\("#joinCode"\)\.focus\(\)/.test(html), "no deferred focus on the join code input");
ok(!html.includes("window.open("), "no window.open (blocked in WKWebView) — in-page preview is used instead");

// 6. iOS app project + workflow present and consistent with the web app
const iosPlist = path.join(__dirname, "ios", "SwiftDrop", "Info.plist");
const wf = path.join(__dirname, ".github", "workflows", "build-ipa.yml");
ok(fs.existsSync(iosPlist), "ios/SwiftDrop/Info.plist exists");
ok(fs.existsSync(wf), ".github/workflows/build-ipa.yml exists");
if (fs.existsSync(iosPlist)) {
  const pl = fs.readFileSync(iosPlist, "utf8");
  ok(pl.includes("CFBundleDisplayName"), "Info.plist has CFBundleDisplayName");
  ok(pl.includes("NSLocalNetworkUsageDescription"), "Info.plist explains local network use (WebRTC LAN)");
  ok(pl.includes("UISupportedInterfaceOrientations~ipad"), "Info.plist supports iPad orientations");
} else {
  ok(!fs.existsSync(wf) || fs.readFileSync(wf, "utf8").includes("ios"), "workflow builds the iOS project");
}

// 7. the downloadable IPA is present, tiny, and matches its published SHA-256
const crypto = require("crypto");
const ipaPath = path.join(__dirname, "public", "SwiftDrop.ipa");
const shaPath = path.join(__dirname, "public", "SwiftDrop.ipa.sha256");
ok(fs.existsSync(ipaPath), "public/SwiftDrop.ipa exists (run tools/build-ipa.ps1 after iOS changes)");
if (fs.existsSync(ipaPath)) {
  const ipa = fs.readFileSync(ipaPath);
  ok(ipa.length > 20000 && ipa.length < 1024 * 1024, "SwiftDrop.ipa stays under 1 MB (very lightweight): " + ipa.length + " bytes");
  ok(ipa[0] === 0x50 && ipa[1] === 0x4b, "SwiftDrop.ipa is a ZIP archive");
  const digest = crypto.createHash("sha256").update(ipa).digest("hex");
  ok(fs.existsSync(shaPath), "public/SwiftDrop.ipa.sha256 exists");
  if (fs.existsSync(shaPath)) {
    const listed = fs.readFileSync(shaPath, "utf8").trim().split(/\s+/)[0].toLowerCase();
    ok(listed === digest, "SwiftDrop.ipa.sha256 matches the IPA (" + digest + ")");
  }
  const distIpa = path.join(__dirname, "dist", "SwiftDrop.ipa");
  if (fs.existsSync(distIpa)) {
    const distDigest = crypto.createHash("sha256").update(fs.readFileSync(distIpa)).digest("hex");
    ok(distDigest === digest, "public/SwiftDrop.ipa matches dist/SwiftDrop.ipa");
  }
  const readme = fs.readFileSync(path.join(__dirname, "README.md"), "utf8");
  ok(readme.includes(digest.slice(0, 12)), "README lists the current IPA SHA-256");
}

// 8. legacy Relay mode (iPad 2 / iOS 9 Safari — no WebRTC) + old-browser redirect
const relayPath = path.join(__dirname, "public", "relay.html");
ok(fs.existsSync(relayPath), "public/relay.html exists");
if (fs.existsSync(relayPath)) {
  const relay = fs.readFileSync(relayPath, "utf8");
  const rm = relay.match(/<script type="text\/javascript">([\s\S]*?)<\/script>/);
  ok(rm, "relay.html has its ES5 inline script");
  if (rm) {
    const rtmp = path.join(os.tmpdir(), "swiftdrop-relay.js");
    fs.writeFileSync(rtmp, rm[1]);
    const rr = cp.spawnSync(process.execPath, ["--check", rtmp]);
    ok(rr.status === 0, "relay script syntax: " + String(rr.stderr).slice(0, 400));
    // Guard against accidentally introducing modern-only syntax in the legacy page.
    ok(!/=>/.test(rm[1]), "relay script stays ES5 (no arrow functions)");
    ok(!/`/.test(rm[1]), "relay script stays ES5 (no template literals)");
    ok(!/\b(const|let|async|await)\b/.test(rm[1]), "relay script stays ES5 (no const/let/async/await)");
  }
  for (const s of [
    "XMLHttpRequest",
    "/api/r/",
    "CHUNK = 262144",
    "MAX_FILE = 64 * 1024 * 1024",
    "not peer-to-peer",
    "iOS 9 Safari",
    "Touch and hold",
    "Add to Home Screen",
    'type="file" id="pickMedia"',
    'type="file" id="pickAny"',
    "location.hash",
    "viewUrlFor",
    "Open file",
  ]) {
    ok(relay.includes(s), "relay.html contains " + s);
  }
}
const workerSrc = fs.readFileSync(path.join(__dirname, "src", "worker.js"), "utf8");
for (const s of ["/api/r/", "putRelayMeta", "putRelayChunk", "deleteRelayFile", "serveRelayFile", "RELAY_MAX_FILE", "RELAY_MAX_TOTAL", '"sr-"']) {
  ok(workerSrc.includes(s), "worker.js contains relay code: " + s);
}
ok(html.includes('window.location.replace("/relay"'), "index.html redirects old browsers to Relay mode (ES5 head guard)");
ok(html.includes('href="/relay"'), "index.html links to Relay mode");

console.log(fails.length ? "SMOKE FAIL\n" + fails.join("\n") : "SMOKE PASS");
process.exit(fails.length ? 1 : 0);
