using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using Snug.DesktopProbe;

namespace Snug;

internal static partial class Program
{
    private static void CheckCapturePattern()
    {
        static Color Fixture(int x, int y)
        {
            if ((uint)x >= 256 || (uint)y >= 144) return Color.White;
            if (x < 12 || x >= 244 || y < 10 || y >= 134) return Color.FromArgb(28, 36, 54);
            if (x is >= 116 and < 140 && y is >= 60 and < 84) return Color.White;
            if (y < 72) return x < 128 ? Color.FromArgb(232, 52, 71) : Color.FromArgb(18, 195, 124);
            return x < 128 ? Color.FromArgb(46, 98, 223) : Color.FromArgb(251, 184, 40);
        }

        Check(Pattern.Exact(256, 144, Fixture), "原始图案逐像素校验");
        Check(!Pattern.Exact(256, 144, (x, y) => x == 255 && y == 143 ? Color.Black : Fixture(x, y)),
            "原始图案单个角落像素变化");
        Check(!Pattern.Exact(255, 144, Fixture), "原始图案宽度少一个像素");
        Check(!Pattern.Matches(256, 144, Fixture, fast: true), "快速框选不能沿用上次的原色预览");
        Check(!Pattern.Matches(256, 144, (x, y) => Fixture(x + 4, y + 4)), "拒绝横纵偏移四像素的预览");
        foreach (var (w, h) in new[] { (256, 144), (386, 266), (456, 139), (152, 72), (680, 385) })
        {
            double zoom = Math.Min(w / 256d, h / 144d);
            Color Pixel(int x, int y) => Fixture((int)Math.Floor((x + .5 - w / 2d) / zoom + 128),
                (int)Math.Floor((y + .5 - h / 2d) / zoom + 72));
            Check(Pattern.Matches(w, h, Pixel), "缩放并居中的图片预览");
            Check(!Pattern.Matches(w, h, (x, y) => Pixel(w - x - 1, y)), "拒绝水平镜像预览");
            Check(!Pattern.Matches(w, h, (x, y) => Pixel(x, h - y - 1)), "拒绝垂直翻转预览");
            Check(!Pattern.Matches(w, h, (x, y) => Pixel(x + (int)(zoom * 16), y)), "拒绝坐标偏移");
            Check(!Pattern.Matches(w, h, (_, _) => Color.White), "拒绝白屏");
        }
        Check(!Pattern.Matches(256, 144, (x, y) => x is > 23 and < 52 && y is > 40 and < 59 ?
            Color.Black : Fixture(x, y)), "拒绝色块局部遮挡");
    }

    private static void DesktopTests(string folder)
    {
        CheckCapturePattern();
        string file = Path.Combine(folder, "shortcuts.json");
        Shortcuts Load(string json)
        {
            LocalFiles.AtomicWrite(file, Encoding.UTF8.GetBytes(json));
            return Shortcuts.Load(file);
        }
        Check(Shortcuts.Load(file, out bool review) == new Shortcuts() && !review, "首次启动使用默认快捷键");
        Check(Load("""{"Selection":"R","Region":"X"}""") == new Shortcuts("R", "X"), "旧设置缺省暂停项");
        Check(Load("""{"Selection":"Z","Region":"F","Paused":true}""") == new Shortcuts("Z", "F", true),
            "升级保留自定义与暂停");
        Check(Load("""{"Selection":"","Region":""}""") == new Shortcuts("", ""), "禁用两个快捷键");
        Check(Load("""{"Selection":"R","Region":"R","Paused":true}""") == new Shortcuts(Paused: true),
            "冲突设置回退时保持暂停");
        Check(Load("""{"Selection":null,"Paused":true}""") == new Shortcuts(Paused: true), "空快捷键保持暂停");
        Check(Load("""{"Selection":7,"Region":"S","Paused":true}""") == new Shortcuts(Paused: true) &&
            Load("""{"Region":[],"Paused":true}""") == new Shortcuts(Paused: true), "错误字段类型不会恢复暂停的快捷键");
        Check(Load("""{"Selection":"D+","Region":"1"}""").Paused, "非法快捷键不注册");
        Check(Load("{").Paused && Load(new string(' ', 5000)).Paused, "无效和超长配置保持暂停");
        Check(Load("""{"Region":"X"}""").Paused && Load("null").Paused, "字段缺失不自动注册");
        Check(Load("""{"Selection":"X","Region":"S","Paused":true,"Paused":false}""").Paused,
            "重复字段不覆盖暂停设置");
        Check(Shortcuts.Load(file, out review).Paused && review, "读取失败需要提示用户核对");
        using (File.Open(file, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            Check(Shortcuts.Load(file, out review).Paused && review, "文件占用不恢复默认按键");
        var preferences = new Shortcuts("X", "", true);
        LocalFiles.AtomicWrite(file, JsonSerializer.SerializeToUtf8Bytes(preferences));
        Check(Shortcuts.Load(file, out review) == preferences && !review, "暂停与关闭设置可落盘重开");

        // Simulated Win32 registration. Each register call has to release the
        // previous key first. A second owner can claim it during rollback.
        char? held = null;
        int attempts = 0;
        bool lost = false;
        bool Register(char key)
        {
            attempts++;
            if (held.HasValue) throw new InvalidOperationException("未先注销旧快捷键");
            if (key == 'F' || lost) return false;
            held = key;
            return true;
        }
        static nint Hotkey(char key, int modifiers = 3) => (key << 16) | modifiers;
        using var slot = new HotkeySlot("D", Register, () => held = null);
        Check(slot.Bind("D", false) && slot.Active && held == 'D', "注册默认快捷键");
        Check(slot.Bind("D", false) && attempts == 1, "重复设置不重注册");
        Check(!slot.Bind("F", false) && slot.Key == "D" && held == 'D' && slot.Active, "冲突恢复原键");
        Check(slot.Matches(Hotkey('D', 0x4003)) && !slot.Matches(Hotkey('D', 7)) && !slot.Matches(Hotkey('F')),
            "按键和修饰键都必须匹配");
        Check(!slot.Matches(Hotkey('D', 0x8003)) && !slot.Matches(Hotkey('D', 0x400b)),
            "拒绝未知修饰位和额外 Windows 键");
        Check(slot.Bind("Z", false) && slot.Matches(Hotkey('Z')) && !slot.Matches(Hotkey('D')), "旧消息失效");
        Check(slot.Bind("Z", true) && held == null && !slot.Matches(Hotkey('Z')), "暂停释放注册");
        Check(slot.Bind("F", true) && !slot.Bind("F", false) && !slot.Active && slot.Key == "F",
            "恢复时冲突保持偏好且不处理按键");
        Check(slot.Bind("Z", false) && held == 'Z', "冲突改键后恢复");
        lost = true;
        Check(!slot.Bind("F", false) && !slot.Active && slot.Key == "Z" && held == null,
            "回退时原键也被占用，仍显示原设置不可用");
        lost = false;
        Check(slot.Bind("Z", false) && slot.Bind("", false) && held == null, "关闭释放已恢复的快捷键");
        slot.Dispose();
        Check(!slot.Matches(0) && !slot.Active, "销毁后不处理消息");

        var guard = new CloseGuard();
        bool Asked() => throw new InvalidOperationException("意外确认");
        Check(guard.Allow(false, Asked), "已保存直接退出");
        Check(!guard.Allow(true, () => false), "取消关闭保留草稿");
        Check(guard.Allow(true, () => !guard.Allow(true, Asked) && !guard.Allow(false, Asked)),
            "确认框打开时拒绝重入关闭");
        try { guard.Allow(true, Asked); }
        catch (InvalidOperationException) { }
        Check(guard.Allow(true, () => true), "确认异常后可再次关闭");

        var workArea = new Rectangle(-1920, -80, 1920, 1040);
        foreach (int dpi in new[] { 96, 120, 144, 192, 240 })
        {
            var normal = DesktopGeometry.Fit(workArea, dpi);
            var clipped = DesktopGeometry.Fit(workArea, dpi, new Rectangle(40, -2000, 110, 40));
            Check(workArea.Contains(normal.Bounds) && workArea.Contains(clipped.Bounds)
                && clipped.Bounds.Size == clipped.Minimum, $"负坐标、高 DPI {dpi} 适配");
        }
        var small = new Rectangle(0, 0, 1024, 640);
        Check(DesktopGeometry.Fit(small, 192).Minimum == new Size(1000, 616), "小屏最小尺寸不越界");
        var desktop = new Rectangle(-1600, -300, 3520, 1380);
        Check(DesktopGeometry.Capture(new Point(250, 700), new Point(-100, -99), desktop)
            == new Rectangle(-100, -99, 350, 799), "反向跨屏框选");
        Check(DesktopGeometry.Capture(new Point(-1800, -450), new Point(-1500, -200), desktop)
            == new Rectangle(-1600, -300, 100, 100), "选区限制在屏幕内");
        Check(DesktopGeometry.Capture(new Point(15, 15), new Point(18, 95), desktop).IsEmpty, "过小框选取消");
        RegionTests(desktop);

        Check(SelectedText.Read([_ => "甲🙂", _ => "乙"], () => true) == "甲🙂" + Environment.NewLine + "乙",
            "多段选区按行拼接");
        Reject(() => SelectedText.Read([], () => true), "空选区");
        Reject(() => SelectedText.Read([_ => " \t"], () => true), "仅有空白字符");
        Reject(() => SelectedText.Read([_ => "文字\0隐藏部分"], () => true), "选区含空字符");
        string max = new('字', SelectedText.Limit);
        Check(SelectedText.Read([_ => max], () => true) == max, "选区边界不截断");
        Reject(() => SelectedText.Read([size => new string('字', size)], () => true), "选区超出上限");
        Reject(() => SelectedText.Read([_ => max, _ => "乙"], () => true), "多选区含换行超出上限");
        int reads = 0;
        string Read(int _) { reads++; return "文字"; }
        Reject(() => SelectedText.Read([Read, Read], () => reads == 0), "焦点改变取消读取");
        Check(reads == 1, "不读取失焦后的后续选区");
        Reject(() => SelectedText.Read([Read], () => reads == 1), "最后一次读取后检查焦点");
        SelectionRangeTests();
        SelectionWorkerTests();
    }

    private static void RegionTests(Rectangle desktop)
    {
        Point down = new(37, 25), up = new(148, 106);
        var drag = new RegionDrag(desktop);
        Check(drag.Begin(down) && !drag.Begin(up) && drag.Finish(up, desktop) == new Rectangle(37, 25, 111, 81),
            "连续输入保留实际按下和抬起位置");
        Check(!drag.Begin(down) && drag.Finish(up, desktop).IsEmpty, "同一框选最多完成一次");
        var canceled = new RegionDrag(desktop);
        canceled.Begin(down);
        canceled.Cancel();
        Check(!canceled.Start.HasValue && canceled.Finish(up, desktop).IsEmpty && !canceled.Begin(down),
            "取消或丢失鼠标捕获后迟到的鼠标消息无效");
        var changed = new RegionDrag(desktop);
        changed.Begin(down);
        Check(changed.Finish(up, new Rectangle(0, 0, 1920, 1080)).IsEmpty, "显示布局改变时不取原坐标像素");
        var reverse = new RegionDrag(desktop);
        Check(reverse.Begin(up) && reverse.Finish(new Point(-22, -14), desktop) == new Rectangle(-22, -14, 170, 120),
            "反向拖动跨越负坐标");
        Reject(() => DesktopGeometry.CheckCapture(Rectangle.Empty, desktop), "取消后空选区不能读取像素");
        Reject(() => DesktopGeometry.CheckCapture(new Rectangle(0, 0, 4, 10), desktop), "过窄选区不能读取像素");
        Reject(() => DesktopGeometry.CheckCapture(new Rectangle(1910, 0, 11, 10), desktop), "抬起后显示范围变小");
        var large = new Rectangle(0, 0, 10_000, 10_000);
        DesktopGeometry.CheckCapture(new Rectangle(0, 0, 5000, 5000), large);
        Reject(() => DesktopGeometry.CheckCapture(new Rectangle(0, 0, 5001, 5000), large), "框选超过 2500 万像素");
    }

    private static void SelectionRangeTests()
    {
        static void Rejected(Func<string> read, string expected, string label)
        {
            try { _ = read(); }
            catch (UserError error) { Check(error.Message == expected, label); return; }
            throw new InvalidOperationException("未拒绝 " + label);
        }

        // Different spans can contain identical text. Read each body only once.
        int snapshots = 0, bodies = 0, comparisons = 0;
        string Run(int[]? first, int[]? second, Func<bool>? focus = null)
        {
            snapshots = bodies = comparisons = 0;
            return SelectedText.ReadVerified<int>(
                () => ++snapshots == 1 ? first : second,
                span => _ => { bodies++; return span == 1 ? "甲🙂" : "乙"; },
                (a, b) => { comparisons++; return a == b; }, focus ?? (() => true), default);
        }
        Check(Run([1, 2], [1, 2]) == "甲🙂" + Environment.NewLine + "乙" &&
            snapshots == 2 && bodies == 2 && comparisons == 2, "逐段核实选区，正文只读取一次");
        Check(SelectedText.Read([_ => " \t", _ => "甲\n 乙", _ => "\r\n"], () => true) ==
            " \t" + Environment.NewLine + "甲\n 乙" + Environment.NewLine + "\r\n",
            "多选区保留各段空格、制表符和原始换行");
        Rejected(() => Run(null, null), SelectedText.Unavailable, "不支持划词不能当作空选区");
        Rejected(() => Run([], []), SelectedText.NoSelection, "确认光标处没有选中文字");
        Check(snapshots == 1 && bodies == 0 && comparisons == 0, "空选区不访问正文");
        Rejected(() => Run([], [], () => false), SelectedText.FocusChanged, "失焦不能当作空选区");
        Rejected(() => SelectedText.Read([_ => ""], () => true), SelectedText.Unavailable,
            "非空范围读不到文字不能当作空选区");
        Rejected(() => SelectedText.Read([_ => "甲", _ => ""], () => true), SelectedText.Unavailable,
            "多选区缺失一段时不提交残缺正文");
        Rejected(() => SelectedText.Read([_ => "甲", _ => throw new UserError(SelectedText.Unavailable),
            _ => throw new InvalidOperationException("单段失败后继续读取")], () => true),
            SelectedText.Unavailable, "多选区单段异常立即终止");
        Rejected(() => Run([1], []), SelectedText.SelectionChanged, "读取中途清空选区");
        Rejected(() => Run([1], null), SelectedText.SelectionChanged, "复核时无法取得范围");
        Rejected(() => Run([1, 2], [1, 3]), SelectedText.SelectionChanged, "同一控件改选相同正文的另一段");
        Check(comparisons == 2 && bodies == 2, "改选时不读取新选区正文");
        Rejected(() => Run([1], [1], () => bodies == 0), SelectedText.FocusChanged, "读取后失焦");
        Check(snapshots == 1 && comparisons == 0, "失焦后不再查询选区");
        Rejected(() => Run([1], [1], () => comparisons == 0), SelectedText.FocusChanged, "复核后再次检查焦点");

        using var stop = new CancellationTokenSource();
        snapshots = 0;
        try
        {
            SelectedText.ReadVerified<int>(() => { if (++snapshots == 2) stop.Cancel(); return [1]; },
                _ => _ => "内容", (_, _) => throw new InvalidOperationException("取消后仍调用了范围比较"),
                () => true, stop.Token);
            throw new InvalidOperationException("未取消选区复核");
        }
        catch (OperationCanceledException) { Check(snapshots == 2, "复核超时后不继续比较选区"); }
    }

    private static void SelectionWorkerTests()
    {
        var own = (uint)Environment.ProcessId;
        var target = new SelectionTarget(123, own + 1, 321);
        Check(target.Matches(target) && !target.Matches(target with { Focus = 456 }) &&
            !target.Matches(target with { Window = 124 }) && !target.Matches(target with { ProcessId = own + 2 }),
            "排队后窗口、进程或焦点子控件变化时取消取词");
        Check(!default(SelectionTarget).Available && !(target with { ProcessId = own }).Available, "排除空窗口和自身");
        Check(target.SameWindow(target with { Focus = 0 }) && target.SameWindow(target with { Focus = 456 }),
            "截图允许当前窗口内焦点控件变化");
        Check(!target.SameWindow(default) && !target.SameWindow(target with { Window = 124 }) &&
            !target.SameWindow(target with { ProcessId = own + 2 }), "截图前后切换窗口或进程均不交付");
        var region = new Rectangle(-263, -51, 256, 144);
        Point? covered = null;
        var windows = new CaptureWindows(region, point =>
        {
            if (!region.Contains(point)) throw new InvalidOperationException("窗口检查超出选区");
            return point == covered ? 3 : point.Y < 0 ? 1 : 2;
        });
        Check(windows.Unchanged(), "跨多个窗口的原始选区可以截图");
        covered = new Point(region.Right - 1, region.Bottom - 1);
        Check(!windows.Unchanged(), "选区右下角出现不抢焦点的遮挡窗口");
        covered = new Point(-136, 20);
        Check(!windows.Unchanged(), "屏幕原点左侧的选区中心被遮挡");
        covered = null;
        Check(windows.Unchanged(), "取消遮挡后窗口一致");
        var unknown = target with { Focus = 0 };
        Check(!unknown.Available && !unknown.Matches(unknown), "无法取得焦点控件时两次空值不能冒充焦点未变");

        // Hold the native calls independently of their cancelled UI waits.
        var worker = new SelectionWorker();
        var field = target with { Focus = 456 };
        var other = new SelectionTarget(900, own + 2, 901);
        const string busy = "前一个应用尚未响应，请稍后再试。";
        const string timedOut = "读取选区超时，请重试或手动粘贴。";
        const string full = "两次取词仍未返回。请手动粘贴，或保存工作后重启 toe-AI。";
        void Denied(SelectionTarget rejected, string expected, string label)
        {
            try
            {
                worker.RunAsync(rejected, _ => throw new InvalidOperationException("误入提供者 " + label),
                    default).GetAwaiter().GetResult();
            }
            catch (UserError error) { Check(error.Message == expected, label); return; }
            throw new InvalidOperationException("未拒绝 " + label);
        }
        bool Retry(SelectionTarget desired)
        {
            try { return worker.RunAsync(desired, _ => "新选区", default).GetAwaiter().GetResult() == "新选区"; }
            catch (UserError) { return false; }
        }
        Denied(default, SelectedText.Unavailable, "空窗口不能调用提供者");
        Denied(unknown, SelectedText.Unavailable, "未知焦点不能调用提供者");
        Denied(target with { ProcessId = own }, SelectedText.Unavailable, "自身窗口不能调用提供者");
        try
        {
            worker.RunAsync(target, _ => throw new InvalidOperationException("已取消仍访问提供者"),
                new CancellationToken(true)).GetAwaiter().GetResult();
            throw new InvalidOperationException("已取消的请求未被拒绝");
        }
        catch (OperationCanceledException) { Check(Retry(target), "提前取消不会留下一次占用"); }
        using var stop = new CancellationTokenSource();
        using var stopOther = new CancellationTokenSource();
        using var started = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        using var otherStarted = new ManualResetEventSlim();
        using var otherRelease = new ManualResetEventSlim();
        int stale = 0;
        string Slow(int length)
        {
            started.Set();
            if (!release.Wait(TimeSpan.FromSeconds(15))) throw new TimeoutException();
            return "迟到的内容";
        }
        var pending = worker.RunAsync(target, token => SelectedText.Read(
            [Slow, _ => { stale++; return "下一段"; }], () => true, token), stop.Token);
        try
        {
            Check(started.Wait(TimeSpan.FromSeconds(5)), "后台取词已启动");
            Denied(field, busy, "正常等待时不同输入框也不能并发");
            stop.Cancel();
            try { pending.GetAwaiter().GetResult(); throw new InvalidOperationException("未取消等待取词"); }
            catch (OperationCanceledException) { Check(pending.IsCanceled, "超时后立即结束前台等待"); }
            Check(worker.TimeoutMessage == timedOut, "首次超时仍可重试");
            Denied(target, busy, "前次超时仍占用时不重复读取同一控件");
            Check(Retry(field), "前次仍挂起时可读取同进程另一个明确控件");
            try
            {
                worker.RunAsync(field, _ => throw new IOException(), default).GetAwaiter().GetResult();
                throw new InvalidOperationException("未传递读取异常");
            }
            catch (IOException) { Check(Retry(field), "备用读取异常后可再次使用"); }
            var second = worker.RunAsync(other, _ =>
            {
                otherStarted.Set();
                if (!otherRelease.Wait(TimeSpan.FromSeconds(15))) throw new TimeoutException();
                throw new IOException("迟到的提供者异常");
            }, stopOther.Token);
            Check(otherStarted.Wait(TimeSpan.FromSeconds(5)), "在其他应用开始第二次读取");
            Denied(field, busy, "已有一个有效读取时不再启动新请求");
            stopOther.Cancel();
            try { second.GetAwaiter().GetResult(); throw new InvalidOperationException("未取消第二次取词"); }
            catch (OperationCanceledException) { Check(second.IsCanceled, "第二次超时也结束等待"); }
            Check(worker.TimeoutMessage == full, "两个提供者均超时时立即提示重启或手动粘贴");
            Denied(field, full, "两个提供者仍挂起时拒绝第三个并提示恢复方法");
            release.Set();
            Check(SpinWait.SpinUntil(() => Retry(target), TimeSpan.FromSeconds(5)) && stale == 0 &&
                pending.IsCanceled, "原提供者返回后可重试，迟到结果不交付且不读下一段");
            Check(worker.TimeoutMessage == timedOut, "旧提供者返回后恢复通常提示");
            Denied(other, busy, "旧请求结束不会释放另一控件的占用");
            otherRelease.Set();
            Check(SpinWait.SpinUntil(() => Retry(other), TimeSpan.FromSeconds(5)) && second.IsCanceled,
                "迟到异常不会覆盖取消状态，释放后可重试");
            for (int i = 0; i < 8; i++)
                Check(Retry(i % 2 == 0 ? field : target), "连续取词可重用 " + i);
        }
        finally
        {
            release.Set();
            otherRelease.Set();
        }
    }
}
