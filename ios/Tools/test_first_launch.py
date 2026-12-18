"""Exercise the offline XCUITest evidence filter with synthetic files."""
import base64
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("verify-first-launch.py")
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
                       "+A8AAQUBAScY42YAAAAASUVORK5CYII=")
PASS = dict(passedTests=1, skippedTests=0, failedTests=0, expectedFailures=0,
            totalTestCount=1, result="Passed", testFailures=[])


class FirstLaunch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.summary, self.attachments, self.out = root / "summary", root / "attachments", root / "out"
        self.attachments.mkdir()
        self.manifest = self.attachments / "manifest.json"
        self.items = [
            dict(suggestedHumanReadableName="TWOStageLoginCold.png_1_F4A.png", exportedFileName="A.png"),
            dict(suggestedHumanReadableName="Frame - TWOStageLoginRepeat.png", exportedFileName="B.png"),
            dict(suggestedHumanReadableName="TWOStageRegister.png", exportedFileName="R.png"),
            dict(suggestedHumanReadableName="private-placeholder", exportedFileName="C.png"),
        ]
        for item in self.items:
            (self.attachments / item["exportedFileName"]).write_bytes(PNG)
        self.write_manifest()

    def write_manifest(self, test="StagingLaunchTests/testFirstLaunchTwice()"):
        self.manifest.write_text(json.dumps([{"testIdentifier": test, "attachments": self.items}]))

    def check_cli(self, summary=PASS, ok=True, warnings=0):
        self.summary.write_text(summary if isinstance(summary, str) else json.dumps(summary))
        proc = subprocess.run([sys.executable, SCRIPT, self.summary, self.attachments, self.out],
                              text=True, capture_output=True)
        self.assertNotIn(str(self.out.parent), proc.stdout + proc.stderr)
        self.assertNotIn("private-placeholder", proc.stdout + proc.stderr)
        self.assertEqual(proc.returncode, 0 if ok else 1, proc.stderr)
        self.assertEqual(proc.stderr.count("::warning::"), warnings)
        self.assertEqual((self.out / "staging-launch.txt").is_file(), ok)
        if not ok:
            self.assertEqual(list(self.out.iterdir()), [])

    def test_only_an_ax_timeout_before_any_case_can_restart_the_runner(self):
        check = runpy.run_path(str(SCRIPT))["ax_startup_failure"]
        handshake = ("Failed to initialize for UI testing: Error Domain=XCTDaemonErrorDomain Code=18 "
                     '"Timed out waiting for AX loaded notification"')
        self.assertTrue(check(handshake))
        for log in ("", "Timed out waiting for AX loaded notification", handshake.replace("18", "17"),
                    "Test Case 'First' started.\n" + handshake, "TWO_STAGE Cold launching\n" + handshake,
                    "error: -[TWOUITests.StagingLaunchTests testFirstLaunchTwice]\n" + handshake):
            self.assertFalse(check(log))

    def test_xctfuture_accessibility_boot_timeout(self):
        check = runpy.run_path(str(SCRIPT))["ax_startup_failure"]
        error = ('[Default] Failed to initialize for UI testing: Error Domain=com.apple.dt.XCTest.XCTFuture '
                 'Code=1000 "Timed out while loading Accessibility." UserInfo={...}')
        self.assertTrue(check("Starting runner\n" + error + "\nTesting failed"))
        for log in (error.replace("1000", "1001"), error.replace("Accessibility", "app"),
                    error.replace("Code=1000 ", "Code=1000\n"),
                    error + "\nTWO_STAGE Cold launching", "Test case 'First' started\n" + error,
                    "XCTAssertEqual failed\n" + error, error + "\nExecuted 1 test"):
            self.assertFalse(check(log))

    def test_only_named_pngs(self):
        self.out.mkdir()
        (self.out / "staging-gate.png").write_bytes(PNG)
        self.check_cli()
        self.assertEqual(sorted(p.name for p in self.out.iterdir()),
                         ["staging-launch.txt", "staging-login.png", "staging-register.png", "staging-repeat.png"])
        self.assertIn("navigation to registration", (self.out / "staging-launch.txt").read_text())
        for name in ("staging-login.png", "staging-register.png", "staging-repeat.png"):
            self.assertEqual((self.out / name).read_bytes(), PNG)

    def test_reject_invalid_summary_and_remove_stale_results(self):
        self.check_cli()
        for changes in (dict(passedTests=0), dict(passedTests=2), dict(passedTests=True),
                        dict(failedTests=1), dict(skippedTests=1), dict(expectedFailures=1),
                        dict(totalTestCount=0), dict(totalTests=2), dict(result="Failed"),
                        dict(testFailures=["private-placeholder"])):
            with self.subTest(changes=changes):
                self.check_cli(dict(PASS, **changes), ok=False)
        for summary in ({}, [], "private-placeholder", {"passedTests": 1}):
            self.check_cli(summary, ok=False)

    def test_no_manifest_or_wrong_test(self):
        self.write_manifest("OtherTests/testFirstLaunchTwice()")
        self.check_cli(warnings=3)
        self.manifest.write_text(json.dumps([{"attachments": self.items}]))
        self.check_cli(warnings=3)
        self.manifest.write_text("private-placeholder")
        self.check_cli(warnings=3)
        self.manifest.unlink()
        self.check_cli(dict(passedTests=1, failedTests=0, skippedTests=0), warnings=3)
        self.assertEqual([p.name for p in self.out.iterdir()], ["staging-launch.txt"])

    def test_old_screenshots_cannot_be_used_as_auth_evidence(self):
        self.items[0]["suggestedHumanReadableName"] = "TWOStageCold.png"
        self.items[1]["suggestedHumanReadableName"] = "TWOStageRepeat.png"
        self.items[2]["isAssociatedWithFailure"] = True
        self.write_manifest()
        self.check_cli(warnings=3)
        self.assertEqual([p.name for p in self.out.iterdir()], ["staging-launch.txt"])

    def test_duplicate_and_invalid_images(self):
        self.items.append(dict(self.items[0]))
        self.write_manifest()
        (self.attachments / "B.png").write_bytes(b"private-placeholder")
        self.check_cli(warnings=2)
        self.assertEqual(sorted(p.name for p in self.out.iterdir()), ["staging-launch.txt", "staging-register.png"])

    def test_ambiguous_names_and_reused_exports(self):
        self.items[1]["exportedFileName"] = "A.png"
        self.write_manifest()
        self.check_cli(warnings=2)
        self.items[1].update(exportedFileName="B.png", suggestedHumanReadableName="TWOStageLoginRepeatOther.png")
        self.items[0].update(suggestedHumanReadableName="TWOStageLoginCold-TWOStageRegister.png")
        self.write_manifest()
        self.check_cli(warnings=2)

    def test_escaping_paths_symlinks_and_failed_attachments(self):
        outside = self.attachments.parent / "private-placeholder.png"
        outside.write_bytes(PNG)
        (self.attachments / "link.png").symlink_to(outside)
        for path in ("../" + outside.name, str(outside), "link.png", "missing.png"):
            self.items[0]["exportedFileName"] = path
            self.write_manifest()
            self.check_cli(warnings=1)
            self.assertFalse((self.out / "staging-login.png").exists())
        self.items[0].update(exportedFileName="A.png", isAssociatedWithFailure=True)
        self.write_manifest()
        self.check_cli(warnings=1)


if __name__ == "__main__":
    unittest.main()
