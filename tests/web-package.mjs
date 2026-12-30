// Unpack an actual distribution outside the source tree. This verifies that
// "node server.mjs" works without npm, the working directory or our dev server.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const version = JSON.parse(await readFile('package.json', 'utf8')).version
const name = 'toe-AI-' + version + '-web.zip'
const archive = resolve('build/web', name)
const digest = createHash('sha256').update(await readFile(archive)).digest('hex')
assert.equal((await readFile(archive + '.sha256', 'utf8')).trim(), digest + '  ' + name)
const folder = await mkdtemp(join(tmpdir(), 'toe-AI-web-smoke-'))

async function check(args, target) {
  const child = spawn(process.execPath, ['server.mjs', '--port', '0', ...args], {
    cwd: folder, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  })
  const exit = once(child, 'exit')
  const timeout = setTimeout(() => child.kill(), 15_000)
  try {
    let output = '', origin
    for await (const part of child.stdout.iterator({ destroyOnReturn: false })) {
      output += part
      origin = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (origin) break
    }
    assert.ok(origin, '网页启动器未返回本机地址')
    const request = path => fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(4000) })
    const index = await request('')
    assert.equal(index.status, 200)
    const manifest = await (await request('manifest.webmanifest')).json()
    assert.equal(manifest.name, 'toe-AI')
    assert.equal(manifest.short_name, 'toe-AI')
    assert.match(index.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    const html = await index.text()
    assert.ok(html.includes("script-src 'self'"))
    assert.equal(html.match(/name="snug-local" content="([^"]+)"/)?.[1], target)
    for (const entry of await readdir(join(folder, 'site'), { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue
      const file = join(entry.parentPath, entry.name)
      const member = file.slice(join(folder, 'site').length + 1).split(sep).join('/')
      const response = await request(member)
      assert.equal(response.status, 200, member)
      if (member === 'index.html') assert.equal(await response.text(), html)
      else assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(join('dist-portable', member)))
      if (member.endsWith('.js')) assert.match(response.headers.get('content-type'), /javascript/)
      if (member.endsWith('.webmanifest')) assert.match(response.headers.get('content-type'), /manifest\+json/)
    }
    for (const file of ['server.mjs', 'README.md', 'package.json']) assert.equal((await request(file)).status, 404)
    console.log('PASS standalone archive and asset integrity', target ?? 'static')
  } finally {
    clearTimeout(timeout)
    child.kill()
    await exit
  }
}

try {
  if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', archive, '-C', folder], { windowsHide: true })
  else execFileSync('unzip', ['-qq', archive, '-d', folder])
  assert.deepEqual((await readdir(folder)).sort(), ['README.md', 'server.mjs', 'site'])
  await check([], 'http://127.0.0.1:1234/v1')
  await check(['--static'], undefined)
  const custom = 'http://127.0.0.1:11434/v1'
  await check(['--local', custom], custom)
} finally {
  await rm(folder, { recursive: true, force: true })
}
