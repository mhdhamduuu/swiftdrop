// SwiftDrop signaling relay.
// A tiny code-keyed store for WebRTC signaling, same proven pattern as SwiftCast.
// Media NEVER passes through here — after the handshake, files flow directly
// device-to-device (LAN Wi-Fi when both devices are home, STUN/Internet otherwise),
// encrypted end-to-end (DTLS). The relay only brokers offer/answer/ICE candidates.
// Endpoint shape:  /api/s/<CODE>/<key>   key = offer | answer | cand-o | cand-a | reset
//   GET  returns the stored value (JSON or the literal text "null" when empty)
//   POST stores the body (cand keys APPEND to a bounded array)
//   DELETE /api/s/<CODE>/reset clears the session
// Sessions auto-expire via a Durable Object alarm (30 min — transfer sessions live
// longer than mirroring sessions).

export class Session {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const key = url.pathname.replace(/^\/+/, "");
    const method = req.method;

    if (method === "DELETE") {
      await this.state.storage.deleteAll();
      return new Response("ok");
    }

    if (method === "POST" || method === "PUT") {
      const body = await req.text();
      const allowed = ["offer", "answer", "cand-o", "cand-a", "reset"];
      if (!allowed.includes(key)) {
        return new Response("bad key", { status: 400 });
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
      await this.state.storage.setAlarm(Date.now() + 30 * 60 * 1000);
      return new Response("ok");
    }

    // GET
    const v = await this.state.storage.get(key);
    return new Response(v == null ? "null" : v, {
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/api\/s\/([A-Za-z0-9]{3,12})(\/.+)$/);
    if (!m) {
      // Site files (/, manifest, icons, …) are served from assets before this runs.
      return new Response("not found", { status: 404 });
    }
    const code = m[1].toUpperCase();
    const id = env.SESSIONS.idFromName("sd-" + code);
    const stub = env.SESSIONS.get(id);
    const fwd = new Request("https://do/" + m[2].slice(1), {
      method: req.method,
      body: req.method === "GET" || req.method === "HEAD" || req.method === "DELETE" ? undefined : req.body,
      headers: req.headers,
    });
    return stub.fetch(fwd);
  },
};
