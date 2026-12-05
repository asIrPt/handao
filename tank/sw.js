const CACHE = 'tank-v0.14'
const ASSETS = [
  './',
  './index.html',
  './game.js',
  './mapgen.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

// 页面/HTML 永远走网络（no-store），避免旧页面被缓存；
// 其它静态资源网络优先，离线时回退到缓存
self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== location.origin) return

  const isDoc =
    req.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html')

  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then((res) => {
        if (!isDoc) {
          const copy = res.clone()
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {})
        }
        return res
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
  )
})
