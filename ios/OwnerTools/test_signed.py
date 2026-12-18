"""Run python3 -B test_signed.py. All credentials, archives and macOS tools are synthetic."""
from contextlib import redirect_stderr
from datetime import datetime
import hashlib
import io
import os
from pathlib import Path
import plistlib
import runpy
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile


HERE = Path(__file__).resolve().parent
MODULE = runpy.run_path(str(HERE / "verify-signed.py"))
audit, check, unpack = (MODULE[k] for k in ("audit", "check_bundle", "unpack"))
Rejected = MODULE["Rejected"]
TEAM, PREFIX = "TEAM123456", "OLD1234567"  # Legacy App ID prefix intentionally differs.
LEAF = b"synthetic distribution certificate"
SHA = hashlib.sha1(LEAF).hexdigest()
APP = "Payload/TWO.app"
WIDGET = APP + "/PlugIns/TwoWidgets.appex"
BUNDLES = {APP: "ru.only-two.app.staging", WIDGET: "ru.only-two.app.staging.widgets"}
GROUP = "com.apple.security.application-groups"


def sample(path=APP):
    info = {"CFBundleIdentifier": BUNDLES[path], "CFBundleVersion": "1",
            "CFBundleShortVersionString": "1.0.0", "CFBundleExecutable": Path(path).stem}
    if path == WIDGET:
        info["NSExtension"] = {"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}
    signed = {"application-identifier": PREFIX + "." + BUNDLES[path],
              "com.apple.developer.team-identifier": TEAM, GROUP: ["group.ru.only-two.app.staging"]}
    profile = {"Entitlements": dict(signed, **{"beta-reports-active": True, "get-task-allow": False}),
               "ApplicationIdentifierPrefix": [PREFIX], "TeamIdentifier": [TEAM], "Platform": ["iOS"],
               "DeveloperCertificates": [LEAF], "CreationDate": datetime(2020, 1, 1),
               "ExpirationDate": datetime(2099, 1, 1)}
    return info, signed, profile


class Products(unittest.TestCase):
    def test_bad_values(self):
        for index, key, value in [
            (0, "CFBundleIdentifier", "ru.only-two.app"), (0, "CFBundleVersion", "2"),
            (0, "CFBundleShortVersionString", "1.0.1"), (1, "application-identifier", TEAM + "." + BUNDLES[APP]),
            (1, "com.apple.developer.team-identifier", PREFIX), (2, "TeamIdentifier", [PREFIX]),
            (2, "ApplicationIdentifierPrefix", [TEAM]), (2, "DeveloperCertificates", [b"other"]),
            (2, "ProvisionedDevices", []), (2, "ProvisionsAllDevices", True), (2, "Platform", ["macOS"]),
            (2, "CreationDate", datetime(2030, 1, 1)), (2, "ExpirationDate", datetime(2025, 1, 1)),
            (3, "beta-reports-active", False),
        ] + [(i, k, v) for i in (1, 3) for k, v in [
            (GROUP, ["group.ru.only-two.app.staging", "extra"]), ("aps-environment", "production"),
            ("com.apple.developer.associated-domains", []), ("get-task-allow", True),
        ]]:
            with self.subTest(index=index, key=key):
                data = sample()
                (data[2]["Entitlements"] if index == 3 else data[index])[key] = value
                with self.assertRaises(Rejected):
                    check(BUNDLES[APP], *data, TEAM, LEAF, datetime(2025, 1, 1))


class IPA(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.ipa = self.root / "synthetic.ipa"
        self.signer = b"subject=\n    CN=Apple iPhone OS Provisioning Profile Signing\n"
        with zipfile.ZipFile(self.ipa, "w") as archive:
            for path in BUNDLES:
                archive.writestr(path + "/Info.plist", plistlib.dumps(sample(path)[0]))
                archive.writestr(path + "/" + Path(path).stem, struct.pack("<4I", 0xFEEDFACF, 0x0100000C, 0, 2))
                archive.writestr(path + "/embedded.mobileprovision", b"fixture")
        process = patch.object(subprocess, "run", side_effect=self.fake_tool)
        self.run_tool = process.start()
        self.addCleanup(process.stop)

    def fake_tool(self, args, **kwargs):
        cwd = kwargs["cwd"]
        data = b""
        _, signed, profile = sample(WIDGET if cwd.name == "TwoWidgets" else APP)
        if "find-certificate" in args:
            data = b"BEGIN CERTIFICATE"
        elif "--extract-certificates" in args:
            (cwd / "codesign0").write_bytes(LEAF)
        elif "--entitlements" in args:
            data = plistlib.dumps(signed)
        elif "cms" in args or "smime" in args:
            data = plistlib.dumps(profile)
            if "smime" in args:
                (cwd / "signer.pem").write_bytes(b"BEGIN CERTIFICATE")
        elif "x509" in args:
            data = self.signer
        return subprocess.CompletedProcess(args, 0, stdout=data)

    def test_both_legacy_prefix_products(self):
        audit(self.ipa, self.root, TEAM, SHA)
        commands = [call.args[0] for call in self.run_tool.call_args_list]
        for flag in ("--entitlements", "cms", "smime", "verify-cert", "--extract-certificates"):
            self.assertEqual(sum(flag in cmd for cmd in commands), 2)
        self.assertIn("--deep", commands[-1])
        for path, identifier in BUNDLES.items():
            command, = [c for c in commands if "--verify" in c and "--deep" not in c and c[-1] == self.root / path]
            for text in ("anchor apple generic", "Apple Distribution:", identifier, TEAM, "--strict"):
                self.assertIn(text, str(command))
        for call in self.run_tool.call_args_list:
            self.assertTrue(call.kwargs["check"])
            self.assertEqual(call.kwargs["stderr"], subprocess.DEVNULL)
            self.assertNotIn("TWO_TEAM_ID", call.kwargs["env"])
            if "verify-cert" in call.args[0]:
                self.assertIn("-L", call.args[0])

    def test_zip_hazards(self):
        for index, path in enumerate(("../outside", "/absolute", APP + "/../escape", APP + "/info.plist",
                                      APP + "/other.appex/file", "Other.app/file", APP + "/symlink")):
            with self.subTest(path=path):
                bad = self.root / f"{index}.ipa"
                bad.write_bytes(self.ipa.read_bytes())
                with zipfile.ZipFile(bad, "a") as archive:
                    info = zipfile.ZipInfo(path)
                    if path.endswith("symlink"):
                        info.external_attr = (stat.S_IFLNK | 0o777) << 16
                    archive.writestr(info, b"target")
                with self.assertRaises(Rejected):
                    unpack(bad, self.root / str(index))
        self.run_tool.assert_not_called()

    def test_chain_or_cms_failure_is_fatal(self):
        for flag in ("verify-cert", "smime"):
            def fail_tool(args, **kwargs):
                if flag in args:
                    raise subprocess.CalledProcessError(1, args)
                return self.fake_tool(args, **kwargs)
            with self.subTest(command=flag):
                self.run_tool.side_effect = fail_tool
                work = self.root / flag
                work.mkdir()
                with self.assertRaises(subprocess.CalledProcessError):
                    audit(self.ipa, work, TEAM, SHA)

    def test_unexpected_certificate(self):
        with self.assertRaisesRegex(Rejected, "distribution certificate"):
            audit(self.ipa, self.root, TEAM, "0" * 40)

    def test_cms_signer_must_be_provisioning_service(self):
        self.signer = b"subject=\n    CN=Apple Distribution: Example\n"
        with self.assertRaisesRegex(Rejected, "CMS signer"):
            audit(self.ipa, self.root, TEAM, SHA)

    def test_failed_signature_is_private_and_stops_before_decoding(self):
        self.run_tool.side_effect = [subprocess.CompletedProcess([], 0, b"BEGIN CERTIFICATE"),
                                     subprocess.CalledProcessError(1, [TEAM, SHA])]
        log = io.StringIO()
        folder = tempfile.TemporaryDirectory(dir=HERE)
        with patch.object(sys, "platform", "darwin"), patch.dict(os.environ, {
            "TWO_TEAM_ID": TEAM, "TWO_DISTRIBUTION_SHA1": SHA.upper()
        }, clear=True), patch.object(tempfile, "TemporaryDirectory", return_value=folder), redirect_stderr(log):
            self.assertEqual(MODULE["main"]([str(self.ipa)]), 1)
        self.assertEqual(self.run_tool.call_count, 2)
        self.assertFalse(Path(folder.name).exists())
        for token in (TEAM, SHA, str(self.ipa), "Traceback"):
            self.assertNotIn(token, log.getvalue())


if __name__ == "__main__":
    unittest.main()
