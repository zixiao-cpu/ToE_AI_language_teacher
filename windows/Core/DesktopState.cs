using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;

namespace Snug;

internal sealed record Shortcuts(string Selection = "D", string Region = "S", bool Paused = false)
{
    public const string Options = "DFGQRSTWXZ";
    private static bool Valid(string? key) => key != null &&
        (key.Length == 0 || key.Length == 1 && Options.Contains(key[0]));

    public static Shortcuts Load(string file) => Load(file, out _);

    public static Shortcuts Load(string file, out bool needsReview)
    {
        needsReview = false;
        try
        {
            using var json = JsonDocument.Parse(LocalFiles.ReadBounded(file, 4096),
                new JsonDocumentOptions { AllowDuplicateProperties = false });
            var root = json.RootElement;
            // Older files may omit Paused, but both keys were always written.
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("Selection", out _) &&
                root.TryGetProperty("Region", out _))
            {
                var keys = root.Deserialize<Shortcuts>();
                if (keys != null && Valid(keys.Selection) && Valid(keys.Region) &&
                    (keys.Selection == "" || keys.Selection != keys.Region)) return keys;
            }
        }
        catch (FileNotFoundException) { return new Shortcuts(); }
        catch (Exception error) when (error is IOException or UserError or UnauthorizedAccessException or JsonException) { }
        // An unreadable file may have disabled a key. Only a new installation
        // should claim the defaults automatically. Leave the original untouched.
        needsReview = true;
        return new Shortcuts(Paused: true);
    }
}

// A failed change must preserve both the on-disk preference and, if possible,
// the previous live registration. Each binding is independent of the other one.
internal sealed class HotkeySlot(string initial, Func<char, bool> register, Action unregister) : IDisposable
{
    public string Key { get; private set; } = initial;
    public bool Active { get; private set; }

    public bool Bind(string key, bool paused)
    {
        if (!paused && Active && key == Key) return true;
        bool wasActive = Active;
        Dispose();
        if (!paused && key.Length != 0)
        {
            if (!register(key[0]))
            {
                if (wasActive) Active = register(Key[0]);
                return false;
            }
            Active = true;
        }
        Key = key;
        return true;
    }

    // Only MOD_NOREPEAT may differ between the registration and WM_HOTKEY.
    public bool Matches(nint data) => Active && ((long)data & ~0x4000L) == ((Key[0] << 16) | 3);

    public void Dispose()
    {
        if (Active) unregister();
        Active = false;
    }
}

internal sealed class CloseGuard
{
    private bool confirming;
    public bool Allow(bool dirty, Func<bool> confirm)
    {
        if (confirming) return false;
        if (!dirty) return true;
        confirming = true;
        try { return confirm(); }
        finally { confirming = false; }
    }
}

internal static class DesktopGeometry
{
    public static (Rectangle Bounds, Size Minimum) Fit(Rectangle area, int dpi, Rectangle? requested = null)
    {
        int Scale(int value) => (int)Math.Round(value * dpi / 96d);
        int maxWidth = Math.Max(1, area.Width - 24), maxHeight = Math.Max(1, area.Height - 24);
        var minimum = new Size(Math.Min(Scale(680), maxWidth), Math.Min(Scale(500), maxHeight));
        int width = Math.Clamp(requested?.Width ?? Scale(1120), minimum.Width, maxWidth);
        int height = Math.Clamp(requested?.Height ?? Scale(760), minimum.Height, maxHeight);
        int left = requested?.Left ?? area.Left + (area.Width - width) / 2;
        int top = requested?.Top ?? area.Top + (area.Height - height) / 2;
        return (new Rectangle(Math.Clamp(left, area.Left, area.Right - width),
            Math.Clamp(top, area.Top, area.Bottom - height), width, height), minimum);
    }

    public static Rectangle Between(Point p, Point q) => Rectangle.FromLTRB(
        Math.Min(p.X, q.X), Math.Min(p.Y, q.Y), Math.Max(p.X, q.X), Math.Max(p.Y, q.Y));

    public static Rectangle Capture(Point start, Point end, Rectangle desktop)
    {
        var area = Rectangle.Intersect(Between(start, end), desktop);
        return area.Width >= 5 && area.Height >= 5 ? area : Rectangle.Empty;
    }

    public static void CheckCapture(Rectangle area, Rectangle desktop)
    {
        if (area.Width < 5 || area.Height < 5 || !desktop.Contains(area))
            throw new UserError("显示区域已变化，请重新框选。");
        if ((long)area.Width * area.Height > 25_000_000)
            throw new UserError("选区过大，请缩小框选范围。");
    }
}

internal static class SelectedText
{
    public const string Unavailable = "未能读取选中文字。请先在其他应用选中内容，或手动复制后粘贴。";
    public const string NoSelection = "没有选中文字，请先在其他应用中选中一段文字。";
    public const string FocusChanged = "前台窗口已变化，已取消取词。";
    public const string SelectionChanged = "选区已变化或无法确认，请重新选中文字后再试。";
    public const int Limit = 80_000;

    private static void RequireFocus(Func<bool> stillFocused, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        if (!stillFocused()) throw new UserError(FocusChanged);
        cancel.ThrowIfCancellationRequested();
    }

    // A focused control can keep its identity while the user changes its
    // selection. Compare the spans from the same provider, never the text twice.
    public static string ReadVerified<T>(Func<T[]?> selection, Func<T, Func<int, string>> reader,
        Func<T, T, bool> sameSpan, Func<bool> stillFocused, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        var initial = selection() ?? throw new UserError(Unavailable);
        string text = Read(initial.Select(reader), stillFocused, cancel);
        cancel.ThrowIfCancellationRequested();
        var current = selection();
        cancel.ThrowIfCancellationRequested();
        if (current == null || current.Length != initial.Length) throw new UserError(SelectionChanged);
        for (int i = 0; i < initial.Length; i++)
        {
            cancel.ThrowIfCancellationRequested();
            if (!sameSpan(initial[i], current[i])) throw new UserError(SelectionChanged);
        }
        RequireFocus(stillFocused, cancel);
        return text;
    }

    public static string Read(IEnumerable<Func<int, string>> ranges, Func<bool> stillFocused,
        CancellationToken cancel = default)
    {
        var text = new StringBuilder();
        bool hasRange = false;
        foreach (var read in ranges)
        {
            RequireFocus(stillFocused, cancel);
            hasRange = true;
            if (text.Length != 0) text.AppendLine();
            int remaining = Limit - text.Length;
            if (remaining <= 0) throw new UserError("选区过长，请缩小到 8 万字符以内。");
            string part = read(remaining + 1);
            cancel.ThrowIfCancellationRequested();
            if (string.IsNullOrEmpty(part) || part.Contains('\0')) throw new UserError(Unavailable);
            if (part.Length > remaining) throw new UserError("选区过长，请缩小到 8 万字符以内。");
            text.Append(part);
        }
        RequireFocus(stillFocused, cancel);
        if (!hasRange) throw new UserError(NoSelection);
        var result = text.ToString();
        if (string.IsNullOrWhiteSpace(result)) throw new UserError(Unavailable);
        return result;
    }
}
