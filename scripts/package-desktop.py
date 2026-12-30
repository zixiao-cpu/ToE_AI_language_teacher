"""Assemble or verify the three desktop archives without signing material."""

import argparse
import hashlib
import json
import plistlib
import re
import stat
import struct
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "build"
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
MAC = "toe-AI.app/Contents/"


def require(test, reason):
    if not test:
        raise ValueError(reason)


def digest(stream):
    h = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        h.update(chunk)
    return h.hexdigest()


def file_hash(path):
    with path.open("rb") as f:
        return digest(f)


def windows_text(text):
    return text.replace("\n", "\r\n").encode("utf-8-sig")


def verify_windows(archive, arch):
    names = set(archive.namelist())
    licenses = {"toe-AI.LICENSE", "preact.LICENSE", "lucide-preact.LICENSE", "FlowTranslate.LICENSE",
                "dotnet.LICENSE.txt", "dotnet.NOTICES.txt", "WindowsDesktop.LICENSE.txt",
                "WebView2.LICENSE.txt", "WebView2.NOTICE.txt"}
    required = {"toe-AI.exe", "Test-toe-AI.ps1", "使用说明.txt"} | {"licenses/" + n for n in licenses}
    require(names == required and all(archive.getinfo(n).file_size for n in required), "Windows 文件清单不符")
    with archive.open("toe-AI.exe") as exe:
        header = exe.read(4096)
    require(len(header) >= 64, f"EXE 文件过短 {arch}")
    pe = struct.unpack_from("<I", header, 60)[0]
    expected = {"x64": 0x8664, "arm64": 0xAA64}[arch]
    require(pe + 6 <= len(header) and header[:2] == b"MZ" and header[pe:pe+4] == b"PE\0\0"
            and struct.unpack_from("<H", header, pe + 4)[0] == expected, f"EXE 架构不符 {arch}")
    with archive.open("toe-AI.exe") as exe:
        expected_hash = digest(exe)
    ps = (ROOT / "windows/Test-toe-AI.ps1").read_text(encoding="utf-8")
    require(ps.count("__SNUG_EXE_SHA256__") == 1 and archive.read("Test-toe-AI.ps1") ==
            windows_text(ps.replace("__SNUG_EXE_SHA256__", expected_hash)), "Windows 自检脚本与 EXE 不一致")
    guide = (ROOT / "windows/使用说明.txt").read_text(encoding="utf-8")
    require(archive.read("使用说明.txt") == windows_text(guide), "Windows 使用说明与源码不一致")


def verify_mac(archive):
    info = plistlib.loads(archive.read(MAC + "Info.plist"))
    require(info.get("CFBundleShortVersionString") == VERSION and info.get("CFBundleExecutable") == "toe-AI"
            and info.get("CFBundleName") == info.get("CFBundleDisplayName") == "toe-AI"
            and info.get("CFBundleIconFile") == "toe-AI.icns" and "SnugAPIBaseURL" not in info, "Mac 版本或配置不符")
    exe = MAC + "MacOS/" + info["CFBundleExecutable"]
    require(archive.getinfo(exe).external_attr >> 16 & 0o111, "Mac 可执行权限缺失")
    with archive.open(exe) as f:
        header = f.read(64)
    magic, count = struct.unpack_from(">II", header)
    require(magic in (0xCAFEBABE, 0xCAFEBABF) and count == 2, "需要 Mac 通用包")
    size = 20 if magic == 0xCAFEBABE else 32
    require({struct.unpack_from(">I", header, 8 + i * size)[0] for i in range(count)}
            == {0x01000007, 0x0100000C}, "Mac 包必须同时包含 Intel 和 Apple 芯片的程序")
    required = {
        "Info.plist", "MacOS/toe-AI", "_CodeSignature/CodeResources", "Resources/Actions.json",
        "Resources/Shortcuts.json", "Resources/toe-AI.icns", "Resources/web/index.html",
        "Resources/licenses/LICENSE", "Resources/licenses/FlowTranslate.LICENSE",
        "Resources/licenses/lucide-preact.LICENSE", "Resources/licenses/preact.LICENSE",
    }
    web_assets = re.compile(r"Resources/web/assets/(?:index-[\w-]+\.js|logo-[\w-]+\.png)")
    for entry in archive.infolist():
        if entry.is_dir():
            continue
        name = entry.filename
        relative = name[len(MAC):]
        require(name.startswith(MAC) and entry.file_size and (relative in required or web_assets.fullmatch(relative)),
                f"意外的 Mac 文件 {name}")
    require(all(MAC + item in archive.namelist() for item in required), "Mac 资源缺失")
    page = archive.read(MAC + "Resources/web/index.html").decode("utf-8")
    scripts = re.findall(r'<script\b[^>]*\bsrc="(\./assets/[^"]+)"', page)
    require(len(scripts) == 1 and MAC + "Resources/web/" + scripts[0][2:] in archive.namelist(),
            "Mac 内嵌脚本与页面不匹配")


def verified_hash(path, arch):
    actual = file_hash(path)
    checksum = path.with_suffix(".zip.sha256")
    require(checksum.read_text(encoding="ascii").strip() == f"{actual}  {path.name}", f"摘要不符 {path.name}")
    with ZipFile(path) as archive:
        seen = set()
        for entry in archive.infolist():
            name = entry.filename
            require(name.casefold() not in seen and not name.startswith("/") and "\\" not in name
                    and ".." not in PurePosixPath(name).parts and not stat.S_ISLNK(entry.external_attr >> 16),
                    f"无效归档路径 {name}")
            seen.add(name.casefold())
        require(archive.testzip() is None, f"未通过 CRC 校验 {path.name}")
        if arch == "universal":
            verify_mac(archive)
        else:
            verify_windows(archive, arch)
    return actual


def verify_bundle(output, files, manifest, guide):
    # Check metadata as well as nested ZIPs. This reads every entry through
    # ZipFile's CRC check and never extracts or runs the enclosed programs.
    metadata = {"SHA256SUMS": manifest.encode("ascii"), "使用说明.txt": windows_text(guide)}
    for path, expected in files.items():
        metadata[path + ".sha256"] = f"{expected}  {Path(path).name}\n".encode("ascii")
    expected_names = set(files) | set(metadata)
    with ZipFile(output) as bundle:
        require(len(bundle.infolist()) == len(expected_names) and set(bundle.namelist()) == expected_names and
                all(not stat.S_ISLNK(item.external_attr >> 16) for item in bundle.infolist()), "桌面合集文件清单不符")
        for path, content in metadata.items():
            require(bundle.getinfo(path).file_size == len(content) and bundle.read(path) == content,
                    f"合集信息与原件不一致 {path}")
        for path, expected in files.items():
            with bundle.open(path) as stream:
                require(digest(stream) == expected, f"合集中的原包发生变化 {path}")


def main():
    parser = argparse.ArgumentParser(description="生成或核验桌面合集")
    parser.add_argument("--verify", action="store_true", help="只读取现有压缩包和摘要，不重新打包")
    args = parser.parse_args()
    require(re.fullmatch(r"\d+\.\d+\.\d+", VERSION), "请先确认版本号")
    prefix = f"toe-AI-{VERSION}"
    stem = prefix + "-desktop"
    files = {}
    for arch in ["x64", "arm64", "universal"]:
        path = (f"macos/{prefix}-macOS-universal.zip" if arch == "universal"
                else f"windows/{prefix}-windows-{arch}.zip")
        files[path] = verified_hash(BUILD / path, arch)
    manifest = "".join(f"{sha}  {path}\n" for path, sha in files.items())
    guide = (ROOT / "docs/desktop-start.txt").read_text(encoding="utf-8").replace("{version}", VERSION)
    if args.verify:
        output = BUILD / (stem + ".zip")
        require((BUILD / (stem + "-SHA256SUMS")).read_bytes() == manifest.encode("ascii"), "桌面包摘要清单不符")
        require(output.with_suffix(".zip.sha256").read_bytes() ==
                f"{file_hash(output)}  {output.name}\n".encode("ascii"), "桌面合集摘要不符")
        verify_bundle(output, files, manifest, guide)
        print(f"PASS {output.name} 和三份桌面原包、使用说明、自检脚本、摘要均一致")
        return
    with tempfile.TemporaryDirectory(dir=BUILD, prefix=".desktop-") as tmp:
        output = Path(tmp) / (stem + ".zip")
        sums = Path(tmp) / (stem + "-SHA256SUMS")
        sums.write_bytes(manifest.encode("ascii"))
        # ZIP_STORED keeps the original platform archives byte-for-byte intact.
        with ZipFile(output, "w") as bundle:
            bundle.writestr("使用说明.txt", windows_text(guide))
            bundle.writestr("SHA256SUMS", manifest)
            for path in files:
                bundle.write(BUILD / path, path)
                bundle.write(BUILD / (path + ".sha256"), path + ".sha256")
        verify_bundle(output, files, manifest, guide)
        checksum = output.with_suffix(".zip.sha256")
        checksum.write_bytes(f"{file_hash(output)}  {output.name}\n".encode("ascii"))
        for path in (sums, output, checksum):
            path.replace(BUILD / path.name)
            print("build/" + path.name)


if __name__ == "__main__":
    main()
