using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

namespace Snug.DesktopProbe;

internal sealed class Probe(Options options, Fixture fixture, Report report)
{
    private readonly CancellationTokenSource budget = new(TimeSpan.FromSeconds(options.Timeout));
    private Process? app;
    private nint main;

    public async Task RunAsync()
    {
        try
        {
            await StartAsync();
            if (options.CaptureOnly)
            {
                report.Begin("capture-baseline");
                await UntilAsync("an empty workbench with no pending share", SampleIntact, automation: true);
                report.Pass("Empty workbench verified. Text selection checks intentionally skipped.");
            }
            else
            {
                await CheckSelectionAsync();
                await RejectSelectionAsync(masked: false);
                await RejectSelectionAsync(masked: true);
            }
            await CancelPickerAsync(right: false);
            await CancelPickerAsync(right: true);
            await CheckImageAsync(fast: false);
            await CheckImageAsync(fast: true);
            report.Begin("exit");
            if (!app!.CloseMainWindow()) throw new CheckFailed("Could not request a normal exit.");
            await app.WaitForExitAsync(budget.Token);
            if (app.ExitCode != 0) throw new CheckFailed($"toe-AI exited with status {app.ExitCode}.");
            CheckBindings(available: true);
            report.Pass("Application closed normally and released both hotkeys.");
        }
        catch (Exception error)
        {
            if (app is { HasExited: false } && Desktop.Foreground == main && Desktop.OwnedBy(main, app.Id))
                try { SaveWindow("failure.png"); } catch { /* Preserve the original failure. */ }
            if (error is OperationCanceledException or TimeoutException)
                throw new CheckFailed("Timed out. Check the last stage and the VM desktop.");
            throw;
        }
        finally
        {
            if (app is { HasExited: false })
            {
                // Only this probe's newly started child is eligible for cleanup.
                app.CloseMainWindow();
                try { await app.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10)); }
                catch (TimeoutException) { if (!app.HasExited) app.Kill(); }
            }
            app?.Dispose();
            budget.Dispose();
        }
    }

    private Task Delay(int milliseconds) => Task.Delay(milliseconds, budget.Token);

    private async Task UntilAsync(string condition, Func<bool> read, bool automation = false, bool startup = false)
    {
        var timer = Stopwatch.StartNew();
        int seconds = startup ? options.Timeout : Math.Clamp(options.Timeout / 5, 15, 180);
        while (timer.Elapsed.TotalSeconds < seconds)
        {
            budget.Token.ThrowIfCancellationRequested();
            if (app is { HasExited: true }) throw new CheckFailed($"toe-AI exited early ({app.ExitCode}).");
            if (app != null)
            {
                app.Refresh();
                const string prefix = "toe-AI · 诊断码 ";
                string title = app.MainWindowTitle;
                if (title.StartsWith(prefix, StringComparison.Ordinal) && int.TryParse(title.AsSpan(prefix.Length), out int code))
                    throw new CheckFailed($"toe-AI displayed native diagnostic {code}.");
            }
            try
            {
                bool done = automation ? await Task.Run(read).WaitAsync(budget.Token) : read();
                if (done) return;
            }
            catch (Exception error) when (automation && error is ElementNotAvailableException or COMException)
            { /* The browser accessibility tree is replaced while it loads. */ }
            await Delay(automation ? 200 : 60);
        }
        throw new CheckFailed("Timeout waiting for " + condition + ".");
    }

    private async Task<Rectangle> FindAsync(string name, bool startup = false, int minHeight = 1)
    {
        Rectangle bounds = default;
        await UntilAsync(name, () =>
        {
            bounds = Automation.Named(main, name);
            if (startup && bounds.IsEmpty && !Automation.Named(main, "复制下载地址").IsEmpty)
                throw new CheckFailed("toe-AI cannot load WebView2. Prepare the offline runtime inside the guest.");
            return bounds.Height >= minHeight && bounds.Width > 0;
        }, automation: true, startup: startup);
        return bounds;
    }

    private void CheckBindings(bool available)
    {
        Options.RequireOffline();
        foreach (char letter in "DS")
        {
            const int probeId = 0x441;
            bool acquired = Desktop.RegisterHotKey(fixture.Handle, probeId, 0x4003, letter);
            if (acquired && !Desktop.UnregisterHotKey(fixture.Handle, probeId))
                throw new CheckFailed("Could not release the test hotkey.");
            if (acquired != available)
                throw new CheckFailed($"Ctrl+Alt+{letter} is unexpectedly {(acquired ? "unbound" : "occupied")}.");
        }
    }

    private void SaveWindow(string file)
    {
        if (app == null || !Desktop.OwnedBy(main, app.Id)) throw new CheckFailed("Lost toe-AI window.");
        using var image = Desktop.Pixels(main, Desktop.Client(main));
        image.Save(report.PathFor(file), ImageFormat.Png);
    }

    private async Task StartAsync()
    {
        report.Begin("startup");
        CheckBindings(available: true);
        var launch = new ProcessStartInfo(options.App) {
            WorkingDirectory = Path.GetDirectoryName(options.App)!, UseShellExecute = false
        };
        // Enable only the accessibility tree on this child, with no debugging port.
        launch.Environment.Remove("WEBVIEW2_USER_DATA_FOLDER");
        launch.Environment["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = "--force-renderer-accessibility";
        app = Process.Start(launch) ?? throw new CheckFailed("Unable to start toe-AI.exe.");
        await UntilAsync("main window", () =>
        {
            main = app.MainWindowHandle;
            return Desktop.OwnedBy(main, app.Id) && Desktop.IsWindowVisible(main) &&
                   app.MainWindowTitle == "toe-AI";
        }, startup: true);
        report.Pass($"toe-AI started, guest DPI {fixture.DeviceDpi}, virtual screen {SystemInformation.VirtualScreen.Size}.");
        report.Begin("webview");
        await FindAsync("本次记录", startup: true);
        await FindAsync("设置");
        CheckBindings(available: false);
        report.Pass("WebView2 rendered the real workbench and both default hotkeys are registered.");
    }

    private async Task FocusFixtureAsync()
    {
        if (app == null || !Desktop.OwnedBy(main, app.Id)) throw new CheckFailed("No active test process.");
        fixture.TopMost = true;
        fixture.Activate();
        Desktop.SetForegroundWindow(fixture.Handle);
        await Delay(160);
        if (Desktop.Foreground != fixture.Handle)
        {
            Desktop.Move(fixture.Handle, fixture.GrabPoint);
            Desktop.Click(fixture.Handle);
        }
        await UntilAsync("synthetic sample foreground", () => Desktop.Foreground == fixture.Handle);
        fixture.TopMost = false;
        await Delay(150);
    }

    private async Task TriggerSelectionAsync(bool masked = false, bool empty = false)
    {
        await FocusFixtureAsync();
        fixture.SelectSample(masked, empty);
        nint input = masked ? fixture.Masked.Handle : fixture.Sample.Handle;
        await UntilAsync("UI Automation sample selection", () =>
            Automation.Selected(input, empty ? "" : fixture.Selection, masked), automation: true);
        report.Pass("UI Automation verified the expected selection state in the synthetic field.");
        Desktop.Press(fixture.Handle, Keys.D);
    }

    private async Task CheckSelectionAsync()
    {
        report.Begin("selection");
        await TriggerSelectionAsync();
        await FindAsync("接收文字");
        await FindAsync(fixture.Selection);
        report.Pass("The incoming dialog contains the selected Unicode marker.");
        var button = await FindAsync("在工作台打开");
        await MainForegroundAsync();
        await Delay(220);
        SaveWindow("01-text-preview.png");
        Desktop.Move(main, new Point(button.Left + button.Width / 2, button.Top + button.Height / 2));
        Desktop.Click(main);
        await UntilAsync("the exact selected string in the workbench editor", SampleIntact, automation: true);
        await Delay(220);
        SaveWindow("02-workbench.png");
        report.Pass("Ctrl+Alt+D delivered exactly the selected substring, including Chinese and Greek characters.");
    }

    // A blank renderer must never count as a successful rejection or cancellation.
    private bool SampleIntact() => app != null && Desktop.OwnedBy(main, app.Id) && Desktop.IsWindowVisible(main) &&
        Automation.Named(main, "接收文字").IsEmpty && Automation.Named(main, "分享的图片").IsEmpty &&
        Automation.Named(main, "接收图片").IsEmpty && Automation.Named(main, "无法接收分享").IsEmpty &&
        Automation.Named(main, "切到本机并打开").IsEmpty && Automation.Named(main, "在工作台打开").IsEmpty &&
        (options.CaptureOnly ? Automation.EmptyWorkbench(main) : Automation.TextReceived(main, fixture.Selection));

    private async Task RejectSelectionAsync(bool masked)
    {
        report.Begin(masked ? "password" : "empty-selection");
        await TriggerSelectionAsync(masked, empty: !masked);
        // The production UIA reader times out after two seconds.
        await Delay(3300);
        if (Desktop.Foreground != fixture.Handle || !await Task.Run(SampleIntact).WaitAsync(budget.Token))
            throw new CheckFailed("Protected/empty selection changed focus, opened a share or lost the original text.");
        report.Pass("Selection was not shared and the fixture retained focus.");
    }

    private Task MainForegroundAsync() => UntilAsync("toe-AI foreground", () =>
        Desktop.Foreground == main && Desktop.IsWindowVisible(main) && Desktop.OwnedBy(main, app!.Id));

    private async Task<nint> PickerAsync(bool verify, bool fast = false)
    {
        if (verify) fixture.PreparePatch(fast);
        await FocusFixtureAsync();
        if (verify)
        {
            using var target = Desktop.Pixels(fixture.Handle, fixture.Patch);
            if (!Pattern.Exact(target.Width, target.Height, target.GetPixel, fast))
                throw new CheckFailed("The synthetic source is not fully visible.");
            target.Save(report.PathFor(fast ? "03-fast-source.png" : "03-source.png"), ImageFormat.Png);
            report.Pass($"Verified every source pixel for {(fast ? "fast" : "reverse")} drag.");
        }
        Desktop.Press(fixture.Handle, Keys.S);
        nint overlay = 0;
        await UntilAsync("a full-screen picker belonging to toe-AI", () =>
        {
            overlay = Desktop.Foreground;
            return overlay != main && Desktop.OwnedBy(overlay, app!.Id) &&
                   !Desktop.IsWindowVisible(main) && Desktop.IsWindowVisible(overlay) &&
                   Desktop.Covers(overlay, SystemInformation.VirtualScreen);
        });
        report.Pass("Ctrl+Alt+S opened the native picker over the virtual desktop.");
        return overlay;
    }

    private async Task CancelPickerAsync(bool right)
    {
        report.Begin(right ? "right-cancel" : "escape-cancel");
        nint overlay = await PickerAsync(false);
        if (right)
        {
            Desktop.Move(overlay, fixture.Patch.Location);
            if (Desktop.Foreground != overlay) throw new CheckFailed("The picker lost focus before right-click.");
            Desktop.Click(overlay, true);
        }
        else
        {
            Desktop.Press(overlay, Keys.S);
            await Delay(450);
            if (Desktop.Foreground != overlay) throw new CheckFailed("A duplicate capture replaced the picker.");
            Desktop.Press(overlay, Keys.Escape);
        }
        await UntilAsync("picker dismissal and restoration of the main window", () =>
            !Desktop.IsWindowVisible(overlay) && Desktop.IsWindowVisible(main));
        await Delay(600);
        if (Desktop.Foreground != fixture.Handle)
            throw new CheckFailed("The source window lost focus after capture cancellation.");
        if (!await Task.Run(SampleIntact).WaitAsync(budget.Token))
            throw new CheckFailed("Cancelled capture produced a share or changed the workbench.");
        report.Pass("Cancellation restored toe-AI without a share or taking focus from the sample window.");
    }

    private async Task CheckImageAsync(bool fast)
    {
        report.Begin(fast ? "fast-drag" : "capture");
        nint picker = await PickerAsync(verify: true, fast: fast);
        var patch = fixture.Patch;
        var opposite = new Point(patch.Right, patch.Bottom);
        Desktop.Move(picker, fast ? patch.Location : opposite);
        await Delay(160);
        if (fast) Desktop.FastDrag(picker, opposite);
        else
        {
            // Reverse drag exercises endpoint normalization and physical coordinates.
            Desktop.DragStart(picker);
            try
            {
                await UntilAsync("the overlay to capture the mouse", () => Desktop.Capturing(picker));
                Desktop.Move(picker, patch.Location);
                await Delay(300);
                if (!Desktop.Capturing(picker) || Cursor.Position != patch.Location)
                    throw new CheckFailed("The picker lost its drag.");
            }
            finally { Desktop.DragEnd(); }
        }
        await MainForegroundAsync();
        await FindAsync("接收图片");
        await UntilAsync("the image confirmation action", () =>
            !Automation.Named(main, "在工作台打开").IsEmpty || !Automation.Named(main, "切到本机并打开").IsEmpty,
            automation: true);
        // A WebView image can acquire its intrinsic size after its accessible
        // node first appears. Never crop using the placeholder's stale bounds.
        var area = await FindAsync("分享的图片", minHeight: 72);
        await Delay(350);
        await UntilAsync("stable preview bounds", () =>
        {
            var next = Automation.Named(main, "分享的图片");
            bool stable = next.Height >= 72 && next.Width > 0 && next == area;
            area = next;
            return stable;
        }, automation: true);
        SaveWindow(fast ? "06-fast-preview.png" : "04-image-preview.png");
        using var image = Desktop.Pixels(main, area);
        image.Save(report.PathFor(fast ? "07-fast-crop.png" : "05-image-crop.png"), ImageFormat.Png);
        if (!Pattern.Matches(image.Width, image.Height, image.GetPixel, fast))
            throw new CheckFailed("Received pixels do not match this drag's undimmed source pattern.");
        report.Pass($"Ctrl+Alt+S produced a preview matching the 256x144 source at {area.Width}x{area.Height}.");
        Desktop.Press(main, Keys.Escape);
        await UntilAsync("preview dismissal and unchanged workbench", SampleIntact, automation: true);
        report.Pass(options.CaptureOnly ? "Dismissing the preview restored the empty workbench." :
            "Dismissing the image preserved the earlier workbench text.");
    }
}
