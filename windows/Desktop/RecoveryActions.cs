using System;
using System.Drawing;
using System.Windows.Forms;

namespace Snug;

internal sealed partial class MainWindow
{
    private const string WebViewAddress = "https://developer.microsoft.com/microsoft-edge/webview2/";

    private TableLayoutPanel ShowRecoveryActions(bool runtime, bool retry)
    {
        var panel = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            AutoSize = true,
            ColumnCount = 1,
            ColumnStyles = { new ColumnStyle(SizeType.Percent, 100) },
            Margin = new Padding(0, LogicalToDeviceUnits(18), 0, 0)
        };
        var buttons = new FlowLayoutPanel
        {
            Anchor = AnchorStyles.None,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink
        };
        Button Add(string label, bool primary = false)
        {
            var button = new Button
            {
                Text = label,
                AutoSize = true,
                MinimumSize = new Size(LogicalToDeviceUnits(90), LogicalToDeviceUnits(36)),
                Padding = new Padding(LogicalToDeviceUnits(12), LogicalToDeviceUnits(3),
                    LogicalToDeviceUnits(12), LogicalToDeviceUnits(3)),
                Margin = new Padding(LogicalToDeviceUnits(5))
            };
            if (!SystemInformation.HighContrast)
            {
                button.FlatStyle = FlatStyle.Flat;
                button.ForeColor = primary ? Color.White : Color.FromArgb(48, 58, 79);
                button.BackColor = primary ? Color.FromArgb(74, 81, 217) : Color.White;
                button.FlatAppearance.BorderColor = primary ? button.BackColor : Color.FromArgb(186, 194, 209);
                button.FlatAppearance.MouseOverBackColor =
                    primary ? Color.FromArgb(62, 68, 195) : Color.FromArgb(242, 244, 250);
            }
            buttons.Controls.Add(button);
            return button;
        }
        if (runtime)
        {
            var address = new TextBox
            {
                ReadOnly = true,
                Text = WebViewAddress,
                AccessibleName = "微软 WebView2 官方下载地址",
                Anchor = AnchorStyles.None,
                Width = LogicalToDeviceUnits(480),
                Margin = new Padding(0, 0, 0, LogicalToDeviceUnits(12)),
                TextAlign = HorizontalAlignment.Center
            };
            // At 800×600 with 200% display scaling the full official URL is
            // slightly wider than the available row. Keep it readable in one line.
            var compact = new Font(Font.FontFamily, Math.Min(8.5f, Font.SizeInPoints), FontStyle.Regular);
            address.Disposed += (_, _) => compact.Dispose();
            void FitAddress(object? sender, EventArgs e)
            {
                if (address.IsDisposed) return;
                int width = Math.Min(LogicalToDeviceUnits(480), Math.Max(1, panel.ClientSize.Width));
                address.Width = width;
                address.Font = width < LogicalToDeviceUnits(430) ? compact : Font;
            }
            panel.SizeChanged += FitAddress;
            panel.DpiChangedAfterParent += FitAddress;
            panel.Controls.Add(address);
            var copy = Add("复制下载地址");
            copy.Click += (_, _) =>
            {
                try
                {
                    ((IDesktop)this).Copy(WebViewAddress);
                    copy.Text = "已复制地址";
                }
                catch (Exception)
                {
                    address.Focus();
                    address.SelectAll();
                    copy.Text = "请按 Ctrl+C 复制";
                }
            };
            if (retry)
                Add("重试", true).Click += async (_, _) =>
                {
                    // Only the environment creation failed. No WebView callbacks
                    // or tray registrations exist yet, so a fresh attempt is safe.
                    panel.Dispose();
                    ExitStatus = 0;
                    SetNotice("正在打开 toe-AI…");
                    await InitializeAsync();
                };
        }
        if (bridge.Disconnected && bridge.HasDraft)
        {
            var export = Add("导出暂存草稿…", true);
            export.Click += (_, _) =>
            {
                export.Enabled = false;
                try
                {
                    if (bridge.ExportDraft())
                        notice.Text = "已另存暂存草稿，可能缺少最后几次输入。\r\n请先核对文件，然后关闭并重新打开 toe-AI。";
                }
                catch (Exception)
                {
                    notice.Text = "暂存草稿未能导出。请检查磁盘空间和写入权限，或选择其他本机目录。\r\n" +
                        "草稿仍在内存中，请在退出前重试。";
                }
                finally { if (!closing) export.Enabled = true; }
            };
        }
        panel.Controls.Add(buttons);
        status.Controls.Add(panel, 0, 4);
        return panel;
    }
}
