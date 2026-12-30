using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug.CaptureProbe;

internal sealed class ProbeFailure(string message) : Exception(message);

internal static class Guest
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern nint GetModuleHandle(string name);
    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern nint GetProcAddress(nint library, string symbol);

    public static bool Wine => GetProcAddress(GetModuleHandle("ntdll.dll"), "wine_get_version") != 0;

    private static void CheckWineNetwork()
    {
        bool loopback = false;
        foreach (var path in Directory.EnumerateDirectories(@"Z:\sys\class\net"))
        {
            if (Path.GetFileName(path) == "lo") loopback = true;
            else if (File.ReadAllText(Path.Combine(path, "operstate")).Trim() != "down")
                throw new ProbeFailure("A non-loopback interface is not down.");
        }
        if (!loopback) throw new ProbeFailure("Container loopback interface missing.");
        // A networkless Docker guest can still expose disabled kernel tunnel
        // devices. Check the effective IPv4 and IPv6 route tables separately.
        var ipv4 = File.ReadAllLines(@"Z:\proc\net\route");
        if (ipv4.Length == 0 || !ipv4[0].StartsWith("Iface", StringComparison.Ordinal) ||
            ipv4.Skip(1).Any(line => line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() != "lo"))
            throw new ProbeFailure("IPv4 route table unavailable or contains a non-loopback route.");
        var ipv6 = File.ReadAllLines(@"Z:\proc\net\ipv6_route");
        if (ipv6.Any(line => line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).LastOrDefault() != "lo"))
            throw new ProbeFailure("IPv6 route table contains a non-loopback route.");
    }

    public static void Verify()
    {
        if (!OperatingSystem.IsWindows() ||
            Environment.GetEnvironmentVariable("SNUG_DESKTOP_PROBE") != "DISPOSABLE-OFFLINE-VM")
            throw new ProbeFailure("Explicit disposable VM consent required.");
        if (Wine)
        {
            if (Environment.GetEnvironmentVariable("SNUG_XVFB_PROBE") != "ISOLATED-WINE-NETWORK-NONE" ||
                Environment.GetEnvironmentVariable("DISPLAY") != ":96" || !File.Exists(@"Z:\.dockerenv"))
                throw new ProbeFailure("Wine requires the isolated, networkless Xvfb container.");
            CheckWineNetwork();
            return;
        }
        if (!OperatingSystem.IsWindowsVersionAtLeast(10) || !Environment.UserInteractive ||
            Process.GetCurrentProcess().SessionId == 0)
            throw new ProbeFailure("An interactive Windows guest is required.");
        using var bios = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\BIOS");
        var identity = string.Join(' ', new[] { "SystemManufacturer", "SystemProductName", "BIOSVendor",
            "BaseBoardProduct", "SystemFamily" }.Select(k => bios?.GetValue(k) as string));
        string[] guests = ["QEMU", "KVM", "VMware", "VirtualBox", "Parallels", "Virtual Machine", "Hyper-V",
            "Virtual Platform", "Apple Virtualization", "Standard PC (Q35", "Standard PC (i440FX"];
        if (!guests.Any(k => identity.Contains(k, StringComparison.OrdinalIgnoreCase)))
            throw new ProbeFailure("Refusing unrecognized guest firmware.");
        if (NetworkInterface.GetAllNetworkInterfaces().Any(n => n.NetworkInterfaceType != NetworkInterfaceType.Loopback &&
            n.OperationalStatus == OperationalStatus.Up))
            throw new ProbeFailure("Disconnect the VM's network devices first.");
    }

    public static string NewOutput(string input)
    {
        if (!Path.IsPathFullyQualified(input) || input.StartsWith(@"\\", StringComparison.Ordinal))
            throw new ProbeFailure("Choose a new, guest-local result directory.");
        var path = Path.TrimEndingDirectorySeparator(Path.GetFullPath(input));
        var drive = new DriveInfo(Path.GetPathRoot(path)!);
        if (drive.DriveType != DriveType.Fixed || (Wine && !drive.Name.Equals(@"C:\", StringComparison.OrdinalIgnoreCase))
            || File.Exists(path) || Directory.Exists(path))
            throw new ProbeFailure("Results require a new directory on a fixed guest drive.");
        for (var parent = Directory.GetParent(path); parent != null; parent = parent.Parent)
            if (!parent.Exists || (parent.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new ProbeFailure("Use an existing guest-local parent directory without links.");
        return Directory.CreateDirectory(path).FullName;
    }
}

internal sealed class Report(string path, bool textBox)
{
    private readonly List<object> checks = [];
    private int failed;

    public async Task Check(string name, Func<Task<string>> action)
    {
        string detail;
        bool passed;
        try { Guest.Verify(); detail = await action(); passed = true; }
        catch (Exception error) { detail = Reason(error); passed = false; failed++; }
        checks.Add(new { name, passed, detail });
        Console.WriteLine($"{(passed ? "PASS" : "FAIL")} {name} {detail}");
        Save(false);
    }

    public static string Reason(Exception error) => error is ProbeFailure ? error.Message :
        $"{error.GetType().Name} 0x{error.HResult:X8}";

    public int Save(bool complete)
    {
        int result = failed == 0 ? 0 : 1;
        var json = JsonSerializer.Serialize(new
        {
            environment = Guest.Wine ? "wine-xvfb" : "windows-vm",
            selectionControl = textBox ? "TextBox" : "RichTextBox",
            arch = RuntimeInformation.ProcessArchitecture.ToString(), complete, failed, checks
        }, new JsonSerializerOptions { WriteIndented = true });
        File.WriteAllText(Path.Combine(path, "report.json"), json);
        return result;
    }
}
