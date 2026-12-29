# Sourced by build-app.sh after choosing the destination.
begin_bundle_stage() {
    stage="$(mktemp -d .build/stage.XXXXXXXX)"
    bundle="$stage/${target##*/}"
    installed=false
    trap cleanup_bundle_stage EXIT
}

cleanup_bundle_stage() {
    [[ "$stage" == .build/stage.* ]] || return 1
    if [[ "$installed" != true && -e "$stage/previous.app" ]]; then
        if [[ -e "$target" || -L "$target" ]] || ! mv "$stage/previous.app" "$target"; then
            echo "无法恢复旧应用，备份已保留在 $PWD/$stage/previous.app" >&2
            return 1
        fi
        echo "安装未完成，已恢复原应用 $target" >&2
    fi
    rm -rf -- "$stage"
}

install_staged_bundle() {
    if [[ -e "$target" || -L "$target" ]]; then
        if [[ -L "$target" || ! -f "$target/Contents/Resources/licenses/FlowTranslate.LICENSE" ]]; then
            echo "不能覆盖未知应用 $target" >&2
            return 1
        fi
        mv "$target" "$stage/previous.app" || return 1
    fi
    mv "$bundle" "$target" || return 1
    installed=true
}
