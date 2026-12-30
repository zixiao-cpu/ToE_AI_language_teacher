using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace Snug.DesktopProbe;

// Only used after the guest-only checks. Never send a fabricated WM_HOTKEY or
// post to an arbitrary handle. Windows must dispatch the real registered key.
internal static class Desktop
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Kind; public Payload Data; }
    [StructLayout(LayoutKind.Explicit)]
    private struct Payload
    {
        [FieldOffset(0)] public KeyInput Key;
        [FieldOffset(0)] public MouseInput Mouse;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyInput { public ushort Vk, Scan; public uint Flags, Time; public nuint Extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int X, Y; public uint Data, Flags, Time; public nuint Extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Bounds { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThread
    {
        public int Size, Flags;
        public nint Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Bounds CaretArea;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, [In] Input[] inputs, int size);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint window, uint flag);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out uint pid);
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint id, ref GuiThread info);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(nint window, out Bounds rectangle);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint window, out Bounds rectangle);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(nint window, ref Point origin);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(nint window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(nint window, int id);

    public static nint Foreground => GetForegroundWindow();
    public static bool OwnedBy(nint window, int process) =>
        window != 0 && GetWindowThreadProcessId(window, out uint pid) != 0 && pid == process;

    public static bool Covers(nint window, Rectangle area) =>
        GetWindowRect(window, out var r) && Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom).Contains(area);

    public static bool Capturing(nint window)
    {
        var info = new GuiThread { Size = Marshal.SizeOf<GuiThread>() };
        uint id = GetWindowThreadProcessId(window, out _);
        return id != 0 && GetGUIThreadInfo(id, ref info) && info.Capture == window;
    }

    public static Rectangle Client(nint window)
    {
        var origin = Point.Empty;
        if (!GetClientRect(window, out var r) || !ClientToScreen(window, ref origin))
            throw new CheckFailed("No client area.");
        return new Rectangle(origin, new Size(r.Right, r.Bottom));
    }

    public static bool OwnsPoint(nint window, Point point) =>
        window != 0 && GetAncestor(WindowFromPoint(point), 2 /* GA_ROOT */) == window;

    public static void Move(nint window, Point point)
    {
        Options.RequireOffline();
        if (!OwnsPoint(window, point) || !SetCursorPos(point.X, point.Y))
            throw new CheckFailed("Mouse target is not on the expected window.");
    }

    private static Input Key(Keys key, bool up = false) =>
        new() { Kind = 1, Data = new() { Key = new() { Vk = (ushort)key, Flags = up ? 2u : 0u } } };
    private static Input Mouse(uint flags) => new() { Data = new() { Mouse = new() { Flags = flags } } };

    private static void Send(params Input[] inputs)
    {
        if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) != inputs.Length)
            throw new CheckFailed($"Windows refused SendInput ({Marshal.GetLastWin32Error()}).");
    }

    public static void Press(nint window, Keys key)
    {
        Options.RequireOffline();
        if (Foreground != window || !IsWindowVisible(window))
            throw new CheckFailed("The expected test window lost focus.");
        foreach (int modifier in new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C })
            if (GetAsyncKeyState(modifier) < 0) throw new CheckFailed("A modifier is already held.");
        if (key == Keys.Escape) Send(Key(key), Key(key, true));
        else if (key is Keys.D or Keys.S)
            Send(Key(Keys.ControlKey), Key(Keys.Menu), Key(key), Key(key, true), Key(Keys.Menu, true), Key(Keys.ControlKey, true));
        else throw new CheckFailed("Unsupported key.");
    }

    public static void Click(nint window, bool right = false)
    {
        Options.RequireOffline();
        if (!OwnsPoint(window, Cursor.Position)) throw new CheckFailed("Click target lost.");
        Send(Mouse(right ? 8u : 2u), Mouse(right ? 16u : 4u));
    }

    public static void DragStart(nint window)
    {
        Options.RequireOffline();
        if (Foreground != window || !OwnsPoint(window, Cursor.Position))
            throw new CheckFailed("Capture overlay lost focus.");
        Send(Mouse(2));
    }
    public static void DragEnd() => Send(Mouse(4));

    public static void FastDrag(nint window, Point end)
    {
        Options.RequireOffline();
        if (Foreground != window || !OwnsPoint(window, Cursor.Position) || !OwnsPoint(window, end))
            throw new CheckFailed("Fast drag must remain inside the picker.");
        var screen = SystemInformation.VirtualScreen;
        static int Absolute(int offset, int size) => (int)Math.Clamp((offset * 65536L + 32768) / size, 0, 65535);
        // In one Windows input batch the pointer can reach the endpoint before
        // the app handles mouse-down. It must use the coordinates of each event.
        var move = Mouse(0xC001); // MOVE | VIRTUALDESK | ABSOLUTE
        move.Data.Mouse.X = Absolute(end.X - screen.Left, screen.Width);
        move.Data.Mouse.Y = Absolute(end.Y - screen.Top, screen.Height);
        try { Send(Mouse(2), move, Mouse(4)); }
        catch { if (GetAsyncKeyState(1) < 0) DragEnd(); throw; }
    }

    // Crop evidence to the test app or the synthetic sample. Never save the
    // full virtual screen, even when the picker itself fills that screen.
    public static Bitmap Pixels(nint window, Rectangle area)
    {
        Options.RequireOffline();
        if (area.Width < 1 || area.Height < 1 || !Client(window).Contains(area) ||
            !SystemInformation.VirtualScreen.Contains(area) || !IsWindowVisible(window))
            throw new CheckFailed("The evidence crop is outside the test window.");
        for (int y = area.Top; y < area.Bottom; y += 16)
            for (int x = area.Left; x < area.Right; x += 16)
                if (!OwnsPoint(window, new Point(x, y))) throw new CheckFailed("Evidence crop obscured by another window.");
        var bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
        try
        {
            using var graphics = Graphics.FromImage(bitmap);
            graphics.CopyFromScreen(area.Location, Point.Empty, area.Size, CopyPixelOperation.SourceCopy);
            return bitmap;
        }
        catch { bitmap.Dispose(); throw; }
    }
}
