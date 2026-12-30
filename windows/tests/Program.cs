using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

internal static partial class Program
{
    private const string Chat = "openai_chat", Secret = "test-secret-123", Cloud = "https://api.example.org/v1";
    private const string Local = "http://127.0.0.1:1234/v1";
    private static int checks;

    private static void Check(bool condition, string name)
    {
        if (!condition) throw new InvalidOperationException("未通过 " + name);
        checks++;
    }

    private static void Reject(Action action, string name)
    {
        try { action(); }
        catch (UserError) { checks++; return; }
        throw new InvalidOperationException("未拒绝 " + name);
    }

    private static async Task Main(string[] args)
    {
        DirectoryInfo folder = Directory.CreateTempSubdirectory("snug-tests-");
        try
        {
            var store = new KeyStore(Path.Combine(folder.FullName, "keys"), new TestProtection());
            if (args is ["--device-test"])
            {
                await TestDeviceAsync(store);
                return;
            }
            EndpointTests();
            EchoTests();
            SiteTests();
            FileTests(folder.FullName);
            DesktopTests(folder.FullName);
            KeyTests(store, folder.FullName);
            await ContractTests(store);
            await DraftTests(store);
            await StreamingTests(store);
            await DeadlineTests(store);
            if (args is not ["--without-sockets"])
            {
                await LoopbackTests(store);
                await LoopbackStall(store);
            }
            Console.WriteLine($"Windows 桥接与本机存储测试通过，共 {checks} 项。");
        }
        finally { folder.Delete(true); }
    }

    private static void EndpointTests()
    {
        foreach (string url in new[] { Local, "http://localhost/v1", "http://[::1]:11434/v1", Cloud,
            "https://relay.example.org:8443/proxy/v1", "https://xn--fsqu00a.xn--0zwm56d/v1" })
        {
            var endpoint = new Endpoint(url, Chat);
            using var request = endpoint.Request("/models?after_id=a%2Bb%3D", "GET", null, Secret);
            Check(request.RequestUri?.AbsoluteUri == url + "/models?after_id=a%2Bb%3D", "查询参数和目标地址");
            Check(request.Headers.Authorization?.ToString() == "Bearer " + Secret, "OpenAI 鉴权头");
        }

        foreach (string url in new[] { "", "file:///secret", "http://example.com/v1", "http://localhost.test",
            "http://127.1", "http://127.0.0.2", "http://2130706433", "http://0177.0.0.1",
            "https://name@example.org/v1", "https://api.example.org:0", Cloud + "?key=123",
            Cloud + "#x", Cloud + "/.", Cloud + "/%2e%2E", Cloud + "/../other", Cloud + "/%5C",
            Cloud + "/%252E", Cloud + "//double", Cloud + "/%0a", Cloud + "/%2Fsecret", Cloud + "\\" })
            Reject(() => _ = new Endpoint(url, Chat), "无效地址 " + url);

        var chat = new Endpoint(Cloud, Chat);
        foreach (string path in new[] { "//attacker.invalid", "/../models", "/%2e%2e/models", "/messages",
            "/models?key=abc", "/models?after_id=id&key=x", "/models#x", "/models/../usage", "/admin",
            "https://other.example.org", "/usage?debug=true", "/chat/completions" })
            Reject(() => chat.Request(path, "GET", null, Secret), "无效路径 " + path);

        Reject(() => new Endpoint(Cloud, "invalid"), "无效协议");
        Reject(() => new Endpoint(Local, "anthropic"), "本机非 Chat 协议");
        Reject(() => chat.Request("/models", "GET", "{}", null), "GET 请求体");
        Reject(() => chat.Request("/chat/completions", "POST", "[]", null), "非对象请求体");
        Reject(() => chat.Request("/chat/completions", "POST", null, null), "空请求体");
        Reject(() => chat.Request("/models", "GET", null, "bad\r\nkey"), "带控制字符的密钥");
        Reject(() => new Endpoint(Cloud + "/" + Secret, Chat).CheckKey(Secret), "地址含密钥");
        Reject(() => chat.Request("/completions", "POST", "{}", null), "云端模板回退");
        const string image = """{"messages":[{"content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,x"}}]}]}""";
        Reject(() => chat.Request("/chat/completions", "POST", image, null), "云端图片");
        using var localImage = new Endpoint(Local, Chat).Request("/chat/completions", "POST", image, null);
        Check(localImage.Content?.Headers.ContentType?.MediaType == "application/json", "本机图片");
        using var fallback = new Endpoint(Local, Chat).Request("/completions", "POST", "{}", null);
        Check(fallback.Headers.Authorization == null, "无密钥本机回退");
        using var responses = new Endpoint(Cloud, "openai_responses").Request("/responses", "POST", "{}", Secret);
        Check(responses.Headers.Authorization?.Parameter == Secret, "Responses 鉴权头");
        using var anthropic = new Endpoint(Cloud, "anthropic").Request("/messages", "POST", "{}", Secret);
        Check(anthropic.Headers.GetValues("x-api-key").Single() == Secret &&
              anthropic.Headers.GetValues("anthropic-version").Single() == "2023-06-01" &&
              anthropic.Headers.Authorization == null, "Anthropic 鉴权头");
        var gemini = new Endpoint("https://gemini.example.org/v1beta", "gemini_native");
        using var requestGemini = gemini.Request("/models/gemini-2.5-flash:streamGenerateContent?alt=sse", "POST", "{}", Secret);
        Check(requestGemini.Headers.GetValues("x-goog-api-key").Single() == Secret &&
              requestGemini.Headers.Authorization == null, "Gemini 鉴权头");
        using var paginated = gemini.Request("/models?pageToken=one%2Ftwo%3D%3D", "GET", null, Secret);
        Check(paginated.RequestUri?.Query == "?pageToken=one%2Ftwo%3D%3D", "Gemini 分页令牌");
        using var handler = ModelClient.CreateHandler();
        Check(!handler.AllowAutoRedirect && !handler.UseCookies && !handler.UseProxy, "隔离连接设置");
    }

    private static void SiteTests()
    {
        Check(EmbeddedSite.Trusted(EmbeddedSite.Home), "本机工作台");
        foreach (string url in new[] { "http://snug.localhost/", "https://snug.localhost.evil.example/",
            "https://snug.localhost/assets/app.js", "file:///index.html", EmbeddedSite.Home + "#x" })
            Check(!EmbeddedSite.Trusted(url), "拒绝其他消息来源");
        Check(EmbeddedSite.ContentType("index.html")!.StartsWith("text/html") &&
            EmbeddedSite.ContentType("app.mjs")!.Contains("javascript") &&
            EmbeddedSite.ContentType("index.js.map") == null && EmbeddedSite.ContentType("admin.html") == null,
            "内置资源类型白名单");
        Check(EmbeddedSite.Headers.Contains("connect-src 'none'") && EmbeddedSite.Headers.Contains("worker-src 'none'"),
            "页面禁止外部连接和 Worker");
    }

    private static void FileTests(string folder)
    {
        string path = Path.Combine(folder, "资料.markdown");
        File.WriteAllText(path, "\uFEFF# 题目\n🛶", new UTF8Encoding(false));
        Check(LocalFiles.ReadDocument(path) == ("资料.markdown", "# 题目\n🛶"), "带 BOM 的 Markdown");
        File.WriteAllText(path, "\uFEFF正文", new UTF8Encoding(true));
        Check(LocalFiles.ReadDocument(path).Body == "\uFEFF正文", "只移除编码标记，保留正文");
        Check(LocalFiles.SuggestedName("资料.Markdown") == "资料.md", "避免重复 Markdown 扩展名");
        string title = new string('好', 95);
        Check(LocalFiles.SuggestedName(title + "🙂长文") == title + ".md", "文件名截断不拆分表情代理对");
        LocalFiles.SaveDocument(path, "# 更新\n\n第二行");
        Check(File.ReadAllBytes(path).AsSpan().SequenceEqual("# 更新\n\n第二行"u8), "原子覆盖和 UTF-8");
        Check(LocalFiles.SuggestedName("CON.md") == "_CON.md" && LocalFiles.SuggestedName("LPT1") == "_LPT1.md",
            "保留设备名");
        Check(LocalFiles.SuggestedName("../../文档.md") == "_.._文档.md" &&
            LocalFiles.SuggestedName("A|B?") == "A_B_.md", "路径和保留字符清理");
        Reject(() => LocalFiles.SaveDocument(path + ".exe", "bad"), "非 Markdown 扩展名");
        Reject(() => LocalFiles.SaveDocument(path, "a\0b"), "二进制内容");
        Reject(() => LocalFiles.SaveDocument(path, new string('字', 700_000)), "超出字节上限");
        Check(LocalFiles.ReadDocument(path).Body == "# 更新\n\n第二行", "保存失败保留文档");
        File.WriteAllBytes(path, [0xff, 0xfe]);
        Reject(() => LocalFiles.ReadDocument(path), "无效 UTF-8");
        File.WriteAllBytes(path, new byte[LocalFiles.MaxDocumentBytes + 1]);
        Reject(() => LocalFiles.ReadDocument(path), "超限文档");
        Check(LocalFiles.ImageData([137, 80, 78, 71, 13, 10, 26, 10]).StartsWith("data:image/png;"), "PNG");
        Check(LocalFiles.ImageData([255, 216, 255, 0]).StartsWith("data:image/jpeg;"), "JPEG");
        Check(LocalFiles.ImageData("RIFFxxxxWEBP"u8.ToArray()).StartsWith("data:image/webp;"), "WebP");
        Reject(() => LocalFiles.ImageData("not an image"u8.ToArray()), "非图片");
        Reject(() => LocalFiles.ImageData(new byte[LocalFiles.MaxImageBytes + 1]), "超限图片");
    }

    private static void KeyTests(KeyStore store, string folder)
    {
        string first = Guid.NewGuid().ToString("D"), second = Guid.NewGuid().ToString("D");
        var endpoint = new Endpoint(Cloud, Chat);
        store.Set(first, endpoint, Secret);
        Check(store.ForRequest(first, endpoint) == Secret, "同账户同渠道可用");
        Reject(() => store.ForRequest(first, new Endpoint(Cloud + "/v2", Chat)), "路径绑定");
        Reject(() => store.ForRequest(first, new Endpoint("https://another.example.org/v1", Chat)), "域名绑定");
        Reject(() => store.ForRequest(first, new Endpoint(Cloud, "openai_responses")), "协议绑定");
        Reject(() => store.Delete("../user"), "非 UUID 账户");
        Reject(() => store.Set(Guid.Empty.ToString(), endpoint, Secret), "空 UUID 账户");
        File.Copy(Path.Combine(folder, "keys", first + ".bin"), Path.Combine(folder, "keys", second + ".bin"));
        Reject(() => store.ForRequest(second, endpoint), "跨账户文件复制");
        store.Set(first, endpoint, Secret + "-rotated");
        Check(store.ForRequest(first, endpoint) == Secret + "-rotated", "替换密钥");
        store.Delete(first);
        store.Delete(first);
        store.Delete(second);
        Reject(() => store.ForRequest(first, endpoint), "删除后无法请求");
        Check(!Directory.EnumerateFiles(Path.Combine(folder, "keys")).Any(), "清理临时密钥文件");
    }
}
