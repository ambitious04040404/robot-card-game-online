// サーバーAPIのスモークテスト: ルーム作成→参加→SSE中継（意図・状態・モーダル回答）
// ＋ランダムマッチ（待ち合わせ→自動マッチ→キャンセル）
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
  check("オンライン対戦ボタンが白文字でも読める（背景色あり）",
    html.includes(".big-btn.online{background:var(--purple);color:#fff}"));
  check("ランダムマッチ入口（ルームコードも残る）",
    html.includes("ランダムマッチ") && html.includes("ルームを作る") && html.includes("コードで入る"));
  check("先攻／後攻演出（対戦・各戦開始、オンラインは各自の視点）",
    html.includes('id="turn-order"') && html.includes("先攻！") &&
    html.includes("後攻！") && html.includes("turnOrderSeq") &&
    html.includes("fxTurnOrder(firstPlayer,battle)"));
  check("試合開始の単独演出なし（先攻/後攻演出に統合・少し長め）",
    !html.includes('id="match-intro"') && !html.includes("fxMatchStart") &&
    !html.includes("matchIntroSeq") &&
    html.includes("試合開始！　第1戦") &&
    html.includes("TURN_ORDER_MS=REDUCED?1150:1980"));
  check("ランダム種類演出（対戦開始時、先攻/後攻演出の前、オンライン同期）",
    html.includes('id="market-reveal"') && html.includes("今回のランダム") &&
    html.includes("fxMarketReveal(G.market.items)") &&
    html.includes("marketRevealMs()") &&
    html.includes("220+i*320") &&
    html.includes("lastMarketKey") &&
    html.indexOf("fxMarketReveal(G.market.items);") <
      html.indexOf("fxTurnOrder(firstPlayer,G.battle);"));
  check("2戦目へ進める（古いmodalCloseで先攻/後攻選択を閉じない）",
    html.includes('netSend({type:"modalClose",id:id})') &&
    html.includes("NET.currentModalId!==msg.id") &&
    html.includes("msg.id<=NET.closedModalId"));
  check("オンライン送信は直列化（状態・選択肢・操作の到着順を保つ）",
    html.includes("NET.sendChain=(NET.sendChain||Promise.resolve()).then(send,send)"));
  check("相手ターンに手札が捨てる対象に見えない（weakModeは端末ローカル・自分のターンだけ表示）",
    html.includes("var weakPick=myTurn&&G.weakMode;") &&
    html.includes('(weakPick?" weakpick":"")') &&
    html.includes('weakBtn.innerHTML=weakPick?"捨てるカードを選んで！"') &&
    html.includes("s.weakMode=false;") &&
    !html.includes('netSendIntent({fn:"weakMode"') &&
    html.includes("G.weakMode=localWeakMode&&G.turn===NET.idx&&!G.battleOver;"));
  check("試合中のログが見切れない（上部バー収まり＋ログ枠は本文だけスクロール）",
    html.includes("#topbar .supply-pill{flex:0 1 auto;min-width:0") &&
    html.includes("function openLog()") &&
    html.includes("#topbar #net-status{flex:0 1 auto;min-width:0") &&
    html.includes("#modal.log-modal,#modal.discard-modal{") &&
    html.includes("body.scrollTop=body.scrollHeight"));
  check("ログ表示が試作と同形（件数・番号付き・最新強調・終端表示）",
    html.includes('showInfo("ログ（全"+G.log.length+"件）",logHTML()') &&
    html.includes("古い順・一番下が最新（全") &&
    html.includes('class="log-no"') &&
    html.includes('" latest"') &&
    html.includes("― 最新はここまで ―") &&
    html.includes(".log-list div.log-entry.latest{"));
  check("使い終わったカード（捨て札）が見れる（両者・場一覧にも表示）",
    html.includes("data-discard-view") &&
    html.includes("function openDiscard(idx)") &&
    html.includes("function discardRowsHTML(p)") &&
    html.includes("の捨て札（使い終わったカード "));
  check("手札の上に合計枚数付き「捨て札を見る」ボタン（両者分を1画面）",
    html.includes('id="btn-discard-all"') &&
    html.includes('class="discard-all-btn"') &&
    html.includes("function openDiscardAll()") &&
    html.includes("function discardAllHTML()") &&
    html.includes('discardAllBtn.textContent="捨て札を見る（"') &&
    html.includes("G.players[0].discard.length+G.players[1].discard.length") &&
    html.includes('document.getElementById("btn-discard-all").onclick'));
  check("ログ／捨て札ビューアは開いたまま自動更新（render経由・ホスト/ゲスト共通）",
    html.includes("function refreshInfoViewer()") &&
    html.includes("var infoViewer = null;") &&
    html.includes('{kind:"log"}') &&
    html.includes('{kind:"discard",idx:idx}') &&
    html.includes('{kind:"discardAll"}') &&
    // renderLocal の末尾で更新し、ゲストは状態受信→render() で同じ経路を通る
    html.includes("fitNames(document.getElementById(\"game\"));\n  refreshInfoViewer();") &&
    html.includes("G=msg.state;") &&
    // 選択ポップ／ピッカーがビューアを置き換えたら自動更新で上書きしない
    html.includes("infoViewer=null; /* a choice pop replaces") &&
    html.includes("infoViewer=null; /* a picker replaces"));
  check("ゲストへ両者の捨て札とログが同期される（伏せるのはホストの手札・山札だけ）",
    html.includes("s.players[0].hand=s.players[0].hand.map") &&
    html.includes("s.players[0].deck=s.players[0].deck.map") &&
    !html.includes("s.players[0].discard=") &&
    !html.includes("s.players[1].discard=") &&
    !html.includes("s.log="));
  check("退出直後の古い行動で次マッチが止まらない（intent世代管理）",
    html.includes("intentGen") &&
    html.includes("if(gen!==NET.intentGen)return;") &&
    html.includes("NET.processing=false;NET.intentGen++;") &&
    html.includes("if(G===gameAtIntent)G.busy=false;done();"));
  check("送信失敗は自動再送（_seqで重複排除・操作の二重実行なし）",
    html.includes("msg._seq=++NET.sendSeq;") &&
    html.includes("NET.sendSeq=Math.max(NET.sendSeq,Date.now()*1000);") &&
    html.includes("if(n<2)return sleep(600*(n+1))"));
  check("ホスト再入室でもモーダル番号が巻き戻らない＋やり直し通知",
    html.includes("NET.modalSeq=Math.max(NET.modalSeq,Date.now());") &&
    html.includes("相手が再接続したよ。対戦は最初からやり直しだよ") &&
    html.includes("prevMatchId!==G.matchId"));
  check("連打の古い操作・演出中の操作をホストが落とす",
    html.includes('id:G.players[1].hand[handIdx]') &&
    html.includes("G.players[1].hand[intent.handIdx]!==intent.id") &&
    html.includes("if(G.busy){done();return;}"));
  check("BO3/BO5設定（デフォルトBO3・保存・紙版ルール）",
    html.includes('id="fmt-bo3"') && html.includes('id="fmt-bo5"') &&
    html.includes('localStorage.getItem("robot-format")==="bo5"?"bo5":"bo3"') &&
    html.includes('localStorage.setItem("robot-format",k)') &&
    html.includes('bo5:{key:"bo5",label:"BO5（紙版ルール）",short:"BO5",winsNeeded:3,baseHp:[3,3,3,4,4],') &&
    html.includes("marketTypes:6,stockEach:3,basicStock:4") &&
    html.includes("marketTypes:5,stockEach:2,basicStock:3"));
  check("BO5は全モード共通・オンラインはホスト設定が状態で届く",
    html.includes("G={mode:mode,format:f.key,") &&
    html.includes("if(G.wins[winner]>=winsNeeded())") &&
    html.includes("function rulesHTML()") &&
    html.includes("部屋を作る側の設定") &&
    html.includes("winStars(G.wins[0])"));
  check("UI強化（倒せる表示・危険予告・攻撃合計・マッチポイント・再戦導線）",
    html.includes("倒せる！") && html.includes("危険予告：やる気+") &&
    html.includes("攻撃合計 パンチ") && html.includes("マッチポイント") &&
    html.includes("すぐ再戦！") && html.includes("すぐ次の戦いへ") &&
    html.includes("巻き返しチャンス！") && html.includes("fxBigHit") &&
    html.includes("あと1ダメージ！"));
  check("攻撃演出（ロケットパンチの飛ぶ拳・飛び道具・ビーム・ルーレット・ガード弾き・オンライン同期）",
    html.includes("fx-fist") && html.includes("function fxImpact(") &&
    html.includes('fxAttack(playerIdx,"junk")') &&
    html.includes('fxAttack(playerIdx,"roulette",r)') &&
    html.includes("fx-wheel") && html.includes("fx-beam-core") &&
    html.includes("fx-splash") && html.includes("function fxShakeGame(") &&
    html.includes(".fighter.active .robot-wrap.lunge-r") &&
    html.includes('["fxAttack","fxNum","fxPop","fxResult","fxShield","fxDefeat","fxGlow","fxBigHit"]'));
  check("ロボパンチはポロンって弱そうなロケットパンチ（拳だけ外れて飛んで戻る・本体は突進しない・小さい薄い衝撃）",
    html.includes("ポロンって弱そうなロケットパンチ") &&
    html.includes('fxSpawn(fistSvg,sx,sy,"fx-fist",1150)') &&
    html.includes("fxImpact(tx+dir*16,ty,42") &&
    !html.includes("fxRobotClone") && !html.includes("fx-robot-clone") &&
    html.includes("fx-ring-weak") && html.includes("fx-spark-weak") &&
    html.includes("fx-star-weak") && html.includes("var sparkCount=weak?2:8") &&
    /* 他の攻撃の衝撃サイズは従来通り */
    html.includes('fxImpact(d.x,d.y-14,132,"#fff3a6")') &&
    html.includes('fxImpact(d.x,d.y-12,190,"#f08a24")'));
  check("最新ルール文言（欲張りアーム0/水鉄砲裏向き/予備バッテリー2）",
    html.includes("欲張りアーム") && html.includes("裏向き") && html.includes("付けるエネルギー2"));
  const img = await fetch(base + "/assets/cards/watergun.webp");
  check("カード画像配信", img.ok);

  // PWA: manifest / アイコン / service worker / ホーム画面追加案内
  check("PWAのhead（manifest・アイコン・theme-color・iOS用meta）",
    html.includes('<link rel="manifest" href="/manifest.webmanifest">') &&
    html.includes('href="/icons/icon-192.png"') &&
    html.includes('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">') &&
    html.includes('name="theme-color"') &&
    html.includes('name="apple-mobile-web-app-capable" content="yes"') &&
    html.includes('name="apple-mobile-web-app-title" content="ガラクタ大戦"'));
  check("ホーム画面に追加ボタン（Androidは直接・iOSは手順・standaloneでは非表示）",
    html.includes('id="btn-install" hidden>ホーム画面に追加</button>') &&
    html.includes('window.addEventListener("beforeinstallprompt"') &&
    html.includes("promptEvent.prompt()") &&
    html.includes("共有ボタン") && html.includes("「ホーム画面に追加」") &&
    html.includes('window.matchMedia("(display-mode: standalone)")') &&
    html.includes('navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"})'));
  const manifestRes = await fetch(base + "/manifest.webmanifest");
  const manifest = await manifestRes.json();
  check("manifest配信（名前・横画面・standalone・アイコン192/512/maskable）",
    manifestRes.ok &&
    (manifestRes.headers.get("content-type") || "").includes("application/manifest+json") &&
    (manifestRes.headers.get("cache-control") || "").includes("no-cache") &&
    manifest.name === "ガラクタパーツ大戦" &&
    manifest.short_name === "ガラクタ大戦" &&
    manifest.display === "standalone" &&
    manifest.orientation === "landscape" &&
    manifest.start_url === "/?source=pwa" && manifest.scope === "/" &&
    manifest.icons.some((i) => i.sizes === "192x192" && i.purpose === "any") &&
    manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "any") &&
    manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable"));
  async function pngSize(path) {
    const r = await fetch(base + path);
    if (!r.ok || !(r.headers.get("content-type") || "").includes("image/png")) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    const isPng = buf.length > 24 && buf.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    return isPng ? [buf.readUInt32BE(16), buf.readUInt32BE(20)] : null;
  }
  const icon192 = await pngSize("/icons/icon-192.png");
  const icon512 = await pngSize("/icons/icon-512.png");
  const iconMaskable = await pngSize("/icons/icon-maskable-512.png");
  const appleIcon = await pngSize("/apple-touch-icon.png");
  check("PWAアイコン実寸（192・512・maskable512・apple180）",
    icon192?.[0] === 192 && icon192?.[1] === 192 &&
    icon512?.[0] === 512 && icon512?.[1] === 512 &&
    iconMaskable?.[0] === 512 && iconMaskable?.[1] === 512 &&
    appleIcon?.[0] === 180 && appleIcon?.[1] === 180);
  const swRes = await fetch(base + "/sw.js");
  const sw = await swRes.text();
  check("service worker配信（no-cache・scope許可）",
    swRes.ok &&
    (swRes.headers.get("content-type") || "").includes("text/javascript") &&
    (swRes.headers.get("cache-control") || "").includes("no-cache") &&
    swRes.headers.get("service-worker-allowed") === "/");
  check("service workerは画面network-first・API/healthzをキャッシュしない",
    sw.includes('request.mode === "navigate"') &&
    sw.includes("networkFirst(request)") &&
    sw.includes('url.pathname.startsWith("/api/")') &&
    sw.includes('url.pathname === "/healthz"') &&
    sw.includes('if (request.method !== "GET") return;') &&
    sw.includes('CACHE_VERSION = "v9"') &&
    sw.includes("self.skipWaiting()") &&
    sw.includes("self.clients.claim()") &&
    sw.includes('cache: "reload"') &&
    sw.includes('cache: "no-store"') &&
    sw.includes('type === "SKIP_WAITING"') &&
    sw.includes('"/assets/logo.webp"') &&
    sw.includes('"watergun.webp"') && sw.includes('"leader-blue.webp"'));

  check("版表示と更新の自動反映（メニュー右下Ver.1.0.9・更新確認・対戦中はバナー）",
    html.includes('id="app-version"') && html.includes("Ver.1.0.9") &&
    html.includes('id="update-banner"') &&
    html.includes("新しい版があります。タップで更新") &&
    html.includes('updateViaCache:"none"') &&
    html.includes("reg.update()") &&
    html.includes('"controllerchange"') &&
    html.includes('postMessage({type:"SKIP_WAITING"})'));
  check("状況チップが一目で分かる（装着中・枠／未装着・付けるエネルギー／次のターン／裏向き、枠からはみ出さない）",
    html.includes("状況が一目で分かるチップ") &&
    html.includes('chip-state eq">装着中・') &&
    html.includes('chip-state uneq">未装着・') &&
    html.includes("まだ付けていない。付けるにはエネルギー") &&
    html.includes("エネルギー不足") &&
    html.includes('chip-state side">次のターン</span>') &&
    html.includes("横向き：次の自分のターンに手札へ入って使える") &&
    html.includes('chip-state sealed">裏向き</span>') &&
    html.includes(".chip.side{transform:none") &&
    html.includes(".fighter .chip{max-width:100%;box-sizing:border-box}"));
  check("カード詳細がスクロールなし1画面・名前と効果が全部表示（場・手札・一覧、枠からはみ出さない）",
    html.includes("card detail + names/effects fully visible") &&
    html.includes("#modal.detail-modal,#modal.basic-detail-modal{") &&
    html.includes("overflow:hidden;\n    width:min(860px,100%)") &&
    html.includes("height:min(300px,calc(var(--bh)*.54))") &&
    html.includes(".pile-foot .mn{white-space:normal;overflow:visible;text-overflow:clip;") &&
    html.includes(".pile-foot .stat-badge,.hand-foot .stat-badge{") &&
    html.includes(".gcell .gname .pick-cost{position:static") &&
    html.includes(".gcell .gdesc{white-space:normal;overflow:visible;overflow-wrap:anywhere;"));
  check("ホームと基本を拾うところがスクロールなし1画面（BO3/BO5の場も1列）",
    html.includes("one-screen home + basic pick") &&
    html.includes("--bh:100svh") && html.includes("--bh:100svw") &&
    html.includes(".menu-btns{grid-template-columns:repeat(3,minmax(0,1fr))") &&
    html.includes("#menu{display:grid;grid-template-rows:minmax(0,1fr) auto auto auto;") &&
    html.includes("#menu h1 img{height:100%;max-height:100%;width:auto;") &&
    html.includes("max-width:min(880px,98%)") &&
    html.includes("#modal.basic-modal .modal-body{overflow:hidden") &&
    html.includes("#modal.basic-detail-modal .detail-rows{display:grid;") &&
    html.includes('marketEl.style.gridTemplateColumns="1.5fr repeat("+G.market.items.length'));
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

  // ランダムマッチ: 先に待った側がホスト、後から来た側がゲストで自動マッチ
  const q1 = (await post("/api/random/join", { name: "先待ち" })).json;
  check("ランダムマッチ待ち合わせ", q1.status === "waiting" && !!q1.ticket);
  const q1status = (await post("/api/random/status", { ticket: q1.ticket })).json;
  check("待ち合わせ中ステータス", q1status.status === "waiting");
  const q2 = (await post("/api/random/join", { name: "後から" })).json;
  check("ランダムマッチ成立（後から側がゲスト）",
    q2.status === "matched" && q2.idx === 1 && !!q2.code && !!q2.token);
  const q1matched = (await post("/api/random/status", { ticket: q1.ticket })).json;
  check("待ち側もマッチを知る（ホスト・同じルーム）",
    q1matched.status === "matched" && q1matched.idx === 0 && q1matched.code === q2.code);
  const rEvents1 = [], rEvents2 = [];
  const rc1 = listenEvents(q1matched.code, q1matched.token, rEvents1);
  const rc2 = listenEvents(q2.code, q2.token, rEvents2);
  await sleep(300);
  check("ランダムマッチ相手の接続通知（自動開始のきっかけ）",
    rEvents1.some((e) => e.ev === "presence" && e.data.players[1]?.connected === true &&
      e.data.players[1]?.name === "後から"));
  await post(`/api/rooms/${q2.code}/msg`,
    { token: q2.token, msg: { type: "intent", intent: { fn: "doDraw" } } });
  await sleep(200);
  check("ランダムマッチでも中継が効く",
    rEvents1.some((e) => e.ev === "msg" && e.data.type === "intent"));
  rc1.abort(); rc2.abort();

  // キャンセルした待ち手とは組まない
  const q3 = (await post("/api/random/join", { name: "やめる人" })).json;
  const q3cancel = (await post("/api/random/cancel", { ticket: q3.ticket })).json;
  check("待ち合わせキャンセル", q3.status === "waiting" && q3cancel.status === "cancelled");
  const q4 = (await post("/api/random/join", { name: "次の人" })).json;
  check("キャンセル済みとはマッチしない", q4.status === "waiting");
  const q4cancel = (await post("/api/random/cancel", { ticket: q4.ticket })).json;
  check("キャンセル後始末", q4cancel.status === "cancelled");
  const qBad = await post("/api/random/status", { ticket: "no-such-ticket" });
  check("不明チケットは失効扱い", qBad.status === 404 && qBad.json.status === "expired");

  // 再接続で相手に peerJoined が届く（ホストが状態・未回答選択肢を送り直すきっかけ）
  const room2 = (await post("/api/rooms", { name: "再接続ホスト" })).json;
  const hEvents = [], gEvents = [];
  const hc = listenEvents(room2.code, room2.token, hEvents);
  await sleep(150);
  const guest2 = (await post(`/api/rooms/${room2.code}/join`, { name: "再接続ゲスト" })).json;
  let gc = listenEvents(room2.code, guest2.token, gEvents);
  await sleep(300);
  gc.abort();
  await sleep(300);
  gc = listenEvents(room2.code, guest2.token, gEvents);
  await sleep(400);
  check("再接続で peerJoined 通知",
    hEvents.some((e) => e.ev === "peer" && e.data.type === "peerJoined" && e.data.idx === 1));
  // _seq 重複（再送）は1回だけ中継
  const dup1 = await post(`/api/rooms/${room2.code}/msg`,
    { token: guest2.token, msg: { type: "intent", intent: { fn: "doDraw" }, _seq: 424242 } });
  const dup2 = await post(`/api/rooms/${room2.code}/msg`,
    { token: guest2.token, msg: { type: "intent", intent: { fn: "doDraw" }, _seq: 424242 } });
  await sleep(300);
  check("再送の重複は捨てる（操作の二重実行防止）",
    dup1.json.delivered >= 1 && dup2.json.duplicate === true &&
    hEvents.filter((e) => e.ev === "msg" && e.data._seq === 424242).length === 1);
  // 退出でルームが閉じ、後からコードで入れない
  await post(`/api/rooms/${room2.code}/msg`, { token: guest2.token, msg: { type: "leave" } });
  await sleep(200);
  check("退出が相手に届く", hEvents.some((e) => e.ev === "msg" && e.data.type === "leave"));
  const joinDead = await post(`/api/rooms/${room2.code}/join`, { name: "遅れてきた人" });
  check("退出後のルームには入れない（待ちぼうけ防止）", joinDead.status === 404);
  hc.abort(); gc.abort();

  // マッチ成立直後のキャンセルは相手を置き去りにしない（matched を返す）
  const q5 = (await post("/api/random/join", { name: "直後キャンセル" })).json;
  const q6 = (await post("/api/random/join", { name: "相手" })).json;
  const q5cancel = (await post("/api/random/cancel", { ticket: q5.ticket })).json;
  check("マッチ直後キャンセルは matched を返す",
    q6.status === "matched" && q5cancel.status === "matched" && q5cancel.code === q6.code);
  await post(`/api/rooms/${q6.code}/msg`, { token: q5cancel.token, msg: { type: "leave" } });

  // ランダムマッチを何度も繰り返しても待ち行列・ルームが詰まらない
  let cyclesOk = true;
  for (let i = 0; i < 10; i++) {
    const qa = (await post("/api/random/join", { name: "周回A" + i })).json;
    const qb = (await post("/api/random/join", { name: "周回B" + i })).json;
    const qaStatus = (await post("/api/random/status", { ticket: qa.ticket })).json;
    if (!(qa.status === "waiting" && qb.status === "matched" && qaStatus.status === "matched" &&
          qaStatus.idx === 0 && qb.idx === 1 && qaStatus.code === qb.code)) cyclesOk = false;
    await post(`/api/rooms/${qb.code}/msg`, { token: qaStatus.token, msg: { type: "leave" } });
  }
  const health = await (await fetch(base + "/healthz")).json();
  if(!(cyclesOk && health.waiting === 0)) console.log("cycles debug", cyclesOk, health);
  check("ランダムマッチ10周回（退出でルーム掃除・待ちなし）", cyclesOk && health.waiting === 0);
} finally {
  server.kill();
}
process.exit(failed ? 1 : 0);
