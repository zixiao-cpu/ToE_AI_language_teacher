import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const shared = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'"
const online = "; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; worker-src 'self'; manifest-src 'self'"

function webShell() {
  return {
    name: 'toe-AI-installable-web',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const add = (fileName, source) => this.emitFile({ type: 'asset', fileName, source })
        const assets = ['manifest.webmanifest', 'icons/icon_192x192.png', 'icons/icon_512x512.png']
        const digest = createHash('sha256')
        for (const file of assets) {
          const data = readFileSync('web/' + file)
          add(file, data)
          digest.update(data)
        }
        for (const [file, asset] of Object.entries(bundle)) {
          if (assets.includes(file)) continue
          assets.push(file)
          digest.update(asset.type === 'chunk' ? asset.code : asset.source)
        }
        if (!assets.includes('index.html')) throw new Error('无法生成离线页面，缺少入口文件。')
        const worker = readFileSync('web/sw.js', 'utf8')
        const version = digest.update(worker).digest('hex').slice(0, 20)
        add('sw.js', worker.replace('__SHELL_VERSION__', version).replace('__SHELL_ASSETS__', JSON.stringify(assets.sort())))
        for (const [name, path] of Object.entries({
          'toe-AI.LICENSE': 'LICENSE', 'FlowTranslate.LICENSE': 'native/Vendor/FlowTranslate.LICENSE', 'preact.LICENSE': 'node_modules/preact/LICENSE',
          'lucide-preact.LICENSE': 'node_modules/lucide-preact/LICENSE',
        })) add('licenses/' + name, readFileSync(path))
      },
    },
  }
}

// A classic script also runs inside the macOS file-based WKWebView, whose
// content policy forbids all network access. Native shells further restrict it.
export default defineConfig(({ mode }) => {
  const portable = mode === 'portable'
  return {
    base: './',
    build: {
      outDir: portable ? 'dist-portable' : 'dist',
      target: portable ? ['chrome105', 'safari17', 'firefox121'] : 'safari17',
      modulePreload: false,
      cssCodeSplit: !portable,
      rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } },
    },
    plugins: [{
      name: 'offline-webview',
      apply: 'build',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          const policy = shared + (portable ? online : '')
          const extras = portable ? `
    <meta name="theme-color" content="#ffffff" />
    <meta name="referrer" content="no-referrer" />
    <link rel="manifest" href="./manifest.webmanifest" />
    <link rel="apple-touch-icon" href="./icons/icon_192x192.png" />` : ''
          return html.replaceAll(' crossorigin', '').replace('type="module"', 'defer')
            .replace('<head>', `<head>
    <meta http-equiv="Content-Security-Policy" content="${policy}">${extras}`)
        },
      },
    }, portable && webShell()],
  }
})
