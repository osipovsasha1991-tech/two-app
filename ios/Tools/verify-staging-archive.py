"""Check the unsigned TWO-Staging device archive and this checkout's source entitlements."""
import argparse
import mmap
from pathlib import Path
import plistlib
import struct
import sys
from xml.parsers.expat import ExpatError


APP_ID = "ru.only-two.app.staging"
MH_MAGIC_64, CPU_TYPE_ARM64, MH_EXECUTE = 0xFEEDFACF, 0x0100000C, 2
LC_BUILD_VERSION, PLATFORM_IOS, LC_CODE_SIGNATURE = 0x32, 2, 0x1D


def read_plist(path, label):
    try:
        with path.open("rb") as stream:
            data = plistlib.load(stream)
    except (OSError, plistlib.InvalidFileException, ExpatError, ValueError) as error:
        raise ValueError(f"{label}: missing or invalid plist") from error
    if not isinstance(data, dict):
        raise ValueError(f"{label}: expected a plist dictionary")
    return data


def has_test_settings(value):
    if isinstance(value, dict):
        return any(has_test_settings(k) or has_test_settings(v) for k, v in value.items())
    if isinstance(value, list):
        return any(has_test_settings(item) for item in value)
    if isinstance(value, str):
        return any(marker in value.upper() for marker in (
            "TWO_STAGE_", "STAGING_ACCESS_", "APPROVED-ISOLATED-DB-BUCKET-MAIL:"
        ))
    return False


def read_info(bundle, label):
    data = read_plist(bundle / "Info.plist", label)
    if has_test_settings(data):
        raise ValueError(f"{label}: unexpected test settings in Info.plist")
    return data


def check_source(ios):
    # Unsigned binaries cannot attest to the entitlements used for distribution.
    for directory in ("TWO/Resources", "Widgets"):
        path = ios / directory / "Staging.entitlements"
        rights = read_plist(path, directory + "/Staging.entitlements")
        if rights != {"com.apple.security.application-groups": ["group." + APP_ID]}:
            raise ValueError(f"{directory}: unexpected staging entitlements or App Group")


def check_executable(path):
    # Both Apple Silicon simulators and iPhones use arm64. Read the platform
    # from the linker's load commands for this project's single-arch iOS 17+ build.
    if not path.is_file() or path.stat().st_size < 32:
        raise ValueError(f"{path.name}: missing or truncated executable")
    with path.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        magic, cpu, _, kind, count, size, _, _ = struct.unpack_from("<8I", data)
        if (magic, cpu, kind) != (MH_MAGIC_64, CPU_TYPE_ARM64, MH_EXECUTE):
            raise ValueError(f"{path.name}: expected an arm64 Mach-O executable")
        offset, end = 32, 32 + size
        platforms = []
        for _ in range(count):
            if offset + 8 > end or end > len(data):
                raise ValueError(f"{path.name}: truncated Mach-O load commands")
            command, length = struct.unpack_from("<II", data, offset)
            if length < 8 or length % 8 or offset + length > end:
                raise ValueError(f"{path.name}: invalid Mach-O load command size")
            if command == LC_BUILD_VERSION:
                if length < 24:
                    raise ValueError(f"{path.name}: truncated LC_BUILD_VERSION")
                platform, minimum = struct.unpack_from("<II", data, offset + 8)
                if minimum != 17 << 16:
                    raise ValueError(f"{path.name}: expected Mach-O deployment target 17.0")
                platforms.append(platform)
            if command == LC_CODE_SIGNATURE:
                raise ValueError(f"{path.name}: unexpected LC_CODE_SIGNATURE")
            offset += length
        if offset != end or platforms != [PLATFORM_IOS]:
            raise ValueError(f"{path.name}: expected an iOS device build")


def check_bundle(bundle, bundle_id):
    info = read_info(bundle, bundle.name)
    if info.get("CFBundleIdentifier") != bundle_id:
        raise ValueError(f"{bundle.name}: expected CFBundleIdentifier {bundle_id}")
    if info.get("CFBundleExecutable") != bundle.stem:
        raise ValueError(f"{bundle.name}: expected CFBundleExecutable {bundle.stem}")
    if info.get("CFBundleDisplayName") != "TWO Stage":
        raise ValueError(f"{bundle.name}: expected CFBundleDisplayName TWO Stage")
    if info.get("MinimumOSVersion") not in ("17.0", "17.0.0"):
        raise ValueError(f"{bundle.name}: expected MinimumOSVersion 17.0")
    for marker in ("embedded.mobileprovision", "_CodeSignature"):
        if (bundle / marker).exists():
            raise ValueError(f"{bundle.name}: unexpected {marker} in unsigned archive")
    check_executable(bundle / bundle.stem)
    return info


def verify(archive):
    check_source(Path(__file__).resolve().parents[1])
    properties = read_info(archive, "archive").get("ApplicationProperties")
    if not isinstance(properties, dict) or properties.get("ApplicationPath") != "Applications/TWO.app":
        raise ValueError("Expected archive ApplicationPath Applications/TWO.app")
    if properties.get("CFBundleIdentifier", APP_ID) != APP_ID:
        raise ValueError(f"archive: expected CFBundleIdentifier {APP_ID}")
    app = archive / "Products" / "Applications" / "TWO.app"
    info = check_bundle(app, APP_ID)
    widget = check_bundle(app / "PlugIns" / "TwoWidgets.appex", APP_ID + ".widgets")
    if info.get("TWOServiceHost") == "only-two.ru" and any(
        item.get("CFBundleDisplayName") != "TWO" for item in (info, widget)
    ):
        raise ValueError("Unexpected public app or widget name")
    for key in ("CFBundleShortVersionString", "CFBundleVersion"):
        value = info.get(key)
        if not isinstance(value, str) or not value.strip() or value != widget.get(key):
            raise ValueError(f"App and widget must have the same nonempty {key}")
    for key, expected in (("CFBundleShortVersionString", "1.0.0"), ("CFBundleVersion", "10")):
        if info[key] != expected or properties.get(key, expected) != expected:
            raise ValueError(f"Staging: expected {key} {expected}")
    assets = app / "Assets.car"
    if not assets.is_file() or not assets.stat().st_size:
        raise ValueError("TWO.app: missing or empty Assets.car")
    if not read_plist(app / "PrivacyInfo.xcprivacy", "TWO.app/PrivacyInfo.xcprivacy"):
        raise ValueError("TWO.app: empty PrivacyInfo.xcprivacy")
    extension = widget.get("NSExtension")
    if (not isinstance(extension, dict) or
            extension.get("NSExtensionPointIdentifier") != "com.apple.widgetkit-extension"):
        raise ValueError("TwoWidgets.appex: expected a WidgetKit extension")

    schemes = []
    types = info.get("CFBundleURLTypes")
    if isinstance(types, list):
        for entry in types:
            values = entry.get("CFBundleURLSchemes") if isinstance(entry, dict) else None
            if not isinstance(values, list) or not all(isinstance(s, str) for s in values):
                raise ValueError("TWO.app: malformed CFBundleURLSchemes")
            schemes.extend(values)
    if schemes != ["two-staging"] or widget.get("CFBundleURLTypes"):
        raise ValueError("TWO.app: only two-staging may be registered, by the app alone")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, metavar="PATH.xcarchive")
    try:
        verify(parser.parse_args().archive)
    except OSError as error:
        sys.exit(f"Cannot read staging archive: {error.strerror}")
    except ValueError as error:
        sys.exit(f"Staging archive check failed: {error}")
    print(f"Unsigned arm64 iOS archive verified: {APP_ID}, {APP_ID}.widgets, two-staging")
