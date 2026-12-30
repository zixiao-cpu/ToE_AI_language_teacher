#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build/modules build
flags=(-swift-version 5 -target "$(uname -m)-apple-macos14.0" -module-cache-path .build/modules -parse-as-library)
sources=(native/Brand.swift native/{Vendor,Core,Capture,App}/*.swift)
case "${1:-}" in
    --verify-only) exec swiftc "${flags[@]}" -O "${sources[@]}" -o .build/toe-verify ;;
    --smoke) exec swiftc "${flags[@]}" -D TOE_SMOKE tests/{SmokeCheck,OfflineChecks,ModelSmoke,SampleImage}.swift "${sources[@]}" -o .build/toe-smoke ;;
esac
source scripts/bundle-stage.sh
target="build/toe-AI.app"
begin_bundle_stage
contents="$bundle/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources/web" "$resources/licenses" "$stage/toe-AI.iconset"
cp -R dist/. "$resources/web/"
cp native/Resources/Info.plist "$contents/"
if [[ -n "${SNUG_API_BASE_URL:-}" ]]; then
    node scripts/platform-url.mjs
    plutil -insert SnugAPIBaseURL -string "$SNUG_API_BASE_URL" "$contents/Info.plist"
fi
cp native/Resources/{Actions,Shortcuts}.json "$resources/"
cp LICENSE native/Vendor/FlowTranslate.LICENSE "$resources/licenses/"
for dep in preact lucide-preact; do
    cp "node_modules/$dep/LICENSE" "$resources/licenses/$dep.LICENSE"
done

if [[ "${1:-}" == --universal ]]; then
    for arch in arm64 x86_64; do
        swiftc -swift-version 5 -target "$arch-apple-macos14.0" -module-cache-path .build/modules \
            -parse-as-library -O "${sources[@]}" -o "$stage/toe-AI-$arch"
    done
    lipo -create "$stage/toe-AI-arm64" "$stage/toe-AI-x86_64" -output "$contents/MacOS/toe-AI"
    lipo "$contents/MacOS/toe-AI" -verify_arch arm64
    lipo "$contents/MacOS/toe-AI" -verify_arch x86_64
else
    swiftc "${flags[@]}" -O "${sources[@]}" -o "$contents/MacOS/toe-AI"
fi
swift -module-cache-path .build/modules scripts/icon.swift "$stage/toe-AI.iconset"
iconutil --convert icns --output "$resources/toe-AI.icns" "$stage/toe-AI.iconset"
plutil -lint "$contents/Info.plist"
# On first build after a rename, check the most recent previous app's signature.
previous="$target"
for legacy in build/snug.app "build/Snug 小满.app" build/ToE.app; do
    if [[ ! -e "$previous" && -d "$legacy" ]]; then previous="$legacy"; fi
done
bash scripts/sign-app.sh "$bundle" "$previous"
install_staged_bundle
echo "$target"
