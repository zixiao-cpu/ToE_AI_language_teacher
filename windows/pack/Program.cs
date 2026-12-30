using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text;
using Snug;

if (args is not [string arch, string web, string assembly, string payload, string zip])
    throw new ArgumentException("请用 node windows/build.mjs 打包。");

static void Verify(bool condition, string message)
{
    if (!condition) throw new InvalidDataException(message);
}

static SortedDictionary<string, string> Files(string directory)
{
    var files = new SortedDictionary<string, string>(StringComparer.Ordinal);
    foreach (string path in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories))
        files.Add(Path.GetRelativePath(directory, path).Replace('\\', '/'), path);
    return files;
}

// Verify the managed payload directly through PE metadata. This also works on macOS and Linux.
var assets = Files(web);
using (var stream = File.OpenRead(assembly))
using (var pe = new PEReader(stream))
{
    var metadata = pe.GetMetadataReader();
    int address = pe.PEHeaders.CorHeader!.ResourcesDirectory.RelativeVirtualAddress;
    var resources = pe.GetSectionData(address).GetReader();
    var seen = new HashSet<string>(StringComparer.Ordinal);
    foreach (var handle in metadata.ManifestResources)
    {
        var resource = metadata.GetManifestResource(handle);
        string name = metadata.GetString(resource.Name).Replace('\\', '/');
        if (!name.StartsWith("web/", StringComparison.Ordinal)) continue;
        string key = name[4..];
        Verify(seen.Add(key) && assets.ContainsKey(key), $"发现重复或过期资源 {key}");
        if (!key.StartsWith("licenses/", StringComparison.Ordinal))
            Verify(EmbeddedSite.ContentType(key) != null, $"未配置静态资源类型 {key}");
        resources.Offset = checked((int)resource.Offset);
        byte[] bytes = resources.ReadBytes(resources.ReadInt32());
        Verify(bytes.AsSpan().SequenceEqual(File.ReadAllBytes(assets[key])), $"内嵌资源不一致 {key}");
    }
    Verify(seen.SetEquals(assets.Keys), "部分前端资源没有编入 Windows 程序。");
}

var files = Files(payload);
using (var stream = File.OpenRead(files["toe-AI.exe"]))
using (var pe = new PEReader(stream, PEStreamOptions.LeaveOpen))
{
    var machine = arch switch
    {
        "x64" => Machine.Amd64,
        "arm64" => Machine.Arm64,
        _ => throw new ArgumentException("未知目标架构。")
    };
    Verify(pe.PEHeaders.CoffHeader.Machine == machine && pe.PEHeaders.PEHeader?.Subsystem == Subsystem.WindowsGui,
        "目标不匹配，或不是 Windows GUI 可执行程序。");
    string loader = Path.Combine(Path.GetDirectoryName(assembly)!, "WebView2Loader.dll");
    using var nativeLoader = File.OpenRead(loader);
    using var loaderPE = new PEReader(nativeLoader);
    Verify(loaderPE.PEHeaders.CoffHeader.Machine == machine &&
        loaderPE.PEHeaders.CoffHeader.Characteristics.HasFlag(Characteristics.Dll),
        "WebView2 本机加载器与应用架构不一致。");
    Verify(Bundle.Read(stream, "toe-AI.dll").AsSpan().SequenceEqual(File.ReadAllBytes(assembly)),
        "最终 EXE 中的应用程序集与已校验资源不一致。");
    Verify(Bundle.Read(stream, "WebView2Loader.dll").AsSpan().SequenceEqual(File.ReadAllBytes(loader)),
        "最终 EXE 中的本机加载器与已校验架构不一致。");
    // Single-file publishes have a trailing bundle manifest listing the native loader and managed libraries.
    byte[] tail = new byte[128 * 1024];
    stream.Position = stream.Length - tail.Length;
    stream.ReadExactly(tail);
    string bundle = Encoding.ASCII.GetString(tail).Replace('\\', '/');
    // CoreCLR itself is linked into the SDK's singlefilehost, not a separate coreclr.dll.
    foreach (string reference in new[] { "toe-AI.dll", "toe-AI.runtimeconfig.json", "Microsoft.Web.WebView2.WinForms.dll",
        $"runtimes/win-{arch}/native/WebView2Loader.dll", "System.Security.Cryptography.ProtectedData.dll",
        "UIAutomationClient.dll", "System.Private.CoreLib.dll" })
        Verify(bundle.Contains(reference, StringComparison.OrdinalIgnoreCase), $"缺少运行时组件 {reference}");
}

using (var output = ZipFile.Open(zip, ZipArchiveMode.Create, Encoding.UTF8))
{
    foreach (var (key, path) in files)
    {
        var entry = output.CreateEntry(key, key == "toe-AI.exe" ? CompressionLevel.NoCompression : CompressionLevel.Optimal);
        entry.LastWriteTime = new DateTimeOffset(2000, 1, 1, 0, 0, 0, TimeSpan.Zero);
        using var source = File.OpenRead(path);
        using var target = entry.Open();
        source.CopyTo(target);
    }
}

using (var archive = ZipFile.OpenRead(zip))
{
    Verify(archive.Entries.Count == files.Count, "压缩包文件数不正确。");
    foreach (var entry in archive.Entries)
    {
        using var actual = entry.Open();
        using var original = File.OpenRead(files[entry.FullName]);
        Verify(SHA256.HashData(actual).AsSpan().SequenceEqual(SHA256.HashData(original)),
            $"压缩包回读失败 {entry.FullName}");
    }
}

Console.WriteLine($"已核对 {arch} 的 PE 类型、{assets.Count} 项内嵌资源、运行时组件与 {files.Count} 项压缩包内容。");
