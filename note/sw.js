/* 번역 노트 서비스 워커: 인터넷 없이도 열림 */
const VER = 'note-v21';
const DICT = 'note-dict-v1'; // 사전 파일은 한 번 받으면 바꾸지 않음
const SHELL = ['./', './index.html', './app.js', './dict.js', './yomi.js', './ai.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const CDN = /^(https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|tessdata\.projectnaptha\.com))/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VER).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => (k.startsWith('note-v') && k !== VER) || (k.startsWith('note-dict-') && k !== DICT)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && (url.pathname.includes('/dict/') || url.pathname.includes('/kdict/'))) {
    e.respondWith(caches.open(DICT).then(async c => {
      const hit = await c.match(req.url);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok) c.put(req.url, r.clone());
      return r;
    }));
  } else if (url.origin === location.origin) {
    // 앱 파일: 저장본을 먼저 보여 주고 뒤에서 새 버전 받기
    e.respondWith(caches.open(VER).then(async c => {
      const hit = await c.match(req, { ignoreSearch: true });
      const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => null);
      return hit || (await net) || c.match('./index.html');
    }));
  } else if (CDN.test(req.url)) {
    e.respondWith(caches.open('note-cdn').then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok || r.type === 'opaque') c.put(req, r.clone());
      return r;
    }));
  }
});
