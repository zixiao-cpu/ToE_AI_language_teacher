#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build/modules
flags=(-swift-version 5 -target "$(uname -m)-apple-macos14.0" -module-cache-path .build/modules -parse-as-library)
if [[ "${1:-}" == selection ]]; then
    swiftc "${flags[@]}" native/Capture/*.swift tests/SelectionCheck.swift -o .build/selection-check
    exec .build/selection-check
fi
if [[ "${1:-}" == model ]]; then
    swiftc "${flags[@]}" native/{Core,Vendor}/*.swift tests/LocalModel.swift -o .build/local-model
    exec .build/local-model
fi
swiftc "${flags[@]}" native/{Core,Vendor}/*.swift tests/CoreChecks.swift -o .build/core-tests
node tests/model-server.mjs
swiftc "${flags[@]}" native/Capture/*.swift tests/CaptureSmoke.swift -o .build/capture-tests
.build/capture-tests
