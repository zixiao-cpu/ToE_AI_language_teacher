using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Forms;
using System.Drawing;

namespace Snug;

internal sealed class DesktopTray : IDisposable
{
    public const int HotkeyMessage = 0x0312, SelectId = 0x31, RegionId = 0x32;
    private const uint CtrlAltNoRepeat = 0x0001 | 0x0002 | 0x4000;
    private readonly string config;
    private readonly HotkeySlot textKey, imageKey;
    private readonly NotifyIcon icon;
    private readonly ContextMenuStrip menu = new();
    private readonly ToolStripItem capture;
    private readonly ToolStripMenuItem zoomMenu = new("窗口缩放");
    private readonly ToolStripMenuItem selection = new();
    private readonly ToolStripMenuItem region = new();
    private readonly ToolStripMenuItem pause = new();
    private Shortcuts shortcuts;
    private bool workbenchReady;
    private bool reviewShortcuts;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(nint hwnd, int id, uint modifiers, uint key);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(nint hwnd, int id);

    public DesktopTray(MainWindow window, string folder, Icon logo, Action<double> zoom)
    {
        menu.Font = window.Font;
        nint handle = window.Handle;
        config = Path.Combine(folder, "shortcuts.json");
        shortcuts = Shortcuts.Load(config, out reviewShortcuts);
        HotkeySlot Slot(string key, int id) => new(key,
            letter => RegisterHotKey(handle, id, CtrlAltNoRepeat, letter), () => UnregisterHotKey(handle, id));
        textKey = Slot(shortcuts.Selection, SelectId);
        imageKey = Slot(shortcuts.Region, RegionId);
        menu.Items.Add("打开 toe-AI", null, (_, _) => window.BringUp());
        menu.Items.Add("隐藏到托盘", null, (_, _) => window.Hide());
        menu.Items.Add(new ToolStripSeparator());
        capture = menu.Items.Add("框选图片…", null, (_, _) =>
            window.Schedule(() => { if (workbenchReady) window.CaptureAsync(true); }));
        menu.Items.Add(selection);
        menu.Items.Add(region);
        menu.Items.Add(pause);
        menu.Items.Add(new ToolStripSeparator());
        zoomMenu.DropDownItems.Add("放大", null, (_, _) => zoom(0.1));
        zoomMenu.DropDownItems.Add("缩小", null, (_, _) => zoom(-0.1));
        zoomMenu.DropDownItems.Add("实际大小", null, (_, _) => zoom(0));
        menu.Items.Add(zoomMenu);
        menu.Items.Add("退出 toe-AI", null, (_, _) => window.Close());
        icon = new NotifyIcon { Icon = logo, Text = "toe-AI", ContextMenuStrip = menu, Visible = true };
        icon.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) window.BringUp(); };
        pause.Click += (_, _) => Apply(shortcuts with { Paused = !shortcuts.Paused });
        Populate(selection, true);
        Populate(region, false);
        SetWorkbenchReady(false);
    }

    // Keep Open/Exit accessible even if the renderer has stopped. This temporary
    // suspension must never overwrite the user's shortcut or pause preferences.
    public void SetWorkbenchReady(bool ready)
    {
        workbenchReady = ready;
        capture.Enabled = selection.Enabled = region.Enabled = pause.Enabled = zoomMenu.Enabled = ready;
        Register(shortcuts);
        if (ready && reviewShortcuts)
        {
            reviewShortcuts = false;
            Notify("快捷键设置无法读取，已暂停全局快捷键。请右键点击托盘图标，核对按键后再恢复。");
        }
    }

    private void Populate(ToolStripMenuItem menuItem, bool isSelection)
    {
        foreach (var letter in Shortcuts.Options + "-")
        {
            string key = letter == '-' ? "" : letter.ToString();
            var choice = new ToolStripMenuItem(Label(key));
            choice.Click += (_, _) =>
            {
                if (key.Length != 0 && key == (isSelection ? shortcuts.Region : shortcuts.Selection))
                {
                    Notify("两个动作不能共用同一快捷键。");
                    return;
                }
                Apply(isSelection ? shortcuts with { Selection = key } : shortcuts with { Region = key });
            };
            menuItem.DropDownItems.Add(choice);
        }
    }

    private void Apply(Shortcuts choice)
    {
        if (!workbenchReady) return;
        Register(choice);
        if (shortcuts != choice)
        {
            Notify("该快捷键不可用，已保留之前的设置。请换一个按键。");
            return;
        }
        try { LocalFiles.AtomicWrite(config, JsonSerializer.SerializeToUtf8Bytes(choice)); }
        catch (Exception) { Notify("快捷键已应用，但无法保存。下次启动时需重新设置。"); }
    }

    private static string Label(string key) => key == "" ? "关闭" : $"Ctrl+Alt+{key}";

    private void Register(Shortcuts choice)
    {
        bool suspended = !workbenchReady || choice.Paused;
        textKey.Bind(choice.Selection, suspended);
        imageKey.Bind(choice.Region, suspended);
        shortcuts = new Shortcuts(textKey.Key, imageKey.Key, choice.Paused);
        bool textConflict = !suspended && shortcuts.Selection != "" && !textKey.Active;
        bool imageConflict = !suspended && shortcuts.Region != "" && !imageKey.Active;

        Update(selection, "选中文字", shortcuts.Selection, textConflict);
        Update(region, "框选图片", shortcuts.Region, imageConflict);
        pause.Text = shortcuts.Paused ? "恢复全局快捷键" : "暂停全局快捷键";
        if (textConflict || imageConflict) Notify("全局快捷键不可用或已被占用。右键点击托盘图标可重新选择。");
    }

    private static void Update(ToolStripMenuItem item, string name, string key, bool conflict)
    {
        item.Text = $"{name}　{Label(key)}" + (conflict ? "（不可用）" : "");
        foreach (ToolStripMenuItem entry in item.DropDownItems) entry.Checked = entry.Text == Label(key);
    }

    public bool IsActive(int id, nint data) => id switch
    {
        SelectId => textKey.Matches(data),
        RegionId => imageKey.Matches(data),
        _ => false
    };

    public void Notify(string message) => icon.ShowBalloonTip(5000, "toe-AI", message, ToolTipIcon.Info);

    public void Dispose()
    {
        textKey.Dispose();
        imageKey.Dispose();
        icon.Visible = false;
        icon.Dispose();
        menu.Dispose();
    }
}
