using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Snug;

internal sealed partial class MainWindow : Form, IDesktop
{
    private readonly string dataFolder;
    private readonly bool testing;
    private readonly bool windowCheck;
    private readonly EmbeddedSite site = new(typeof(MainWindow).Assembly);
    private readonly Bridge bridge;
    private readonly CloseGuard exitGuard = new();
    private readonly KeyStore keys;
    private readonly WebView2 view = new() { Dock = DockStyle.Fill };
    private readonly TableLayoutPanel status = new()
    {
        Dock = DockStyle.Fill,
        AutoScroll = true,
        Padding = new Padding(20),
        ColumnCount = 1,
        RowCount = 6,
        ColumnStyles = { new ColumnStyle(SizeType.Percent, 100) },
        RowStyles =
        {
            new RowStyle(SizeType.Percent, 50), new RowStyle(SizeType.AutoSize),
            new RowStyle(SizeType.AutoSize), new RowStyle(SizeType.AutoSize),
            new RowStyle(SizeType.AutoSize), new RowStyle(SizeType.Percent, 50)
        }
    };
    private readonly Label heading = new()
    {
        AutoSize = true,
        Visible = false,
        Dock = DockStyle.Fill,
        TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.FromArgb(32, 41, 55),
        Margin = new Padding(0, 0, 0, 10)
    };
    private readonly Font headingFont;
    private readonly Bitmap mark;
    private readonly Label notice = new()
    {
        Text = "正在打开 toe-AI…",
        Dock = DockStyle.Fill,
        AutoSize = true,
        Margin = Padding.Empty,
        TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.FromArgb(61, 67, 75)
    };
    private readonly Timer startup = new() { Interval = WebViewStartup.PhaseLimitMs };
    private readonly Icon logo;
    private DesktopTray? tray;
    private bool closing;
    private WebViewStartup page = new();
    private bool capturing;
    private bool dialog;
    private bool checkingClose;
    private int testStage = 10;
    public int ExitStatus { get; private set; }
    protected override bool ShowWithoutActivation => testing || restoringAfterCancel || base.ShowWithoutActivation;

    public MainWindow(string data, bool test, bool windowOnly)
    {
        dataFolder = data;
        testing = test;
        windowCheck = test && windowOnly;
        ExitStatus = testing ? 2 : 0;
        keys = new KeyStore(Path.Combine(data, "keys"), new AccountProtection());
        bridge = new Bridge(this, keys, new ModelClient());
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        Text = "toe-AI";
        using var icon = Assembly.GetExecutingAssembly().GetManifestResourceStream("toe-AI.ico")!;
        logo = new Icon(icon);
        Icon = logo;
        BackColor = Color.White;
        MinimumSize = new Size(680, 500);
        ClientSize = new Size(1120, 760);
        StartPosition = FormStartPosition.CenterScreen;
        mark = logo.ToBitmap();
        headingFont = new Font(Font.FontFamily, 13.5f,
            Font.FontFamily.IsStyleAvailable(FontStyle.Bold) ? FontStyle.Bold : FontStyle.Regular);
        heading.Font = headingFont;
        status.Controls.Add(new PictureBox
        {
            Image = mark,
            Size = new Size(44, 44),
            SizeMode = PictureBoxSizeMode.Zoom,
            Anchor = AnchorStyles.None,
            Margin = new Padding(0, 0, 0, 16)
        }, 0, 1);
        status.Controls.Add(heading, 0, 2);
        status.Controls.Add(notice, 0, 3);
        Controls.Add(view);
        Controls.Add(status);
        status.BringToFront();
        if (test)
        {
            Opacity = 0;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-16000, -16000);
        }
        startup.Tick += (_, _) =>
        {
            if (page.Stopped) return;
            if (!testing && page.Loaded && !page.Presented) testStage = WebViewStartup.Handshake;
            Fail("工作台打开超时。\r\n\r\n请关闭后重新启动，并确认已更新 Microsoft Edge WebView2 运行时。");
        };
        Shown += async (_, _) =>
        {
            if (windowCheck) await CheckNativeWindowAsync();
            else await InitializeAsync();
        };
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        if (testing) return;
        // Small high-DPI laptops can have less than 760 logical pixels of workspace.
        FitDesktop(null);
    }

    private void FitDesktop(Rectangle? proposed)
    {
        var area = Screen.FromRectangle(proposed ?? Bounds).WorkingArea;
        var layout = DesktopGeometry.Fit(area, DeviceDpi, proposed);
        MinimumSize = layout.Minimum;
        if (WindowState == FormWindowState.Normal) Bounds = layout.Bounds;
    }

    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        var bounds = e.SuggestedRectangle;
        if (!testing) Schedule(() => FitDesktop(bounds));
    }

    private void ArmStartup(int milliseconds)
    {
        startup.Stop();
        startup.Interval = milliseconds;
        startup.Start();
    }

    private async Task InitializeAsync()
    {
        if (closing) return;
        page.Stop();
        var attempt = page = new WebViewStartup(ArmStartup, testing);
        testStage = WebViewStartup.Environment;
        ArmStartup(WebViewStartup.PhaseLimitMs);
        // Honor an explicitly configured WebView2 fixed runtime even if the
        // loader only looks for the system installation on a null argument.
        // Never probe the working directory or switch to a different browser.
        string? runtime = Environment.GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER");
        if (string.IsNullOrWhiteSpace(runtime)) runtime = null;
        try
        {
            string profile = Path.Combine(dataFolder, "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(runtime, profile);
            if (closing || attempt.Stopped) return;
            if (testing && !windowCheck && !SelfTestProfile.Matches(profile, () => environment.UserDataFolder))
            {
                testStage = WebViewStartup.Profile;
                Fail("无法确认 WebView2 正在使用独立的临时自检目录。");
                return;
            }
            testStage = WebViewStartup.Controller;
            await view.EnsureCoreWebView2Async(environment);
            if (closing || attempt.Stopped) return;
            testStage = WebViewStartup.Settings;
            var browser = view.CoreWebView2;
            var settings = browser.Settings;
            settings.AreDevToolsEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsSwipeNavigationEnabled = false;
            settings.IsBuiltInErrorPageEnabled = false;
            settings.IsZoomControlEnabled = true;
            settings.IsWebMessageEnabled = true;
            view.AllowExternalDrop = false;

            // Every HTTP(S) request, including workers, gets a local response or a denial.
            browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            browser.WebResourceRequested += (_, e) =>
            {
                string method = e.Request.Method, url = e.Request.Uri;
                var asset = closing || attempt.Stopped ? null : site.Open(method, url);
                e.Response = asset is { } file
                    ? environment.CreateWebResourceResponse(file.Body, 200, "OK",
                        EmbeddedSite.Headers + "Content-Type: " + file.Type + "\r\n")
                    : environment.CreateWebResourceResponse(Stream.Null, 403, "Forbidden", EmbeddedSite.Headers);
                if (asset == null && !attempt.Stopped && !attempt.Presented && EmbeddedSite.IsStartupAsset(method, url))
                    StopPage(WebViewStartup.Resources, "内置工作台资源缺失，请核对压缩包并重新解压。");
            };
            browser.NavigationStarting += (_, e) =>
            {
                // One navigation only. Refreshing could silently lose a draft or reuse a request id.
                if (closing || !attempt.Start(e.NavigationId, e.Uri)) e.Cancel = true;
            };
            browser.FrameNavigationStarting += (_, e) => e.Cancel = true;
            browser.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
            browser.NewWindowRequested += (_, e) => e.Handled = true;
            browser.DownloadStarting += (_, e) => { e.Cancel = true; e.Handled = true; };
            browser.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            browser.ProcessFailed += (_, e) =>
            {
                if (closing || attempt.Stopped) return;
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
                    StopPage(WebViewStartup.BrowserExited, "WebView2 浏览器进程已停止。");
                else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                    StopPage(WebViewStartup.RendererExited, "工作台渲染进程已停止。");
            };
            browser.NavigationCompleted += (_, e) =>
            {
                if (closing || !attempt.Expects(e.NavigationId)) return;
                if (!e.IsSuccess)
                {
                    bool interrupted = e.WebErrorStatus is CoreWebView2WebErrorStatus.OperationCanceled
                        or CoreWebView2WebErrorStatus.ConnectionAborted or CoreWebView2WebErrorStatus.ConnectionReset
                        or CoreWebView2WebErrorStatus.Disconnected;
                    StopPage(interrupted ? WebViewStartup.NavigationCancelled : WebViewStartup.Navigation,
                        interrupted ? WebViewStartup.InterruptedNotice
                            : "内置页面加载失败，请重新解压完整的 Windows 包。");
                    return;
                }
                if (!attempt.Complete(e.NavigationId, CurrentSource(browser)))
                {
                    StopPage(WebViewStartup.Navigation, "无法确认内置工作台页面来源。");
                    return;
                }
                Schedule(async () =>
                {
                    if (attempt.Stopped) return;
                    PresentPage(attempt);
                    if (testing) await SmokeTestAsync();
                });
            };
            browser.WebMessageReceived += (_, e) =>
            {
                if (closing || attempt.Stopped || bridge.Disconnected) return;
                string source, message;
                try
                {
                    source = e.Source;
                    if (!attempt.CanReceive(source, CurrentSource(browser))) return;
                    message = e.TryGetWebMessageAsString();
                }
                catch (ArgumentException) { return; }
                catch (Exception error) when (error is InvalidOperationException or System.Runtime.InteropServices.COMException)
                {
                    StopPage(WebViewStartup.BrowserExited, "工作台通信中断。");
                    return;
                }
                // Dialogs require a fresh UI task, outside WebView2's non-reentrant callback.
                Schedule(async () =>
                {
                    if (attempt.Stopped || bridge.Disconnected || !attempt.CanReceive(source, CurrentSource(browser))) return;
                    await bridge.HandleAsync(message);
                    PresentPage(attempt);
                });
            };

            if (!testing)
                tray = new DesktopTray(this, dataFolder, logo, zoom => WithPage(() =>
                    view.ZoomFactor = zoom == 0 ? 1 : Math.Clamp(view.ZoomFactor + zoom, 0.6, 2.5)));
            testStage = WebViewStartup.Navigation;
            browser.Navigate(EmbeddedSite.Home);
        }
        catch (Exception error)
        {
            if (closing || attempt.Stopped) return;
            bool creatingEnvironment = testStage == WebViewStartup.Environment;
            testStage = WebViewStartup.ErrorCode(testStage, error, error is WebView2RuntimeNotFoundException);
            if (testStage == WebViewStartup.Profile)
                Fail("无法访问本机工作台配置。\r\n\r\n请检查当前 Windows 账户的应用数据目录权限和系统应用策略。");
            else if (testStage == WebViewStartup.Loader)
                Fail("无法加载本机 WebView2 组件。\r\n\r\n请核对 Windows 架构和压缩包完整性，重新解压到本机目录。");
            else if (testStage == WebViewStartup.Navigation)
                Fail("无法打开内置工作台，请核对压缩包并重新解压。");
            else if (runtime != null)
                Fail("无法使用指定的 WebView2 运行时。\r\n\r\n请检查固定版运行时的文件、架构和访问权限。\r\n如需使用系统运行时，请取消进程的目录设置后重新打开 toe-AI。");
            else
                Fail(RuntimeNotice(testStage == WebViewStartup.RuntimeMissing, creatingEnvironment),
                    runtime: true, retry: creatingEnvironment);
        }
    }

    private static string RuntimeNotice(bool missing, bool retry) =>
        (missing ? "未找到可用的 WebView2 运行时。"
            : "无法加载 Microsoft Edge WebView2。请检查用户目录写入权限和运行时版本。") +
        "\r\n\r\n复制下方微软官网地址，在浏览器中下载并安装 Evergreen Runtime。\r\n" +
        (retry ? "安装完成后点击「重试」。" : "安装或更新后，请关闭并重新打开 toe-AI。");

    private void PresentPage(WebViewStartup attempt)
    {
        if (closing || !attempt.TryPresent(bridge.Ready)) return;
        status.Hide();
        if (testing) return;
        startup.Stop();
        tray?.SetWorkbenchReady(true);
        if (ActiveForm == this && Visible && WindowState != FormWindowState.Minimized) WithPage(() => view.Focus());
    }

    // Native window and tray commands may still arrive on the recovery screen.
    private void WithPage(Action action)
    {
        if (closing || !page.Interactive || view.IsDisposed) return;
        try { action(); }
        catch (Exception error) when (error is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            StopPage(WebViewStartup.BrowserExited, "无法访问工作台进程。");
        }
    }

    private string CurrentSource(CoreWebView2 browser)
    {
        try { return browser.Source; }
        catch (Exception error) when (error is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            StopPage(WebViewStartup.BrowserExited, "无法访问工作台进程。");
            return "";
        }
    }

    private void StopPage(int code, string reason)
    {
        if (closing || page.Stopped) return;
        page.Stop();
        startup.Stop();
        bridge.Disconnect();
        Schedule(() =>
        {
            testStage = code;
            Fail(reason);
        });
    }

    private void Fail(string reason, bool runtime = false, bool retry = false)
    {
        if (closing) return;
        page.Stop();
        startup.Stop();
        ExitStatus = testing ? testStage : 3;
        if (testing) { Close(); return; }
        tray?.SetWorkbenchReady(false);
        if (!retry)
        {
            reason = WebViewStartup.RecoveryNotice(reason, bridge.Disconnected, bridge.Dirty, bridge.HasDraft);
            bridge.Disconnect();
        }
        SetNotice(reason, testStage);
        status.Show();
        status.BringToFront();
        if ((bridge.HasDraft && bridge.Disconnected) || runtime) ShowRecoveryActions(runtime, retry);
    }

    private void SetNotice(string text, int? diagnostic = null)
    {
        // Keep error codes visible even on a small, high-DPI recovery screen.
        // Never display exceptions, local paths or profile information.
        Text = diagnostic is int code ? $"toe-AI · 诊断码 {code}" : "toe-AI";
        int split = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
        heading.Text = split > 0 ? text[..split] : "";
        heading.Visible = split > 0;
        notice.Text = split > 0 ? text[(split + 4)..] : text;
    }

    public void Schedule(Action action)
    {
        if (!IsHandleCreated || IsDisposed || closing) return;
        try { BeginInvoke(() => { if (!closing) action(); }); }
        catch (InvalidOperationException) when (IsDisposed || !IsHandleCreated || closing) { }
    }

    public void BringUp()
    {
        if (closing || testing) return;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        WithPage(() => view.Focus());
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        bool Confirm()
        {
            if (testing) return false;
            BringUp();
            return MessageBox.Show(this, "还有未保存的更改。要放弃更改并退出 toe-AI 吗？", "尚未保存",
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }
        if (!closing && !exitGuard.Allow(bridge.Dirty && (!testing || checkingClose), Confirm))
        {
            e.Cancel = true;
            return;
        }
        base.OnFormClosing(e);
        if (!e.Cancel) closing = true;
    }

    protected override void Dispose(bool disposing)
    {
        bool release = disposing && !IsDisposed;
        if (release)
        {
            closing = true;
            page.Stop();
            startup.Dispose();
            tray?.Dispose();
            bridge.Dispose();
        }
        // Controls may measure their text while being removed from the layout.
        // Keep shared painting resources valid until all child controls are gone.
        base.Dispose(disposing);
        if (release)
        {
            logo.Dispose();
            mark.Dispose();
            headingFont.Dispose();
        }
    }

    void IDesktop.Post(string json)
    {
        if (closing || page.Stopped || windowCheck || view.IsDisposed) return;
        try
        {
            if (EmbeddedSite.Trusted(view.CoreWebView2.Source)) view.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch (Exception) { StopPage(WebViewStartup.BrowserExited, "工作台通信中断。"); }
    }
}
