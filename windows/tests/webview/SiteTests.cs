using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

namespace Snug;

internal static class SiteTests
{
    private const string Home = EmbeddedSite.Home;
    private static int checks;

    private static void Check(bool condition, string title)
    {
        if (!condition) throw new InvalidOperationException("未通过 " + title);
        checks++;
    }

    private static void Main()
    {
        Resources();
        Lifecycle();
        Diagnostics();
        Profiles();
        Console.WriteLine($"Windows 内嵌资源、WebView2 启动顺序、故障分类和自检隔离通过，共 {checks} 项。");
    }

    private static void Resources()
    {
        var site = new EmbeddedSite(Assembly.GetExecutingAssembly());
        foreach (var (path, mime, fragment) in new[]
        {
            ("", "text/html", "资源自检"),
            ("assets/view.js", "text/javascript", "中文🙂"),
            ("assets/view.css", "text/css", "display: block")
        })
        {
            var (stream, type) = site.Open("GET", Home + path) ?? throw new InvalidOperationException(path);
            using var first = stream;
            Check(type == mime + "; charset=utf-8", "类型 " + path);
            Check(stream.CanRead && stream.CanSeek && stream.Position == 0, "可读取新资源流 " + path);
            using var reader = new StreamReader(stream, new UTF8Encoding(false, true));
            Check(reader.ReadToEnd().Contains(fragment), "实际内容 " + path);
            var duplicate = site.Open("GET", Home + path)!.Value;
            using var second = duplicate.Body;
            Check(second.Position == 0 && second.Length == first.Length, "并发读取不共用游标 " + path);
            Check(EmbeddedSite.IsStartupAsset("GET", Home + path), "启动资源可被诊断 " + path);
        }
        foreach (var url in new[] { Home + "private.txt", Home + "index.html", Home + "assets/view.js.map",
            Home + "assets/view.js?x", Home + "assets/../view.js", Home + "#outside", Home + "missing",
            "https://other.invalid/", "https://snug.localhost.other.invalid/", "http://snug.localhost/",
            "file:///index.html", "about:blank" })
            Check(site.Open("GET", url) == null && !EmbeddedSite.Trusted(url), "拒绝未映射的页面或资源");
        Check(site.Open("POST", Home) == null && site.Open("HEAD", Home + "assets/view.js") == null,
            "拒绝非 GET");
        Check(!EmbeddedSite.IsStartupAsset("GET", Home + "favicon.ico") &&
            !EmbeddedSite.IsStartupAsset("GET", "https://other.invalid/assets/bad.js") &&
            !EmbeddedSite.IsStartupAsset("POST", Home), "非启动请求不使启动失败");
        Check(EmbeddedSite.Headers.Contains("connect-src 'none'") &&
            EmbeddedSite.Headers.Contains("worker-src 'none'") &&
            EmbeddedSite.Headers.Contains("script-src 'self'") &&
            EmbeddedSite.Headers.Contains("frame-src 'none'") &&
            EmbeddedSite.Headers.Contains("X-Content-Type-Options: nosniff"), "资源限制不变");
    }

    private static void Lifecycle()
    {
        var limits = new System.Collections.Generic.List<int>();
        var timed = new WebViewStartup(limits.Add, selfTest: true);
        Check(!timed.Start(1, "about:blank") && limits.Count == 0, "空白页面不能延长控件初始化时限");
        Check(timed.Start(2, Home) && limits is [45_000], "首次进入工作台有独立的加载时间");
        Check(!timed.Start(3, Home) && !timed.Complete(3, Home) && !timed.Complete(2, "about:blank") &&
            limits.Count == 1, "重复或无效导航不能延长时限");
        Check(timed.Complete(2, Home) && limits is [45_000, 30_000], "完整自检有独立时限");
        Check(!timed.Complete(2, Home) && timed.TryPresent(true) && !timed.TryPresent(true) &&
            limits.Count == 2, "完成和就绪事件不能重复延长自检");
        limits.Clear();
        var cancelled = new WebViewStartup(limits.Add, selfTest: true);
        cancelled.Stop();
        Check(!cancelled.Start(1, Home) && !cancelled.Complete(1, Home) && limits.Count == 0,
            "停止后不能重新启动计时");
        var normal = new WebViewStartup(limits.Add);
        Check(normal.Start(1, Home) && normal.Complete(1, Home) && !normal.TryPresent(false) &&
            limits is [45_000], "正常启动的页面加载和就绪握手共用一次时限");

        var early = new WebViewStartup();
        Check(!early.Interactive, "主界面出现前不能缩放或聚焦");
        Check(!early.CanReceive(Home, Home), "导航开始前不能接收消息");
        Check(!early.Start(1, "about:blank") && early.Start(2, Home), "空白页不消耗首次主页导航");
        Check(!early.Start(3, Home) && !early.Start(4, Home + "#link"), "拒绝用户刷新或二次链接");
        Check(!early.Expects(1) && !early.Expects(3) && early.Expects(2), "拒绝事件不影响主页完成");
        Check(!early.CanReceive(Home, "about:blank") && !early.CanReceive(Home + "x", Home),
            "发送页和当前页必须同时受信任");
        Check(early.CanReceive(Home, Home) && !early.TryPresent(true), "提前就绪不能撤下加载提示");
        Check(!early.Complete(3, Home) && !early.Loaded, "忽略被取消的其他导航");
        Check(early.Complete(2, Home) && early.TryPresent(true) && early.Presented,
            "先收到就绪，后收到加载完成");
        Check(early.Interactive, "完全加载后允许原生窗口操作网页");
        Check(!early.TryPresent(true) && !early.Expects(2) && !early.Complete(2, Home),
            "重复消息不能再次显示主页");
        early.Stop();
        Check(!early.Interactive, "错误恢复页不能再操作失效窗口");
        Check(!early.CanReceive(Home, Home) && !early.TryPresent(true), "进程退出后不接收排队消息");
        var late = new WebViewStartup();
        Check(late.Start(1, Home) && late.Complete(1, Home) && !late.TryPresent(false),
            "只完成页面导航时仍保留加载状态");
        Check(late.TryPresent(true), "后收到就绪时显示工作台");
        var wrong = new WebViewStartup();
        Check(wrong.Start(1, Home) && !wrong.Complete(1, "https://other.invalid/") && !wrong.TryPresent(true),
            "成功事件的当前页也必须受信任");
        foreach (var phase in new[] { 0, 1, 2 })
        {
            var timeout = new WebViewStartup();
            if (phase > 0) timeout.Start(1, Home);
            if (phase > 1) timeout.Complete(1, Home);
            timeout.Stop();
            timeout.Stop();
            Check(!timeout.Start(1, Home) && !timeout.Expects(1) && !timeout.Complete(1, Home) &&
                !timeout.CanReceive(Home, Home) && !timeout.TryPresent(true), $"阶段 {phase} 失败后迟到事件不能恢复页面");
        }
        var retry = new WebViewStartup();
        Check(retry.Start(1, Home) && retry.Complete(1, Home) && retry.TryPresent(true), "重新创建环境可启动新尝试");
    }

    private static void Diagnostics()
    {
        foreach (int stage in new[] { 15, 16, 17, 18, 76 })
            Check(WebViewStartup.PollStage(stage.ToString()) == stage, "保留工作台自检阶段 " + stage);
        foreach (string? unknown in new string?[] { null, "", "0", "1", "-1", "70", "true", "null", "18.0" })
            Check(WebViewStartup.PollStage(unknown) == 14, "意外脚本返回值不能成为成功或其他诊断码");
        Check(WebViewStartup.ErrorCode(72, new Exception(), true) == 10, "保持无运行时退出码");
        Check(WebViewStartup.ErrorCode(72, new UnauthorizedAccessException(), false) == 70, "数据目录拒绝访问");
        Check(WebViewStartup.ErrorCode(73, new COMException(null, unchecked((int)0x80070005)), false) == 70,
            "控制器权限失败");
        foreach (Exception error in new Exception[] { new DllNotFoundException(), new BadImageFormatException(),
            new EntryPointNotFoundException(), new COMException(null, unchecked((int)0x8007007E)) })
            Check(WebViewStartup.ErrorCode(72, new InvalidOperationException("wrapper", error), false) == 71,
                "区分本机加载器失败");
        foreach (int stage in new[] { 11, 12, 72, 73 })
            Check(WebViewStartup.ErrorCode(stage, new InvalidOperationException(), false) == stage, "保留阶段 " + stage);

        string interrupted = WebViewStartup.RecoveryNotice(WebViewStartup.InterruptedNotice, true, false, false);
        Check(interrupted.Contains("设备策略") && interrupted.Split("重新打开").Length == 2, "加载中断仅提示一次重启");
        string dirty = WebViewStartup.RecoveryNotice("通信中断。", true, true, false);
        Check(dirty.Contains("未保存的内容可能已丢失") && dirty.Contains("重新打开"), "无草稿时提示风险及重启");
        string backup = WebViewStartup.RecoveryNotice("通信中断。", true, true, true);
        Check(backup.Contains("暂存草稿") && !backup.Contains("重新打开"), "有草稿时提示先导出");
        const string retry = "请安装后重新打开 toe-AI。";
        Check(WebViewStartup.RecoveryNotice(retry, false, false, false) == retry, "保留安装提示");
    }

    private static void Profiles()
    {
        const string token = "b7bcc0206c2c4973973d10f4ee859971";
        int reads = 0, signals = 0;
        string? ReadId() { reads++; return token; }
        SelfTestProfile.SignalCompletion(false, 0, ReadId, _ => signals++);
        SelfTestProfile.SignalCompletion(true, 28, ReadId, _ => signals++);
        SelfTestProfile.SignalCompletion(true, 75, ReadId, _ => signals++);
        Check(reads == 0 && signals == 0, "提前结束或清理失败不能确认完成");
        foreach (string? invalid in new string?[] { null, "", "other", @"Global\event", Guid.Empty.ToString("N") })
            SelfTestProfile.SignalCompletion(true, 0, () => invalid, _ => signals++);
        Check(signals == 0, "无效标识不能打开任意事件");
        SelfTestProfile.SignalCompletion(true, 0, ReadId, name =>
        {
            if (name == @"Local\snug.SelfTest." + token) signals++;
        });
        Check(reads == 1 && signals == 1, "仅一次确认当前会话的完成事件");
        SelfTestProfile.SignalCompletion(true, 0, ReadId, _ => throw new UnauthorizedAccessException());
        Check(reads == 2 && signals == 1, "调用方已退出时保留命令行结果");
        string[] test = ["--self-test"];
        Check(SelfTestProfile.CanStart([], () => throw new Exception()) &&
            SelfTestProfile.CanStart(["--self-test-window"], () => throw new Exception()),
            "普通启动和纯窗口测试不读取覆盖设置");
        Check(SelfTestProfile.CanStart(test, () => null) && SelfTestProfile.CanStart(test, () => ""),
            "未指定覆盖时可完整自检");
        Check(!SelfTestProfile.CanStart(test, () => "shared") && !SelfTestProfile.CanStart(test, () => " ") &&
            !SelfTestProfile.CanStart(test, () => throw new UnauthorizedAccessException()),
            "覆盖值非空或无法读取时停止自检");

        string expected = Path.GetFullPath(Path.Combine("临时 测试", "WebView2"));
        Check(SelfTestProfile.Matches(expected, () => expected), "允许独立临时配置目录");
        Check(SelfTestProfile.Matches(expected, () => expected.ToUpperInvariant() + Path.DirectorySeparatorChar) &&
            SelfTestProfile.Matches(expected + Path.DirectorySeparatorChar, () => expected + Path.AltDirectorySeparatorChar),
            "Windows 路径忽略大小写和尾分隔符");
        Check(SelfTestProfile.Matches(expected, () => Path.Combine(expected, "..", "WebView2")),
            "规范化绝对路径后比较");
        foreach (string? actual in new[] { null, "", ".", "WebView2", expected + "2", expected + "\0", Path.Combine(expected, "shared") })
            Check(!SelfTestProfile.Matches(expected, () => actual), "拒绝非预期目录");
        Check(!SelfTestProfile.Matches(expected, () => throw new NotImplementedException()) &&
            !SelfTestProfile.Matches(expected, () => throw new COMException()), "无法核对实际目录时停止自检");

        int attempts = 0, waits = 0;
        static bool Gone() => true;
        int status = SelfTestProfile.Finish(0, false, () =>
        {
            if (++attempts < 3) throw new IOException();
        }, Gone, () => waits++);
        Check(status == 0 && attempts == 3 && waits == 3, "短暂占用后清理并复核");
        static void Locked() => throw new UnauthorizedAccessException();
        static void NoDelay() { }
        Check(SelfTestProfile.Finish(0, false, Locked, Gone, NoDelay) == 28, "自检通过但清理失败时报告 28");
        Check(SelfTestProfile.Finish(77, false, Locked, Gone, NoDelay) == 77, "清理失败不能掩盖原始诊断码");
        Check(SelfTestProfile.Finish(0, true, Locked, Gone, NoDelay) == 0, "窗口自检沿用原退出规则");
        static void Vanished() => throw new DirectoryNotFoundException();
        Check(SelfTestProfile.Finish(0, false, Vanished, Gone, NoDelay) == 0,
            "目录已删除不视为清理失败");
        Check(SelfTestProfile.Finish(0, false, Vanished, () => false, NoDelay) == 28,
            "子目录消失但顶层尚在不能算作清理成功");
        Check(SelfTestProfile.Finish(0, false, () => { }, () => false, NoDelay) == 28,
            "删除返回时顶层仍在不能算作清理成功");
        Check(SelfTestProfile.Finish(0, false, () => { }, () => throw new UnauthorizedAccessException(), NoDelay) == 28,
            "不能将无法核对的路径当作已删除");
        waits = 0;
        Check(SelfTestProfile.Finish(0, false, () => { }, Gone, () => waits++) == 0 && waits == 1,
            "稳定消失只等待一次");
        string root = Directory.CreateTempSubdirectory("snug-cleanup-test-").FullName;
        try
        {
            Check(!SelfTestProfile.Missing(root), "存在的临时目录不能报缺失");
            attempts = waits = 0;
            status = SelfTestProfile.Finish(0, false, () =>
            {
                attempts++;
                Directory.Delete(root, true);
            }, () => SelfTestProfile.Missing(root), () =>
            {
                if (++waits != 1) return;
                Directory.CreateDirectory(Path.Combine(root, "WebView2"));
                File.WriteAllText(Path.Combine(root, "WebView2", "late"), "test");
            });
            Check(status == 0 && attempts == 2 && waits == 2 && SelfTestProfile.Missing(root),
                "退出后恢复写入时重试清理并再次核对");
            Check(SelfTestProfile.Missing(Path.Combine(root, "WebView2")), "缺少父目录时也确认缺失");
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }
}
