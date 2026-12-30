import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import com.android.apksig.KeyConfig;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Build host only. No signing material or build tools enter the application. */
public class SignAndVerify {
    private static void sign(File input, File output) throws Exception {
        char[] storePass = System.getenv("SNUG_ANDROID_STORE_PASSWORD").toCharArray();
        String keyPassword = System.getenv("SNUG_ANDROID_KEY_PASSWORD");
        char[] keyPass = keyPassword == null ? storePass : keyPassword.toCharArray();
        String alias = System.getenv("SNUG_ANDROID_ALIAS");
        File store = new File(System.getenv("SNUG_ANDROID_KEYSTORE"));
        KeyStore keys = KeyStore.getInstance(store, storePass);
        PrivateKey key = (PrivateKey) keys.getKey(alias, keyPass);
        if (key == null) throw new IllegalArgumentException("证书别名无效。");
        X509Certificate cert = (X509Certificate) keys.getCertificate(alias);
        cert.checkValidity();
        ApkSigner.SignerConfig signer = new ApkSigner.SignerConfig.Builder(alias, new KeyConfig.Jca(key), List.of(cert)).build();
        new ApkSigner.Builder(List.of(signer))
            .setInputApk(input).setOutputApk(output)
            .setV1SigningEnabled(false).setV2SigningEnabled(true)
            .setV3SigningEnabled(true).setV4SigningEnabled(false)
            .setAlignmentPreserved(false).build().sign();
    }

    private static byte[] verify(File file) throws Exception {
        ApkVerifier.Result result = new ApkVerifier.Builder(file).build().verify();
        if (!result.isVerified() || !result.isVerifiedUsingV2Scheme() || !result.isVerifiedUsingV3Scheme()) {
            throw new IllegalStateException("签名检查失败 " + result.getAllErrors());
        }
        byte[] cert = result.getSignerCertificates().get(0).getEncoded();
        String digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cert));
        System.out.println("APK v2 + v3 签名验证通过。证书 SHA-256  " + digest);
        return cert;
    }

    private static void verifyContents(File file, Path stage) throws Exception {
        try (ZipFile zip = new ZipFile(file)) {
            for (String required : List.of("AndroidManifest.xml", "resources.arsc", "assets/www/index.html", "classes.dex")) {
                ZipEntry entry = zip.getEntry(required);
                if (entry == null || entry.getSize() == 0) throw new IOException("缺少文件 " + required);
            }
            if (zip.getEntry("resources.arsc").getMethod() != ZipEntry.STORED) throw new IOException("资源表被压缩。");
            try (var entries = Files.walk(stage.resolve("assets"))) {
                for (Path path : entries.filter(Files::isRegularFile).toList()) {
                    String name = stage.relativize(path).toString().replace(File.separatorChar, '/');
                    ZipEntry entry = zip.getEntry(name);
                    if (entry == null || !Arrays.equals(zip.getInputStream(entry).readAllBytes(), Files.readAllBytes(path))) {
                        throw new IOException("资源不匹配 " + name);
                    }
                }
            }
            for (ZipEntry entry : java.util.Collections.list(zip.entries())) {
                String name = entry.getName();
                if (name.startsWith("assets/") && Files.isRegularFile(stage.resolve(name))) continue;
                if (!name.matches("AndroidManifest\\.xml|resources\\.arsc|classes\\.dex|res/.+|META-INF/.+")) {
                    throw new IOException("发现意外文件 " + name);
                }
            }
        }
        System.out.println("已核对字节码、资源表和全部页面资源。");
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 1) { verify(new File(args[0])); return; }
        if (args.length == 3 && "--same-cert".equals(args[0])) {
            if (!Arrays.equals(verify(new File(args[1])), verify(new File(args[2])))) {
                throw new IllegalArgumentException("应用与测试 APK 签名不一致，请使用同一本机测试证书重建。");
            }
            System.out.println("应用与测试 APK 证书一致。");
            return;
        }
        File output = new File(args[1]);
        sign(new File(args[0]), output);
        verify(output);
        if (args.length == 3) verifyContents(output, Path.of(args[2]));
    }
}
