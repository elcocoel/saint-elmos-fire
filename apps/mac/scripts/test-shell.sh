#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
xcrun swiftc Sources/{AccountPort,Contract,EngineHost,FireWindows,HUDGeometry,HUDPreferences,LaunchScreen,Payloads}.swift Tests/{LaunchTests,PayloadTests,UpdateTests,WindowTests,main}.swift -o "$tmp/shell-tests"
"$tmp/shell-tests"
# A real, headless run of the engine host against fake signed payloads and a local feed (no window).
xcrun swiftc Sources/{AccountPort,Contract,EngineHost,Payloads}.swift Tests/UpdateTests.swift Tests/EngineRun/main.swift -o "$tmp/engine-run"
"$tmp/engine-run"
