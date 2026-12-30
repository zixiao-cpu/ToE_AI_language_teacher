#!/bin/bash
# Build an isolated ad-hoc test archive. Never replace the installed developer
# bundle or inherit a signing identity. For normal local builds use npm run build.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
out="$root/build/macos"
mkdir -p "$out" .build
stage="$(mktemp -d "$root/.build/mac-package.XXXXXXXX")"
cleanup() {
    if [[ "$stage" == "$root"/.build/mac-package.* ]]; then rm -rf -- "$stage"; fi
}
trap cleanup EXIT
version="$(node -p "require('./package.json').version")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$(plutil -extract CFBundleShortVersionString raw native/Resources/Info.plist)" == "$version" ]]
case "${1:-}" in
    "") arch="$(uname -m)" ;;
    --universal) arch=universal ;;
    *) echo '用法：bash scripts/package-macos.sh [--universal]' >&2; exit 64 ;;
esac
name="toe-AI-$version-macOS-$arch.zip"
for path in native dist node_modules LICENSE package.json; do ln -s "$root/$path" "$stage/$path"; done
# A real directory keeps the build in this stage even with physical cd resolution.
mkdir "$stage/scripts"
cp scripts/{build-app.sh,bundle-stage.sh,icon.swift,sign-app.sh} "$stage/scripts/"
(
    cd "$stage"
    unset TOE_SIGN_IDENTITY SNUG_API_BASE_URL
    # build-app.sh changes working directory relative to its invocation path.
    bash scripts/build-app.sh "$@"
    codesign --verify --all-architectures --strict --deep build/toe-AI.app
    ditto -c -k --norsrc --keepParent build/toe-AI.app "$name"
    ditto -x -k "$name" verify
    codesign --verify --all-architectures --strict --deep verify/toe-AI.app
    diff -rq dist verify/toe-AI.app/Contents/Resources/web
    exe=verify/toe-AI.app/Contents/MacOS/toe-AI
    if [[ "$arch" == universal ]]; then
        lipo "$exe" -verify_arch arm64
        lipo "$exe" -verify_arch x86_64
    fi
    "$exe" --self-test
    shasum -a 256 "$name" > "$name.sha256"
    mv "$name" "$name.sha256" "$out/"
)
echo "已生成临时签名测试包 $out/$name"
