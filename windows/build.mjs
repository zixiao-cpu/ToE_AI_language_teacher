import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const script = fileURLToPath(import.meta.url)
const windows = dirname(script)
const root = dirname(windows)
const cache = join(root, '.build/windows')
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const version = json(join(root, 'package.json')).version
const supported = ['x64', 'arm64']

function dotnet(...args) {
  try {
    execFileSync('dotnet', args, {
      cwd: windows, stdio: 'inherit', windowsHide: true,
      env: {
        ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
        DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: 'true',
      },
    })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('请先安装 .NET SDK ' + json(join(windows, 'global.json')).sdk.version + '，并把 dotnet 加入 PATH。')
    throw error
  }
}

// The source brand mark is already a PNG suitable for Windows' ICO container.
function icon() {
  const png = readFileSync(join(root, 'src/ui/logo.png'))
  const size = png.readUInt32BE(16)
  assert(png.readUInt32BE(0) === 0x89504e47 && size === png.readUInt32BE(20) && size > 0 && size <= 256)
  const header = Buffer.alloc(22)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = header[7] = size % 256
  header.writeUInt16LE(1, 10)
  header.writeUInt16LE(32, 12)
  header.writeUInt32LE(png.length, 14)
  header.writeUInt32LE(header.length, 18)
  writeFileSync(join(cache, 'toe-AI.ico'), Buffer.concat([header, png]))
}

function licenses(web, directory, arch) {
  mkdirSync(directory, { recursive: true })
  const files = readdirSync(join(web, 'licenses'))
  for (const file of ['toe-AI.LICENSE', 'FlowTranslate.LICENSE', 'preact.LICENSE', 'lucide-preact.LICENSE']) {
    assert(files.includes(file), '工作台缺少许可文件 ' + file + '，请重新运行 npm run build:portable。')
  }
  for (const file of files) {
    copyFileSync(join(web, 'licenses', file), join(directory, file))
  }
  const assets = json(join(cache, 'obj/Snug/project.assets.json'))
  const libraries = Object.keys(assets.libraries)
  const dependency = name => libraries.find(key => key.startsWith(name + '/')).split('/')[1]
  const runtime = dependency('Microsoft.NET.ILLink.Tasks')
  function copy(name, version, file, output) {
    const paths = Object.keys(assets.packageFolders).map(folder => join(folder, name.toLowerCase(), version, file))
    if (process.env.DOTNET_ROOT) paths.push(join(process.env.DOTNET_ROOT, 'packs', name, version, file))
    const license = paths.find(existsSync)
    assert(license, '无法定位运行时许可文件 ' + name + '/' + file)
    copyFileSync(license, join(directory, output))
  }
  const webview = 'Microsoft.Web.WebView2'
  copy(webview, dependency(webview), 'LICENSE.txt', 'WebView2.LICENSE.txt')
  copy(webview, dependency(webview), 'NOTICE.txt', 'WebView2.NOTICE.txt')
  const core = 'Microsoft.NETCore.App.Runtime.win-' + arch
  copy(core, runtime, 'LICENSE.TXT', 'dotnet.LICENSE.txt')
  copy(core, runtime, 'THIRD-PARTY-NOTICES.TXT', 'dotnet.NOTICES.txt')
  copy('Microsoft.WindowsDesktop.App.Runtime.win-' + arch, runtime, 'LICENSE', 'WindowsDesktop.LICENSE.txt')
}

function checkWeb(web) {
  assert(existsSync(join(web, 'index.html')), '缺少 dist-portable，请先运行 npm run build:portable。')
  for (const path of readdirSync(web, { recursive: true })) {
    assert(!lstatSync(join(web, path)).isSymbolicLink(), '不能嵌入符号链接 ' + path)
    assert(!path.split(/[/\\]/).some(part => part.startsWith('.')), '不能嵌入隐藏文件 ' + path)
  }
  const page = readFileSync(join(web, 'index.html'), 'utf8')
  const assets = Array.from(page.matchAll(/(?:src|href)="\.\/([^"]+)"/g), match => match[1])
  assert(page.includes("script-src 'self'") && page.includes("style-src 'self' 'unsafe-inline'"),
    '工作台缺少支持本地脚本和样式的内容安全策略。')
  assert(assets.some(name => /^assets\/.+\.js$/.test(name)) &&
    assets.every(name => !name.includes('..') && existsSync(join(web, name))), '前端资源缺失或没有使用相对路径。')
}

export function buildWindows(architectures = supported, web = join(root, 'dist-portable'), output = join(root, 'build/windows')) {
  assert(architectures.length && architectures.every(arch => supported.includes(arch)), '支持的目标架构为 x64、arm64。')
  assert(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version), '版本号无效。')
  web = resolve(web)
  output = resolve(output)
  checkWeb(web)
  mkdirSync(cache, { recursive: true })
  icon()
  const work = mkdtempSync(join(cache, 'publish-'))
  try {
    dotnet('restore', 'Snug.csproj', '--locked-mode', '--disable-build-servers')
    dotnet('build', 'pack/Snug.Pack.csproj', '-c', 'Release', '--disable-build-servers')
    const completed = []
    for (const arch of new Set(architectures)) {
      const rid = 'win-' + arch
      const publish = join(work, rid, 'published')
      const payload = join(work, rid, 'payload')
      const assembly = join(cache, 'bin/Snug/Release/net10.0-windows', rid, 'toe-AI.dll')
      const name = 'toe-AI-' + version + '-windows-' + arch + '.zip'
      const zip = join(work, name)
      dotnet('publish', 'Snug.csproj', '-c', 'Release', '-r', rid, '--self-contained', '--no-restore',
        '--disable-build-servers', '-p:SnugWebRoot=' + web, '-p:Version=' + version, '-o', publish)
      mkdirSync(payload)
      copyFileSync(join(publish, 'toe-AI.exe'), join(payload, 'toe-AI.exe'))
      licenses(web, join(payload, 'licenses'), arch)
      const guide = readFileSync(join(windows, '使用说明.txt'), 'utf8').replace(/\r?\n/g, '\r\n')
      writeFileSync(join(payload, '使用说明.txt'), '\uFEFF' + guide)
      const exeDigest = createHash('sha256').update(readFileSync(join(payload, 'toe-AI.exe'))).digest('hex')
      const tester = readFileSync(join(windows, 'Test-toe-AI.ps1'), 'utf8').replace(/\r?\n/g, '\r\n')
      assert.equal(tester.split('__SNUG_EXE_SHA256__').length, 2, '自检脚本缺少文件摘要占位符。')
      writeFileSync(join(payload, 'Test-toe-AI.ps1'), '\uFEFF' + tester.replace('__SNUG_EXE_SHA256__', exeDigest))
      dotnet(join(cache, 'bin/Snug.Pack/Release/net10.0/Snug.Pack.dll'), arch, web, assembly, payload, zip)
      const hash = createHash('sha256').update(readFileSync(zip)).digest('hex')
      writeFileSync(zip + '.sha256', hash + '  ' + name + '\n')
      completed.push(name)
    }
    mkdirSync(output, { recursive: true })
    for (const name of completed) {
      for (const suffix of ['', '.sha256']) renameSync(join(work, name + suffix), join(output, name + suffix))
      console.log('已生成 ' + join(output, name))
    }
  } finally {
    // Only the freshly allocated private staging folder belongs to this invocation.
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const targets = process.argv.slice(2)
  // A desktop rebuild must not replace an existing web deployment.
  const isolated = targets[0] === '--isolated-ui'
  if (isolated) targets.shift()
  buildWindows(targets.length ? targets : supported, isolated ? join(cache, 'ui') : undefined)
}
