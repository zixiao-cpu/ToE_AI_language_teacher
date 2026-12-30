package com.zixiaocpu.snug;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Locale;

final class DocumentCodec {
    static final int NOTE_LIMIT = 2 * 1024 * 1024;
    static final int IMAGE_LIMIT = 12 * 1024 * 1024;

    static String markdownName(String filename) {
        String result = filename == null ? "" : filename.trim().replaceAll("[/\\\\:<>?*|\"\\p{Cc}]", "-");
        String suffix = result.toLowerCase(Locale.ROOT).endsWith(".markdown") ? ".markdown" : ".md";
        if (result.toLowerCase(Locale.ROOT).endsWith(suffix)) result = result.substring(0, result.length() - suffix.length());
        result = result.replaceAll("^[. ]+|[. ]+$", "");
        if (result.isEmpty()) result = "toe-AI 摘录";
        if (result.length() > 220) result = result.substring(0, 220);
        while (!result.isEmpty() && (result.getBytes(StandardCharsets.UTF_8).length > 240 || Character.isHighSurrogate(result.charAt(result.length() - 1)))) {
            result = result.substring(0, result.length() - 1);
        }
        return (result.isEmpty() ? "toe-AI 摘录" : result) + suffix;
    }

    static String importedName(String value) throws Failure {
        if (value == null || value.isEmpty()) return "toe-AI 摘录.md";
        String ext = value.toLowerCase(Locale.ROOT);
        if (!ext.endsWith(".md") && !ext.endsWith(".markdown")) throw new Failure("请选择 .md 或 .markdown 文件。");
        return markdownName(value);
    }

    static byte[] markdownBytes(String body) throws Failure {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > NOTE_LIMIT) throw new Failure("Markdown 文件不能超过 2 MB。");
        return bytes;
    }

    static String markdown(InputStream input) throws IOException, Failure {
        byte[] bytes = limited(input, NOTE_LIMIT, "Markdown 文件不能超过 2 MB。");
        try {
            String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
            if (text.indexOf('\0') >= 0) throw new CharacterCodingException();
            return text.startsWith("\uFEFF") ? text.substring(1) : text;
        } catch (CharacterCodingException malformed) {
            throw new Failure("请选择 UTF-8 编码的 Markdown 文件。");
        }
    }

    static byte[] imageBytes(InputStream input) throws IOException, Failure {
        return limited(input, IMAGE_LIMIT, "请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片。");
    }

    static String dataUri(byte[] bytes) throws Failure {
        String mime;
        if (bytes.length >= 8 && bytes[0] == (byte) 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4e
            && bytes[3] == 0x47 && bytes[4] == 13 && bytes[5] == 10 && bytes[6] == 26 && bytes[7] == 10) {
            mime = "image/png";
        } else if (bytes.length >= 4 && bytes[0] == (byte) 0xff && bytes[1] == (byte) 0xd8 && bytes[2] == (byte) 0xff) {
            mime = "image/jpeg";
        } else if (bytes.length >= 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') {
            mime = "image/webp";
        } else {
            throw new Failure("请选择 PNG、JPEG 或 WebP 图片。");
        }
        return "data:" + mime + ";base64," + Base64.getEncoder().encodeToString(bytes);
    }

    private static byte[] limited(InputStream input, int limit, String message) throws IOException, Failure {
        if (input == null) throw new Failure("文件当前不可用。");
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] buffer = new byte[16384];
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (data.size() + count > limit) throw new Failure(message);
            data.write(buffer, 0, count);
        }
        return data.toByteArray();
    }
}
