"use strict";
/* ガラクタパーツ大戦 PWA service worker.
   - 画面（navigation）は network-first: 新しい版をすぐ出し、オフライン時だけ保存版を開く。
   - 画像などの静的ファイルは stale-while-revalidate: すぐ表示して裏で更新する。
   - オンライン対戦の /api/ と /healthz は絶対にキャッシュしない（SSE・状態中継のため）。
   ファイル構成や事前保存リストを変えたら CACHE_VERSION を上げること。 */
const CACHE_VERSION = "v6"; // Ver.1.0.6
const CACHE_NAME = "garakuta-parts-" + CACHE_VERSION;

const CARD_FILES = [
  "atk1.webp", "atk2.webp", "bag.webp", "battery.webp", "bigcharge.webp",
  "boom.webp", "cannon.webp", "charge.webp", "cheer.webp", "energy.webp",
  "extraarm.webp", "fridge.webp", "garakuta.webp", "heal.webp", "hp1.webp",
  "hp2.webp", "jet.webp", "junk.webp", "junkshield.webp", "junkthrow.webp",
  "leader-blue.webp", "leader-red.webp", "magichand.webp", "paper.webp",
  "punch.webp", "pushjunk.webp", "recycle.webp", "red1.webp", "reflect.webp",
  "roulette.webp", "shield.webp", "tidy.webp", "watergun.webp", "yaruki.webp",
];

const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/assets/logo.webp",
  ...CARD_FILES.map((name) => "/assets/cards/" + name),
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // HTTPキャッシュの古い画面を事前保存しないよう、必ずネットから取り直す。
    // 1つ失敗しても新しい版の有効化自体は止めない。
    await Promise.allSettled(PRECACHE_URLS.map(async (url) => {
      const res = await fetch(url, { cache: "reload" });
      if (isCacheable(res)) await cache.put(url, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isCacheable(response) {
  return response && (response.ok || response.type === "opaque");
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request.url, { cache: "no-store", credentials: "same-origin" });
    if (isCacheable(response)) {
      // "/" と "/index.html" のどちらで開いてもオフラインで開けるよう両方へ保存
      const copy = response.clone();
      await Promise.all([
        cache.put("/", copy.clone()),
        cache.put("/index.html", copy),
      ]);
    }
    return response;
  } catch (err) {
    const cached = await cache.match("/index.html", { ignoreSearch: true })
      || await cache.match("/", { ignoreSearch: true });
    if (cached) return cached;
    throw err;
  }
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: false });
  const update = fetch(request.url, { cache: "no-cache", credentials: "same-origin" })
    .then((response) => {
      if (isCacheable(response)) return cache.put(request, response.clone()).then(() => response);
      return response;
    })
    .catch(() => cached);
  if (cached) {
    event.waitUntil(update.catch(() => {}));
    return cached;
  }
  const response = await update;
  if (response) return response;
  throw new Error("offline and not cached: " + request.url);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // オンライン対戦の中継・接続確認は常にネットワーク直行（保存もしない）
  if (url.origin === self.location.origin &&
      (url.pathname.startsWith("/api/") || url.pathname === "/healthz")) {
    return;
  }

  if (request.mode === "navigate" ||
      url.pathname === "/index.html" || url.pathname === "/manifest.webmanifest") {
    event.respondWith(networkFirst(request));
    return;
  }
  // service worker自体はブラウザの更新確認に任せ、キャッシュ経由で返さない
  if (url.pathname === "/sw.js") return;

  // 同じサイトの静的ファイルと Google Fonts（文字表示用）だけ保存する
  const isSameOrigin = url.origin === self.location.origin;
  const isFont = url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com";
  if (isSameOrigin || isFont) {
    event.respondWith(staleWhileRevalidate(request, event));
  }
});
