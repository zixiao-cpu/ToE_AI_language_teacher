package com.zixiaocpu.snug;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Keystore AES-GCM, with one independently generated IV per stored secret.
 * Account, canonical base URL and protocol must all match before a key can be used. */
final class CredentialBox {
    private static final int IV_BYTES = 12;

    static String seal(SecretKey secret, String account, Endpoint destination, String key)
            throws GeneralSecurityException, Failure {
        destination.checkKey(key);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secret);
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new GeneralSecurityException();
        cipher.updateAAD(destination.binding(account));
        byte[] encrypted = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(
            ByteBuffer.allocate(IV_BYTES + encrypted.length).put(iv).put(encrypted).array());
    }

    static String open(SecretKey secret, String account, Endpoint destination, String stored)
            throws GeneralSecurityException, Failure {
        byte[] bytes = Base64.getDecoder().decode(stored);
        if (bytes.length <= IV_BYTES + 16) throw new GeneralSecurityException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret, new GCMParameterSpec(128, bytes, 0, IV_BYTES));
        cipher.updateAAD(destination.binding(account));
        return new String(cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES), StandardCharsets.UTF_8);
    }
}
