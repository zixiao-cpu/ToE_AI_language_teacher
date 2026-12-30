using Snug.CaptureProbe;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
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
            if (args.Length is not (3 or 4) || args[^2].Length is < 1 or > 60 ||
                args[^2].Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('_' or '-')) ||
                args[^1] is not ("text-selected" or "rich-selected" or "text-empty" or "rich-empty" or "password"))
                throw new ProbeFailure("Invalid lab name or case.");
            if (Environment.ProcessPath is not string exe || !string.Equals(Path.GetDirectoryName(exe), @"C:\lab", StringComparison.OrdinalIgnoreCase))
                throw new ProbeFailure("Run from guest-local C:\\lab only.");
            string folder = Path.Combine(@"C:\lab", args[^2], args[^1]);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            ApplicationConfiguration.Initialize();
            if (SystemInformation.VirtualScreen != new Rectangle(0, 0, 1440, 900))
                throw new ProbeFailure("Expected 1440x900 Xvfb.");
            if (args is ["--synthetic-child", var parent, _, _] && int.TryParse(parent, out int pid))
            {
                using var host = Process.GetProcessById(pid);
                if (pid == Environment.ProcessId || !string.Equals(host.MainModule?.FileName, exe, StringComparison.OrdinalIgnoreCase) ||
                    !Directory.Exists(folder) || File.ReadAllText(Path.Combine(folder, "owner.txt")) != parent)
                    throw new ProbeFailure("Non-fixture parent refused.");
                using var fixture = new Sample(host, folder, args[^1]);
                Application.Run(fixture);
                return 0;
            }
            if (args is not ["--isolated-vm", _, _]) throw new ProbeFailure("Unsupported mode.");
            using var main = new MainWindow(Guest.NewOutput(folder), args[^1]);
            Application.Run(main);
            return main.ExitStatus;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("REFUSED " + Report.Reason(error));
            return 64;
        }
    }
}

internal sealed class Sample : Form
{
    internal const string TextPart = "TextBox 精确选区 🙂 Ω", RichPart = "RichTextBox 仅此一段 🙂 λ";
    internal static string Target(string test) => test.StartsWith("rich-") ? RichPart : TextPart;
    internal static string Title(string test) => "Snug Selection Fixture " + test;

    public Sample(Process host, string folder, string test)
    {
        Text = Title(test);
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        StartPosition = FormStartPosition.Manual;
        Bounds = new Rectangle(145, 160, 530, 146);
        MaximizeBox = false;
        bool password = test == "password", empty = test.EndsWith("-empty");
        TextBoxBase input = test.StartsWith("rich-") ? new RichTextBox { DetectUrls = false } :
            new TextBox { UseSystemPasswordChar = password };
        input.ReadOnly = true;
        input.ShortcutsEnabled = false;
        input.Bounds = new Rectangle(16, 25, 490, 60);
        string chosen = password ? "synthetic-only" : Target(test);
        input.Text = password ? chosen : "outer-left [" + chosen + "] outer-right";
        Controls.Add(input);
        int start = password ? 0 : input.Text.IndexOf(chosen, StringComparison.Ordinal);
        int count = empty ? 0 : chosen.Length;
        bool Selected() => input.SelectionStart == start && input.SelectionLength == count &&
            (password || input.SelectedText == (empty ? "" : chosen));
        var timer = new Timer { Interval = 80 };
        bool armed = false, ended = false;
        timer.Tick += (_, _) =>
        {
            if (host.HasExited) { Close(); return; }
            if (!armed && File.Exists(Path.Combine(folder, "go")))
            {
                Isolated.Verify();
                Activate();
                input.Focus();
                input.Select(start, count);
                if (!input.Focused || Isolated.GetForegroundWindow() != Handle) return;
                if (!Selected()) throw new ProbeFailure("Synthetic selection did not match the sample.");
                LocalFiles.AtomicWrite(Path.Combine(folder, "prepared"), System.Text.Encoding.ASCII.GetBytes($"{Handle} {input.Handle}"));
                armed = true;
            }
            if (armed && !ended && File.Exists(Path.Combine(folder, "check")))
            {
                LocalFiles.AtomicWrite(Path.Combine(folder, "stable"), Selected() ? "yes"u8.ToArray() : "no"u8.ToArray());
                ended = true;
            }
        };
        Shown += (_, _) => { Activate(); timer.Start(); };
        Disposed += (_, _) => timer.Dispose();
    }
}
