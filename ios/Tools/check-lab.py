"""Validate TWO Lab without changing the existing TWO 1.x archive policy."""
from pathlib import Path
import plistlib
import re
import runpy
import sys
import xml.etree.ElementTree as ET

IOS = Path(__file__).resolve().parents[1]
APP = "ru.only-two.app.lab"
NAME = "TWO Lab"
SCHEME = "two-lab"
VERSION = "2.0.0"
BUILD = "1"


def require(condition, label):
    if not condition:
        raise ValueError(label)


def check_source():
    xcode = IOS / "TWO.xcodeproj"
    text = (xcode / "project.pbxproj").read_text()
    configs = re.findall(r"isa = XCBuildConfiguration; name = Lab; buildSettings = \{([^}]+)\}", text)
    require(len(configs) == 4, "Lab configuration must cover the project and all targets")
    project, = [c for c in configs if "SDKROOT" in c]
    for entry in ['TWO_LIVE_BETA TWO_LAB"', 'TWO_DISPLAY_NAME = "TWO Lab";',
                  'TWO_URL_SCHEME = "two-lab";', 'TWO_SERVICE_HOST = only-two.ru;']:
        require(entry in project, "Unexpected Lab configuration: " + entry)
    for folder, suffix, slot in [("TWO/Resources", "", "APP"), ("Widgets", ".widgets", "WIDGET")]:
        config, = [c for c in configs if f"PRODUCT_BUNDLE_IDENTIFIER = {APP}{suffix};" in c]
        for entry in [f"MARKETING_VERSION = {VERSION};", f"CURRENT_PROJECT_VERSION = {BUILD};",
                      f"CODE_SIGN_ENTITLEMENTS = {folder}/Lab.entitlements;",
                      f'PROVISIONING_PROFILE_SPECIFIER = "$(TWO_LAB_{slot}_PROFILE)";']:
            require(entry in config, "Unexpected target settings: " + entry)
        if not suffix:
            require("ASSETCATALOG_COMPILER_APPICON_NAME = LabIcon;" in config, "Wrong app icon")
        rights = plistlib.loads((IOS / folder / "Lab.entitlements").read_bytes())
        require(rights == {"com.apple.security.application-groups": ["group." + APP]}, folder)
    schemes = xcode / "xcshareddata/xcschemes"
    lab = (schemes / "TWO-Lab.xcscheme").read_text()
    ET.fromstring(lab)
    require(lab == (schemes / "TWO-TestFlight.xcscheme").read_text().replace(
        'buildConfiguration="TestFlight"', 'buildConfiguration="Lab"'), "Build actions differ")
    print("Both schemes use the same targets, source files and extensions.")


def check_archive(archive):
    checks = runpy.run_path(str(IOS / "Tools/verify-staging-archive.py"))
    app = archive / "Products/Applications/TWO.app"
    properties = checks["read_info"](archive, "archive")["ApplicationProperties"]
    require(properties["ApplicationPath"] == "Applications/TWO.app", "Unexpected app path")
    require(properties.get("CFBundleIdentifier", APP) == APP, "Wrong archive identity")
    info = checks["check_bundle"](app, APP)
    widget = checks["check_bundle"](app / "PlugIns/TwoWidgets.appex", APP + ".widgets")
    for item in (info, widget):
        require(item["CFBundleDisplayName"] == NAME, "Wrong display name")
        require(item["CFBundleShortVersionString"] == VERSION and item["CFBundleVersion"] == BUILD,
                "Invalid Lab version")
    require(info["TWOServiceHost"] == "only-two.ru", "Unexpected server")
    require(info["BGTaskSchedulerPermittedIdentifiers"] == [APP + ".calendar"], "Invalid background task")
    require(info["CFBundleURLTypes"] == [{"CFBundleURLName": APP, "CFBundleURLSchemes": [SCHEME]}],
            "Unexpected URL registration")
    require(not widget.get("CFBundleURLTypes"), "Widget should only open links")
    require(widget["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.widgetkit-extension",
            "Wrong extension")
    require((app / "Assets.car").stat().st_size > 0, "Empty assets")
    require(checks["read_plist"](app / "PrivacyInfo.xcprivacy", "privacy"), "Empty privacy manifest")
    print("Unsigned TWO Lab app and widget verified.")


if __name__ == "__main__":
    check_source()
    if len(sys.argv) > 1:
        check_archive(Path(sys.argv[1]))
