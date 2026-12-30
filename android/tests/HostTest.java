package com.zixiaocpu.snug;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import javax.crypto.KeyGenerator;

/** Exercises the actual Java transport, cryptographic API binding and file codecs without an SDK or external services. */
public final class HostTest {
    static final String FORMAT = "openai_chat";
    static final String ACCOUNT = UUID.randomUUID().toString();
    static final String KEY = "fixture-credential";
    static final String LOCAL = "http://127.0.0.1:1234/v1";
    static final String CLOUD = "https://model.example/v1";
    static final String POST = "/chat/completions";
    static int count;

    interface Check { void run() throws Exception; }
    static void check(boolean condition, String description) {
        count++;
        if (!condition) throw new AssertionError(description);
    }
    static void refused(Check operation) throws Exception {
        try { operation.run(); }
        catch (Failure | GeneralSecurityException expected) { count++; return; }
        throw new AssertionError("expected rejection");
    }

    static void endpoints() throws Exception {
        for (String url : new String[] {LOCAL, "http://localhost/v1", "https://[::1]/v1"}) {
            check(new Endpoint(url, FORMAT).local, "loopback");
        }
        for (String url : new String[] {"file:///v1", "https://u@site.example/v1", "http://192.168.0.5/v1",
                "http://127.0.0.1.example/v1", "http://localhost:0/v1", "https://site.example:65536/v1",
                CLOUD + "?token=abc", CLOUD + "#fragment", CLOUD + "/", CLOUD + "/%0A",
                CLOUD + "/%2e%2e/root", CLOUD + "/a%5cb", CLOUD + "/x%3fy"}) {
            refused(() -> new Endpoint(url, FORMAT));
        }
        refused(() -> new Endpoint(LOCAL, "openai_responses"));
        refused(() -> new Endpoint(CLOUD, "unrecognized"));
        Endpoint local = new Endpoint(LOCAL, FORMAT);
        check(local.resource(POST, "POST", "{}").toString().equals(LOCAL + POST), "post URL");
        local.resource("/completions", "POST", "{}");
        local.resource("/models", "GET", null);
        for (String route : new String[]{"/chat/completions?next=true", "//host.example", "/../models", "/models?after_id=x"}) {
            refused(() -> local.resource(route, "GET", null));
        }
        refused(() -> local.resource("/models", "GET", "{}"));
        refused(() -> local.resource(POST, "POST", null));
        refused(() -> local.resource(POST, "DELETE", "{}"));
        Endpoint openai = new Endpoint(CLOUD, FORMAT);
        refused(() -> openai.resource("/completions", "POST", "{}"));
        refused(() -> openai.authorize("", (a,b) -> {}));
        refused(() -> openai.checkKey("abc\nheader"));
        refused(() -> openai.checkKey(" repeated"));
        refused(() -> new Endpoint(CLOUD + "/" + KEY, FORMAT).checkKey(KEY));
        refused(() -> Endpoint.checkAccount("not-a-uuid"));
        Map<String, String> headers = new HashMap<>();
        openai.authorize(KEY, headers::put);
        check(headers.equals(Map.of("Authorization", "Bearer " + KEY)), "bearer");
        Endpoint resp = new Endpoint(CLOUD, "openai_responses");
        resp.resource("/responses", "POST", "{}");
        refused(() -> resp.resource(POST, "POST", "{}"));
        Endpoint anthropic = new Endpoint(CLOUD, "anthropic");
        anthropic.resource("/messages", "POST", "{}");
        anthropic.resource("/models?after_id=model%2Fkey", "GET", null);
        refused(() -> anthropic.resource("/models?after_id=x&key=y", "GET", null));
        headers.clear();
        anthropic.authorize(KEY, headers::put);
        check(headers.equals(Map.of("x-api-key", KEY, "anthropic-version", "2023-06-01")), "anthropic");
        Endpoint gemini = new Endpoint(CLOUD, "gemini_native");
        gemini.resource("/models?pageToken=x", "GET", null);
        gemini.resource("/models/gemini-2.5:streamGenerateContent?alt=sse", "POST", "{}");
        refused(() -> gemini.resource("/models/../../id:streamGenerateContent?alt=sse", "POST", "{}"));
        headers.clear();
        gemini.authorize(KEY, headers::put);
        check(headers.equals(Map.of("x-goog-api-key", KEY)), "gemini");
        check(ApiClient.isTemplateMessage("   ERROR rendering prompt with jinja template\n..."), "template");
        check(!ApiClient.isTemplateMessage("Prefix error rendering prompt with jinja template"), "strict prefix");
        check(!ApiClient.isTemplateMessage(400), "strict type");
    }

    static void credentials() throws Exception {
        var generator = KeyGenerator.getInstance("AES");
        generator.init(256);
        var key = generator.generateKey();
        var target = new Endpoint(CLOUD, FORMAT);
        var sealed = CredentialBox.seal(key, ACCOUNT, target, KEY);
        check(!sealed.contains(KEY), "no cleartext credentials");
        check(!CredentialBox.seal(key, ACCOUNT, target, KEY).equals(sealed), "fresh IV");
        check(KEY.equals(CredentialBox.open(key, ACCOUNT, target, sealed)), "round trip");
        refused(() -> CredentialBox.open(key, ACCOUNT, new Endpoint(CLOUD + "/custom", FORMAT), sealed));
        refused(() -> CredentialBox.open(key, ACCOUNT, new Endpoint(CLOUD, "anthropic"), sealed));
        refused(() -> CredentialBox.open(key, UUID.randomUUID().toString(), target, sealed));
        check(ApiClient.containsSecret(new StringBuilder("fixture-\\u0063redential"), KEY), "escaped key");
        check(ApiClient.containsSecret(new StringBuilder("abc\\/de\\\"f"), "abc/de\"f"), "escaped punctuation");
    }

    static ByteArrayInputStream input(byte[] data) { return new ByteArrayInputStream(data); }
    static void documents() throws Exception {
        check(DocumentCodec.markdownName(" ../../快速:记录.md").indexOf('/') < 0, "name sanitization");
        check("记录.markdown".equals(DocumentCodec.importedName("记录.MARKDOWN")), "markdown suffix");
        refused(() -> DocumentCodec.importedName("sample.md.exe"));
        String name = DocumentCodec.markdownName("😀".repeat(500));
        check(name.getBytes(StandardCharsets.UTF_8).length <= 250 && !name.contains("?"), "UTF-8 filename");
        check(DocumentCodec.markdownName("\ud800").endsWith(".md"), "malformed name");
        String note = "# 标题😀\n\n正文";
        check(note.equals(DocumentCodec.markdown(input(DocumentCodec.markdownBytes("\ufeff" + note)))), "UTF-8 BOM");
        refused(() -> DocumentCodec.markdown(input(new byte[]{0})));
        refused(() -> DocumentCodec.markdown(input(new byte[]{(byte) 0xc4})));
        refused(() -> DocumentCodec.markdown(input(new byte[DocumentCodec.NOTE_LIMIT + 1])));
        refused(() -> DocumentCodec.markdownBytes("大".repeat(700_000)));
        byte[] png = Files.readAllBytes(Path.of("src/ui/logo.png"));
        check(DocumentCodec.dataUri(png).startsWith("data:image/png;base64,"), "PNG");
        check(DocumentCodec.dataUri(new byte[]{-1, -40, -1, 1}).startsWith("data:image/jpeg;"), "JPEG");
        check(DocumentCodec.dataUri("RIFFabcdWEBP".getBytes()).startsWith("data:image/webp;"), "WebP");
        refused(() -> DocumentCodec.dataUri(new byte[16]));
        refused(() -> DocumentCodec.imageBytes(input(new byte[DocumentCodec.IMAGE_LIMIT + 1])));
    }

    static final class Events implements ApiClient.Events {
        final CountDownLatch finished = new CountDownLatch(1), started = new CountDownLatch(1);
        final StringBuilder body = new StringBuilder();
        volatile String error;
        volatile int status, chunks;
        volatile boolean template, badUnicode, order;
        final AtomicInteger ends = new AtomicInteger();
        @Override public boolean templateError(String json) {
            // Host has no Android org.json. The instrumentation test covers JSON extraction.
            return json.equals("{\"error\":\"Error rendering prompt with jinja template\"}");
        }
        @Override public void head(long id, int status, String mime, boolean flag) {
            order = chunks == 0 && ends.get() == 0;
            this.status = status;
            template = flag;
        }
        @Override public void chunk(long id, String text) {
            if (status == 0 || ends.get() != 0) order = false;
            if (Character.isLowSurrogate(text.charAt(0)) || Character.isHighSurrogate(text.charAt(text.length() - 1))) badUnicode = true;
            chunks++;
            if (body.length() < 40_000) body.append(text);
            started.countDown();
        }
        @Override public void done(long id) { ends.incrementAndGet(); finished.countDown(); }
        @Override public void error(long id, String message) { error = message; done(id); }
        void await() throws Exception {
            check(finished.await(10, TimeUnit.SECONDS), "request did not finish");
            check(ends.get() == 1, "single terminal event");
            check(!badUnicode, "chunk splits surrogate");
        }
    }

    static void reply(HttpExchange request, int status, String text) throws IOException {
        var bytes = text.getBytes(StandardCharsets.UTF_8);
        request.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        request.sendResponseHeaders(status, bytes.length);
        request.getResponseBody().write(bytes);
    }
    static Events send(String base, String path, String body, String account, String key, int timeout) throws Exception {
        var events = new Events();
        try (var client = new ApiClient((id, endpoint) -> {
            if (!ACCOUNT.equals(id)) throw new Failure("无法读取测试渠道。");
            return KEY;
        }, events, timeout)) {
            client.request(1, base, path, FORMAT, body == null ? "GET" : "POST", body, account, key);
            events.await();
            return events;
        }
    }

    static void network() throws Exception {
        var server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0);
        var executor = Executors.newCachedThreadPool();
        server.setExecutor(executor);
        String base = "http://127.0.0.1:" + server.getAddress().getPort();
        var redirected = new AtomicInteger();
        var bytesReceived = new AtomicLong();
        var gate = new CountDownLatch(1);
        String unicode = "x".repeat(8191) + "😄今天天气，适合写作。\n".repeat(300);
        server.createContext("/", request -> {
            try (request) {
                String kind = request.getRequestURI().getPath().split("/")[1];
                String auth = request.getRequestHeaders().getFirst("Authorization");
                bytesReceived.set(request.getRequestBody().transferTo(OutputStream.nullOutputStream()));
                switch (kind) {
                    case "stream" -> {
                        if (!("Bearer " + KEY).equals(auth)) { reply(request, 401, "wrong"); return; }
                        request.getResponseHeaders().set("Content-Type", "text/event-stream");
                        request.sendResponseHeaders(200, 0);
                        byte[] bytes = unicode.getBytes(StandardCharsets.UTF_8);
                        for (int start = 0; start < bytes.length; start += 113) {
                            request.getResponseBody().write(bytes, start, Math.min(bytes.length - start, 113));
                            request.getResponseBody().flush();
                        }
                    }
                    case "redirect" -> {
                        request.getResponseHeaders().add("Location", base + "/other/models");
                        reply(request, 302, KEY);
                    }
                    case "other" -> { redirected.incrementAndGet(); reply(request, 200, "{}"); }
                    case "echo" -> reply(request, 200, "{\"data\":[{\"id\":\"fixture-\\u0063redential\"}]}");
                    case "reflection" -> reply(request, 200, "{\"data\":[{\"id\":\"" + KEY + "\"}]}");
                    case "models" -> reply(request, 200, "{\"data\":[{\"id\":\"写作模型\"}]}");
                    case "error" -> reply(request, 403, "private error" + KEY);
                    case "template" -> reply(request, 422, "{\"error\":\"Error rendering prompt with jinja template\"}");
                    case "slow" -> {
                        request.sendResponseHeaders(200, 0);
                        request.getResponseBody().write("data: 1\n\n".getBytes());
                        request.getResponseBody().flush();
                        try { gate.await(5, TimeUnit.SECONDS); } catch (InterruptedException stopped) { return; }
                        request.getResponseBody().write("data: 2\n\n".getBytes());
                    }
                    case "large", "chunked" -> {
                        request.sendResponseHeaders(200, kind.equals("large") ? ApiClient.MAX_RESPONSE + 1 : 0);
                        byte[] packet = new byte[16_384];
                        for (int i = 0; i <= ApiClient.MAX_RESPONSE; i += packet.length) request.getResponseBody().write(packet);
                    }
                    case "image" -> reply(request, auth == null ? 200 : 400, "ok");
                    default -> reply(request, 404, "unknown");
                }
            } catch (IOException expectedDisconnect) { /* The cancel and oversize tests close early. */ }
        });
        server.start();
        try {
            var stream = send(base + "/stream", POST, "{}", ACCOUNT, null, 10_000);
            check(stream.status == 200 && stream.order && stream.error == null && stream.chunks > 1, "stream events");
            check(stream.body.toString().equals(unicode), "UTF-8 streaming");
            var redirect = send(base + "/redirect", "/models", null, null, KEY, 5_000);
            check(redirect.status == 302 && redirect.body.isEmpty() && redirected.get() == 0, "never follow redirect");
            for (String path : new String[]{"/echo", "/reflection"}) {
                var echo = send(base + path, "/models", null, ACCOUNT, null, 5_000);
                check(echo.error != null && echo.error.contains("拦截") && echo.body.isEmpty(), "reject credential echoes");
            }
            var models = send(base + "/models", "/models", null, ACCOUNT, null, 5_000);
            check(models.order && models.body.toString().contains("写作模型"), "valid catalog");
            var failure = send(base + "/error", POST, "{}", null, KEY, 5_000);
            check(failure.status == 403 && failure.body.isEmpty() && failure.error == null, "redacted error body");
            var diagnostic = send(base + "/template", POST, "{}", null, null, 5_000);
            check(diagnostic.template && diagnostic.status == 422 && diagnostic.body.isEmpty(), "local template hint");
            check(!send(base + "/template", "/completions", "{}", null, null, 5_000).template, "no recursive fallback");
            for (String path : new String[]{"/large", "/chunked"}) {
                var large = send(base + path, POST, "{}", null, null, 5_000);
                check(large.error != null && large.error.contains("8 MiB"), "bounded responses");
            }
            var timeout = send(base + "/slow", POST, "{}", null, null, 500);
            check(timeout.error != null && timeout.error.contains("超时"), "hard deadline");
            var cancel = new Events();
            try (var client = new ApiClient((a,b) -> KEY, cancel, 5_000)) {
                client.request(99, base + "/slow", POST, FORMAT, "POST", "{}", null, null);
                check(cancel.started.await(2, TimeUnit.SECONDS), "start cancellation");
                client.cancel(99);
                gate.countDown();
                check(!cancel.finished.await(200, TimeUnit.MILLISECONDS) && cancel.chunks == 1, "no events after cancellation");
            }
            byte[] png = Arrays.copyOf(Files.readAllBytes(Path.of("src/ui/logo.png")), DocumentCodec.IMAGE_LIMIT);
            String body = "{\"image\":\"" + DocumentCodec.dataUri(png) + "\"}";
            var image = send(base + "/image", POST, body, null, null, 15_000);
            check(image.status == 200 && body.length() == bytesReceived.get(), "12 MiB converted and fully transmitted");
        } finally {
            gate.countDown();
            server.stop(0);
            executor.shutdownNow();
        }
    }

    public static void main(String[] args) throws Exception {
        check(Boolean.getBoolean("java.awt.headless"), "headless required");
        if (args.length == 1 && "--startup".equals(args[0])) {
            System.out.print(StartupProbe.SCRIPT);
            return;
        }
        endpoints();
        credentials();
        documents();
        network();
        System.out.println("Android 主机回归通过，共 " + count + " 项检查。");
    }
}
