#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/bundle-stage.sh
mkdir -p .build
fixture="$(mktemp -d .build/restore-test.XXXXXXXX)"
trap '[[ "$fixture" == .build/restore-test.* ]] && rm -rf -- "$fixture"' EXIT
(
    cd "$fixture"
    mkdir -p .build
    target="toe-AI.app"
    mkdir -p "$target/Contents/Resources/licenses"
    touch "$target/Contents/Resources/licenses/FlowTranslate.LICENSE" "$target/old"
    # An absent staged app makes the final move fail after the previous app moved.
    if (begin_bundle_stage; install_staged_bundle) 2>failed.log; then exit 1; fi
    test -f "$target/old"
    grep -q '已恢复原应用' failed.log
    # Simulate interruption with a different file now occupying the destination.
    if (
        begin_bundle_stage
        mv "$target" "$stage/previous.app"
        touch "$target"
        exit 1
    ) 2>interrupted.log; then exit 1; fi
    test -f "$target"
    test -f .build/stage.*/previous.app/old
    grep -q '备份已保留' interrupted.log
    target=Next.app
    mkdir -p "$target/Contents/Resources/licenses"
    touch "$target/Contents/Resources/licenses/FlowTranslate.LICENSE" "$target/old"
    (begin_bundle_stage; mkdir "$bundle"; touch "$bundle/new"; install_staged_bundle)
    test -f "$target/new" && test ! -f "$target/old"
)
echo 'PASS bundle replacement, rollback and backup retention'
