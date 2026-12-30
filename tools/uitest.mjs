#!/usr/bin/env node
// SwiftDrop end-to-end UI test in headless Chrome, emulating an iPad (touch events,
// iPad user agent, 820x1180 portrait / 1180x820 landscape).
//   node tools/uitest.mjs [url]
// Covers: live IPA download + hash, boot, layout overflow, tap-target sizes,
// touch-action, native <label> file pickers via REAL touch taps and the file chooser,
// two-tab real WebRTC transfer through the live Worker relay (64 KiB WebKit chunks),
// exact byte compare of the saved download, photo preview overlay, text notes,
// the native WKWebView "swiftdrop" save bridge (base64 chunks reassembled + SHA-256),
// the no-WebRTC browser banner, and zero JavaScript errors.
// Screenshots land in screenshots/.
'use strict';

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = (process.argv[2] || 'https://swiftdrop.area-directory.workers.dev').replace(/\/+$/, '');
const PORT = 9400 + Math.floor(Math.random() * 300);
const SHOTS = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const WORK = path.join(os.tmpdir(), 'sd-uitest-' + Date.now());
const DL = path.join(WORK, 'downloads');
const FILES = path.join(WORK, 'files');
fs.mkdirSync(DL, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });

const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 14_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const VIEWPORT = { portrait: { width: 820, height: 1180 }, landscape: { width: 1180, height: 820 } };

/* ---------- test fixtures ---------- */
function makePng(w, h) {
  // real 8-bit RGB PNG with a deterministic noisy gradient (large enough to span several 64 KiB chunks)
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let seed = 0x1234567;
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const n = (seed >> 16) & 0x3f;
      const o = row + 1 + x * 3;
      raw[o] = Math.min(255, Math.floor((x / w) * 180) + n);
      raw[o + 1] = Math.min(255, Math.floor((y / h) * 180) + ((n * 3) & 0x3f));
      raw[o + 2] = 200 - Math.floor(((x + y) / (w + h)) * 120) + (n & 0x1f);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0, 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const photoBuf = makePng(256, 256);
const photoPath = path.join(FILES, 'photo-test.png');
fs.writeFileSync(photoPath, photoBuf);
const bigBuf = randomBytes(2.75 * 1024 * 1024 + 123);   // > 2 native 1 MiB base64 chunks
const bigPath = path.join(FILES, 'big-video.bin');
fs.writeFileSync(bigPath, bigBuf);

/* ---------- chrome + CDP plumbing ---------- */
const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const chromePath = candidates.find(p => fs.existsSync(p));
if (!chromePath) { console.error('No Chrome/Edge found'); process.exit(2); }

const userDir = path.join(WORK, 'profile');
const chrome = spawn(chromePath, [
  '--headless=new',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + userDir,
  '--no-first-run', '--no-default-browser-check',
  '--disable-gpu',
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1280,1400',
  'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

let ws;
let nextId = 1;
const pending = new Map();
const events = [];

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('ws error'));
    ws.onmessage = ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) {
        const { resolve: res, reject: rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        events.push(msg);
      }
    };
  });
}
function send(method, params, sessionId) {
  const id = nextId++;
  const payload = { id, method, params: params || {} };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('timeout ' + method)); }
    }, 45000);
  });
}
async function waitDebugger() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/version');
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('Chrome debugger did not start');
}

const results = [];
function ok(name, cond, detail) {
  results.push({ name, cond: !!cond, detail });
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail && !cond ? ' — ' + detail : ''));
}

/* ---------- tab helper ---------- */
async function openTab(name, opts = {}) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Network.enable', {}, sessionId);
  await send('DOM.enable', {}, sessionId);
  await send('Emulation.setUserAgentOverride', { userAgent: opts.ua || IPAD_UA, acceptLanguage: 'en-US,en;q=0.9' }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.portrait.width, height: VIEWPORT.portrait.height, deviceScaleFactor: 2, mobile: true, screenOrientation: { angle: 0, type: 'portraitPrimary' }
  }, sessionId);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
  if (opts.script) await send('Page.addScriptToEvaluateOnNewDocument', { source: opts.script }, sessionId);

  const tab = {
    name, sessionId, targetId,
    async ev(expression) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (r.exceptionDetails) throw new Error('eval[' + name + ']: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
      return r.result ? r.result.value : undefined;
    },
    async until(fn, timeout = 10000, step = 150) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await tab.ev(fn)) return true;
        await sleep(step);
      }
      return false;
    },
    async navigate(url) {
      await send('Page.navigate', { url }, sessionId);
      for (let i = 0; i < 120; i++) {
        if (await tab.ev('document.readyState') === 'complete') break;
        await sleep(150);
      }
      await tab.until("!!document.querySelector('#btnCreate')", 8000);
    },
    async shot(file) {
      const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      fs.writeFileSync(path.join(SHOTS, file), Buffer.from(r.data, 'base64'));
    }
  };
  return tab;
}

// A real touch tap: touchStart + touchEnd at the element's centre, like a finger.
async function touchTap(tab, selector) {
  // A real finger can only touch the foreground tab.
  try { await send('Page.bringToFront', {}, tab.sessionId); } catch (e) { /* ignore */ }
  await sleep(60);
  const point = async () => tab.ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: 'center', inline: 'center' });
    return true;
  })()`);
  if (!(await point())) throw new Error('touchTap: missing/invisible ' + selector + ' in ' + tab.name);
  await sleep(140);
  const p = await tab.ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const tp = [{ x: Math.round(p.x), y: Math.round(p.y), id: 1, radiusX: 8, radiusY: 8, force: 1 }];
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp }, tab.sessionId);
  await sleep(70);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, tab.sessionId);
  await sleep(200);
  return p;
}

async function waitEvent(sid, method, predicate, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const hit = events.find(e => e._sid === sid && e.method === method && (!predicate || predicate(e.params)));
    if (hit) return hit.params;
    await sleep(80);
  }
  return null;
}

// Tap a picker <label>; wait for the intercepted file chooser; verify which <input>
// natively opened it; feed it the file. Returns { opened, inputId, backendMatches }.
async function pickFileViaTouch(tab, labelSel, inputSelector, filePath) {
  await send('Page.setInterceptFileChooserDialog', { enabled: true }, tab.sessionId);
  // Record what the page's own addFiles() receives (the app clears input.value right after).
  await tab.ev(`(() => {
    if (!window.__origAddFiles) {
      window.__origAddFiles = window.addFiles;
      window.addFiles = function (files) { window.__lastPick = Array.from(files || []).map(f => f.name); return window.__origAddFiles.apply(this, arguments); };
    }
    window.__lastPick = null;
  })()`);
  const mark = events.length;
  await touchTap(tab, labelSel);
  let params = null;
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const hit = events.slice(mark).find(e => e._sid === tab.sessionId && e.method === 'Page.fileChooserOpened');
    if (hit) { params = hit.params; break; }
    await sleep(80);
  }
  if (!params) { await send('Page.setInterceptFileChooserDialog', { enabled: false }, tab.sessionId); return { opened: false }; }
  // Confirm the chooser belongs to the expected <input> (not some other one).
  const doc = await send('DOM.getDocument', { depth: 1 }, tab.sessionId);
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: inputSelector }, tab.sessionId);
  const desc = await send('DOM.describeNode', { nodeId: q.nodeId }, tab.sessionId);
  const backendMatches = desc.node.backendNodeId === params.backendNodeId;
  await send('DOM.setFileInputFiles', { files: [filePath], backendNodeId: params.backendNodeId }, tab.sessionId);
  await send('Page.setInterceptFileChooserDialog', { enabled: false }, tab.sessionId);
  await sleep(150);
  const picked = await tab.ev('window.__lastPick');
  return { opened: true, backendMatches, picked: picked || [] };
}

// Tap Save and wait for the download; if the tap was swallowed during a re-render,
// tap once more before giving up (keeps the gate stable on busy CI machines).
async function saveAndWaitDownload(tab, selector, name, timeout = 35000) {
  const target = path.join(DL, name);
  if (fs.existsSync(target)) { try { fs.rmSync(target); } catch (e) { /* ignore */ } }
  await touchTap(tab, selector);
  let dl = await waitDownload(name, Math.min(10000, timeout));
  if (!dl) {
    await touchTap(tab, selector);
    dl = await waitDownload(name, timeout - 10000);
  }
  return dl;
}

async function waitDownload(name, timeout = 15000) {
  const target = path.join(DL, name);
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (fs.existsSync(target) && !fs.existsSync(target + '.crdownload')) {
      const a = fs.statSync(target).size;
      await sleep(150);
      const b = fs.existsSync(target) ? fs.statSync(target).size : -1;
      if (a === b && a > 0) return target;
    }
    await sleep(100);
  }
  return null;
}

const NATIVE_MOCK = `(function(){
  var state = { calls: [], files: {}, done: null, maxChunkLen: 0, errors: [], started: 0 };
  window.__native = state;
  function chunksToBytes(chunks) {
    // each chunk is its own padded base64 string — decode separately like the Swift app does
    var parts = [], total = 0;
    for (var c = 0; c < chunks.length; c++) {
      var bin = atob(chunks[c]);
      var u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      parts.push(u8); total += u8.length;
    }
    var out = new Uint8Array(total), off = 0;
    for (var p = 0; p < parts.length; p++) { out.set(parts[p], off); off += parts[p].length; }
    return out;
  }
  window.webkit = { messageHandlers: { swiftdrop: { postMessage: function (m) {
    try {
      if (!m || typeof m.t !== 'string') { state.errors.push('bad message'); return; }
      // WKWebView only delivers JSON-safe dictionaries/strings
      JSON.stringify(m);
      state.calls.push(m.t);
      var id = m.id;
      if (m.t === 'save-start') {
        state.started++;
        state.files[id] = { name: m.name, size: m.size, type: m.type, chunks: [] };
      } else if (m.t === 'save-chunk') {
        var f = state.files[id]; if (!f) { state.errors.push('chunk without start'); return; }
        if (typeof m.b64 !== 'string' || !m.b64) { state.errors.push('bad chunk'); return; }
        if (m.b64.length > state.maxChunkLen) state.maxChunkLen = m.b64.length;
        f.chunks.push(m.b64);
      } else if (m.t === 'save-end') {
        var g = state.files[id]; if (!g) { state.errors.push('end without start'); return; }
        var nChunks = g.chunks.length;
        var bytes = chunksToBytes(g.chunks);
        g.chunks = null;
        var finish = function (sha) {
          state.done = { id: id, name: g.name, size: bytes.length, declared: g.size, type: g.type, chunks: nChunks, sha: sha };
        };
        if (window.crypto && crypto.subtle && crypto.subtle.digest) {
          crypto.subtle.digest('SHA-256', bytes).then(function (buf) {
            finish(Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''));
          }).catch(function (e) { state.errors.push('digest ' + e); });
        } else { finish('no-subtle'); }
      } else if (m.t === 'save-abort') {
        state.errors.push('abort');
      } else { state.errors.push('unknown ' + m.t); }
    } catch (e) { state.errors.push(String(e)); }
  } } } };
})();`;

async function connectPair(label, hostTab, joinTab) {
  // Host creates a session with a real touch tap
  await touchTap(hostTab, '#btnCreate');
  ok(label + 'Create a session opens the host screen', await hostTab.until("!document.querySelector('#scr-host').classList.contains('hidden')", 5000));
  const code = await hostTab.ev("document.querySelector('#hostCode').textContent.trim()");
  ok(label + 'session code is 6 unambiguous characters', /^[A-HJKMNP-Z2-9]{6}$/.test(code), code);

  // Join side: touch tap opens the join screen and focuses the code field synchronously
  await touchTap(joinTab, '#btnJoin');
  ok(label + 'Join opens the join screen', await joinTab.until("!document.querySelector('#scr-join').classList.contains('hidden')", 3000));
  const focusNow = await joinTab.ev("document.activeElement && document.activeElement.id === 'joinCode'");
  ok(label + 'join code field is focused synchronously on tap', focusNow);

  // Type the code like a keyboard (trusted input events)
  await send('Input.insertText', { text: code.toLowerCase() }, joinTab.sessionId);
  await sleep(120);
  const typed = await joinTab.ev("document.querySelector('#joinCode').value");
  ok(label + 'code input upper-cases typed text', typed === code, typed);

  // Keyboards on iOS: input font-size >= 16px
  const fs16 = await joinTab.ev("parseFloat(getComputedStyle(document.querySelector('#joinCode')).fontSize)");
  ok(label + 'join code input font is 16px+ (no iOS zoom)', fs16 >= 16, String(fs16));

  // Auto-submit at 6 characters → wait for both sides to connect through the live relay
  const hConn = await hostTab.until("!document.querySelector('#scr-xfer').classList.contains('hidden')", 40000, 200);
  const jConn = await joinTab.until("!document.querySelector('#scr-xfer').classList.contains('hidden')", 10000, 200);
  ok(label + 'host connects after joining (live Worker relay + WebRTC)', hConn);
  ok(label + 'joiner connects', jConn);
  ok(label + 'host chip reads Connected', await hostTab.until("document.querySelector('#statusChip').textContent === 'Connected'", 3000));
  ok(label + 'peer is recognised as an iPad from the UA', await hostTab.until("/iPad/.test(document.querySelector('#peerLabel').textContent)", 4000), await hostTab.ev("document.querySelector('#peerLabel').textContent"));
  ok(label + 'join code field is blurred after connecting (keyboard dismissed)', await joinTab.ev("document.activeElement !== document.querySelector('#joinCode')"));
  ok(label + 'auto-save is off by default in this test', await joinTab.ev("!document.querySelector('#autoAccept').checked"));
}

async function main() {
  const wsUrl = await waitDebugger();
  await connect(wsUrl);
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });

  // Tag every event with its session so per-tab error checks are possible
  // (events arrive on the single browser websocket with a sessionId field)
  const push = events.push.bind(events);
  events.push = (m) => { if (m && m.sessionId) m._sid = m.sessionId; push(m); };

  console.log('SwiftDrop UI test → ' + BASE);

  /* ---------- 1. host-side checks ---------- */
  let page = null;
  try {
    const r = await fetch(BASE + '/', { cache: 'no-store' });
    const text = await r.text();
    page = { status: r.status, bytes: text.length, hasBridge: text.includes('messageHandlers.swiftdrop'), hasIpaLink: text.includes('SwiftDrop.ipa') };
  } catch (e) { page = { error: e.message }; }
  ok('the app document answers 200', page && page.status === 200, JSON.stringify(page));
  ok('the served page is the new build (native bridge + IPA link)', page && page.hasBridge && page.hasIpaLink, JSON.stringify(page));

  let ipa = null;
  try {
    const r = await fetch(BASE + '/SwiftDrop.ipa', { cache: 'no-store' });
    const buf = Buffer.from(await r.arrayBuffer());
    ipa = { status: r.status, bytes: buf.byteLength, zip: buf[0] === 0x50 && buf[1] === 0x4b, sha: sha(buf) };
  } catch (e) { ipa = { error: e.message }; }
  ok('SwiftDrop.ipa is downloadable from the site', ipa && ipa.status === 200 && ipa.zip, JSON.stringify(ipa));
  ok('SwiftDrop.ipa is tiny (under 1 MB)', ipa && ipa.bytes > 8000 && ipa.bytes < 1024 * 1024, String(ipa && ipa.bytes));
  const localIpa = path.join(__dirname, '..', 'public', 'SwiftDrop.ipa');
  if (fs.existsSync(localIpa)) {
    const localSha = sha(fs.readFileSync(localIpa));
    ok('live IPA matches the local build (SHA-256)', ipa && ipa.sha === localSha, 'live=' + (ipa && ipa.sha) + ' local=' + localSha);
  }

  /* ---------- 2. iPad portrait home, layout + touch target checks ---------- */
  const H1 = await openTab('H1');
  await H1.navigate(BASE + '/');
  ok('page boots (WebRTC present, app screen visible)', await H1.until("!document.querySelector('#scr-home').classList.contains('hidden')", 6000));
  ok('title mentions SwiftDrop', (await H1.ev('document.title')).includes('SwiftDrop'));
  ok('iPad experience: Folder picker hidden on iOS', await H1.ev("getComputedStyle(document.querySelector('#btnPickFolder')).display === 'none' || document.querySelector('#btnPickFolder').offsetParent === null"));
  ok('iPad hint text is shown', (await H1.ev("document.querySelector('#dropHint').textContent")).includes('tap a button to pick'));
  ok('legacy browser banner is hidden on a capable browser', await H1.ev("document.querySelector('#oldBanner').classList.contains('hidden')"));

  const homeView = async () => H1.ev(`(() => {
    const warn = [...document.querySelectorAll('.banner:not(.hidden)')].map(b => b.textContent.trim());
    const pick = ['#btnCreate', '#btnJoin', '#btnHelp'].map(s => {
      const el = document.querySelector(s), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { s, w: Math.round(r.width), h: Math.round(r.height), ta: cs.touchAction, vis: r.width > 0 && r.height > 0 };
    });
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, warn, pick };
  })()`);
  let hv = await homeView();
  ok('iPad portrait has no horizontal overflow', hv.overflow <= 2, String(hv.overflow));
  ok('home buttons meet the 44px touch target', hv.pick.every(p => p.vis && p.h >= 44 && p.w >= 44), JSON.stringify(hv.pick));
  ok('home buttons use touch-action: manipulation', hv.pick.every(p => p.ta === 'manipulation'), JSON.stringify(hv.pick));
  await H1.shot('ipad-home.png');

  // Landscape
  await send('Emulation.setDeviceMetricsOverride', { width: VIEWPORT.landscape.width, height: VIEWPORT.landscape.height, deviceScaleFactor: 2, mobile: true, screenOrientation: { angle: 90, type: 'landscapePrimary' } }, H1.sessionId);
  await sleep(400);
  const landOverflow = await H1.ev('document.documentElement.scrollWidth - window.innerWidth');
  ok('iPad landscape has no horizontal overflow', landOverflow <= 2, String(landOverflow));
  await H1.shot('ipad-landscape.png');
  await send('Emulation.setDeviceMetricsOverride', { width: VIEWPORT.portrait.width, height: VIEWPORT.portrait.height, deviceScaleFactor: 2, mobile: true, screenOrientation: { angle: 0, type: 'portraitPrimary' } }, H1.sessionId);
  await sleep(300);

  // Help modal via touch
  await touchTap(H1, '#btnHelp');
  ok('How-it-works modal opens on tap', await H1.until("!document.querySelector('#modal').classList.contains('hidden')", 3000));
  ok('help modal links the IPA download and states iOS 14.3+', await H1.ev(`(() => {
    const m = document.querySelector('#modal');
    return !!m.querySelector('a[href="SwiftDrop.ipa"]') && m.textContent.includes('14.3');
  })()`));
  await H1.shot('ipad-help.png');
  await touchTap(H1, '#btnHelpClose');
  ok('help modal closes on tap', await H1.until("document.querySelector('#modal').classList.contains('hidden')", 3000));
  ok('footer offers the IPA download', await H1.ev("!!document.querySelector('footer a[href=\"SwiftDrop.ipa\"]')"));

  /* ---------- 3. pair H1 (host) with J1 (joiner, browser download path) ---------- */
  const J1 = await openTab('J1');
  await J1.navigate(BASE + '/');
  await connectPair('[browser] ', H1, J1);

  // Transfer-control touch targets + picker structure on the join tab (receiver)
  const xferUI = await J1.ev(`(() => {
    const sel = ['#btnPickMedia', '#btnPickAny', '#btnLeave', '[data-tab="files"]', '[data-tab="text"]'];
    const boxes = sel.map(s => { const el = document.querySelector(s), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { s, w: Math.round(r.width), h: Math.round(r.height), ta: cs.touchAction }; });
    const lab = document.querySelector('#btnPickMedia'), inp = document.querySelector('#pickMedia');
    const lr = lab.getBoundingClientRect(), ir = inp.getBoundingClientRect();
    return { boxes, wrap: lab.contains(inp), opacity: getComputedStyle(inp).opacity,
      cover: Math.abs(lr.width - ir.width) < 2 && Math.abs(lr.height - ir.height) < 2 && Math.abs(lr.left - ir.left) < 2 && Math.abs(lr.top - ir.top) < 2,
      z: getComputedStyle(inp).zIndex, pos: getComputedStyle(inp).position };
  })()`);
  ok('transfer buttons meet the 44px touch target', xferUI.boxes.every(b => b.h >= 44 && b.w >= 44), JSON.stringify(xferUI.boxes));
  ok('transfer buttons use touch-action: manipulation', xferUI.boxes.every(b => b.ta === 'manipulation'), JSON.stringify(xferUI.boxes));
  ok('pickers are <label> wrapping a real file input', xferUI.wrap);
  ok('file input is an invisible overlay exactly covering its label', xferUI.cover && xferUI.opacity === '0', JSON.stringify(xferUI));
  await H1.shot('ipad-connected.png');

  /* ---------- 4. transfer 1: photo via REAL touch on the Photos & videos picker ---------- */
  const pick1 = await pickFileViaTouch(H1, '#btnPickMedia', '#pickMedia', photoPath);
  ok('touching the Photos & videos label opens the file chooser', pick1.opened, JSON.stringify(pick1));
  ok('the chooser is the pickMedia input (native label tap, no JS click)', pick1.backendMatches, JSON.stringify(pick1));
  ok('the picked photo reaches the app via the input change event', pick1.picked.join(',') === 'photo-test.png', JSON.stringify(pick1.picked));
  ok('sender reports the photo as sent', await H1.until("/✓ Sent/.test([...document.querySelectorAll('#sendList .st')].map(e => e.textContent).join('|'))", 20000, 200));
  ok('receiver gets the photo card', await J1.until(`(() => {
    const c = document.querySelector('#recvList .item');
    return c && c.querySelector('.nm').textContent === 'photo-test.png' && c.querySelector('[data-save]');
  })()`, 15000, 200));
  ok('photo card offers View + Save', await J1.ev("!!document.querySelector('#recvList [data-view]') && !!document.querySelector('#recvList [data-save]')"));

  // Preview overlay
  await touchTap(J1, '#recvList [data-view]');
  ok('View opens the in-page preview overlay', await J1.until("!document.querySelector('#preview').classList.contains('hidden')", 3000));
  const pv = await J1.ev(`(async () => {
    const img = document.querySelector('#pvBody img');
    if (!img) return { img: false };
    if (!img.complete) await new Promise(r => { img.onload = r; img.onerror = r; setTimeout(r, 4000); });
    const r = img.getBoundingClientRect();
    return { img: true, w: img.naturalWidth, h: img.naturalHeight, shown: r.width > 40 && r.height > 40, name: document.querySelector('#pvName').textContent };
  })()`);
  ok('preview renders the real photo (256x256 decoded)', pv.img && pv.w === 256 && pv.h === 256 && pv.shown, JSON.stringify(pv));
  ok('preview title shows the file name', pv.name === 'photo-test.png', String(pv.name));
  await J1.shot('ipad-preview.png');
  await touchTap(J1, '#pvClose');
  ok('Close dismisses the preview', await J1.until("document.querySelector('#preview').classList.contains('hidden')", 3000));

  // Save → browser download, exact bytes
  const dlPhoto = await saveAndWaitDownload(J1, '#rf1 [data-save]', 'photo-test.png', 20000);
  ok('Save downloads the file in Chrome', !!dlPhoto, 'no file in ' + DL);
  if (dlPhoto) {
    const got = fs.readFileSync(dlPhoto);
    ok('downloaded photo is byte-identical to the original', sha(got) === sha(photoBuf) && got.length === photoBuf.length, got.length + ' vs ' + photoBuf.length);
  }
  ok('photo card status becomes Saved', await J1.until("document.querySelector('#rf1 .st').textContent === 'Saved'", 5000), await J1.ev("document.querySelector('#rf1 .st').textContent"));

  /* ---------- 5. transfer 2: 2.75 MiB binary via REAL touch on the Any files picker ---------- */
  const pick2 = await pickFileViaTouch(H1, '#btnPickAny', '#pickAny', bigPath);
  ok('touching the Any files label opens the file chooser', pick2.opened && pick2.backendMatches && pick2.picked.join(',') === 'big-video.bin', JSON.stringify(pick2));
  ok('sender sends the large binary (64 KiB WebKit-sized chunks)', await H1.until(`(() => {
    const items = [...document.querySelectorAll('#sendList .item')];
    return items.some(i => i.querySelector('.nm').textContent === 'big-video.bin' && /✓ Sent/.test(i.querySelector('.st').textContent));
  })()`, 45000, 250));
  ok('receiver gets the large binary card', await J1.until(`(() => {
    const c = document.querySelector('#rf2');
    return c && c.querySelector('.nm').textContent === 'big-video.bin' && c.querySelector('[data-save]') && /Ready/.test(c.querySelector('.st').textContent);
  })()`, 45000, 250));
  await H1.shot('ipad-sent.png');
  const dlBig = await saveAndWaitDownload(J1, '#rf2 [data-save]', 'big-video.bin', 35000);
  ok('Save downloads the large binary', !!dlBig);
  if (dlBig) {
    const got = fs.readFileSync(dlBig);
    ok('downloaded binary is byte-identical (2.75 MiB, SHA-256 match)', sha(got) === sha(bigBuf) && got.length === bigBuf.length, got.length + ' vs ' + bigBuf.length);
  }

  /* ---------- 6. text notes over the data channel ---------- */
  await touchTap(H1, '[data-tab="text"]');
  ok('Text tab opens on tap', await H1.until("!document.querySelector('#tab-text').classList.contains('hidden')", 2500));
  await touchTap(J1, '[data-tab="text"]');
  ok('Text tab opens on the receiver', await J1.until("!document.querySelector('#tab-text').classList.contains('hidden')", 2500));
  await touchTap(H1, '#textIn');
  await send('Input.insertText', { text: 'hello from iPad' }, H1.sessionId);
  const taFont = await H1.ev("parseFloat(getComputedStyle(document.querySelector('#textIn')).fontSize)");
  ok('textarea font is 16px+ (no iOS zoom)', taFont >= 16, String(taFont));
  await touchTap(H1, '#btnTextSend');
  ok('note arrives on the other device', await J1.until("[...document.querySelectorAll('#textLog .msg:not(.sys):not(.me)')].some(m => m.textContent === 'hello from iPad')", 5000), await J1.ev("document.querySelector('#textLog').textContent.slice(0, 120)"));
  ok('note shows as sent on the sender', await H1.ev("[...document.querySelectorAll('#textLog .msg.me')].some(m => m.textContent === 'hello from iPad')"));
  await H1.shot('ipad-text.png');

  /* ---------- 7. native WKWebView bridge simulation (join side has window.webkit) ---------- */
  const H2 = await openTab('H2');
  await H2.navigate(BASE + '/');
  const J2 = await openTab('J2', { script: NATIVE_MOCK });
  await J2.navigate(BASE + '/');
  ok('[native] the bridge mock is visible to the page before boot', await J2.ev("!!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.swiftdrop)"));
  await connectPair('[native] ', H2, J2);

  const pick3 = await pickFileViaTouch(H2, '#btnPickAny', '#pickAny', bigPath);
  ok('[native] host picks the large binary via touch', pick3.opened && pick3.backendMatches && pick3.picked.join(',') === 'big-video.bin', JSON.stringify(pick3));
  ok('[native] receiver gets the card', await J2.until(`(() => {
    const c = document.querySelector('#rf1');
    return c && c.querySelector('.nm').textContent === 'big-video.bin' && c.querySelector('[data-save]') && /Ready/.test(c.querySelector('.st').textContent);
  })()`, 45000, 250));

  const dlList = () => fs.readdirSync(DL).filter(f => !f.endsWith('.crdownload')).sort().join('|');
  const dlBeforeNative = dlList();
  await touchTap(J2, '#rf1 [data-save]');
  ok('[native] Save shows "Opening share sheet…" while streaming', await J2.until(`['Opening share sheet…', 'Shared'].includes(document.querySelector('#rf1 .st').textContent)`, 4000), await J2.ev("[...document.querySelectorAll('#rf1 .st')].map(x => x.textContent).join()"));
  const bridged = await J2.until("window.__native.done !== null", 15000, 150);
  const nat = await J2.ev("({ done: window.__native.done, errors: window.__native.errors, maxChunkLen: window.__native.maxChunkLen, calls: window.__native.calls.slice(0, 4), tail: window.__native.calls.slice(-2), started: window.__native.started })");
  ok('[native] bridge stream completes: save-start → chunks → save-end', bridged && nat.done && nat.calls.join(',').startsWith('save-start,save-chunk'), JSON.stringify({ calls: nat.calls, errors: nat.errors }));
  ok('[native] bridge reports the right file name and size', nat.done && nat.done.name === 'big-video.bin' && nat.done.size === bigBuf.length && nat.done.declared === bigBuf.length, JSON.stringify(nat.done));
  ok('[native] 1 MiB base64 chunks (>= 3 chunks, none over 1 MiB raw)', nat.done && nat.done.chunks >= 3 && nat.maxChunkLen <= 1398104 && nat.maxChunkLen >= 1398000, JSON.stringify({ chunks: nat.done && nat.done.chunks, max: nat.maxChunkLen }));
  ok('[native] reassembled bytes match the original (SHA-256)', nat.done && nat.done.sha === sha(bigBuf), (nat.done && nat.done.sha) + ' vs ' + sha(bigBuf));
  ok('[native] bridge receives no abort/unknown messages', nat.errors.length === 0, JSON.stringify(nat.errors));
  ok('[native] card status becomes Shared', await J2.until("document.querySelector('#rf1 .st').textContent === 'Shared'", 5000), await J2.ev("document.querySelector('#rf1 .st').textContent"));
  ok('[native] no browser download is triggered when the bridge is present', dlList() === dlBeforeNative, 'downloads before: ' + dlBeforeNative + ' / after: ' + dlList());
  await J2.shot('native-shared.png');

  /* ---------- 8. old-browser guard: no RTCPeerConnection → Relay mode ---------- */
  const OLD = await openTab('OLD', { script: "(function(){ try { Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true }); Object.defineProperty(window, 'webkitRTCPeerConnection', { value: undefined, configurable: true }); } catch (e) { window.RTCPeerConnection = undefined; } })();" });
  await OLD.navigate(BASE + '/');
  ok('old browser: main page redirects to Relay mode', await OLD.until("(location.pathname === '/relay' || location.pathname === '/relay.html') && document.querySelector('#scrStart') && !document.querySelector('#scrStart').classList.contains('hidden')", 5000), await OLD.ev('location.pathname'));
  ok('old browser: Relay page loaded (not the dead WebRTC app)', await OLD.ev("!!document.querySelector('#btnCreate') && !!document.querySelector('.notice') && !document.querySelector('#scrSession') || document.querySelector('#scrSession').classList.contains('hidden')"));
  await OLD.shot('ipad-oldbrowser.png');

  /* ---------- 9. JavaScript errors across every tab ---------- */
  const errors = events.filter(e =>
    (e.method === 'Runtime.exceptionThrown') ||
    (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') ||
    (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') ||
    (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'warning' && e._sid && false)
  );
  const relevant = errors.filter(e => {
    if (e.method === 'Runtime.exceptionThrown') return true;
    const p = e.params || {};
    if (p.entry && p.entry.url && /favicon\.ico$/i.test(p.entry.url)) return false;
    let text = '';
    if (e.method === 'Runtime.consoleAPICalled') text = (p.args || []).map(a => a.value || a.description || '').join(' ');
    else if (e.method === 'Log.entryAdded') text = (p.entry && p.entry.text) || '';
    return !/favicon|net::ERR|Failed to load resource|ERR_BLOCKED|ERR_ABORTED/i.test(text);
  });
  ok('no JavaScript errors in any tab', relevant.length === 0, relevant.map(e => JSON.stringify(e).slice(0, 400)).join(' || '));

  console.log('');
  const bad = results.filter(r => !r.cond);
  if (bad.length) {
    console.log('UI TEST FAIL (' + bad.length + ' of ' + results.length + ')');
    process.exitCode = 1;
  } else {
    console.log('UI TEST PASS — ' + results.length + ' checks, screenshots in screenshots/');
  }
}

main().catch(e => {
  console.error('UI TEST ERROR — ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
}).finally(async () => {
  try { ws && ws.close(); } catch (e) { /* ignore */ }
  try { chrome.kill(); } catch (e) { /* ignore */ }
  await sleep(500);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
