/* 本探し by Urushihara - sw.js（オフラインでも画面が開くようにするための最小のService Worker） */
'use strict';
const VERSION = '1.0.2';
const CACHE = 'hon-sagashi-v' + VERSION;
const SHELL = ['./', 'index.html', 'style.css', 'lib.js', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // 国立国会図書館サーチのAPIなど、他サイトへの通信はそのまま通す（キャッシュしない）
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // 画面ファイルは常に最新を取りに行き、通信できない時だけ保存済みを使う
  e.respondWith(
    fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./')))
  );
});
