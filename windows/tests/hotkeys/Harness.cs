using Snug.CaptureProbe;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            Isolated.Verify();
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            ApplicationConfiguration.Initialize();
            if (SystemInformation.VirtualScreen != new Rectangle(0, 0, 1440, 900))
                throw new ProbeFailure("Expected 1440x900 Xvfb.");
            if (args is ["--synthetic-child" or "--synthetic-cover" or "--synthetic-passive", var parent] &&
                int.TryParse(parent, out int pid) && pid > 0 && pid != Environment.ProcessId)
            {
                using var fixture = new Sample(pid, args[0] != "--synthetic-child", args[0] == "--synthetic-passive");
                Application.Run(fixture);
                return 0;
            }
            if (args is not ["--isolated-vm", _] and not ["--isolated-vm", _, "--switch" or "--cover"])
                throw new ProbeFailure(@"Usage: Snug.HotkeysProbe.exe --isolated-vm C:\lab\new-output [--switch|--cover]");
            using var host = new MainWindow(Guest.NewOutput(args[1]), args.Length == 3 ? args[2][2..] : "default");
            Application.Run(host);
            return host.ExitStatus;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("REFUSED " + Report.Reason(error));
            return 64;
        }
    }
}

// Compile the real production partial NativeActions.cs into this minimal host.
// Bridge.ShareImage, serialization and all capture code remain original.
internal sealed partial class MainWindow : Form, IDesktop, IMessageFilter
{
    private sealed class NoKeys : IKeyProtection
    {
        public byte[] Protect(byte[] plain, byte[] entropy) => throw new ProbeFailure("Unexpected key write.");
        public byte[] Unprotect(byte[] encrypted, byte[] entropy) => throw new ProbeFailure("Unexpected key read.");
    }
    private sealed class NoNetwork : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, System.Threading.CancellationToken token)
            => throw new ProbeFailure("Unexpected request.");
    }

    private readonly bool testing;
    private bool closing, capturing, dialog;
    private readonly string folder;
    private readonly Report report;
    private readonly Bridge bridge;
    private readonly Label status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
    private DesktopTray? tray;
    private readonly string suite;
    private Process? source, cover;
    private nint sample, replacement;
    private SwitchWitness? witness;
    private Rectangle patch;
    private bool acknowledged, received, escaped, rightClicked;
    private int shares, hotkeys;
    private string current = "startup", imageResult = "none";
    public int ExitStatus { get; private set; }
    protected override bool ShowWithoutActivation => testing || restoringAfterCancel || base.ShowWithoutActivation;

    public MainWindow(string directory, string suite)
    {
        this.suite = suite;
        folder = directory;
        report = new Report(folder, textBox: false);
        testing = false;
        Text = "Snug Native Hotkey Check";
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        Bounds = new Rectangle(720, 80, 400, 150);
        Controls.Add(status);
        bridge = new Bridge(this, new KeyStore(Path.Combine(folder, "unused"), new NoKeys()), new ModelClient(new NoNetwork()));
        Shown += async (_, _) => await RunChecks();
    }

    public void Schedule(Action action)
    {
        if (!IsHandleCreated || IsDisposed || closing) return;
        try { BeginInvoke(() => { if (!closing) action(); }); }
        catch (InvalidOperationException) when (IsDisposed || !IsHandleCreated || closing) { }
    }

    public void BringUp()
    {
        if (closing || testing) return;
        witness?.BringingUp();
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        status.Focus();
    }

    // This filter observes only messages queued for our own WinForms process.
    public bool PreFilterMessage(ref Message message)
    {
        witness?.Input(ref message);
        const int KeyDownMessage = 0x100, SystemKeyDownMessage = 0x104, RightDownMessage = 0x204;
        if (capturing && message.Msg is KeyDownMessage or SystemKeyDownMessage && message.WParam == (nint)Keys.Escape)
        {
            bool picker = Control.FromHandle(message.HWnd) is RegionPicker;
            escaped |= picker;
            Trace($"Escape received: {message.Msg:X}, own picker={picker}, {FocusName()}");
        }
        if (capturing && message.Msg == RightDownMessage && Control.FromHandle(message.HWnd) is RegionPicker)
        {
            rightClicked = true;
            Trace("Right click received by picker.");
        }
        if (message.HWnd == Handle && message.Msg == DesktopTray.HotkeyMessage &&
            message.WParam == DesktopTray.RegionId)
        {
            hotkeys++;
            Trace($"WM_HOTKEY region #{hotkeys}, lParam=0x{(long)message.LParam:X}");
        }
        return false;
    }

    void IDesktop.Post(string json)
    {
        using var msg = JsonDocument.Parse(json);
        var root = msg.RootElement;
        if (!root.TryGetProperty("type", out var type))
        {
            acknowledged = root.TryGetProperty("value", out var ok) && ok.ValueKind == JsonValueKind.True;
            return;
        }
        shares++;
        if (type.GetString() != "image") { imageResult = "unexpected message"; return; }
        witness?.ImagePosted();
        const string uri = "data:image/png;base64,";
        try
        {
            string data = root.GetProperty("image").GetString() ?? "";
            if (!data.StartsWith(uri, StringComparison.Ordinal)) throw new ProbeFailure("Not a PNG.");
            byte[] png = Convert.FromBase64String(data[uri.Length..]);
            using var buffer = new MemoryStream(png, false);
            using var bitmap = new Bitmap(buffer);
            int wrong = Sample.CountIncorrect(bitmap);
            imageResult = $"PNG {bitmap.Width}x{bitmap.Height}, unmatched pixels={wrong}";
            received = wrong == 0;
            // Write evidence only after every pixel matches a synthetic fixture.
            if (witness?.CheckImage(bitmap, wrong) == true)
                File.WriteAllBytes(Path.Combine(folder, "replacement.png"), png);
            if (received && current is "fast" or "reverse")
                File.WriteAllBytes(Path.Combine(folder, current + ".png"), png);
        }
        catch (Exception error) { received = false; imageResult = Report.Reason(error); }
        Trace($"production Bridge.Post {imageResult}");
    }

    private void Trace(string value)
    {
        string line = $"{current} {value}";
        Console.WriteLine(line);
        File.AppendAllText(Path.Combine(folder, "trace.txt"), line + "\r\n");
    }

    private void State(string phase)
    {
        status.Text = phase;
        File.WriteAllText(Path.Combine(folder, "state.txt"), phase + "\n");
        Trace(phase);
    }

    private async Task WaitFor(string name, Func<bool> predicate)
    {
        var clock = Stopwatch.StartNew();
        while (!predicate())
        {
            if (closing || source is { HasExited: true } || cover is { HasExited: true })
                throw new ProbeFailure("Test window closed early.");
            if (clock.Elapsed.TotalSeconds > 40) throw new ProbeFailure($"Timeout: {name}, focus={FocusName()}, hotkeys={hotkeys}, capturing={capturing}.");
            await Task.Delay(50);
        }
    }

    private string FocusName()
    {
        var foreground = Isolated.GetForegroundWindow();
        return foreground == Handle ? "main" : foreground == 0 ? "none" : foreground == sample ? "sample" :
            foreground == replacement ? "replacement" : "other";
    }

    private static Process StartFixture(string role) =>
        Process.Start(new ProcessStartInfo(Environment.ProcessPath!, $"{role} {Environment.ProcessId}")
        { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = AppContext.BaseDirectory })
            ?? throw new ProbeFailure("Could not start the synthetic window process.");

    private async Task<nint> FixtureHandle(Process child)
    {
        nint handle = 0;
        await WaitFor("synthetic window", () =>
        {
            child.Refresh();
            handle = child.MainWindowHandle;
            return handle != 0 && Isolated.GetWindowThreadProcessId(handle, out uint pid) != 0 &&
                pid == child.Id && Isolated.IsWindowVisible(handle);
        });
        await Task.Delay(500);
        return handle;
    }

    private static void StopFixture(Process? process, nint hidden = default)
    {
        if (process is { HasExited: false })
        {
            if (hidden != 0) Isolated.Command(process, hidden, -1);
            else process.CloseMainWindow();
            if (!process.WaitForExit(2500) && !process.HasExited) process.Kill();
        }
        process?.Dispose();
    }

    private async Task Initialize()
    {
        Isolated.Verify();
        await bridge.HandleAsync("""{"id":1,"action":"ready","payload":{}}""");
        if (!bridge.Ready || !acknowledged) throw new ProbeFailure("Real bridge was not ready.");
        Application.AddMessageFilter(this);
        tray = new DesktopTray(this, folder, SystemIcons.Application, _ => { });
        bool Bound() => tray.IsActive(DesktopTray.RegionId, ('S' << 16) | 3);
        if (Bound()) throw new ProbeFailure("Ctrl+Alt+S registered before the workbench was ready.");
        tray.SetWorkbenchReady(true);
        if (!Bound()) throw new ProbeFailure("Ctrl+Alt+S not registered at readiness.");
        tray.SetWorkbenchReady(false);
        if (Bound()) throw new ProbeFailure("Ctrl+Alt+S still active after a renderer failure.");
        tray.SetWorkbenchReady(true);
        Trace("Ctrl+Alt+S suspended at startup, bound when ready, released on failure and reactivated.");
        bool d = tray.IsActive(DesktopTray.SelectId, ('D' << 16) | 3);
        bool s = tray.IsActive(DesktopTray.RegionId, ('S' << 16) | 3);
        Trace($"DesktopTray bindings Ctrl+Alt+D={d}, Ctrl+Alt+S={s}");
        if (!s) throw new ProbeFailure("DesktopTray could not register Ctrl+Alt+S.");
        source = StartFixture("--synthetic-child");
        sample = await FixtureHandle(source);
        Point origin = Point.Empty;
        if (!Isolated.ClientToScreen(sample, ref origin)) throw new ProbeFailure("Could not locate sample.");
        patch = Sample.Patch;
        patch.Offset(origin);
        if (!SystemInformation.VirtualScreen.Contains(patch) || !Isolated.Owns(sample, origin + new Size(8, 8)))
            throw new ProbeFailure("Synthetic sample cannot be targeted.");
        string points = $"{origin.X + 8} {origin.Y + 8} {patch.Left} {patch.Top} {patch.Right} {patch.Bottom}";
        File.WriteAllText(Path.Combine(folder, "points.txt"), points + "\n");
        Trace("validated source coordinates: " + points);
    }

    private async Task<string> RunCase(string action)
    {
        current = action;
        Isolated.Verify();
        if (action is "switch" or "cover")
        {
            cover = StartFixture(action == "cover" ? "--synthetic-passive" : "--synthetic-cover");
            replacement = await FixtureHandle(cover);
            if (!Isolated.Command(cover, replacement, 0))
                throw new ProbeFailure("Cannot hide the synthetic replacement.");
            await WaitFor("hidden replacement", () => !Isolated.IsWindowVisible(replacement));
            Trace($"Independent PIDs: app={Environment.ProcessId}, source={source!.Id}, replacement={cover.Id}");
        }
        int initialShares = shares, initialHotkeys = hotkeys;
        received = escaped = rightClicked = false;
        imageResult = "none";
        State("focus-" + action);
        await WaitFor("source click and focus", () => File.Exists(Path.Combine(folder, "go-" + action)) &&
            Isolated.GetForegroundWindow() == sample);
        for (int y = patch.Top; y < patch.Bottom; y += 4)
            for (int x = patch.Left; x < patch.Right; x += 4)
                if (!Isolated.Owns(sample, new Point(x, y))) throw new ProbeFailure("Source is obscured.");
        State("ready-" + action);
        await WaitFor("native region picker", () => capturing && !Visible &&
            Application.OpenForms.OfType<RegionPicker>().Any(p => p.Visible && p.Modal &&
                p.Bounds.Contains(patch) && Isolated.GetForegroundWindow() == p.Handle));
        var activePicker = Application.OpenForms.OfType<RegionPicker>().First();
        Trace($"Overlay focused={activePicker.Focused}, containsFocus={activePicker.ContainsFocus}, active={Form.ActiveForm == activePicker}.");
        if (action is "switch" or "cover")
            witness = new SwitchWitness(this, activePicker, cover!, sample, replacement, patch, () => capturing, action == "cover");
        State("picker-" + action);
        await WaitFor("native capture completion", () => !capturing);
        witness?.CaptureFinished();
        await Task.Delay(450);
        var focus = FocusName();
        string detail = $"WM_HOTKEY={hotkeys - initialHotkeys}, visible={Visible}, focus={focus}, shares={shares - initialShares}, " +
            $"Esc={escaped}, rightClick={rightClicked}, {imageResult}";
        Trace(detail);
        if (witness != null)
        {
            var result = witness.Finish(folder, hotkeys - initialHotkeys, shares - initialShares, focus);
            Trace(result.Detail);
            if (result.Result != "BLOCKED") throw new ProbeFailure(result.Detail);
            return result.Detail;
        }
        bool passed = hotkeys - initialHotkeys == 1 && Visible && action switch
        {
            "fast" or "reverse" => shares - initialShares == 1 && received && focus == "main",
            "escape" => escaped && !rightClicked && shares == initialShares && focus == "sample",
            "right" => rightClicked && !escaped && shares == initialShares && focus == "sample",
            _ => false
        };
        if (!passed) throw new ProbeFailure(detail);
        return detail;
    }

    private int SaveReport(bool complete)
    {
        // The shared report's selection control describes text tests only.
        int result = report.Save(complete);
        string path = Path.Combine(folder, "report.json");
        var data = JsonNode.Parse(File.ReadAllText(path))!.AsObject();
        data.Remove("selectionControl");
        data["probe"] = "DesktopTray/WM_HOTKEY/RegionPicker/Bridge.Post";
        data["suite"] = suite;
        File.WriteAllText(path, data.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        return result;
    }

    private async Task RunChecks()
    {
        int result = 1;
        try
        {
            await Initialize();
            // An undelivered Escape may leave the modal picker open until timeout.
            string[] actions = suite == "default" ? ["fast", "reverse", "right", "escape"] : ["fast", suite];
            foreach (string action in actions)
            {
                bool passed = false;
                await report.Check(action, async () =>
                {
                    string detail = await RunCase(action);
                    passed = true;
                    return detail;
                });
                if (suite != "default" && action == "fast" && !passed)
                    throw new ProbeFailure("A successful ordinary capture is required before the second window.");
                if (capturing || source!.HasExited) throw new ProbeFailure("Unable to continue.");
            }
            result = SaveReport(true);
        }
        catch (Exception exception)
        {
            Trace("ABORT " + Report.Reason(exception));
            await report.Check("startup-or-harness", () => Task.FromException<string>(exception));
            SaveReport(false);
        }
        finally
        {
            closing = true;
            ExitStatus = result;
            foreach (var overlay in Application.OpenForms.OfType<RegionPicker>().ToArray())
                overlay.DialogResult = DialogResult.Cancel;
            await Task.Delay(200);
            Application.RemoveMessageFilter(this);
            witness?.Dispose();
            tray?.Dispose();
            bridge.Dispose();
            StopFixture(source);
            StopFixture(cover, replacement);
            // Wine explorer may detach from a program in its virtual desktop.
            File.WriteAllText(Path.Combine(folder, "result.txt"), result == 0 ? "0\n" : "1\n");
            State("done");
            Close();
        }
    }
}
