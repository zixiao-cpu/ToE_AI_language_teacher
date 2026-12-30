using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

// Pin the window and its focused child at WM_HOTKEY, before queuing any work.
internal readonly record struct SelectionTarget(nint Window, uint ProcessId, nint Focus)
{
    public bool Available => Window != 0 && Focus != 0 && ProcessId != 0 && ProcessId != Environment.ProcessId;
    public bool Matches(SelectionTarget current) => Available && this == current;

    // Screenshots can include the desktop and non-editable windows. Moving
    // the caret inside the same application window does not change the target.
    public bool SameWindow(SelectionTarget current) =>
        Window == current.Window && ProcessId == current.ProcessId;
}

// A non-activating window may cover the selection without changing the
// foreground HWND. Compare top-level window handles, not window text or pixels.
internal sealed class CaptureWindows
{
    private readonly Func<Point, nint> windowAt;
    private readonly (Point Point, nint Window)[] samples = new (Point, nint)[25];

    public CaptureWindows(Rectangle area, Func<Point, nint> windowAt)
    {
        this.windowAt = windowAt;
        // Include the last pixel inside each edge, including on monitors with
        // negative origins. A valid region is at least five pixels per side.
        for (int y = 0; y < 5; y++)
            for (int x = 0; x < 5; x++)
            {
                var point = new Point(area.Left + (area.Width - 1) * x / 4,
                    area.Top + (area.Height - 1) * y / 4);
                samples[y * 5 + x] = (point, windowAt(point));
            }
    }

    public bool Unchanged()
    {
        foreach (var sample in samples)
            if (windowAt(sample.Point) != sample.Window) return false;
        return true;
    }
}

internal sealed class SelectionWorker
{
    private const string Busy = "前一个应用尚未响应，请稍后再试。";
    private const string Stalled = "两次取词仍未返回。请手动粘贴，或保存工作后重启 toe-AI。";

    // The long-lived worker keeps only target identity and expiry, never
    // provider callbacks, cancellation sources, tasks or selection text.
    private sealed class Attempt(SelectionTarget target)
    {
        public readonly SelectionTarget Target = target;
        public volatile bool Expired;
    }
    private readonly List<Attempt> pending = new(2);

    public string TimeoutMessage
    {
        get
        {
            lock (pending)
                return pending.Count == 2 && pending.TrueForAll(static entry => entry.Expired)
                    ? Stalled : "读取选区超时，请重试或手动粘贴。";
        }
    }

    public Task<string> RunAsync(SelectionTarget target, Func<CancellationToken, string> read, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        if (!target.Available) throw new UserError(SelectedText.Unavailable);
        var attempt = new Attempt(target);
        lock (pending)
        {
            // A deadline stops the wait, not necessarily the native call. Allow
            // one other target to proceed while that call is still returning.
            if (pending.Exists(static entry => !entry.Expired)) throw new UserError(Busy);
            if (pending.Count == 2) throw new UserError(Stalled);
            if (pending.Count == 1 && pending[0].Target == target) throw new UserError(Busy);
            pending.Add(attempt);
        }
        return WaitForRead(attempt, read, cancel);
    }

    private async Task<string> WaitForRead(Attempt attempt, Func<CancellationToken, string> read, CancellationToken cancel)
    {
        // A stalled provider only sees a private token. Detach the caller's
        // token and registrations as soon as its wait ends.
        using var stop = new CancellationTokenSource();
        using var relay = cancel.UnsafeRegister(static state =>
        {
            var (entry, source) = ((Attempt, CancellationTokenSource))state!;
            entry.Expired = true;
            source.Cancel();
        }, (attempt, stop));
        var token = stop.Token;
        var work = Task.Run(() =>
        {
            try
            {
                token.ThrowIfCancellationRequested();
                string result = read(token);
                token.ThrowIfCancellationRequested();
                return result;
            }
            finally { lock (pending) pending.Remove(attempt); }
        });
        try
        {
            string result = await work.WaitAsync(token).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            return result;
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            // Observe a late provider failure without resuming the abandoned read.
            _ = work.ContinueWith(static task => { _ = task.Exception; }, CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            throw;
        }
    }
}

// Mouse events can arrive after Escape, capture loss or a display change.
// Only a complete drag on the original desktop may yield a copyable rectangle.
internal sealed class RegionDrag(Rectangle desktop)
{
    public Point? Start { get; private set; }
    private bool finished;

    public bool Begin(Point position)
    {
        if (finished || Start.HasValue || !desktop.Contains(position)) return false;
        Start = position;
        return true;
    }

    public void Cancel()
    {
        Start = null;
        finished = true;
    }

    public Rectangle Finish(Point position, Rectangle currentDesktop)
    {
        Point? start = Start;
        Cancel();
        return start.HasValue && desktop == currentDesktop
            ? DesktopGeometry.Capture(start.Value, position, desktop)
            : Rectangle.Empty;
    }
}
