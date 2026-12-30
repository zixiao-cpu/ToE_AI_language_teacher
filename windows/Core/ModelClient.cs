using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

internal sealed class ModelClient(HttpMessageHandler? handler = null) : IDisposable
{
    public const int MaxResponseBytes = 8 * 1024 * 1024;
    private static readonly TimeSpan LocalIdle = TimeSpan.FromSeconds(90);
    internal TimeProvider Clock { get; init; } = TimeProvider.System;

    private readonly HttpClient client = new(handler ?? CreateHandler())
    {
        // Per-request limits below also cover streaming after response headers.
        Timeout = Timeout.InfiniteTimeSpan
    };

    internal static SocketsHttpHandler CreateHandler() => new()
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        UseProxy = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate | DecompressionMethods.Brotli,
        ConnectTimeout = TimeSpan.FromSeconds(20),
        PooledConnectionLifetime = TimeSpan.FromMinutes(2),
        MaxResponseHeadersLength = 64
    };

    private static async Task<bool> IsTemplateErrorAsync(HttpRequestMessage request, HttpResponseMessage response,
        CancellationToken cancellationToken)
    {
        const int limit = 32 * 1024;
        if (request.Method != HttpMethod.Post || request.RequestUri is not { } uri ||
            uri.Host is not ("localhost" or "127.0.0.1" or "[::1]") ||
            !uri.AbsolutePath.EndsWith("/chat/completions", StringComparison.Ordinal) ||
            (int)response.StatusCode is not (400 or 422 or 500) ||
            response.Content.Headers.ContentLength is > limit) return false;

        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(2));
            await using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
            byte[] data = new byte[limit + 1];
            int size = await stream.ReadAtLeastAsync(data, data.Length, false, deadline.Token);
            if (size > limit) return false;
            using var document = JsonDocument.Parse(data.AsMemory(0, size));
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("error", out var error)) return false;
            if (error.ValueKind == JsonValueKind.Object && error.TryGetProperty("message", out var message))
                error = message;
            return error.ValueKind == JsonValueKind.String &&
                error.GetString()!.Trim().StartsWith("Error rendering prompt with jinja template", StringComparison.OrdinalIgnoreCase);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return false;
        }
        catch (Exception ex) when (ex is JsonException or System.IO.IOException or HttpRequestException)
        {
            return false;
        }
    }

    public async Task StreamAsync(HttpRequestMessage request, Endpoint endpoint, string? key,
        Action<int, string, bool> head, Action<string> chunk, CancellationToken user)
    {
        // Only Endpoint.Request's validated loopback generation routes qualify.
        bool local = endpoint.Local && request.Method == HttpMethod.Post;
        using var total = new CancellationTokenSource(TimeSpan.FromSeconds(local ? 600 : 180), Clock);
        using var idle = local ? new CancellationTokenSource(LocalIdle, Clock) : null;
        using var linked = idle == null
            ? CancellationTokenSource.CreateLinkedTokenSource(user, total.Token)
            : CancellationTokenSource.CreateLinkedTokenSource(user, total.Token, idle.Token);
        try
        {
            await ReceiveAsync(request, endpoint.Format, key, head, chunk, idle, linked.Token);
            linked.Token.ThrowIfCancellationRequested();
        }
        catch (Exception error) when (error is OperationCanceledException or IOException or HttpRequestException)
        {
            user.ThrowIfCancellationRequested();
            if (total.IsCancellationRequested)
                throw new UserError(local
                    ? "本机模型生成超过 600 秒，已停止。请缩短输入或改用较小的模型。"
                    : "请求超过 180 秒，已停止。请检查服务状态。");
            if (idle?.IsCancellationRequested == true)
                throw new UserError("本机模型连续 90 秒没有返回有效数据，已停止。请检查模型是否已加载或仍在运行。");
            if (error is OperationCanceledException || error.InnerException is TimeoutException)
                throw new UserError("连接模型服务超过 20 秒。请检查服务地址和运行状态。");
            throw;
        }
    }

    // A data field can span multiple socket reads. SSE comments, empty events
    // and keep-alives must not keep a stalled model alive indefinitely.
    private sealed class Progress(bool sse)
    {
        private int matched;
        public bool Received(ReadOnlySpan<char> text)
        {
            if (!sse) return !text.Trim().IsEmpty;
            const string field = "data:";
            bool changed = false;
            foreach (char c in text)
            {
                if (c is '\r' or '\n') matched = 0;
                else if (matched == field.Length) changed |= !char.IsWhiteSpace(c);
                else if (matched >= 0) matched = c == field[matched] ? matched + 1 : -1;
            }
            return changed;
        }
    }

    private async Task ReceiveAsync(HttpRequestMessage request, string format, string? key, Action<int, string, bool> head,
        Action<string> chunk, CancellationTokenSource? idle, CancellationToken cancellationToken)
    {
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        idle?.CancelAfter(LocalIdle);
        string? type = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
        string contentType = type is "text/event-stream" or "application/json" or "application/x-ndjson" or "text/plain"
            ? type : "application/octet-stream";
        bool templateError = !response.IsSuccessStatusCode &&
            await IsTemplateErrorAsync(request, response, cancellationToken);
        head((int)response.StatusCode, contentType, templateError);
        if (!response.IsSuccessStatusCode) return; // Never forward HTML, redirects or raw provider errors.

        const string tooLarge = "模型响应超过 8 MiB，请缩短输入或限制输出长度。";
        if (response.Content.Headers.ContentLength is > MaxResponseBytes) throw new UserError(tooLarge);

        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
        byte[] buffer = new byte[16384];
        var utf8 = new UTF8Encoding(false, true);
        var decoder = utf8.GetDecoder();
        char[] chars = new char[utf8.GetMaxCharCount(buffer.Length)];
        int total = 0, reads = 0;
        var progress = idle == null ? null : new Progress(contentType == "text/event-stream");
        var guard = string.IsNullOrEmpty(key) ? null : new ResponseGuard(key, format, contentType == "text/event-stream", chunk);
        while (true)
        {
            // Let the window process Stop/Close even if all reads complete synchronously.
            if (++reads % 16 == 0) await Task.Yield();
            cancellationToken.ThrowIfCancellationRequested();
            int count = await stream.ReadAsync(buffer, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            total += count;
            if (total > MaxResponseBytes) throw new UserError(tooLarge);
            int length = decoder.GetChars(buffer, 0, count, chars, 0, flush: count == 0);
            if (progress?.Received(chars.AsSpan(0, length)) == true) idle!.CancelAfter(LocalIdle);
            if (guard != null) guard.Push(chars.AsSpan(0, length), count == 0);
            else if (length > 0) chunk(new string(chars, 0, length));
            if (count == 0) return;
        }
    }

    public void Dispose() => client.Dispose();
}
