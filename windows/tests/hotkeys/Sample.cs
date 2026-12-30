using Snug.CaptureProbe;
using Snug.DesktopProbe;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Snug;

internal static class Isolated
{
    public static void Verify()
    {
        // The linked Guest guard checks :96, Docker, explicit consent, loopback,
        // both route tables and disabled tunnel interfaces. Never permit native Windows.
        if (!OperatingSystem.IsWindows() || !Guest.Wine) throw new ProbeFailure("Wine-only check.");
        Guest.Verify();
        bool found = false;
        foreach (var process in Directory.EnumerateDirectories(@"Z:\proc"))
        {
            if (!int.TryParse(Path.GetFileName(process), out _)) continue;
            try
            {
                if (File.ReadAllText(Path.Combine(process, "comm")).Trim() == "Xvfb" &&
                    File.ReadAllText(Path.Combine(process, "cmdline")).Split('\0').Contains(":96"))
                { found = true; break; }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
        if (!found) throw new ProbeFailure("No Xvfb process for :96 in this container.");
    }

    [DllImport("user32.dll")] public static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(nint window, out uint processId);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(nint window, ref Point point);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint window, uint flag);
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] private static extern bool PostMessage(nint window, uint message, nint w, nint l);

    // Commands address only the separate, verified, synthetic child we just launched.
    // Neither hotkey nor mouse input is generated here.
    public static bool Command(Process child, nint window, nint data) =>
        !child.HasExited && GetWindowThreadProcessId(window, out uint id) != 0 && id == child.Id &&
        PostMessage(window, Sample.Command, Environment.ProcessId, data);

    public static bool Owns(nint window, Point point) =>
        window != 0 && GetAncestor(WindowFromPoint(point), 2) == window;
}

internal sealed class Sample : Form
{
    public static readonly Point Origin = new(144, 184);
    public static readonly Rectangle Patch = new(16, 16, 256, 144);
    public static readonly Color Alternate = Color.FromArgb(230, 36, 175);
    public const uint Command = 0x8000 + 173;
    private readonly int parent;
    private readonly bool alternate, passive;
    private bool armed;

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(nint window, nint order, int x, int y, int width, int height, uint flags);

    protected override bool ShowWithoutActivation => passive || base.ShowWithoutActivation;
    protected override CreateParams CreateParams
    {
        get
        {
            var style = base.CreateParams;
            if (passive) style.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            return style;
        }
    }

    public Sample(int parentId, bool cover, bool passive)
    {
        parent = parentId;
        alternate = cover;
        this.passive = passive;
        TopMost = passive;
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Text = cover ? "Snug Synthetic Replacement" : "Snug Synthetic Patch";
        Point initial = cover ? new Point(576, 500) : Origin;
        Bounds = new Rectangle(initial, new Size(288, 176));
        BackColor = cover ? Alternate : Color.FromArgb(170, 178, 191);
        DoubleBuffered = true;
        Shown += (_, _) => { Location = initial; Refresh(); if (!passive) Activate(); };
        var watchdog = new Timer { Interval = 1500 };
        watchdog.Tick += (_, _) =>
        {
            try { using var parent = Process.GetProcessById(parentId); if (parent.HasExited) Close(); }
            catch (ArgumentException) { Close(); }
        };
        watchdog.Start();
        Disposed += (_, _) => watchdog.Dispose();
    }

    protected override void WndProc(ref Message message)
    {
        // Even a brief activation disqualifies the passive fixture between
        // polls. The parent requires the child to stay alive until the end.
        if (armed && (message.Msg == 7 || message.Msg == 6 && (message.WParam & 0xffff) != 0))
            BeginInvoke(Close);
        if (alternate && message.Msg == Command && message.WParam == parent)
        {
            if (message.LParam == 0) { Hide(); return; }
            if (message.LParam == -1) { Close(); return; }
            int packed = (int)message.LParam;
            var where = new Point(packed & 0xffff, (packed >> 16) & 0xffff);
            if (!SystemInformation.VirtualScreen.Contains(new Rectangle(where, Size))) return;
            armed = passive;
            Location = where;
            Show();
            if (passive)
            {
                const uint NoSize = 0x0001, NoActivate = 0x0010, ShowWindow = 0x0040;
                if (!SetWindowPos(Handle, -1, where.X, where.Y, 0, 0, NoSize | NoActivate | ShowWindow))
                { Close(); return; }
            }
            else { Location = where; Activate(); }
            Refresh();
            return;
        }
        base.WndProc(ref message);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (alternate) return;
        foreach (var tile in Pattern.Tiles)
        {
            using var brush = new SolidBrush(tile.Color);
            var rect = tile.Area;
            rect.Offset(Patch.Location);
            e.Graphics.FillRectangle(brush, rect);
        }
    }

    public static int CountIncorrect(Bitmap actual)
    {
        if (actual.Size != Patch.Size) return -1;
        int wrong = 0;
        for (int y = 0; y < actual.Height; y++)
        for (int x = 0; x < actual.Width; x++)
        {
            for (int i = Pattern.Tiles.Length - 1; i >= 0; i--)
            {
                var tile = Pattern.Tiles[i];
                if (!tile.Area.Contains(x, y)) continue;
                if (actual.GetPixel(x, y).ToArgb() != tile.Color.ToArgb()) wrong++;
                break;
            }
        }
        return wrong;
    }
}
