// サーバーAPIのスモークテスト: ルーム作成→参加→SSE中継（意図・状態・モーダル回答）
import { spawn } from "node:child_process";

const PORT = 3199;
const base = `http://127.0.0.1:${PORT}`;
const server = spawn("node", ["server.js"], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT) },
  stdio: "ignore",
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function post(path, body) {
  const r = await fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
}
function listenEvents(code, token, bag) {
  const ctrl = new AbortController();
  fetch(`${base}/api/rooms/${code}/events?token=${token}`, { signal: ctrl.signal })
    .then(async (r) => {
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /event: (.+)/.exec(chunk)?.[1];
          const data = /data: (.+)/.exec(chunk)?.[1];
          if (ev && data) bag.push({ ev, data: JSON.parse(data) });
        }
      }
    }).catch(() => {});
  return ctrl;
}
let failed = false;
function check(name, cond) {
  console.log((cond ? "OK  " : "FAIL") + " " + name);
  if (!cond) failed = true;
}
try {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + "/healthz"); if (r.ok) break; } catch {}
    await sleep(100);
  }
  const top = await fetch(base + "/");
  const html = await top.text();
  check("トップページ配信", top.ok && html.includes("オンライン対戦"));
  check("最新ルール文言（欲張りアーム0/水鉄砲裏向き/予備バッテリー2）",
    html.includes("欲張りアーム") && html.includes("裏向き") && html.includes("付けるエネルギー2"));
  const img = await fetch(base + "/assets/cards/watergun.webp");
  check("カード画像配信", img.ok);

  const host = (await post("/api/rooms", { name: "ホスト" })).json;
  check("ルーム作成", !!host.code && host.idx === 0);
  const hostEvents = [], guestEvents = [];
  const c1 = listenEvents(host.code, host.token, hostEvents);
  await sleep(200);
  const guest = (await post(`/api/rooms/${host.code}/join`, { name: "ゲスト" })).json;
  check("ゲスト参加", guest.idx === 1);
  const c2 = listenEvents(host.code, guest.token, guestEvents);
  await sleep(300);
  check("presence通知", hostEvents.some((e) => e.ev === "presence" &&
    e.data.players[1]?.connected === true));
  const third = await post(`/api/rooms/${host.code}/join`, { name: "三人目" });
  check("3人目は拒否", third.status === 409);
  await post(`/api/rooms/${host.code}/msg`,
    { token: guest.token, msg: { type: "intent", intent: { fn: "doDraw" } } });
  await post(`/api/rooms/${host.code}/msg`,
    { token: host.token, msg: { type: "state", state: { turn: 1 } } });
  await post(`/api/rooms/${host.code}/msg`,
    { token: guest.token, msg: { type: "modalAnswer", id: 1, value: 0 } });
  await sleep(300);
  check("ゲスト→ホスト中継（intent/modalAnswer）",
    hostEvents.some((e) => e.ev === "msg" && e.data.type === "intent") &&
    hostEvents.some((e) => e.ev === "msg" && e.data.type === "modalAnswer"));
  check("ホスト→ゲスト中継（state）",
    guestEvents.some((e) => e.ev === "msg" && e.data.type === "state"));
  const bad = await post(`/api/rooms/${host.code}/msg`,
    { token: "wrong", msg: { type: "state" } });
  check("不正トークン拒否", bad.status === 403);
  const rejoin = (await post(`/api/rooms/${host.code}/join`, { token: guest.token })).json;
  check("トークン再接続", rejoin.idx === 1 && rejoin.rejoined === true);
  c1.abort(); c2.abort();
} finally {
  server.kill();
}
process.exit(failed ? 1 : 0);
