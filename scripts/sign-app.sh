#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bundle="$1"
previous="$2"
pin=.toe-signing-identity
fail() { echo "$*" >&2; exit 1; }

requirement() {
    /usr/bin/codesign -d -r- "$1" 2>&1 | sed -nE 's/^(# )?designated => //p'
}

identifier="$(/usr/bin/plutil -extract CFBundleIdentifier raw "$bundle/Contents/Info.plist")"
if [[ "$identifier" == com.zixiaocpu.toe.smoke ]]; then
    # Never give the automation harness the desktop app's signing identity.
    /usr/bin/codesign --force --sign - --timestamp=none "$bundle"
    /usr/bin/codesign --verify --strict "$bundle"
    exit 0
fi
[[ "$identifier" == com.zixiaocpu.toe ]] || fail "无法识别的 ToE 应用标识。"

identity="${TOE_SIGN_IDENTITY:--}"
pinned=""
if [[ -e "$pin" || -L "$pin" ]]; then
    [[ -f "$pin" && ! -L "$pin" ]] || fail "固定签名配置无效。"
    pinned="$(cat "$pin")"
    [[ "$pinned" =~ ^[0-9A-Fa-f]{40}$ ]] || fail "固定签名指纹无效，请检查 .toe-signing-identity。"
    [[ -z "${TOE_SIGN_IDENTITY:-}" || "$identity" == "$pinned" ]] ||
        fail "环境变量和已固定的签名身份冲突，已停止打包。"
    identity="$pinned"
fi

# A first transition from ad hoc to a certificate is expected. Once signed,
# both builds must meet each other's designated requirement before replacement.
old=""
if [[ -e "$previous" ]]; then
    old="$(requirement "$previous")"
    [[ -n "$old" ]] || fail "无法读取原应用的签名身份，已保留原应用。"
    if [[ "$old" == "cdhash "* ]]; then
        old=""
    elif [[ "$identity" == "-" ]]; then
        fail "原应用使用固定签名。请恢复签名配置，不能降级为临时签名。"
    fi
fi
if [[ "$identity" == "-" ]]; then
    echo "尚未选择开发证书，本次使用临时签名。可运行 npm run signing:local 固定本机签名。" >&2
fi
/usr/bin/codesign --force --sign "$identity" --timestamp=none "$bundle" ||
    fail "ToE 签名失败，请检查证书和钥匙串。已保留原应用。"
/usr/bin/codesign --verify --strict "$bundle"
if [[ -n "$pinned" ]]; then
    /usr/bin/codesign --verify --strict -R="identifier \"$identifier\" and certificate leaf = H\"$pinned\"" "$bundle"
fi
if [[ "$identity" != "-" ]]; then
    current="$(requirement "$bundle")"
    [[ -n "$current" && "$current" != *cdhash* ]] || fail "未获得稳定的签名身份。"
    if [[ -n "$old" ]]; then
        if ! /usr/bin/codesign --verify --strict -R="$old" "$bundle" ||
           ! /usr/bin/codesign --verify --strict -R="$current" "$previous"; then
            fail "更新前后签名身份不兼容，已保留原应用。"
        fi
    fi
    echo "ToE 固定签名校验通过。"
fi
