using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace Snug;

// DPAPI is supplied by the desktop host. Tests use an isolated temporary directory.
internal interface IKeyProtection
{
    byte[] Protect(byte[] plain, byte[] entropy);
    byte[] Unprotect(byte[] encrypted, byte[] entropy);
}

internal sealed class KeyStore(string directory, IKeyProtection protection)
{
    private sealed record Credential(string Account, string BaseURL, string Format, string Key);

    private static Guid ParseAccount(string account) =>
        Guid.TryParseExact(account, "D", out Guid id) && id != Guid.Empty && account.Length == 36
            ? id : throw new UserError("渠道标识无效，请重新创建渠道。");

    private string KeyFile(Guid id) => Path.Combine(directory, $"{id:D}.bin");

    public void Set(string account, Endpoint endpoint, string key)
    {
        Guid id = ParseAccount(account);
        var data = new Credential(id.ToString("D"), endpoint.BaseURL, endpoint.Format, endpoint.CheckKey(key));
        byte[] plain = JsonSerializer.SerializeToUtf8Bytes(data);
        try
        {
            byte[] encrypted = protection.Protect(plain, id.ToByteArray());
            Directory.CreateDirectory(directory);
            LocalFiles.AtomicWrite(KeyFile(id), encrypted);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    public void Delete(string account)
    {
        try { File.Delete(KeyFile(ParseAccount(account))); }
        catch (DirectoryNotFoundException) { } // Deleting a missing key is idempotent.
    }

    public string ForRequest(string account, Endpoint endpoint)
    {
        Guid id = ParseAccount(account);
        const string unavailable = "无法使用此渠道的密钥，请在模型设置中重新填写。";
        byte[]? plain = null;
        try
        {
            byte[] encrypted = LocalFiles.ReadBounded(KeyFile(id), 64 * 1024);
            plain = protection.Unprotect(encrypted, id.ToByteArray());
            var data = JsonSerializer.Deserialize<Credential>(plain);
            if (data == null || data.Account != id.ToString("D") || data.BaseURL != endpoint.BaseURL ||
                data.Format != endpoint.Format || string.IsNullOrEmpty(data.Key))
                throw new UserError(unavailable);
            return endpoint.CheckKey(data.Key);
        }
        catch (Exception error) when (error is IOException or JsonException or UnauthorizedAccessException or CryptographicException)
        {
            throw new UserError(unavailable);
        }
        finally
        {
            if (plain != null) CryptographicOperations.ZeroMemory(plain);
        }
    }
}
