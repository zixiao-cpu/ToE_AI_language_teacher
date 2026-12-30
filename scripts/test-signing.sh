#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
app="build/toe-AI.app"
[[ -d "$app" ]] || { echo "请先构建 toe-AI。" >&2; exit 1; }
mkdir -p .build
stage="$(mktemp -d .build/signing-test.XXXXXXXX)"
trap '[[ "$stage" == .build/signing-test.* ]] && rm -rf -- "$stage"' EXIT
before="$stage/Before.app"
after="$stage/After.app"
cp -R "$app" "$before"
bash scripts/sign-app.sh "$before" "$stage/absent"
cp -R "$before" "$after"
plutil -replace CFBundleVersion -string "900001" "$after/Contents/Info.plist"
echo "toe-AI update test" > "$after/Contents/Resources/test.txt"
bash scripts/sign-app.sh "$after" "$before"

code_hash() { /usr/bin/codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'; }
requirement() { /usr/bin/codesign -d -r- "$1" 2>&1 | sed -nE 's/^(# )?designated => //p'; }
first="$(code_hash "$before")"
second="$(code_hash "$after")"
dr="$(requirement "$before")"
[[ -n "$first" && -n "$second" && "$first" != "$second" ]]
[[ -n "$dr" && "$dr" != *cdhash* && "$dr" == "$(requirement "$after")" ]]
echo "PASS distinct code hashes (${first:0:8}, ${second:0:8}) with matching signing requirements"

# Exercise failure paths in a disposable checkout without touching the real pin.
mkdir "$stage/scripts"
cp scripts/sign-app.sh "$stage/scripts/"
(
    cd "$stage"
    unset TOE_SIGN_IDENTITY
    if bash scripts/sign-app.sh After.app Before.app 2>error; then exit 1; fi
    grep -q "不能降级" error
    printf '%040d\n' 0 > .toe-signing-identity
    if bash scripts/sign-app.sh After.app Before.app 2>error; then exit 1; fi
    grep -q "签名失败" error
    [[ "$(code_hash Before.app)" == "$first" ]]
    /usr/bin/codesign --verify --strict -R="$dr" Before.app
)
echo "PASS missing pin and missing certificate both leave the signed app intact"
