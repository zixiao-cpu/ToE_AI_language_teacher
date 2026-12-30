using System;
using System.Drawing;
using System.Windows.Forms;

namespace Snug.DesktopProbe;

internal sealed class Fixture : Form
{
    private const string Prefix = "LEFT | ";
    public readonly string Selection = "Snug-" + Guid.NewGuid().ToString("N")[..8] + " 汉字 Ω";
    public readonly RichTextBox Sample = new() { Bounds = new(24, 42, 432, 58), Multiline = true, DetectUrls = false };
    public readonly TextBox Masked = new() { Bounds = new(24, 110, 432, 30), UseSystemPasswordChar = true, Text = "synthetic-only" };
    private readonly PictureBox pattern = new() { Bounds = new(112, 154, 256, 144) };
    private bool fastPatch;
    public Rectangle Patch => pattern.RectangleToScreen(pattern.ClientRectangle);
    public Point GrabPoint => PointToScreen(new Point(12, 12));

    public Fixture()
    {
        AutoScaleMode = AutoScaleMode.None;
        Text = "snug QA - offline samples";
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        ClientSize = new(480, 318);
        Sample.Text = $"{Prefix}{Selection} | RIGHT";
        pattern.Paint += (_, e) =>
        {
            for (int i = 0; i < Pattern.Tiles.Length; i++)
            {
                using var brush = new SolidBrush(Pattern.ColorFor(i, fastPatch));
                e.Graphics.FillRectangle(brush, Pattern.Tiles[i].Area);
            }
        };
        Controls.AddRange([
            new Label { Bounds = new(24, 10, 432, 28), Text = "Synthetic selection / password / capture target" },
            Sample, Masked, pattern
        ]);
    }

    public void PreparePatch(bool fast)
    {
        fastPatch = fast;
        pattern.Refresh();
    }

    public void SelectSample(bool masked, bool empty)
    {
        TextBoxBase input = masked ? Masked : Sample;
        int start = masked ? 0 : Prefix.Length;
        int length = masked ? Masked.TextLength : empty ? 0 : Selection.Length;
        if (masked && length == 0) throw new CheckFailed("Synthetic input unavailable.");
        input.Focus();
        if (masked) Masked.SelectAll();
        else Sample.Select(start, length);
        if (!input.Focused || input.SelectionStart != start || input.SelectionLength != length ||
            (!masked && !empty && Sample.SelectedText != Selection))
            throw new CheckFailed("Cannot select the synthetic text.");
    }
}
