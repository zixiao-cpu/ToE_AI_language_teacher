import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageWeb } from './stage.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
process.chdir(root)
const cache = resolve('.build/android')
const tools = join(cache, 'tools')
const source = resolve('android/app/src/main')
const output = resolve(process.env.SNUG_ANDROID_OUTPUT || 'build/android')
const cli = process.argv.slice(2)
const cleanEnv = { ...process.env }
for (const name of Object.keys(cleanEnv)) {
  if (name.startsWith('SNUG_ANDROID_')) delete cleanEnv[name]
}
if (!cleanEnv.JAVA_TOOL_OPTIONS?.endsWith('-Djava.awt.headless=true')) {
  cleanEnv.JAVA_TOOL_OPTIONS = ((cleanEnv.JAVA_TOOL_OPTIONS || '') + ' -Djava.awt.headless=true').trim()
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { env: cleanEnv, stdio: 'inherit', ...options })
}
function read(command, args) {
  return run(command, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
}
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function fetchTool(filename, url, sha, tmp, base64 = false) {
  const target = join(tools, filename)
  if (!existsSync(target)) {
    const file = join(tmp, filename)
    console.log('下载官方构建工具 ' + filename)
    run('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--max-time', '240',
      '--proto', '=https', '--proto-redir', '=https', url, '-o', file])
    if (base64) writeFileSync(file, Buffer.from(readFileSync(file, 'ascii'), 'base64'))
    if (digest(readFileSync(file)) !== sha) throw Error(filename + ' 下载校验失败，已停止构建。')
    renameSync(file, target)
  }
  if (digest(readFileSync(target)) !== sha) throw Error(filename + ' 缓存校验失败，请检查 ' + target)
  return target
}

function getTools(tmp) {
  const maven = 'https://dl.google.com/dl/android/maven2/com/android/tools/'
  const distribution = process.platform === 'darwin' ? 'osx' : process.platform === 'linux' && process.arch === 'x64' ? 'linux' : ''
  if (!distribution) throw Error('轻量打包支持 macOS 或 Linux x64。其他平台请使用 Android Gradle 工程。')
  const aaptJar = fetchTool(distribution === 'osx' ? 'aapt2.jar' : 'aapt2-linux.jar',
    maven + 'build/aapt2/8.11.2-12782657/aapt2-8.11.2-12782657-' + distribution + '.jar',
    distribution === 'osx' ? '911ccc23b918cd87c670ab7d0dc31d745f29d3f3211dfbd61c5331641535cbcb'
      : 'dc44dab4b02f1135c4f97aadabac8dddfa1f08ff9f030a7b1aa044b44fdd8a2d', tmp)
  const aapt = join(tmp, 'aapt2')
  writeFileSync(aapt, run('unzip', ['-p', aaptJar, 'aapt2'], { stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 32 * 1024 * 1024 }))
  chmodSync(aapt, 0o700)
  return {
    aapt,
    android: fetchTool('android.jar',
      'https://android.googlesource.com/platform/prebuilts/sdk/+/3b7daadc4e54d51439e5ae9b4dbd96cda8b6104e/36/public/android.jar?format=TEXT',
      '738e68485655e955b2703adfdd838f27b62a2f5fc4f95b2ad1be82ca3d7a9f46', tmp, true),
    d8: fetchTool('r8.jar', maven + 'r8/8.11.32/r8-8.11.32.jar',
      'f94dae9f2c852ad80115ad6e8ba803c6cdf8f01c137c96d7afd98482cdbc5f5a', tmp),
    apksig: fetchTool('apksig.jar', maven + 'build/apksig/8.11.2/apksig-8.11.2.jar',
      'c070ed1394629d74641aa0906f60b2ffa1ee77e6366a1f93437f59717b1aeb89', tmp),
  }
}

function signingIdentity(tmp) {
  const env = { ...cleanEnv }
  const settings = ['SNUG_ANDROID_KEYSTORE', 'SNUG_ANDROID_ALIAS', 'SNUG_ANDROID_STORE_PASSWORD', 'SNUG_ANDROID_KEY_PASSWORD']
  if (settings.some(name => process.env[name] !== undefined)) {
    for (const name of settings.slice(0, 3)) {
      if (!process.env[name]) throw Error('外部签名缺少 ' + name)
      env[name] = process.env[name]
    }
    if (process.env.SNUG_ANDROID_KEY_PASSWORD) env.SNUG_ANDROID_KEY_PASSWORD = process.env.SNUG_ANDROID_KEY_PASSWORD
    console.log('使用指定的外部签名证书。')
    return env
  }
  const target = join(cache, 'signing')
  env.SNUG_ANDROID_ALIAS = 'snug-local'
  env.SNUG_ANDROID_KEYSTORE = join(target, 'local.p12')
  if (!existsSync(target)) {
    const fresh = join(tmp, 'signing')
    mkdirSync(fresh, { mode: 0o700 })
    env.SNUG_ANDROID_STORE_PASSWORD = randomBytes(32).toString('hex')
    writeFileSync(join(fresh, 'password'), env.SNUG_ANDROID_STORE_PASSWORD, { mode: 0o600, flag: 'wx' })
    run('keytool', ['-genkeypair', '-storetype', 'PKCS12', '-keystore', join(fresh, 'local.p12'),
      '-storepass:env', 'SNUG_ANDROID_STORE_PASSWORD', '-keypass:env', 'SNUG_ANDROID_STORE_PASSWORD',
      '-alias', env.SNUG_ANDROID_ALIAS, '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10950',
      '-dname', 'CN=snug Local Android', '-noprompt'], { env })
    chmodSync(join(fresh, 'local.p12'), 0o600)
    renameSync(fresh, target)
  }
  if (!existsSync(env.SNUG_ANDROID_KEYSTORE) || !existsSync(join(target, 'password'))) {
    throw Error('本机签名资料不完整，已保留原目录。请恢复签名资料或指定外部证书。')
  }
  env.SNUG_ANDROID_STORE_PASSWORD = readFileSync(join(target, 'password'), 'utf8').trim()
  console.log('使用本机测试证书。升级请保留 .build/android/signing/，勿分发该目录。')
  return env
}

// Android 11+ refuses APKs whose uncompressed resources table is not four-byte aligned.
function verifyResourceAlignment(apk) {
  const zip = readFileSync(apk)
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw Error('APK 文件格式无效。')
  let at = zip.readUInt32LE(end + 16)
  while (at < end && zip.readUInt32LE(at) === 0x02014b50) {
    const len = zip.readUInt16LE(at + 28)
    if (zip.toString('utf8', at + 46, at + 46 + len) === 'resources.arsc') {
      const local = zip.readUInt32LE(at + 42)
      const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      if (data % 4) throw Error('APK 资源表未按 4 字节对齐。')
      return
    }
    at += 46 + len + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  throw Error('APK 不含资源表。')
}

function compileAndSign(tmp, { android, d8, apksig }, java, unsigned, signed, stage) {
  const classes = join(tmp, 'classes')
  const dex = join(tmp, 'dex')
  const jar = join(tmp, 'app.jar')
  mkdirSync(classes)
  mkdirSync(dex)
  run('javac', ['-encoding', 'UTF-8', '--release', '8', '-Xlint:-options', '-classpath', android, '-d', classes,
    ...readdirSync(java).filter(name => name.endsWith('.java')).sort().map(name => join(java, name))])
  run('jar', ['cf', jar, '-C', classes, '.'])
  run('java', ['-cp', d8, 'com.android.tools.r8.D8', '--release', '--min-api', '26', '--lib', android, '--output', dex, jar])
  // AAPT2 gives resources a stable timestamp. Keep that property for classes.dex as well.
  const bytecode = join(dex, 'classes.dex')
  const epoch = 946684800
  utimesSync(bytecode, epoch, epoch)
  run('zip', ['-q', '-X', '-9', '-j', unsigned, bytecode], { env: { ...cleanEnv, TZ: 'UTC' } })
  run('javac', ['-encoding', 'UTF-8', '-classpath', apksig, '-d', tmp, 'android/tools/SignAndVerify.java'])
  run('java', ['-cp', tmp + ':' + apksig, 'SignAndVerify', unsigned, signed, ...(stage ? [stage] : [])], { env: signingIdentity(tmp) })
}

function buildSmoke(tmp) {
  if (process.env.SNUG_ANDROID_KEYSTORE) throw Error('仅使用本机测试证书构建 instrumentation，不使用发布签名。')
  const sdk = getTools(tmp)
  const java = resolve('android/tests/device')
  const unsigned = join(tmp, 'test-unsigned.apk')
  const signed = join(tmp, 'test.apk')
  run(sdk.aapt, ['link', '-I', sdk.android, '--manifest', join(java, 'AndroidManifest.xml'),
    '--min-sdk-version', '26', '--target-sdk-version', '36', '--version-code', '1', '-o', unsigned])
  compileAndSign(tmp, sdk, java, unsigned, signed)
  if (cli[1]) {
    const app = resolve(cli[1])
    if (!read(sdk.aapt, ['dump', 'badging', app]).includes("package: name='com.zixiaocpu.snug'")) {
      throw Error('测试目标必须是 toe-AI 应用。')
    }
    run('java', ['-cp', tmp + ':' + sdk.apksig, 'SignAndVerify', '--same-cert', app, signed])
  }
  copyFileSync(signed, join(cache, 'smoke.apk'))
  console.log('已单独生成模拟器测试 APK。')
}

function build(tmp) {
  if (cli.length <= 2 && cli[0] === '--build-smoke') return buildSmoke(tmp)
  if (cli.length === 0) run('npm', ['run', 'build:portable'])
  else if (cli.length !== 2 || cli[0] !== '--assets') throw Error('用法  bash android/build.sh [--assets dist-portable]')
  const stage = join(tmp, 'stage')
  stageWeb(resolve(cli[1] || 'dist-portable'), stage)
  const { version, productName } = JSON.parse(readFileSync('package.json', 'utf8'))
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) throw Error('不支持此包版本。')
  const versionCode = String(version.split('.').reduce((code, part) => code * 1000 + Number(part), 0))
  const { aapt, android, d8, apksig } = getTools(tmp)
  const unsigned = join(tmp, 'unsigned.apk')
  const fileName = productName + '-' + version + '-android.apk'
  const signed = join(tmp, fileName)
  const manifest = join(tmp, 'AndroidManifest.xml')
  const xml = readFileSync(join(source, 'AndroidManifest.xml'), 'utf8')
  writeFileSync(manifest, xml.replace('<manifest ', '<manifest package="com.zixiaocpu.snug" '))
  const resources = join(tmp, 'resources.zip')
  const generated = join(tmp, 'generated.zip')
  run(aapt, ['compile', '--dir', join(source, 'res'), '-o', resources])
  run(aapt, ['compile', '--dir', join(stage, 'res'), '-o', generated])
  run(aapt, ['link', '-I', android, '--manifest', manifest, '--min-sdk-version', '26', '--target-sdk-version', '36',
    '--version-code', versionCode, '--version-name', version, '-A', join(stage, 'assets'), '-o', unsigned, resources, generated])
  compileAndSign(tmp, { android, d8, apksig }, join(source, 'java/com/zixiaocpu/snug'), unsigned, signed, stage)
  verifyResourceAlignment(signed)
  const info = read(aapt, ['dump', 'badging', signed])
  for (const expected of ["package: name='com.zixiaocpu.snug'", "versionName='" + version + "'", "versionCode='" + versionCode + "'",
    "application-label:'" + productName + "'", "minSdkVersion:'26'", "targetSdkVersion:'36'", "launchable-activity: name='com.zixiaocpu.snug.MainActivity'"]) {
    if (!info.includes(expected)) throw Error('应用清单检查失败 ' + expected)
  }
  const permissions = [...info.matchAll(/^uses-permission: name='([^']+)'/gm)].map(match => match[1])
  if (permissions.join() !== 'android.permission.INTERNET') throw Error('应用权限检查失败。')
  const appXml = read(aapt, ['dump', 'xmltree', signed, '--file', 'AndroidManifest.xml'])
  for (const required of ['android.intent.action.SEND', 'android.intent.action.PROCESS_TEXT', 'text/plain', 'image/png', 'image/jpeg', 'image/webp']) {
    if (!appXml.includes('"' + required + '"')) throw Error('分享入口缺失 ' + required)
  }
  if (!/android:allowBackup\([^)]+\)=false/.test(appXml) || !/android:usesCleartextTraffic\([^)]+\)=false/.test(appXml)
      || !appXml.includes('android:networkSecurityConfig(') || /android:debuggable\([^)]+\)=true/.test(appXml)
      || appXml.includes('E: instrumentation ')) throw Error('应用安全配置检查失败。')
  const policy = read(aapt, ['dump', 'xmltree', signed, '--file', 'res/xml/network_security_config.xml'])
  const domains = [...policy.matchAll(/T: '([^']+)'/g)].map(match => match[1]).sort()
  if (domains.join('|') !== ['127.0.0.1', 'localhost', '::1', '[::1]'].sort().join('|')
      || !/base-config[^\n]*\n\s*A: cleartextTrafficPermitted=false/.test(policy)
      || !/domain-config[^\n]*\n\s*A: cleartextTrafficPermitted=true/.test(policy)
      || policy.includes('includeSubdomains=true')) throw Error('回环 HTTP 范围检查失败。')
  const checksum = digest(readFileSync(signed)) + '  ' + fileName + '\n'
  mkdirSync(output, { recursive: true })
  copyFileSync(signed, join(output, fileName))
  writeFileSync(join(output, fileName + '.sha256'), checksum)
  console.log(join(output, fileName) + '\nSHA-256  ' + checksum.trim())
}

mkdirSync(tools, { recursive: true })
const tmp = mkdtempSync(join(cache, 'build-'))
try { build(tmp) } finally { rmSync(tmp, { recursive: true, force: true }) }
