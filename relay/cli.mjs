import { readFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Ledger } from './ledger.mjs'
import { gateway, webOrigins } from './gateway.mjs'
import { readRoutes } from './routes.mjs'

process.umask(0o077)
const [command, ...args] = process.argv.slice(2)
const root = process.env.SNUG_RELAY_HOME || '.snug-relay'
const file = join(root, 'channels.json')
function load() {
  let config
  try { config = JSON.parse(readFileSync(file, 'utf8')) }
  catch { throw new Error('无法读取渠道配置。请参考 relay/channels.example.json 创建 ' + file) }
  return readRoutes(config, process.env)
}

function run() {
  if (!['serve', 'issue', 'list', 'limits', 'revoke', 'usage', 'check'].includes(command)) {
    console.log('用法 npm run relay -- serve | check | issue 用户名 [总次数] [每分钟次数] | list | limits 编号 总次数 每分钟次数 | revoke 编号 | usage 编号')
    return
  }
  const routes = ['serve','check'].includes(command) ? load() : null
  const origins = routes ? webOrigins(process.env.SNUG_WEB_ORIGINS) : undefined
  if (command === 'check') return console.log('配置有效，可发布的模型数量为', routes.size)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const ledger = new Ledger(join(root, 'relay.sqlite'))
  if (command === 'serve') {
    const port = Number(process.env.SNUG_RELAY_PORT || 4399)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的服务端口。')
    const server = createServer({ requestTimeout: 30000, headersTimeout: 10000 }, gateway(routes, ledger, { origins }))
    server.on('error', () => {
      console.error('无法启动中转服务，请检查端口。')
      process.exitCode = 1
    })
    server.listen(port, '127.0.0.1', () => console.log('snug AI 正在监听 http://127.0.0.1:' + port + '/v1'))
    const close = () => server.close(() => ledger.close())
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
    return
  }
  try {
    if (command === 'issue') {
      const result = ledger.issue(...args)
      console.log('用户编号', result.id, '，以下密钥仅显示一次，请妥善保存。')
      console.log(result.apiKey)
    }
    if (command === 'list') console.table(ledger.list())
    if (command === 'limits') ledger.setLimits(...args)
    if (command === 'revoke') ledger.revoke(...args)
    if (command === 'usage') console.table(ledger.usage(...args))
  } finally {
    ledger.close()
  }
}

try { run() }
catch (err) {
  console.error(err.code ? '操作失败，请检查中转目录、数据库和运行权限。' : err.message)
  process.exitCode = 1
}
