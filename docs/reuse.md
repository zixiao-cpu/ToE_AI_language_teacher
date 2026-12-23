# v0.1 翻译工具的开源代码选取

**v0.1 已复用 Flow Translate 的响应解析与浮窗定位。** 这两处是独立 Swift 代码，不依赖上游窗口、模型服务、账户和数据库，选取的片段见 [FlowTranslate.swift](../native/Vendor/FlowTranslate.swift)。ToE 自己控制取词权限、模型选择、网络请求和密钥存储，避免本地内容意外发往云端。

下列链接固定到调研时的提交。查阅了六个 MIT 仓库的相关源码与根许可证。对 Easydict 和 Pot 仅核对 README 与根许可证。未运行上游整套应用，以下建议不代表这些应用在目标机器上的实测表现。

## 可以直接摘取的 Swift 模块

| 候选 | 适用范围 | 接入和测试要点 |
| --- | --- | --- |
| Flow Translate [`SSEParser`、`ChatResponse`](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Sources/FlowCore/Core.swift#L26-L58) | OpenAI 兼容的流式和完整回复 | 读取译文 `content`，并为本机文本补全增加 `text` 支持。逐行传入时保留空行，处理 CRLF、多行 `data:` 和文件末尾。调用方另行检查 HTTP 状态、结束原因、响应大小和取消。 |
| Flow Translate [`ScreenGeometry.popupOrigin`](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Sources/FlowCore/Core.swift#L103-L110) | 鼠标附近显示翻译卡片 | 输入同一 AppKit 坐标系的锚点、窗口大小与当前屏幕可见区。右侧空间不足时向左放置。窗口比可见区大时，需要调用方先限宽、限高。 |
| 句译 [`NativeTranslationOverlayAnchorPolicy.place`](https://github.com/Eim-aa/juyi/blob/2efe2acc8aa55cc0e41285f8fb58f3e2adf3b6f5/macos/NativeTranslationOverlayAnchorPolicy.swift#L67-L145) | 后续若要避开整段选文、动态展开卡片或锁定屏幕 | 纯 Swift，可单文件引入。内置宽度限制偏向译文卡片，窄小的划词按钮不适合直接套用。与上一行的定位实现二选一即可。 |

可对照 [Flow Translate 测试](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Tests/FlowCoreTests/CoreTests.swift#L14-L74) 补充用例。尤其要区分流式回复中的空增量、用量统计和真正的空译文，同时覆盖负坐标副屏的浮窗定位。上游[网络调用](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Sources/FlowTranslate/APITranslator.swift#L39-L117) 会识别异常截断，避免把部分译文误报为完整结果。

**可移植性检查**　在 Apple Silicon 上以 Swift 5 语言模式、macOS 14 为目标，使用 `swiftc -typecheck` 对 Flow Translate 的 `Core.swift`、`ContextSentence.swift`、`Learning.swift` 一起做了类型检查，并单独检查了句译的浮窗定位文件，均通过。该检查不涉及真实屏幕、辅助功能权限或模型连接。

## 需要按 ToE 场景改写的部分

### 选区与截图

- **先确定目标窗口仍有效。** [句译的取词测试](https://github.com/Eim-aa/juyi/blob/2efe2acc8aa55cc0e41285f8fb58f3e2adf3b6f5/tests/NativeSelectionReaderTests.swift#L43-L91) 覆盖自身进程、授权缺失和焦点变化。[Luca Translate 的取词函数](https://github.com/lucaslus/luca-translate/blob/14069032ef9a3b858703e22bf1316f09560a1f63/app/src-tauri/src/platform/macos.rs#L205-L260) 会在辅助功能读取失败后模拟复制。自动划词时建议跳过该回退，避免影响用户剪贴板，改由用户主动框选。
- **区分跨屏和单屏截图。** [Flow Translate 截图与 Vision OCR](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Sources/FlowTranslate/Capture.swift#L13-L87) 会排除自身应用、换算屏幕缩放比例，并按选区中点所在屏幕裁切。要支持横跨不同缩放率的屏幕时还需专门处理。
- **保留原文结构。** [Luca Translate 的 `merge_ocr_lines`](https://github.com/lucaslus/luca-translate/blob/14069032ef9a3b858703e22bf1316f09560a1f63/crates/lucas-core/src/paragraph.rs#L58-L170) 只用 Rust 标准库，包含中英文换行、标题和列表测试。对 Swift 端更值得移植的是这些测试情形。直接合并短行可能破坏代码缩进、数字编号和诗行。

### 模型服务

- [Luca Translate 的 OpenAI 兼容实现](https://github.com/lucaslus/luca-translate/blob/14069032ef9a3b858703e22bf1316f09560a1f63/crates/lucas-core/src/services/openai_compat.rs#L122-L200) 依赖其 Rust HTTP 层和服务接口。可借鉴地址校验和失败测试。ToE 本地模式还应限定为本机服务，阻止重定向到外部地址。仅允许 HTTPS 仍可能把文字发到远端。
- [Sprigo 的 `listModels`](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/src/ai.ts#L119-L136) 区分 Ollama 的 `/api/tags` 与 LM Studio 的 `/v1/models`，[`detectLocal`](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/src/ai.ts#L304-L313) 还处理了服务未启动的情况。只借鉴发现逻辑，避免整套引入其模型 SDK、Tauri 插件和[自动切换备用服务](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/src/ai.ts#L149-L158)。
- **用断网验证本地推理。** 本机端口也能代理云服务。Ollama 用户可以按[官方说明](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)关闭云功能，下载模型后断网测试。建议分开检查服务不可达、模型未下载、取消后旧响应到达、切换新选区四种情形。

## 后续学习功能的参考点

| 项目 | 可复用的设计 | 需要单独处理 |
| --- | --- | --- |
| Flow Translate | [`ContextSentence.extract`](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/Sources/FlowCore/ContextSentence.swift) 用 OCR 行坐标和系统自然语言框架截取原句。 | 必须保留文字框和词范围。纯文本结果不足以可靠还原多栏排版。只有用户选择保存时才纳入学习记录。 |
| Sprigo | [`tokens`](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/src/lookup.ts#L10-L13) 可单独摘取用于点词阅读。[`srs.ts`](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/src/srs.ts#L1-L47) 可适配 TypeScript 复习队列。 | 分词需支持 `Intl.Segmenter`。复习依赖 `ts-fsrs` 和时间字段约定。只给主动回忆打分，浏览和查询留作学习素材。 |
| Wordnest | [FSRS 调度器](https://github.com/thanhnhan29/Wordnest/blob/d1fab801f88d7ff042cc6ce4dcc04fef4dc799fa/backend/scheduler.py#L44-L98) 记录复习前后状态和用时。 | 依赖 Python 和 `fsrs`。另一个 [`srs.py`](https://github.com/thanhnhan29/Wordnest/blob/d1fab801f88d7ff042cc6ce4dcc04fef4dc799fa/backend/srs.py) 是 SM-2 变体。其[快速查词](https://github.com/thanhnhan29/Wordnest/blob/d1fab801f88d7ff042cc6ce4dcc04fef4dc799fa/backend/services.py#L38-L64) 依赖外部服务。 |
| english.now | [词汇入库](https://github.com/chippeddog/english.now/blob/5455e745c8f52f303c966197aa422993006cf4cf/apps/server/src/services/conversation-vocabulary.ts#L28-L86) 区分单词、短语和重复收藏。 | [音素评分](https://github.com/chippeddog/english.now/blob/5455e745c8f52f303c966197aa422993006cf4cf/apps/server/src/services/pronunciation-assessment.ts#L220-L251) 依赖 Azure Speech，纯本地发音评分需另选方案。 |

## 许可与发布

- [Flow Translate](https://github.com/xyizhan/flow-translate/blob/6644b924cd1af9c19f2562512ce25993fd825705/LICENSE)、[Luca Translate](https://github.com/lucaslus/luca-translate/blob/14069032ef9a3b858703e22bf1316f09560a1f63/LICENSE)、[Sprigo](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/LICENSE)、[句译](https://github.com/Eim-aa/juyi/blob/2efe2acc8aa55cc0e41285f8fb58f3e2adf3b6f5/LICENSE)、[english.now](https://github.com/chippeddog/english.now/blob/5455e745c8f52f303c966197aa422993006cf4cf/LICENSE) 和 [Wordnest](https://github.com/thanhnhan29/Wordnest/blob/d1fab801f88d7ff042cc6ce4dcc04fef4dc799fa/LICENSE) 的根许可均为 MIT。复用代码时保留原作者版权与[许可声明](https://opensource.org/license/mit)，随源码和应用副本分发。Flow Translate 的声明见 [FlowTranslate.LICENSE](../native/Vendor/FlowTranslate.LICENSE)。
- [Easydict 的悬浮图标](https://github.com/tisfeng/Easydict/blob/26881ca82b1d74145859ba5263a5734caf8fea10/README.md#L50) 和 [Pot 的快捷键入口](https://github.com/pot-app/pot-desktop/blob/594d32ede96acd106b0256deaa8bb440ffcdff40/README.md#L47-L54) 可作交互参考。两者根许可均为 [GPLv3](https://opensource.org/license/gpl-3-0)，ToE 保持 MIT 发布时不直接移入其代码。
- 项目根许可不能替代随附组件、字体、词表、模型权重和课程的各自许可。例如 [Sprigo 的第三方声明](https://github.com/ozerozdas/sprigo/blob/234e9888cbc98035f2035b4aaa43d4faf2c7ae7b/THIRD_PARTY_NOTICES.md) 分别列出 unpdf 与 PDF.js 的条款。
