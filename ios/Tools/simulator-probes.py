"""Manual, unsigned TWO-Mock UI probes. No automatic retries or network fixtures."""
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import time

# Baseline 49743852893. Include the timed-out tests as well as assertion failures.
TARGETS = {
    "small-front": ("FromTwoPickerAndBack", "GalleryListsTravelFinanceAndStackRestoration",
                    "HabitProgressGoalAndReading"),
    "small-chat": ("LongChatSearchAndAttachments", "LongPhotoSession"),
    "small-end": ("ProfileDismissalCycles", "ShoppingMasterEditorAndCard"),
    "pro-max-front": ("CreateAndEditEvent", "CurrencyGroupsAndCollectionEnd",
                      "EmptyShopping", "GalleryListsTravelFinanceAndStackRestoration"),
    "pro-max-tabs": ("LaunchTabsAndPhotoMemorySamples", "LoadingEmptyAndLargeText"),
}
CASE = re.compile(r"^Test Case '-\[TWOUITests.SmokeTests test(\w+)\]' (started|passed|failed)")
ORDER = sorted(re.findall(r"func test(\w+)\(", Path("UITests/SmokeTests.swift").read_text()))


def full_batch(device, slot):
    """Split at test boundaries. Keep stress sessions and their prerequisites intact."""
    if device not in ("small", "compact", "pro-max") or len(ORDER) != len(set(ORDER)):
        raise ValueError("Unexpected device or duplicate UI test")
    first = ORDER.index("InboxAlbumAndUploadConsent")
    second = ORDER.index("MainScreensInLightMode")
    batches = {device: ORDER[:first], device + "-middle": ORDER[first:second],
               device + "-end": ORDER[second:]}
    if not all(batches.values()) or sum(batches.values(), []) != ORDER:
        raise ValueError("Incomplete UI coverage")
    return batches[slot]


def schedule(slot):
    targets = TARGETS[slot]
    sequence = set()
    for test in targets:
        pos = ORDER.index(test)
        if pos:
            sequence.add(ORDER[pos - 1])
        sequence.add(test)
        yield "single-" + test, [test]
    yield "chain", sorted(sequence)
    if slot == "pro-max-tabs":
        yield "stress", ["LongPhotoSession", "ProfileDismissalCycles"]


def capture(dest, name):
    """Independent of the accessibility server. Only invoked on synthetic Mock."""
    with (dest / (name + ".log")).open("w") as stream:
        print("unix", int(time.time()), file=stream)
        try:
            rows = sp.check_output(["ps", "-axo", "pid=,state=,rss=,pcpu=,comm="],
                                   timeout=5, text=True)
            for row in rows.splitlines():
                fields = row.split(None, 4)
                if len(fields) == 5 and Path(fields[-1]).name in {
                        "TWO", "TWOUITests-Runner", "SpringBoard", "testmanagerd", "backboardd"}:
                    print(*fields[:4], Path(fields[-1]).name, file=stream)
            sp.run(["xcrun", "simctl", "io", os.environ["UDID"], "screenshot",
                    str(dest / (name + ".png"))], timeout=10, check=True,
                   stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        except (OSError, sp.SubprocessError) as error:
            print(type(error).__name__, file=stream)


def watch(dest):
    log = dest / "ui.log"
    last = time.monotonic()
    size = 0
    captured = set()
    testing = False
    while True:
        time.sleep(3)
        if not log.exists():
            continue
        with log.open("rb") as stream:
            stream.seek(size)
            delta = stream.read()
            size = stream.tell()
        if delta:
            last = time.monotonic()
            for line in delta.splitlines():
                if b"Test Case '-[TWOUITests.SmokeTests " in line:
                    testing = b"started." in line
        for key, condition in [
            ("first-error", b"error: -[TWOUITests." in delta or b" failed (" in delta),
            ("stall", testing and time.monotonic() - last >= 45),
            ("ax", b"notification not received" in delta or b"Timed out while evaluating" in delta)
        ]:
            if key not in captured and condition:
                captured.add(key)
                capture(dest, key)


def validate(dest, names):
    matches = [match.groups() for line in (dest / "ui.log").read_text(errors="replace").splitlines()
               if (match := CASE.match(line))]
    expected = [(test, state) for test in names for state in ("started", "passed")]
    return matches == expected


def run(label, names):
    env = os.environ
    dest = Path(env["OUT"]) / label
    dest.mkdir()
    bundle = dest / "Smoke.xcresult"
    command = ["xcodebuild", "-project", "TWO.xcodeproj", "-scheme", "TWO-Mock",
               "-configuration", "Mock", "-destination", "platform=iOS Simulator,id=" + env["UDID"],
               "-derivedDataPath", env["RUNNER_TEMP"] + "/DerivedData",
               "-parallel-testing-enabled", "NO", "-resultBundlePath", str(bundle),
               "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO", "CODE_SIGN_IDENTITY="]
    command.extend("-only-testing:TWOUITests/SmokeTests/test" + name for name in names)
    print(label, names, flush=True)
    monitor = sp.Popen([sys.executable, __file__, "watch", str(dest)])
    try:
        with (dest / "ui.log").open("wb") as stream:
            result = sp.run(command + ["test-without-building"], stdout=stream, stderr=sp.STDOUT)
    finally:
        monitor.terminate()
        monitor.wait()
    if not (bundle / "Info.plist").is_file():
        return False
    with (dest / "summary.json").open("w") as summary:
        status = sp.run(["xcrun", "xcresulttool", "get", "test-results", "summary",
                         "--path", str(bundle)], stdout=summary)
    if status.returncode or result.returncode or not validate(dest, names):
        return False
    counts = json.loads((dest / "summary.json").read_text())
    return (counts["passedTests"] == len(names) and not counts["failedTests"]
            and not counts.get("skippedTests", 0))


if __name__ == "__main__":
    if sys.argv[1] == "watch":
        watch(Path(sys.argv[2]))
    elif sys.argv[1] in ("select", "verify"):
        selected = full_batch(os.environ["DEVICE"], os.environ["SLOT"])
        if sys.argv[1] == "select":
            print(*selected, sep="\n")
        elif not validate(Path(os.environ["OUT"]), selected):
            sys.exit("Missing, repeated or unsuccessful test in the selected UI batch")
    elif sys.argv[1] == "plan":
        for key in TARGETS:
            print(key, list(schedule(key)))
    elif sys.argv[1] == "probe":
        outcomes = []
        for label, names in schedule(os.environ["SLOT"]):
            ok = run(label, names)
            outcomes.append(ok)
            print(label, ok, flush=True)
        sys.exit(0 if outcomes and all(outcomes) else 1)
    else:
        sys.exit(2)
