#!/bin/bash
# Use the selected iPhone only as a model/runtime reference. Never clone its data.
set -euo pipefail
umask 077
if [[ $# != 2 || -z "$2" ]]; then
  echo "Usage: bash Tools/first-launch.sh IPHONE_SIMULATOR_UDID OUTPUT_DIRECTORY" >&2
  exit 2
fi
mkdir -p "$2"
out=$(cd "$2" && pwd -P)
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/two-first-launch.XXXXXXXX")
device=""
cleanup() {
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
    xcrun simctl delete "$device" || echo "Could not delete the temporary iPhone" >&2
  fi
  rm -rf "$work"
}
trap cleanup EXIT

xcrun simctl list devices available --json > "$work/devices.json"
read -r model runtime < <(python3 - "$work/devices.json" "$1" <<'PY'
import json, sys
with open(sys.argv[1]) as source:
    devices = json.load(source)["devices"]
for runtime, entries in devices.items():
    for phone in entries:
        model = phone.get("deviceTypeIdentifier", "")
        if (phone["udid"] == sys.argv[2] and phone.get("isAvailable")
                and ".iOS-" in runtime and ".iPhone-" in model):
            print(model, runtime)
            sys.exit(0)
sys.exit("Select an available iPhone Simulator UDID")
PY
)
created=$(xcrun simctl create "TWO Stage smoke" "$model" "$runtime")
[[ "$created" =~ ^[[:xdigit:]-]{36}$ && "$created" != "$1" ]]
device=$created
xcrun simctl boot "$device"
xcodebuild -quiet -project TWO.xcodeproj -scheme TWO-Staging -configuration Staging \
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$work/DerivedData" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" DEVELOPMENT_TEAM="" build
bundle=ru.only-two.app.staging
app="$work/DerivedData/Build/Products/Staging-iphonesimulator/TWO.app"
widget="$app/PlugIns/TwoWidgets.appex"
[[ -x "$app/TWO" && -x "$widget/TwoWidgets" ]]
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Info.plist")" == "$bundle" ]]
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$widget/Info.plist")" == "$bundle.widgets" ]]

# Local Vision recognition only. Never log text or export an unverified screenshot.
cat > "$work/gate.swift" <<'SWIFT'
import Foundation
import Vision
let request = VNRecognizeTextRequest()
request.recognitionLanguages = ["en-US"]
request.usesLanguageCorrection = false
let image = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: image, options: [:]).perform([request])
let gate = request.results?.contains { line in
    let text = line.topCandidates(1).first?.string.lowercased() ?? ""
    return text.contains("stage.only-two.ru") || text == "two stage"
}
exit(gate == true ? 0 : 1)
SWIFT
xcrun --sdk macosx swiftc "$work/gate.swift" -o "$work/gate"
xcrun simctl bootstatus "$device" -b >/dev/null
xcrun simctl install "$device" "$app"

previous=""
for phase in cold repeat; do
  # Never forward SIMCTL_CHILD_* or operator settings. Do not interact with the form.
  launch=$(env -i HOME="$HOME" USER="${USER:-$(id -un)}" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
    DEVELOPER_DIR="${DEVELOPER_DIR:-$(xcode-select -p)}" xcrun simctl launch "$device" "$bundle")
  pid=${launch#"$bundle: "}
  [[ "$pid" =~ ^[1-9][0-9]*$ && "$pid" != "$previous" ]]
  previous=$pid
  sleep 4
  for attempt in 1 2 3 4 5; do
    kill -0 "$pid"
    shot="$work/$phase-$attempt.png"
    xcrun simctl io "$device" screenshot "$shot" >/dev/null
    if "$work/gate" "$shot"; then
      cp "$shot" "$work/$phase.png"
      break
    fi
    sleep 2
  done
  if [[ ! -s "$work/$phase.png" ]]; then
    echo "Staging setup was not visible on $phase launch" >&2
    exit 1
  fi
  kill -0 "$pid"
  xcrun simctl terminate "$device" "$bundle"
done

cp "$work/cold.png" "$out/staging-gate.png"
echo "TWO Stage setup visible on two cold launches without credentials." > "$out/staging-launch.txt"
