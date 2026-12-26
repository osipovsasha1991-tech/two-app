"""Run with python3 ios/Tools/test_staging_archive.py. No Xcode or credentials needed."""
from pathlib import Path
import plistlib
import runpy
import struct
import subprocess
import sys
import tempfile
import unittest


TOOLS = Path(__file__).resolve().parent


def executable(cpu=0x0100000C, platform=2, signed=False, minimum=17):
    # Minimal 64-bit Mach-O header and load commands, not runnable app code.
    commands = struct.pack("<6I", 0x32, 24, platform, minimum << 16, 26 << 16, 0)
    if signed:
        commands += struct.pack("<4I", 0x1D, 16, 72, 4)
    header = struct.pack("<8I", 0xFEEDFACF, cpu, 0, 2, 1 + signed, len(commands), 0, 0)
    return header + commands + b"\0" * 4


def write_info(bundle, **values):
    path = bundle / "Info.plist"
    info = plistlib.loads(path.read_bytes()) if path.exists() else {}
    info.update(values)
    path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))


class StagingArchive(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.archive = Path(folder.name) / "TWO Stage.xcarchive"
        self.app = self.archive / "Products/Applications/TWO.app"
        self.widget = self.app / "PlugIns/TwoWidgets.appex"
        self.widget.mkdir(parents=True)
        write_info(self.archive, ApplicationProperties={"ApplicationPath": "Applications/TWO.app"})
        write_info(self.app, CFBundleExecutable="TWO", CFBundleIdentifier="ru.only-two.app.staging",
                   CFBundleURLTypes=[{"CFBundleURLSchemes": ["two-staging"]}])
        write_info(self.widget, CFBundleExecutable="TwoWidgets",
                   CFBundleIdentifier="ru.only-two.app.staging.widgets",
                   NSExtension={"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"})
        (self.app / "Assets.car").write_bytes(b"fixture")
        (self.app / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps({"NSPrivacyTracking": False}))
        for bundle in (self.app, self.widget):
            write_info(bundle, CFBundleDisplayName="TWO Stage", MinimumOSVersion="17.0",
                       CFBundleShortVersionString="1.0.0", CFBundleVersion="20")
            (bundle / bundle.stem).write_bytes(executable())

    def check_cli(self, error=None):
        result = subprocess.run([sys.executable, TOOLS / "verify-staging-archive.py", self.archive],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1 if error else 0, result.stderr)
        self.assertNotIn(str(self.archive), result.stdout + result.stderr)
        self.assertNotIn("sensitive-placeholder", result.stdout + result.stderr)
        if error:
            self.assertIn(error, result.stderr)
            self.assertNotIn("Traceback", result.stderr)

    def test_unsigned_device_archive(self):
        self.check_cli()

    def test_store_name_requires_both_targets(self):
        write_info(self.app, TWOServiceHost="only-two.ru", CFBundleDisplayName="TWO")
        self.check_cli("CFBundleDisplayName")
        write_info(self.widget, CFBundleDisplayName="TWO")
        self.check_cli()

    def test_wrong_archive_path(self):
        write_info(self.archive, ApplicationProperties={"ApplicationPath": "Applications/Other.app"})
        self.check_cli("ApplicationPath")

    def test_conflicting_archive_id(self):
        write_info(self.archive, ApplicationProperties={
            "ApplicationPath": "Applications/TWO.app", "CFBundleIdentifier": "sensitive-placeholder"
        })
        self.check_cli("archive: expected CFBundleIdentifier")

    def reject_info(self, bundle, error, **changes):
        path = bundle / "Info.plist"
        original = path.read_bytes()
        try:
            write_info(bundle, **changes)
            self.check_cli(error)
        finally:
            path.write_bytes(original)

    def test_production_ids(self):
        self.reject_info(self.app, "CFBundleIdentifier", CFBundleIdentifier="ru.only-two.app")
        self.reject_info(self.widget, "CFBundleIdentifier", CFBundleIdentifier="ru.only-two.app.widgets")

    def test_display_name_and_deployment_target(self):
        for bundle in (self.app, self.widget):
            with self.subTest(bundle=bundle.name):
                self.reject_info(bundle, "CFBundleDisplayName", CFBundleDisplayName="TWO")
                self.reject_info(bundle, "MinimumOSVersion", MinimumOSVersion="18.0")

    def test_versions_must_match_and_be_nonempty(self):
        for key in ("CFBundleShortVersionString", "CFBundleVersion"):
            with self.subTest(key=key):
                self.reject_info(self.widget, key, **{key: "3"})
                original = (self.app / "Info.plist").read_bytes()
                write_info(self.app, **{key: " "})
                self.reject_info(self.widget, key, **{key: " "})
                (self.app / "Info.plist").write_bytes(original)

    def test_reject_matching_but_stale_build(self):
        for bundle in (self.app, self.widget):
            write_info(bundle, CFBundleVersion="1")
        self.check_cli("expected CFBundleVersion 20")

    def test_reject_mismatched_archive_metadata(self):
        write_info(self.archive, ApplicationProperties={"ApplicationPath": "Applications/TWO.app",
                                                        "CFBundleVersion": "1"})
        self.check_cli("expected CFBundleVersion 20")

    def test_resources(self):
        for name in ("Assets.car", "PrivacyInfo.xcprivacy"):
            with self.subTest(resource=name):
                path = self.app / name
                original = path.read_bytes()
                path.unlink()
                self.check_cli(name)
                path.touch()
                self.check_cli(name)
                path.write_bytes(original)

    def test_test_settings_are_rejected_without_logging_values(self):
        self.reject_info(self.app, "test settings", TWO_STAGE_APPROVAL="sensitive-placeholder")
        self.reject_info(self.widget, "test settings", Settings=[{"STAGING_ACCESS_ID": "sensitive-placeholder"}])
        self.reject_info(self.archive, "test settings", Debug="$(TWO_STAGE_RUN)")
        self.reject_info(self.app, "test settings", Debug="approved-isolated-db-bucket-mail:sensitive-placeholder")

    def test_scheme_missing_or_colliding_with_production(self):
        self.reject_info(self.widget, "only two-staging", CFBundleURLTypes=[{"CFBundleURLSchemes": ["two"]}])
        for schemes in ([], ["two"], ["two-staging", "TWO"], ["two-staging", "other"],
                        ["two-staging", "two-staging"], "two-staging"):
            with self.subTest(schemes=schemes):
                write_info(self.app, CFBundleURLTypes=[{"CFBundleURLSchemes": schemes}])
                self.check_cli("TWO.app:")

    def test_invalid_or_missing_widget(self):
        write_info(self.widget, NSExtension={})
        self.check_cli("WidgetKit")
        (self.widget / "Info.plist").write_bytes(b"corrupt")
        self.check_cli("invalid plist")
        (self.widget / "Info.plist").unlink()
        self.check_cli("TwoWidgets.appex")

    def test_signed_products(self):
        for bundle in (self.app, self.widget):
            for marker in ("embedded.mobileprovision", "_CodeSignature"):
                with self.subTest(bundle=bundle.name, marker=marker):
                    (bundle / marker).touch()
                    self.check_cli(marker)
                    (bundle / marker).unlink()

    def test_invalid_executables(self):
        for data, error in [(executable(platform=7), "iOS device"),
                            (executable(minimum=16), "deployment target"),
                            (executable(cpu=0x01000007), "arm64"),
                            (executable(signed=True), "LC_CODE_SIGNATURE"),
                            (executable()[:40], "truncated"),
                            (b"", "truncated")]:
            with self.subTest(error=error):
                (self.widget / "TwoWidgets").write_bytes(data)
                self.check_cli(error)
        (self.app / "TWO").unlink()
        self.check_cli("missing or truncated executable")


class StagingSource(unittest.TestCase):
    def test_extra_group_rejected_in_either_target(self):
        check_source = runpy.run_path(str(TOOLS / "verify-staging-archive.py"))["check_source"]
        with tempfile.TemporaryDirectory() as folder:
            ios = Path(folder)
            paths = [ios / directory / "Staging.entitlements" for directory in ("TWO/Resources", "Widgets")]
            groups = ["group.ru.only-two.app.staging"]
            key = "com.apple.security.application-groups"
            for path in paths:
                path.parent.mkdir(parents=True)
                path.write_bytes(plistlib.dumps({key: groups}))
            check_source(ios)
            for path in paths:
                with self.subTest(directory=path.parent.name):
                    path.write_bytes(plistlib.dumps({key: groups + ["group.ru.only-two.app"]}))
                    with self.assertRaisesRegex(ValueError, "App Group"):
                        check_source(ios)
                    path.write_bytes(plistlib.dumps({key: groups}))


if __name__ == "__main__":
    unittest.main()
