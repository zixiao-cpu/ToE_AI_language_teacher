using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Snug.DesktopProbe;

internal sealed class CheckFailed(string reason) : Exception(reason);

internal sealed record Options(string App, string Output, int Timeout, bool CaptureOnly)
{
    public string Scope => CaptureOnly ? "capture-only" : "full";

    internal static (int Timeout, bool CaptureOnly) ParseFlags(string[] args)
    {
        const string usage = @"Usage: Snug.DesktopProbe.exe --isolated-vm C:\lab\toe-AI.exe C:\lab\results [--timeout-seconds 300] [--capture-only]";
        int timeout = 300;
        bool captureOnly = false, hasTimeout = false;
        if (args.Length < 3 || args[0] != "--isolated-vm") throw new CheckFailed(usage);
        for (int i = 3; i < args.Length; i++)
        {
            if (args[i] == "--capture-only" && !captureOnly) captureOnly = true;
            else if (args[i] == "--timeout-seconds" && !hasTimeout && ++i < args.Length &&
                int.TryParse(args[i], NumberStyles.None, CultureInfo.InvariantCulture, out timeout) &&
                timeout is >= 60 and <= 1800) hasTimeout = true;
            else throw new CheckFailed(usage);
        }
        return (timeout, captureOnly);
    }

    public static Options Parse(string[] args)
    {
        var (timeout, captureOnly) = ParseFlags(args);
        if (Environment.GetEnvironmentVariable("SNUG_DESKTOP_PROBE") != "DISPOSABLE-OFFLINE-VM")
            throw new CheckFailed("Requires explicit consent in a disposable offline VM.");
        // Refuse before opening a path or creating any evidence on an unknown desktop.
        RequireGuest();
        return new(LocalPath(args[1]), LocalPath(args[2]), timeout, captureOnly);
    }

    private static string LocalPath(string path)
    {
        if (!Path.IsPathFullyQualified(path) || path.Length < 3 || !char.IsAsciiLetter(path[0]) || path[1] != ':')
            throw new CheckFailed("Use an absolute guest-local path.");
        var full = Path.GetFullPath(path);
        var drive = new DriveInfo(Path.GetPathRoot(full)!);
        if (drive.DriveType is not (DriveType.Fixed or DriveType.CDRom or DriveType.Removable))
            throw new CheckFailed("Only a local virtual drive is allowed.");
        var parts = new Stack<DirectoryInfo>();
        for (var dir = new DirectoryInfo(full); dir != null; dir = dir.Parent) parts.Push(dir);
        foreach (var dir in parts)
            if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new CheckFailed("Guest paths must not use links or junctions.");
        return full;
    }

    public static void RequireOffline()
    {
        if (NetworkInterface.GetAllNetworkInterfaces().Any(adapter =>
            adapter.NetworkInterfaceType != NetworkInterfaceType.Loopback &&
            adapter.OperationalStatus == OperationalStatus.Up))
            throw new CheckFailed("Disconnect every VM network adapter before testing.");
    }

    private static void RequireGuest()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10) || !Environment.UserInteractive ||
            Process.GetCurrentProcess().SessionId == 0)
            throw new CheckFailed("A signed-in disposable Windows VM is required.");
        using var bios = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\BIOS");
        string description = string.Join(" ", new[] { "SystemManufacturer", "SystemProductName",
            "BIOSVendor", "BaseBoardProduct", "SystemFamily" }.Select(key => bios?.GetValue(key) as string));
        string[] virtualMachines = [ "QEMU", "KVM", "VMware", "VirtualBox", "Parallels", "Virtual Machine",
            "Hyper-V", "Virtual Platform", "Apple Virtualization", "Standard PC (Q35", "Standard PC (i440FX" ];
        if (!virtualMachines.Any(tag => description.Contains(tag, StringComparison.OrdinalIgnoreCase)))
            throw new CheckFailed("Unrecognized guest firmware. Refusing desktop access.");
        RequireOffline();
    }

    public void CheckAppAndProfile()
    {
        if (!File.Exists(App) || !Path.GetFileName(App).Equals("toe-AI.exe", StringComparison.OrdinalIgnoreCase) ||
            (File.GetAttributes(App) & FileAttributes.ReparsePoint) != 0)
            throw new CheckFailed("Expected a local unpacked toe-AI.exe.");
        if (Process.GetProcessesByName("toe-AI").Length != 0 || Process.GetProcessesByName("snug").Length != 0)
            throw new CheckFailed("An existing toe-AI or legacy snug process was detected. Use a fresh VM.");

        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrEmpty(local)) throw new CheckFailed("Guest profile is unavailable.");
        string profile = LocalPath(Path.Combine(local, "snug"));
        string marker = Path.Combine(profile, ".snug-qa-disposable");
        if (Directory.Exists(profile))
        {
            if ((File.GetAttributes(profile) & FileAttributes.ReparsePoint) != 0 ||
                !File.Exists(marker) || (File.GetAttributes(marker) & FileAttributes.ReparsePoint) != 0 ||
                new FileInfo(marker).Length != 0)
                throw new CheckFailed("Existing profile detected. Only an empty test account is supported.");
        }
        else
        {
            Directory.CreateDirectory(profile);
            using var file = new FileStream(marker, FileMode.CreateNew);
        }
    }
}

internal sealed class Report(Options options)
{
    private static readonly string[] TextStages = ["selection", "empty-selection", "password"];
    private readonly List<string> passed = [];
    private readonly Stopwatch timer = Stopwatch.StartNew();
    private readonly List<object> events = [];
    public string Stage { get; private set; } = "preflight";
    public string? Digest { get; private set; }
    public int Code { get; private set; } = 1;
    public string PathFor(string file) => Path.Combine(options.Output, file);

    public void Identify()
    {
        using var file = File.OpenRead(options.App);
        Digest = Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant();
        Pass($"Scope={options.Scope}, Windows {Environment.OSVersion.Version} / {RuntimeInformation.OSArchitecture}, toe-AI.exe SHA256 {Digest}");
    }

    public void Begin(string stage) { Stage = stage; Log("RUN", stage); }
    public void Pass(string detail)
    {
        if (passed.LastOrDefault() != Stage) passed.Add(Stage);
        Log("PASS", detail);
    }
    public void Finish(Exception? failure)
    {
        string[] expected = ["preflight", "startup", "webview",
            ..(options.CaptureOnly ? new[] { "capture-baseline" } : TextStages),
            "escape-cancel", "right-cancel", "capture", "fast-drag", "exit"];
        if (failure == null && !passed.SequenceEqual(expected))
            failure = new CheckFailed("Incomplete stage sequence for " + options.Scope + ".");
        Code = failure == null ? 0 : Stage == "preflight" ? 64 : 1;
        string detail = failure switch
        {
            null when options.CaptureOnly => "Capture-only checks passed. Selection, empty selection and password checks were not run.",
            null => "All desktop checks passed.",
            CheckFailed => failure.Message,
            _ => $"{failure.GetType().Name} 0x{failure.HResult:X8}"
        };
        Log(Code != 0 ? "FAIL" : options.CaptureOnly ? "CAPTURE_ONLY_COMPLETE" : "COMPLETE", detail);
    }

    private void Log(string result, string detail)
    {
        long ms = timer.ElapsedMilliseconds;
        events.Add(new { ms, stage = Stage, result, detail });
        string line = $"{ms,7} ms [{result}] {Stage} {detail}";
        Console.WriteLine(line);
        File.AppendAllText(PathFor("report.txt"), line + Environment.NewLine, Encoding.UTF8);
        File.WriteAllText(PathFor("report.json"), JsonSerializer.Serialize(new
        {
            scope = options.Scope, skippedStages = options.CaptureOnly ? TextStages : Array.Empty<string>(),
            fullSuitePassed = result == "COMPLETE",
            result = result is "FAIL" or "COMPLETE" or "CAPTURE_ONLY_COMPLETE" ? result : "RUNNING", exitCode = Code,
            windows = Environment.OSVersion.Version.ToString(), architecture = RuntimeInformation.OSArchitecture.ToString(),
            appSha256 = Digest, timeoutSeconds = options.Timeout, events
        }, new JsonSerializerOptions { WriteIndented = true }));
    }
}
