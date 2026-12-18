#!/bin/bash
# Use the selected iPhone only as a model/runtime reference. Never clone its data.
set -euo pipefail
umask 077
configuration=${3:-Staging}
if [[ $# -lt 2 || $# -gt 3 || -z "${2:-}" || ! "$configuration" =~ ^(Staging|TestFlight)$ ]]; then
  echo "Usage: bash Tools/first-launch.sh IPHONE_SIMULATOR_UDID OUTPUT_DIRECTORY [Staging|TestFlight]" >&2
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
# Build before booting so the new phone does not sit idle through compilation.
# Reuse this exact build for the test. Only the simulator's active architecture is needed.
# Let Xcode apply the simulator's ad-hoc signature so Security.framework can
# query an empty Keychain. No team, distribution identity or profile is used.
settings=(-project TWO.xcodeproj -scheme "TWO-$configuration" -configuration "$configuration"
          -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$work/DerivedData"
          CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=
          ONLY_ACTIVE_ARCH=YES)
echo "Building TWO Stage and the first launch test for $model on $runtime"
xcodebuild -quiet "${settings[@]}" build-for-testing
bundle=ru.only-two.app.staging
app="$work/DerivedData/Build/Products/${configuration}-iphonesimulator/TWO.app"
widget="$app/PlugIns/TwoWidgets.appex"
[[ -x "$app/TWO" && -x "$widget/TwoWidgets" ]]
if [[ "$configuration" == TestFlight ]]; then
  [[ "$(plutil -extract TWOServiceHost raw -o - "$app/Info.plist")" == only-two.ru ]]
fi
codesign --verify "$app"
codesign --verify "$widget"
[[ ! -e "$app/embedded.mobileprovision" && ! -e "$widget/embedded.mobileprovision" ]]
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Info.plist")" == "$bundle" ]]
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$widget/Info.plist")" == "$bundle.widgets" ]]

echo "Booting fresh simulator for two independent launches"
xcrun simctl bootstatus "$device" -b >/dev/null
# Wait for SpringBoard to answer a UI query before starting the XCTest runner.
xcrun simctl ui "$device" appearance >/dev/null
# Keep operator settings and SIMCTL_CHILD_* out of both the runner and the app.
# On a newly created phone the system AX daemon can miss the XCTest runner's
# initial handshake. Only repeat an aborted handshake, never a started test.
for attempt in 1 2; do
  result="$work/Auth-$attempt.xcresult"
  log="$work/test-$attempt.log"
  if env -i HOME="$HOME" USER="${USER:-$(id -un)}" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
      DEVELOPER_DIR="${DEVELOPER_DIR:-$(xcode-select -p)}" \
      xcodebuild "${settings[@]}" -parallel-testing-enabled NO \
        -only-testing:TWOUITests/StagingLaunchTests/testFirstLaunchTwice \
        -resultBundlePath "$result" test-without-building 2>&1 | tee "$log"; then
    break
  else
    status=$?
  fi
  if [[ "$attempt" != 1 || "$status" != 65 ]] ||
     ! python3 Tools/verify-first-launch.py --ax-startup-failure "$log"; then
    exit "$status"
  fi
  echo "::warning::XCTest timed out loading AX before the first case. Starting the runner once more on the same simulator."
  xcrun simctl bootstatus "$device" >/dev/null
done

# Do not publish the raw result bundle, failure screenshots or simulator logs.
xcrun xcresulttool get test-results summary --path "$result" > "$work/summary.json"
xcrun xcresulttool export attachments --path "$result" --output-path "$work/attachments" \
  >/dev/null || echo "::warning::Could not export first launch screenshots"
python3 Tools/verify-first-launch.py "$work/summary.json" "$work/attachments" "$out" "$configuration"
