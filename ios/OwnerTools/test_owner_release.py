"""Synthetic release tests only. Never invoke signing tools, the network or a shell."""
import base64
from contextlib import contextmanager, redirect_stdout, redirect_stderr
import io
import os
from pathlib import Path
import plistlib
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

m = runpy.run_path(str(Path(__file__).with_name("owner-release.py")))
G = m["guard"].__globals__
V = dict.fromkeys(m["REQUIRED"], base64.b64encode(b"fixture-only").decode())
V.update(TWO_TEAM_ID="A1B2C3D4E5", IOS_DIST_P12_PASSWORD="only-a-placeholder",
         IOS_ASC_KEY_ID="A1B2C3D4E6", IOS_ASC_ISSUER_ID="aaaabbbb-cccc-dddd-eeee-aaaabbbbcccc")
E = dict(V, GITHUB_REPOSITORY="osipovsasha1991-tech/two-app", GITHUB_ACTIONS="true",
         GITHUB_ACTOR="osipovsasha1991-tech", GITHUB_REPOSITORY_OWNER="osipovsasha1991-tech",
         GITHUB_REF="refs/heads/codex/two-ios-1-0", RUNNER_ENVIRONMENT="github-hosted",
         APPROVED_SOURCE=m["SOURCE"], GITHUB_RUN_ATTEMPT="1", GITHUB_EVENT_NAME="push")


class OwnerRelease(unittest.TestCase):
    def setUp(self):
        calls = patch.object(subprocess, "Popen", side_effect=AssertionError("Unexpected external command"))
        calls.start()
        self.addCleanup(calls.stop)

    def test_refuse_untrusted_contexts(self):
        with patch.object(sys, "platform", "darwin"):
            m["guard"](E)
            for key, value in [("GITHUB_REF", "refs/heads/main"), ("GITHUB_EVENT_NAME", "pull_request"),
                               ("GITHUB_ACTOR", "outsider"), ("RUNNER_ENVIRONMENT", "self-hosted"),
                               ("GITHUB_RUN_ATTEMPT", "2"), ("APPROVED_SOURCE", "0" * 40),
                               ("RUNNER_DEBUG", "1"), ("IOS_ASC_KEY_ID", "../.."), ("TWO_TEAM_ID", ""),
                               ("IOS_DIST_P12_PASSWORD", "short")]:
                with self.subTest(key=key), self.assertRaises(ValueError):
                    m["guard"](dict(E, **{key: value}))

    def test_only_opt_in(self):
        out = io.StringIO()
        with patch.dict(os.environ, E, clear=True), redirect_stdout(out), redirect_stderr(out):
            self.assertEqual(m["main"]([]), 2)
            del os.environ["IOS_APP_PROFILE_BASE64"]
            self.assertEqual(m["main"](["--internal-only"]), 2)
        self.assertIn("IOS_APP_PROFILE_BASE64", out.getvalue())
        for v in V.values():
            self.assertNotIn(v, out.getvalue())

    def test_keychain_cleanup_on_failure(self):
        operations = []
        def keychain(folder, command, action, *rest, **kwargs):
            operations.append(action)
            if action == "pkcs12":
                raise ValueError()
            return b'"/synthetic/login.keychain-db"'
        with patch.dict(G, call=keychain), tempfile.TemporaryDirectory() as work:
            with self.assertRaises(ValueError), m["imported"](Path(work), V):
                self.fail("Signing must not start")
        self.assertEqual(operations[-2:], ["list-keychains", "delete-keychain"])

    def test_import_never_exposes_user_password_or_plain_key(self):
        for fail in ("unwrap", "plaintext", "wrap", "import", None):
            seen = []
            def fake(folder, tool, action, *args, extra=None):
                self.assertNotIn(V["IOS_DIST_P12_PASSWORD"], args)
                if action == "import":
                    self.assertEqual(list(folder.iterdir()), [folder / "for-import.p12"])
                    self.assertEqual((folder / "for-import.p12").read_bytes(), b"transfer")
                    self.assertEqual(args[args.index("-P") + 1], seen[-1])
                    if fail == "import":
                        raise ValueError()
                    return
                self.assertEqual(action, "pkcs12")
                dest = args[args.index("-out") + 1]
                if "-export" not in args:
                    self.assertIn("-aes256", args)
                    self.assertEqual(extra["SOURCE_PASS"], V["IOS_DIST_P12_PASSWORD"])
                    if fail == "unwrap":
                        raise ValueError()
                    seen.append(extra["WRAP_PASS"])
                    dest.write_bytes(b"-----BEGIN CERTIFICATE-----" +
                                     (b"-----BEGIN PRIVATE KEY-----" if fail == "plaintext"
                                      else b"-----BEGIN ENCRYPTED PRIVATE KEY-----"))
                else:
                    self.assertFalse((folder / "source.p12").exists())
                    self.assertEqual(extra["WRAP_PASS"], seen[-1])
                    self.assertNotEqual(extra["IMPORT_PASS"], seen[-1])
                    self.assertEqual(args.count("PBE-SHA1-3DES"), 2)
                    seen.append(extra["IMPORT_PASS"])
                    if fail == "wrap":
                        raise ValueError()
                    dest.write_bytes(b"transfer")
            with tempfile.TemporaryDirectory() as work, patch.dict(G, call=fake):
                folder = Path(work)
                if fail:
                    with self.assertRaises(ValueError):
                        m["import_identity"](folder, V, "test")
                else:
                    m["import_identity"](folder, V, "test")
                    self.assertEqual(len(seen), 2)
                self.assertEqual(list(folder.iterdir()), [])

    def simulate(self, block):
        operations = []
        @contextmanager
        def imported(*_):
            try:
                yield "0" * 40
            finally:
                operations.append("removed")
        def command(folder, *args, **kwargs):
            if "rev-parse" in args:
                return (m["SOURCE"] if block != "sha" else "0" * 40).encode()
            if "status" in args:
                return b""
            if "-help" in args:
                return b"none" if block == "xcode" else b"testFlightInternalTestingOnly"
            self.assertEqual(args[1], "altool")
            operations.append(args[2])
            if block == "validate" and args[2] == "--validate-app":
                raise ValueError()
            return b""
        def audit(*args):
            operations.append("audit")
            if block == "signature":
                raise ValueError()
        def build(ios, work, values):
            options = export_options(values)
            assert options["testFlightInternalTestingOnly"] is True
            (work / "ExportOptions.plist").write_bytes(plistlib.dumps(options))
            output = work / "test.ipa"
            output.write_bytes(b"fixture")
            return output
        fake = {"build": build, "export_options": lambda _: {"destination": "export"}, "audit": audit}
        with tempfile.TemporaryDirectory() as temp, patch.dict(globals(), export_options=None):
            work = Path(temp)
            tools = work / "ios/Tools"
            tools.mkdir(parents=True)
            data = b"fixture"
            (tools / "staging-export.py").write_bytes(data)
            with patch.dict(G, call=command, imported=imported, install=Mock(return_value="profile"),
                            EXPORT_HASH=m["hashlib"].sha256(data).hexdigest()), patch.object(runpy,"run_path",return_value=fake):
                if block:
                    with self.assertRaises(ValueError):
                        m["release"](work, work, V)
                else:
                    with redirect_stdout(io.StringIO()):
                        m["release"](work, work, V)
        return operations

    def test_rejections_before_upload(self):
        for case in ("sha", "xcode", "signature", "validate"):
            with self.subTest(case=case):
                self.assertNotIn("--upload-app", self.simulate(case))

    def test_audit_and_cleanup_before_validation_and_upload(self):
        self.assertEqual(self.simulate(None), ["audit", "removed", "--validate-app", "--upload-app"])


if __name__ == "__main__":
    unittest.main()
