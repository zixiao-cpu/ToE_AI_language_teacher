package com.zixiaocpu.snug;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;
import java.util.ArrayDeque;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private final ExecutorService storage = Executors.newSingleThreadExecutor();
    private final ArrayDeque<JSONObject> incoming = new ArrayDeque<>();
    private WebView web;
    private FrameLayout container;
    private NativeBridge bridge;
    private Documents documents;
    private boolean dirty, ready, handlingBack;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        container = new FrameLayout(this);
        container.setBackgroundColor(Color.WHITE);
        setContentView(container);
        if (Build.VERSION.SDK_INT >= 30) InsetsApi30.install(this);
        if (Build.VERSION.SDK_INT >= 33) BackApi33.install(this);
        try {
            createWebView();
            if (state == null) takeShare(getIntent());
        } catch (RuntimeException unavailable) {
            errorScreen("无法加载系统 WebView。请更新 Android System WebView 后重试。");
        }
    }

    // Separate classes keep new callback and inset types out of API 26's class verifier.
    @android.annotation.TargetApi(33)
    private static final class BackApi33 {
        static void install(MainActivity activity) {
            activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, activity::back);
        }
    }

    @android.annotation.TargetApi(30)
    private static final class InsetsApi30 {
        @SuppressWarnings("deprecation")
        static void install(MainActivity activity) {
            if (Build.VERSION.SDK_INT < 35) activity.getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = activity.getWindow().getInsetsController();
            if (controller != null) {
                int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(lightBars, lightBars);
            }
            activity.container.setOnApplyWindowInsetsListener((root, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                root.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
            activity.container.requestApplyInsets();
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void createWebView() {
        WebView.setWebContentsDebuggingEnabled(false);
        web = new WebView(this);
        // Session content belongs to the current process, never the Activity restore bundle.
        web.setSaveEnabled(false);
        web.setSaveFromParentEnabled(false);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        web.setBackgroundColor(Color.WHITE);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setGeolocationEnabled(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new LocalPage(getAssets()) {
            @Override void onMissingEntryResource(WebView view) {
                runOnUiThread(() -> {
                    if (view == web && !ready) errorScreen(STARTUP_RESOURCES);
                });
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                if (view == web && !LocalPage.ENTRY.equals(url)) {
                    view.stopLoading();
                    errorScreen("已阻止非应用页面。");
                }
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (view == web && LocalPage.ENTRY.equals(url)) view.postDelayed(() -> checkStartup(view, false), 800);
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (view == web && request.isForMainFrame()) errorScreen(STARTUP_RESOURCES);
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view == web) errorScreen("页面意外关闭。重新打开 toe-AI 可继续使用已保存的数据。");
                return true;
            }
        });
        bridge = new NativeBridge(this, web, storage);
        documents = new Documents(this, bridge, storage);
        web.addJavascriptInterface(bridge, "SnugNative");
        container.addView(web, new FrameLayout.LayoutParams(-1, -1));
        WebView page = web;
        page.loadUrl(LocalPage.ENTRY);
        page.postDelayed(() -> checkStartup(page, true), 30_000);
    }

    private static final String STARTUP_RESOURCES =
        "应用页面资源无法加载。请重试或使用完整的同签名 APK 覆盖安装。不要卸载或清除数据，以免丢失笔记。";

    private void checkStartup(WebView page, boolean timeout) {
        if (page != web || ready || isFinishing() || isDestroyed()) return;
        Runnable stalled = () -> {
            if (page == web && !ready && !isFinishing() && !isDestroyed()) {
                errorScreen("系统 WebView 响应超时。请关闭后重新打开，或更新 Android System WebView。");
            }
        };
        if (timeout) page.postDelayed(stalled, 3_000);
        page.evaluateJavascript(StartupProbe.SCRIPT, code -> {
            if (timeout) page.removeCallbacks(stalled);
            if (page != web || ready || isFinishing() || isDestroyed()) return;
            if ("1".equals(code)) {
                errorScreen("系统 WebView 版本过旧或缺少安全接口。请更新 Android System WebView 或系统浏览器后重试。");
            } else if ("2".equals(code)) {
                errorScreen("系统 WebView 无法使用本地存储。请检查可用空间并更新 WebView，避免清除应用数据。");
            } else if ("3".equals(code)) {
                // The shared page has already explained the storage error and offers a retry.
                return;
            } else if ("4".equals(code)) {
                errorScreen(STARTUP_RESOURCES);
            } else if (timeout) {
                errorScreen("启动超时。请检查可用空间并更新 Android System WebView，关闭后重新打开。");
            }
        });
    }

    void markDirty(boolean value) { dirty = value; }
    Documents documents() { return documents; }

    void copy(String text) throws Failure {
        if (text.length() > 350_000) throw new Failure("文字过长，请改用导出功能。");
        ClipboardManager manager = getSystemService(ClipboardManager.class);
        if (manager == null) throw new Failure("无法访问系统剪贴板。");
        manager.setPrimaryClip(ClipData.newPlainText(getApplicationInfo().loadLabel(getPackageManager()), text));
    }

    void markReady() {
        ready = true;
        while (!incoming.isEmpty()) bridge.emit(incoming.removeFirst());
    }

    private void share(JSONObject event) {
        if (bridge == null || isDestroyed()) return;
        if (ready) bridge.emit(event);
        else if (incoming.size() < 3) incoming.addLast(event);
        else notice("应用正在启动，请稍后再分享。");
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeShare(intent);
    }

    @SuppressWarnings("deprecation")
    private void takeShare(Intent intent) {
        if (intent == null || documents == null) return;
        boolean process = Intent.ACTION_PROCESS_TEXT.equals(intent.getAction());
        if (!process && !Intent.ACTION_SEND.equals(intent.getAction())) return;
        // Do not retain shared text or URIs in the Activity after delivery.
        setIntent(new Intent(Intent.ACTION_MAIN));
        try {
            String type = intent.getType();
            if (!process && type != null && type.startsWith("image/")) {
                Uri uri = Build.VERSION.SDK_INT >= 33 ?
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) :
                    intent.getParcelableExtra(Intent.EXTRA_STREAM);
                ClipData clip = intent.getClipData();
                if (uri == null && clip != null && clip.getItemCount() == 1) uri = clip.getItemAt(0).getUri();
                if (uri == null || !"content".equals(uri.getScheme()) ||
                        (intent.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) == 0) {
                    notice("分享图片时需要授予本次读取权限。");
                    return;
                }
                documents.shareImage(uri, this::share);
                return;
            }
            CharSequence value = intent.getCharSequenceExtra(process ? Intent.EXTRA_PROCESS_TEXT : Intent.EXTRA_TEXT);
            if (value == null || value.length() > 350_000 || value.toString().trim().isEmpty()) {
                notice("无法读取分享内容，请选择一段文字后重试。");
                return;
            }
            share(NativeBridge.json("type", "text", "text", value.toString()));
        } catch (RuntimeException malformed) { notice("无法读取分享内容。"); }
    }

    @SuppressWarnings("deprecation")
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (documents != null) documents.complete(requestCode, resultCode, data);
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); }

    private void back() {
        if (handlingBack) return;
        if (web == null || !ready) {
            if (dirty) confirmBackground();
            else finish();
            return;
        }
        handlingBack = true;
        web.evaluateJavascript("typeof window.snugBack === 'function' && window.snugBack() === true", result -> {
            handlingBack = false;
            if (isFinishing() || isDestroyed() || "true".equals(result)) return;
            if (!dirty) {
                if (!moveTaskToBack(true)) finish();
                return;
            }
            confirmBackground();
        });
    }

    private void confirmBackground() {
        new AlertDialog.Builder(this).setTitle("笔记尚未保存")
            .setMessage("可留在应用继续编辑，也可以暂时切到后台。请尽快回到箱子中保存修改。")
            .setNegativeButton("继续使用", null)
            .setPositiveButton("移到后台", (dialog, which) -> {
                try {
                    if (moveTaskToBack(true)) return;
                } catch (RuntimeException unavailable) { /* Keep the live editor and the local draft. */ }
                notice("暂时无法移到后台，请先保存修改。");
            }).show();
    }

    void notice(String message) {
        if (!isFinishing() && !isDestroyed()) Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    private void errorScreen(String message) {
        if (isFinishing() || isDestroyed()) return;
        dispose();
        TextView error = new TextView(this);
        error.setText(message);
        error.setGravity(Gravity.CENTER);
        error.setTextSize(16);
        int spacing = Math.round(24 * getResources().getDisplayMetrics().density);
        error.setPadding(spacing, spacing, spacing, spacing);
        Button retry = new Button(this);
        retry.setText("重新打开");
        retry.setOnClickListener(view -> recreate());
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.addView(error, new LinearLayout.LayoutParams(-1, -2));
        panel.addView(retry, new LinearLayout.LayoutParams(-2, -2));
        container.removeAllViews();
        container.addView(panel, new FrameLayout.LayoutParams(-1, -1));
    }

    private void dispose() {
        ready = false;
        incoming.clear();
        if (bridge != null) { bridge.close(); bridge = null; }
        if (web != null) {
            WebView old = web;
            web = null;
            container.removeView(old);
            old.removeJavascriptInterface("SnugNative");
            old.destroy();
        }
        documents = null;
        storage.shutdownNow();
    }

    @Override protected void onDestroy() {
        dispose();
        super.onDestroy();
    }
}
