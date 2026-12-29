// Only a public API endpoint may enter the signed bundle. No operator secrets.
const url = process.env.SNUG_API_BASE_URL ?? ''
let valid = false
try {
  const address = new URL(url)
  const decoded = decodeURIComponent(url)
  valid = address.protocol === 'https:' && !address.username && !address.password && address.port !== '0' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(address.hostname) && /[.:]/.test(address.hostname) &&
    Buffer.byteLength(url) <= 2048 && !/[?#,\\\s\x00-\x1f\x7f]/.test(decoded) && !/\/\.{1,2}(?:\/|$)/.test(decoded) &&
    !/(?:^|[\s/=:])(?:sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{24,})/.test(decoded) &&
    /^https:\/\/[^/]+/i.test(url) && !url.split('/')[2].includes('@')
} catch {}
if (!valid) {
  console.error('SNUG_API_BASE_URL 必须是公开的 HTTPS 地址，不能包含凭据、查询参数或片段。')
  process.exitCode = 1
}
