using System;
using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Text;

namespace Snug;

// The .NET 10 single-file manifest stores (offset, size, compressedSize, kind,
// length-prefixed path). Only the two short, known production paths are read.
// Fail if a later SDK changes the layout rather than silently testing a loose DLL.
internal static class Bundle
{
    public static byte[] Read(Stream file, string name)
    {
        byte[] tail = new byte[128 * 1024];
        file.Position = file.Length - tail.Length;
        file.ReadExactly(tail);
        byte[] entry = Encoding.ASCII.GetBytes((char)name.Length + name);
        int index = tail.AsSpan().LastIndexOf(entry);
        if (index < 25) throw new InvalidDataException($"程序未打包 {name}");
        var header = tail.AsSpan(index - 25, 25);
        long position = BinaryPrimitives.ReadInt64LittleEndian(header);
        long size = BinaryPrimitives.ReadInt64LittleEndian(header[8..]);
        long compressed = BinaryPrimitives.ReadInt64LittleEndian(header[16..]);
        const int limit = 32 * 1024 * 1024;
        if (size is <= 0 or > limit || compressed is < 0 or > limit ||
            position < 0 || position > file.Length - (compressed == 0 ? size : compressed))
            throw new InvalidDataException($"程序内 {name} 长度异常");
        file.Position = position;
        byte[] data = new byte[size];
        if (compressed == 0) file.ReadExactly(data);
        else
        {
            byte[] packed = new byte[compressed];
            file.ReadExactly(packed);
            using var input = new MemoryStream(packed);
            using var decoder = new DeflateStream(input, CompressionMode.Decompress);
            decoder.ReadExactly(data);
            if (decoder.ReadByte() != -1) throw new InvalidDataException($"解压 {name} 失败");
        }
        return data;
    }
}
