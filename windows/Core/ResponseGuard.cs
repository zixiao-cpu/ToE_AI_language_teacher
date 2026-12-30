using System;
using System.Text;
using System.Text.Json;

namespace Snug;

// Stored keys are unavailable to the TypeScript decoder. A provider can echo a
// key across independent JSON strings, not just across TCP reads. Keep any SSE
// events that could end in a partial key on the native side until disambiguated.
internal sealed class ResponseGuard(string key, string format, bool streaming, Action<string> send)
{
    private const string Reflected = "服务回复疑似包含密钥，已停止显示。请检查渠道。";
    private readonly StringBuilder line = new(), data = new(), held = new();
    private bool afterCR;
    private string prefix = "";

    public void Push(ReadOnlySpan<char> text, bool final)
    {
        if (!streaming)
        {
            data.Append(text);
            if (final) Event(true);
            return;
        }
        foreach (char c in text)
        {
            bool skip = afterCR && c == '\n';
            afterCR = c == '\r';
            if (skip) continue;
            if (c is '\r' or '\n') EndLine();
            else line.Append(c);
        }
        if (final)
        {
            if (line.Length > 0) EndLine();
            Event(true);
        }
    }

    private void EndLine()
    {
        if (line.Length == 0) { Event(false); return; }
        string field = line.ToString();
        line.Clear();
        if (field == "data") data.Append('\n');
        if (!field.StartsWith("data:", StringComparison.Ordinal)) return;
        int offset = field.Length > 5 && field[5] == ' ' ? 6 : 5;
        data.Append(field.AsSpan(offset)).Append('\n');
    }

    private void Event(bool final)
    {
        string raw = data.ToString().TrimStart('\uFEFF').Trim();
        data.Clear();
        bool done = final || format == "openai_chat" && raw == "[DONE]";
        if (raw.Length > 0)
        {
            if (raw != "[DONE]")
            {
                try
                {
                    using var document = JsonDocument.Parse(raw);
                    var root = document.RootElement;
                    CheckStrings(root);
                    string text = prefix + DisplayedText(root);
                    Check(text);
                    prefix = "";
                    if (key.Length >= 6)
                    {
                        int start = Math.Max(0, text.Length - key.Length + 1);
                        int index = text.IndexOf(key[0], start);
                        while (index >= 0 && !key.AsSpan().StartsWith(text.AsSpan(index)))
                            index = text.IndexOf(key[0], index + 1);
                        if (index >= 0) prefix = text[index..];
                    }
                    done |= format switch
                    {
                        "openai_chat" => StringAt(First(Property(root, "choices")), "finish_reason") is { Length: > 0 },
                        "openai_responses" => StringAt(root, "type") == "response.completed",
                        "anthropic" => StringAt(root, "type") == "message_stop",
                        "gemini_native" => StringAt(First(Property(root, "candidates")), "finishReason") is { Length: > 0 },
                        _ => false
                    };
                }
                catch (Exception error) when (error is JsonException or InvalidOperationException)
                {
                    throw new UserError("模型服务未返回有效的 JSON，请检查 API 地址和协议。");
                }
            }
            if (streaming) held.Append("data: ").Append(raw.Replace("\n", "\ndata: ")).Append("\n\n");
            else held.Append(raw);
        }
        if (held.Length > 0 && (done || prefix.Length == 0))
        {
            send(held.ToString());
            held.Clear();
            prefix = "";
        }
    }

    private void Check(string? text)
    {
        if (text == key || key.Length >= 6 && text?.Contains(key, StringComparison.Ordinal) == true)
            throw new UserError(Reflected);
    }

    private void CheckStrings(JsonElement value)
    {
        if (value.ValueKind == JsonValueKind.String) Check(value.GetString());
        if (value.ValueKind == JsonValueKind.Array)
            foreach (var item in value.EnumerateArray()) CheckStrings(item);
        if (value.ValueKind == JsonValueKind.Object)
            foreach (var pair in value.EnumerateObject())
            {
                if (key.Length >= 6) Check(pair.Name);
                CheckStrings(pair.Value);
            }
    }

    private static JsonElement Property(JsonElement value, string name) =>
        value.ValueKind == JsonValueKind.Object && value.TryGetProperty(name, out var part) ? part : default;
    private static JsonElement First(JsonElement value) =>
        value.ValueKind == JsonValueKind.Array && value.GetArrayLength() > 0 ? value[0] : default;
    private static string? StringAt(JsonElement value, string name) =>
        Property(value, name) is { ValueKind: JsonValueKind.String } part ? part.GetString() : null;

    // Match the text fields rendered by src/portable/stream.ts for each protocol.
    private string? DisplayedText(JsonElement root)
    {
        if (format == "openai_chat")
        {
            var choice = First(Property(root, "choices"));
            return StringAt(Property(choice, "delta"), "content") ?? StringAt(Property(choice, "message"), "content")
                ?? StringAt(choice, "text");
        }
        string? type = StringAt(root, "type");
        var text = new StringBuilder();
        if (format == "gemini_native")
        {
            var parts = Property(Property(First(Property(root, "candidates")), "content"), "parts");
            if (parts.ValueKind == JsonValueKind.Array)
                foreach (var part in parts.EnumerateArray())
                    if (Property(part, "thought").ValueKind != JsonValueKind.True) text.Append(StringAt(part, "text"));
            return text.ToString();
        }
        if (format == "anthropic")
        {
            var delta = Property(root, "delta");
            if (streaming)
            {
                if (type == "content_block_delta" && StringAt(delta, "type") == "text_delta") return StringAt(delta, "text");
                if (type == "content_block_start" && StringAt(Property(root, "content_block"), "type") == "text")
                    return StringAt(Property(root, "content_block"), "text");
                return null;
            }
            var content = Property(root, "content");
            if (content.ValueKind == JsonValueKind.Array)
                foreach (var part in content.EnumerateArray())
                    if (StringAt(part, "type") == "text") text.Append(StringAt(part, "text"));
            return text.ToString();
        }
        if (type is "response.output_text.delta" or "response.refusal.delta") return StringAt(root, "delta");
        if (streaming && type != "response.completed") return null;
        var output = Property(root, "response");
        if (output.ValueKind != JsonValueKind.Object) output = root;
        var messages = Property(output, "output");
        if (messages.ValueKind == JsonValueKind.Array)
            foreach (var message in messages.EnumerateArray())
                if (StringAt(message, "type") == "message" &&
                    Property(message, "content") is { ValueKind: JsonValueKind.Array } items)
                    foreach (var item in items.EnumerateArray())
                    {
                        if (StringAt(item, "type") == "output_text") text.Append(StringAt(item, "text"));
                        if (StringAt(item, "type") == "refusal") text.Append(StringAt(item, "refusal"));
                    }
        return text.ToString();
    }
}
