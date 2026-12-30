// SwiftDrop signaling + legacy relay.
//
// 1. Signaling relay (/api/s/<CODE>/...):
//    A tiny code-keyed store for WebRTC signaling (same proven pattern as SwiftCast).
//    Media NEVER passes through here — after the handshake, files flow directly
//    device-to-device, encrypted end-to-end (DTLS). Keys:
//    offer | answer | cand-o | cand-a | reset.
//
// 2. Legacy relay mode (/api/r/<CODE>/..., for old devices without WebRTC):
//    Files are uploaded in 256 KiB chunks and held TEMPORARILY in the Durable Object
//    so a browser with no WebRTC (e.g. iPad 2 on iOS 9 Safari) can exchange files with
//    a modern browser. This is honest store-and-forward relay, NOT peer-to-peer:
//      GET  idx                 -> JSON array of finished files [{id,name,size,type,chunks,from,ts}]
//      PUT  file                -> register/update a file's metadata (done:false, then done:true)
//      PUT  c-<fid>-<index>     -> store one 256 KiB chunk (raw body)
//      GET  c-<fid>-<index>     -> fetch one chunk
//      DELETE file/<fid>        -> remove one file's metadata + chunks
//      DELETE <other>           -> clear the whole session
//    Limits: 64 MiB per file, 64 files and 256 MiB per code, 30-minute expiry
//    (the alarm is refreshed by writes; GETs do not keep a session alive).
//
// Sessions and relay rooms use separate Durable Object name prefixes
// ("sd-" for signaling, "sr-" for relay) so codes never collide.

const TTL_MS = 30 * 60 * 1000;
const RELAY_CHUNK = 256 * 1024;
const RELAY_MAX_CHUNKS = 256; // 64 MiB per file
const RELAY_MAX_FILE = RELAY_CHUNK * RELAY_MAX_CHUNKS;
const RELAY_MAX_FILES = 64;
const RELAY_MAX_TOTAL = 256 * 1024 * 1024;
const RELAY_ID_RE = /^[a-z0-9]{6,24}$/;
const RELAY_CHUNK_KEY_RE = /^c-([a-z0-9]{6,24})-(\d{1,3})$/;
const RELAY_ALLOWED_FROM_RE = /^[a-z0-9]{6,24}$/;

function noStore(body, status = 200, type = "text/plain; charset=utf-8") {
  return new Response(body, {
    status,
    headers: { "content-type": type, "cache-control": "no-store" },
  });
}
function jsonRes(obj, status = 200) {
  return noStore(JSON.stringify(obj), status, "application/json; charset=utf-8");
}

function relayContentType(type) {
  const base = String(type || "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base) ? base : "application/octet-stream";
}

function relayDisposition(name) {
  const raw = String(name || "file");
  const fallback = raw.replace(/[^\x20-\x7e]/g, "_").replace(/["\\;]/g, "_").slice(0, 150) || "file";
  const encoded = encodeURIComponent(raw).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return "inline; filename=\"" + fallback + "\"; filename*=UTF-8''" + encoded;
}

export class Session {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async readRelayIndex() {
    let list = [];
    try {
      const raw = await this.state.storage.get("idx");
      list = JSON.parse(raw || "[]");
    } catch {
      list = [];
    }
    if (!Array.isArray(list)) list = [];
    return list.filter((m) => m && typeof m === "object" && typeof m.id === "string");
  }

  async putRelayMeta(req) {
    let m;
    try {
      m = JSON.parse(await req.text());
    } catch {
      return noStore("bad metadata", 400);
    }
    if (!m || typeof m !== "object") return noStore("bad metadata", 400);

    const id = String(m.id || "");
    if (!RELAY_ID_RE.test(id)) return noStore("bad id", 400);

    let name = String(m.name == null ? "" : m.name).replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!name) return noStore("bad name", 400);
    if (name.length > 180) name = name.slice(0, 180);

    const size = Number(m.size);
    if (!Number.isInteger(size) || size < 0) return noStore("bad size", 400);
    if (size > RELAY_MAX_FILE) return noStore("file too big — relay mode allows 64 MB per file", 413);
    const chunks = Math.ceil(size / RELAY_CHUNK);
    if (Number(m.chunks) !== chunks) return noStore("bad chunk count", 400);

    const type = String(m.type || "application/octet-stream").replace(/[\u0000-\u001f]/g, "").slice(0, 120) || "application/octet-stream";
    const from = RELAY_ALLOWED_FROM_RE.test(String(m.from || "")) ? String(m.from) : "unknown000";
    const done = m.done === true;

    const list = await this.readRelayIndex();
    const prev = list.find((x) => x.id === id);
    if (prev && prev.from !== from) return noStore("file id conflict", 409);

    const others = list.filter((x) => x.id !== id);
    if (others.length >= RELAY_MAX_FILES) return noStore("relay full — tap Done to clear", 413);
    let total = size;
    for (const x of others) total += Math.max(0, Number(x.size) || 0);
    if (total > RELAY_MAX_TOTAL) return noStore("relay full (256 MB per code) — tap Done to clear", 413);

    const entry = {
      id,
      name,
      size,
      chunks,
      type,
      from,
      done,
      ts: Number(m.ts) || Date.now(),
    };
    others.push(entry);
    await this.state.storage.put("idx", JSON.stringify(others));
    await this.state.storage.setAlarm(Date.now() + TTL_MS);
    return jsonRes({ ok: true });
  }

  async putRelayChunk(fid, index, req) {
    // Always drain the body first: returning a response while a request body is
    // still unread breaks the connection in workerd/Workers.
    const buf = await req.arrayBuffer();
    if (!Number.isInteger(index) || index < 0 || index >= RELAY_MAX_CHUNKS) return noStore("bad chunk", 400);
    if (buf.byteLength > RELAY_CHUNK) return noStore("chunk too large", 413);
    const list = await this.readRelayIndex();
    const meta = list.find((x) => x.id === fid);
    if (!meta) return noStore("unknown file", 404);
    if (index >= meta.chunks) return noStore("bad chunk index", 400);

    const expected = index === meta.chunks - 1 ? meta.size - index * RELAY_CHUNK : RELAY_CHUNK;
    if (expected <= 0 || expected > RELAY_CHUNK || buf.byteLength !== expected) {
      return noStore("bad chunk size", 400);
    }
    await this.state.storage.put("c-" + fid + "-" + index, buf);
    await this.state.storage.setAlarm(Date.now() + TTL_MS);
    return jsonRes({ ok: true });
  }

  async deleteRelayFile(fid) {
    if (!RELAY_ID_RE.test(fid)) return noStore("bad id", 400);
    const list = await this.readRelayIndex();
    const kept = list.filter((x) => x.id !== fid);
    if (kept.length !== list.length) await this.state.storage.put("idx", JSON.stringify(kept));
    const map = await this.state.storage.list({ prefix: "c-" + fid + "-", limit: 1000 });
    const keys = [...map.keys()];
    if (keys.length) await this.state.storage.delete(keys);
    return jsonRes({ ok: true });
  }

  // Stream a finalized relay file through a normal HTTPS URL (GET/HEAD /api/r/<CODE>/view/<fid>)
  // so old Safari (iPad 2 / iOS 9) can open it in the native viewer instead of a blob: link.
  // Supports single byte ranges (needed by Safari's video player) and inline Content-Disposition.
  async serveRelayFile(fid, req) {
    if (!RELAY_ID_RE.test(fid)) return noStore("not found", 404);
    const list = await this.readRelayIndex();
    const meta = list.find((x) => x.id === fid && x.done === true);
    if (!meta) return noStore("not found", 404);
    const size = Math.max(0, Number(meta.size) || 0);
    const badRange = () => new Response(null, {
      status: 416,
      headers: { "content-range": "bytes */" + size, "cache-control": "no-store" },
    });

    let start = 0, end = size - 1, status = 200;
    const range = req.headers.get("range");
    if (range && size > 0) {
      const rm = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (rm && (rm[1] !== "" || rm[2] !== "")) {
        if (rm[1] === "") {
          const suffix = parseInt(rm[2], 10);
          if (!Number.isFinite(suffix) || suffix <= 0) return badRange();
          start = Math.max(0, size - suffix);
        } else {
          start = parseInt(rm[1], 10);
          end = rm[2] === "" ? size - 1 : Math.min(parseInt(rm[2], 10), size - 1);
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
          return badRange();
        }
        status = 206;
      }
    }

    const headers = {
      "content-type": relayContentType(meta.type),
      "content-length": String(size === 0 ? 0 : end - start + 1),
      "content-disposition": relayDisposition(meta.name),
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    };
    if (status === 206) headers["content-range"] = "bytes " + start + "-" + end + "/" + size;
    if (req.method === "HEAD" || size === 0) return new Response(null, { status, headers });

    const storage = this.state.storage;
    const length = end - start + 1;
    async function writeRange(writer) {
      let pos = start;
      while (pos <= end) {
        const idx = Math.floor(pos / RELAY_CHUNK);
        const off = pos % RELAY_CHUNK;
        const raw = await storage.get("c-" + fid + "-" + idx);
        if (raw == null) throw new Error("missing chunk");
        const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        if (off >= bytes.length) throw new Error("missing chunk");
        const take = Math.min(bytes.length - off, end - pos + 1);
        await writer.write(bytes.slice(off, off + take));
        pos += take;
      }
    }

    // FixedLengthStream preserves Content-Length while streaming (Safari's native
    // viewer/video player likes having it); fall back to a normal stream if absent.
    if (typeof FixedLengthStream !== "undefined") {
      const fls = new FixedLengthStream(length);
      const writer = fls.writable.getWriter();
      (async () => {
        try {
          await writeRange(writer);
          await writer.close();
        } catch (err) {
          try { await writer.abort(err); } catch (e2) { /* ignore */ }
        }
      })();
      return new Response(fls.readable, { status, headers });
    }
    let pos = start;
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          if (pos > end) { controller.close(); return; }
          const idx = Math.floor(pos / RELAY_CHUNK);
          const off = pos % RELAY_CHUNK;
          const raw = await storage.get("c-" + fid + "-" + idx);
          if (raw == null) { controller.error(new Error("missing chunk")); return; }
          const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
          if (off >= bytes.length) { controller.error(new Error("missing chunk")); return; }
          const take = Math.min(bytes.length - off, end - pos + 1);
          controller.enqueue(bytes.slice(off, off + take));
          pos += take;
          if (pos > end) controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
    return new Response(stream, { status, headers });
  }

  async fetch(req) {
    const url = new URL(req.url);
    const key = url.pathname.replace(/^\/+/, "");
    const method = req.method;

    try {
      if (method === "DELETE") {
        if (key.startsWith("file/")) return await this.deleteRelayFile(key.slice(5));
        await this.state.storage.deleteAll();
        await this.state.storage.deleteAlarm();
        return noStore("ok");
      }

      if (method === "POST" || method === "PUT") {
        // --- legacy relay writes ---
        if (key === "file") return await this.putRelayMeta(req);
        const cm = key.match(RELAY_CHUNK_KEY_RE);
        if (cm) return await this.putRelayChunk(cm[1], parseInt(cm[2], 10), req);

        // --- WebRTC signaling writes (unchanged) ---
        const body = await req.text();
        const allowed = ["offer", "answer", "cand-o", "cand-a", "reset"];
        if (!allowed.includes(key)) {
          return noStore("bad key", 400);
        }
        if (key === "cand-o" || key === "cand-a") {
          let cur = [];
          try {
            const prev = await this.state.storage.get(key);
            if (prev) cur = JSON.parse(prev);
            if (!Array.isArray(cur)) cur = [];
          } catch {
            cur = [];
          }
          let add = [];
          try {
            add = JSON.parse(body);
          } catch {
            add = [];
          }
          if (!Array.isArray(add)) add = [add];
          cur = cur.concat(add).slice(-60); // bound memory; enough candidates for any session
          await this.state.storage.put(key, JSON.stringify(cur));
        } else if (key === "reset") {
          await this.state.storage.deleteAll();
        } else {
          await this.state.storage.put(key, body);
        }
        await this.state.storage.setAlarm(Date.now() + TTL_MS);
        return noStore("ok");
      }

      // --- GET / HEAD ---
      if (key === "idx") {
        // Only finished uploads are visible to receivers; in-progress uploads stay private.
        const list = (await this.readRelayIndex()).filter((m) => m.done === true);
        return jsonRes(list);
      }
      const vm = key.match(/^view\/([a-z0-9]{6,24})$/);
      if (vm) return await this.serveRelayFile(vm[1], req);
      const cm = key.match(RELAY_CHUNK_KEY_RE);
      if (cm) {
        const v = await this.state.storage.get(key);
        if (v == null) return noStore("not found", 404);
        return noStore(v, 200, "application/octet-stream");
      }

      // --- WebRTC signaling reads (unchanged) ---
      const v = await this.state.storage.get(key);
      return noStore(v == null ? "null" : v, 200, "application/json; charset=utf-8");
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/SQLITE_FULL|storage/i.test(msg)) {
        return noStore("relay storage full — tap Done to clear, or try again later", 507);
      }
      return noStore("relay error", 500);
    }
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const sm = url.pathname.match(/^\/api\/s\/([A-Za-z0-9]{3,12})(\/.+)$/);
    const rm = sm ? null : url.pathname.match(/^\/api\/r\/([A-Za-z0-9]{3,12})(\/.+)$/);
    if (!sm && !rm) {
      // Site files (/, manifest, icons, …) are served from assets before this runs.
      return new Response("not found", { status: 404 });
    }
    const code = (sm ? sm[1] : rm[1]).toUpperCase();
    const rest = sm ? sm[2] : rm[2];
    const id = env.SESSIONS.idFromName((sm ? "sd-" : "sr-") + code);
    const stub = env.SESSIONS.get(id);
    const fwd = new Request("https://do/" + rest.slice(1), {
      method: req.method,
      body: req.method === "GET" || req.method === "HEAD" || req.method === "DELETE" ? undefined : req.body,
      headers: req.headers,
    });
    return stub.fetch(fwd);
  },
};
