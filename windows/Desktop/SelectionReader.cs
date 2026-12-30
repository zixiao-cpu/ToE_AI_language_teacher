using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace Snug;

internal static class SelectionReader
{
    private const string Unavailable = SelectedText.Unavailable;
    private static readonly SelectionWorker Worker = new();

    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public uint Size, Flags;
        public nint Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public int Left, Top, Right, Bottom;
    }

    [DllImport("user32.dll")]
    private static extern nint GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(nint window, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);

    public static SelectionTarget Foreground()
    {
        nint window = GetForegroundWindow();
        if (window == 0) return default;
        uint thread = GetWindowThreadProcessId(window, out uint processId);
        if (thread == 0) return default;
        var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf<GuiThreadInfo>() };
        return new SelectionTarget(window, processId, GetGUIThreadInfo(thread, ref info) ? info.Focus : 0);
    }

    public static Task<string> ReadAsync() => ReadFromAsync(Foreground());

    public static async Task<string> ReadFromAsync(SelectionTarget target)
    {
        if (!target.Available) throw new UserError(Unavailable);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        try
        {
            // UI Automation must run on a worker (MTA) outside the desktop UI thread.
            string text = await Worker.RunAsync(target, cancel => ReadSelection(target, cancel), deadline.Token);
            deadline.Token.ThrowIfCancellationRequested();
            if (!target.Matches(Foreground())) throw new UserError(SelectedText.FocusChanged);
            return text;
        }
        catch (OperationCanceledException) { throw new UserError(Worker.TimeoutMessage); }
        catch (UserError error) when (error.Message == SelectedText.NoSelection && !target.Matches(Foreground()))
        {
            // The worker observed a caret, but the caller's control has since changed.
            throw new UserError(SelectedText.FocusChanged);
        }
    }

    private static string ReadSelection(SelectionTarget target, CancellationToken cancel)
    {
        void CheckTarget()
        {
            cancel.ThrowIfCancellationRequested();
            if (!target.Matches(Foreground())) throw new UserError(SelectedText.FocusChanged);
        }

        CheckTarget();
        using var process = Process.GetProcessById((int)target.ProcessId);
        if (process.ProcessName.ToLowerInvariant() is "1password" or "bitwarden" or "keepass"
            or "keepassxc" or "lastpass" or "credentialuibroker" or "logonui")
            throw new UserError("无法从此窗口取词。");

        CheckTarget();
        var element = AutomationElement.FocusedElement;
        CheckTarget();
        if (element == null || element.Current.ProcessId != target.ProcessId) throw new UserError(Unavailable);
        var parent = element;
        for (int i = 0; parent != null; i++)
        {
            CheckTarget();
            if (i >= 64) throw new UserError(Unavailable);
            if (parent.Current.IsPassword) throw new UserError("无法从密码输入区域取词。");
            CheckTarget();
            parent = TreeWalker.RawViewWalker.GetParent(parent);
        }
        CheckTarget();
        if (!element.TryGetCurrentPattern(TextPattern.Pattern, out var result) ||
            result is not TextPattern pattern) throw new UserError(Unavailable);

        bool StillFocused()
        {
            CheckTarget();
            if (element.Current.IsPassword) throw new UserError("无法从密码输入区域取词。");
            CheckTarget();
            var focused = AutomationElement.FocusedElement;
            CheckTarget();
            bool same = focused != null && Automation.Compare(element, focused);
            CheckTarget();
            return same;
        }

        TextPatternRange[]? Selection()
        {
            CheckTarget();
            var ranges = pattern.GetSelection();
            if (ranges == null) return null;
            var spans = new List<TextPatternRange>(ranges.Length);
            foreach (var range in ranges)
            {
                CheckTarget();
                if (range == null) return null;
                int order = range.CompareEndpoints(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End);
                if (order > 0) return null;
                if (order < 0) spans.Add(range);
            }
            if (spans.Count == 0)
            {
                // Do not treat a provider without selection support as a caret.
                CheckTarget();
                if (pattern.SupportedTextSelection is not (SupportedTextSelection.Single or SupportedTextSelection.Multiple))
                    return null;
            }
            return spans.ToArray();
        }

        bool SameSpan(TextPatternRange first, TextPatternRange current)
        {
            CheckTarget();
            return first.Compare(current);
        }

        try
        {
            return SelectedText.ReadVerified<TextPatternRange>(Selection, range => range.GetText,
                SameSpan, StillFocused, cancel);
        }
        catch (Exception error) when (error is InvalidOperationException or ArgumentException or
            NotSupportedException or ElementNotAvailableException or COMException)
        {
            CheckTarget();
            throw new UserError(Unavailable);
        }
    }
}
