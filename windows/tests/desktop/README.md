# Windows 虚拟机桌面验收

驱动会启动指定的原版 `toe-AI.exe`，操作真实的 Windows 热键、焦点和鼠标，并读取选区和预览像素。**仅在专用、断网、可丢弃的 Windows 虚拟机中执行。** 请使用新的测试账户，断开所有虚拟网卡，关闭共享剪贴板和共享桌面。先在虚拟机中准备好 WebView2 Runtime，使用已解锁的交互桌面。运行过程中不要操作键鼠。驱动不连接网络，不调用剪贴板，不执行模型动作。

## 准备测试工具

测试程序独立于发行包。已安装仓库指定的 .NET SDK 并缓存对应平台运行包后，可在仓库根目录用 PowerShell 离线构建。`$rid` 也可以选 `win-x64`。

```powershell
$rid = 'win-arm64'
$qa = Join-Path $PWD '.build\windows-desktop-probe'
$feed = Join-Path $qa 'empty-feed'
New-Item -ItemType Directory -Path $feed -Force | Out-Null
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = 'true'
dotnet publish windows/tests/desktop/Snug.DesktopProbe.csproj `
  --source $feed -c Release -r $rid --disable-build-servers `
  "-p:BaseIntermediateOutputPath=$qa/obj/$rid/" "-p:BaseOutputPath=$qa/bin/$rid/" `
  -p:NuGetAudit=false -o "$qa\$rid"
```

将对应架构的 `Snug.DesktopProbe.exe` 和已完整解压的 Windows 发行包放入虚拟机本地磁盘。使用可信文件，先核对发行包摘要。测试工具不需要预装 .NET。

## 在虚拟机内运行

以下示例仅在测试虚拟机内执行。`--timeout-seconds` 是整轮测试的时间上限，默认 300 秒，可设为 60 至 1800 秒。结果目录必须为空或尚不存在。

```powershell
$env:SNUG_DESKTOP_PROBE = 'DISPOSABLE-OFFLINE-VM'
C:\lab\Snug.DesktopProbe.exe --isolated-vm C:\lab\app\toe-AI.exe C:\lab\results --timeout-seconds 600
$LASTEXITCODE
```

程序会在访问测试路径前核对虚拟机固件标识、活动网络适配器和交互会话。程序和结果目录须使用虚拟机本地盘符的完整路径，禁止使用共享目录、符号链接或目录联接。若已有运行中的 toe-AI 或旧版 snug，或用户目录 `%LOCALAPPDATA%\snug` 已存在且没有本工具首次运行时生成的空文件 `.snug-qa-disposable`，测试会停止。请换用干净的虚拟机快照，不要手动添加标记。重复测试可在同一专用虚拟机内使用新的结果目录。所有用例共用本轮启动的同一个 snug 进程。驱动只为这个子进程开启 WebView2 辅助功能树，不开放调试端口。

## 单独复测截图

默认运行完整验收。若全测在 UI Automation 取词环节失败，请保留原报告，等本轮子进程结束后，在相同的离线专用虚拟机里另起一轮。使用新结果目录并显式加 `--capture-only`。此选项可放在超时参数前或后，不能重复。

~~~powershell
$env:SNUG_DESKTOP_PROBE = 'DISPOSABLE-OFFLINE-VM'
C:\lab\Snug.DesktopProbe.exe --isolated-vm C:\lab\app\toe-AI.exe C:\lab\capture-results --timeout-seconds 600 --capture-only
$LASTEXITCODE
~~~

专项仍启动原版应用并检查两个热键的注册和释放，跳过 `selection`、`empty-selection`、`password` 三个取词阶段。它要求 WebView2 能通过辅助功能树显示“本次记录”“设置”和“原文”，且“清空原文”按钮可见、禁用。这个空工作台检查记为 `capture-baseline`，也会在每次取消框选和关闭预览后复查，同时确认没有接收弹窗。专项无需读取文本选区，仍依赖 WebView2 的界面元素和真实预览像素。

## 结果判读

| 检查 | 通过条件 |
| --- | --- |
| 启动 | 可通过 UI Automation 找到 WebView2 工作台，两个默认热键从可注册变为已占用。原生窗口出现启动诊断码时立即记录并停止 |
| `Ctrl+Alt+D` | 在独立的 RichTextBox 中选取随机中英文及希腊字符片段，接收弹窗和确认后工作台的“原文”编辑框均须与选区一致 |
| 空选区、密码框 | 确认光标位于指定位置且选区长度为零，或合成密码框从首字符开始全选且长度大于零。只核对位置、长度、焦点和密码属性。发送热键后等待超过原生取词超时，要求无接收弹窗、原文仍在、焦点留在测试窗 |
| 取消截图 | `Ctrl+Alt+S` 打开真实全屏选区，重复按键不会替换框选窗口。Esc 及右键分别取消后恢复主窗口，焦点回到原样例，未产生图片预览 |
| 实际框选 | 反向拖动使用白色中心的图案，快速正向拖动换用黑色中心且其余色块全部变化的图案，避免误收上一张图。每轮先逐像素核对 256 × 144 合成原图，等 WebView2 预览位置和尺寸稳定后，核对本轮的色块、四边、中心及横纵交界位置。取消预览后全测须保留原文，专项须恢复空工作台 |
| 退出 | 真实关闭主窗口，进程返回 0，两个热键可以重新注册并释放 |

`report.txt` 和 `report.json` 逐阶段更新，包含被测应用的 SHA-256、系统架构和耗时。请同时核对进程退出码、报告中的 `exitCode`、`scope` 和 `result`。

| 验收范围 | `scope` | 成功时的 `result` | `fullSuitePassed` |
| --- | --- | --- | --- |
| 默认全测 | `full` | `COMPLETE` | `true` |
| 仅截图 | `capture-only` | `CAPTURE_ONLY_COMPLETE` | `false` |

两种成功均要求退出码为 0。专项的 `skippedStages` 会列出三个未测阶段，不生成 `01`、`02` 两张文字证据图，不能用它覆盖全测失败。返回 64 表示前置条件未满足，虚拟机身份等早期检查失败时可能没有报告。返回 1 表示执行阶段出错。务必保留第一个失败阶段。

| 证据 | 文件 |
| --- | --- |
| 取词与工作台 | `01-text-preview.png`、`02-workbench.png` |
| 反向拖动的原图、预览和预览裁剪 | `03-source.png`、`04-image-preview.png`、`05-image-crop.png` |
| 快速拖动的原图、预览和预览裁剪 | `03-fast-source.png`、`06-fast-preview.png`、`07-fast-crop.png` |

预览会受浏览器缩放和插值影响，使用密集颜色采样和交界位置检查。原始 PNG 的逐像素验证由相邻的 `capture` 测试独立完成。故障时若能安全定位到应用窗口，还会保存 `failure.png`。驱动只保存测试图案和被测程序窗口，未通过窗口归属检查时拒绝截取。

这组检查不覆盖真实密码管理器、系统通知文字、跨显示器拖动、托盘改键或本机模型质量。测试后请在本地取出结果，再还原测试虚拟机快照。
