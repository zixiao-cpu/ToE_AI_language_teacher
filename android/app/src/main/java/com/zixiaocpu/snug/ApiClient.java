package com.zixiaocpu.snug;

import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** A bounded native transport. Stream decoding, model selection and confirmation stay in the shared UI. */
final class ApiClient implements AutoCloseable {
    static final int MAX_RESPONSE = 8 * 1024 * 1024;
    private static final String TIMEOUT = "模型服务响应超时，请稍后再试。";
    private static final String TOO_LARGE = "模型回复超过 8 MiB，请缩短内容。";
    interface Credentials { String load(String account, Endpoint endpoint) throws Failure; }
    interface Events {
        boolean templateError(String json);
        void head(long id, int status, String contentType, boolean templateError);
        void chunk(long id, String text);
        void done(long id);
        void error(long id, String error);
    }

    private final Credentials credentials;
    private final Events events;
    private final int timeoutMs;
    private final ThreadPoolExecutor pool = new ThreadPoolExecutor(4, 4, 20, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(12));
    private final ExecutorService disconnects = Executors.newFixedThreadPool(2);
    private final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1);
    private final ConcurrentHashMap<Long, Call> active = new ConcurrentHashMap<>();

    ApiClient(Credentials credentials, Events events, int timeoutMs) {
        this.credentials = credentials;
        this.events = events;
        this.timeoutMs = timeoutMs;
        pool.allowCoreThreadTimeOut(true);
        timer.setRemoveOnCancelPolicy(true);
    }

    void request(long id, String base, String path, String format, String method, String body, String account, String key) {
        Call call = new Call(id);
        if (active.putIfAbsent(id, call) != null) return;
        try {
            call.deadline = timer.schedule(() -> call.stop(true), timeoutMs, TimeUnit.MILLISECONDS);
            call.work = pool.submit(() -> call.send(base, path, format, method, body, account, key));
        } catch (RejectedExecutionException busy) {
            call.finish("同时发出的请求过多，请稍后重试。");
        }
    }

    void cancel(long id) {
        Call call = active.get(id);
        if (call != null) call.stop(false);
    }

    public void close() {
        for (Call call : active.values()) call.stop(false);
        pool.shutdownNow();
        timer.shutdownNow();
        disconnects.shutdown();
    }

    private final class Call {
        final long id;
        final AtomicBoolean ended = new AtomicBoolean();
        volatile HttpURLConnection connection;
        volatile Future<?> work, deadline;

        Call(long id) { this.id = id; }

        private boolean release() {
            if (!ended.compareAndSet(false, true)) return false;
            active.remove(id, this);
            Future<?> guard = deadline;
            if (guard != null) guard.cancel(false);
            return true;
        }
        void finish(String error) {
            if (!release()) return;
            if (error == null) events.done(id);
            else events.error(id, error);
        }
        void stop(boolean overdue) {
            if (!release()) return;
            Future<?> job = work;
            if (job != null) job.cancel(true);
            HttpURLConnection conn = connection;
            if (conn != null) {
                try { disconnects.execute(conn::disconnect); }
                catch (RejectedExecutionException closing) { /* send() releases its connection as well. */ }
            }
            if (overdue) events.error(id, TIMEOUT);
        }
        void send(String base, String path, String format, String method, String body, String account, String key) {
            if (ended.get()) return;
            try {
                Endpoint endpoint = new Endpoint(base, format);
                URL url = endpoint.resource(path, method, body);
                if ((key == null || key.isEmpty()) && account != null && !account.isEmpty()) {
                    key = credentials.load(account, endpoint);
                }
                if (ended.get()) return;
                HttpURLConnection conn = (HttpURLConnection) (endpoint.local ?
                    url.openConnection(Proxy.NO_PROXY) : url.openConnection());
                connection = conn;
                conn.setInstanceFollowRedirects(false);
                conn.setUseCaches(false);
                conn.setConnectTimeout(Math.min(15_000, timeoutMs));
                conn.setReadTimeout(timeoutMs);
                conn.setRequestMethod(method);
                conn.setRequestProperty("Accept", "GET".equals(method) ? "application/json" : "text/event-stream, application/json");
                endpoint.authorize(key, conn::setRequestProperty);
                if (ended.get()) return;
                if ("POST".equals(method)) {
                    byte[] data = body.getBytes(StandardCharsets.UTF_8);
                    if (data.length > Endpoint.MAX_JSON) throw new Failure("请求过大，请缩小图片或缩短正文。");
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(data.length);
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    try (OutputStream output = conn.getOutputStream()) {
                        for (int pos = 0; pos < data.length && !ended.get(); pos += 16384) {
                            output.write(data, pos, Math.min(16384, data.length - pos));
                        }
                    }
                }
                if (ended.get()) return;
                int status = conn.getResponseCode();
                if (ended.get()) return;
                if (status < 100 || status > 599) throw new IOException();
                String contentType = conn.getContentType();
                String mime = contentType == null ? "" : contentType.split(";", 2)[0].trim();
                if (!mime.matches("[A-Za-z0-9.+-]{1,80}/[A-Za-z0-9.+-]{1,80}") ||
                    (key != null && key.length() >= 6 && mime.contains(key))) mime = "";
                boolean template = endpoint.local && "/chat/completions".equals(path) &&
                    (status == 400 || status == 422 || status == 500) &&
                    (mime.equalsIgnoreCase("application/json") || mime.toLowerCase(java.util.Locale.ROOT).endsWith("+json")) &&
                    probeTemplateError(conn);
                if (ended.get()) return;
                events.head(id, status, mime, template);
                if (status >= 200 && status < 300) {
                    if (conn.getContentLengthLong() > MAX_RESPONSE) throw new TooLarge();
                    String secret = "GET".equals(method) && key != null && key.length() >= 6 ? key : null;
                    try (InputStream stream = conn.getInputStream()) { read(stream, secret); }
                }
                // No response body on failures: it may contain vendor diagnostics, user text or keys.
                finish(null);
            } catch (Failure failure) { finish(failure.getMessage()); }
            catch (TooLarge large) { finish(TOO_LARGE); }
            catch (SocketTimeoutException timeout) { finish(TIMEOUT); }
            catch (Exception ignored) { finish("无法连接模型服务，请检查网络、地址和证书。"); }
            finally {
                HttpURLConnection conn = connection;
                connection = null;
                if (conn != null) conn.disconnect();
            }
        }
        // Local chat servers can reject their own template. Only forward this one bit, never provider diagnostics.
        private boolean probeTemplateError(HttpURLConnection conn) {
            final int limit = 32 * 1024;
            try (InputStream input = conn.getErrorStream()) {
                if (input == null) return false;
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                while (bytes.size() < limit && !ended.get()) {
                    int n = input.read(chunk, 0, Math.min(chunk.length, limit - bytes.size()));
                    if (n < 0) break;
                    bytes.write(chunk, 0, n);
                }
                return events.templateError(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            } catch (Exception ignored) { return false; }
        }
        void read(InputStream input, String secret) throws IOException, Failure {
            // Model catalogs (including pagination) must not reflect a stored credential into the page.
            StringBuilder catalog = secret == null ? null : new StringBuilder();
            InputStreamReader reader = new InputStreamReader(new Limited(input), StandardCharsets.UTF_8.newDecoder());
            char[] chars = new char[8192];
            int carried = 0;
            while (!ended.get()) {
                int count = reader.read(chars, carried, chars.length - carried);
                if (count < 0) break;
                int size = count + carried;
                carried = size > 0 && Character.isHighSurrogate(chars[size - 1]) ? 1 : 0;
                if (size > carried && !ended.get()) {
                    if (catalog != null) catalog.append(chars, 0, size - carried);
                    else events.chunk(id, new String(chars, 0, size - carried));
                }
                if (carried != 0) chars[0] = chars[size - 1];
            }
            if (carried != 0 && !ended.get()) throw new IOException("Incomplete Unicode");
            if (catalog == null || ended.get()) return;
            if (containsSecret(catalog, secret)) throw new Failure("服务返回了包含密钥的内容，已拦截。请检查渠道。");
            for (int start = 0; start < catalog.length() && !ended.get();) {
                int end = Math.min(catalog.length(), start + chars.length);
                if (Character.isHighSurrogate(catalog.charAt(end - 1))) --end;
                events.chunk(id, catalog.substring(start, end));
                start = end;
            }
        }
    }

    static boolean isTemplateMessage(Object message) {
        String prefix = "Error rendering prompt with jinja template";
        return message instanceof String && ((String) message).trim().regionMatches(true, 0, prefix, 0, prefix.length());
    }

    static boolean containsSecret(StringBuilder raw, String key) {
        if (raw.indexOf(key) >= 0) return true;
        if (raw.indexOf("\\") < 0) return false;
        StringBuilder decoded = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '\\' && i + 1 < raw.length()) {
                char escape = raw.charAt(++i);
                if (escape == 'u' && i + 4 < raw.length()) {
                    int code = 0;
                    for (int j = 1; j <= 4; j++) {
                        int digit = Character.digit(raw.charAt(i + j), 16);
                        if (digit < 0) { code = -1; break; }
                        code = (code << 4) | digit;
                    }
                    if (code >= 0) { c = (char) code; i += 4; }
                } else if (escape == '/' || escape == '"' || escape == '\\') c = escape;
            }
            decoded.append(c);
        }
        return decoded.indexOf(key) >= 0;
    }

    private static final class TooLarge extends IOException { private static final long serialVersionUID = 1L; }
    private static final class Limited extends FilterInputStream {
        int bytes;
        Limited(InputStream stream) { super(stream); }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            int count = in.read(b, off, len);
            if (count > 0 && (bytes += count) > MAX_RESPONSE) throw new TooLarge();
            return count;
        }
        @Override public int read() throws IOException {
            int value = in.read();
            if (value != -1 && ++bytes > MAX_RESPONSE) throw new TooLarge();
            return value;
        }
    }
}
