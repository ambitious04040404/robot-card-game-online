"use strict";
/**
 * ポンコツロボット（仮）オンライン対戦 — Render等に載せられる単体Nodeサーバー。
 * 依存パッケージなし（Node標準モジュールのみ）。
 * ホスト（ルーム作成者）のブラウザがゲーム進行の正となり、サーバーは
 * ルームコードによる2人のマッチングと、状態・操作・選択肢の中継だけを行う。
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
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActive > ROOM_TTL_MS) {
      room.players.forEach((p) => { if (p) p.clients.forEach((c) => { try { c.end(); } catch {} }); });
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".webp": "image/webp", ".png": "image/png",
  ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".json": "application/json",
  ".ico": "image/x-icon", ".woff2": "font/woff2",
};
function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("not found"); return; }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Cache-Control": path.extname(file) === ".html" ? "no-store" : "public, max-age=86400",
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (url.pathname === "/healthz") { sendJson(res, 200, { ok: true, rooms: rooms.size }); return; }

    if (req.method === "POST" && url.pathname === "/api/rooms") {
      const body = await readBody(req);
      const code = newCode();
      const token = crypto.randomBytes(18).toString("hex");
      const room = {
        code, createdAt: Date.now(), lastActive: Date.now(),
        players: [{ token, name: cleanName(body.name, "プレイヤー1"), clients: new Set() }, null],
      };
      rooms.set(code, room);
      sendJson(res, 200, { code, token, idx: 0 });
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
        room.players[1] = { token, name: cleanName(body.name, "プレイヤー2"), clients: new Set() };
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
        room.lastActive = Date.now();
        const other = room.players[1 - idx];
        let delivered = 0;
        if (other) other.clients.forEach((c) => { sseSend(c, "msg", msg); delivered++; });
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
