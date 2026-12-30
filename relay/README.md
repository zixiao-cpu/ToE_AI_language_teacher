# toe-AI 中转 API

toe-AI 各端可直接使用自己的 Key，也可以连接这个独立服务。运营方在服务器配置上游服务商和可用模型，给每位用户发独立的 toe-AI Key。toe-AI 和其他兼容客户端用同一个 HTTPS 接口。当前版本提供 API 和本机管理命令，中转站的用户注册、支付和按 Token 结算尚未实现。

## 1. 准备渠道

在项目根目录使用 Node.js 22.12 或更新版本，服务只依赖 Node 内置模块。此版本的脚本用 `--experimental-sqlite` 启用 [node:sqlite](https://nodejs.org/download/release/v22.14.0/docs/api/sqlite.html)。默认数据目录为 `.snug-relay/`，已从 Git 排除。部署时可用 `SNUG_RELAY_HOME` 指定独立的持久化目录，所有管理命令和服务进程应使用同一目录。

```sh
mkdir -p -m 700 .snug-relay
cp -n relay/channels.example.json .snug-relay/channels.json
```

编辑 `channels.json`，只保留已开通的渠道，替换占位模型 ID。地址应为 API 根路径，保留版本号，去掉具体请求路径。`models` 的左侧是对用户公开的唯一别名，右侧是服务商返回的真实 ID。举例来说，若本机已有 OpenAI 兼容服务，可用下面的配置试跑，先把 `your-local-model` 改为已加载的模型 ID。

```json
{
  "channels": [
    {
      "baseURL": "http://127.0.0.1:1234/v1",
      "format": "openai_chat",
      "models": { "daily": "your-local-model" }
    }
  ]
}
```

云端使用 HTTPS。在服务进程的运行环境中配置 `apiKeyEnv` 指向的变量，例如 `SNUG_OPENAI_KEY`。上游 Key 只交给服务进程，不写入配置文件、客户端或日志。只有本机回环服务可以省略密钥。支持以下上游协议。

| format | 请求路径 | 范围 |
| --- | --- | --- |
| `openai_chat`，默认 | `/chat/completions` | 文本对话，可透传工具调用等常用字段 |
| `openai_responses` | `/responses` | 文本对话，关闭服务端存储选项 |
| `anthropic` | `/messages` | 文本对话 |
| `gemini_native` | `/models/{id}:generateContent` 或流式接口 | 文本对话，模型 ID 省略 `models/` 前缀 |

## 2. 启动并分配额度

```sh
npm run relay -- check
npm run relay -- issue demo 100 10
npm run relay -- serve
```

`check` 验证配置、别名和环境变量，无上游请求。`issue` 打印用户编号和只显示一次的 Key。示例分配累计 100 次、每分钟 10 次，省略时默认 1000 次和每分钟 30 次。请通过私密渠道交付 Key。服务默认监听 `127.0.0.1:4399`，可通过 `SNUG_RELAY_PORT` 改端口。渠道或环境变量变更后需重启服务。

服务运行期间可另开终端执行管理命令。把 `1` 换成实际用户编号。

```sh
npm run relay -- list
npm run relay -- usage 1
npm run relay -- limits 1 200 20
npm run relay -- revoke 1
```

- `limits` 修改累计上限，已用次数保留。`revoke` 停用该 Key，后续请求将被拒绝。密钥遗失时停用旧 Key 并重新签发。
- 仅发往上游的生成请求占用次数，派发后超时、报错或用户中断也计一次。读取模型、查询额度及派发前被拒绝的请求不计次。每个 Key 每个进程最多 4 个并发生成请求。
- `relay.sqlite` 存储用户名称、Key 摘要、额度和按 UTC 日期、模型别名、结果汇总的次数。服务不把请求正文和回复写入数据库。停服后备份整个数据目录。

## 3. 验证接口

下面用本机示例的别名 `daily`。通过私密方式把刚签发的**用户 Key** 放入当前终端的 `SNUG_USER_KEY` 环境变量。请勿在聊天、截图或代码仓库中粘贴实际 Key。最后一条请求会消耗一次额度，使用云端上游时可能产生费用。

```sh
base=http://127.0.0.1:4399
curl -sS "$base/healthz"
curl -sS "$base/v1/models" -H "Authorization: Bearer $SNUG_USER_KEY"
curl -sS "$base/v1/usage" -H "Authorization: Bearer $SNUG_USER_KEY"
curl -sS -N "$base/v1/chat/completions" \
  -H "Authorization: Bearer $SNUG_USER_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"daily","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

`GET /healthz` 只检查服务是否运行。其余接口要求 Bearer 鉴权。`GET /v1/usage` 返回 `quota`、`used`、`remaining` 和 `rpm`。`POST /v1/chat/completions` 支持 JSON 和 SSE，单次上限为 1 MiB、256 条消息、一个候选，默认请求 4096 个输出 Token，最多 16384 个。上游超时为 120 秒，响应最多 8 MiB。具体能力受上游服务和模型限制。

## 4. 接入 toe-AI 和其他客户端

1. 将自有 HTTPS 域名反向代理到同机回环地址。保留 `/v1` 路径和鉴权头，关闭 SSE 缓冲，设置足够的读取超时。确认代理和监控日志不收集鉴权头或正文。仅向有权使用这些上游服务的用户提供访问。
2. 在「模型 → 接入 toe-AI」填写完整 API 地址和**用户 Key**。其他客户端选择 OpenAI Chat Completions，使用相同地址、Key 和模型别名。用「查询剩余额度」确认账号是否生效。
3. 希望用户只填 Key 时，在构建 macOS 应用时预填公开地址。下面的域名仅作示例，打包前替换成自己的地址。

```sh
SNUG_API_BASE_URL=https://ai.example.com/v1 npm run build
```

未预填地址的版本允许用户手填。各端在使用云端模型处理正文前仍会显示发送预览。中转服务独立运行，关闭 toe-AI 不影响外部调用。可在不接入真实上游的情况下运行 `npm run test:relay` 和 `npm run test:models` 验证模拟调用。

## 5. 允许指定网页连接

中转默认不允许浏览器跨域请求。运行[网页版](../web/README.md)并需要跨域接入时，将可信页面的完整来源用英文逗号分隔，配置在**服务端**。例如，仅允许自己的网站和本机启动器时可运行下列命令。

```sh
SNUG_WEB_ORIGINS='https://workspace.example.com,http://127.0.0.1:4186' npm run relay -- serve
```

请替换示例域名，只保留实际使用的来源。每项须为规范化的 HTTPS 来源或回环 HTTP 来源，保留非默认端口，不能包含路径、末尾斜杠、账号、参数或通配符。更改后重启服务。反向代理应保留 `Origin`、`Authorization` 和预检请求头，并将 `OPTIONS` 转发到相同路径。无需再向代理添加全局 CORS 响应头。

仅对 `GET /v1/models`、`GET /v1/usage` 和 `POST /v1/chat/completions` 返回对应的跨域许可。不启用跨域 Cookie。预检不扣额度，实际请求照常验证用户 Key、并发和次数。网页输入用户 Key，不能把上游服务商密钥写进静态文件。
