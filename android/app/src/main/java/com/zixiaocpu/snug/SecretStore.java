package com.zixiaocpu.snug;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.security.KeyStore;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** The JavaScript bridge has no read operation for stored credentials. */
final class SecretStore implements ApiClient.Credentials {
    private static final String ALIAS = "snug.model-secrets.v1";
    private static final String KEYSTORE = "AndroidKeyStore";
    private final SharedPreferences storage;

    SecretStore(Context context) {
        storage = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE);
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        if (!create) throw new Failure("本机密钥不可用，请重新填写。");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }

    synchronized void save(String account, Endpoint endpoint, String value) throws Failure {
        Endpoint.checkAccount(account);
        endpoint.checkKey(value);
        try {
            String encrypted = CredentialBox.seal(key(true), account, endpoint, value);
            if (storage.edit().putString(account, encrypted).commit()) return;
        } catch (Exception ignored) {}
        throw new Failure("无法保存到 Android 密钥库，请检查设备状态和存储空间。");
    }

    @Override public synchronized String load(String account, Endpoint endpoint) throws Failure {
        Endpoint.checkAccount(account);
        try {
            String item = storage.getString(account, null);
            if (item != null) return CredentialBox.open(key(false), account, endpoint, item);
        } catch (Exception ignored) {}
        throw new Failure("当前地址和协议没有可用的密钥，请重新接入。");
    }

    synchronized void remove(String account) throws Failure {
        Endpoint.checkAccount(account);
        if (!storage.edit().remove(account).commit()) throw new Failure("移除密钥失败，请稍后重试。");
    }
}
