import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { stageWeb } from '../tools/stage.mjs'

const scratch = resolve('.build/android/tests')
mkdirSync(scratch, { recursive: true })
const tmp = mkdtempSync(join(scratch, 'stage-'))
try {
  const source = join(tmp, 'source')
  mkdirSync(join(source, 'assets'), { recursive: true })
  const write = (file, content) => writeFileSync(join(source, file), content)
  write('index.html', '<script src="https://example.invalid/remote.js"></script>')
  assert.throws(() => stageWeb(source, join(tmp, 'remote')), /本地资源/)
  const script = '<script src="./assets/start.js"></script>'
  write('index.html', script)
  assert.throws(() => stageWeb(source, join(tmp, 'missing')), /本地资源/)
  write('assets/start.js', 'void 0')
  write('index.html', '<link rel="stylesheet" href="./assets/missing.css">' + script)
  assert.throws(() => stageWeb(source, join(tmp, 'missing-css')), /样式/)
  write('index.html', script)
  const skip = ['.env', 'assets/.token.txt', 'private.p12', 'assets/start.js.map', 'sw.js', 'private.json']
  for (const file of skip) write(file, 'fixture')
  symlinkSync('start.js', join(source, 'assets/unsafe-link.js'))
  const good = join(tmp, 'staged')
  stageWeb(source, good)
  for (const file of [...skip, 'assets/unsafe-link.js']) assert(!existsSync(join(good, 'assets/www', file)))
  assert(existsSync(join(good, 'assets/www/assets/start.js')))
  console.log('Android 前端资源边界检查通过。')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
