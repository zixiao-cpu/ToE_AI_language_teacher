import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const allowed = /\.(?:m?js|css|png|jpe?g|webp|svg|ico|woff2?|webmanifest|json|txt|license)$/i

function place(source, dest) {
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(source, dest)
}

// Never copy a development tree, hidden files, source maps or symbolic links into the package.
export function stageWeb(source, stage) {
  if (!lstatSync(source).isDirectory()) throw Error('请选择前端构建目录。')
  const web = join(stage, 'assets/www')
  function visit(folder) {
    for (const entry of readdirSync(join(source, folder), { withFileTypes: true })) {
      const rel = join(folder, entry.name)
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(entry.name) || entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (folder || entry.name === 'assets' || entry.name === 'icons' || entry.name === 'licenses') visit(rel)
      } else if (entry.isFile() && (rel === 'index.html' || allowed.test(entry.name))) {
        if (!folder && !/^(index\.html|manifest\.webmanifest|favicon\.ico|apple-touch-icon\.png)$/.test(rel)) continue
        const license = folder.split(sep)[0] === 'licenses'
        if (license && !/\.(?:txt|license)$/i.test(rel)) continue
        if (!license && /\.(?:txt|json|license)$/i.test(rel)) continue
        place(join(source, rel), join(web, rel))
      }
    }
  }
  visit('')
  const html = readFileSync(join(web, 'index.html'), 'utf8')
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)]
  if (!scripts.length) throw Error('缺少本地启动脚本，请先构建共用前端。')
  for (const [, url] of scripts) {
    if (!/^(?:\.\/|\/)?(?:[\w-]+\/)*[\w.-]+\.m?js$/.test(url) || !existsSync(join(web, url))) {
      throw Error('启动脚本必须来自已打包的本地资源。')
    }
  }
  for (const [, url] of html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
    if (!/^(?:\.\/|\/)?(?:[\w-]+\/)*[\w.-]+$/.test(url) || !allowed.test(url) || !existsSync(join(web, url))) {
      throw Error('缺少本地页面样式、图标或清单文件。')
    }
  }
  const launcher = join(web, 'icons/icon_512x512.png')
  place(existsSync(launcher) ? launcher : join(root, 'src/ui/logo.png'), join(stage, 'res/drawable-nodpi/toe_ai.png'))
  for (const [file, name] of [
    ['LICENSE', 'toe-AI'],
    ['node_modules/preact/LICENSE', 'preact'],
    ['node_modules/lucide-preact/LICENSE', 'lucide-preact'],
    ['native/Vendor/FlowTranslate.LICENSE', 'FlowTranslate'],
  ]) {
    const dest = join(web, 'licenses', name + '.LICENSE')
    if (!existsSync(dest)) place(join(root, file), dest)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw Error('用法  node android/tools/stage.mjs dist-portable <构建目录>')
  stageWeb(resolve(process.argv[2]), resolve(process.argv[3]))
}
