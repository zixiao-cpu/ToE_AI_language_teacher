using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;

namespace Snug;

internal sealed class EmbeddedSite(Assembly assembly)
{
    public const string Home = "https://snug.localhost/";
    public const string Headers =
        "Cache-Control: no-store\r\n" +
        "X-Content-Type-Options: nosniff\r\n" +
        "Referrer-Policy: no-referrer\r\n" +
        "Cross-Origin-Resource-Policy: same-origin\r\n" +
        "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; " +
        "frame-ancestors 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; manifest-src 'self'\r\n";

    private readonly Dictionary<string, string> assets = MapResources(assembly);

    private static Dictionary<string, string> MapResources(Assembly assembly)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (string resource in assembly.GetManifestResourceNames())
        {
            string name = resource.Replace('\\', '/');
            if (!name.StartsWith("web/", StringComparison.Ordinal)) continue;
            string relative = name[4..];
            map.Add(relative == "index.html" ? Home : Home + relative, resource);
        }
        return map;
    }

    public static bool Trusted(string source) => source == Home;

    public static bool IsStartupAsset(string method, string url)
    {
        if (method != "GET") return false;
        if (Trusted(url)) return true;
        if (!url.StartsWith(Home + "assets/", StringComparison.Ordinal)) return false;
        return Path.GetExtension(url) is ".js" or ".mjs" or ".css";
    }

    public static string? ContentType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" when path == "index.html" => "text/html; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".js" or ".mjs" => "text/javascript; charset=utf-8",
        ".png" => "image/png",
        ".svg" => "image/svg+xml",
        ".ico" => "image/x-icon",
        ".jpeg" or ".jpg" => "image/jpeg",
        ".webp" => "image/webp",
        ".woff2" => "font/woff2",
        ".woff" => "font/woff",
        ".webmanifest" => "application/manifest+json",
        _ => null
    };

    public (Stream Body, string Type)? Open(string method, string url)
    {
        if (method != "GET" || !assets.TryGetValue(url, out string? resource)) return null;
        string? type = ContentType(url == Home ? "index.html" : url[Home.Length..]);
        if (type == null || assembly.GetManifestResourceStream(resource) is not { } body) return null;
        return (body, type);
    }
}
