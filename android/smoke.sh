#!/usr/bin/env bash
set -euo pipefail
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.awt.headless=true"
cd "$(dirname "$0")/.."
version="$(node -p "require('./package.json').version")"
package="${SNUG_ANDROID_OUTPUT:-build/android}/toe-AI-$version-android.apk"
if [[ ! -f "$package" ]]; then
  echo '找不到本机测试 APK，请先运行 bash android/build.sh。' >&2
  exit 1
fi
serial=""
if command -v adb >/dev/null; then
  serial="$(adb devices | awk '$1 ~ /^emulator-[0-9]+$/ && $2 == "device" {print $1}')"
fi
if [[ ! "$serial" =~ ^emulator-[0-9]+$ ]]; then
  echo '请连接一个专用的 Android 模拟器，测试不会连接 USB 真机。' >&2
  exit 1
fi
bash android/build.sh --build-smoke "$package"
adb -s "$serial" install -r "$package"
adb -s "$serial" install -r .build/android/smoke.apk
trap 'adb -s "$serial" uninstall com.zixiaocpu.snug.smoke >/dev/null || true' EXIT
result="$(adb -s "$serial" shell am instrument -w -r com.zixiaocpu.snug.smoke/.WebViewSmoke)"
printf '%s\n' "$result"
grep -Fq 'toe-AI Android smoke PASS' <<<"$result"
