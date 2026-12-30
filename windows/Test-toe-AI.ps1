#Requires -Version 5.1
[CmdletBinding()]
param([switch]$IncludeWindow, [switch]$IncludeWebView)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0

# Filled from the exact file in this ZIP. Always verify the ZIP's own hash first.
$expectedHash = '__SNUG_EXE_SHA256__'
$exe = Join-Path $PSScriptRoot 'toe-AI.exe'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    Write-Host '本机自检适用于 Windows。请在 Windows 上解压后运行。'
    exit 60
}
try {
    if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $expectedHash) {
        Write-Host '程序与自检脚本版本不一致。请核对压缩包的 SHA-256，完整解压到新文件夹。'
        exit 61
    }
} catch {
    Write-Host '无法读取同目录的 toe-AI.exe。请完整解压，并检查文件读取权限。'
    exit 61
}
Write-Host '[通过] 同包 toe-AI.exe 文件核对'

$repair = @{
    1  = '检查系统架构、临时目录权限和 Windows 运行环境。'
    2  = '程序提前退出。请关闭其他测试窗口，完整解压后重试。'
    10 = '未找到可用的 Microsoft Edge WebView2 Evergreen Runtime。请从微软官网安装或更新后重试。'
    11 = '请更新 WebView2 Evergreen Runtime，再重试。'
    12 = '内置页面加载失败。请检查 WebView2 和压缩包完整性。'
    13 = '检查当前用户配置文件与 Windows 数据保护服务。'
    14 = '脚本未能执行。请检查 WebView2 版本与系统应用策略。'
    15 = '页面消息未能往返。请完整解压程序，检查 WebView2 版本。'
    16 = '本机存储测试失败。请检查临时目录权限和可用空间。'
    17 = '工作台未显示。请核对安装包并检查 WebView2 版本。'
    18 = '工作台未就绪。请更新 WebView2 后重试。'
    20 = '临时目录不可用。请检查磁盘空间及临时目录写入权限。'
    21 = '内嵌页面或资源缺失。请核对压缩包并重新解压。'
    22 = '本机消息测试失败。请使用完整的同版本程序。'
    23 = '内置模型模拟测试失败。请重新解压程序，无需更改模型设置。'
    24 = '无法创建文档。请检查临时目录的写入权限。'
    25 = '未保存提示测试失败。请先另存草稿，暂缓升级。'
    26 = '快捷键偏好或冲突处理异常。请检查临时目录权限，暂缓升级。'
    27 = '取词与跨屏框选逻辑测试失败。请先使用手动粘贴。'
    28 = '临时测试文件仍被占用。请关闭占用临时文件的应用后重试。'
    30 = '编辑状态没有送达桌面程序。请更新 WebView2 后重试。'
    31 = '关闭保护未按预期工作。请先另存草稿，暂缓升级。'
    32 = '文字未送达工作台。请先用手动粘贴并核对内容。'
    33 = '工作台未能预览测试图片。请检查 WebView2 版本。'
    34 = '文档替换失败。请检查临时文件替换权限并确认使用本机磁盘。'
    35 = '无法读回文档。请检查临时目录读取权限。'
    36 = '文档内容不一致。请先另存草稿，暂缓升级。'
    37 = '内存草稿恢复测试失败。请先手动保存文档并核对磁盘空间。'
    40 = '无法加密测试密钥。请检查当前 Windows 用户配置及临时目录写入权限。'
    41 = '当前账户无法读取自己的加密样本。请检查 Windows 用户配置文件。'
    42 = '密钥渠道隔离异常。请勿填写真实密钥，暂缓升级。'
    43 = '临时密钥清理失败。请检查临时文件删除权限。'
    50 = '无法创建测试窗口。请在已登录的 Windows 桌面会话中重试。'
    51 = 'WebView2 安装指引控件显示异常。请参考使用说明里的微软官网地址。'
    52 = '暂存草稿导出按钮显示异常。请手动另存并核对当前文档。'
    53 = '窗口关闭保护异常。请先保存文档，再退出。'
    64 = '自检参数无效。请使用与程序配套的自检脚本。'
    65 = '未能确认工作台完成全部检查。请先正常打开程序，记录窗口诊断码，再关闭并重试。'
    70 = '无法使用独立的 WebView2 测试目录。请检查临时目录权限，以及 WEBVIEW2_USER_DATA_FOLDER 或设备策略是否覆盖了目录设置。'
    71 = '本机 WebView2 加载器不可用。请确认处理器架构，核对压缩包后完整解压。'
    72 = '未能创建 WebView2 环境。请检查运行时、可用空间和当前账户的临时目录。'
    73 = '未能创建 WebView2 窗口控件。请在已登录的桌面会话中更新运行时并重试。'
    74 = 'WebView2 浏览器进程退出或通信中断。请检查运行时和设备策略。'
    75 = '工作台渲染进程意外退出。请检查可用内存，更新运行时后重试。'
    76 = '工作台内嵌资源缺失。请核对压缩包和程序摘要，在新目录中重新解压。'
    77 = '工作台首次页面加载中断。请重新打开，并检查 WebView2 及设备策略。'
}
if (-not [string]::IsNullOrWhiteSpace($env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER)) {
    $repair[10] = '当前进程指定了 WebView2 目录。请检查固定版文件、架构和权限，或取消目录设置后使用系统运行时。'
}

function Invoke-ToeLocalCheck {
    param([string]$Label, [string]$Mode)
    Write-Host "[检查] $Label"
    try {
        $app = New-Object System.Diagnostics.Process
        $receipt = $null
        try {
            $app.StartInfo.FileName = $exe
            $app.StartInfo.Arguments = $Mode
            $app.StartInfo.WorkingDirectory = $PSScriptRoot
            $app.StartInfo.UseShellExecute = $false
            $app.StartInfo.CreateNoWindow = $true
            [void]$app.StartInfo.EnvironmentVariables.Remove('SNUG_WEBVIEW_CHECK_ID')
            if ($Mode -eq '--self-test') {
                # Only this process keeps the event alive. The app signals it
                # after the last preview, window shutdown and profile cleanup.
                $id = [Guid]::NewGuid().ToString('N')
                $created = $false
                try {
                    $receipt = [Threading.EventWaitHandle]::new($false, [Threading.EventResetMode]::ManualReset,
                        ('Local\snug.SelfTest.' + $id), [ref]$created)
                    if (-not $created) { throw '测试信号已存在。' }
                } catch {
                    Write-Host '[失败] 无法创建本次自检的完成信号。请检查会话权限。'
                    return 65
                }
                $app.StartInfo.EnvironmentVariables['SNUG_WEBVIEW_CHECK_ID'] = $id
            }
            if (-not $app.Start()) { throw '无法启动本机自检。' }
            # Allow both WebView2 startup phases, the checks and profile cleanup.
            $waitMs = if ($Mode -eq '--self-test') { 150000 } else { 90000 }
            if (-not $app.WaitForExit($waitMs)) {
                Write-Host '[失败] 自检超时。请检查 WebView2、可用内存和临时目录。'
                if (-not $app.HasExited) { $app.Kill() }
                return 63
            }
            $code = $app.ExitCode
            if ($code -eq 0 -and $null -ne $receipt -and -not $receipt.WaitOne(0)) { $code = 65 }
        } finally {
            if ($null -ne $receipt) { $receipt.Dispose() }
            $app.Dispose()
        }
    } catch {
        Write-Host '[失败] 无法运行自检。请核对 x64 或 ARM64 架构，并按设备安全策略处理。'
        return 62
    }
    if ($code -eq 0) {
        Write-Host "[通过] $Label"
    } else {
        Write-Host "[失败] $Label，退出码 $code"
        if ($repair.ContainsKey($code)) { Write-Host $repair[$code] }
        else { Write-Host '请确认系统架构、应用策略及临时目录权限。请保留退出码。' }
    }
    return $code
}

$code = Invoke-ToeLocalCheck '内嵌资源、消息、模拟响应、文档、关闭保护、快捷键和跨屏逻辑' '--self-test-core'
if ($code -ne 0) { exit $code }
$code = Invoke-ToeLocalCheck '当前账户 DPAPI 临时密钥的加密、读取、渠道绑定和删除' '--self-test-dpapi'
if ($code -ne 0) { exit $code }
if ($IncludeWindow -or $IncludeWebView) {
    $code = Invoke-ToeLocalCheck 'Windows 原生控件、异常提示、草稿导出按钮和取消关闭' '--self-test-window'
    if ($code -ne 0) { exit $code }
} else {
    Write-Host '[未执行] 需要检查原生窗口时，请在桌面会话添加 -IncludeWindow。'
}
if ($IncludeWebView) {
    $code = Invoke-ToeLocalCheck '隐藏窗口、WebView2 存储、关闭保护、取词和图片预览' '--self-test'
    if ($code -ne 0) { exit $code }
} else {
    Write-Host '[未执行] 需要检查工作台时，请在桌面会话添加 -IncludeWebView。'
}
Write-Host '本次检查通过。真实全局快捷键、屏幕选区和系统文件对话框需要手动验收。'
exit 0
