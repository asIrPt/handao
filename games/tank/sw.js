const CACHE = 'tank-v1.11.12'
const ASSETS = [
  './',
  './index.html',
  './game.js',
  './mapgen.js',
  './input.js',
  './arena.js',
  './bot.js',
  './tdm.js',
  './tdm-mode.js',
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

// 网络请求最多等 3 秒，超时直接回退缓存，避免离线时长时间卡加载
const NET_TIMEOUT_MS = 3000
function fetchWithTimeout(req) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT_MS)
  return fetch(req, { cache: 'no-store', signal: ctrl.signal }).finally(() => clearTimeout(timer))
}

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
    fetchWithTimeout(req)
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
