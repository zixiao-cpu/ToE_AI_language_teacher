using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

// This host deliberately does not reference the production project or recompile
// its Core files. It executes the assembly extracted from the supplied release.
internal static class Program
{
    public static int Main(string[] args)
    {
        if (args is not [string path, string endpoint] ||
            !Uri.TryCreate(endpoint, UriKind.Absolute, out var test) || test.Host != "127.0.0.1")
            throw new ArgumentException("请使用 node windows/tests/packaged.mjs 启动。");
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        using var file = File.OpenRead(path);
        string digest = Convert.ToHexString(SHA256.HashData(file));
        if (!File.ReadAllText(path + ".sha256").StartsWith(digest + "  ", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("ZIP 的 SHA-256 不一致。");
        file.Position = 0;
        using var archive = new ZipArchive(file);
        using var exe = archive.GetEntry("toe-AI.exe")!.Open();
        using var bytes = new MemoryStream();
        exe.CopyTo(bytes);
        var app = Assembly.Load(Bundle.Read(bytes, "toe-AI.dll"));
        if (app.GetName().Version >= new Version(0, 6, 1))
        {
            int core = (int)app.EntryPoint!.Invoke(null, [new[] { "--self-test-core" }])!;
            if (core != 0) throw new InvalidOperationException($"核心自检失败，退出码 {core}。");
            int rejected = (int)app.EntryPoint.Invoke(null, [new[] { "--self-test-core", "unexpected" }])!;
            if (rejected != 64) throw new InvalidOperationException("诊断参数校验失败。");
        }
        var dir = Directory.CreateTempSubdirectory("snug-packaged-");
        try
        {
            using var host = new ProductionHost(app, dir.FullName, test);
            new Pump().Run(host.Run);
        }
        finally { dir.Delete(true); }
        return 0;
    }
}

// Match the Windows UI's single-threaded synchronization context. In particular,
// receiving a cancel message must remain possible while a response is streaming.
internal sealed class Pump : SynchronizationContext
{
    private readonly BlockingCollection<Action> jobs = new();
    public override void Post(SendOrPostCallback action, object? state) => jobs.Add(() => action(state));
    public void Run(Func<Task> entry)
    {
        SetSynchronizationContext(this);
        Task work = entry();
        while (!work.IsCompleted) jobs.Take()();
        work.GetAwaiter().GetResult();
    }
}

internal class Proxy : DispatchProxy
{
    private Func<string, object?[], object?> callback = null!;
    public static object For(Type contract, Func<string, object?[], object?> handler)
    {
        object client = Create(contract, typeof(Proxy));
        ((Proxy)client).callback = handler;
        return client;
    }
    protected override object? Invoke(MethodInfo? method, object?[]? args) => callback(method!.Name, args ?? []);
}

internal sealed class LoopbackOnly(HttpMessageHandler inner, Uri server) : DelegatingHandler(inner)
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        if (request.RequestUri is not { } uri || uri.Host != server.Host || uri.Port != server.Port ||
            uri.Scheme != "http") throw new InvalidDataException("测试只允许连接自己的本机模拟服务。");
        return base.SendAsync(request, token);
    }
}

internal sealed class ProductionHost : IDisposable
{
    private readonly Assembly app;
    private readonly Type files, bridgeType, siteType;
    private readonly object bridge, site;
    private readonly string input, output, picture;
    private readonly Dictionary<Guid, (byte[] Plain, byte[] Entropy)> protectedKeys = [];
    private string? copied, exportedName;
    private Type Contract(string type) => app.GetType("Snug." + type, true)!;

    public ProductionHost(Assembly assembly, string directory, Uri server)
    {
        app = assembly;
        files = Contract("LocalFiles");
        bridgeType = Contract("Bridge");
        siteType = Contract("EmbeddedSite");
        site = Activator.CreateInstance(siteType, app)!;
        var desktop = Proxy.For(Contract("IDesktop"), DesktopCall);
        var protection = Proxy.For(Contract("IKeyProtection"), VaultCall);
        var keys = Activator.CreateInstance(Contract("KeyStore"), Path.Combine(directory, "keys"), protection)!;
        var client = Contract("ModelClient");
        var handler = (HttpMessageHandler)client.GetMethod("CreateHandler",
            BindingFlags.Static | BindingFlags.NonPublic)!.Invoke(null, null)!;
        var models = Activator.CreateInstance(client, new LoopbackOnly(handler, server))!;
        bridge = Activator.CreateInstance(bridgeType, desktop, keys, models)!;
        input = Path.Combine(directory, "导入.md");
        output = Path.Combine(directory, "导出.md");
        picture = Path.Combine(directory, "选图.png");
        File.WriteAllText(input, "# 导入内容\n\n中文🙂", new UTF8Encoding(true));
        string logo = app.GetManifestResourceNames().Single(n =>
            n.Replace('\\', '/').StartsWith("web/assets/logo-", StringComparison.Ordinal) && n.EndsWith(".png"));
        using var logoStream = app.GetManifestResourceStream(logo)!;
        using var sample = File.Create(picture);
        logoStream.CopyTo(sample);
    }

    private static void Write(object message) => Console.WriteLine(JsonSerializer.Serialize(message));

    // No user profile, clipboard or OS credentials. The Windows-only application
    // self-test exercises actual DPAPI in its own temporary profile.
    private object VaultCall(string method, object?[] args)
    {
        byte[] value = (byte[])args[0]!, entropy = (byte[])args[1]!;
        if (method == "Protect")
        {
            var id = Guid.NewGuid();
            protectedKeys.Add(id, ((byte[])value.Clone(), entropy));
            return id.ToByteArray();
        }
        if (method != "Unprotect" || !protectedKeys.TryGetValue(new Guid(value), out var entry) ||
            !entry.Entropy.AsSpan().SequenceEqual(entropy)) throw new CryptographicException();
        return (byte[])entry.Plain.Clone();
    }

    private object? DesktopCall(string method, object?[] args)
    {
        switch (method)
        {
            case "Post": Write(new { op = "message", json = (string)args[0]! }); return null;
            case "Copy": copied = (string)args[0]!; return null;
            case "Import": return files.GetMethod("ReadDocument")!.Invoke(null, [input]);
            case "Export":
                files.GetMethod("SaveDocument")!.Invoke(null, [output, args[1]]);
                exportedName = (string)args[0]!;
                return true;
            case "PickImage":
                var data = files.GetMethod("ReadBounded")!.Invoke(null, [picture, 12 * 1024 * 1024]);
                return files.GetMethod("ImageData")!.Invoke(null, [data]);
            default: throw new InvalidOperationException(method);
        }
    }

    private bool Trusted(string source) => (bool)siteType.GetMethod("Trusted")!.Invoke(null, [source])!;

    private void InspectResources()
    {
        string home = (string)siteType.GetField("Home")!.GetRawConstantValue()!;
        string headers = (string)siteType.GetField("Headers")!.GetRawConstantValue()!;
        var open = siteType.GetMethod("Open")!;
        var entries = new Dictionary<string, object>();
        foreach (string resource in app.GetManifestResourceNames())
        {
            string name = resource.Replace('\\', '/');
            if (!name.StartsWith("web/", StringComparison.Ordinal) || name.StartsWith("web/licenses/")) continue;
            string url = name == "web/index.html" ? home : home + name[4..];
            var file = ((Stream Stream, string Type))open.Invoke(site, ["GET", url])!;
            using var inputStream = file.Stream;
            using var buffer = new MemoryStream();
            inputStream.CopyTo(buffer);
            entries.Add(url, new { mime = file.Type, bytes = buffer.ToArray() });
        }
        if (!Trusted(home) || Trusted(home + "other") || Trusted("https://example.invalid/") ||
            open.Invoke(site, ["GET", "https://example.invalid/"]) != null ||
            open.Invoke(site, ["GET", home + "../index.html"]) != null || open.Invoke(site, ["POST", home]) != null)
            throw new InvalidOperationException("工作台来源或资源过滤失败。");
        Write(new
        {
            op = "start",
            version = app.GetName().Version!.ToString(3),
            arch = RuntimeInformation.ProcessArchitecture.ToString(),
            home,
            headers,
            entries
        });
    }

    public async Task Run()
    {
        InspectResources();
        List<Task> active = [];
        while (await Task.Run(Console.ReadLine) is { } line)
        {
            using var document = JsonDocument.Parse(line);
            var command = document.RootElement;
            switch (command.GetProperty("op").GetString())
            {
                case "message":
                    if (!Trusted(command.GetProperty("source").GetString()!)) break;
                    string json = command.GetProperty("json").GetString()!;
                    active.RemoveAll(task => task.IsCompletedSuccessfully);
                    active.Add((Task)bridgeType.GetMethod("HandleAsync")!.Invoke(bridge, [json])!);
                    break;
                case "share":
                    bridgeType.GetMethod("ShareText")!.Invoke(bridge, [command.GetProperty("text").GetString()]);
                    break;
                case "image":
                    bridgeType.GetMethod("ShareImage")!.Invoke(bridge, [DesktopCall("PickImage", [])]);
                    break;
                case "capture":
                    // Replay only the fixed, synthetic output of the hotkey probe.
                    using (var png = typeof(ProductionHost).Assembly.GetManifestResourceStream("Snug.Hotkeys.Capture.png")!)
                    {
                        var bytes = new byte[checked((int)png.Length)];
                        png.ReadExactly(bytes);
                        var frame = files.GetMethod("ImageData")!.Invoke(null, [bytes]);
                        bridgeType.GetMethod("ShareImage")!.Invoke(bridge, [frame]);
                    }
                    break;
                case "disconnect":
                    bridgeType.GetMethod("Disconnect")!.Invoke(bridge, null);
                    break;
                case "recover":
                    if (!(bool)bridgeType.GetMethod("ExportDraft")!.Invoke(bridge, null)!)
                        throw new InvalidOperationException("没有应急导出草稿。");
                    break;
                case "state":
                    Write(new
                    {
                        op = "state",
                        dirty = (bool)bridgeType.GetProperty("Dirty")!.GetValue(bridge)!,
                        ready = (bool)bridgeType.GetProperty("Ready")!.GetValue(bridge)!,
                        hasDraft = bridgeType.GetProperty("HasDraft")?.GetValue(bridge),
                        disconnected = bridgeType.GetProperty("Disconnected")?.GetValue(bridge),
                        active = active.Count(t => !t.IsCompleted),
                        exportedName,
                        exported = File.Exists(output) ? File.ReadAllText(output) : null,
                        copied
                    });
                    break;
                default: throw new InvalidOperationException("未知测试命令。");
            }
        }
        await Task.WhenAll(active).WaitAsync(TimeSpan.FromSeconds(5));
    }

    public void Dispose() => ((IDisposable)bridge).Dispose();
}
