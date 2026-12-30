using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

// A reference table, not cryptography. Real DPAPI is exercised by toe-AI.exe --self-test.
internal sealed class TestProtection : IKeyProtection
{
    private readonly Dictionary<Guid, (byte[] Plain, byte[] Entropy)> records = [];
    public byte[] Protect(byte[] plain, byte[] entropy)
    {
        var id = Guid.NewGuid();
        records[id] = ((byte[])plain.Clone(), entropy);
        return id.ToByteArray();
    }

    public byte[] Unprotect(byte[] encrypted, byte[] entropy)
    {
        if (encrypted.Length != 16 || !records.TryGetValue(new Guid(encrypted), out var pair) ||
            !entropy.AsSpan().SequenceEqual(pair.Entropy)) throw new CryptographicException();
        return (byte[])pair.Plain.Clone();
    }
}

internal sealed class TestDesktop : IDesktop
{
    public List<JsonElement> Messages { get; } = [];
    public JsonElement Last => Messages[^1];
    public string? Copied;
    public (string Name, string Body)? Exported;
    public (string Name, string Body)? Imported;
    public string? Image;
    public Action<JsonElement>? OnMessage;

    public void Post(string json)
    {
        Messages.Add(JsonSerializer.Deserialize<JsonElement>(json));
        OnMessage?.Invoke(Last);
    }
    public void Copy(string text) => Copied = text;
    public bool Export(string name, string body) { Exported = (name, body); return false; }
    public (string Name, string Body)? Import() => Imported;
    public string? PickImage() => Image;
}

internal sealed class Transport : HttpMessageHandler
{
    public Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> Handler { get; set; } =
        (_, _) => throw new InvalidOperationException("Unexpected request");

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) =>
        Handler(request, token);

    public void Reply(byte[] bytes, int code = 200, string type = "application/json", int chunk = 0)
    {
        Handler = (_, _) =>
        {
            HttpContent content = chunk == 0 ? new ByteArrayContent(bytes) : new StreamContent(new Fragmented(bytes, chunk));
            content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(type);
            return Task.FromResult(new HttpResponseMessage((HttpStatusCode)code) { Content = content });
        };
    }

    public void Reply(string text, int code = 200, string type = "application/json", int chunk = 0) =>
        Reply(Encoding.UTF8.GetBytes(text), code, type, chunk);

    private sealed class Fragmented(byte[] data, int size) : MemoryStream(data)
    {
        public override bool CanSeek => false;
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default) =>
            base.ReadAsync(buffer[..Math.Min(size, buffer.Length)], token);
    }
}
