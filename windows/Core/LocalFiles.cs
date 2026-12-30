using System;
using System.IO;
using System.Linq;
using System.Text;

namespace Snug;

internal static class LocalFiles
{
    public const int MaxImageBytes = 12 * 1024 * 1024;
    public const int MaxDocumentBytes = 2 * 1024 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);

    public static byte[] ReadBounded(string path, int limit)
    {
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
            throw new UserError("请选择普通文件。");
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (file.Length > limit) throw new UserError($"文件过大，请选择不超过 {limit / 1024 / 1024} MiB 的文件。");
        byte[] bytes = new byte[(int)file.Length];
        file.ReadExactly(bytes);
        return bytes;
    }

    public static void AtomicWrite(string path, byte[] bytes)
    {
        string folder = Path.GetDirectoryName(Path.GetFullPath(path))!;
        string temporary = Path.Combine(folder, $".snug-{Guid.NewGuid():N}.tmp");
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes);
                stream.Flush(true);
            }
            if (File.Exists(path))
            {
                if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                    throw new UserError("请选择普通文件。");
                File.Replace(temporary, path, null);
            }
            else File.Move(temporary, path);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    // The bridge supplies a display name only. Dialogs own every actual file path.
    public static string SuggestedName(string name)
    {
        if (name.EndsWith(".md", StringComparison.OrdinalIgnoreCase)) name = name[..^3];
        else if (name.EndsWith(".markdown", StringComparison.OrdinalIgnoreCase)) name = name[..^9];
        int length = Math.Min(96, name.Length);
        if (length > 0 && char.IsHighSurrogate(name[length - 1])) length--;
        string safe = new(name.Take(length).Select(c =>
            "<>:\"/\\|?*".Contains(c) || char.IsControl(c) ? '_' : c).ToArray());
        safe = safe.Trim(' ', '.');
        if (safe.Length == 0) return "toe-AI.md";
        string prefix = safe.Split('.')[0].TrimEnd().ToUpperInvariant();
        if (prefix is "CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$" ||
            (prefix.Length == 4 && prefix[..3] is "COM" or "LPT" && "0123456789¹²³".Contains(prefix[3])))
            safe = "_" + safe;
        return safe + ".md";
    }

    private static void CheckDocumentPath(string path)
    {
        if (Path.GetExtension(path).ToLowerInvariant() is not (".md" or ".markdown"))
            throw new UserError("请选择扩展名为 .md 或 .markdown 的文件。");
    }

    public static (string Name, string Body) ReadDocument(string path)
    {
        CheckDocumentPath(path);
        byte[] bytes = ReadBounded(path, MaxDocumentBytes);
        string body;
        try { body = Utf8.GetString(bytes); }
        catch (DecoderFallbackException) { throw new UserError("请用 UTF-8 编码保存文档后再导入。"); }
        if (body.StartsWith('\uFEFF')) body = body[1..];
        if (body.Contains('\0')) throw new UserError("请选择 UTF-8 文本文档。");
        return (Path.GetFileName(path), body);
    }

    public static void SaveDocument(string path, string body)
    {
        CheckDocumentPath(path);
        CheckDocument(body);
        AtomicWrite(path, Utf8.GetBytes(body));
    }

    public static void CheckDocument(string body)
    {
        if (body.Contains('\0') || Utf8.GetByteCount(body) > MaxDocumentBytes)
            throw new UserError("请将 Markdown 文档控制在 2 MiB 以内，且仅包含文本。");
    }

    public static string ImageData(byte[] bytes)
    {
        if (bytes.Length > MaxImageBytes) throw new UserError("图片过大，请缩小到 12 MiB 以内。");
        string kind = bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) ? "png"
            : bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 }) ? "jpeg"
            : bytes.Length >= 12 && bytes.AsSpan(0, 4).SequenceEqual("RIFF"u8) &&
                bytes.AsSpan(8, 4).SequenceEqual("WEBP"u8) ? "webp"
            : throw new UserError("请选择 PNG、JPEG 或 WebP 图片。");
        return $"data:image/{kind};base64,{Convert.ToBase64String(bytes)}";
    }
}
