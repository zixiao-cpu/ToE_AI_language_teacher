using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

internal static partial class Program
{
    // A service may send [DONE] but leave its SSE connection open. Only cancel
    // can unblock the final read, so this catches a client waiting for EOF.
    private sealed class HeldOpenStream(byte[] bytes) : MemoryStream(bytes)
    {
        public override bool CanSeek => false;
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            int count = await base.ReadAsync(buffer[..Math.Min(7, buffer.Length)], token);
            if (count == 0) await Task.Delay(Timeout.Infinite, token);
            return count;
        }
    }

    // Newline-delimited messages replace WebView2's event transport in the contract test.
    // The real bridge and the shared TypeScript client run unchanged. No external calls.
    private static async Task TestDeviceAsync(KeyStore store)
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        var host = new TestDesktop
        {
            OnMessage = message => Console.WriteLine(message.GetRawText()),
            Imported = ("示例.md", "# 你好"),
            Image = "data:image/png;base64,AAAA"
        };
        var transport = new Transport
        {
            Handler = async (request, token) =>
            {
                Uri target = request.RequestUri!;
                string path = target.PathAndQuery;
                string body = request.Content == null ? "" : await request.Content.ReadAsStringAsync(token);
                if (!target.IsLoopback && request.Headers.Authorization?.Parameter != Secret &&
                    !request.Headers.Contains("x-api-key") && !request.Headers.Contains("x-goog-api-key"))
                    return new HttpResponseMessage(HttpStatusCode.Unauthorized);

                static HttpResponseMessage Reply(string content, int status = 200) => new((HttpStatusCode)status)
                {
                    Content = new StringContent(content, Encoding.UTF8,
                        content.StartsWith("data:", StringComparison.Ordinal) ? "text/event-stream" : "application/json")
                };

                return path switch
                {
                    "/v1/models" => Reply("""{"data":[{"id":"sample"}]}"""),
                    "/v1/usage" => Reply("""{"quota":10,"used":3,"remaining":7,"rpm":1}"""),
                    "/v1/chat/completions" when target.IsLoopback && body.Contains("muse-glimmer") =>
                        Reply("""{"error":{"message":"Error rendering prompt with jinja template"}}""", 422),
                    "/v1/completions" => Reply("""data: {"choices":[{"text":"回退","finish_reason":"stop"}]}"""),
                    "/v1/chat/completions" => new HttpResponseMessage(HttpStatusCode.OK)
                    {
                        Content = new StreamContent(new HeldOpenStream(Encoding.UTF8.GetBytes(
                            "data: {\"choices\":[{\"delta\":{\"content\":\"汉字🙂\"}}]}\n\ndata: [DONE]\n\n")))
                        {
                            Headers = { ContentType = new("text/event-stream") }
                        }
                    },
                    "/v1/messages" => Reply("""{"content":[{"type":"text","text":"Claude"}],"stop_reason":"end_turn"}"""),
                    "/v1/responses" => Reply("""{"output_text":"Responses","status":"completed"}"""),
                    "/v1beta/models/sample:streamGenerateContent?alt=sse" =>
                        Reply("""data: {"candidates":[{"content":{"parts":[{"text":"Gemini"}]},"finishReason":"STOP"}]}"""),
                    _ => new HttpResponseMessage(HttpStatusCode.NotFound)
                };
            }
        };
        using var bridge = new Bridge(host, store, new ModelClient(transport));
        bridge.ShareText("来自 Windows");
        Task current = Task.CompletedTask;
        while (await Console.In.ReadLineAsync() is { } line)
        {
            using var message = JsonDocument.Parse(line);
            if (message.RootElement.GetProperty("action").GetString() == "cancel")
                await bridge.HandleAsync(line);
            else
            {
                await current;
                current = bridge.HandleAsync(line);
            }
        }
        await current.WaitAsync(TimeSpan.FromSeconds(3));
    }
}
