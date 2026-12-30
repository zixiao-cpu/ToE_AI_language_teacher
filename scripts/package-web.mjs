import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist-portable')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/)
const out = join(root, 'build/web')
mkdirSync(out, { recursive: true })
const stage = mkdtempSync(join(out, '.web-'))
try {
  const payload = join(stage, 'package')
  mkdirSync(payload)
  const files = []
  function include(file, path) {
    assert(lstatSync(file).isFile(), '资源必须为普通文件。')
    const dest = join(payload, path)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(file, dest)
    files.push(relative(payload, dest).split(sep).join('/'))
  }
  for (const name of readdirSync(dist, { recursive: true }).sort()) {
    const path = name.split(sep).join('/')
    const file = join(dist, name)
    if (lstatSync(file).isDirectory()) continue
    assert.match(path, /^(?:index\.html|sw\.js|manifest\.webmanifest|(?:icons|assets)\/[\w-]+\.(?:js|css|png)|licenses\/[\w-]+\.LICENSE)$/)
    include(file, 'site/' + path)
  }
  const page = readFileSync(join(dist, 'index.html'), 'utf8')
  const worker = readFileSync(join(dist, 'sw.js'), 'utf8')
  assert.ok(page.includes("script-src 'self'") && !worker.includes('__SHELL_'))
  for (const [, name] of page.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
    assert.ok(files.includes('site/' + name) && worker.includes(JSON.stringify(name)), '离线资源遗漏 ' + name)
  }
  for (const name of ['server.mjs', 'README.md']) include(join(root, 'web', name), name)
  const name = 'toe-AI-' + version + '-web.zip'
  const zip = join(stage, name)
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-cf', zip, ...files], { cwd: payload, windowsHide: true })
    execFileSync('tar.exe', ['-tf', zip], { windowsHide: true })
  } else {
    execFileSync('zip', ['-X', '-q', '-9', zip, ...files], { cwd: payload })
    execFileSync('unzip', ['-tq', zip])
    for (const member of files) {
      const data = execFileSync('unzip', ['-p', zip, member], { maxBuffer: 4 * 1024 * 1024 })
      assert.deepEqual(data, readFileSync(join(payload, member)))
    }
  }
  const sha = createHash('sha256').update(readFileSync(zip)).digest('hex')
  writeFileSync(zip + '.sha256', sha + '  ' + name + '\n')
  for (const ext of ['', '.sha256']) renameSync(zip + ext, join(out, name + ext))
  console.log('已生成 ' + join(out, name) + '，包含 ' + files.length + ' 个文件。')
} finally { rmSync(stage, { recursive: true, force: true }) }
