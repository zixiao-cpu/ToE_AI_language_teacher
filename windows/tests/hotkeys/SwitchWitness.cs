using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using System.Windows.Forms;

namespace Snug;

// Observe queued real input. Post a private show command only to the prewarmed
// synthetic child, on the first UI turn after the modal loop has unwound.
internal sealed class SwitchWitness : IDisposable
{
    private readonly Stopwatch watch = new();
    private readonly Timer timer = new() { Interval = 5 };
    private readonly MainWindow owner;
    private readonly RegionPicker picker;
    private readonly Process child;
    private readonly nint source, target;
    private readonly Rectangle patch;
    private readonly Func<bool> capturing;
    private readonly bool passive;
    private readonly nint pickerHandle;
    private readonly int uiThread = Environment.CurrentManagedThreadId;
    private int downs, ups, confirmations, pendingConfirmations, images, bringUps;
    private bool downWasReal, upWasReal, hiddenOk, modalReturned, sourceExposed;
    private bool sent, targetAtBringUp, targetAtDone;
    private long closed = -1, request = -1, first = -1, last = -1, pendingLast = -1, lost = -1;
    private long beforeBringUp = -1, restored = -1, delivered = -1, done = -1;
    private long rejected = -1;
    private int userErrors;
    private int coverErrors = -1, originalErrors = -1;
    private bool sourceAtCommand, gridCovered;
    private long focusLost = -1, sampled = -1;
    private Bitmap? proof;
    private string exception = "";
    private long Now => watch.IsRunning ? watch.ElapsedMilliseconds : -1;
    private Point Center => new(patch.X + patch.Width / 2, patch.Y + patch.Height / 2);

    public SwitchWitness(MainWindow owner, RegionPicker picker, Process child, nint source,
        nint target, Rectangle patch, Func<bool> capturing, bool passive)
    {
        this.owner = owner;
        this.picker = picker;
        this.child = child;
        this.source = source;
        this.target = target;
        this.patch = patch;
        this.capturing = capturing;
        this.passive = passive;
        pickerHandle = picker.Handle;
        picker.VisibleChanged += PickerVisibility;
        owner.VisibleChanged += OwnerVisibility;
        AppDomain.CurrentDomain.FirstChanceException += ObserveRejection;
        timer.Tick += (_, _) => Observe();
        // Warm references before the timed interval.
        _ = Center;
        _ = Isolated.IsWindowVisible(target);
        _ = Stopwatch.GetTimestamp();
    }

    // NativeActions restores the window after unrelated capture errors too.
    // Check the exact reason for rejecting this fixture.
    private void ObserveRejection(object? sender, FirstChanceExceptionEventArgs args)
    {
        if (Environment.CurrentManagedThreadId != uiThread || !sent || restored >= 0 ||
            beforeBringUp >= 0 || args.Exception is not UserError error) return;
        userErrors++;
        string expected = passive ? "选区被其他窗口遮挡，已取消截图。请重新框选。" : "前台窗口已变化，已取消截图。请重新框选。";
        if (error.Message == expected) rejected = Now;
    }

    public void Input(ref Message message)
    {
        if (message.HWnd != pickerHandle || message.Msg is not (0x201 or 0x202)) return;
        if (message.Msg == 0x202 && ++ups == 1) watch.Start();
        int packed = (int)message.LParam;
        var at = picker.PointToScreen(new Point((short)(packed & 0xffff), (short)(packed >> 16)));
        bool active = picker.Modal && picker.Visible && Isolated.GetForegroundWindow() == pickerHandle;
        if (message.Msg == 0x201)
        {
            downs++;
            downWasReal = active && at == patch.Location;
        }
        else
        {
            upWasReal = active && picker.Capture && at == new Point(patch.Right, patch.Bottom);
        }
    }

    private void PickerVisibility(object? sender, EventArgs args)
    {
        if (picker.Visible || closed >= 0 || !watch.IsRunning) return;
        closed = Now;
        hiddenOk = picker.DialogResult == DialogResult.OK && picker.Selection == patch;
        if (!hiddenOk || !downWasReal || !upWasReal || downs != 1 || ups != 1) return;
        owner.BeginInvoke(ShowCover);
    }

    private void ShowCover()
    {
        try
        {
            modalReturned = !picker.Visible && !picker.Modal && !owner.Visible && capturing() &&
                !Isolated.IsWindowVisible(pickerHandle) && !Isolated.IsWindowVisible(target);
            sourceAtCommand = Isolated.GetForegroundWindow() == source;
            sourceExposed = Isolated.Owns(source, Center) && (!passive || sourceAtCommand && OwnsGrid(source));
            if (!modalReturned || !sourceExposed || Now >= 110) return;
            // Preserve the real wait: no sleep, no synchronous cross-process calls.
            int x = patch.Left - Sample.Patch.Left, y = patch.Top - Sample.Patch.Top;
            request = Now;
            sent = Isolated.Command(child, target, (y << 16) | x);
            if (sent) { timer.Start(); Observe(); }
        }
        catch (Exception e) { exception = e.GetType().Name; }
    }

    private bool InFront()
    {
        if (Isolated.GetForegroundWindow() != (passive ? source : target) || !Isolated.IsWindowVisible(target) ||
            !Isolated.Owns(target, Center)) return false;
        return Isolated.Owns(target, patch.Location) &&
            Isolated.Owns(target, new Point(patch.Right - 1, patch.Bottom - 1)) &&
            Isolated.Owns(target, new Point(patch.Left, patch.Bottom - 1)) &&
            Isolated.Owns(target, new Point(patch.Right - 1, patch.Top));
    }

    private bool OwnsGrid(nint window)
    {
        for (int y = 0; y < 5; y++)
        for (int x = 0; x < 5; x++)
            if (!Isolated.Owns(window, new Point(patch.X + (patch.Width - 1) * x / 4,
                patch.Y + (patch.Height - 1) * y / 4))) return false;
        return true;
    }

    // Read only the verified synthetic rectangle, while the real capture
    // is still pending. Keep it in memory and compare pixels after the test.
    private void SampleCover()
    {
        if (proof != null || !OwnsGrid(target) || !InFront() || child.HasExited ||
            Isolated.GetWindowThreadProcessId(target, out uint id) == 0 || id != child.Id) return;
        proof = new Bitmap(patch.Width, patch.Height, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(proof))
            graphics.CopyFromScreen(patch.Location, Point.Empty, patch.Size, CopyPixelOperation.SourceCopy);
        sampled = Now;
        gridCovered = OwnsGrid(target) && InFront();
    }

    private void Observe()
    {
        if (!sent || beforeBringUp >= 0) return;
        if (passive && focusLost < 0 && Isolated.GetForegroundWindow() != source) focusLost = Now;
        bool present = InFront();
        long elapsed = Now;
        if (!present)
        {
            if (first >= 0 && lost < 0) lost = elapsed;
            return;
        }
        // Observations after the application has already restored its window
        // can establish final focus but cannot validate the switch itself.
        if (capturing() && !owner.Visible)
        {
            if (first < 0) first = elapsed;
            pendingLast = elapsed;
            pendingConfirmations++;
            if (passive && elapsed - first >= 10 && elapsed < 110) SampleCover();
        }
        last = elapsed;
        confirmations++;
    }

    public void BringingUp()
    {
        bringUps++;
        if (beforeBringUp >= 0) return;
        Observe();
        targetAtBringUp = InFront();
        beforeBringUp = Now;
        // The production BringUp is now free to take back focus.
        timer.Stop();
    }

    private void OwnerVisibility(object? sender, EventArgs args)
    {
        if (owner.Visible && restored < 0) { restored = Now; Observe(); }
    }

    public void ImagePosted()
    {
        images++;
        if (delivered < 0) delivered = Now;
    }

    public bool CheckImage(Bitmap bitmap, int wrong)
    {
        originalErrors = wrong;
        coverErrors = CountCoverErrors(bitmap);
        return coverErrors == 0;
    }

    private int CountCoverErrors(Bitmap bitmap)
    {
        if (bitmap.Size != patch.Size) return -1;
        int errors = 0;
        for (int y = 0; y < bitmap.Height; y++)
            for (int x = 0; x < bitmap.Width; x++)
                if (bitmap.GetPixel(x, y).ToArgb() != Sample.Alternate.ToArgb()) errors++;
        return errors;
    }

    public void CaptureFinished()
    {
        done = Now;
        targetAtDone = InFront();
        Observe();
    }

    public (string Result, string Detail) Finish(string folder, int keys, int shares, string focus)
    {
        timer.Stop();
        Observe();
        int proofErrors = proof == null ? -1 : CountCoverErrors(proof);
        long cut = beforeBringUp >= 0 ? beforeBringUp : restored;
        bool timed = closed >= 0 && request >= closed && first >= request && first < 110 &&
            pendingConfirmations >= 3 && pendingLast - first >= 20 && cut - first >= 30 &&
            pendingLast <= cut && cut >= 90 && lost < 0;
        bool covered = sourceAtCommand && focusLost < 0 && gridCovered && proofErrors == 0 &&
            sampled >= first && sampled < 110 && sampled <= cut && (rejected < 0 || sampled <= rejected);
        bool valid = keys == 1 && downs == 1 && ups == 1 && downWasReal && upWasReal && hiddenOk &&
            modalReturned && sourceExposed && sent && timed && !child.HasExited && exception.Length == 0 &&
            (bringUps == 0 || targetAtBringUp) && (!passive || covered);
        string result = !valid ? "INCONCLUSIVE" :
            images == 1 && shares == 1 && coverErrors == 0 ? "WRONG_WINDOW_DELIVERED" :
            shares != 0 || images != 0 ? "UNEXPECTED_SHARE" :
            userErrors != 1 || rejected < first || rejected > restored ? "MISSING_SOURCE_REJECTION" :
            bringUps == 0 && owner.Visible && targetAtDone && focus == (passive ? "sample" : "replacement") && InFront() ?
                "BLOCKED" : "FOCUS_OR_VISIBILITY_FAILED";
        string detail = $"{result}, WM_HOTKEY={keys}, mouse={downs}/{ups}, shares={shares}, images={images}, " +
            $"coverErrors={coverErrors}, close={closed}ms, command={request}ms, cover={first}..{last}ms, " +
            $"pendingSamples={pendingConfirmations}, lost={lost}ms, bringUp={beforeBringUp}ms, " +
            $"sourceRejected={rejected}ms, restored={restored}ms, final={focus}";
        if (passive) detail += $", focusLost={focusLost}ms, sample={sampled}ms, proofErrors={proofErrors}";
        var data = new {
            result, valid, detail, keys, downs, ups, downWasReal, upWasReal, hiddenOk, modalReturned,
            sourceExposed, sent, confirmations, pendingConfirmations, targetAtBringUp, targetAtDone, focus, shares, images,
            originalErrors, coverErrors, bringUps, userErrors, error = exception, visible = owner.Visible,
            passive, sourceAtCommand, gridCovered, proofErrors,
            msFromMouseUp = new { closed, request, first, pendingLast, last, lost, focusLost, sampled, beforeBringUp, rejected, restored, delivered, done }
        };
        File.WriteAllText(Path.Combine(folder, passive ? "cover.json" : "switch.json"),
            JsonSerializer.Serialize(data, new JsonSerializerOptions { WriteIndented = true }));
        return (result, detail);
    }

    public void Dispose()
    {
        AppDomain.CurrentDomain.FirstChanceException -= ObserveRejection;
        timer.Dispose();
        proof?.Dispose();
        picker.VisibleChanged -= PickerVisibility;
        owner.VisibleChanged -= OwnerVisibility;
    }
}
