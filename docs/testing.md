# snug 0.5.0 验收说明

在 macOS 14 或更高版本的项目根目录运行。需安装 Swift、macOS SDK 和 Node.js 22.12 或更新版本。首次使用先执行 `npm ci`。

## 不替换应用的回归

```sh
npm run build -- --verify-only
npm test
npm run test:models
npm run test:offline
npm run test:qa
npm run test:desktop
npm run test:selection
```

四种界面测试会分别编译同一个测试宿主。连续运行时也可在首次前端构建后执行下列命令，复用已编译的宿主。

```sh
bash scripts/build-app.sh --smoke
node --experimental-sqlite tests/model-ui.mjs
node tests/workflows.mjs
node --experimental-strip-types tests/questions.mjs
node tests/workflows.mjs --desktop
```

模型和界面测试共用 [本机测试服务](../tests/fixture.mjs)，使用隔离设置、临时文件夹、模拟密钥和本机随机端口。问答使用固定文字。公式转换使用合成图片测试 Vision、图片粘贴和本机模型请求，并用独立剪贴板核对复制内容。测试不需要真实 API Key。窗口快照仅包含应用自身的测试界面。

| 命令 | 主要检查点 |
| --- | --- |
| `build -- --verify-only` | TypeScript、Vite 生产构建、Swift 优化编译和链接。输出为编译检查用的独立二进制，不执行签名或安装。 |
| `test` | 旧版快捷键兼容、快捷键默认值和冲突、输入法与修饰键、跨服务保存和识别开关持久化、地址和密钥隔离、请求取消、拒绝重定向、流式与整包响应、模板错误重试、动作持久化、可逆文本对比、选区保护、中英文 OCR 和空白图片。 |
| `test` 中的文件与记忆用例 | 重新打开授权书签，创建和检索 Markdown，核对保存后返回的正文和版本与磁盘一致，重命名、跨箱移动、删除、解除关联，拒绝重名覆盖、过期版本、越界路径、软链接和硬链接。验证旧偏好与旧记忆开关兼容、微动作八种记忆组合、短期记忆不写入文件、跨类型移动、记忆启停、范围优先级、长度预算、重复项和确认后内容变化。 |
| `test:offline` | 离屏运行工作台，验证应用名称、图标加载、紧凑布局、仅菜单栏偏好、改写对比与还原、公式与表格编辑、LaTeX 和 Markdown 复制、制表符分列、云端仅预览文字、总结、文件读写、长文纯文本预览、放弃修改前的确认、备注与搜索和箱子本机问答。检查「设置 → 微动作」的增删、排序和独立保存，三类记忆的管理、搜索、切换类型、紧凑窗口和云端预览。 |
| `test:qa` | 验证回车不触发发送、多会话草稿和上下文隔离、后台生成、停止与重试、重新生成后追问、重命名、搜索和删除。另验证截图动作条及浮窗、OCR 纠正、输入法组合键、关闭中断、浮窗无法列出个人记忆、云端取消，以及直接保存原文、翻译和问答。 |
| `test:desktop` | 显示工作台，核对关于页与标题栏的名称和图标、窗口拖动、全局快捷键重新注册、按住不重复切换、暂停与恢复、占用时保留原按键、导航和设置菜单无按键绑定、字号、设置、模型列表、翻译、交换语言、本次记录恢复和关闭窗口后继续运行。 |
| `test:selection` | 用独立测试进程中的原生编辑器读取已知选区。没有辅助功能授权时显示 SKIP，不主动申请权限。 |

## 0.5.0 模型与中转

| 场景 | 验收结果 | 自动化测试 |
| --- | --- | --- |
| 解析配置 | 识别预设、协议、平台地址、环境变量、中文、JSON 和 CC Switch 供应商链接。多组配置、明文云端地址、带凭据或参数的地址需被拒绝。 | [channels.mjs](../tests/channels.mjs) |
| 迁移与凭据 | 保留旧模型、快捷键和密钥引用。同一地址的不同账号隔离，改地址或协议不复用旧 Key。写入钥匙串失败后保持原状态。 | [ModelChecks.swift](../tests/ModelChecks.swift) |
| 模型协议 | 拦截并核对四种协议的请求头、模型发现、翻页、文本生成、流式响应和错误处理。核对四个工具的导入地址、协议与特殊字符。 | [ModelChecks.swift](../tests/ModelChecks.swift) |
| `npm run test:models` | 在离屏 WKWebView 操作页面，测试先填 Key、整段粘贴、刷新、收藏、搜索、问答及工作台切换、取消云端发送和删除。联通真实中转代码与本机模拟上游，确认用户额度从 5 降到 4。检查本机已安装的 CC Switch 签名，测试模式禁止向外传递密钥。 | [model-ui.mjs](../tests/model-ui.mjs)、[ModelSmoke.swift](../tests/ModelSmoke.swift) |
| `npm run test:relay`，也包含在 `npm test` 中 | 使用临时目录和回环端口核对运营命令、四种协议、模型别名、并发额度、限流与撤销。模拟重定向、流中断、超时和错误响应，检查密钥不会出现在记录或错误正文。 | [relay.mjs](../tests/relay.mjs) |

## 0.4.2 回归用例

| 场景 | 验收结果 | 自动化测试 |
| --- | --- | --- |
| 更新已有文件 | 保存后 Finder 标签逐字节一致，原权限 `0644` 保留。新建文件为 `0600`，旧版本写入和同名新建失败时原件完好。 | [VaultChecks.swift](../tests/VaultChecks.swift) |
| 外部改名、删除、替换 | 取消放弃时保留草稿。确认放弃时能重新读取或返回列表并切换文件。另存副本保留文件头、正文及换行，遇到重名可重试。 | [OfflineChecks.swift](../tests/OfflineChecks.swift) |
| 浮窗转到工作台 | 工作台有草稿时先确认。取消或关闭主窗口保留双方内容，确认后接收原图和校对结果。 | [SmokeCheck.swift](../tests/SmokeCheck.swift) |
| 恢复校对结果 | 把表格中的 1200 改为 1250，切换公式记录后恢复，再改为 1251。核对本次记录、剪贴板和收藏中的数值与空单元格。同一原文再次转换后仍能恢复上一份校对稿。恢复公式时保留校对内容，不恢复原图。 | [OfflineChecks.swift](../tests/OfflineChecks.swift)、[SmokeCheck.swift](../tests/SmokeCheck.swift) |
| 修改默认译文语言 | 分别保存英文和中文，在工作台验证表格仍为 1250。 | [OfflineChecks.swift](../tests/OfflineChecks.swift) |
| 英文图文混排 | 标题、段落、列表和多个公式块保持 Markdown。单个 LaTeX 分式与制表符表格可直接转换，论文段落走模拟模型并按 Markdown 复制。 | [actions.mjs](../tests/actions.mjs)、[workflows.mjs](../tests/workflows.mjs)、[OfflineChecks.swift](../tests/OfflineChecks.swift) |

## 需要实际环境的检查

- 在专用测试账号验证已开通的国内外模型，确认读取列表、明确选择、实际回答和剩余额度。平台不支持列出模型时，使用高级设置手填模型 ID。真实上游可能收取调用费用。
- 使用可撤销的测试 Key，在「模型 → 工具配置」选择工具并核对目标地址。确认 CC Switch 导入提示中的地址、模型和协议正确，按提示启用本地路由。导入后按需在目标 CLI 验证。自动化测试不写入真实工具配置。
- 在其他应用按默认的 `⌥ ⇧ D`，确认菜单栏变为暂停图标。鼠标划词不弹出动作条，`⌥ D` 和 `⌥ S` 不再取文。重启后仍暂停。再按开关键，核对划词方式与暂停前一致。「仅使用快捷键」模式下也要能切换。改键后验证旧组合已释放。
- 真实模型服务可用时，`npm run test:model` 会把固定的双向翻译和两轮问答样例发送到本机服务。可用 `TOE_TEST_URL` 和 `TOE_TEST_MODEL` 指定地址与模型。模型质量和生成速度需单独评估。
- 在目标 Mac 上验证首次辅助功能与屏幕录制授权、全局快捷键、跨屏框选、系统菜单和文件夹选择器。选中云端配置时，核对地址、内容和偏好再确认发送。模拟测试不会提交真实云端请求。
- 验证正式构建时，`npm run build` 会生成或替换 `build/snug.app`。已有固定签名时使用原身份，`npm run test:signing` 另在临时副本中检查签名连续性。仅需编译检查时使用上面的 `--verify-only`。
