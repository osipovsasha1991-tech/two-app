#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
dir=$(mktemp -d)
trap 'rm -f "$dir/check"; rmdir "$dir"' EXIT
target=(-parse-as-library)
if [[ "$(uname -s)" == Darwin ]]; then target+=(-target "$(uname -m)-apple-macosx14.0"); fi
swiftc "${target[@]}" -D SWIFT_PACKAGE -D TWO_ACCEPTANCE \
  Sources/TWOData/*/*.swift Tests/StageChecks.swift Tools/Acceptance.swift -o "$dir/check"
"$dir/check" "$@"
