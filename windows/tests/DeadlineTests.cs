using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Snug;

internal static partial class Program
{
    // Advance the actual CancellationTokenSource timers without sleeping for minutes.
    private sealed class DeadlineClock : TimeProvider
    {
        private readonly HashSet<Alarm> timers = [];
        private TimeSpan now;
        public int Count { get { lock (timers) return timers.Count; } }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan due, TimeSpan period)
        {
            var timer = new Alarm(this, callback, state);
            lock (timers)
            {
                timers.Add(timer);
                timer.Change(due, period);
            }
            return timer;
        }

        public void Advance(int seconds)
        {
            Alarm[] due;
            lock (timers)
            {
                now += TimeSpan.FromSeconds(seconds);
                due = timers.Where(item => item.Due <= now).OrderBy(item => item.Due).ToArray();
            }
            foreach (var timer in due) timer.Fire();
        }

        private sealed class Alarm(DeadlineClock clock, TimerCallback callback, object? state) : ITimer
        {
            public TimeSpan Due { get; private set; }
            public void Fire()
            {
                lock (clock.timers)
                {
                    if (!clock.timers.Contains(this) || Due > clock.now) return;
                    Due = TimeSpan.MaxValue;
                }
                callback(state);
            }
            public bool Change(TimeSpan due, TimeSpan period)
            {
                if (period != Timeout.InfiniteTimeSpan) throw new InvalidOperationException("只支持单次计时器");
                lock (clock.timers)
                {
                    if (!clock.timers.Contains(this)) return false;
                    Due = due == Timeout.InfiniteTimeSpan ? TimeSpan.MaxValue : clock.now + due;
                    return true;
                }
            }
            public void Dispose() { lock (clock.timers) clock.timers.Remove(this); }
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }

    private sealed class TimedStream(DeadlineClock clock, (int Seconds, string Data)[] steps) : MemoryStream
    {
        private int index;
        public bool Closed { get; private set; }
        public override bool CanSeek => false;
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            if (index == steps.Length) return ValueTask.FromResult(0);
            var (seconds, data) = steps[index++];
            clock.Advance(seconds);
            token.ThrowIfCancellationRequested();
            return ValueTask.FromResult(Encoding.UTF8.GetBytes(data, buffer.Span));
        }
        protected override void Dispose(bool disposing)
        {
            Closed = true;
            base.Dispose(disposing);
        }
    }

    private static async Task DeadlineTests(KeyStore store)
    {
        const string sse = "text/event-stream", json = "application/json";
        const string data = "data: {\"choices\":[{\"delta\":{\"content\":\"增量\"}}]}\r\n\r\n";
        static bool TimedOut(JsonElement value, int seconds) =>
            Error(value) && value.GetProperty("error").GetString()!.Contains($"{seconds} 秒");

        async Task<JsonElement> Run(string request, int headerDelay, string type, params (int, string)[] body)
        {
            var clock = new DeadlineClock();
            var host = new TestDesktop();
            var transport = new Transport();
            TimedStream? stream = null;
            transport.Handler = (_, token) =>
            {
                clock.Advance(headerDelay);
                token.ThrowIfCancellationRequested();
                stream = new TimedStream(clock, body);
                var content = new StreamContent(stream);
                content.Headers.ContentType = new(type);
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = content });
            };
            using var bridge = new Bridge(host, store, new ModelClient(transport) { Clock = clock });
            await bridge.HandleAsync(request).WaitAsync(TimeSpan.FromSeconds(3));
            Check(clock.Count == 0 && (stream == null || stream.Closed), "请求结束立即释放计时器和响应流");
            return host.Last;
        }

        using (var network = ModelClient.CreateHandler())
            Check(network.ConnectTimeout == TimeSpan.FromSeconds(20), "连接超时仍为 20 秒");
        string completion = Message(1, "request", new
        {
            baseURL = "http://[::1]:1234/v1",
            format = Chat,
            path = "/completions",
            method = "POST",
            body = "{}"
        });
        string list = Message(1, "request", new { baseURL = Local, format = Chat, path = "/models", method = "GET" });
        Check(TimedOut(await Run(ChatRequest(1), 90, sse), 90), "本机模型 90 秒无响应头");
        Check(TimedOut(await Run(completion, 1, sse, (90, data)), 90), "回退协议响应头后无数据超时");
        Check(Ok(await Run(ChatRequest(1), 89, sse, (89, data), (89, data), (89, data),
            (89, data), (89, data), (65, "data: [DONE]\n\n"))), "持续返回增量可完成 599 秒的本机请求");
        Check(TimedOut(await Run(completion, 0, sse, Enumerable.Repeat((75, data), 8).ToArray()), 600),
            "本机持续输出仍有 600 秒总上限");
        Check(Ok(await Run(ChatRequest(1, "https://localhost/v1"), 80, sse, (40, "da"), (40, "ta:  中文"),
            (80, "回复\r\n"), (60, "data: [DONE]\n\n"))), "跨读取边界的 data 字段和内容均能续期");
        Check(TimedOut(await Run(ChatRequest(1), 0, sse, (1, data), (25, ": keep-alive\r\n"),
            (25, "event: ping\nid: 5\n"), (25, "data:  \n\n"), (15, data)), 90), "空事件、注释和心跳不能续期");
        Check(Ok(await Run(ChatRequest(1), 80, json, (80, "{\"a\":"), (80, "true}"))), "非流式 JSON 增量也可续期");
        Check(TimedOut(await Run(ChatRequest(1), 0, json, (60, "  "), (30, "{}")), 90), "空白不算有效数据");
        foreach (string request in new[] { list, ChatRequest(1, Cloud) })
        {
            Check(Ok(await Run(request, 179, json, (0, "{}"))), "GET 或云端无 90 秒本机限制");
            Check(TimedOut(await Run(request, 70, json, (110, "{}")), 180), "GET 或云端仍是 180 秒总限");
        }

        var timer = new DeadlineClock();
        var desktop = new TestDesktop();
        var handler = new Transport();
        using var owner = new Bridge(desktop, store, new ModelClient(handler) { Clock = timer });
        handler.Handler = (_, _) => throw new TaskCanceledException("连接失败", new TimeoutException());
        await owner.HandleAsync(ChatRequest(2));
        Check(TimedOut(desktop.Last, 20) && timer.Count == 0, "连接超时单独提示并释放计时器");
        handler.Handler = async (_, token) =>
        {
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException();
        };
        var pending = owner.HandleAsync(ChatRequest(3));
        Check(timer.Count == 2, "本机模型启用总时限和无进展时限");
        await owner.HandleAsync(Message(3, "cancel"));
        await pending.WaitAsync(TimeSpan.FromSeconds(3));
        Check(desktop.Last.GetProperty("error").GetString() == "请求已取消。" && timer.Count == 0,
            "用户取消与计时超时可区分");
        int sent = desktop.Messages.Count;
        pending = owner.HandleAsync(ChatRequest(3));
        Check(timer.Count == 2, "取消后同一请求编号可以重用");
        owner.Dispose();
        await pending.WaitAsync(TimeSpan.FromSeconds(3));
        Check(timer.Count == 0 && desktop.Messages.Count == sent, "退出后取消请求并释放计时器，不回调已关闭窗口");
    }

    private static async Task LoopbackStall(KeyStore store)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var clock = new DeadlineClock();
        var host = new TestDesktop();
        using var bridge = new Bridge(host, store, new ModelClient { Clock = clock });
        var progress = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var heartbeat = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        host.OnMessage = item =>
        {
            if (!item.TryGetProperty("chunk", out _)) return;
            if (Combined(host.Messages).Contains("data: {")) progress.TrySetResult();
            if (Combined(host.Messages).Contains(": ping")) heartbeat.TrySetResult();
        };
        var pending = bridge.HandleAsync(ChatRequest(1, "http://" + listener.LocalEndpoint + "/v1"));
        using var peer = await listener.AcceptTcpClientAsync(timeout.Token);
        await using var stream = peer.GetStream();
        using var reader = new StreamReader(stream, Encoding.ASCII, false, leaveOpen: true);
        while (await reader.ReadLineAsync(timeout.Token) is { Length: > 0 }) { }
        await reader.ReadBlockAsync(new char[2], timeout.Token);
        await stream.WriteAsync("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {}\n\n"u8.ToArray(), timeout.Token);
        await progress.Task.WaitAsync(timeout.Token);
        clock.Advance(89);
        await stream.WriteAsync(": ping\n\n"u8.ToArray(), timeout.Token);
        await heartbeat.Task.WaitAsync(timeout.Token);
        clock.Advance(1);
        await pending.WaitAsync(timeout.Token);
        Check(host.Last.GetProperty("error").GetString()!.Contains("90 秒") && clock.Count == 0,
            "真实本机 HTTP 心跳不能阻止空闲超时");
        Check(await stream.ReadAsync(new byte[1], timeout.Token) == 0, "超时后真实 HTTP 连接已关闭");
    }
}
