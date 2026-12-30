# Windows 截图热键回归

工具直接编译应用的 DesktopTray、NativeActions、RegionPicker 和 Bridge，另起一个进程绘制合成色块。测试窗口接收 Bridge.Post 的图片消息，不启动 WebView2，不操作剪贴板。完整应用仍需在 Windows 上另行验收。

## 离线构建

在仓库根目录使用已备好的 .NET 10 SDK 和本地 NuGet 运行时包缓存。替换 RID 可另编 win-x64。下面只指定空的本地源，缺包时构建会失败。

~~~sh
RID=win-arm64
LAB="$PWD/.build/windows-hotkeys-probe"
mkdir -p "$LAB/feed"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=true
dotnet publish windows/tests/hotkeys/Snug.HotkeysProbe.csproj -c Release -r "$RID" \
  --source "$LAB/feed" -p:NuGetAudit=false -p:BaseIntermediateOutputPath="$LAB/obj/$RID/" \
  -p:BaseOutputPath="$LAB/bin/$RID/" -o "$LAB/$RID"
~~~

## 隔离复现

仅限一次性、无网络的 Docker 容器（`--network none`）。不可连接宿主显示、剪贴板、文件目录或已有 Wine 前缀。容器内应已安装 Wine、xdotool、GNU timeout，并运行独立的 Xvfb :96（1440×900×24，禁用 TCP 监听）及 Openbox。确认只有 lo 可用，默认 Z 盘只指向容器根目录。

将 `$LAB/$RID/Snug.HotkeysProbe.exe` 和本目录的 `drive.sh` 复制到容器内临时 Wine 前缀的 C:\lab。只在容器内执行下面的命令，每次使用新目录名。

~~~sh
cd /tmp/prefix/drive_c/lab
export DISPLAY=:96 WINEPREFIX=/tmp/prefix WINEDEBUG=-all WINEDLLOVERRIDES='mscoree,mshtml='
export SNUG_DESKTOP_PROBE=DISPOSABLE-OFFLINE-VM SNUG_XVFB_PROBE=ISOLATED-WINE-NETWORK-NONE
sh drive.sh run01
~~~

可单独用 `sh drive.sh run02 --wine-desktop` 对照 Wine 内置的 1440×900 虚拟桌面。脚本在发送每组键鼠输入前复查隔离环境。整轮 240 秒超时，5 秒后强制结束。出现超时后销毁临时环境。

## 默认四项的判读

每次 Ctrl+Alt+S 必须触发一次 WM_HOTKEY。快速正拖和反拖均要求主窗口回到前台、只收到一张 256×144 的 PNG，且全部像素匹配。Esc 和右键取消须在框选层收到对应按下消息，主窗口恢复可见，合成窗口保留前台，图片消息数为零。

仅当脚本退出码为 0，`report.json` 的 `complete` 为 true、`failed` 为 0 且四项均通过，才算整轮成功。只有匹配的图片才会写成 `fast.png`、`reverse.png`。

准备阶段还检查 Ctrl+Alt+S 在工作台就绪前未绑定，就绪后绑定，发生故障时释放，再次就绪时可以重绑。任一步不符合预期就停止。

本机 x64 Wine 10 配合 Openbox 时曾出现 Win32 前台与 X11 键盘焦点不一致，导致 Esc 没有送达。用 `focus.txt` 中的 X11 窗口编号对照 `trace.txt` 的 Win32 焦点和 Esc 记录。Esc 排在最后，未送达时按失败记录。改在 Wine 12.0-rc3 的独立 Xvfb 上复测后，两个架构在默认缩放各连续三轮全部通过，另在 144 和 192 DPI 各通过一轮。跨缩放比较请核对图像尺寸和 RGB 像素，PNG 的 pHYs 字段会随 DPI 变化。

## 松开鼠标后切换窗口

在同一隔离环境另跑 `sh drive.sh run03 --switch`，也可加 `--wine-desktop`。专项先跑快速正拖，确认原窗口的 256×144 色块截图成功，再启动另一个进程绘制洋红色窗口。第二次按下 Ctrl+Alt+S 后，脚本框选相同区域。测试程序等到真实鼠标松开且框选层关闭，确认原窗口仍在选区中心，再让第二个合成窗口移到前台。

`switch.json` 中的 `msFromMouseUp` 以收到松开消息为零点。工具抽样核对前台句柄、选区中心和四角归属。首次覆盖须早于 110 毫秒，距主窗口恢复或激活至少 30 毫秒。恢复前须有至少 3 次确认，跨越至少 20 毫秒，期间未观察到失焦。切换过晚或证据不足会得到 `INCONCLUSIVE`，应排查后用新目录重测。

专项通过要求脚本退出码为 0，`report.json` 的 `suite` 为 `switch`、`complete` 为 true、`failed` 为 0，且 `switch.json` 的 `result` 为 `BLOCKED`、`valid` 为 true。此时程序明确因前台窗口变化取消截图，图片和分享消息均为零，主窗口恢复可见，洋红色窗口留在前台。其他异常或缺少明确取消原因均算失败。若错误收到了第二个窗口的图片，只有全部像素匹配洋红色才会保存 `replacement.png`。

## 原窗口保持前台时被遮挡

在同一隔离环境用新目录另跑 `sh drive.sh run04 --cover`。它与 `--switch` 互斥，保留正常截图对照和松开鼠标后的时间要求。第二个进程只置顶洋红色窗口，不激活它。测试程序核对切换前后选区内 5×5 个采样点的窗口归属，在 110 毫秒内仅对已验证的合成选区做一次内存截图，事后逐像素比对。该次采样不写盘。

通过要求与上一项相同，报告改为 `suite=cover` 和 `cover.json`，原合成窗口须始终保留前台，取消原因须为“选区被其他窗口遮挡，已取消截图。请重新框选。”。核对 `gridCovered=true`、`proofErrors=0`、`msFromMouseUp.focusLost=-1`、`focus=sample` 及零分享。`WRONG_WINDOW_DELIVERED` 表示错误收到了覆盖窗口的图片。任一时序、焦点或像素证据不足均不通过。
