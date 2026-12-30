"""Exercise desktop packaging with private copies, never the user's output paths."""

import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
PREFIX = f"toe-AI-{VERSION}"
SCRIPT = "scripts/package-desktop.py"


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def checksum(path):
    path.with_suffix(".zip.sha256").write_bytes(f"{digest(path)}  {path.name}\n".encode("ascii"))


def run(directory, *args, rejected=None):
    result = subprocess.run([sys.executable, "-X", "utf8", SCRIPT, *args], cwd=directory,
                            capture_output=True, encoding="utf-8")
    if rejected:
        if result.returncode == 0 or rejected not in result.stderr:
            raise AssertionError(f"未按预期拒绝 {rejected}\n{result.stderr}")
        print("PASS 拒绝", rejected)
    elif result.returncode:
        raise RuntimeError(result.stderr)


def test(directory):
    run(ROOT, "--verify")
    windows = [f"build/windows/{PREFIX}-windows-{arch}.zip" for arch in ("x64", "arm64")]
    packages = windows + [f"build/macos/{PREFIX}-macOS-universal.zip"]
    for relative in (SCRIPT, "package.json", "docs/desktop-start.txt", "windows/使用说明.txt",
                     "windows/Test-toe-AI.ps1", *packages, *(name + ".sha256" for name in packages)):
        target = directory / relative
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / relative, target)
    run(directory)
    bundle = directory / f"build/{PREFIX}-desktop.zip"
    before = digest(bundle)
    run(directory, "--verify")
    if before != digest(bundle):
        raise AssertionError("只读检查改变了桌面合集")
    print("PASS 成品和隔离副本均通过核验")

    x64 = directory / windows[0]
    x64.with_suffix(".zip.sha256").write_text("invalid", encoding="ascii")
    run(directory, rejected="摘要不符")
    shutil.copyfile(directory / windows[1], x64)
    checksum(x64)
    run(directory, rejected="EXE 架构不符")
    shutil.copyfile(ROOT / windows[0], x64)
    checksum(x64)
    tester = directory / "windows/Test-toe-AI.ps1"
    with tester.open("a", encoding="utf-8") as file:
        file.write("\n# changed\n")
    run(directory, rejected="Windows 自检脚本与 EXE 不一致")
    shutil.copyfile(ROOT / "windows/Test-toe-AI.ps1", tester)
    if before != digest(bundle):
        raise AssertionError("打包失败时覆盖了已有合集")

    with ZipFile(bundle, "a") as archive:
        archive.writestr("unexpected.txt", "example")
    checksum(bundle)
    run(directory, "--verify", rejected="桌面合集文件清单不符")
    mac = directory / packages[-1]
    with ZipFile(mac, "a") as archive:
        archive.writestr("toe-AI.app/Contents/Resources/licenses/config.txt", "example")
    checksum(mac)
    run(directory, rejected="意外的 Mac 文件")
    with ZipFile(mac, "a") as archive:
        archive.writestr("../unexpected.txt", "example")
    checksum(mac)
    run(directory, rejected="无效归档路径")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="toe-AI 桌面 ") as temp:
        test(Path(temp))
