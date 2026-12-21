"use strict";
/**
 * ガラクタパーツ大戦オンライン対戦 — Render等に載せられる単体Nodeサーバー。
 * 依存パッケージなし（Node標準モジュールのみ）。
 * ホスト（ルーム作成者／ランダムマッチで先に待っていた側）のブラウザが
 * ゲーム進行の正となり、サーバーはルームコード・ランダムマッチによる
 * 2人のマッチングと、状態・操作・選択肢の中継だけを行う。
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");
const ROOM_TTL_MS = 2 * 3600 * 1000;
const MAX_BODY = 512 * 1024;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** code -> {code, createdAt, lastActive, players:[{token,name,clients:Set}], } */
const rooms = new Map();
/**
 * ランダムマッチの待ち行列。
 * ticket -> {ticket, name, createdAt, lastSeen, status:"waiting"|"matched",
 *            code, token, idx}
 * 先に待っていた側がホスト（idx 0）、後から来た側がゲスト（idx 1）。
 * 待っている側は status をポーリングして相手が見つかったことを知る。
 * ポーリングが途絶えた待ち手（タブを閉じた等）は失効させて、
 * 次に来た人をその人と組ませない。
 */
const queue = new Map();
const QUEUE_STALE_MS = 30 * 1000;
const QUEUE_MATCHED_TTL_MS = 10 * 60 * 1000;

function newCode() {
  let code = "";
  do {
    code = "";
    for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  } while (rooms.has(code));
  return code;
}
function cleanName(v, fallback) {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 12) : "";
  return s || fallback;
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(new Error("bad json")); }
    });
    req.on("error", reject);
  });
}
function sseSend(client, event, data) {
  try { client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch {}
}
function broadcastPresence(room) {
  const payload = {
    players: room.players.map((p) => p ? { name: p.name, connected: p.clients.size > 0 } : null),
  };
  room.players.forEach((p) => { if (p) p.clients.forEach((c) => sseSend(c, "presence", payload)); });
}
function playerByToken(room, token) {
  if (!room || typeof token !== "string") return -1;
  return room.players.findIndex((p) => p && p.token === token);
}
function createRoom(hostName, guestName) {
  const code = newCode();
  const room = {
    code, createdAt: Date.now(), lastActive: Date.now(),
    players: [
      { token: crypto.randomBytes(18).toString("hex"), name: cleanName(hostName, "プレイヤー1"), clients: new Set(), seenSeqs: new Set() },
      guestName == null ? null
        : { token: crypto.randomBytes(18).toString("hex"), name: cleanName(guestName, "プレイヤー2"), clients: new Set(), seenSeqs: new Set() },
    ],
  };
  rooms.set(code, room);
  return room;
}
function pruneQueue(now) {
  for (const [ticket, entry] of queue) {
    if (entry.status === "waiting" && now - entry.lastSeen > QUEUE_STALE_MS) queue.delete(ticket);
    else if (entry.status === "matched" && now - entry.createdAt > QUEUE_MATCHED_TTL_MS) queue.delete(ticket);
  }
}
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActive > ROOM_TTL_MS) {
      room.players.forEach((p) => { if (p) p.clients.forEach((c) => { try { c.end(); } catch {} }); });
      rooms.delete(code);
    }
  }
  pruneQueue(now);
}, 60 * 1000).unref();

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".webp": "image/webp", ".png": "image/png",
  ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".json": "application/json",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".ico": "image/x-icon", ".woff2": "font/woff2",
};
function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("not found"); return; }
    const ext = path.extname(file);
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      // sw.js / manifest は更新をすぐ拾えるよう毎回確認させる
      // （古い service worker が残ると新しい版に切り替わりにくい）。
      "Cache-Control": ext === ".html" ? "no-store"
        : (rel === "/sw.js" || ext === ".webmanifest") ? "no-cache"
        : "public, max-age=86400",
    };
    if (rel === "/sw.js") headers["Service-Worker-Allowed"] = "/";
    res.writeHead(200, headers);
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (url.pathname === "/healthz") {
      sendJson(res, 200, { ok: true, rooms: rooms.size, waiting: [...queue.values()].filter((e) => e.status === "waiting").length });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/rooms") {
      const body = await readBody(req);
      const room = createRoom(body.name, null);
      sendJson(res, 200, { code: room.code, token: room.players[0].token, idx: 0 });
      return;
    }

    /* ---- ランダムマッチ ---- */
    if (req.method === "POST" && url.pathname === "/api/random/join") {
      const body = await readBody(req);
      const now = Date.now();
      pruneQueue(now);
      const ticket = crypto.randomBytes(18).toString("hex");
      const entry = {
        ticket, name: cleanName(body.name, ""), createdAt: now, lastSeen: now,
        status: "waiting", code: null, token: null, idx: null,
      };
      // 生きている待ち手がいれば、その人をホストにして即マッチ
      const waiter = [...queue.values()].find((e) => e.status === "waiting");
      queue.set(ticket, entry);
      if (waiter) {
        const room = createRoom(waiter.name, entry.name);
        waiter.status = "matched"; waiter.code = room.code;
        waiter.token = room.players[0].token; waiter.idx = 0;
        entry.status = "matched"; entry.code = room.code;
        entry.token = room.players[1].token; entry.idx = 1;
        sendJson(res, 200, { status: "matched", ticket, code: room.code, token: entry.token, idx: 1 });
      } else {
        sendJson(res, 200, { status: "waiting", ticket });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/random/status") {
      const body = await readBody(req);
      const entry = typeof body.ticket === "string" ? queue.get(body.ticket) : null;
      if (!entry) { sendJson(res, 404, { status: "expired", error: "待ち合わせが切れたよ" }); return; }
      entry.lastSeen = Date.now();
      if (entry.status === "matched") {
        sendJson(res, 200, { status: "matched", code: entry.code, token: entry.token, idx: entry.idx });
      } else {
        sendJson(res, 200, { status: "waiting" });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/random/cancel") {
      const body = await readBody(req);
      const entry = typeof body.ticket === "string" ? queue.get(body.ticket) : null;
      if (!entry) { sendJson(res, 200, { status: "cancelled" }); return; }
      if (entry.status === "matched") {
        // ちょうど相手が見つかった直後のキャンセル。相手を置き去りに
        // しないようマッチ情報を返し、クライアント側で入室してから
        // 退出（相手に通知）してもらう。
        sendJson(res, 200, { status: "matched", code: entry.code, token: entry.token, idx: entry.idx });
      } else {
        queue.delete(entry.ticket);
        sendJson(res, 200, { status: "cancelled" });
      }
      return;
    }

    if (parts[0] === "api" && parts[1] === "rooms" && parts[2]) {
      const code = parts[2].toUpperCase();
      const room = rooms.get(code);
      if (!room) { sendJson(res, 404, { error: "ルームが見つからないよ。コードを確認してね" }); return; }

      if (req.method === "POST" && parts[3] === "join") {
        const body = await readBody(req);
        // 同じトークンでの再接続（リロード等）
        const existing = playerByToken(room, body.token);
        if (existing >= 0) {
          room.lastActive = Date.now();
          sendJson(res, 200, { code, token: body.token, idx: existing, rejoined: true });
          return;
        }
        if (room.players[1]) { sendJson(res, 409, { error: "このルームはもう2人いるよ" }); return; }
        const token = crypto.randomBytes(18).toString("hex");
        room.players[1] = { token, name: cleanName(body.name, "プレイヤー2"), clients: new Set(), seenSeqs: new Set() };
        room.lastActive = Date.now();
        broadcastPresence(room);
        sendJson(res, 200, { code, token, idx: 1 });
        return;
      }

      if (req.method === "GET" && parts[3] === "events") {
        const idx = playerByToken(room, url.searchParams.get("token"));
        if (idx < 0) { sendJson(res, 403, { error: "参加者ではないよ" }); return; }
        res.writeHead(200, {
          "Content-Type": "text/event-stream", "Cache-Control": "no-store",
          Connection: "keep-alive", "X-Accel-Buffering": "no",
        });
        res.write(": connected\n\n");
        const player = room.players[idx];
        player.clients.add(res);
        room.lastActive = Date.now();
        broadcastPresence(room);
        // 相手に再接続を伝える（ホストは状態を送り直す）
        const other = room.players[1 - idx];
        if (other) other.clients.forEach((c) => sseSend(c, "peer", { type: "peerJoined", idx }));
        const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25000);
        req.on("close", () => {
          clearInterval(ping);
          player.clients.delete(res);
          room.lastActive = Date.now();
          broadcastPresence(room);
        });
        return;
      }

      if (req.method === "POST" && parts[3] === "msg") {
        const body = await readBody(req);
        const idx = playerByToken(room, body.token);
        if (idx < 0) { sendJson(res, 403, { error: "参加者ではないよ" }); return; }
        const msg = body.msg;
        if (!msg || typeof msg.type !== "string") { sendJson(res, 400, { error: "bad msg" }); return; }
        // クライアントの再送（届いたのに応答が失われた場合）で
        // 操作や選択回答が二重に届かないよう、_seq で重複を捨てる。
        if (typeof msg._seq === "number") {
          const seen = room.players[idx].seenSeqs;
          if (seen.has(msg._seq)) { sendJson(res, 200, { ok: true, delivered: 0, duplicate: true }); return; }
          seen.add(msg._seq);
          if (seen.size > 300) seen.delete(seen.values().next().value);
        }
        room.lastActive = Date.now();
        const other = room.players[1 - idx];
        let delivered = 0;
        if (other) other.clients.forEach((c) => { sseSend(c, "msg", msg); delivered++; });
        // 退出は対戦の終了。ルームを閉じて、後からコードで入った人が
        // 誰もいないルームで待ち続けないようにする（リロード再接続は
        // leave を送らないので影響しない）。
        if (msg.type === "leave") rooms.delete(code);
        sendJson(res, 200, { ok: true, delivered });
        return;
      }
    }

    if (req.method === "GET") { serveStatic(req, res, url.pathname); return; }
    res.writeHead(405); res.end();
  } catch (err) {
    sendJson(res, 400, { error: String(err && err.message || err) });
  }
});
server.listen(PORT, HOST, () => console.log(`robot-card-game-online listening on ${HOST}:${PORT}`));
