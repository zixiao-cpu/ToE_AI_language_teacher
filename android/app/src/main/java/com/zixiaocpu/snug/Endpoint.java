package com.zixiaocpu.snug;

import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.function.BiConsumer;

/** Native validation runs again on every call, including reads from the keystore. */
final class Endpoint {
    static final int MAX_JSON = 20 * 1024 * 1024;
    final String base, format;
    final boolean local;

    Endpoint(String base, String format) throws Failure {
        this.base = base;
        this.format = format;
        if (base == null || base.length() > 2048 || base.endsWith("/") ||
            !("openai_chat".equals(format) || "openai_responses".equals(format)
                || "anthropic".equals(format) || "gemini_native".equals(format))) throw invalid();
        URI uri;
        try { uri = new URI(base).parseServerAuthority(); }
        catch (Exception ignored) { throw invalid(); }
        String path = uri.getPath();
        if (uri.getHost() == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || uri.getPort() == 0 || uri.getPort() > 65535
                || uri.getRawAuthority().endsWith(":") || path == null || path.contains("\\")
                || path.contains(",") || path.contains("?") || path.contains("#")
                || path.contains("//") || path.matches(".*(?:^|/)\\.{1,2}(?:/.*|$)")
                || hasControl(path)) throw invalid();
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        local = "127.0.0.1".equals(host) || "localhost".equals(host) ||
                "[::1]".equals(host) || "::1".equals(host);
        if (!"https".equals(uri.getScheme()) && !(local && "http".equals(uri.getScheme()))) throw invalid();
        if (local && !"openai_chat".equals(format)) throw invalid();
    }

    private static boolean hasControl(String value) {
        for (int i = 0; i < value.length(); ++i) {
            if (Character.isISOControl(value.charAt(i)) || Character.isWhitespace(value.charAt(i))) return true;
        }
        return false;
    }

    URL resource(String path, String method, String body) throws Failure {
        if (path == null || path.length() > 4096 || hasControl(path)) throw invalid();
        boolean valid = false;
        if ("GET".equals(method)) {
            if (body != null && !body.isEmpty()) throw invalid();
            valid = "/models".equals(path) || "/usage".equals(path)
                || ("anthropic".equals(format) && path.matches("/models\\?after_id=[^#&?\\\\]+"))
                || ("gemini_native".equals(format) && path.matches("/models\\?pageToken=[^#&?\\\\]+"));
        } else if ("POST".equals(method)) {
            if (body == null || body.isEmpty() || body.length() > MAX_JSON) throw invalid();
            switch (format) {
                case "openai_chat": valid = "/chat/completions".equals(path) ||
                    (local && "/completions".equals(path)); break;
                case "openai_responses": valid = "/responses".equals(path); break;
                case "anthropic": valid = "/messages".equals(path); break;
                case "gemini_native": valid = path.matches(
                    "/models/[A-Za-z0-9][A-Za-z0-9_.-]{0,255}:streamGenerateContent\\?alt=sse"); break;
                default: break;
            }
        }
        if (!valid) throw invalid();
        try { return new URI(base + path).toURL(); }
        catch (Exception ignored) { throw invalid(); }
    }

    void authorize(String key, BiConsumer<String, String> header) throws Failure {
        if ("anthropic".equals(format)) header.accept("anthropic-version", "2023-06-01");
        if (key == null || key.isEmpty()) {
            if (!local) throw new Failure("请为此云端渠道填写 API Key。");
            return;
        }
        checkKey(key);
        if ("gemini_native".equals(format)) header.accept("x-goog-api-key", key);
        else if ("anthropic".equals(format)) header.accept("x-api-key", key);
        else header.accept("Authorization", "Bearer " + key);
    }

    void checkKey(String key) throws Failure {
        if (key == null || !key.matches("[!-~]{1,4096}") ||
                (key.length() >= 6 && (base.contains(key) || URI.create(base).getPath().contains(key)))) {
            throw new Failure("API Key 无效，请检查密钥和地址。");
        }
    }

    static void checkAccount(String account) throws Failure {
        if (account == null || !account.matches("[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}")) {
            throw new Failure("渠道凭据标识无效，请重新接入。");
        }
    }

    byte[] binding(String account) throws Failure {
        checkAccount(account);
        return ("snug:v1\n" + account + "\n" + base + "\n" + format).getBytes(StandardCharsets.UTF_8);
    }

    private static Failure invalid() { return new Failure("请检查模型接口协议、请求路径和地址。仅本机回环地址可使用 HTTP。"); }
}
