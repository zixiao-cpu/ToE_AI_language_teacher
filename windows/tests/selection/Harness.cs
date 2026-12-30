using Snug.CaptureProbe;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug;

// NativeActions.cs supplies the actual WM_HOTKEY handler, capture, error handling
// and Bridge.ShareText. Only receiver-local events and the outgoing bridge are observed.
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
    private readonly string folder, test;
    private readonly Bridge bridge;
    private DesktopTray? tray;
    private Process? source;
    private SelectionTarget target;
    private int hotkeys, dispatched, shares, texts, matches;
    private long modifiers, elapsed;
    private bool acknowledged, armed, registered, validTarget, started, finished, stable, positive, prepared;
    private volatile bool listening;
    private volatile string error = "none";
    private readonly Stopwatch timer = new();
    public int ExitStatus { get; private set; }
    protected override bool ShowWithoutActivation => testing || restoringAfterCancel || base.ShowWithoutActivation;

    public MainWindow(string output, string name)
    {
        folder = output;
        test = name;
        testing = false;
        Text = "Snug Selection Receiver";
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        Bounds = new Rectangle(730, 100, 420, 145);
        bridge = new Bridge(this, new KeyStore(Path.Combine(folder, "unused"), new NoKeys()), new ModelClient(new NoNetwork()));
        Shown += async (_, _) => await RunCheck();
    }

    public void Schedule(Action action)
    {
        if (closing || !IsHandleCreated || IsDisposed) return;
        BeginInvoke(() =>
        {
            if (!armed || closing || !validTarget || dispatched != 0 || !target.Matches(SelectionReader.Foreground())) return;
            listening = true;
            timer.Restart();
            action();
            dispatched++;
            started = capturing || error != "none" || shares > 0;
            Trace($"production action dispatched, capturing={capturing}");
        });
    }

    public void BringUp()
    {
        if (closing || testing) return;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    public bool PreFilterMessage(ref Message message)
    {
        if (message.Msg != DesktopTray.HotkeyMessage || message.HWnd != Handle) return false;
        if (message.WParam != DesktopTray.SelectId) return true; // Selection-only lab.
        hotkeys++;
        modifiers = (long)message.LParam;
        validTarget = armed && hotkeys == 1 && source is { HasExited: false } &&
            target.Matches(SelectionReader.Foreground()) && tray?.IsActive(DesktopTray.SelectId, message.LParam) == true;
        Trace($"WM_HOTKEY SelectId=0x{(long)message.WParam:X}, lParam=0x{modifiers:X}, owned target={validTarget}");
        return !validTarget;
    }

    private void Observe(object? sender, FirstChanceExceptionEventArgs args)
    {
        if (!listening || args.Exception is not UserError rejected) return;
        // Only record the known category. No exception, selection or title is serialized.
        error = rejected.Message switch
        {
            SelectedText.Unavailable => "selection-unavailable",
            SelectedText.NoSelection => "no-selection",
            SelectedText.SelectionChanged => "selection-changed",
            "无法从密码输入区域取词。" => "password-blocked",
            "读取选区超时，请重试或手动粘贴。" => "timeout",
            SelectedText.FocusChanged => "stale-focus",
            "前一个应用尚未响应，请稍后再试。" => "worker-busy",
            _ => "other-user-error"
        };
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
        if (type.GetString() == "text")
        {
            texts++;
            if (test.EndsWith("-selected") && root.GetProperty("text").GetString() == Sample.Target(test)) matches++;
        }
        Trace($"production Bridge.Post messages={shares}, text={texts}, exact={matches}");
    }

    private void Trace(string message)
    {
        Console.WriteLine(test + " " + message);
        File.AppendAllText(Path.Combine(folder, "trace.txt"), message + "\r\n");
    }

    private void State(string phase)
    {
        LocalFiles.AtomicWrite(Path.Combine(folder, "state.txt"), System.Text.Encoding.ASCII.GetBytes(phase + "\n"));
        Trace(phase);
    }

    private async Task Until(string label, Func<bool> condition, int seconds = 18)
    {
        var clock = Stopwatch.StartNew();
        while (!condition())
        {
            if (closing || source is { HasExited: true }) throw new ProbeFailure("Synthetic source closed.");
            if (clock.Elapsed.TotalSeconds > seconds) throw new ProbeFailure("Timeout at " + label);
            await Task.Delay(30);
        }
    }

    private async Task Initialize()
    {
        Isolated.Verify();
        await bridge.HandleAsync("""{"id":1,"action":"ready","payload":{}}""");
        if (!bridge.Ready || !acknowledged) throw new ProbeFailure("Bridge did not acknowledge startup.");
        Application.AddMessageFilter(this);
        AppDomain.CurrentDomain.FirstChanceException += Observe;
        File.WriteAllText(Path.Combine(folder, "shortcuts.json"), """{"Selection":"D","Region":"","Paused":false}""");
        tray = new DesktopTray(this, folder, SystemIcons.Application, _ => { });
        if (tray.IsActive(DesktopTray.SelectId, ('D' << 16) | 3))
            throw new InvalidOperationException("Ctrl+Alt+D registered before the workbench was ready.");
        tray.SetWorkbenchReady(true);
        registered = tray.IsActive(DesktopTray.SelectId, ('D' << 16) | 3);
        if (!registered || tray.IsActive(DesktopTray.RegionId, ('S' << 16) | 3))
            throw new ProbeFailure("Selection-only registration failed.");
        string run = Directory.GetParent(folder)!.Name;
        File.WriteAllText(Path.Combine(folder, "owner.txt"), Environment.ProcessId.ToString());
        source = Process.Start(new ProcessStartInfo(Environment.ProcessPath!)
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = AppContext.BaseDirectory,
            ArgumentList = { "--synthetic-child", Environment.ProcessId.ToString(), run, test }
        }) ?? throw new ProbeFailure("Failed to start sample.");
        await Until("separate process", () =>
        {
            source.Refresh();
            return source.MainWindowHandle != 0 && Isolated.GetWindowThreadProcessId(source.MainWindowHandle, out uint pid) != 0 &&
                pid == source.Id;
        });
        State("focus");
        string proof = Path.Combine(folder, "prepared");
        await Until("verified selection", () => File.Exists(proof));
        string[] values = File.ReadAllText(proof).Split(' ');
        if (values.Length != 2 || !nint.TryParse(values[0], out var window) || !nint.TryParse(values[1], out var input) ||
            window != source.MainWindowHandle || Isolated.GetWindowThreadProcessId(input, out uint owner) == 0 || owner != source.Id)
            throw new ProbeFailure("Unexpected selection owner.");
        target = new SelectionTarget(window, owner, input);
        await Task.Delay(180);
        Isolated.Verify();
        if (!target.Matches(SelectionReader.Foreground())) throw new ProbeFailure("Sample focus was lost.");
        prepared = armed = true;
        State("ready");
    }

    private bool PositiveControl()
    {
        string required = test.Replace("-empty", "-selected", StringComparison.Ordinal);
        string path = Path.Combine(Directory.GetParent(folder)!.FullName, required, "report.json");
        if (!File.Exists(path)) return false;
        using var report = JsonDocument.Parse(File.ReadAllText(path));
        var root = report.RootElement;
        return root.GetProperty("name").GetString() == required && root.GetProperty("passed").GetBoolean() &&
            root.GetProperty("matches").GetInt32() == 1;
    }

    private async Task RunCheck()
    {
        bool passed = false, complete = false;
        string reason = "not-started";
        SelectionTarget end = default;
        try
        {
            await Initialize();
            await Until("WM_HOTKEY", () => hotkeys != 0, 10);
            await Until("native action", () => dispatched != 0 && !capturing, 8);
            elapsed = timer.ElapsedMilliseconds;
            finished = started && !capturing;
            await Task.Delay(450);
            listening = false;
            File.WriteAllText(Path.Combine(folder, "check"), "");
            await Until("source recheck", () => File.Exists(Path.Combine(folder, "stable")), 6);
            stable = File.ReadAllText(Path.Combine(folder, "stable")) == "yes";
            end = SelectionReader.Foreground();
            if (test.EndsWith("-empty")) positive = PositiveControl();
            bool delivery = validTarget && hotkeys == 1 && dispatched == 1 && finished && stable;
            bool retained = target.Matches(end);
            bool exact = shares == 1 && texts == 1 && matches == 1 && error == "none" && end.Window == Handle;
            bool negative = retained && shares == 0 && (test == "password" ? error == "password-blocked" :
                positive && error == "no-selection");
            passed = delivery && (test.EndsWith("-selected") ? exact : negative);
            complete = true;
            reason = passed ? "ok" : !delivery ? "dispatch-or-selection-mismatch" :
                test.EndsWith("-empty") && !positive ? "missing-positive-control" :
                error == "none" ? "share-or-focus-mismatch" : error;
        }
        catch (Exception failure) { reason = Report.Reason(failure); }
        finally
        {
            armed = listening = false;
            AppDomain.CurrentDomain.FirstChanceException -= Observe;
            Application.RemoveMessageFilter(this);
            closing = true;
            if (end.Window == 0) end = SelectionReader.Foreground();
            var evidence = new
            {
                name = test, complete, passed, reason, arch = RuntimeInformation.ProcessArchitecture.ToString(),
                registered, prepared, stable, selectId = DesktopTray.SelectId, hotkeys, lParam = $"0x{modifiers:X}",
                validTarget, dispatched, started, finished, elapsedMs = elapsed, error,
                shares, texts, matches, positiveControl = test.EndsWith("-empty") ? (bool?)positive : null,
                sampleForeground = target.Available && end.Window == target.Window,
                sourceFocusRetained = target.Matches(end), receiverForeground = end.Window == Handle
            };
            string json = JsonSerializer.Serialize(evidence);
            File.WriteAllText(Path.Combine(folder, "report.json"), json);
            Trace(json);
            tray?.Dispose();
            bridge.Dispose();
            if (source is { HasExited: false })
            {
                source.CloseMainWindow();
                if (!source.WaitForExit(2500) && !source.HasExited) source.Kill();
            }
            source?.Dispose();
            ExitStatus = passed ? 0 : 1;
            State("done");
            Close();
        }
    }
}
