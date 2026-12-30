using System;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Snug;

internal sealed partial class MainWindow
{
    private const string MarkdownFilter = "Markdown 文档 (*.md, *.markdown)|*.md;*.markdown";
    private bool restoringAfterCancel;

    private bool Choose(FileDialog picker)
    {
        if (testing || dialog || capturing) throw new UserError("请先完成当前的文件操作。");
        dialog = true;
        try
        {
            picker.RestoreDirectory = true;
            picker.DereferenceLinks = false;
            picker.CheckPathExists = true;
            return picker.ShowDialog(this) == DialogResult.OK;
        }
        finally { dialog = false; }
    }

    void IDesktop.Copy(string text)
    {
        if (!testing) Clipboard.SetDataObject(text, true, 5, 50);
    }

    bool IDesktop.Export(string name, string body)
    {
        using var picker = new SaveFileDialog
        {
            Title = "导出 Markdown 文档",
            Filter = MarkdownFilter,
            FileName = name,
            AddExtension = true,
            DefaultExt = "md",
            OverwritePrompt = true
        };
        if (!Choose(picker)) return false;
        LocalFiles.SaveDocument(picker.FileName, body);
        return true;
    }

    (string Name, string Body)? IDesktop.Import()
    {
        using var picker = new OpenFileDialog
        {
            Title = "导入 Markdown 文档",
            Filter = MarkdownFilter,
            CheckFileExists = true
        };
        return Choose(picker) ? LocalFiles.ReadDocument(picker.FileName) : null;
    }

    string? IDesktop.PickImage()
    {
        using var picker = new OpenFileDialog
        {
            Title = "选择图片",
            CheckFileExists = true,
            Filter = "图片 (*.png, *.jpg, *.jpeg, *.webp)|*.png;*.jpg;*.jpeg;*.webp"
        };
        if (!Choose(picker)) return null;
        byte[] bytes = LocalFiles.ReadBounded(picker.FileName, LocalFiles.MaxImageBytes);
        return LocalFiles.ImageData(bytes);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == DesktopTray.HotkeyMessage && tray != null && !testing && !closing)
        {
            int id = (int)m.WParam;
            nint data = m.LParam;
            if (tray.IsActive(id, data))
            {
                if (!CanCapture || capturing) return;
                bool region = id == DesktopTray.RegionId;
                SelectionTarget target = region ? default : SelectionReader.Foreground();
                Schedule(() =>
                {
                    // The queued command is stale after changing or pausing a shortcut.
                    if (tray?.IsActive(id, data) == true) CaptureFromAsync(region, target);
                });
                return;
            }
        }
        base.WndProc(ref m);
    }

    private bool CanCapture => !testing && !dialog && !closing && !IsDisposed && !Disposing &&
        ExitStatus == 0 && !bridge.Disconnected && Enabled;

    internal void CaptureAsync(bool region) =>
        CaptureFromAsync(region, region ? default : SelectionReader.Foreground());

    private async void CaptureFromAsync(bool region, SelectionTarget target)
    {
        if (capturing || !CanCapture) return;
        capturing = true;
        bool hidden = false;
        try
        {
            if (region)
            {
                hidden = Visible && WindowState != FormWindowState.Minimized;
                if (hidden) Hide();
                await Task.Delay(160);
                if (!CanCapture) return;
                var source = SelectionReader.Foreground();
                using var overlay = new RegionPicker();
                if (overlay.ShowDialog() != DialogResult.OK) return;
                var windows = overlay.WindowsUnderSelection();
                void CheckSource()
                {
                    if (!source.SameWindow(SelectionReader.Foreground()))
                        throw new UserError("前台窗口已变化，已取消截图。请重新框选。");
                    if (!windows.Unchanged())
                        throw new UserError("选区被其他窗口遮挡，已取消截图。请重新框选。");
                }
                await Task.Delay(110); // Let DWM remove the dimming layer before copying pixels.
                if (!CanCapture) return;
                CheckSource();
                string image = overlay.CopySelection();
                CheckSource();
                BringUp();
                bridge.ShareImage(image);
            }
            else
            {
                string text = await SelectionReader.ReadFromAsync(target);
                if (!CanCapture) return;
                BringUp();
                bridge.ShareText(text);
            }
        }
        catch (UserError error) { if (CanCapture) tray?.Notify(error.Message); }
        catch (Exception)
        {
            if (CanCapture) tray?.Notify(region ? "无法读取所选区域。请换一个区域，或从工作台选择图片。"
                : "未能读取选区。请在其他应用选中文字，或手动复制后粘贴到 toe-AI。");
        }
        finally
        {
            // Only cancel/error restoration is passive. BringUp on a successful
            // capture needs to show and activate the incoming preview.
            try
            {
                if (hidden && !closing && !IsDisposed && !Disposing && !Visible)
                {
                    restoringAfterCancel = true;
                    Show();
                }
            }
            finally
            {
                restoringAfterCancel = false;
                capturing = false;
            }
        }
    }
}
