using System;
using System.Drawing;
using System.IO;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;

namespace Snug;

internal sealed class AccountProtection : IKeyProtection
{
    public byte[] Protect(byte[] plain, byte[] entropy) =>
        ProtectedData.Protect(plain, entropy, DataProtectionScope.CurrentUser);

    public byte[] Unprotect(byte[] encrypted, byte[] entropy) =>
        ProtectedData.Unprotect(encrypted, entropy, DataProtectionScope.CurrentUser);
}

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args is ["--self-test-core"]) return CoreCheck.Run();
        if (args is ["--self-test-dpapi"]) return CoreCheck.CheckDpapi();
        if (args is not ([] or ["--self-test"] or ["--self-test-window"])) return 64;
        if (!SelfTestProfile.CanStart(args, () => Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER")))
            return WebViewStartup.Profile;
        return RunDesktop(args.Length == 1, args is ["--self-test-window"]);
    }

    // Allow the package verifier to run before loading WinForms, WebView2 or UI Automation.
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int RunDesktop(bool test, bool windowOnly)
    {
        DirectoryInfo? temporary = null;
        int result = 1;
        bool completed = false;
        try
        {
            ApplicationConfiguration.Initialize();
            using var uiFont = InstalledUiFont();
            if (uiFont != null) Application.SetDefaultFont(uiFont);
            using var account = WindowsIdentity.GetCurrent();
            string? name = test ? null : @"Local\snug.Desktop." + account.User?.Value;
            using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, name, out bool first);
            if (!first)
            {
                activate.Set();
                return 0;
            }

            // Keep the legacy folder and activation event so old and new builds share one profile.
            string data = test ? (temporary = Directory.CreateTempSubdirectory("snug-check-")).FullName :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "snug");
            Directory.CreateDirectory(data);
            using var window = new MainWindow(data, test, windowOnly);
            var wait = ThreadPool.RegisterWaitForSingleObject(activate,
                (_, _) => window.Schedule(window.BringUp), null, Timeout.Infinite, false);
            try { Application.Run(window); }
            finally { wait.Unregister(null); }
            result = window.ExitStatus;
            completed = test && !windowOnly && window.WebViewCheckCompleted;
        }
        catch (Exception)
        {
            if (!test)
                MessageBox.Show("无法启动 toe-AI。请确认当前 Windows 账户有本机数据目录的写入权限，并检查 WebView2 运行时。",
                    "toe-AI", MessageBoxButtons.OK, MessageBoxIcon.Error);
            result = 1;
        }
        finally
        {
            if (temporary != null)
                result = SelfTestProfile.Finish(result, windowOnly,
                    () => Directory.Delete(temporary.FullName, true),
                    () => SelfTestProfile.Missing(temporary.FullName), () => Thread.Sleep(125));
        }
        SelfTestProfile.SignalCompletion(completed, result,
            () => Environment.GetEnvironmentVariable(SelfTestProfile.CompletionVariable),
            name =>
            {
                using var receipt = EventWaitHandle.OpenExisting(name);
                receipt.Set();
            });
        return result;
    }

    // A Latin default face does not guarantee that the OS has configured a
    // Chinese fallback. Select a family only when it is actually installed.
    private static Font? InstalledUiFont()
    {
        string[] preferred =
        [
            "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC",
            "Source Han Sans SC", "WenQuanYi Zen Hei", "WenQuanYi Micro Hei", "DengXian",
            "Microsoft JhengHei UI", "Microsoft JhengHei", "SimHei", "SimSun"
        ];
        FontFamily[] installed = [];
        try
        {
            installed = FontFamily.Families;
            int best = preferred.Length;
            FontFamily? selected = null;
            foreach (var family in installed)
            {
                int index = Array.IndexOf(preferred, family.GetName(1033));
                if (index >= 0 && index < best && family.IsStyleAvailable(FontStyle.Regular))
                {
                    best = index;
                    selected = family;
                    if (index == 0) break;
                }
            }
            return selected == null ? null : new Font(selected.Name, 10.5f, FontStyle.Regular, GraphicsUnit.Point);
        }
        catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.ExternalException)
        {
            return null;
        }
        finally { foreach (var family in installed) family.Dispose(); }
    }
}
