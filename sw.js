const offlinePage = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#f5f5f7">
  <title>自媒体工作台 · 离线</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f5f7; color: #1d1d1f; font: 1rem/1.6 system-ui, sans-serif; }
    main { max-width: 28rem; padding: 2rem; }
    h1 { font-size: 1.5rem; }
    a { color: #005ec4; }
  </style>
</head>
<body>
  <main>
    <h1>无法连接自媒体工作台</h1>
    <p>请确认本机工作台服务正在运行，然后重新打开工作台。</p>
    <a href="/">重新打开工作台</a>
  </main>
</body>
</html>`

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.mode !== 'navigate') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname !== '/') return

  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(offlinePage, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  })))
})
