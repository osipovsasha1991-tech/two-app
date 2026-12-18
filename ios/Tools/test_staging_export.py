"""Synthetic tests. No Xcode, real profiles, signing identities or network needed."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
import io
import os
from pathlib import Path
import plistlib
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


TOOLS = Path(__file__).resolve().parent
main = runpy.run_path(str(TOOLS / "staging-export.py"))["main"]
INPUTS = {
    "TWO_TEAM_ID": "ABCDE12345",
    "TWO_DISTRIBUTION_SHA1": "A1" * 20,
    "TWO_APP_PROFILE": "Example Staging (App)",
    "TWO_WIDGET_PROFILE": "Example Staging (Widget)",
}


def invoke(args, **changes):
    log = io.StringIO()
    env = dict(INPUTS, XCODE_XCCONFIG_FILE="untrusted", **changes)
    with patch.dict(os.environ, env, clear=True), redirect_stdout(log), redirect_stderr(log):
        # Even a regression in the execution guard must not run Xcode on a developer Mac.
        with patch.object(subprocess, "Popen") as process:
            status = main(args)
            process.assert_not_called()
    return status, log.getvalue()


class Plan(unittest.TestCase):
    def test_exact_opt_in_and_no_side_effects(self):
        with patch.object(Path, "open") as files, patch.object(subprocess, "run") as process, \
                patch.object(tempfile, "mkdtemp") as dirs, patch.object(sys, "platform", "darwin"):
            status, log = invoke([])
            self.assertEqual(status, 0)
            self.assertIn("Plan only", log)
            for value in INPUTS.values():
                self.assertNotIn(value, log)
            for args in (["--ex"], ["--execute", INPUTS["TWO_TEAM_ID"]]):
                status, log = invoke(args)
                self.assertEqual(status, 2)
                self.assertNotIn(INPUTS["TWO_TEAM_ID"], log)
            files.assert_not_called()
            process.assert_not_called()
            dirs.assert_not_called()

    def test_missing_names_only(self):
        self.assertEqual(invoke([], TWO_TEAM_ID="", TWO_WIDGET_PROFILE=""),
                         (2, "Missing: TWO_TEAM_ID TWO_WIDGET_PROFILE\n"))

    def test_reject_invalid_selectors_before_any_build(self):
        for key, value in (("TWO_TEAM_ID", "abcde12345"), ("TWO_DISTRIBUTION_SHA1", "1234"),
                           ("TWO_APP_PROFILE", "App\nCODE_SIGN_STYLE=Automatic"),
                           ("TWO_WIDGET_PROFILE", "$(inherited)"), ("TWO_APP_PROFILE", "app//other"),
                           ("TWO_WIDGET_PROFILE", "widget "), ("TWO_APP_PROFILE", "A" * 129),
                           ("TWO_WIDGET_PROFILE", INPUTS["TWO_APP_PROFILE"].lower())):
            with self.subTest(key=key, value=value):
                status, log = invoke(["--execute"], **{key: value})
                self.assertEqual(status, 2)
                self.assertIn(key, log)
                self.assertNotIn(value, log)

    def test_mac_only(self):
        with patch.object(sys, "platform", "linux"):
            self.assertEqual(invoke(["--execute"])[0], 2)


class SyntheticExport(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir=TOOLS)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for directory in ("TWO/Resources", "Widgets"):
            path = self.root / directory / "Staging.entitlements"
            path.parent.mkdir(parents=True)
            path.write_bytes(plistlib.dumps({"com.apple.security.application-groups": [
                "group.ru.only-two.app.staging"]}))
        self.widget_id = "ru.only-two.app.staging.widgets"
        self.exports = ["App.ipa"]
        mocks = ExitStack()
        self.addCleanup(mocks.close)
        mocks.enter_context(patch.dict(main.__globals__, TEMP_ROOT=self.root, __file__=self.root / "Tools/script.py"))
        mocks.enter_context(patch.object(sys, "platform", "darwin"))
        self.process = mocks.enter_context(patch.object(subprocess, "run", side_effect=self.fake_xcodebuild))

    def fake_xcodebuild(self, args, **kwargs):
        def arg(flag):
            return args[args.index(flag) + 1]

        if args[1] == "archive":
            self.config = arg("-xcconfig").read_text()
            app = arg("-archivePath") / "Products/Applications/TWO.app"
            for bundle, identifier in ((app, "ru.only-two.app.staging"), (app / "PlugIns/TwoWidgets.appex", self.widget_id)):
                bundle.mkdir(parents=True)
                (bundle / "Info.plist").write_bytes(plistlib.dumps({"CFBundleIdentifier": identifier}))
                (bundle / "embedded.mobileprovision").write_bytes(b"fixture")
        else:
            self.options = plistlib.loads(arg("-exportOptionsPlist").read_bytes())
            output = arg("-exportPath")
            output.mkdir()
            for name in self.exports:
                (output / name).write_bytes(b"synthetic IPA")

    def test_manual_archive_and_export(self):
        status, log = invoke(["--execute"])
        self.assertEqual(status, 0, log)
        result = Path(log.strip())
        self.assertEqual(result.read_bytes(), b"synthetic IPA")
        self.assertEqual(result.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(result.stat().st_mode & 0o777, 0o600)
        self.assertFalse(list(self.root.glob("TWO-build-*")))
        archive, export = self.process.call_args_list
        self.assertEqual(archive.args[0][:10], [
            "/usr/bin/xcodebuild", "archive", "-project", self.root / "TWO.xcodeproj",
            "-scheme", "TWO-Staging", "-configuration", "Staging", "-destination", "generic/platform=iOS",
        ])
        self.assertEqual(export.args[0][1], "-exportArchive")
        for call in (archive, export):
            self.assertNotIn("-allowProvisioningUpdates", call.args[0])
            self.assertNotIn("XCODE_XCCONFIG_FILE", call.kwargs["env"])
            self.assertTrue(call.kwargs["check"])
            for stream in ("stdin", "stdout", "stderr"):
                self.assertEqual(call.kwargs[stream], subprocess.DEVNULL)
            for value in INPUTS.values():
                self.assertNotIn(value, str(call) + log)
        self.assertIn("CODE_SIGN_STYLE = Manual", self.config)
        self.assertIn("DEVELOPMENT_TEAM = " + INPUTS["TWO_TEAM_ID"], self.config)
        self.assertIn("CODE_SIGN_IDENTITY = " + INPUTS["TWO_DISTRIBUTION_SHA1"], self.config)
        self.assertNotIn("PROVISIONING_PROFILE_SPECIFIER =", self.config)
        for key in ("TWO_APP_PROFILE", "TWO_WIDGET_PROFILE"):
            self.assertIn(f"{key} = {INPUTS[key]}", self.config)
        self.assertEqual(self.options, {
            "method": "app-store-connect", "destination": "export", "signingStyle": "manual",
            "teamID": INPUTS["TWO_TEAM_ID"], "signingCertificate": INPUTS["TWO_DISTRIBUTION_SHA1"],
            "manageAppVersionAndBuildNumber": False, "uploadSymbols": False,
            "provisioningProfiles": {"ru.only-two.app.staging": INPUTS["TWO_APP_PROFILE"],
                                     "ru.only-two.app.staging.widgets": INPUTS["TWO_WIDGET_PROFILE"]},
        })

    def test_wrong_group_blocks_archive(self):
        (self.root / "Widgets/Staging.entitlements").write_bytes(plistlib.dumps({
            "com.apple.security.application-groups": ["group.ru.only-two.app.staging", "group.ru.only-two.app"]}))
        self.assertEqual(invoke(["--execute"])[0], 1)
        self.process.assert_not_called()

    def test_wrong_widget_id_blocks_export(self):
        self.widget_id = "ru.only-two.app.widgets"
        self.assertEqual(invoke(["--execute"])[0], 1)
        self.process.assert_called_once()

    def test_missing_or_ambiguous_export(self):
        for self.exports in ([], ["One.ipa", "Two.ipa"]):
            self.assertEqual(invoke(["--execute"])[0], 1)
            self.assertFalse(list(self.root.glob("TWO-*")))

    def test_private_build_failure(self):
        self.process.side_effect = subprocess.CalledProcessError(65, list(INPUTS.values()))
        status, log = invoke(["--execute"])
        self.assertEqual(status, 1)
        self.process.assert_called_once()
        self.assertNotIn("Traceback", log)
        for value in INPUTS.values():
            self.assertNotIn(value, log)
        self.assertFalse(list(self.root.glob("TWO-*")))


if __name__ == "__main__":
    unittest.main()
