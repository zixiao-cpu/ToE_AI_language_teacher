package com.zixiaocpu.snug;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.provider.OpenableColumns;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

/** One system file picker at a time. URI grants are transient and never persisted. */
final class Documents {
    private static final int EXPORT = 101, IMPORT = 102, IMAGE = 103;
    private final MainActivity owner;
    private final NativeBridge bridge;
    private final ExecutorService disk;
    private final ContentResolver resolver;
    private int pending;
    private long requestId;
    private byte[] exportBytes;

    Documents(MainActivity owner, NativeBridge bridge, ExecutorService disk) {
        this.owner = owner;
        this.bridge = bridge;
        this.disk = disk;
        resolver = owner.getContentResolver();
    }

    void open(long id, String action, JSONObject data) throws Failure, JSONException {
        if (pending != 0) throw new Failure("请先完成正在进行的文件选择。");
        Intent picker;
        if ("export".equals(action)) {
            picker = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("text/markdown")
                .putExtra(Intent.EXTRA_TITLE, DocumentCodec.markdownName(data.optString("name")));
            exportBytes = DocumentCodec.markdownBytes(data.getString("body"));
            pending = EXPORT;
        } else {
            pending = "pickImage".equals(action) ? IMAGE : IMPORT;
            picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).setType(pending == IMAGE ? "image/*" : "*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES, pending == IMAGE
                    ? new String[] {"image/png", "image/jpeg", "image/webp"}
                    : new String[] {"text/plain", "text/markdown", "text/x-markdown", "application/markdown", "application/octet-stream"});
        }
        requestId = id;
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        try {
            owner.startActivityForResult(picker, pending);
        } catch (RuntimeException unavailable) {
            pending = 0;
            exportBytes = null;
            throw new Failure("系统文件选择器不可用，请检查系统设置。");
        }
    }

    void complete(int code, int result, Intent data) {
        if (pending == 0 || code != pending) return;
        long id = requestId;
        byte[] bytes = exportBytes;
        pending = 0;
        exportBytes = null;
        if (result != Activity.RESULT_OK) {
            bridge.value(id, code == EXPORT ? Boolean.FALSE : null);
            return;
        }
        Uri uri = data == null ? null : data.getData();
        if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            bridge.error(id, "请选择系统文件管理器中的文件。");
            return;
        }
        disk.execute(() -> {
            try {
                if (code == EXPORT) {
                    try (OutputStream output = resolver.openOutputStream(uri, "wt")) {
                        if (output == null) throw new Failure("文件不可写，请换一个保存位置。");
                        output.write(bytes);
                    }
                    bridge.done(id);
                } else if (code == IMAGE) {
                    bridge.value(id, image(uri));
                } else {
                    try (InputStream input = resolver.openInputStream(uri)) {
                        bridge.value(id, NativeBridge.json("name", displayName(uri), "body", DocumentCodec.markdown(input)));
                    }
                }
            } catch (Failure problem) { bridge.error(id, problem.getMessage()); }
            catch (Exception ignored) { bridge.error(id, "文件操作失败，请检查授权、存储空间和文件格式。"); }
        });
    }

    void shareImage(Uri uri, Consumer<JSONObject> deliver) {
        disk.execute(() -> {
            try {
                JSONObject event = NativeBridge.json("type", "image", "image", image(uri));
                owner.runOnUiThread(() -> deliver.accept(event));
            } catch (Failure problem) { owner.runOnUiThread(() -> owner.notice(problem.getMessage())); }
            catch (Exception ignored) { owner.runOnUiThread(() -> owner.notice("无法读取分享的图片，请重新选择。")); }
        });
    }

    private String image(Uri uri) throws Exception {
        byte[] bytes;
        try (InputStream stream = resolver.openInputStream(uri)) {
            bytes = DocumentCodec.imageBytes(stream);
        }
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || (long) bounds.outWidth * bounds.outHeight > 50_000_000L) {
            throw new Failure("请使用有效的 PNG、JPEG 或 WebP 图片，分辨率不超过 5000 万像素。");
        }
        return DocumentCodec.dataUri(bytes);
    }

    private String displayName(Uri uri) throws Failure {
        String[] projection = {OpenableColumns.DISPLAY_NAME};
        try (Cursor cursor = resolver.query(uri, projection, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return DocumentCodec.importedName(cursor.getString(0));
        } catch (RuntimeException unavailable) { /* A title is optional. */ }
        return "toe-AI 摘录.md";
    }
}
