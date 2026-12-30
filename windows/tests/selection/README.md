# Windows 划词热键回归

此探针直接编译应用的 DesktopTray、NativeActions、SelectionReader 与 Bridge。每项检查都另起一个接收进程和一个合成控件进程，避免超时残留影响下一项。驱动核验 X11 与 Win32 焦点后，用 xdotool 在隔离显示器上按 Ctrl+Alt+D。它不会伪造 WM_HOTKEY，不启动 WebView2，也不读写剪贴板。

## 离线构建

在仓库根目录使用项目指定的 .NET 10 SDK 和本地依赖缓存。将 win-arm64 改为 win-x64 可构建另一架构。只指定空的本地源，缺包时构建会失败。

~~~sh
RID=win-arm64
LAB="$PWD/.build/windows-selection-probe"
mkdir -p "$LAB/feed"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=true
dotnet publish windows/tests/selection/Snug.SelectionHotkey.csproj -c Release -r "$RID" \
  --source "$LAB/feed" -p:NuGetAudit=false -p:BaseIntermediateOutputPath="$LAB/obj/$RID/" \
  -p:BaseOutputPath="$LAB/bin/$RID/" -o "$LAB/$RID"
~~~

## 隔离运行

仅限一次性 Docker 容器。确认网络模式为 none、用户挂载列表为空。禁止连接宿主显示、剪贴板或已有 Wine 前缀。容器内须运行独立的 Xvfb :96（1440×900×24，禁用 TCP 监听）和 Openbox，安装 Wine、xdotool 和 GNU timeout。只允许 lo 有路由，其他网卡必须处于 down 状态。标准系统挂载外只允许 Docker 自带的只读 /usr/sbin/docker-init。

把对应架构的 Snug.SelectionHotkey.exe 和本目录的 drive.sh 复制到容器内临时 Wine 前缀的 C:\lab。以下命令只在容器内执行。每次使用一个新目录名。

~~~sh
cd /tmp/prefix/drive_c/lab
export DISPLAY=:96 WINEPREFIX=/tmp/prefix WINEDEBUG=-all WINEDLLOVERRIDES='mscoree,mshtml='
export SNUG_DESKTOP_PROBE=DISPOSABLE-OFFLINE-VM SNUG_XVFB_PROBE=ISOLATED-WINE-NETWORK-NONE
sh drive.sh select01
~~~

## 判读

查看 select01/report.json。每项都要求样本选区稳定、SelectId 对应的 WM_HOTKEY 恰好送达一次，且取词调用已经结束。

- text-selected 和 rich-selected 分别使用 TextBox 与 RichTextBox。应用只读取一次正文，再比较同一控件的选区范围。必须只分享一次，原文与选区完全一致，接收窗口获得焦点。
- text-empty 和 rich-empty 要求对应控件类型的非空选区测试已通过，报告明确记录 `no-selection`，没有分享且原控件保留焦点。接口不可用的 `selection-unavailable`、选区变化的 `selection-changed`、失焦的 `stale-focus` 和超时均算失败。
- password 要求明确命中密码区域保护、没有分享、原控件保留焦点。普通不可用或超时都算失败。

脚本退出 0 且报告 complete 为 true、failed 为 0 时，五项才全部通过。1 表示存在失败，64 表示隔离或启动条件不符。整轮上限 240 秒。Wine 若未实现 UiaGetPatternProvider，热键仍可能送达，但无法证明正常取词或空选区处理有效。原生 Windows 和完整应用需另行验收。
