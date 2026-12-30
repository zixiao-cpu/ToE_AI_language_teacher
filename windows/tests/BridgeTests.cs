using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

internal static partial class Program
{
    private static string Message(long id, string action, object? payload = null) =>
        JsonSerializer.Serialize(new { id, action, payload = payload ?? new { } });

    private static string ChatRequest(long id, string url = Local, string? key = null) =>
        Message(id, "request", new { baseURL = url, format = Chat, path = "/chat/completions", method = "POST", body = "{}", key });

    private static bool Error(JsonElement message) => message.TryGetProperty("error", out _);
    private static bool Ok(JsonElement message) => message.TryGetProperty("value", out var value) &&
        value.ValueKind == JsonValueKind.True;
    private static string Combined(IEnumerable<JsonElement> parts) => string.Concat(parts
        .Where(p => p.TryGetProperty("chunk", out _)).Select(p => p.GetProperty("chunk").GetString()));

    private static async Task DraftTests(KeyStore store)
    {
        var host = new TestDesktop();
        using var bridge = new Bridge(host, store, new ModelClient(new Transport()));
        long id = 0;
        Task Dirty(bool dirty) => bridge.HandleAsync(Message(++id, "dirty", new { dirty }));
        Task Draft(string body, string name = "临时.md") => bridge.HandleAsync(Message(++id, "vaultDraft", new { name, body }));
        await Draft("不可保留");
        Check(Error(host.Last) && !bridge.HasDraft, "未编辑时拒绝草稿");
        await Dirty(true);
        await Draft("");
        Check(Ok(host.Last) && bridge.HasDraft && !bridge.ExportDraft() && host.Exported == null,
            "清空正文也能暂存，正常运行时不能导出应急副本");
        await Dirty(false);
        Check(!bridge.HasDraft && !bridge.Dirty, "保存或放弃后清除快照");
        await Dirty(true);
        await Draft(new string('a', LocalFiles.MaxDocumentBytes - 4) + "🙂");
        Check(Ok(host.Last) && bridge.HasDraft, "草稿 UTF-8 刚好 2 MiB");
        await Draft("最后成功的正文🙂", "../../CON.Markdown");
        Check(Ok(host.Last) && host.Last.EnumerateObject().Count() == 2, "应答只有编号和成功状态");
        await Draft(new string('a', LocalFiles.MaxDocumentBytes - 3) + "🙂");
        Check(Error(host.Last) && bridge.HasDraft, "超限 1 字节保留旧草稿");
        await Draft("无效\0文字");
        Check(Error(host.Last) && bridge.HasDraft, "拒绝 NUL");
        await bridge.HandleAsync(Message(++id, "getDraft"));
        Check(Error(host.Last) && host.Exported == null, "前端不能取回快照");
        int received = host.Messages.Count;
        bridge.Disconnect();
        await Dirty(false);
        await Draft("过期回调");
        bridge.ShareText("失效分享");
        Check(bridge.Disconnected && bridge.Dirty && bridge.HasDraft && host.Messages.Count == received &&
            host.Exported == null, "渲染失败立即隔离消息和过期清理回调，不自动落盘");
        var guard = new CloseGuard();
        Check(!guard.Allow(bridge.Dirty, () => false), "渲染进程退出后仍可取消关闭");
        Check(!bridge.ExportDraft() && host.Exported == ("_.._CON-草稿.md", "最后成功的正文🙂") &&
            bridge.HasDraft, "用户取消另存时保留最后成功的草稿");
        host.Exported = null;
        Check(!bridge.ExportDraft() && host.Exported.HasValue, "取消后可重试另存");
        bridge.Dispose();
        await Dirty(true);
        await Draft("已销毁");
        Check(!bridge.HasDraft && !bridge.Dirty && !bridge.ExportDraft(), "退出清除应急副本");
    }

    private static async Task ContractTests(KeyStore store)
    {
        var host = new TestDesktop();
        var transport = new Transport();
        using var bridge = new Bridge(host, store, new ModelClient(transport));
        await bridge.HandleAsync(Message(0, "ready"));
        await bridge.HandleAsync("{");
        await bridge.HandleAsync(Message(9007199254740992, "ready"));
        bridge.ShareText("测试选中文字");
        Check(!bridge.Ready && host.Messages.Count == 0, "忽略无效消息并延迟分享");
        await bridge.HandleAsync(Message(1, "info"));
        Check(host.Last.GetProperty("value").GetProperty("platform").GetString() == "windows", "平台标记");
        await bridge.HandleAsync(Message(2, "ready"));
        Check(bridge.Ready && Ok(host.Messages[^2]) && host.Last.GetProperty("text").GetString() == "测试选中文字",
            "ready 应答后发送分享");
        bridge.ShareImage("data:image/png;base64,AA==");
        Check(host.Last.GetProperty("type").GetString() == "image", "主动图片分享");
        await bridge.HandleAsync(Message(3, "dirty", new { dirty = true }));
        Check(bridge.Dirty && Ok(host.Last), "未保存编辑");
        await bridge.HandleAsync(Message(4, "dirty", new { dirty = false }));
        Check(!bridge.Dirty && Ok(host.Last), "清空未保存状态");
        await bridge.HandleAsync(Message(5, "copy", new { text = "汉字🙂" }));
        Check(host.Copied == "汉字🙂" && Ok(host.Last), "主动复制");
        await bridge.HandleAsync(Message(6, "export", new { name = "CON.md", body = "内容" }));
        Check(host.Exported == ("_CON.md", "内容") && !host.Last.GetProperty("value").GetBoolean(), "取消导出");
        await bridge.HandleAsync(Message(7, "import"));
        Check(host.Last.GetProperty("value").ValueKind == JsonValueKind.Null, "取消导入");
        host.Imported = ("文档.md", "汉字");
        await bridge.HandleAsync(Message(8, "import"));
        Check(host.Last.GetProperty("value").GetProperty("body").GetString() == "汉字", "导入内容");
        host.Image = "data:image/png;base64,AAAA";
        await bridge.HandleAsync(Message(9, "pickImage"));
        Check(host.Last.GetProperty("value").GetString() == host.Image, "选图结果");

        string account = Guid.NewGuid().ToString("D");
        await bridge.HandleAsync(Message(10, "keySet", new { account, format = Chat, baseURL = Cloud, key = Secret }));
        Check(Ok(host.Last), "保存密钥");
        await bridge.HandleAsync(Message(11, "keyGet", new { account }));
        Check(Error(host.Last), "拒绝从桥读取密钥");

        string? header = null;
        transport.Handler = (request, _) =>
        {
            header = request.Headers.Authorization?.Parameter;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("""{"data":[]}""") });
        };
        string models = Message(12, "request", new { baseURL = Cloud, format = Chat, path = "/models", method = "GET", account });
        await bridge.HandleAsync(models);
        Check(Ok(host.Last) && header == Secret, "从账户获取请求凭据");
        await bridge.HandleAsync(Message(13, "request", new { baseURL = Cloud, format = Chat, path = "/models", method = "GET", account, key = Secret }));
        Check(Error(host.Last), "拒绝同时使用临时和已存密钥");
        foreach (string reflected in new[] { Secret, "t\\u0065st-secret-123" })
        {
            transport.Reply("{\"data\":[{\"id\":\"prefix-" + reflected + "\"}]}", chunk: 2);
            int previous = host.Messages.Count;
            await bridge.HandleAsync(models);
            Check(Error(host.Last) && Combined(host.Messages.Skip(previous)) == "", "阻断模型列表中的回显凭据");
        }
        transport.Handler = (_, _) => throw new HttpRequestException("echo " + Secret);
        await bridge.HandleAsync(models);
        Check(Error(host.Last) && host.Messages.All(p => !p.GetRawText().Contains(Secret)), "异常信息脱敏");
        await bridge.HandleAsync(Message(14, "keyDelete", new { account }));
        Check(Ok(host.Last), "删除密钥");
        await bridge.HandleAsync(models);
        Check(Error(host.Last), "过期渠道失效");
    }

    private static async Task StreamingTests(KeyStore store)
    {
        var host = new TestDesktop();
        var transport = new Transport();
        using var bridge = new Bridge(host, store, new ModelClient(transport));
        const string sse = "data: 中文🙂 日本語\n\ndata: [DONE]\n\n";
        transport.Reply(sse, type: "text/event-stream", chunk: 1);
        await bridge.HandleAsync(ChatRequest(1));
        Check(Ok(host.Last) && Combined(host.Messages) == sse, "多字节 UTF-8 分段");
        Check(host.Messages[0].GetProperty("head").GetProperty("contentType").GetString() == "text/event-stream"
            && host.Messages.Count > 4 && host.Messages.All(m => m.GetProperty("id").GetInt32() == 1), "流顺序与请求 ID");
        transport.Reply(new byte[] { 0xe4, 0xb8 }, chunk: 1);
        await bridge.HandleAsync(ChatRequest(2));
        Check(Error(host.Last), "拒绝截断的 UTF-8");
        transport.Reply("echo " + Secret + " and end", chunk: 1);
        await bridge.HandleAsync(ChatRequest(3, Cloud, Secret));
        Check(Error(host.Last) && !Combined(host.Messages).Contains(Secret), "阻断跨分段凭据回显");
        transport.Reply(new byte[ModelClient.MaxResponseBytes + 1]);
        await bridge.HandleAsync(ChatRequest(4));
        Check(Error(host.Last), "已知长度超限响应");
        host.Messages.Clear();
        transport.Reply(new string('x', ModelClient.MaxResponseBytes + 1), chunk: 16384);
        await bridge.HandleAsync(ChatRequest(5));
        Check(Error(host.Last) && Combined(host.Messages).Length == ModelClient.MaxResponseBytes, "流式响应大小上限");
        host.Messages.Clear();

        const string template = """{"error":{"message":"   ERROR rendering prompt with jinja template: input"}}""";
        foreach (var (url, status, body, expected) in new[]
        {
            (Local, 400, template, true), (Local, 422, template, true),
            (Local, 500, """{"error":"Error rendering prompt with jinja template"}""", true),
            (Cloud, 400, template, false), (Local, 401, template, false),
            (Local, 500, """{"error":{"message":"not Error rendering prompt with jinja template"}}""", false),
            (Local, 500, template + new string(' ', 32768), false), (Local, 400, "raw " + Secret, false)
        })
        {
            host.Messages.Clear();
            transport.Reply(body, status);
            await bridge.HandleAsync(ChatRequest(6, url));
            var head = host.Messages[0].GetProperty("head");
            Check(head.GetProperty("status").GetInt32() == status &&
                head.TryGetProperty("templateError", out _) == expected && host.Messages.Count == 2 && Ok(host.Last),
                "模板错误标志隔离与非 2xx 响应体丢弃");
        }

        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        transport.Handler = async (_, token) =>
        {
            started.SetResult();
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException();
        };
        Task pending = bridge.HandleAsync(ChatRequest(7));
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        await bridge.HandleAsync(Message(7, "cancel"));
        await pending.WaitAsync(TimeSpan.FromSeconds(3));
        Check(Error(host.Last) && host.Last.GetProperty("id").GetInt32() == 7, "取消进行中的请求");
        transport.Reply("ok");
        await bridge.HandleAsync(ChatRequest(8));
        Check(Ok(host.Last), "取消后可再次请求");
    }

    // Real HTTP, loopback only. If the client follows a redirect the second connection
    // remains unserved and the timeout fails the test instead of reaching another host.
    private static async Task LoopbackTests(KeyStore store)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var server = new TcpListener(IPAddress.Loopback, 0);
        server.Start();
        string url = "http://" + server.LocalEndpoint + "/v1";
        var host = new TestDesktop();
        using var bridge = new Bridge(host, store, new ModelClient());

        async Task Exchange(int id, string response)
        {
            Task pending = bridge.HandleAsync(Message(id, "request",
                new { baseURL = url, format = Chat, method = "GET", path = "/models" }));
            using TcpClient peer = await server.AcceptTcpClientAsync(timeout.Token);
            await using var stream = peer.GetStream();
            using var reader = new StreamReader(stream, Encoding.ASCII, false, leaveOpen: true);
            Check(await reader.ReadLineAsync(timeout.Token) == "GET /v1/models HTTP/1.1", "本机真实 HTTP 请求路径");
            while (await reader.ReadLineAsync(timeout.Token) is { Length: > 0 }) { }
            await stream.WriteAsync(Encoding.UTF8.GetBytes(response), timeout.Token);
            await pending.WaitAsync(timeout.Token);
        }

        await Exchange(1, $"HTTP/1.1 307 Temporary Redirect\r\nLocation: {url}/usage\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        Check(host.Messages[0].GetProperty("head").GetProperty("status").GetInt32() == 307 &&
            Ok(host.Last) && !server.Pending(), "拒绝真实 HTTP 重定向");
        host.Messages.Clear();
        const string json = """{"data":[{"id":"中文模型"}]}""";
        await Exchange(2, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " +
            Encoding.UTF8.GetByteCount(json) + "\r\n\r\n" + json);
        Check(Combined(host.Messages) == json && Ok(host.Last), "本机真实模型列表响应");

        // Keep a real SSE response open. The bridge must deliver the first event
        // before EOF, and cancel the blocked body read without another packet.
        host.Messages.Clear();
        var first = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        host.OnMessage = message =>
        {
            if (message.TryGetProperty("chunk", out _) && Combined(host.Messages).EndsWith("\n\n")) first.TrySetResult();
        };
        Task streamRequest = bridge.HandleAsync(ChatRequest(3, url));
        using var streamingPeer = await server.AcceptTcpClientAsync(timeout.Token);
        await using var network = streamingPeer.GetStream();
        using var headers = new StreamReader(network, Encoding.ASCII, false, leaveOpen: true);
        Check(await headers.ReadLineAsync(timeout.Token) == "POST /v1/chat/completions HTTP/1.1", "真实流式 POST 路径");
        while (await headers.ReadLineAsync(timeout.Token) is { Length: > 0 }) { }
        var body = new char[2];
        Check(await headers.ReadBlockAsync(body, timeout.Token) == body.Length && new string(body) == "{}",
            "真实流式请求体");
        const string eventText = "data: 收到🙂\n\n";
        string wire = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n" +
            $"{Encoding.UTF8.GetByteCount(eventText):X}\r\n{eventText}\r\n";
        await network.WriteAsync(Encoding.UTF8.GetBytes(wire), timeout.Token);
        await first.Task.WaitAsync(timeout.Token);
        Check(Combined(host.Messages) == eventText && !streamRequest.IsCompleted, "不等连接结束即返回增量");
        await bridge.HandleAsync(Message(3, "cancel"));
        await streamRequest.WaitAsync(timeout.Token);
        Check(Error(host.Last), "真实 SSE 连接中途停止");
    }
}
