using System;
using System.IO;

namespace Snug;

// One attempt owns exactly one top-level navigation. A cancelled link, a late
// completion after a timeout or an event from an old controller cannot activate it.
internal sealed class WebViewStartup(Action<int>? armDeadline = null, bool selfTest = false)
{
    internal const int PhaseLimitMs = 45_000, CheckLimitMs = 30_000;
    internal const int RuntimeMissing = 10, Settings = 11, Navigation = 12, Handshake = 18, Profile = 70,
        Loader = 71, Environment = 72, Controller = 73, BrowserExited = 74,
        RendererExited = 75, Resources = 76, NavigationCancelled = 77;

    private ulong? navigation;
    public bool Loaded { get; private set; }
    public bool Presented { get; private set; }
    public bool Stopped { get; private set; }
    public bool Interactive => Presented && !Stopped;

    public bool Start(ulong id, string source)
    {
        if (Stopped || navigation.HasValue || !EmbeddedSite.Trusted(source)) return false;
        navigation = id;
        // A slow controller must not consume the page's time budget. Only
        // the initial trusted navigation can start this second deadline.
        armDeadline?.Invoke(PhaseLimitMs);
        return true;
    }

    public bool Expects(ulong id) => !Stopped && !Loaded && navigation == id;

    public bool Complete(ulong id, string source)
    {
        if (!Expects(id) || !EmbeddedSite.Trusted(source)) return false;
        Loaded = true;
        if (selfTest) armDeadline?.Invoke(CheckLimitMs);
        return true;
    }

    public bool CanReceive(string sender, string current) => !Stopped && navigation.HasValue &&
        EmbeddedSite.Trusted(sender) && EmbeddedSite.Trusted(current);

    public bool TryPresent(bool ready)
    {
        if (Stopped || Presented || !Loaded || !ready) return false;
        Presented = true;
        return true;
    }

    public void Stop() => Stopped = true;

    // A script result is a pending stage, never an exit code. In particular,
    // "0" cannot count as a successful run if the next poll times out.
    public static int PollStage(string? result) => result switch
    {
        "15" => 15, "16" => 16, "17" => 17, "18" => Handshake, "76" => Resources, _ => 14
    };

    public const string InterruptedNotice = "工作台页面加载已中断。\r\n\r\n若反复出现，请检查 WebView2 运行时和设备策略。";

    public static string RecoveryNotice(string reason, bool disconnected, bool dirty, bool hasDraft)
    {
        if (hasDraft) return reason + "\r\n\r\n可以另存一份暂存草稿。可能缺少最后几次输入，请在退出前导出并核对。";
        if (dirty) reason += "\r\n\r\n没有可导出的暂存草稿，未保存的内容可能已丢失。";
        return disconnected ? reason + "\r\n请关闭并重新打开 toe-AI。" : reason;
    }

    // Keep exception text, profile paths and extended browser error details out
    // of the UI. Additional stages identify failures even on a clean machine.
    public static int ErrorCode(int stage, Exception error, bool runtimeMissing)
    {
        if (runtimeMissing) return RuntimeMissing;
        Exception cause = error.GetBaseException();
        if (cause is DllNotFoundException or BadImageFormatException or EntryPointNotFoundException ||
            cause.HResult is unchecked((int)0x8007007E) or unchecked((int)0x800700C1)) return Loader;
        if (stage is Environment or Controller &&
            (cause is UnauthorizedAccessException || cause.HResult == unchecked((int)0x80070005))) return Profile;
        return stage;
    }
}

// WebView2 can override an explicit user data folder through the process
// environment or a system policy. Never run storage probes in a shared profile.
internal static class SelfTestProfile
{
    public const string CompletionVariable = "SNUG_WEBVIEW_CHECK_ID";

    // A test supervisor can provide a fresh, local event. Never use an
    // arbitrary environment value as an object name or create the event here.
    public static void SignalCompletion(bool completed, int result, Func<string?> readId, Action<string> signal)
    {
        if (!completed || result != 0) return;
        try
        {
            if (Guid.TryParseExact(readId(), "N", out var id) && id != Guid.Empty)
                signal(@"Local\snug.SelfTest." + id.ToString("N"));
        }
        // The waiting script reports a missing acknowledgement. Preserve the
        // ordinary CLI result when there is no caller or its handle has closed.
        catch (Exception) { }
    }

    public static bool CanStart(string[] args, Func<string?> readOverride)
    {
        if (args is not ["--self-test"]) return true;
        try { return string.IsNullOrEmpty(readOverride()); }
        catch (Exception) { return false; }
    }

    public static bool Matches(string expected, Func<string?> readFolder)
    {
        static string Normalize(string path) =>
            Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        try
        {
            string? actual = readFolder();
            return !string.IsNullOrEmpty(actual) && Path.IsPathFullyQualified(actual) &&
                Path.IsPathFullyQualified(expected) &&
                string.Equals(Normalize(actual), Normalize(expected), StringComparison.OrdinalIgnoreCase);
        }
        // Older runtimes may not expose UserDataFolder. Do not start a controller
        // when the requested isolation cannot be confirmed.
        catch (Exception) { return false; }
    }

    public static bool Missing(string path)
    {
        // Directory.Exists also returns false for access errors. Only accept
        // an explicit "not found" from a fresh lookup of our own test root.
        try { _ = File.GetAttributes(path); return false; }
        catch (FileNotFoundException) { return true; }
        catch (DirectoryNotFoundException) { return true; }
    }

    public static int Finish(int result, bool windowOnly, Action remove, Func<bool> missing, Action wait)
    {
        // WebView2 can finish writing after the form closes. Check the root
        // again on a later tick before acknowledging a successful self-test.
        const int attempts = 40;
        bool checkAgain = false;
        for (int attempt = 0; attempt < attempts; attempt++)
        {
            try
            {
                if (checkAgain && missing()) return result;
                try { remove(); }
                // A child might have disappeared during recursive deletion.
                catch (DirectoryNotFoundException) { }
                checkAgain = missing();
                if (windowOnly && checkAgain) return result;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                checkAgain = false;
            }
            if (attempt < attempts - 1) wait();
        }
        return result == 0 && !windowOnly ? 28 : result;
    }
}
