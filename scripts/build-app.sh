#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build/modules build
stage="$(mktemp -d .build/stage.XXXXXXXX)"
trap '[[ "$stage" == .build/stage.* ]] && rm -rf -- "$stage"' EXIT
bundle="$stage/ToE.app"
contents="$bundle/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources/web" "$resources/licenses" "$stage/ToE.iconset"
cp -R dist/. "$resources/web/"
cp native/Resources/Info.plist "$contents/"
cp LICENSE native/Vendor/FlowTranslate.LICENSE "$resources/licenses/"
for dep in react react-dom scheduler lucide-react; do
    cp "node_modules/$dep/LICENSE" "$resources/licenses/$dep.LICENSE"
done

target=build/ToE.app
extra=(-O)
if [[ "${1:-}" == "--smoke" ]]; then
    target=.build/ToE-Smoke.app
    extra=(-D TOE_SMOKE tests/SmokeCheck.swift)
    plutil -replace CFBundleIdentifier -string com.zixiaocpu.toe.smoke "$contents/Info.plist"
fi
swiftc -swift-version 5 -target "$(uname -m)-apple-macos14.0" -module-cache-path .build/modules \
    -parse-as-library "${extra[@]}" native/{Vendor,Core,Capture,App}/*.swift -o "$contents/MacOS/ToE"
swift -module-cache-path .build/modules scripts/icon.swift "$stage/ToE.iconset"
iconutil --convert icns --output "$resources/ToE.icns" "$stage/ToE.iconset"
plutil -lint "$contents/Info.plist"
codesign --force --sign "${TOE_SIGN_IDENTITY:--}" --timestamp=none "$bundle"
codesign --verify --strict "$bundle"
if [[ -e "$target" ]]; then
    # Only replace output built by this project.
    test -f "$target/Contents/Resources/licenses/FlowTranslate.LICENSE" || { echo "不能覆盖未知应用 $target" >&2; exit 1; }
    mv "$target" "$stage/previous.app"
fi
mv "$bundle" "$target"
echo "$target"
