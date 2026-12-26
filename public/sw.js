// Network first, cache as fallback: the last seen scorecard stays readable offline.
self.addEventListener('fetch', e => {
  const { request: r } = e, path = new URL(r.url).pathname;
  if (r.method !== 'GET' || r.headers.get('authorization')?.length > 20 && !path.startsWith('/api/matches')) return;
  e.respondWith(fetch(r).then(res => { if (res.ok) { const copy = res.clone(); caches.open('kb1').then(c => c.put(r, copy)); } return res; }).catch(() => caches.match(r)));
});
self.addEventListener('install', e => e.waitUntil(caches.open('kb1').then(c => c.addAll(['/', '/app.js', '/manifest.json', '/api/matches/demo/balls']))));
