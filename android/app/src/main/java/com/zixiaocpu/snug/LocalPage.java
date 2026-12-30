package com.zixiaocpu.snug;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

abstract class LocalPage extends WebViewClient {
    static final String ENTRY = "https://snug.local/index.html";
    private static final String POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; "
        + "object-src 'none'; worker-src 'none'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    private final AssetManager assets;

    LocalPage(AssetManager assets) { this.assets = assets; }

    abstract void onMissingEntryResource(WebView view);

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        // loadUrl(ENTRY) from MainActivity does not enter this callback.
        return true;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!"GET".equals(request.getMethod()) || !"https".equals(uri.getScheme()) ||
            !"snug.local".equals(uri.getEncodedAuthority())) return blocked();
        String path = uri.getEncodedPath();
        if (path == null || !path.matches("/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*")) return blocked();
        boolean entry = uri.toString().equals(ENTRY);
        if (entry != request.isForMainFrame()) return blocked();
        String mime = entry ? "text/html" : mime(path);
        if (mime == null) return blocked();
        try {
            InputStream stream = assets.open("www" + path, AssetManager.ACCESS_STREAMING);
            Map<String, String> headers = new HashMap<>();
            headers.put("Content-Security-Policy", POLICY);
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Referrer-Policy", "no-referrer");
            String charset = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") ? "UTF-8" : null;
            return new WebResourceResponse(mime, charset, 200, "OK", headers, stream);
        } catch (IOException missing) {
            if (entry || "application/javascript".equals(mime) || "text/css".equals(mime)) onMissingEntryResource(view);
            return blocked();
        }
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null, new ByteArrayInputStream(new byte[0]));
    }

    private static String mime(String path) {
        String extension = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (extension) {
            case "js": case "mjs": return "application/javascript";
            case "css": return "text/css";
            case "png": return "image/png";
            case "jpeg": case "jpg": return "image/jpeg";
            case "webp": return "image/webp";
            case "ico": return "image/x-icon";
            case "svg": return "image/svg+xml";
            case "woff": case "woff2": return "font/" + extension;
            case "webmanifest": return "application/manifest+json";
            case "json": return "application/json";
            case "txt": case "license": return "text/plain";
            default: return null;
        }
    }
}
