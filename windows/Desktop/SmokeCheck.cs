using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug;

internal sealed partial class MainWindow
{
    // --self-test-window exercises actual WinForms widgets and the Close() path
    // with an isolated profile, even on systems where WebView2 is unavailable.
    private async Task CheckNativeWindowAsync()
    {
        static bool Fits(Control control)
        {
            if (!control.Visible || control.Width <= 0 || control.Height <= 0) return false;
            while (control.Parent is { } parent)
            {
                if (!parent.ClientRectangle.Contains(control.Bounds)) return false;
                control = parent;
            }
            return true;
        }
        static Button FindButton(TableLayoutPanel panel, string caption)
        {
            var row = panel.Controls.OfType<FlowLayoutPanel>().Single();
            var button = row.Controls.OfType<Button>().Single(item => item.Text == caption);
            if (!button.Enabled || !Fits(button))
                throw new InvalidOperationException();
            return button;
        }
        startup.Start();
        try
        {
            testStage = 50;
            if (ShowInTaskbar || !ShowWithoutActivation || Opacity > 0 || !IsHandleCreated || tray != null)
                throw new InvalidOperationException();
            Size = MinimumSize;
            testStage = 51;
            SetNotice(RuntimeNotice(true, true), WebViewStartup.RuntimeMissing);
            using (var panel = ShowRecoveryActions(true, true))
            {
                await Task.Yield();
                var address = panel.Controls.OfType<TextBox>().Single();
                if (Text != "toe-AI · 诊断码 10" || !address.ReadOnly || address.Text != WebViewAddress ||
                    !Fits(heading) || !Fits(notice) || !Fits(address) || panel.Top < notice.Bottom ||
                    panel.Top - notice.Bottom > LogicalToDeviceUnits(24))
                    throw new InvalidOperationException();
                FindButton(panel, "重试");
                var copy = FindButton(panel, "复制下载地址");
                copy.PerformClick(); // Clipboard access is suppressed for all self-tests.
                if (copy.Text != "已复制地址") throw new InvalidOperationException();
            }
            SetNotice("正在打开 toe-AI…");
            if (Text != "toe-AI" || heading.Visible) throw new InvalidOperationException();
            testStage = 52;
            await bridge.HandleAsync("""{"id":1,"action":"dirty","payload":{"dirty":true}}""");
            await bridge.HandleAsync("""{"id":2,"action":"vaultDraft","payload":{"name":"演示.md","body":"临时正文"}}""");
            bridge.Disconnect();
            SetNotice("工作台进程已停止。\r\n\r\n请在退出前导出并核对。");
            using var recovery = ShowRecoveryActions(false, false);
            await Task.Yield();
            FindButton(recovery, "导出暂存草稿…");
            if (!Fits(recovery)) throw new InvalidOperationException();

            testStage = ExitStatus = 53;
            checkingClose = true;
            try { Close(); }
            finally { checkingClose = false; }
            if (closing) return;
            if (!bridge.Dirty || !bridge.HasDraft || !IsHandleCreated) throw new InvalidOperationException();
            ExitStatus = 0;
            Close();
        }
        catch (Exception) { Fail("本机窗口自测未通过。"); }
    }

    public bool WebViewCheckCompleted { get; private set; }

    // --self-test uses a separate WebView2 profile, no tray or global shortcuts.
    private async Task SmokeTestAsync()
    {
        try
        {
            testStage = 13;
            string account = Guid.NewGuid().ToString("D");
            var endpoint = new Endpoint("https://example.invalid/v1", "openai_chat");
            string probe = Guid.NewGuid().ToString("N");
            keys.Set(account, endpoint, probe);
            if (keys.ForRequest(account, endpoint) != probe) throw new InvalidOperationException();
            keys.Delete(account);

            testStage = 14;
            await view.ExecuteScriptAsync("""
                (() => {
                  const probe = window.__snugCheck = {};
                  window.chrome.webview.addEventListener('message', ({data}) => {
                    if (data.id === 9007199254740991 && data.value?.platform === 'windows') probe.bridge = true;
                  });
                  window.chrome.webview.postMessage(JSON.stringify({id:9007199254740991, action:'info', payload:{}}));
                  localStorage.setItem('smoke', '桌面');
                  probe.local = localStorage.getItem('smoke') === '桌面';
                  const request = indexedDB.open('snug-smoke', 1);
                  request.onupgradeneeded = () => request.result.createObjectStore('docs');
                  request.onsuccess = () => {
                    const tx = request.result.transaction('docs', 'readwrite');
                    tx.objectStore('docs').put('通过', 1);
                    const read = tx.objectStore('docs').get(1);
                    tx.oncomplete = () => { request.result.close(); probe.db = read.result === '通过'; };
                  };
                })()
                """);
            while (!closing && !page.Stopped)
            {
                string result = await view.ExecuteScriptAsync("""
                    !window.__snugCheck?.bridge ? 15 :
                    !window.__snugCheck.local || !window.__snugCheck.db || !window.isSecureContext ? 16 :
                    !Array.from(document.scripts).some(s => s.src.startsWith(location.origin + '/assets/')) ||
                      !Array.from(document.styleSheets).some(s => s.href?.startsWith(location.origin + '/assets/')) ? 76 :
                    !document.querySelector('#root [data-platform="windows"] .toe-tabs button[aria-pressed]') ? 17 : 18
                    """);
                if (closing || page.Stopped) return;
                testStage = WebViewStartup.PollStage(result);
                if (testStage == WebViewStartup.Handshake && page.Presented)
                {
                    await CheckDesktopEventsAsync();
                    if (closing || page.Stopped) return;
                    WebViewCheckCompleted = true;
                    ExitStatus = 0;
                    Close();
                    return;
                }
                await Task.Delay(150);
            }
        }
        catch (Exception) { if (!page.Stopped) Fail("Windows 自测未通过。"); }
    }

    // Prove that a WebView message reaches the real WinForms closing handler.
    // The test profile uses a fixed "cancel" answer and never shows a dialog.
    private async Task CheckDesktopEventsAsync()
    {
        async Task WaitFor(string condition)
        {
            while (!closing && !page.Stopped)
            {
                if (await view.ExecuteScriptAsync(condition) == "true" && !closing && !page.Stopped) return;
                await Task.Delay(100);
            }
            throw new OperationCanceledException();
        }

        testStage = 30;
        await view.ExecuteScriptAsync("""
            window.chrome.webview.postMessage(JSON.stringify({id:9007199254740990,action:'dirty',payload:{dirty:true}}))
            """);
        while (!bridge.Dirty && !closing && !page.Stopped) await Task.Delay(100);
        if (closing || page.Stopped) return;
        testStage = 37;
        await view.ExecuteScriptAsync("""
            window.chrome.webview.postMessage(JSON.stringify({id:9007199254740988,action:'vaultDraft',payload:{name:'示例.md',body:'草稿🙂'}}))
            """);
        while (!bridge.HasDraft && !closing && !page.Stopped) await Task.Delay(100);
        if (closing || page.Stopped) return;
        testStage = 31;
        var attempt = new FormClosingEventArgs(CloseReason.UserClosing, false);
        checkingClose = true;
        try { OnFormClosing(attempt); }
        finally { checkingClose = false; }
        if (!attempt.Cancel)
        {
            closing = false;
            throw new InvalidOperationException();
        }
        await view.ExecuteScriptAsync("""
            window.chrome.webview.postMessage(JSON.stringify({id:9007199254740989,action:'dirty',payload:{dirty:false}}))
            """);
        while (bridge.Dirty && !closing && !page.Stopped) await Task.Delay(100);
        if (closing || page.Stopped) return;
        if (bridge.HasDraft) throw new InvalidOperationException();

        testStage = 32;
        bridge.ShareText("桌面取词🙂");
        await WaitFor("document.querySelector('dialog[open] blockquote')?.textContent === '桌面取词🙂'");
        await view.ExecuteScriptAsync("document.querySelector('dialog[open] .toe-primary')?.click()");
        await WaitFor("document.querySelector('.toe-input textarea')?.value === '桌面取词🙂' && !document.querySelector('dialog[open]')");

        testStage = 33;
        var app = Assembly.GetExecutingAssembly();
        string name = app.GetManifestResourceNames().First(item =>
            item.Replace('\\', '/').StartsWith("web/assets/logo-", StringComparison.Ordinal) &&
            item.EndsWith(".png", StringComparison.Ordinal));
        using var stream = app.GetManifestResourceStream(name)!;
        using var png = new MemoryStream();
        stream.CopyTo(png);
        bridge.ShareImage(LocalFiles.ImageData(png.ToArray()));
        await WaitFor("document.querySelector('dialog[open] img.snug-incoming')?.naturalWidth > 0");
    }
}
