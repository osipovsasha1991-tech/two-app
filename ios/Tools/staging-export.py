"""Offline TWO-Staging export prototype. Run without arguments for a read-only plan.

Only use --execute on an authorized, offline Mac with a trusted checkout and Xcode.
The owner installs an Apple Distribution identity and two matching App Store profiles
beforehand. Supply only their SHA-1 fingerprint, team ID and distinct profile names.
This checks source groups and archive IDs. The owner must still verify the profiles,
signatures and effective entitlements of the exported IPA and remove it after review.
Xcode may retain its own caches and diagnostics on the Mac.
"""
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile


APP_ID = "ru.only-two.app.staging"
WIDGET_ID = APP_ID + ".widgets"
GROUP = "group." + APP_ID
TEMP_ROOT = "/private/tmp"
PROFILE = r"[A-Za-z0-9][A-Za-z0-9 ._:()-]{0,127}"
FIELDS = {
    "TWO_TEAM_ID": r"[A-Z0-9]{10}",
    "TWO_DISTRIBUTION_SHA1": r"[0-9a-fA-F]{40}",
    "TWO_APP_PROFILE": PROFILE,
    "TWO_WIDGET_PROFILE": PROFILE,
}


def export_options(values):
    return {
        "method": "app-store-connect",
        "destination": "export",
        "signingStyle": "manual",
        "teamID": values["TWO_TEAM_ID"],
        "signingCertificate": values["TWO_DISTRIBUTION_SHA1"],
        "provisioningProfiles": {
            APP_ID: values["TWO_APP_PROFILE"],
            WIDGET_ID: values["TWO_WIDGET_PROFILE"],
        },
        "manageAppVersionAndBuildNumber": False,
        "uploadSymbols": False,
    }


def build(ios, work, values):
    for directory in ("TWO/Resources", "Widgets"):
        rights = plistlib.loads((ios / directory / "Staging.entitlements").read_bytes())
        if rights != {"com.apple.security.application-groups": [GROUP]}:
            raise ValueError("Unexpected staging capabilities")

    # Keep selectors out of argv and inherited environment. The project binds the
    # profile variables to PROVISIONING_PROFILE_SPECIFIER separately per target.
    config = work / "Signing.xcconfig"
    config.write_text(
        "CODE_SIGN_STYLE = Manual\n"
        f"DEVELOPMENT_TEAM = {values['TWO_TEAM_ID']}\n"
        f"CODE_SIGN_IDENTITY = {values['TWO_DISTRIBUTION_SHA1']}\n"
        f"TWO_APP_PROFILE = {values['TWO_APP_PROFILE']}\n"
        f"TWO_WIDGET_PROFILE = {values['TWO_WIDGET_PROFILE']}\n",
        encoding="ascii",
    )
    archive = work / "TWO-Staging.xcarchive"
    options = work / "ExportOptions.plist"
    output = work / "Export"

    def xcodebuild(*args):
        env = {key: os.environ[key] for key in ("HOME", "USER", "LOGNAME") if key in os.environ}
        env.update(PATH="/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR=str(work) + "/")
        subprocess.run(["/usr/bin/xcodebuild", *args], cwd=work, env=env, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    xcodebuild("archive", "-project", ios / "TWO.xcodeproj", "-scheme", "TWO-Staging",
               "-configuration", "Staging", "-destination", "generic/platform=iOS",
               "-disableAutomaticPackageResolution", "-skipPackageUpdates",
               "-derivedDataPath", work / "DerivedData", "-archivePath", archive, "-xcconfig", config)
    app = archive / "Products/Applications/TWO.app"
    for bundle, identifier in ((app, APP_ID), (app / "PlugIns/TwoWidgets.appex", WIDGET_ID)):
        info = plistlib.loads((bundle / "Info.plist").read_bytes())
        if info.get("CFBundleIdentifier") != identifier or not (bundle / "embedded.mobileprovision").is_file():
            raise ValueError("Unexpected archive product")

    options.write_bytes(plistlib.dumps(export_options(values)))
    xcodebuild("-exportArchive", "-archivePath", archive, "-exportOptionsPlist", options,
               "-exportPath", output)
    ipa, = output.glob("*.ipa")
    if ipa.is_symlink() or not ipa.is_file() or not ipa.stat().st_size:
        raise ValueError("Invalid export")
    return ipa


def main(args):
    if args not in ([], ["--execute"]):
        print("Usage: python3 ios/Tools/staging-export.py [--execute]", file=sys.stderr)
        return 2
    values = {key: os.environ.get(key, "") for key in FIELDS}
    missing = [key for key, value in values.items() if not value]
    if missing:
        print("Missing:", *missing, file=sys.stderr)
        return 2
    invalid = [key for key, value in values.items()
               if not re.fullmatch(FIELDS[key], value) or value != value.strip()]
    if not invalid and values["TWO_APP_PROFILE"].casefold() == values["TWO_WIDGET_PROFILE"].casefold():
        invalid = ["TWO_APP_PROFILE", "TWO_WIDGET_PROFILE"]
    if invalid:
        print("Invalid:", *invalid, file=sys.stderr)
        return 2
    if not args:
        print("Plan only. TWO-Staging manual archive and local App Store Connect export.")
        return 0
    if sys.platform != "darwin":
        print("Execution requires a trusted offline Mac.", file=sys.stderr)
        return 2

    try:
        # Fixed system temp root ignores TMPDIR overrides. Both directories are 0700.
        with tempfile.TemporaryDirectory(prefix="TWO-build-", dir=TEMP_ROOT) as tmp:
            ipa = build(Path(__file__).resolve().parents[1], Path(tmp), values)
            ipa.chmod(0o600)
            result = Path(tempfile.mkdtemp(prefix="TWO-Staging-", dir=TEMP_ROOT)) / "TWO-Staging.ipa"
            ipa.rename(result)
    except Exception:
        # Exceptions can include signing metadata, local paths and Xcode output.
        print("Local staging archive or export failed. Review the trusted Mac privately.", file=sys.stderr)
        return 1
    print(result)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
