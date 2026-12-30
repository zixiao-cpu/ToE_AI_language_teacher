// Optional loopback-only launcher for a static toe-AI build. No third-party
// dependencies, file writes, request logging, redirects or public listener.
import { createServer, request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const mime = {
  html: 'text/html;charset=utf-8', js: 'text/javascript;charset=utf-8', css: 'text/css;charset=utf-8',
  png: 'image/png', webmanifest: 'application/manifest+json', LICENSE: 'text/plain;charset=utf-8',
}
function end(res, code) {
  if (res.headersSent) return res.destroy()
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify({ error: { message: 'HTTP ' + code } }))
}
function localURL(value) {
  if (!value) return ''
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(value) || new URL(value).href !== value) {
    throw new Error('本机模型地址须为 http://127.0.0.1:端口/v1')
  }
  return value
}

function forward(req, res, local, origin) {
  const path = req.url.slice('/_snug/local'.length)
  if (!local || req.headers['x-snug-local'] !== local || req.headers['sec-fetch-site'] !== 'same-origin' ||
    (req.headers.origin && req.headers.origin !== origin)) return end(res, 403)
  const post = req.method === 'POST'
  const headers = { Accept: 'application/json' }
  if (post) {
    if (!['/chat/completions', '/completions'].includes(path) || req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json') return end(res, 403)
    const length = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 1 || length > 20 * 1024 * 1024) return end(res, 413)
    headers['Content-Length'] = length
    headers['Content-Type'] = 'application/json'
    headers.Accept = 'text/event-stream, application/json'
  } else if (req.method !== 'GET' || path !== '/models') return end(res, 405)
  if (req.headers.authorization) headers.Authorization = req.headers.authorization
  const upstream = request(local + path, { method: req.method, headers, agent: false }, response => {
    const code = response.statusCode ?? 502
    const type = response.headers['content-type'] ?? 'application/json'
    res.writeHead(code, {
      'Content-Type': /^text\/event-stream\b/i.test(type) ? 'text/event-stream;charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store',
    })
    response.once('error', () => res.destroy())
    response.pipe(res)
  })
  upstream.setTimeout(post ? 180_000 : 15_000, () => upstream.destroy())
  upstream.once('error', () => end(res, 502))
  res.once('close', () => upstream.destroy())
  if (post) req.pipe(upstream)
  else upstream.end()
}

export function webServer(root, service = 'http://127.0.0.1:1234/v1') {
  const local = localURL(service)
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (req.headers.host !== host) return end(res, 403)
    if (req.url.startsWith('/_snug/local/')) return forward(req, res, local, 'http://' + host)
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(res, 405)
    const path = req.url === '/' ? 'index.html' : req.url.slice(1)
    if (!/^(?:index\.html|manifest\.webmanifest|sw\.js|(?:assets|icons)\/[\w-]+\.(?:js|css|png)|licenses\/[\w-]+\.LICENSE)$/.test(path)) {
      return end(res, 404)
    }
    try {
      let body = await readFile(join(root, path))
      if (local && path === 'index.html') {
        body = Buffer.from(body.toString().replace('</head>', '<meta name="snug-local" content="' + local + '"></head>'))
      }
      res.writeHead(200, { 'Content-Type': mime[path.split('.').pop()], 'Cache-Control': path.startsWith('assets/')
        ? 'public, max-age=31536000, immutable' : 'no-cache' })
      res.end(body)
    } catch { end(res, 404) }
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '4186' },
    root: { type: 'string', default: fileURLToPath(new URL('./site/', import.meta.url)) },
    local: { type: 'string', default: 'http://127.0.0.1:1234/v1' }, static: { type: 'boolean' } } })
  await readFile(join(values.root, 'index.html')).catch(() => { throw new Error('未找到网页文件，请先运行 npm run build:portable。') })
  const local = values.static ? '' : values.local
  const server = webServer(values.root, local)
  server.once('error', err => {
    console.error(err.code === 'EADDRINUSE' ? '端口已被占用，请用 --port 4187 指定其他端口。' : '启动失败，请检查端口。')
    process.exitCode = 1
  })
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log('toe-AI 已启动  http://127.0.0.1:' + server.address().port + '/')
    if (local) console.log('本机模型  ' + local + '   使用 --static 可关闭转发')
    console.log('按 Ctrl+C 停止。更换网页端口后，浏览器会使用独立的本地数据。')
  })
}
