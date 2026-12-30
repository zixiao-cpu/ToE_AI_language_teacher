using System;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Snug;

// Only these messages, never an exception or response body, cross the bridge.
internal sealed class UserError(string message) : Exception(message);

internal readonly record struct Endpoint
{
    public string BaseURL { get; }
    public string Format { get; }
    public bool Local { get; }

    private const string InvalidUrl = "模型地址无效。请使用 HTTPS 地址，或通过本机回环地址连接本地模型。";
    private const string InvalidPath = "模型接口路径无效，请核对渠道配置。";

    public Endpoint(string baseURL, string format)
    {
        if (format is not ("openai_chat" or "openai_responses" or "anthropic" or "gemini_native"))
            throw new UserError("请选择支持的模型协议。");

        if (baseURL.Length is < 1 or > 2048 || HasUnsafeCharacters(baseURL) ||
            baseURL.IndexOfAny(['?', '#', '@', ',']) >= 0 || baseURL.EndsWith('/') ||
            !Uri.TryCreate(baseURL, UriKind.Absolute, out var uri) || uri.Port is < 1 or > 65535 ||
            uri.Scheme is not ("http" or "https") || !baseURL.StartsWith(uri.Scheme + "://", StringComparison.Ordinal) ||
            !string.IsNullOrEmpty(uri.UserInfo))
            throw new UserError(InvalidUrl);

        // Require a literal host. Uri alone treats shortened and octal IPv4 as localhost.
        string authority = baseURL[(uri.Scheme.Length + 3)..].Split('/')[0];
        Local = uri.Host is "localhost" or "127.0.0.1" or "[::1]";
        if (authority.Contains('%') || (Local && format != "openai_chat") ||
            !string.Equals(authority, uri.Authority, StringComparison.OrdinalIgnoreCase) ||
            (!Local && (uri.Scheme != "https" || !(uri.Host.Contains('.') || uri.Host.Contains(':')))))
            throw new UserError(InvalidUrl);

        if (!ValidSegments(baseURL[(uri.Scheme.Length + 3 + authority.Length)..]))
            throw new UserError(InvalidUrl);

        BaseURL = baseURL;
        Format = format;
    }

    private static bool HasUnsafeCharacters(string value) =>
        value.Any(c => char.IsControl(c) || char.IsWhiteSpace(c) || c == '\\');

    private static bool ValidSegments(string path)
    {
        if (path.Contains("//", StringComparison.Ordinal)) return false;
        foreach (string segment in path.Split('/'))
        {
            string text = Uri.UnescapeDataString(segment);
            if (text is "." or ".." || HasUnsafeCharacters(text) ||
                text.IndexOfAny(['/', '%', '?', '#']) >= 0) return false;
        }
        return true;
    }

    public string CheckKey(string key)
    {
        if (key.Length is < 1 or > 4096 || key.Any(c => c < '!' || c > '~'))
            throw new UserError("密钥格式无效，请移除空格、换行等额外字符。");
        if (key.Length >= 6 && Uri.UnescapeDataString(BaseURL).Contains(key, StringComparison.Ordinal))
            throw new UserError("请移除模型地址中的密钥。");
        return key;
    }

    private bool Permitted(string method, string path) => method switch
    {
        "GET" => path is "/models" or "/usage" ||
            Regex.IsMatch(path, @"^/models\?(?:after_id|pageToken)=(?:[a-zA-Z0-9_.!~*'()-]|%[a-fA-F0-9]{2})+$"),
        "POST" => Format switch
        {
            "openai_chat" => path == "/chat/completions" || (Local && path == "/completions"),
            "openai_responses" => path == "/responses",
            "anthropic" => path == "/messages",
            "gemini_native" => Regex.IsMatch(path,
                @"^/models/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}:(?:streamGenerateContent\?alt=sse|generateContent)$"),
            _ => false
        },
        _ => false
    };

    private static bool HasImage(JsonElement value)
    {
        if (value.ValueKind == JsonValueKind.Object)
        {
            foreach (var entry in value.EnumerateObject())
                if (entry.Name is "image_url" or "inlineData" or "inline_data" ||
                    entry.Name == "type" && entry.Value.ValueKind == JsonValueKind.String &&
                    entry.Value.GetString() is "image" or "input_image" || HasImage(entry.Value)) return true;
        }
        if (value.ValueKind == JsonValueKind.Array)
            foreach (var item in value.EnumerateArray()) if (HasImage(item)) return true;
        return false;
    }

    public HttpRequestMessage Request(string path, string method, string? body, string? key)
    {
        if (path.Length is < 2 or > 8192 || path[0] != '/' || path.Contains('#') ||
            HasUnsafeCharacters(path) || !Permitted(method, path) || !ValidSegments(path.Split('?')[0]) ||
            !Uri.TryCreate(BaseURL + path, UriKind.Absolute, out var target) ||
            !target.AbsoluteUri.StartsWith(BaseURL + "/", StringComparison.Ordinal))
            throw new UserError(InvalidPath);

        if (method is not ("GET" or "POST") || (method == "GET" && body != null) ||
            (method == "POST" && string.IsNullOrWhiteSpace(body)))
            throw new UserError("模型请求格式无效。");

        if (body != null)
        {
            if (Encoding.UTF8.GetByteCount(body) > 24 * 1024 * 1024)
                throw new UserError("请求内容过大，请缩小图片或精简输入。");
            using var document = JsonDocument.Parse(body);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
                throw new UserError("模型请求必须是 JSON 对象。");
            if (!Local && HasImage(document.RootElement))
                throw new UserError("图片仅可发送给本机模型。");
        }

        if (!string.IsNullOrEmpty(key)) CheckKey(key);
        var request = new HttpRequestMessage(method == "POST" ? HttpMethod.Post : HttpMethod.Get, target);
        if (body != null) request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        if (method == "POST") request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        if (Format == "anthropic") request.Headers.Add("anthropic-version", "2023-06-01");
        if (!string.IsNullOrEmpty(key))
        {
            if (Format == "anthropic") request.Headers.Add("x-api-key", key);
            else if (Format == "gemini_native") request.Headers.Add("x-goog-api-key", key);
            else request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        }
        return request;
    }
}
