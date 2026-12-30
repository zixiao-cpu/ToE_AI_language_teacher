using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Snug;

// A real selection rectangle over the desktop. No pixels are copied before mouse-up.
internal sealed class RegionPicker : Form
{
    private readonly Rectangle desktop = SystemInformation.VirtualScreen;
    private readonly RegionDrag drag;
    private Point current;
    private Rectangle hintArea;
    public Rectangle Selection { get; private set; }

    public RegionPicker()
    {
        drag = new RegionDrag(desktop);
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        MaximumSize = desktop.Size;
        Bounds = desktop;
        TopMost = true;
        ShowInTaskbar = false;
        DoubleBuffered = true;
        Cursor = Cursors.Cross;
        BackColor = Color.FromArgb(7, 14, 28);
        Opacity = 0.42;
        KeyPreview = true;
        Shown += (_, _) =>
        {
            Bounds = desktop;
            current = Cursor.Position;
            hintArea = Screen.FromPoint(current).WorkingArea;
            Activate();
            Invalidate();
        };
        KeyDown += (_, e) => { if (e.KeyCode == Keys.Escape) CancelSelection(); };
        Deactivate += (_, _) => { if (Visible) CancelSelection(); };
    }

    private void CancelSelection()
    {
        if (DialogResult != DialogResult.None) return;
        drag.Cancel();
        DialogResult = DialogResult.Cancel;
        Capture = false;
    }

    protected override void OnMouseCaptureChanged(EventArgs e)
    {
        base.OnMouseCaptureChanged(e);
        if (!Capture && drag.Start.HasValue) CancelSelection();
    }

    protected override void WndProc(ref Message m)
    {
        const int DisplayChanged = 0x007e;
        if (m.Msg == DisplayChanged && Visible) CancelSelection();
        base.WndProc(ref m);
    }

    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        // The overlay uses physical virtual-screen coordinates, including negative origins.
        e.Cancel = true;
        if (desktop != SystemInformation.VirtualScreen) CancelSelection();
        else Bounds = desktop;
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button == MouseButtons.Right) { CancelSelection(); return; }
        if (e.Button != MouseButtons.Left) return;
        // Use coordinates recorded with each event. During a fast drag the
        // live cursor may already be at the release point when down is handled.
        current = PointToScreen(e.Location);
        if (drag.Begin(current)) Capture = true;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        current = PointToScreen(e.Location);
        var next = Screen.FromPoint(current).WorkingArea;
        if (drag.Start.HasValue || hintArea != next) Invalidate();
        hintArea = next;
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left || !drag.Start.HasValue) return;
        Selection = drag.Finish(PointToScreen(e.Location), SystemInformation.VirtualScreen);
        DialogResult = Selection.IsEmpty ? DialogResult.Cancel : DialogResult.OK;
        Capture = false;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        string message = "拖动框选图片   ·   Esc 或右键取消";
        if (drag.Start is Point start)
        {
            Rectangle rect = RectangleToClient(DesktopGeometry.Between(start, current));
            using var border = new Pen(Color.White, 3);
            e.Graphics.DrawRectangle(border, rect);
            message = $"{rect.Width} × {rect.Height}    ·    松开完成";
        }
        var area = RectangleToClient(hintArea);
        area.Height = 96;
        using var font = new Font(Font.FontFamily, 15,
            Font.FontFamily.IsStyleAvailable(FontStyle.Bold) ? FontStyle.Bold : FontStyle.Regular);
        TextRenderer.DrawText(e.Graphics, message, font, area, Color.White,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
    }

    [DllImport("user32.dll")]
    private static extern nint WindowFromPoint(Point point);

    [DllImport("user32.dll")]
    private static extern nint GetAncestor(nint window, uint flags);

    public CaptureWindows WindowsUnderSelection()
    {
        DesktopGeometry.CheckCapture(Selection, desktop);
        return new CaptureWindows(Selection, point =>
        {
            const uint Root = 2; // GA_ROOT
            nint window = WindowFromPoint(point);
            if (window == 0) return 0;
            nint root = GetAncestor(window, Root);
            return root == 0 ? window : root;
        });
    }

    public string CopySelection()
    {
        if (desktop != SystemInformation.VirtualScreen)
            throw new UserError("显示区域已变化，请重新框选。");
        return CopyRegion(Selection);
    }

    public static string CopyRegion(Rectangle area)
    {
        DesktopGeometry.CheckCapture(area, SystemInformation.VirtualScreen);
        using var bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(bitmap))
            graphics.CopyFromScreen(area.Location, Point.Empty, area.Size, CopyPixelOperation.SourceCopy);
        using var encoded = new MemoryStream();
        bitmap.Save(encoded, ImageFormat.Png);
        return LocalFiles.ImageData(encoded.ToArray());
    }
}
