// Service Worker：只做壳的离线缓存，不碰 WebSocket 与实时音频。
// 实时连接走 /rt，SW 直接放行，绝不代理或缓存。
const CACHE = 'moss-live-shell-v6';

const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/live.css',
  '/design/tokens.css',
  '/design/app.css',
  '/design/orb.js',
  '/js/app.js',
  '/js/desktop-voice.js',
  '/js/native-session.js',
  '/js/session.js',
  '/js/mic.js',
  '/js/mic-worklet.js',
  '/js/playback.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 实时通道和健康检查永远走网络
  if (url.pathname === '/rt' || url.pathname.startsWith('/healthz')) return;
  if (request.method !== 'GET') return;

  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res.ok && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return res;
      })
      .catch(() => caches.match(request).then((hit) => hit || caches.match('/index.html'))),
  );
});
