// tools/make-icons.mjs — generates all SwiftDrop PNG icons with zero dependencies.
// Design: dark tile, cyan ring, white "send" arrow (up). Run: node tools/make-icons.mjs
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";

function crc32(buf) {
  let c;
  const table = (crc32.table ||= (() => {
    const t = [];
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })());
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(w, h, fn) {
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const o = y * (1 + w * 3) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const BG = [11, 18, 32];
const BG2 = [17, 27, 46];
const ACC = [34, 211, 238];
const WHITE = [238, 245, 253];

function draw(x, y, S) {
  const nx = x / S;
  const ny = y / S;
  // subtle vertical gradient background
  let px = BG[0] + (BG2[0] - BG[0]) * ny;
  let pg = BG[1] + (BG2[1] - BG[1]) * ny;
  let pb = BG[2] + (BG2[2] - BG[2]) * ny;
  // cyan ring
  const r = Math.hypot(nx - 0.5, ny - 0.5);
  if (r > 0.34 && r < 0.41) {
    px = ACC[0];
    pg = ACC[1];
    pb = ACC[2];
  }
  // white up arrow (send)
  let arrow = false;
  if (ny >= 0.27 && ny <= 0.45) {
    const hw = ((ny - 0.27) / 0.18) * 0.2;
    if (Math.abs(nx - 0.5) <= hw) arrow = true;
  }
  if (ny > 0.45 && ny <= 0.73 && Math.abs(nx - 0.5) <= 0.075) arrow = true;
  if (arrow) {
    px = WHITE[0];
    pg = WHITE[1];
    pb = WHITE[2];
  }
  return [Math.round(px), Math.round(pg), Math.round(pb)];
}

const out = path.join(process.cwd(), "public");
fs.mkdirSync(out, { recursive: true });
for (const [name, size] of [
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["apple-touch-icon.png", 180],
  ["favicon.png", 64],
]) {
  fs.writeFileSync(path.join(out, name), png(size, size, (x, y) => draw(x, y, size)));
  console.log("wrote", name);
}

// iOS app icon (1024x1024, opaque RGB — App Store / iPad home screen requirement).
// Xcode 14+ generates every smaller size from this single "universal" icon.
const iosIconDir = path.join(process.cwd(), "ios", "SwiftDrop", "Assets.xcassets", "AppIcon.appiconset");
fs.mkdirSync(iosIconDir, { recursive: true });
fs.writeFileSync(path.join(iosIconDir, "AppIcon-1024.png"), png(1024, 1024, (x, y) => draw(x, y, 1024)));
console.log("wrote ios/SwiftDrop/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png");
