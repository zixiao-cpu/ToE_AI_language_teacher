package com.zixiaocpu.snug.smoke;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/** Independent instrumentation APK. All test state stays inside a disposable emulator. */
public final class WebViewSmoke extends Instrumentation {
    private Activity activity;
    private WebView web;
    private String step;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        int status = Activity.RESULT_CANCELED;
        try {
            runChecks();
            status = Activity.RESULT_OK;
            result.putString("stream", "\ntoe-AI Android smoke PASS\n");
        } catch (Throwable failure) {
            result.putString("stream", "\ntoe-AI Android smoke FAIL (" + step + ", " + failure.getClass().getSimpleName() + ")\n");
        } finally {
            if (activity != null) runOnMainSync(activity::finish);
            finish(status, result);
        }
    }

    private void runChecks() throws Exception {
        step = "launch";
        Intent open = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .setClassName(getTargetContext(), "com.zixiaocpu.snug.MainActivity")
            .putExtra(Intent.EXTRA_TEXT, "Android cold share ✓")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        activity = startActivitySync(open);
        runOnMainSync(() -> web = findWebView(activity.getWindow().getDecorView()));
        if (web == null) throw new AssertionError();
        step = "app, styles, origin and bridge";
        until("location.origin === 'https://snug.local' && isSecureContext && typeof crypto.randomUUID === 'function'"
            + " && typeof window.SnugNative?.postMessage === 'function' && typeof window.snugNativeEvent === 'function'"
            + " && document.title === 'toe-AI 工作台' && typeof window.snugBack === 'function' && document.styleSheets.length > 0"
            + " && document.querySelector('[data-platform=android]')?.offsetWidth > 0"
            + " && document.querySelectorAll('button').length >= 4");
        step = "ACTION_SEND delivered only after ready";
        until("document.querySelector('dialog[open] blockquote')?.textContent?.includes('Android cold share ✓')");
        evaluate("window.snugBack()");
        until("!document.querySelector('dialog[open] blockquote')");
        step = "PROCESS_TEXT and chunked events";
        StringBuilder selected = new StringBuilder("Android 大段文字 😀 \u2028 \u2029 <b>保留原文</b>");
        while (selected.length() < 85_000) selected.append("段落");
        Intent process = new Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
            .putExtra(Intent.EXTRA_PROCESS_TEXT, selected.toString());
        runOnMainSync(() -> callActivityOnNewIntent(activity, process));
        until("document.querySelector('dialog[open] blockquote')?.textContent?.includes('<b>保留原文</b>')"
            + " && !window.__snugParts");
        evaluate("window.snugBack()");
        step = "storage and CSP";
        evaluate("(()=>{localStorage.setItem('snug-smoke','ok'); window.__store=localStorage.getItem('snug-smoke');"
            + "localStorage.removeItem('snug-smoke'); const db=indexedDB.open('snug-workspace');"
            + "db.onsuccess=()=>{window.__notes=db.result.objectStoreNames.contains('notes');db.result.close()};"
            + "fetch('/index.html').then(()=>window.__csp=false,()=>window.__csp=true);"
            + "window.__events=[];const receive=window.snugNativeEvent;"
            + "window.snugNativeEvent=e=>e.id>90000?window.__events.push(e):receive(e)})()");
        until("window.__store==='ok' && window.__notes && window.__csp");
        step = "native info";
        call(90001, "info", new JSONObject());
        until("__events.some(e=>e.id===90001 && e.value?.platform==='android' && e.value.capabilities.includes('pickImage'))");
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            server.setSoTimeout(12_000);
            String account = UUID.randomUUID().toString();
            String base = "http://127.0.0.1:" + server.getLocalPort() + "/v1";
            JSONObject config = new JSONObject().put("format", "openai_chat").put("account", account).put("baseURL", base);
            step = "Android Keystore save";
            call(90002, "keySet", new JSONObject(config.toString()).put("key", "snug-fixture-key"));
            until("__events.some(e=>e.id===90002 && e.value===true)");
            step = "credential binding";
            JSONObject models = new JSONObject(config.toString()).put("method", "GET").put("path", "/models");
            call(90003, "request", new JSONObject(models.toString()).put("baseURL", base + "/different"));
            until("__events.some(e=>e.id===90003 && !!e.error)");
            step = "native model catalog";
            call(90004, "request", models);
            reply(server, "GET /v1/models", "200 OK", "{\"data\":[{\"id\":\"本地模型\"}]}");
            until("__events.some(e=>e.id===90004 && e.value===true)"
                + " && __events.filter(e=>e.id===90004).map(e=>e.chunk||'').join('').includes('本地模型')");
            step = "template error redaction";
            call(90005, "request", new JSONObject(config.toString()).put("method", "POST")
                .put("path", "/chat/completions").put("body", "{}"));
            reply(server, "POST /v1/chat/completions", "422 Unprocessable Entity",
                "{\"error\":{\"message\":\"  Error rendering prompt with jinja template (sample)\"}}");
            until("__events.some(e=>e.id===90005 && e.head?.templateError===true)"
                + " && __events.some(e=>e.id===90005 && e.value===true)"
                + " && !JSON.stringify(__events).includes('snug-fixture-key') && !JSON.stringify(__events).includes('sample')");
            step = "Android Keystore delete";
            call(90006, "keyDelete", new JSONObject().put("account", account));
            until("__events.some(e=>e.id===90006 && e.value===true)");
            call(90007, "request", models);
            until("__events.some(e=>e.id===90007 && !!e.error)");
        }

        step = "dirty note back protection";
        until("!document.querySelector('dialog[open]')");
        call(90008, "dirty", new JSONObject().put("dirty", true));
        until("__events.some(e=>e.id===90008 && e.value===true)");
        checkDirtyDialog();
        call(90009, "dirty", new JSONObject().put("dirty", false));
        until("__events.some(e=>e.id===90009 && e.value===true)");
    }

    @SuppressWarnings("deprecation")
    private void checkDirtyDialog() throws Exception {
        // Exercise the same activity callback used by a hardware back button, with no internal page to pop.
        evaluate("window.__previousBack=window.snugBack;window.snugBack=()=>false");
        runOnMainSync(activity::onBackPressed);
        long end = SystemClock.uptimeMillis() + 10_000;
        while (SystemClock.uptimeMillis() < end) {
            AccessibilityNodeInfo root = getUiAutomation().getRootInActiveWindow();
            if (root != null && !root.findAccessibilityNodeInfosByText("笔记尚未保存").isEmpty() &&
                    !root.findAccessibilityNodeInfosByText("移到后台").isEmpty()) {
                for (AccessibilityNodeInfo button : root.findAccessibilityNodeInfosByText("继续使用")) {
                    if (button.isClickable() && button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                        waitForIdleSync();
                        if (activity.isFinishing() || activity.isDestroyed()) throw new AssertionError();
                        evaluate("window.snugBack=window.__previousBack; delete window.__previousBack");
                        return;
                    }
                }
            }
            SystemClock.sleep(120);
        }
        throw new AssertionError();
    }

    private void call(int id, String action, JSONObject payload) throws Exception {
        String message = new JSONObject().put("id", id).put("action", action).put("payload", payload).toString();
        evaluate("window.SnugNative.postMessage(" + JSONObject.quote(message) + ")");
    }

    private void reply(ServerSocket server, String expected, String status, String body) throws Exception {
        try (Socket socket = server.accept()) {
            socket.setSoTimeout(5_000);
            BufferedReader request = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
            String first = request.readLine();
            if (first == null || !first.startsWith(expected + " HTTP/")) throw new AssertionError();
            boolean authorized = false;
            for (String line; (line = request.readLine()) != null && !line.isEmpty();) {
                if (line.equalsIgnoreCase("Authorization: Bearer snug-fixture-key")) authorized = true;
            }
            if (!authorized) throw new AssertionError();
            if (expected.startsWith("POST") && (request.read() != '{' || request.read() != '}')) throw new AssertionError();
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            OutputStream output = socket.getOutputStream();
            output.write(("HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: "
                + bytes.length + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            output.write(bytes);
            output.flush();
        }
    }

    private String evaluate(String code) throws Exception {
        CountDownLatch received = new CountDownLatch(1);
        AtomicReference<String> response = new AtomicReference<>();
        runOnMainSync(() -> web.evaluateJavascript(code, value -> {
            response.set(value);
            received.countDown();
        }));
        if (!received.await(10, TimeUnit.SECONDS)) throw new AssertionError();
        return response.get();
    }

    private void until(String check) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 20_000;
        while (SystemClock.uptimeMillis() < deadline) {
            if ("true".equals(evaluate("!!(" + check + ")"))) return;
            SystemClock.sleep(120);
        }
        throw new AssertionError();
    }

    private WebView findWebView(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView child = findWebView(group.getChildAt(i));
                if (child != null) return child;
            }
        }
        return null;
    }
}
