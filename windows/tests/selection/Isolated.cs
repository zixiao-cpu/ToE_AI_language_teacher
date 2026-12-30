using Snug.CaptureProbe;
using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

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
}
