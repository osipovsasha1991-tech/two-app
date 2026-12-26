"""Offline checks with synthetic identities, temporary homes and no child processes."""
import base64
import contextlib
from datetime import datetime
import hashlib
import io
import os
from pathlib import Path
import plistlib
import runpy
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

HERE = Path(__file__).resolve().parent
G = runpy.run_path(str(HERE / "lab-release.py"))["main"].__globals__
APP, WIDGET = G["APP"], G["WIDGET"]
TEAM, LEAF, REV = "BETA123456", b"synthetic leaf", "781f2fc9c7837da2e5ebb1af4cdfaafb11ed2a15"
FINGERPRINT = hashlib.sha1(LEAF).hexdigest()
PRINCIPAL = "osipovsasha1991-tech"
VALUES = dict.fromkeys(G["REQUIRED"], "synthetic-placeholder")
VALUES.update(TWO_TEAM_ID=TEAM, IOS_ASC_KEY_ID="SAMPLE1234", IOS_ASC_ISSUER_ID="12345678-0000-0000-0000-000000000001",
              IOS_ASC_KEY_BASE64=base64.b64encode(b"fake auth").decode())
ENV = dict(VALUES, GITHUB_ACTIONS="true", GITHUB_REPOSITORY=PRINCIPAL + "/two-app",
           GITHUB_ACTOR=PRINCIPAL, GITHUB_TRIGGERING_ACTOR=PRINCIPAL, GITHUB_REPOSITORY_OWNER=PRINCIPAL,
           GITHUB_REF="refs/heads/codex/two-ios-1-0", GITHUB_EVENT_NAME="push", GITHUB_RUN_ATTEMPT="1",
           RUNNER_ENVIRONMENT="github-hosted", APPROVED_SOURCE=REV, GITHUB_WORKSPACE="/synthetic")


def profile(identifier):
    rights = {"application-identifier": TEAM + "." + identifier, "com.apple.developer.team-identifier": TEAM,
              "com.apple.security.application-groups": ["group." + APP],
              "get-task-allow": False, "beta-reports-active": True}
    return {"ApplicationIdentifierPrefix": [TEAM], "DeveloperCertificates": [LEAF], "TeamIdentifier": [TEAM],
            "Platform": ["iOS"], "Entitlements": rights, "CreationDate": datetime(2000, 1, 1),
            "ExpirationDate": datetime(2099, 1, 1), "Name": "TWO " + ("App" if identifier == APP else "Widget"),
            "UUID": "00000000-0000-0000-0000-00000000000" + ("1" if identifier == APP else "2")}


class BetaTests(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.tmp = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.home = self.tmp / "home"
        self.home.mkdir()
        stack.enter_context(patch.dict(os.environ, {"HOME": str(self.home), "USER": "test", "PATH": "/usr/bin"}, clear=True))
        stack.enter_context(patch.object(subprocess, "Popen", side_effect=AssertionError("unexpected child")))
        stack.enter_context(patch.dict(G, PHASE="initial checks"))
        self.work = self.tmp / "work"
        self.work.mkdir()
        self.root = self.tmp / "source"
        ios = self.root / "ios"
        (ios / "Tools").mkdir(parents=True)
        for directory in ("TWO/Resources", "Widgets"):
            (ios / directory).mkdir(parents=True)
            (ios / directory / "Lab.entitlements").write_bytes(
                plistlib.dumps({"com.apple.security.application-groups": ["group." + APP]}))
        exporter = HERE.parent / "Tools/staging-export.py"
        if not exporter.exists():  # Sparse tools checkout alongside the full approved source.
            exporter = HERE.parents[2] / "source/ios/Tools/staging-export.py"
        self.exporter = ios / "Tools/staging-export.py"
        self.exporter.write_bytes(exporter.read_bytes())
        self.data = {k: profile(k) for k in (APP, WIDGET)}
        self.events = []
        self.failure = None

    def test_guard(self):
        with patch.object(sys, "platform", "darwin"):
            G["guard"](ENV)
            for key in ("GITHUB_ACTIONS", "GITHUB_REPOSITORY", "GITHUB_REF", "GITHUB_ACTOR", "GITHUB_TRIGGERING_ACTOR",
                        "GITHUB_REPOSITORY_OWNER", "GITHUB_RUN_ATTEMPT", "GITHUB_EVENT_NAME", "RUNNER_ENVIRONMENT",
                        "APPROVED_SOURCE", "TWO_TEAM_ID", "IOS_ASC_KEY_ID", "IOS_ASC_ISSUER_ID", "IOS_DIST_P12_PASSWORD"):
                with self.subTest(key=key), self.assertRaises(ValueError):
                    G["guard"](dict(ENV, **{key: "x"}))
            with self.assertRaises(ValueError):
                G["guard"](dict(ENV, RUNNER_DEBUG="1"))
            with patch.dict(G, SOURCE="a" * 40), self.assertRaises(ValueError):
                G["guard"](dict(ENV, APPROVED_SOURCE="a" * 40))
        with patch.object(sys, "platform", "linux"), self.assertRaises(ValueError):
            G["guard"](ENV)

    def test_only_explicit_flag_and_no_secret_output(self):
        out = io.StringIO()
        observed = []

        def fail(root, work, values):
            observed.append((root, values, set(os.environ).intersection(VALUES)))
            raise RuntimeError("child error " + str(values))

        with contextlib.redirect_stderr(out), contextlib.redirect_stdout(out), patch.dict(os.environ, ENV), \
                patch.object(sys, "platform", "darwin"), patch.object(os, "umask"), \
                patch.object(tempfile, "TemporaryDirectory", return_value=contextlib.nullcontext(str(self.work))), \
                patch.dict(G, release=fail):
            for args in ([], ["--internal-only"], ["--private-beta", "--submit"], ["--upload-app"]):
                self.assertEqual(G["main"](args), 2)
            with patch.dict(os.environ, IOS_ASC_KEY_ID=""):
                self.assertEqual(G["main"](["--private-beta"]), 2)
            self.assertEqual(G["main"](["--private-beta"]), 1)
        self.assertEqual(observed, [(Path("/synthetic/source"), VALUES, set())])
        self.assertIn("Stopped during", out.getvalue())
        for value in VALUES.values():
            self.assertNotIn(value, out.getvalue())

    def test_entitlement_policy(self):
        for key in ("aps-environment", "com.apple.developer.aps-environment", "com.apple.developer.associated-domains",
                    "get-task-allow", "com.apple.security.get-task-allow", "com.apple.security.cs.debugger",
                    "application-identifier", "com.apple.developer.team-identifier", "com.apple.security.application-groups"):
            for where in ("profile", "signed"):
                p = profile(APP)
                signed = p["Entitlements"].copy()
                (p["Entitlements"] if where == "profile" else signed)[key] = True
                with self.subTest(key=key, where=where), self.assertRaises(ValueError):
                    G["check_profile"](APP, signed, p, TEAM, LEAF, datetime(2026, 1, 1))

    @contextlib.contextmanager
    def imported(self, folder, values):
        self.events.append("keychain")
        try:
            yield FINGERPRINT
        finally:
            self.events.append("removed")

    def archive(self, args):
        config = (self.work / "Signing.xcconfig").read_text()
        self.assertIn("CODE_SIGN_STYLE = Manual\n", config)
        self.assertIn("DEVELOPMENT_TEAM = " + TEAM + "\n", config)
        self.assertIn("CODE_SIGN_IDENTITY = " + FINGERPRINT.upper(), config)
        self.assertIn("TWO_LAB_APP_PROFILE = TWO App\n", config)
        self.assertIn("TWO_LAB_WIDGET_PROFILE = TWO Widget\n", config)
        self.assertEqual(len(list(self.home.rglob("*.mobileprovision"))), 2)
        for flag, value in (("-scheme", "TWO-Lab"), ("-configuration", "Lab"),
                            ("-destination", "generic/platform=iOS")):
            self.assertEqual(args.count(flag), 1)
            self.assertEqual(args[args.index(flag) + 1], value)
        self.assertIn("-disableAutomaticPackageResolution", args)
        self.assertIn("-skipPackageUpdates", args)
        self.assertNotIn("-allowProvisioningUpdates", args)
        app = args[args.index("-archivePath") + 1] / "Products/Applications/TWO.app"
        self.bundles = [(app, APP), (app / "PlugIns/TwoWidgets.appex", WIDGET)]
        for bundle, identifier in self.bundles:
            bundle.mkdir(parents=True)
            info = {"CFBundleIdentifier": identifier, "CFBundleVersion": "1", "CFBundleShortVersionString": "2.0.0",
                    "CFBundleExecutable": bundle.stem}
            info["CFBundleDisplayName"] = "TWO Lab"
            if identifier == WIDGET:
                info["NSExtension"] = {"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}
            else:
                info["TWOServiceHost"] = "stage.only-two.ru" if self.failure == "archive host" else "only-two.ru"
                info["BGTaskSchedulerPermittedIdentifiers"] = [APP + ".calendar"]
                info["CFBundleURLTypes"] = [{"CFBundleURLName": APP, "CFBundleURLSchemes": ["two-lab"]}]
            (bundle / "Info.plist").write_bytes(plistlib.dumps(info))
            (bundle / bundle.stem).write_bytes(struct.pack("<4I", 0xFEEDFACF, 0x0100000C, 0, 2))
            (bundle / "embedded.mobileprovision").write_bytes(self.blobs[identifier])

    def export(self, args):
        path = args[args.index("-exportOptionsPlist") + 1]
        opts = plistlib.loads(path.read_bytes())
        self.assertIs(opts["testFlightInternalTestingOnly"], False)
        self.assertEqual((opts["method"], opts["destination"]), ("app-store-connect", "export"))
        self.assertEqual(opts["provisioningProfiles"], {APP: "TWO App", WIDGET: "TWO Widget"})
        self.assertEqual(opts["signingCertificate"], FINGERPRINT.upper())
        self.assertEqual(opts["teamID"], TEAM)
        self.assertEqual(opts["signingStyle"], "manual")
        self.assertIs(opts["manageAppVersionAndBuildNumber"], False)
        self.assertIs(opts["uploadSymbols"], False)
        self.assertNotIn("-allowProvisioningUpdates", args)
        if self.failure == "options":
            path.write_bytes(plistlib.dumps(dict(opts, testFlightInternalTestingOnly=True)))
        directory = args[args.index("-exportPath") + 1]
        directory.mkdir()
        with zipfile.ZipFile(directory / "TWO.ipa", "w") as archive:
            for bundle, identifier in self.bundles:
                info = plistlib.loads((bundle / "Info.plist").read_bytes())
                if self.failure == identifier:
                    info["CFBundleVersion"] = "99"
                if self.failure == "widget type" and identifier == WIDGET:
                    info["NSExtension"] = {}
                if self.failure == "IPA host" and identifier == APP:
                    if self.ipa_host is None:
                        del info["TWOServiceHost"]
                    else:
                        info["TWOServiceHost"] = self.ipa_host
                if self.failure == "IPA name" and identifier == APP:
                    info["CFBundleDisplayName"] = "TWO Stage"
                base = "Payload/" + bundle.relative_to(self.bundles[0][0].parent).as_posix()
                archive.writestr(base + "/Info.plist", plistlib.dumps(info))
                archive.writestr(base + "/" + bundle.stem, (bundle / bundle.stem).read_bytes())
                data = self.blobs[identifier]
                if self.failure == "embedded" and identifier == WIDGET:
                    data += b" "
                archive.writestr(base + "/embedded.mobileprovision", data)

    def command(self, args, *, cwd, env, **kw):
        self.assertTrue(kw["check"])
        self.assertIs(kw["stdin"], subprocess.DEVNULL)
        self.assertIn(kw["stdout"], (subprocess.PIPE, subprocess.DEVNULL))
        self.assertFalse(set(env).intersection(VALUES))
        op = args[1]
        self.events.append(op)
        result = b""
        if op == "rev-parse":
            result = b"wrong" if self.failure == "source" else REV.encode()
        elif op == "status":
            result = b"dirty" if self.failure == "dirty" else b""
        elif op == "-help":
            result = b"testFlightInternalTestingOnly"
        elif op == "archive":
            self.archive(args)
        elif op == "-exportArchive":
            self.export(args)
        elif op == "find-certificate":
            result = b"BEGIN CERTIFICATE"
        elif op == "cms":
            self.assertEqual(env["HOME"], str(self.home))
            result = args[-1].read_bytes()
        elif op == "smime":
            self.assertEqual(args[0], G["OPENSSL"])
            self.assertIn("-no-CAstore", args)
            self.assertIn("-CAfile", args)
            self.assertIn("-CApath", args)
            args[args.index("-signer") + 1].write_bytes(b"BEGIN CERTIFICATE")
            result = args[args.index("-in") + 1].read_bytes()
        elif op == "x509":
            self.assertEqual(args[0], G["OPENSSL"])
            result = b"CN = untrusted" if self.failure == "signer" else b"CN = Apple Provisioning Profile Signing"
        elif op == "-d":
            if "--extract-certificates" in args:
                (cwd / "codesign0").write_bytes(LEAF)
            else:
                result = plistlib.dumps(self.data[WIDGET if cwd.name == "TwoWidgets" else APP]["Entitlements"])
        elif op == "verify-cert":
            self.assertIn("-L", args)
        elif op == "--verify":
            self.assertIn("--strict", args)
            if "--deep" in args:
                self.events.append("deep")
        elif op == "altool":
            self.assertIn(args[2], ("--validate-app", "--upload-app"))
            self.assertEqual(args[0], "/usr/bin/xcrun")
            self.events.append(args[2])
            self.assertEqual(list(self.home.rglob("*.mobileprovision")), [])
            self.assertEqual((Path(env["API_PRIVATE_KEYS_DIR"]) / "AuthKey_SAMPLE1234.p8").read_bytes(), b"fake auth")
            if self.failure == args[2]:
                raise subprocess.CalledProcessError(1, args)
            if self.failure == "tamper":
                args[args.index("-f") + 1].write_bytes(b"changed")
        else:
            self.fail("unexpected child command")
        return subprocess.CompletedProcess(args, 0, result)

    def simulate(self, failure=None):
        self.failure = failure
        self.blobs = {k: plistlib.dumps(p) for k, p in self.data.items()}
        pins = {k: hashlib.sha256(v).hexdigest() for k, v in self.blobs.items()}
        if failure == "pin":
            pins[APP] = "0" * 64
        values = dict(VALUES, IOS_APP_PROFILE_BASE64=base64.b64encode(self.blobs[APP]).decode(),
                      IOS_WIDGET_PROFILE_BASE64=base64.b64encode(self.blobs[WIDGET]).decode())
        with patch.dict(G, PROFILES=pins, imported=self.imported), patch.object(subprocess, "run", self.command), \
                contextlib.redirect_stdout(io.StringIO()):
            if failure is None:
                G["release"](self.root, self.work, values)
            else:
                # The isolated verifier defines its own exception class on each load.
                if failure == "signer":
                    rejected = self.assertRaisesRegex(Exception, "^CMS signer$")
                elif failure in ("--validate-app", "--upload-app"):
                    rejected = self.assertRaises(subprocess.CalledProcessError)
                elif failure == "invalid profile":
                    rejected = self.assertRaises((ValueError, FileExistsError))
                else:
                    rejected = self.assertRaises(ValueError)
                with rejected:
                    G["release"](self.root, self.work, values)
                self.assertEqual(self.events.count("--upload-app"), int(failure == "--upload-app"))
        self.assertFalse((self.work / "private_keys").exists())
        self.assertEqual(list(self.home.rglob("*.mobileprovision")), [])
        self.assertEqual(self.events.count("keychain"), self.events.count("removed"))

    def test_one_upload_after_independent_audit_and_cleanup(self):
        self.assertEqual((APP, WIDGET), ("ru.only-two.app.lab", "ru.only-two.app.lab.widgets"))
        self.simulate()
        self.assertEqual(self.events.count("smime"), 2)
        self.assertEqual(self.events.count("verify-cert"), 2)
        self.assertEqual(self.events.count("cms"), 4)
        self.assertEqual(self.events[-6:], ["deep", "removed", "altool", "--validate-app", "altool", "--upload-app"])

    def test_archive_must_use_live_host_before_export(self):
        self.simulate("archive host")
        self.assertIn("archive", self.events)
        self.assertNotIn("-exportArchive", self.events)
        self.assertNotIn("altool", self.events)

    def test_exported_app_must_retain_exact_live_host_and_name(self):
        for value in (None, "", "stage.only-two.ru", "only-two.ru.", "only-two.ru.example",
                      "https://only-two.ru", "only-two.ru:443", "$(TWO_SERVICE_HOST)", ["only-two.ru"]):
            with self.subTest(value=value):
                self.events.clear()
                self.work = Path(tempfile.mkdtemp(dir=self.tmp))
                self.ipa_host = value
                self.simulate("IPA host")
                self.assertIn("-exportArchive", self.events)
                self.assertIn("verify-cert", self.events)
                self.assertNotIn("altool", self.events)
        self.events.clear()
        self.work = Path(tempfile.mkdtemp(dir=self.tmp))
        self.simulate("IPA name")
        self.assertIn("verify-cert", self.events)
        self.assertNotIn("altool", self.events)

    def test_both_targets_retain_only_the_beta_app_group(self):
        for directory in ("TWO/Resources", "Widgets"):
            with self.subTest(directory=directory):
                self.events.clear()
                path = self.root / "ios" / directory / "Lab.entitlements"
                original = path.read_bytes()
                path.write_bytes(plistlib.dumps({"com.apple.security.application-groups": ["group.ru.only-two.app"]}))
                self.simulate("app group")
                self.assertNotIn("archive", self.events)
                self.assertNotIn("altool", self.events)
                path.write_bytes(original)

    def test_failures_stop_without_retry(self):
        for failure in ("source", "dirty", "pin", "options", APP, WIDGET, "widget type", "embedded", "signer",
                        "--validate-app", "tamper", "--upload-app"):
            with self.subTest(failure=failure):
                self.events.clear()
                self.work = Path(tempfile.mkdtemp(dir=self.tmp))
                self.simulate(failure)
                if failure in ("source", "dirty"):
                    self.assertNotIn("keychain", self.events)
                if failure in ("tamper", "--validate-app", "--upload-app"):
                    self.assertEqual(self.events.count("--validate-app"), 1)

    def test_invalid_profiles_block_archive(self):
        for changes in ({"Name": "two app"}, {"Name": "TWO App"}, {"Name": "TWO App\nBAD = 1"},
                        {"TeamIdentifier": ["OTHER"]}, {"ExpirationDate": datetime(2001, 1, 1)},
                        {"DeveloperCertificates": [b"wrong"]}, {"ProvisionedDevices": ["phone"]},
                        {"ProvisionsAllDevices": True}, {"UUID": profile(APP)["UUID"]}):
            with self.subTest(change=changes):
                self.events.clear()
                self.data[WIDGET] = dict(profile(WIDGET), **changes)
                self.simulate("invalid profile")
                self.assertNotIn("archive", self.events)

    def test_changed_exporter_never_executes(self):
        self.exporter.write_bytes(b"raise AssertionError()")
        self.simulate("exporter")
        self.assertNotIn("keychain", self.events)


if __name__ == "__main__":
    unittest.main()
