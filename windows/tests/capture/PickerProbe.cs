using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug.CaptureProbe;

internal sealed partial class Fixture
{
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint window, uint flag);
    [DllImport("user32.dll")] private static extern nint SendMessage(nint window, uint message, nint data, nint point);

    private readonly Bitmap pattern = new(192, 112, PixelFormat.Format24bppRgb);
    private readonly Panel patch = new() { Bounds = new(140, 132, 192, 112) };

    public Fixture(bool textBox)
    {
        sample = CreateSample(textBox);
        Text = "snug capture probe · synthetic";
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        ClientSize = new Size(472, 268);
        TopMost = true;
        MaximizeBox = false;
        for (int y = 0; y < pattern.Height; y++)
            for (int x = 0; x < pattern.Width; x++)
                pattern.SetPixel(x, y, Color.FromArgb(20 + x, 20 + y, (13 * x + 7 * y) & 255));
        patch.Paint += (_, e) => e.Graphics.DrawImageUnscaled(pattern, Point.Empty);
        Controls.AddRange([sample, masked, patch]);
        Disposed += (_, _) => pattern.Dispose();
    }

    public async Task CheckPicker(Report report)
    {
        foreach (string name in new[] { "cancel-escape", "cancel-right", "cancel-capture-loss", "cancel-tiny",
            "quick-drag", "reverse-drag" })
            await report.Check(name, () => PickAsync(name));
    }

    // Send only to this process's modal picker. Never move the system cursor,
    // synthesize global input or touch the clipboard. Deliver both coordinates
    // in one dispatch turn to reproduce a fast drag on a busy desktop.
    private static void Drive(RegionPicker picker, Rectangle area, string name)
    {
        if (!picker.Visible || picker.IsDisposed || !picker.IsHandleCreated || !picker.Modal ||
            picker.DialogResult != DialogResult.None || SelectionReader.Foreground().Window != picker.Handle)
            throw new ProbeFailure("Picker is not active.");
        var window = picker.Handle;
        Point from = area.Location, to = new(area.Right, area.Bottom);
        if (name == "reverse-drag") (from, to) = (to, from);
        if (name == "cancel-tiny") to = new(area.X + 3, area.Y + 10);
        nint PointData(Point screen)
        {
            var p = picker.PointToClient(screen);
            if (!picker.ClientRectangle.Contains(p)) throw new ProbeFailure("Point outside picker.");
            return (p.Y << 16) | (p.X & 0xffff);
        }
        SendMessage(window, 0x0201, 1, PointData(from)); // WM_LBUTTONDOWN
        if (!picker.Capture) throw new ProbeFailure("Mouse capture missing on down.");
        SendMessage(window, 0x0200, 1, PointData(to)); // WM_MOUSEMOVE
        if (!picker.Capture || picker.DialogResult != DialogResult.None || SelectionReader.Foreground().Window != window)
            throw new ProbeFailure("Picker lost focus or ended before the requested action.");
        switch (name)
        {
            case "cancel-escape": SendMessage(window, 0x0100, (int)Keys.Escape, 1); break;
            case "cancel-right": SendMessage(window, 0x0204, 3, PointData(to)); break;
            case "cancel-capture-loss": picker.Capture = false; break;
        }
        if ((name is "cancel-escape" or "cancel-right" or "cancel-capture-loss") &&
            picker.DialogResult != DialogResult.Cancel)
            throw new ProbeFailure("The requested action did not cancel the active drag.");
        // This late mouse-up must not turn a cancellation into a selection.
        SendMessage(window, 0x0202, 0, PointData(to));
        if (picker.Capture) throw new ProbeFailure("Mouse capture was not released.");
    }

    private async Task<string> PickAsync(string name)
    {
        Activate();
        patch.Refresh();
        await Task.Delay(100);
        var area = patch.RectangleToScreen(patch.ClientRectangle);
        using var picker = new RegionPicker();
        using var limit = new Timer { Interval = 8000 };
        limit.Tick += (_, _) => picker.DialogResult = DialogResult.Abort;
        Exception? failure = null;
        bool driven = false;
        picker.Shown += (_, _) => picker.BeginInvoke(() =>
        {
            try { Drive(picker, area, name); driven = true; }
            catch (Exception error) { failure = error; picker.DialogResult = DialogResult.Abort; }
        });
        limit.Start();
        var response = picker.ShowDialog(this);
        limit.Stop();
        if (failure != null) throw failure;
        if (!driven) throw new ProbeFailure("Picker closed before the test could perform the action.");
        if (name.StartsWith("cancel-", StringComparison.Ordinal))
        {
            if (response != DialogResult.Cancel || !picker.Selection.IsEmpty)
                throw new ProbeFailure("Expected cancellation and an empty rectangle.");
            return "Canceled. No pixels requested.";
        }
        if (response != DialogResult.OK || picker.Selection != area)
            throw new ProbeFailure($"Incorrect rectangle or dialog result ({response}).");
        await Task.Delay(110);
        Guest.Verify();
        CheckPatch(area);
        string uri = picker.CopySelection();
        const string header = "data:image/png;base64,";
        if (!uri.StartsWith(header, StringComparison.Ordinal)) throw new ProbeFailure("Expected a PNG data URI.");
        using var bytes = new MemoryStream(Convert.FromBase64String(uri[header.Length..]));
        using var result = new Bitmap(bytes);
        if (result.Size != pattern.Size) throw new ProbeFailure("Incorrect PNG size.");
        int errors = 0;
        for (int y = 0; y < pattern.Height; y++)
            for (int x = 0; x < pattern.Width; x++)
                if (result.GetPixel(x, y).ToArgb() != pattern.GetPixel(x, y).ToArgb()) errors++;
        if (errors != 0) throw new ProbeFailure($"PNG pixel mismatch count: {errors}.");
        return $"Verified all {result.Width * result.Height} synthetic PNG pixels.";
    }

    private void CheckPatch(Rectangle area)
    {
        if (!Visible || !patch.Visible || !TopMost || SelectionReader.Foreground().Window != Handle ||
            patch.RectangleToScreen(patch.ClientRectangle) != area || area.Size != pattern.Size ||
            !Screen.FromControl(patch).Bounds.Contains(area))
            throw new ProbeFailure("Synthetic surface is no longer visible.");
        for (int y = area.Top; y < area.Bottom; y += 4)
            for (int x = area.Left; x < area.Right; x += 4)
                if (GetAncestor(WindowFromPoint(new Point(x, y)), 2) != Handle)
                    throw new ProbeFailure("Another window obscures the synthetic surface.");
    }
}
