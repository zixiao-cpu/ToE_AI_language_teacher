#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
label="ToE Local Development"
keychain="$HOME/Library/Keychains/login.keychain-db"
pin=.toe-signing-identity

fail() { echo "$*" >&2; exit 1; }
[[ -f "$keychain" ]] || fail "找不到当前用户的登录钥匙串。"
[[ ! -L "$pin" ]] || fail "拒绝写入链接文件 $pin。"

find_local_cert() {
    /usr/bin/security find-certificate -a -c "$label" -Z "$keychain" |
        awk '/^SHA-1 hash:/ {print $3}'
}

fingerprint="$(find_local_cert)"
if [[ -z "$fingerprint" ]]; then
    [[ ! -e "$pin" ]] || fail "已固定的证书在登录钥匙串中不可用，停止创建。请检查原证书。"
    mkdir -p .build/modules
    /usr/bin/swift -suppress-warnings -module-cache-path .build/modules \
        scripts/create-local-identity.swift "$label" "$keychain"
    fingerprint="$(find_local_cert)"
fi
[[ "$fingerprint" =~ ^[0-9A-Fa-f]{40}$ ]] || fail "没有找到唯一的 ToE 本地证书，请检查登录钥匙串。"
# A local self-signed certificate does not need to be a system trust anchor.
# Check for the actual signing key, including identities outside the Apple PKI.
/usr/bin/security find-identity -p codesigning "$keychain" |
    awk -F '"' -v name="$label" -v sha="$fingerprint" \
        '$2 == name && index($1, sha) {found=1} END {exit !found}' ||
    fail "此证书没有匹配的本地签名身份，请检查登录钥匙串。"
if [[ -e "$pin" ]]; then
    [[ "$(cat "$pin")" == "$fingerprint" ]] || fail "已有不同的固定证书，已保留原配置。"
else
    (set -o noclobber; printf '%s\n' "$fingerprint" > "$pin")
fi
echo "已固定 ${label}（${fingerprint:0:8}…）。"
