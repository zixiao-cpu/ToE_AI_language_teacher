import { defineConfig } from 'vite'

// The bundled WKWebView opens local files. A classic script avoids ES module
// origin checks for file URLs without relaxing WebKit's security settings.
export default defineConfig({
  base: './',
  build: {
    target: 'safari17',
    modulePreload: false,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } },
  },
  plugins: [{
    name: 'offline-webview',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replaceAll(' crossorigin', '').replace('type="module"', 'defer')
          .replace('<head>', `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'">`)
      },
    },
  }],
})
