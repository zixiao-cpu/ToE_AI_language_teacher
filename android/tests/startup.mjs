// Exercise the exact WebView startup check emitted by the compiled application class.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { strict as assert } from 'node:assert'

const code = readFileSync(0, 'utf8')
function test(scenario = {}, expected = 0) {
  const window = { isSecureContext: true, crypto: { randomUUID() {} }, SnugNative: {},
    indexedDB: {}, snugNativeEvent() {}, ...scenario.window }
  if (scenario.denied) Object.defineProperty(window, 'indexedDB', { get() { throw new Error('denied') } })
  const navigator = { userAgent: 'Mozilla Android Chrome/' + (scenario.version || 125) + '.0' }
  const document = { styleSheets: [{}], readyState: 'complete', querySelector() { return scenario.alert }, ...scenario.document }
  assert.equal(runInNewContext(code, { window, navigator, document }, { timeout: 500 }), expected)
}

test()
test({ version: 80 }, 1)
test({ window: { crypto: {} } }, 1)
test({ window: { indexedDB: null } }, 2)
test({ denied: true }, 2)
test({ alert: true }, 3)
test({ window: { snugNativeEvent: null } }, 4)
test({ document: { styleSheets: [] } }, 4)
test({ document: { readyState: 'loading', styleSheets: [] } })
console.log('Android 启动探测脚本的 9 组模拟场景通过。')
