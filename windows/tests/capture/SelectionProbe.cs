using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug.CaptureProbe;

internal sealed partial class Fixture : Form
{
    private readonly TextBoxBase sample;
    private readonly TextBox masked = new()
    {
        Bounds = new(16, 86, 440, 32), UseSystemPasswordChar = true, ReadOnly = true,
        ShortcutsEnabled = false, Text = "synthetic-value"
    };

    private static TextBoxBase CreateSample(bool textBox)
    {
        TextBoxBase input = textBox ? new TextBox() : new RichTextBox { DetectUrls = false };
        input.Bounds = new(16, 16, 440, 54);
        input.ReadOnly = true;
        input.ShortcutsEnabled = false;
        input.Text = "left | " + SelectionProbe.First + " | " + SelectionProbe.Second + " | right";
        return input;
    }

    public async Task CheckSelection(Report report)
    {
        SelectionTarget? selected = null, changed = null;
        foreach (string name in new[] { "selected", "changed", "empty", "password", "focus-changed" })
            await report.Check(name, async () =>
            {
                // Always run the caret test, then require both positive controls.
                var (detail, target) = await SelectAsync(name);
                if (name == "selected") selected = target;
                if (name == "changed") changed = target;
                if (name == "empty" && (selected != target || changed != target))
                    throw new ProbeFailure("Caret reported, but selected and changed must both pass on this control.");
                return detail;
            });
    }

    private async Task<(string Detail, SelectionTarget Target)> SelectAsync(string name)
    {
        Activate();
        TextBoxBase input = name == "password" ? masked : sample;
        string part = name == "changed" ? SelectionProbe.Second : SelectionProbe.First;
        int start = input == masked ? 0 : sample.Text.IndexOf(part, StringComparison.Ordinal);
        input.Focus();
        if (input == masked) input.SelectAll();
        else sample.Select(start, name == "empty" ? 0 : part.Length);
        await Task.Delay(100);
        if (!input.Focused || input.SelectionStart != start ||
            (input == masked && (masked.SelectionLength == 0 || masked.SelectionLength != masked.TextLength)) ||
            (input == sample && (name == "empty" ? sample.SelectionLength != 0 : sample.SelectedText != part)))
            throw new ProbeFailure("The test control could not establish the selection.");
        var target = SelectionReader.Foreground();
        if (target.Window != Handle || target.ProcessId != Environment.ProcessId || target.Focus != input.Handle)
            throw new ProbeFailure("The synthetic control does not own the foreground focus.");
        if (name == "focus-changed")
        {
            masked.Focus();
            await Task.Delay(100);
            if (!masked.Focused) throw new ProbeFailure("Could not change the focused control.");
        }
        return (await SelectionProbe.ReadAsync(name, target), target);
    }
}

// The real reader deliberately refuses its own process. Keep that guard intact:
// a second instance can inspect only this executable's verified fixture window.
internal static class SelectionProbe
{
    internal const string First = "选中文字🙂 Ω", Second = "第二段 42";

    public static async Task<string> ReadAsync(string name, SelectionTarget target)
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!)
        {
            UseShellExecute = false, CreateNoWindow = true,
            ArgumentList = { "--reader", name, target.ProcessId.ToString(), target.Window.ToString(), target.Focus.ToString() }
        };
        using var child = Process.Start(start) ?? throw new ProbeFailure("Cannot start reader.");
        try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(30)); }
        finally { if (!child.HasExited) child.Kill(); }
        if (child.ExitCode == 0) return name switch
        {
            "empty" => "Confirmed an empty selection on the focused control.",
            "password" => "Blocked by the password guard.",
            "focus-changed" => "Rejected the stale focus snapshot.",
            _ => "Exact selected text only."
        };
        throw new ProbeFailure(child.ExitCode switch
        {
            10 => "The foreground window or focused control changed.",
            11 => "No UI Automation selection available.",
            12 => "The password guard rejected an unexpected control.",
            13 => "UI Automation timeout.",
            14 => "Unexpected result from the selected range.",
            15 => "UserError while obtaining the selected range.",
            16 => "UI Automation runtime unavailable.",
            17 => "UI Automation COM provider failed.",
            18 => "An unexpected empty selection was reported.",
            19 => "The selected range changed or could not be verified.",
            64 => "Reader refused the environment or test target.",
            _ => $"Reader failed with code 0x{child.ExitCode:X8}."
        });
    }

    public static int Reader(string[] args)
    {
        if (args is not ["--reader", var name, var id, var window, var focus] ||
            name is not ("selected" or "changed" or "empty" or "password" or "focus-changed") ||
            !int.TryParse(id, out int pid) || !nint.TryParse(window, out nint hwnd) ||
            !nint.TryParse(focus, out nint input) || pid <= 0 || pid == Environment.ProcessId || input == 0)
            return 64;
        using var fixture = Process.GetProcessById(pid);
        if (fixture.MainModule?.FileName is not string path ||
            !path.Equals(Environment.ProcessPath, StringComparison.OrdinalIgnoreCase)) return 64;
        var target = new SelectionTarget(hwnd, (uint)pid, input);
        var active = SelectionReader.Foreground();
        if (active.Window != hwnd || active.ProcessId != pid || (active.Focus != input) != (name == "focus-changed"))
            return 10;
        try
        {
            string text = SelectionReader.ReadFromAsync(target).GetAwaiter().GetResult();
            return name switch
            {
                "selected" when text == First => 0,
                "changed" when text == Second => 0,
                _ => 14
            };
        }
        catch (UserError error)
        {
            return error.Message switch
            {
                SelectedText.NoSelection => name == "empty" ? 0 : 18,
                SelectedText.Unavailable => 11,
                SelectedText.SelectionChanged => 19,
                "无法从密码输入区域取词。" => name == "password" ? 0 : 12,
                SelectedText.FocusChanged => name == "focus-changed" ? 0 : 10,
                "读取选区超时，请重试或手动粘贴。" => 13,
                _ => 15
            };
        }
        catch (Exception error) when (error.GetBaseException() is DllNotFoundException or
            EntryPointNotFoundException or PlatformNotSupportedException or TypeLoadException) { return 16; }
        catch (COMException) { return 17; }
    }
}
