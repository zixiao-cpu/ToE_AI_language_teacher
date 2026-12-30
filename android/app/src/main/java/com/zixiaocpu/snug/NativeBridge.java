package com.zixiaocpu.snug;

import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.util.Arrays;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.ExecutorService;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Only the embedded application can load. Messages are re-checked on the main thread. */
public final class NativeBridge implements ApiClient.Events, AutoCloseable {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final MainActivity owner;
    private final WebView web;
    private final ExecutorService disk;
    private final SecretStore keys;
    private final ApiClient api;
    private volatile boolean closed;

    NativeBridge(MainActivity owner, WebView web, ExecutorService disk) {
        this.owner = owner;
        this.web = web;
        this.disk = disk;
        keys = new SecretStore(owner);
        api = new ApiClient(keys, this, 180_000);
    }

    static JSONObject json(Object... pairs) {
        JSONObject out = new JSONObject();
        try {
            for (int i = 0; i < pairs.length; i += 2) {
                Object value = pairs[i + 1];
                out.put((String) pairs[i], value == null ? JSONObject.NULL : value);
            }
        } catch (JSONException invalid) { throw new IllegalArgumentException(); }
        return out;
    }

    private boolean active() {
        return !closed && !owner.isDestroyed() && !owner.isFinishing() && LocalPage.ENTRY.equals(web.getUrl());
    }

    @JavascriptInterface public void postMessage(String wire) {
        // Android invokes this on a WebView-private background thread. Keep JSON parsing off the UI thread.
        if (closed || wire == null) return;
        if (wire.length() > 24 * 1024 * 1024) {
            Matcher id = Pattern.compile("^\\s*\\{\\s*\"id\"\\s*:\\s*(\\d{1,16})\\s*,").matcher(wire.substring(0, 128));
            if (id.find()) error(Long.parseLong(id.group(1)), "请求过大，请缩小图片或缩短正文。");
            return;
        }
        try {
            JSONObject input = new JSONObject(wire);
            final long id = input.getLong("id");
            if (id <= 0 || id > 9_007_199_254_740_991L) return;
            String action = input.optString("action", "");
            JSONObject payload = input.optJSONObject("payload");
            main.post(() -> {
                if (!active()) return;
                try { dispatch(id, action, payload == null ? new JSONObject() : payload); }
                catch (Failure failure) { error(id, failure.getMessage()); }
                catch (Exception ignored) { error(id, "操作未完成，请检查输入后重试。"); }
            });
        } catch (JSONException malformed) { /* No valid request ID. */ }
    }

    private void dispatch(long id, String action, JSONObject data) throws Exception {
        switch (action) {
            case "info":
                value(id, json("platform", "android", "capabilities", new JSONArray(Arrays.asList(
                    "request", "keySet", "keyDelete", "copy", "import", "export", "pickImage", "dirty"))));
                return;
            case "ready":
                done(id);
                owner.markReady();
                return;
            case "dirty":
                owner.markDirty(data.getBoolean("dirty"));
                done(id);
                return;
            case "copy":
                owner.copy(data.getString("text"));
                done(id);
                return;
            case "cancel":
                api.cancel(id);
                return;
            case "request":
                api.request(id, data.getString("baseURL"), data.getString("path"), data.getString("format"),
                    data.getString("method"), optional(data, "body"), optional(data, "account"), optional(data, "key"));
                return;
            case "keySet":
            case "keyDelete":
                disk.execute(() -> {
                    try {
                        String account = data.getString("account");
                        if ("keyDelete".equals(action)) keys.remove(account);
                        else keys.save(account, new Endpoint(data.getString("baseURL"), data.getString("format")),
                            data.getString("key"));
                        done(id);
                    } catch (Failure failure) { error(id, failure.getMessage()); }
                    catch (Exception ignored) { error(id, "无法更新本机密钥，请重试。"); }
                });
                return;
            case "export": case "import": case "pickImage":
                owner.documents().open(id, action, data);
                return;
            default: error(id, "当前安卓版本不支持此操作。");
        }
    }

    private static String optional(JSONObject object, String name) throws JSONException {
        return object.isNull(name) ? null : object.getString(name);
    }

    void emit(JSONObject event) {
        if (closed) return;
        // Avoid a second 16+ MiB copy of an image. Only its data URI is assembled in the renderer.
        boolean sharedImage = "image".equals(event.opt("type"));
        Object value = event.opt(sharedImage ? "image" : "value");
        boolean image = value instanceof String && ((String) value).startsWith("data:image/");
        String data = image ? (String) value :
            event.toString().replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
        main.post(() -> {
            if (!active()) return;
            if (!image && data.length() <= 64 * 1024) {
                web.evaluateJavascript("window.snugNativeEvent && window.snugNativeEvent(" + data + ")", null);
                return;
            }
            // Synchronous enqueueing here prevents concurrent messages from interleaving.
            web.evaluateJavascript("void(window.__snugParts=[])", null);
            for (int start = 0; start < data.length();) {
                int end = Math.min(data.length(), start + 64 * 1024);
                if (end < data.length() && Character.isHighSurrogate(data.charAt(end - 1))) --end;
                String literal = JSONObject.quote(data.substring(start, end));
                web.evaluateJavascript("void window.__snugParts.push(" + literal + ")", null);
                start = end;
            }
            String assembled;
            if (!image) assembled = "JSON.parse(window.__snugParts.join(''))";
            else if (sharedImage) assembled = "{type:'image',image:window.__snugParts.join('')}";
            else assembled = "{id:" + event.optLong("id") + ",value:window.__snugParts.join('')}";
            web.evaluateJavascript("try{window.snugNativeEvent(" + assembled + ")}"
                + "finally{delete window.__snugParts}", null);
        });
    }

    void value(long id, Object result) { emit(json("id", id, "value", result)); }
    @Override public boolean templateError(String raw) {
        try {
            Object error = new JSONObject(raw).opt("error");
            Object message = error instanceof JSONObject ? ((JSONObject) error).opt("message") : error;
            return ApiClient.isTemplateMessage(message);
        } catch (JSONException | StackOverflowError malformed) { return false; }
    }
    @Override public void head(long id, int status, String contentType, boolean templateError) {
        JSONObject info = templateError ? json("status", status, "contentType", contentType, "templateError", true)
            : json("status", status, "contentType", contentType);
        emit(json("id", id, "head", info));
    }
    @Override public void chunk(long id, String text) { emit(json("id", id, "chunk", text)); }
    @Override public void done(long id) { value(id, true); }
    @Override public void error(long id, String error) { emit(json("id", id, "error", error)); }

    @Override public void close() {
        closed = true;
        api.close();
        main.removeCallbacksAndMessages(null);
    }
}
