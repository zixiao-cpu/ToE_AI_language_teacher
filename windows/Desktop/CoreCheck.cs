using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

// Fixed-data local diagnostics. These entry points have no WebView, application
// window, tray, real keyboard hooks, user storage, clipboard, or network access.
internal sealed class CoreCheck(string folder) : IDesktop
{
    private JsonElement last;
    private string? exported;
    private readonly StringBuilder chunks = new();
    private string Document => Path.Combine(folder, "验证.md");

    public static int Run() => Temporary(check => check.Verify());
    public static int CheckDpapi() => Temporary(check => check.VerifyDpapi());

    private static int Temporary(Func<CoreCheck, int> verify)
    {
        DirectoryInfo? temporary = null;
        int result = 20;
        try
        {
            temporary = Directory.CreateTempSubdirectory("snug-check-");
            result = verify(new CoreCheck(temporary.FullName));
        }
        catch (Exception) { result = 20; }
        finally
        {
            if (temporary != null)
                try { temporary.Delete(true); }
                catch (Exception) { result = 28; }
        }
        return result;
    }

    private sealed class SampleService : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            if (request.RequestUri?.AbsoluteUri != "http://127.0.0.1:1234/v1/chat/completions" ||
                request.Headers.Authorization?.Parameter != "snug-check-only")
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Unauthorized));
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("data: {\"choices\":[{\"delta\":{\"content\":\"本机🙂\"}}]}\n\ndata: [DONE]\n\n",
                    Encoding.UTF8, "text/event-stream")
            });
        }
    }

    private int Verify()
    {
        int stage = 21;
        try
        {
            var app = Assembly.GetExecutingAssembly();
            var site = new EmbeddedSite(app);
            var root = site.Open("GET", EmbeddedSite.Home)!.Value;
            using var reader = new StreamReader(root.Body);
            string html = reader.ReadToEnd();
            bool script = false, style = false;
            foreach (string resource in app.GetManifestResourceNames())
            {
                string name = resource.Replace('\\', '/');
                if (!name.StartsWith("web/assets/", StringComparison.Ordinal)) continue;
                var asset = site.Open("GET", EmbeddedSite.Home + name[4..])!.Value;
                using var body = asset.Body;
                if (body.ReadByte() < 0) return stage;
                if (!html.Contains("./" + name[4..], StringComparison.Ordinal)) continue;
                script |= asset.Type.StartsWith("text/javascript", StringComparison.Ordinal);
                style |= asset.Type.StartsWith("text/css", StringComparison.Ordinal);
            }
            if (!script || !style || !html.Contains("id=\"root\"") ||
                site.Open("GET", "https://example.invalid/") != null || EmbeddedSite.Trusted(EmbeddedSite.Home + "x"))
                return stage;

            stage = 22;
            var store = new KeyStore(Path.Combine(folder, "keys"), new AccountProtection());
            using var bridge = new Bridge(this, store, new ModelClient(new SampleService()));
            int seq = 0;
            void Call(string action, object? payload = null)
            {
                string json = JsonSerializer.Serialize(new { id = ++seq, action, payload = payload ?? new { } });
                bridge.HandleAsync(json).GetAwaiter().GetResult();
                if (last.GetProperty("id").GetInt32() != seq || last.TryGetProperty("error", out _))
                    throw new InvalidOperationException();
            }
            Call("info");
            if (last.GetProperty("value").GetProperty("platform").GetString() != "windows") return stage;
            Call("ready");
            if (!bridge.Ready) return stage;

            stage = 23;
            Call("request", new
            {
                baseURL = "http://127.0.0.1:1234/v1",
                format = "openai_chat",
                method = "POST",
                path = "/chat/completions",
                body = "{}",
                key = "snug-check-only"
            });
            if (!chunks.ToString().Contains("本机🙂") || !chunks.ToString().Contains("[DONE]")) return stage;

            stage = 24;
            Call("export", new { name = "验证.md", body = "草稿" });
            stage = 34;
            Call("export", new { name = "验证.md", body = "中文🙂\r\n下一行" });
            stage = 35;
            Call("import");
            stage = 36;
            if (last.GetProperty("value").GetProperty("body").GetString() != "中文🙂\r\n下一行") return stage;

            stage = 25;
            var guard = new CloseGuard();
            Call("dirty", new { dirty = true });
            if (guard.Allow(bridge.Dirty, () => false) || !guard.Allow(bridge.Dirty, () => true)) return stage;
            Call("dirty", new { dirty = false });
            if (!guard.Allow(bridge.Dirty, () => false)) return stage;

            stage = 26;
            string prefs = Path.Combine(folder, "shortcuts.json");
            LocalFiles.AtomicWrite(prefs, """{"Selection":"F","Region":"X","Paused":true}"""u8.ToArray());
            if (Shortcuts.Load(prefs) != new Shortcuts("F", "X", true)) return stage;
            char active = '\0';
            using var slot = new HotkeySlot("D", key => key != 'F' && (active = key) == key, () => active = '\0');
            if (!slot.Bind("D", false) || slot.Bind("F", false) || active != 'D' ||
                !slot.Matches(('D' << 16) | 3)) return stage;
            if (!slot.Bind("D", true) || active != '\0') return stage;

            stage = 27;
            var area = new Rectangle(-1920, 0, 1920, 1080);
            var bounds = DesktopGeometry.Fit(area, 192, new Rectangle(400, 300, 2048, 1280));
            if (!area.Contains(bounds.Bounds) ||
                DesktopGeometry.Capture(new Point(-15, 100), new Point(-300, 25), area) != new Rectangle(-300, 25, 285, 75))
                return stage;
            string selected = SelectedText.Read([_ => "一个选区", _ => "另一个选区"], () => true);
            bridge.ShareText(selected);
            if (last.GetProperty("text").GetString() != selected) return stage;

            stage = 37;
            Call("dirty", new { dirty = true });
            Call("vaultDraft", new { name = "恢复.md", body = "仅内存" });
            if (!bridge.HasDraft || bridge.ExportDraft() || LocalFiles.ReadDocument(Document).Body != "中文🙂\r\n下一行")
                return stage;
            Call("dirty", new { dirty = false });
            if (bridge.HasDraft) return stage;
            Call("dirty", new { dirty = true });
            Call("vaultDraft", new { name = "CON.md", body = "导出草稿🙂" });
            bridge.Disconnect();
            bridge.HandleAsync("""{"id":199,"action":"dirty","payload":{"dirty":false}}""").GetAwaiter().GetResult();
            if (!bridge.Dirty || guard.Allow(bridge.Dirty, () => false) || !bridge.ExportDraft() ||
                exported != "_CON-草稿.md" || LocalFiles.ReadDocument(Document).Body != "导出草稿🙂") return stage;
            bridge.Dispose();
            if (bridge.HasDraft || bridge.ExportDraft()) return stage;
            return 0;
        }
        catch (Exception) { return stage; }
    }

    private int VerifyDpapi()
    {
        int stage = 40;
        try
        {
            string account = Guid.NewGuid().ToString("D"), sample = Guid.NewGuid().ToString("N");
            var service = new Endpoint("https://example.invalid/v1", "openai_chat");
            var store = new KeyStore(folder, new AccountProtection());
            store.Set(account, service, sample);
            stage = 41;
            if (store.ForRequest(account, service) != sample) return stage;
            stage = 42;
            try
            {
                store.ForRequest(account, new Endpoint("https://another.invalid/v1", "openai_chat"));
                return stage;
            }
            catch (UserError) { }
            stage = 43;
            store.Delete(account);
            return Directory.EnumerateFiles(folder).Any() ? stage : 0;
        }
        catch (Exception) { return stage; }
    }

    void IDesktop.Post(string json)
    {
        last = JsonSerializer.Deserialize<JsonElement>(json);
        if (last.TryGetProperty("chunk", out var chunk)) chunks.Append(chunk.GetString());
    }

    bool IDesktop.Export(string name, string body) { exported = name; LocalFiles.SaveDocument(Document, body); return true; }
    (string Name, string Body)? IDesktop.Import() => LocalFiles.ReadDocument(Document);
    void IDesktop.Copy(string text) => throw new NotSupportedException();
    string? IDesktop.PickImage() => throw new NotSupportedException();
}
