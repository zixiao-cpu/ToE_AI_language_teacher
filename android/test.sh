#!/usr/bin/env bash
set -euo pipefail
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djava.awt.headless=true"
cd "$(dirname "$0")/.."
mkdir -p .build/android/tests
node android/tests/stage.mjs
src=android/app/src/main/java/com/zixiaocpu/snug
javac --release 17 -encoding UTF-8 -d .build/android/tests \
  "$src"/{Endpoint,Failure,StartupProbe,DocumentCodec,CredentialBox,ApiClient}.java android/tests/HostTest.java
java -Xmx384m -cp .build/android/tests com.zixiaocpu.snug.HostTest --startup | node android/tests/startup.mjs
java -Xmx384m -cp .build/android/tests com.zixiaocpu.snug.HostTest
