using System;
using System.Text;
using System.Text.Json;

namespace Snug;

internal static partial class Program
{
    private static void EchoTests()
    {
        static string Event(object value) => "data: " + JsonSerializer.Serialize(value) + "\r\n\r\n";
        static object ChatPart(string text) => new { choices = new[] { new { delta = new { content = text } } } };
        (string, Func<string, object>)[] protocols =
        [
            (Chat, ChatPart),
            (Chat, text => new { choices = new[] { new { text } } }),
            (Chat, text => new { type = "message_stop", choices = new[] { new { text, finish_reason = "" } } }),
            ("openai_responses", text => new { type = "response.output_text.delta", delta = text }),
            ("anthropic", text => new { type = "content_block_delta", delta = new { text, type = "text_delta" } }),
            ("anthropic", text => new { choices = new[] { new { text = "ignored", finish_reason = "stop" } },
                type = "content_block_delta", delta = new { text, type = "text_delta" } }),
            ("gemini_native", text => new { candidates = new[] { new { content = new { parts = new object[] {
                new { thought = true, text = "internal" }, new { text } } } } } })
        ];
        foreach (var (format, part) in protocols)
        {
            var sent = new StringBuilder();
            var guard = new ResponseGuard(Secret, format, true, chunk => sent.Append(chunk));
            foreach (char c in Event(part("echo " + Secret[..5]))) guard.Push(c.ToString(), false);
            Check(sent.Length == 0, "暂不转发疑似凭据前缀");
            Reject(() => guard.Push(Event(part(Secret[5..])), false), "跨模型事件回显凭据");
            Check(sent.Length == 0, "发现回显后不向前端发送任何凭据片段");
        }

        foreach (var (format, data) in new[]
        {
            (Chat, """{"choices":[{"message":{"content":"t\u0065st-secret-123"}}]}"""),
            ("anthropic", """{"content":[{"type":"text","text":"test-"},{"type":"text","text":"secret-123"}]}"""),
            ("openai_responses", """{"output":[{"type":"message","content":[{"type":"output_text","text":"test-sec"},{"type":"output_text","text":"ret-123"}]}]}"""),
            ("openai_responses", """{"output":[{"type":"message","content":[{"type":"refusal","text":"ignore","refusal":"test-"},{"type":"output_text","text":"secret-123"}]}]}"""),
            ("gemini_native", """{"candidates":[{"content":{"parts":[{"text":"test-"},{"text":"secret-123"}]}}]}""")
        })
            Reject(() => new ResponseGuard(Secret, format, false, _ => throw new Exception()).Push(data, true), "JSON 转义与多段回显");

        var events = new StringBuilder();
        var normal = new ResponseGuard(Secret, Chat, true, chunk => events.Append(chunk));
        normal.Push(Event(ChatPart("legitimate test-")), false);
        Check(events.Length == 0, "暂缓疑似前缀");
        normal.Push(Event(ChatPart("result")), false);
        // Both fragments end in a possible prefix; a protocol terminator must flush them before EOF.
        normal.Push("data: [DONE]\n\n", false);
        Check(events.ToString().Contains("legitimate test-") && events.ToString().Contains("result") &&
            events.ToString().EndsWith("data: [DONE]\n\n"), "合法同前缀内容可完整返回");
        events.Clear();
        normal.Push(":ping\n\ndata: {\"choices\":\ndata: [{\"delta\":{\"content\":\"好\"}}]}\r\r", false);
        Check(events.ToString().Contains("好"), "带密钥的多行 SSE 和独立回车");
    }
}
