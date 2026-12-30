using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

internal interface IDesktop
{
    void Post(string json);
    void Copy(string text);
    bool Export(string name, string body);
    (string Name, string Body)? Import();
    string? PickImage();
}

// All entry points and continuations run on the WebView's UI thread.
// No command exposes a key, arbitrary path, script, shell, or unbound credential.
internal sealed class Bridge(IDesktop desktop, KeyStore keys, ModelClient models) : IDisposable
{
    private readonly Dictionary<long, CancellationTokenSource> active = [];
    private object? pending;
    private (string Name, string Body)? draft;
    public bool Dirty { get; private set; }
    public bool Ready { get; private set; }
    public bool Disconnected { get; private set; }
    public bool HasDraft => draft.HasValue;

    private void Send(object message)
    {
        if (!Disconnected) desktop.Post(JsonSerializer.Serialize(message));
    }

    public void ShareText(string text) => Share(new { type = "text", text });
    public void ShareImage(string image) => Share(new { type = "image", image });

    private void Share(object message)
    {
        if (Disconnected) return;
        if (Ready) Send(message);
        else pending = message; // Keep at most one user-initiated share while starting.
    }

    public async Task HandleAsync(string json)
    {
        if (Disconnected) return;
        long id = 0;
        string? action = null;
        try
        {
            using var document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 8 });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("id", out var identifier) ||
                !identifier.TryGetInt64(out id) || id is < 1 or > 9007199254740991) return;
            action = Text(root, "action");
            if (action == "cancel")
            {
                if (active.TryGetValue(id, out var cancel)) cancel.Cancel();
                return;
            }
            if (active.ContainsKey(id)) return;
            if (!root.TryGetProperty("payload", out var data) || data.ValueKind != JsonValueKind.Object)
                throw new UserError("设备请求格式无效。");

            object? value = true;
            switch (action)
            {
                case "info":
                    value = new
                    {
                        platform = "windows",
                        capabilities = new[] { "request", "cancel", "keySet", "keyDelete", "copy",
                            "export", "import", "pickImage", "dirty", "vaultDraft", "ready" }
                    };
                    break;
                case "ready":
                    Ready = true;
                    break;
                case "dirty":
                    Dirty = data.GetProperty("dirty").GetBoolean();
                    if (!Dirty) draft = null;
                    break;
                case "vaultDraft":
                    if (!Dirty) throw new UserError("请先进入文档编辑状态。");
                    string body = Text(data, "body");
                    LocalFiles.CheckDocument(body);
                    draft = (LocalFiles.SuggestedName(Text(data, "name")), body);
                    break;
                case "copy":
                    string text = Text(data, "text");
                    if (text.Contains('\0') || text.Length is 0 or > ModelClient.MaxResponseBytes)
                        throw new UserError("没有可复制的文本，或内容过长。");
                    desktop.Copy(text);
                    break;
                case "import":
                    var imported = desktop.Import();
                    value = imported is { } doc ? new { name = doc.Name, body = doc.Body } : null;
                    break;
                case "export":
                    value = desktop.Export(LocalFiles.SuggestedName(Text(data, "name")), Text(data, "body"));
                    break;
                case "pickImage":
                    value = desktop.PickImage();
                    break;
                case "keySet":
                    keys.Set(Text(data, "account"), Target(data), Text(data, "key"));
                    break;
                case "keyDelete":
                    keys.Delete(Text(data, "account"));
                    break;
                case "request":
                    await RequestAsync(id, data);
                    break;
                default:
                    throw new UserError("此设备未提供该操作。");
            }
            Send(new { id, value });
            if (action == "ready" && pending is { } message)
            {
                pending = null;
                Send(message);
            }
        }
        catch (Exception error)
        {
            if (id <= 0) return;
            string message = error switch
            {
                UserError known => known.Message,
                OperationCanceledException => "请求已取消。",
                DecoderFallbackException => "模型返回了无效的 UTF-8 文本。",
                HttpRequestException => "无法连接模型服务，请核对地址、服务状态及证书。",
                IOException when action == "request" => "读取模型响应中断，请重试。",
                CryptographicException => "Windows 无法保护此密钥，请检查当前账户。",
                JsonException or InvalidOperationException or KeyNotFoundException => "设备请求格式无效。",
                _ when action is "keySet" or "keyDelete" => "无法保存或删除密钥，请检查账户及存储空间。",
                _ when action is "export" or "import" or "pickImage" => "文件操作未完成，请检查文件权限及空间。",
                _ when action == "copy" => "剪贴板暂时不可用，请重试。",
                _ => "设备操作未完成，请稍后重试。"
            };
            Send(new { id, error = message });
        }
    }

    private async Task RequestAsync(long id, JsonElement data)
    {
        if (active.Count >= 8) throw new UserError("同时进行的请求过多，请等待已有请求完成。");
        var endpoint = Target(data);
        string? key = Optional(data, "key"), account = Optional(data, "account");
        if (!string.IsNullOrEmpty(account))
        {
            if (!string.IsNullOrEmpty(key)) throw new UserError("请仅使用一种密钥来源。");
            key = keys.ForRequest(account, endpoint);
        }
        using var request = endpoint.Request(Text(data, "path"), Text(data, "method"), Optional(data, "body"), key);
        using var cancel = new CancellationTokenSource();
        active.Add(id, cancel);
        try
        {
            await models.StreamAsync(request, endpoint, key,
                (status, contentType, templateError) =>
                {
                    if (templateError) Send(new { id, head = new { status, contentType, templateError } });
                    else Send(new { id, head = new { status, contentType } });
                },
                chunk => Send(new { id, chunk }), cancel.Token);
            cancel.Token.ThrowIfCancellationRequested();
        }
        finally
        {
            active.Remove(id);
        }
    }

    private static Endpoint Target(JsonElement data) => new(Text(data, "baseURL"), Text(data, "format"));
    private static string? Optional(JsonElement data, string name) =>
        data.TryGetProperty(name, out var entry) ? entry.GetString() : null;
    private static string Text(JsonElement data, string name) =>
        Optional(data, name) ?? throw new UserError("设备请求缺少必要参数。");

    // Stop accepting queued renderer messages as soon as the process fails.
    // Only the native recovery button can offer this copy to the file picker.
    public void Disconnect()
    {
        if (Disconnected) return;
        Disconnected = true;
        pending = null;
        foreach (var cancel in new List<CancellationTokenSource>(active.Values)) cancel.Cancel();
        models.Dispose();
    }

    public bool ExportDraft() => Disconnected && draft is { } copy &&
        desktop.Export(copy.Name[..^3] + "-草稿.md", copy.Body);

    public void Dispose()
    {
        draft = null;
        Dirty = false;
        Disconnect();
    }
}
