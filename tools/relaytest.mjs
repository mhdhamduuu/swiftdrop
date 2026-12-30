#!/usr/bin/env node
// SwiftDrop Relay mode test (for old iPad/iPhone without WebRTC).
//   node tools/relaytest.mjs [url]
// 1. API checks against the live/local Worker relay (/api/r/...): chunking, pending hidden,
//    byte-exact roundtrip, bad sizes rejected, file delete, clear, signaling namespace separate.
// 2. Headless Chrome UI checks: iPad 2 (iOS 9.3.5 UA) tab creates a code, modern tab joins,
//    real touch taps on the pickers, multi-chunk upload, blob receive on modern, streamed
//    HTTPS view link on old iOS (byte-exact SHA-256 + inline filename), old-iOS saving
//    guidance, Download links on modern, Done clears the server, old-browser redirect from
//    the main page, no horizontal overflow, no JS errors. Screenshots in screenshots/.
'use strict';

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = (process.argv[2] || 'https://swiftdrop.area-directory.workers.dev').replace(/\/+$/, '');
const PORT = 9700 + Math.floor(Math.random() * 200);
const SHOTS = path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const WORK = path.join(os.tmpdir(), 'sd-relaytest-' + Date.now());
const FILES = path.join(WORK, 'files');
const DL = path.join(WORK, 'downloads');
fs.mkdirSync(FILES, { recursive: true });
fs.mkdirSync(DL, { recursive: true });

const IPAD2_UA = 'Mozilla/5.0 (iPad; CPU OS 9_3_5 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13G36 Safari/601.1';
const MODERN_UA = 'Mozilla/5.0 (iPad; CPU OS 14_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const results = [];
function ok(name, cond, detail) {
  results.push({ name, cond: !!cond, detail });
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail && !cond ? ' — ' + detail : ''));
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function randCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

// Real 1x1-ish PNG isn't enough for a useful preview check; make a real 256x256 noisy PNG.
async function makePng(w, h) {
  const zlib = await import('node:zlib');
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
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const photoBuf = await makePng(256, 256);
const photoPath = path.join(FILES, 'photo-test.png');
fs.writeFileSync(photoPath, photoBuf);
const bigBuf = randomBytes(2.75 * 1024 * 1024 + 123); // 11 chunks of 256 KiB
const bigPath = path.join(FILES, 'big-video.bin');
fs.writeFileSync(bigPath, bigBuf);

/* ============================ 1. API tests ============================ */
async function waitServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE + '/api/r/AAAAAA/idx', { signal: AbortSignal.timeout(2500) });
      if (r.status < 500) return;
    } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('Worker server did not become ready at ' + BASE);
}

async function apiTests() {
  await waitServer();
  console.log('\nAPI relay checks (' + BASE + ')');
  const code = randCode();
  const api = (p) => BASE + '/api/r/' + code + '/' + p;
  const fid = 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e6);
  const CH = 262144;
  const chunks = Math.ceil(bigBuf.length / CH);
  const meta = { id: fid, name: 'api-big.bin', size: bigBuf.length, type: 'application/octet-stream', chunks, done: false, from: 'client123456', ts: Date.now() };

  let r = await fetch(api('idx'));
  ok('api: empty relay idx is []', r.status === 200 && (await r.text()) === '[]');

  r = await fetch(api('file'), { method: 'PUT', body: JSON.stringify(meta) });
  ok('api: register pending file meta', r.status === 200);
  r = await fetch(api('idx'));
  ok('api: pending upload is hidden from receivers', (await r.json()).length === 0);

  r = await fetch(api('c-' + fid + '-0'), { method: 'PUT', body: new Uint8Array(10) });
  ok('api: wrong chunk size rejected (400)', r.status === 400);

  let allPut = true;
  for (let i = 0; i < chunks; i++) {
    const part = bigBuf.subarray(i * CH, Math.min(bigBuf.length, (i + 1) * CH));
    const pr = await fetch(api('c-' + fid + '-' + i), { method: 'PUT', body: part });
    if (pr.status !== 200) allPut = false;
  }
  ok('api: all ' + chunks + ' chunks stored', allPut);
  r = await fetch(api('c-' + fid + '-' + chunks), { method: 'PUT', body: new Uint8Array(1) });
  ok('api: out-of-range chunk rejected (400)', r.status === 400);
  r = await fetch(api('view/' + fid));
  ok('api: pending file is not viewable (404)', r.status === 404, String(r.status));

  r = await fetch(api('file'), { method: 'PUT', body: JSON.stringify({ ...meta, done: true }) });
  ok('api: finalize file meta', r.status === 200);
  const idx = await (await fetch(api('idx'))).json();
  ok('api: finalized file appears once in idx', idx.length === 1 && idx[0].id === fid && idx[0].done === true && idx[0].size === bigBuf.length, JSON.stringify(idx));

  const parts = [];
  let allGet = true;
  for (let i = 0; i < chunks; i++) {
    const gr = await fetch(api('c-' + fid + '-' + i));
    if (gr.status !== 200) { allGet = false; continue; }
    const b = Buffer.from(await gr.arrayBuffer());
    if (b.length > CH) allGet = false;
    parts.push(b);
  }
  const got = Buffer.concat(parts);
  ok('api: chunk downloads match byte-for-byte (SHA-256)', allGet && sha(got) === sha(bigBuf));

  // streamed file view endpoint (used by iOS 9 Safari instead of blob: links)
  r = await fetch(api('view/' + fid));
  const viewBuf = Buffer.from(await r.arrayBuffer());
  const viewType = r.headers.get('content-type');
  const viewDisp = r.headers.get('content-disposition') || '';
  ok('api: streamed view matches byte-for-byte with inline filename',
    r.status === 200 && sha(viewBuf) === sha(bigBuf) && viewType === 'application/octet-stream' &&
    /filename="api-big\.bin"/.test(viewDisp) && r.headers.get('content-length') === String(bigBuf.length),
    JSON.stringify({ status: r.status, len: viewBuf.length, type: viewType, disp: viewDisp, cl: r.headers.get('content-length') }));

  r = await fetch(api('view/' + fid), { headers: { Range: 'bytes=262100-262300' } });
  const rngBuf = Buffer.from(await r.arrayBuffer());
  ok('api: Range view returns 206 + exact slice',
    r.status === 206 && r.headers.get('content-range') === 'bytes 262100-262300/' + bigBuf.length &&
    r.headers.get('content-length') === '201' && rngBuf.equals(bigBuf.subarray(262100, 262301)),
    JSON.stringify({ status: r.status, range: r.headers.get('content-range'), len: rngBuf.length }));

  r = await fetch(api('view/' + fid), { headers: { Range: 'bytes=-64' } });
  const tailBuf = Buffer.from(await r.arrayBuffer());
  ok('api: suffix Range view returns last bytes', r.status === 206 && tailBuf.equals(bigBuf.subarray(bigBuf.length - 64)));

  r = await fetch(api('view/' + fid), { method: 'HEAD' });
  ok('api: HEAD view reports length without body', r.status === 200 && r.headers.get('content-length') === String(bigBuf.length) && r.headers.get('content-type') === 'application/octet-stream');

  r = await fetch(api('view/' + fid), { headers: { Range: 'bytes=999999999-' } });
  ok('api: out-of-range view returns 416', r.status === 416 && r.headers.get('content-range') === 'bytes */' + bigBuf.length, String(r.status));

  // validation limits
  r = await fetch(api('file'), { method: 'PUT', body: JSON.stringify({ ...meta, id: 'toobig' + Date.now(), size: 64 * 1024 * 1024 + 1, chunks: 257, done: false }) });
  ok('api: >64 MB file rejected (400/413)', r.status === 400 || r.status === 413, String(r.status));
  r = await fetch(api('file/' + fid), { method: 'DELETE' });
  ok('api: delete file', r.status === 200);
  ok('api: idx empty after delete', (await (await fetch(api('idx'))).json()).length === 0);
  r = await fetch(api('c-' + fid + '-0'));
  ok('api: chunk gone after delete (404)', r.status === 404);
  r = await fetch(api('view/' + fid));
  ok('api: view link gone after delete (404)', r.status === 404);
  r = await fetch(api('clear'), { method: 'DELETE' });
  ok('api: clear relay room', r.status === 200);

  // signaling and relay namespaces must not collide even with the same code
  const offer = '{"type":"offer","sdp":"test-' + Date.now() + '"}';
  let sr = await fetch(BASE + '/api/s/' + code + '/offer', { method: 'POST', body: offer });
  ok('api: signaling still works with the same code', sr.status === 200);
  const back = await (await fetch(BASE + '/api/s/' + code + '/offer')).text();
  ok('api: signaling offer reads back', back === offer);
  const relIdx = await (await fetch(api('idx'))).json();
  ok('api: relay room stays separate from signaling room', Array.isArray(relIdx) && relIdx.length === 0);
  await fetch(BASE + '/api/s/' + code + '/reset', { method: 'POST', body: '' });
  return code;
}

/* ============================ 2. UI tests ============================ */
const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const chromePath = candidates.find((p) => fs.existsSync(p));
if (!chromePath) { console.error('No Chrome/Edge found'); process.exit(2); }

const userDir = path.join(WORK, 'profile');
const chrome = spawn(chromePath, [
  '--headless=new',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + userDir,
  '--no-first-run', '--no-default-browser-check',
  '--disable-gpu',
  '--window-size=1280,1400',
  'about:blank'
], { stdio: 'ignore' });

let ws, nextId = 1;
const pending = new Map();
const events = [];
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('ws error'));
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) {
        const { resolve: res, reject: rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        msg._sid = msg.sessionId || null;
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
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('timeout ' + method)); } }, 45000);
  });
}
async function waitDebugger() {
  for (let i = 0; i < 80; i++) {
    try {
      const j = await (await fetch('http://127.0.0.1:' + PORT + '/json/version')).json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('Chrome debugger did not start');
}

async function openTab(name, uaOrOpts, maybeOpts) {
  const opts = (typeof uaOrOpts === 'object' && uaOrOpts) ? uaOrOpts : (maybeOpts || {});
  const ua = typeof uaOrOpts === 'string' ? uaOrOpts : (opts.ua || IPAD2_UA);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('DOM.enable', {}, sessionId);
  await send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US,en;q=0.9' }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true, screenOrientation: { angle: 0, type: 'portraitPrimary' } }, sessionId);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
  if (opts.script) await send('Page.addScriptToEvaluateOnNewDocument', { source: opts.script }, sessionId);

  const tab = {
    name, sessionId, targetId,
    async ev(expression) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (r.exceptionDetails) throw new Error('eval[' + name + ']: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
      return r.result ? r.result.value : undefined;
    },
    async until(fn, timeout = 12000, step = 150) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await tab.ev(fn)) return true;
        await sleep(step);
      }
      return false;
    },
    async navigate(url) {
      await send('Page.navigate', { url }, sessionId);
      for (let i = 0; i < 150; i++) {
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

async function touchTap(tab, selector) {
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
  await sleep(220);
  return p;
}

async function pickViaTouch(tab, labelSel, inputSelector, filePath) {
  await send('Page.setInterceptFileChooserDialog', { enabled: true }, tab.sessionId);
  const mark = events.length;
  await touchTap(tab, labelSel);
  let params = null;
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const hit = events.slice(mark).find((e) => e._sid === tab.sessionId && e.method === 'Page.fileChooserOpened');
    if (hit) { params = hit.params; break; }
    await sleep(80);
  }
  if (!params) {
    await send('Page.setInterceptFileChooserDialog', { enabled: false }, tab.sessionId);
    return { opened: false };
  }
  const doc = await send('DOM.getDocument', { depth: 1 }, tab.sessionId);
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: inputSelector }, tab.sessionId);
  const desc = await send('DOM.describeNode', { nodeId: q.nodeId }, tab.sessionId);
  const backendMatches = desc.node.backendNodeId === params.backendNodeId;
  await send('DOM.setFileInputFiles', { files: [filePath], backendNodeId: params.backendNodeId }, tab.sessionId);
  await send('Page.setInterceptFileChooserDialog', { enabled: false }, tab.sessionId);
  await sleep(200);
  return { opened: true, backendMatches };
}

const blobShaJs = (sel) => `(async () => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const src = el.src || el.href;
  if (!src || src.indexOf('blob:') !== 0) return { error: 'not a blob url: ' + src };
  const r = await fetch(src);
  const b = await r.arrayBuffer();
  const d = await crypto.subtle.digest('SHA-256', b);
  return { len: b.byteLength, sha: [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join(''), nw: el.naturalWidth || 0 };
})()`;

const linkShaJs = (sel) => `(async () => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const href = el.getAttribute('href') || '';
  if (!href) return { error: 'no href' };
  const r = await fetch(href);
  const b = await r.arrayBuffer();
  const d = await crypto.subtle.digest('SHA-256', b);
  return { len: b.byteLength, sha: [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join(''), status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition'), href };
})()`;

async function uiTests() {
  console.log('\nUI relay checks (' + BASE + ')');
  const wsUrl = await waitDebugger();
  await connect(wsUrl);
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });

  const H = await openTab('IPAD2', IPAD2_UA); // iPad 2 / iOS 9.3.5 simulation (CAN_DOWNLOAD=false)
  const M = await openTab('MODERN', MODERN_UA); // modern iPad

  // --- old browser redirect from main page ---
  const OLD = await openTab('OLDMAIN', {
    ua: IPAD2_UA,
    script: "(function(){ try { Object.defineProperty(window,'RTCPeerConnection',{value:undefined,configurable:true}); Object.defineProperty(window,'webkitRTCPeerConnection',{value:undefined,configurable:true}); } catch(e){} })();"
  });
  const preCode = randCode();
  await send('Page.navigate', { url: BASE + '/?code=' + preCode }, OLD.sessionId);
  ok('old browser: main page redirects to Relay mode', await OLD.until("location.pathname === '/relay' || location.pathname === '/relay.html'", 8000), await OLD.ev('location.href'));
  ok('old browser: ?code= query preserved through redirect', await OLD.until("document.querySelector('#codeView').textContent.trim() === '" + preCode + "'", 4000), await OLD.ev("document.querySelector('#codeView') && document.querySelector('#codeView').textContent"));
  ok('old browser: lands on Relay session screen (no dead WebRTC page)', await OLD.ev("!document.querySelector('#scrSession').classList.contains('hidden') && document.querySelector('#scrStart').classList.contains('hidden')"));
  await fetch(BASE + '/api/r/' + preCode + '/clear', { method: 'DELETE' });

  // --- iPad 2 creates relay code ---
  await H.navigate(BASE + '/relay');
  ok('relay page: welcome notice says it is NOT peer-to-peer', await H.ev("/not peer-to-peer/i.test(document.querySelector('.notice').textContent)"));
  ok('relay page: no horizontal overflow at iPad width', await H.ev("document.documentElement.scrollWidth <= window.innerWidth + 1"), await H.ev("document.documentElement.scrollWidth + ' vs ' + window.innerWidth"));
  const sizes = await H.ev(`(() => {
    const ids = ['btnCreate', 'inCode', 'btnJoin'];
    const out = {};
    for (const id of ids) { const r = document.getElementById(id).getBoundingClientRect(); out[id] = { w: Math.round(r.width), h: Math.round(r.height), fs: parseFloat(getComputedStyle(document.getElementById(id)).fontSize) }; }
    return out;
  })()`);
  ok('relay page: tap targets are 44px+', sizes.btnCreate.h >= 44 && sizes.btnJoin.h >= 44 && sizes.inCode.h >= 44, JSON.stringify(sizes));
  ok('relay page: inputs use 16px+ font (no iOS zoom)', sizes.inCode.fs >= 16, String(sizes.inCode.fs));

  await touchTap(H, '#btnCreate');
  ok('ipad2: Create a code opens the relay session', await H.until("!document.querySelector('#scrSession').classList.contains('hidden')", 4000));
  const code = await H.ev("document.querySelector('#codeView').textContent.trim()");
  ok('ipad2: code is 6 unambiguous characters', new RegExp('^[' + ALPHABET + ']{6}$').test(code), code);
  ok('ipad2: hash holds the code (survives reload)', await H.until("location.hash === '#" + code + "'", 2000));

  // --- modern tab joins by link/code ---
  await M.navigate(BASE + '/relay?code=' + code);
  ok('modern: joins relay session from ?code= link', await M.until("!document.querySelector('#scrSession').classList.contains('hidden') && document.querySelector('#codeView').textContent.trim() === '" + code + "'", 4000));
  ok('modern: shows Connected status', await M.until("/Connected/.test(document.querySelector('#netMsg').textContent)", 5000));

  // --- iPad 2 sends a photo (touch picker) ---
  const pick1 = await pickViaTouch(H, '#lblPickMedia', '#pickMedia', photoPath);
  ok('ipad2: touching Photos & videos opens the real file chooser on #pickMedia', pick1.opened && pick1.backendMatches, JSON.stringify(pick1));
  ok('ipad2: photo upload finishes (Sent ✓)', await H.until("[...document.querySelectorAll('#outList .fstat')].some(e => /Sent/.test(e.textContent))", 15000, 200), await H.ev("[...document.querySelectorAll('#outList .fstat')].map(e => e.textContent).join(' | ')"));

  await M.until("document.querySelectorAll('#inList .card').length >= 1", 9000, 200);
  ok('modern: incoming photo appears with Receive button', await M.until("[...document.querySelectorAll('#inList .card')].some(c => c.querySelector('.fname').textContent === 'photo-test.png' && /Receive/.test(c.textContent))", 9000, 200));
  await touchTap(M, '#inList .card button');
  ok('modern: photo received and shown as <img>', await M.until("!!document.querySelector('#inList img.pvimg') && /Received/.test(document.querySelector('#inList .fstat').textContent)", 15000, 200));
  const imgRes = await M.ev(blobShaJs('#inList img.pvimg'));
  ok('modern: photo preview blob is byte-exact (SHA-256)', imgRes && imgRes.len === photoBuf.length && imgRes.sha === sha(photoBuf), JSON.stringify(imgRes));
  ok('modern: photo preview decodes (256px wide)', imgRes && imgRes.nw === 256, JSON.stringify(imgRes));
  ok('modern: Download / Save link exists with original filename', await M.ev(`(() => { const a = document.querySelector('#inList a.dlbtn[download]'); return !!a && a.getAttribute('download') === 'photo-test.png'; })()`));
  await touchTap(M, '#inList a.dlbtn[download]');
  let dlPath = '';
  for (let i = 0; i < 60; i++) {
    const p = path.join(DL, 'photo-test.png');
    if (fs.existsSync(p) && !fs.existsSync(p + '.crdownload')) {
      const a = fs.statSync(p).size;
      await sleep(120);
      if (a > 0 && fs.existsSync(p) && fs.statSync(p).size === a) { dlPath = p; break; }
    }
    await sleep(150);
  }
  const dlBuf = dlPath ? fs.readFileSync(dlPath) : null;
  ok('modern: Download / Save downloads the original bytes (SHA-256)', !!dlBuf && dlBuf.length === photoBuf.length && sha(dlBuf) === sha(photoBuf), dlPath || 'no download in ' + DL);
  ok('modern: old-iOS-only guidance still explains touch-and-hold', await M.ev("/Touch and hold/.test(document.querySelector('#inList').textContent)"));
  await M.shot('relay-modern-received.png');

  // --- modern sends the large binary (11 chunks) to iPad 2 ---
  const pick2 = await pickViaTouch(M, '#lblPickAny', '#pickAny', bigPath);
  ok('modern: touching Any file opens the chooser on #pickAny', pick2.opened && pick2.backendMatches, JSON.stringify(pick2));
  ok('modern: 2.75 MiB binary upload finishes (11 chunks)', await M.until("[...document.querySelectorAll('#outList .fstat')].some(e => /Sent/.test(e.textContent))", 30000, 250), await M.ev("[...document.querySelectorAll('#outList .fstat')].map(e => e.textContent).join(' | ')"));

  ok('ipad2: incoming big-video.bin appears', await H.until("[...document.querySelectorAll('#inList .card')].some(c => c.querySelector('.fname').textContent === 'big-video.bin' && /Receive/.test(c.textContent))", 12000, 200));
  const hStateBefore = await H.ev("document.querySelector('#inList').textContent");
  ok('ipad2: outgoing photo is not listed as incoming on the same device', hStateBefore.indexOf('photo-test.png') === -1);
  await touchTap(H, '#inList .card button');
  ok('ipad2: Receive shows Received + Open file button', await H.until("/Received/.test(document.querySelector('#inList .fstat').textContent) && !!document.querySelector('#inList a.dlbtn')", 6000, 150), await H.ev("document.querySelector('#inList .fstat') && document.querySelector('#inList .fstat').textContent"));
  const fileRes = await H.ev(linkShaJs('#inList a.dlbtn'));
  ok('ipad2: Open file uses a normal relay HTTPS URL, byte-exact (SHA-256)', fileRes && fileRes.status === 200 && fileRes.len === bigBuf.length && fileRes.sha === sha(bigBuf) && fileRes.type === 'application/octet-stream' && /filename="big-video\.bin"/.test(fileRes.disp || '') && fileRes.href.indexOf('/api/r/' + code + '/view/') === 0, JSON.stringify(fileRes));
  ok('ipad2 (iOS 9): no Download / Save button (Safari 9 cannot save downloads)', await H.ev("!document.querySelector('#inList a[download]')"));
  ok('ipad2 (iOS 9): Open file label + honest limit note', await H.ev("(() => { const a = document.querySelector('#inList a.dlbtn'); return !!a && a.textContent === 'Open file' && /Open file/.test(document.querySelector('#inList').textContent) && /iOS 9 Safari/.test(document.querySelector('#inList').textContent); })()"));
  await H.shot('relay-ipad2-received.png');

  // --- Done clears the server and leaves ---
  await H.ev("window.confirm = function () { return true; };");
  await touchTap(H, '#btnClear');
  ok('ipad2: Done returns to the start screen', await H.until("!document.querySelector('#scrStart').classList.contains('hidden') && document.querySelector('#scrSession').classList.contains('hidden')", 4000));
  ok('ipad2: Done reports relay files deleted', await H.until("/Relay files deleted/.test(document.querySelector('#startMsg').textContent)", 5000), await H.ev("document.querySelector('#startMsg').textContent"));
  let cleared = false;
  for (let i = 0; i < 20; i++) {
    const j = await (await fetch(BASE + '/api/r/' + code + '/idx')).json();
    if (Array.isArray(j) && j.length === 0) { cleared = true; break; }
    await sleep(200);
  }
  ok('relay server: idx is empty after Done', cleared);

  // --- limit: >64 MB file shows clear error, no upload attempt ---
  // (API limit tested above; here check client-side MAX_FILE path via a fake file would require a huge file, skip)

  // --- no JS errors ---
  const errors = events.filter((e) => {
    if (e.method === 'Runtime.exceptionThrown') return true;
    if (e.method === 'Log.entryAdded' && e.params && e.params.entry && e.params.entry.level === 'error') {
      const t = e.params.entry.text || '';
      if (/favicon|Failed to load resource|net::ERR/.test(t)) return false;
      return true;
    }
    if (e.method === 'Runtime.consoleAPICalled' && e.params && e.params.type === 'error') {
      const t = (e.params.args || []).map((a) => a.value || a.description || '').join(' ');
      if (/favicon|Failed to load resource|net::ERR/.test(t)) return false;
      return true;
    }
    return false;
  });
  ok('no JavaScript errors in relay tabs', errors.length === 0, errors.map((e) => JSON.stringify(e).slice(0, 360)).join(' || '));
}

async function main() {
  await apiTests();
  await uiTests();

  const bad = results.filter((r) => !r.cond);
  console.log('');
  if (bad.length) {
    console.log('RELAY TEST FAIL (' + bad.length + ' of ' + results.length + ')');
    process.exitCode = 1;
  } else {
    console.log('RELAY TEST PASS — ' + results.length + ' checks, screenshots in screenshots/');
  }
}

main().catch((e) => {
  console.error('RELAY TEST ERROR —', e && e.stack ? e.stack : e);
  process.exitCode = 1;
}).finally(async () => {
  try { ws && ws.close(); } catch (e) { /* ignore */ }
  try { chrome.kill(); } catch (e) { /* ignore */ }
  await sleep(400);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
