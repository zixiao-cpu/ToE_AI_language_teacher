using System;
using System.Drawing;

namespace Snug.DesktopProbe;

internal static class Pattern
{
    // Browser object-fit:contain can letterbox the image. Check both the colored
    // centers and the dark rim on every side, in physical screen coordinates.
    public static readonly (Rectangle Area, Color Color)[] Tiles =
    [
        (new(0, 0, 256, 144), Color.FromArgb(28, 36, 54)),
        (new(12, 10, 116, 62), Color.FromArgb(232, 52, 71)),
        (new(128, 10, 116, 62), Color.FromArgb(18, 195, 124)),
        (new(12, 72, 116, 62), Color.FromArgb(46, 98, 223)),
        (new(128, 72, 116, 62), Color.FromArgb(251, 184, 40)),
        (new(116, 60, 24, 24), Color.White)
    ];

    // Every tile changes on the second capture. A repeat of the first PNG
    // must not pass even when the crop and the browser scale are identical.
    private static readonly Color[] FastColors =
    [
        Color.FromArgb(83, 31, 112),
        Color.FromArgb(18, 192, 235),
        Color.FromArgb(253, 106, 46),
        Color.FromArgb(193, 54, 208),
        Color.FromArgb(110, 218, 72),
        Color.Black
    ];

    public static Color ColorFor(int tile, bool fast) => fast ? FastColors[tile] : Tiles[tile].Color;

    private static int TileAt(int x, int y)
    {
        for (int i = Tiles.Length - 1; i >= 0; i--)
            if (Tiles[i].Area.Contains(x, y)) return i;
        return -1;
    }

    public static bool Exact(int width, int height, Func<int, int, Color> pixel, bool fast = false)
    {
        if (width != 256 || height != 144) return false;
        for (int y = 0; y < height; y++)
            for (int x = 0; x < width; x++)
                if (ColorFor(TileAt(x, y), fast).ToArgb() != pixel(x, y).ToArgb()) return false;
        return true;
    }

    public static bool Matches(int width, int height, Func<int, int, Color> pixel, bool fast = false)
    {
        double scale = Math.Min(width / 256d, height / 144d);
        if (scale < 0.5) return false;
        double left = (width - 256 * scale) / 2, top = (height - 144 * scale) / 2;
        bool ColorAt(int x, int y, int tile)
        {
            Color actual = pixel((int)(left + scale * x), (int)(top + scale * y));
            Color expected = ColorFor(tile, fast);
            return Math.Abs(actual.R - expected.R) <= 22 && Math.Abs(actual.G - expected.G) <= 22 &&
                   Math.Abs(actual.B - expected.B) <= 22;
        }
        // A CSS-scaled preview can interpolate colors along tile boundaries.
        // Check a dense grid of solid interiors plus the entire rim away from corners.
        for (int x = 16; x <= 240; x += 2)
            if (!ColorAt(x, 5, 0) || !ColorAt(x, 139, 0)) return false;
        for (int y = 16; y <= 128; y += 2)
            if (!ColorAt(6, y, 0) || !ColorAt(250, y, 0)) return false;
        for (int y = 16; y <= 128; y += 2)
        for (int x = 18; x <= 238; x += 2)
        {
            int tile = TileAt(x, y);
            if (TileAt(x - 4, y - 4) == tile && TileAt(x + 4, y - 4) == tile &&
                TileAt(x - 4, y + 4) == tile && TileAt(x + 4, y + 4) == tile &&
                !ColorAt(x, y, tile)) return false;
        }
        // Interior samples alone can accept a crop displaced by four source
        // pixels. Bracket each transition on both axes in rendered pixels,
        // allowing subpixel rounding and interpolation at the transition.
        bool Edge(int x, int y, bool across, int before, int after)
        {
            int cx = (int)Math.Round(left + scale * x);
            int cy = (int)Math.Round(top + scale * y);
            var a = across ? pixel(cx - 2, cy) : pixel(cx, cy - 2);
            var b = across ? pixel(cx + 1, cy) : pixel(cx, cy + 1);
            Color first = ColorFor(before, fast), second = ColorFor(after, fast);
            static int Distance(Color p, Color q) => Math.Abs(p.R - q.R) +
                Math.Abs(p.G - q.G) + Math.Abs(p.B - q.B);
            return Distance(a, first) < Distance(a, second) && Distance(b, second) < Distance(b, first);
        }
        return Edge(12, 36, true, 0, 1) && Edge(128, 36, true, 1, 2) && Edge(244, 36, true, 2, 0) &&
               Edge(64, 10, false, 0, 1) && Edge(64, 72, false, 1, 3) && Edge(64, 134, false, 3, 0);
    }
}
