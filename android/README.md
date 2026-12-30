# toe-AI 安卓版

适用于 Android 8.0 及以上，界面使用随 APK 打包的共用前端。请保持系统 WebView 为最新版本，页面按 Chromium 105 及以上构建。首次启动无需下载界面，调用模型时需要已配置的服务。

## 安装与试用

1. 将 `build/android/toe-AI-0.6.3-android.apk` 传到手机，核对相邻的 `.apk.sha256`，用系统安装器打开 APK。开发机已授权 USB 调试时也可运行 `adb install -r build/android/toe-AI-0.6.3-android.apk`。
2. 在工作台打开「管理模型」。云端渠道填写 HTTPS 服务地址和密钥，本机渠道使用手机上的 OpenAI Chat Completions 兼容服务。`127.0.0.1`、`localhost` 和 `[::1]` 均指手机本身。
3. 输入一段文字并执行，检查流式回复和停止按钮。在其他应用选中文字后，通过「用 toe-AI 处理」或系统分享送入工作台。预览后仍需手动执行，分享本身不会请求模型。
4. 选择或分享 PNG、JPEG、WebP 图片时，单张上限 12 MiB，最多 5000 万像素。原图交给已接入的本机视觉模型处理。APK 没有内置 OCR 引擎或模型权重。
5. Markdown 文件可通过系统文件选择器导入和另存。支持 UTF-8 编码的 `.md`、`.markdown`，单份上限 2 MiB。笔记、偏好保存在应用私有目录，清除数据或卸载前请先导出需要保留的内容。

手机通过 USB 调试连接到自己的开发机时，可用 `adb reverse tcp:1234 tcp:1234` 临时把手机的本地端口转到开发机。在 toe-AI 中填写 `http://127.0.0.1:1234/v1`，使用后执行 `adb reverse --remove tcp:1234`。请只在可信设备上使用该调试方式。

## 返回与未保存内容

系统返回键会先关闭应用内对话框或返回上一级。准备离开且有未保存的笔记修改时，你可以选择「继续使用」或「移到后台」。移到后台失败时仍保留当前编辑。请尽快回到箱子保存修改。

安卓会在本机尝试暂存一份编辑中的 Markdown 草稿。再进箱子时自动恢复，保存、明确放弃或另存副本后清除草稿。**草稿无法替代保存。** 手机空间不足或进程突然结束时，草稿可能未能暂存，最后几次输入也可能丢失。清除应用数据或卸载会同时移除本地草稿和已保存的应用数据。

本次会话、临时记忆与工作台历史仅保留在进程内存中，不写入 Android 状态恢复包。系统回收进程、划掉任务、强制停止、崩溃或重启设备时，系统可能不给应用显示确认提示的机会。

若启动时提示 WebView 过旧，请更新 Android System WebView 或系统浏览器。遇到本地存储错误时请检查手机剩余空间并重试。应用页面资源缺失时可用完整的同签名 APK 覆盖安装。请避免在未备份前卸载应用或清除数据。

## 构建可直接安装的 APK

在仓库根目录运行，需 macOS 或 Linux x64、Node.js 22.12 以上、JDK 17 或 21、curl、zip 和 unzip。所有脚本都会让 Java 进程在无界面模式运行。

```bash
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.awt.headless=true"
npm ci
npm run build:android
```

已有可用的 `dist-portable/` 时可直接运行 `bash android/build.sh --assets dist-portable`。脚本从 `package.json` 读取版本，输出到 `build/android/`。在 macOS 上用 `(cd build/android && shasum -a 256 -c ./*.apk.sha256)` 检查文件，在 Linux 上可将 `shasum -a 256` 换成 `sha256sum`。

首次构建会按 `tools/build.mjs` 中固定的版本和 SHA-256 下载 AOSP API 36 公共编译接口、Google Maven 的 AAPT2、D8 和 apksig。工具缓存在 `.build/android/tools/`。脚本不安装 Android SDK，不接受任何 SDK 协议。打包后会检查 APK v2/v3 签名、权限、导出入口、资源表对齐，并逐个比对嵌入的页面资源。

### 保留签名身份

默认首次构建会生成本机测试证书，保存在 `.build/android/signing/`。后续构建复用同一证书。该目录与 APK 分开存放，已被 Git 忽略。私钥和本机密码文件均需保密，切勿提交、分发或随缓存清理。更换签名会影响原地升级。

发布时请由受信任的构建环境提供正式证书和下列环境变量。脚本不会将密钥口令放入命令行。

| 环境变量 | 用途 |
| --- | --- |
| `SNUG_ANDROID_KEYSTORE` | PKCS12 或 JKS 私钥库路径 |
| `SNUG_ANDROID_ALIAS` | 证书别名 |
| `SNUG_ANDROID_STORE_PASSWORD` | 私钥库密码 |
| `SNUG_ANDROID_KEY_PASSWORD` | 可选，私钥密码与库密码不同时使用 |

### 使用 Gradle 工程

已有 Android SDK 的开发机可直接使用 `android/` 工程。请事先自行配置 SDK Platform 36、构建工具、[ANDROID_HOME](https://developer.android.com/tools/variables) 和 [AGP 8.11.2 对应的 Gradle 8.13、JDK 17](https://developer.android.com/build/releases/agp-8-11-0-release-notes)。

```bash
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.awt.headless=true"
npm run build:portable
gradle --no-daemon -p android :app:assembleDebug
```

Gradle 调试包位于 `android/app/build/outputs/apk/debug/`，使用 Gradle 调试证书。上面的轻量打包脚本另有自己的签名身份。不要混用两者进行覆盖安装。

## 验证

- `bash android/test.sh` 先检查打包资源边界与启动异常提示，再在宿主机上启动临时回环 HTTP 服务，检查协议与鉴权、真实流式 UTF-8、超时、取消、禁止重定向、密钥绑定与回显拦截、文件格式、8 MiB 传输上限和 12 MiB 图片编码后的完整发送。测试用的是临时数据和 JDK 加密实现。
- `bash android/build.sh --build-smoke` 可单独构建并验证模拟器测试 APK，产物在 `.build/android/smoke.apk`。该包仅使用本机测试证书，生产 APK 没有 instrumentation 入口。
- 在已启动且专供测试的单个模拟器上，先构建默认本机测试包，再运行 `bash android/smoke.sh`。它只连接序列号为 `emulator-数字` 的单个模拟器，在安装前比对两个 APK 的签名，运行后移除独立测试包。测试覆盖真实 WebView 启动、样式和页面来源、IndexedDB、系统分享、处理选中文字、Android Keystore、模板错误脱敏、本机模型请求和未保存笔记的返回确认。测试通过会打印 `toe-AI Android smoke PASS`。
- [Android CI](../.github/workflows/android.yml) 在 Ubuntu 上构建，使用 [无窗口模拟器](https://developer.android.com/studio/run/emulator-commandline) 运行上述检查。需要运行环境已有对应 SDK 许可。只有测试通过才上传应用和校验文件，测试包与私钥不会上传。每次新的 CI 环境会生成独立的测试证书。

真机验收还应覆盖屏幕旋转、软键盘遮挡、返回键与未保存提示、系统选图、文件选择器取消与另存、剪贴板，以及重新打开应用后笔记和渠道能否继续使用。宿主机测试与 APK 签名检查无法替代这些交互。

## 权限与数据

应用仅声明 `INTERNET`。页面来自 `https://snug.local/` 映射的内置资源，WebView 拒绝站外资源、任意导航、文件路径访问和网页直接联网。模型请求走原生接口，只允许 HTTPS 或明确的本机回环 HTTP，不跟随重定向。原生请求最长 180 秒，回复传输上限 8 MiB，共用前端还会限制各类业务响应大小。

渠道凭据由 Android Keystore 中的 AES 密钥加密，密文与账户标识、地址和协议绑定。页面可写入、删除或指定账户发起请求，没有读取已存密钥的接口。系统文件选择器只授予所选文件的临时访问权。应用关闭了自动备份。
