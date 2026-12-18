"""Verify the single selected Staging XCUITest before exporting optional evidence."""
import json
from pathlib import Path
import re
import sys


NAMES = {
    "LoginCold": "staging-login.png",
    "Register": "staging-register.png",
    "LoginRepeat": "staging-repeat.png",
}
LABEL = re.compile(r"(?<![a-zA-Z0-9])TWOStage(LoginCold|Register|LoginRepeat)(?![a-zA-Z0-9])")


def ax_startup_failure(log):
    if any(marker in log for marker in (
        "Test Case ", "Test case ", "TWO_STAGE ", "error: -[", "Executed 1 test", "XCTAssert"
    )):
        return False
    # Xcode can report the same pre-test handshake timeout from either layer.
    # Keep the error domain, code and reason together on a single runner line.
    errors = (
        'XCTDaemonErrorDomain Code=18 "Timed out waiting for AX loaded notification',
        'com.apple.dt.XCTest.XCTFuture Code=1000 "Timed out while loading Accessibility."',
    )
    return any(
        "Failed to initialize for UI testing: Error Domain=" + error in line
        for line in log.splitlines() for error in errors
    )


def passed(summary):
    if not isinstance(summary, dict) or summary.get("result", "Passed") != "Passed":
        return False
    counts = {"passedTests": 1, "failedTests": 0, "skippedTests": 0}
    for key in ("expectedFailures", "totalTestCount", "totalTests"):
        if key in summary:
            counts[key] = 0 if key == "expectedFailures" else 1
    return not summary.get("testFailures") and all(
        type(summary.get(key)) is int and summary[key] == count for key, count in counts.items()
    )


def screenshot(folder, phase):
    manifest = folder / "manifest.json"
    if folder.is_symlink() or manifest.is_symlink():
        return None
    groups = json.loads(manifest.read_text())
    matches, files = [], []
    for group in groups:
        test = group.get("testIdentifier", "")
        files.extend(item.get("exportedFileName") for item in group["attachments"])
        if not re.search(r"(?:^|[./])StagingLaunchTests/testFirstLaunchTwice(?:\(\))?$", test):
            continue
        for item in group["attachments"]:
            if LABEL.findall(item.get("suggestedHumanReadableName", "")) == [phase]:
                matches.append(item)
    if len(matches) != 1 or matches[0].get("isAssociatedWithFailure"):
        return None
    name = matches[0]["exportedFileName"]
    if files.count(name) != 1:
        return None
    path = folder / name
    if path.name != name or path.suffix.lower() != ".png" or path.is_symlink() or not path.is_file():
        return None
    data = path.read_bytes()
    if data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") and data.endswith(b"IEND\xaeB`\x82"):
        return data
    return None


def verify(summary, folder, out):
    if len(sys.argv) == 5 and sys.argv[4] == "TestFlight":
        global NAMES, LABEL
        NAMES = {"GuestCold":"guest-cold.png", "GuestRepeat":"guest-repeat.png"}
        LABEL = re.compile(r"TWOStage(GuestCold|GuestRepeat)")
    if out.is_symlink():
        sys.exit("Unsafe staging output directory.")
    out.mkdir(parents=True, exist_ok=True)
    for name in (*NAMES.values(), "staging-launch.txt", "staging-gate.png"):
        (out / name).unlink(missing_ok=True)
    if not passed(json.loads(summary.read_text())):
        sys.exit("Expected exactly one successful Staging launch test.")
    for phase, name in NAMES.items():
        try:
            data = screenshot(folder, phase)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            data = None
        if data:
            (out / name).write_bytes(data)
        else:
            print(f"::warning::No unique verified {phase} screenshot available.", file=sys.stderr)
    (out / "staging-launch.txt").write_text(
        "TWO Stage launch screen verified on two launches "
        "without credentials or form submission (1/1 XCUITest).\n"
    )


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--ax-startup-failure":
        sys.exit(0 if ax_startup_failure(Path(sys.argv[2]).read_text(errors="replace")) else 1)
    if len(sys.argv) not in (4, 5):
        sys.exit("Expected test summary, attachment directory and output directory.")
    try:
        verify(*map(Path, sys.argv[1:4]))
    except (OSError, ValueError):
        sys.exit("Could not verify the launch summary or save verified evidence.")
