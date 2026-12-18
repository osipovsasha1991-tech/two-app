"""One private TestFlight upload on a reviewed, one-use macOS runner. No App Review.
This draft is separate from application CI. It needs a protected environment, a new
approval for the exact workflow revision, a successful quick run and the owner's profiles.
"""
import base64
import contextlib
import hashlib
import os
from pathlib import Path
import plistlib
import re
import runpy
import secrets
import shlex
import subprocess
import sys
import tempfile
import uuid

APP = "ru.only-two.app.staging"
SOURCE = "af1afdb8cee520d65c876129a4f55c22a088322c"
EXPORT_HASH = "f6991667c81943934f8bce1910f29efbe832fc8fe5c23aa4f382dd29499d9277"
SCRIPT = Path(__file__).resolve().parent
SEC = "/usr/bin/security"
REQUIRED = ("TWO_TEAM_ID", "IOS_DIST_P12_BASE64", "IOS_DIST_P12_PASSWORD",
            "IOS_APP_PROFILE_BASE64", "IOS_WIDGET_PROFILE_BASE64", "IOS_ASC_KEY_ID",
            "IOS_ASC_ISSUER_ID", "IOS_ASC_KEY_BASE64")
PHASE = "initial checks"


def check(ok):
    if not ok:
        raise ValueError("Check failed")


def call(folder, *command, extra=None):
    child = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "LOGNAME") if k in os.environ}
    child.update({"TMPDIR": str(folder) + "/", **(extra or {})})
    return subprocess.run(command, cwd=folder, env=child, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT if command[-1] == "-help" else subprocess.DEVNULL,
                          check=True).stdout


def guard(env):
    check(sys.platform == "darwin" and env.get("GITHUB_ACTIONS") == "true")
    check(env.get("GITHUB_REPOSITORY") == "osipovsasha1991-tech/two-app")
    check(env.get("GITHUB_REF") == "refs/heads/codex/two-ios-1-0")
    check(env.get("GITHUB_ACTOR") == env.get("GITHUB_REPOSITORY_OWNER") == "osipovsasha1991-tech")
    check(env.get("GITHUB_RUN_ATTEMPT") == "1" and env.get("GITHUB_EVENT_NAME") == "push")
    check(env.get("RUNNER_ENVIRONMENT") == "github-hosted" and env.get("RUNNER_DEBUG") != "1")
    check(env.get("APPROVED_SOURCE") == SOURCE)
    check(re.fullmatch("[A-Z0-9]{10}", env["TWO_TEAM_ID"]))
    check(re.fullmatch("[A-Z0-9]{10}", env["IOS_ASC_KEY_ID"]))
    check(str(uuid.UUID(env["IOS_ASC_ISSUER_ID"])) == env["IOS_ASC_ISSUER_ID"].lower())
    check(len(env["IOS_DIST_P12_PASSWORD"]) >= 16)


def decode(values, key):
    value = base64.b64decode(values[key], validate=True)
    check(value)
    return value


OPENSSL = "/usr/local/opt/openssl@3/bin/openssl"  # Intel macOS image, not system LibreSSL


@contextlib.contextmanager
def keychain_bundle(folder, values):
    """Keep the Windows export intact. Only the temporary Keychain import uses legacy PBE."""
    incoming = folder / "source.p12"
    encrypted = folder / "wrapped.pem"
    target = folder / "for-import.p12"
    wrap, transient = secrets.token_hex(48), secrets.token_hex(48)
    with contextlib.ExitStack() as cleanup:
        for path in (incoming, encrypted, target):
            with path.open("xb"):
                cleanup.callback(path.unlink, missing_ok=True)
            path.chmod(0o600)
        incoming.write_bytes(decode(values, "IOS_DIST_P12_BASE64"))
        # No unencrypted key files, user passphrases in argv or child output in CI logs.
        call(folder, OPENSSL, "pkcs12", "-in", incoming, "-out", encrypted, "-aes256",
             "-passin", "env:SOURCE_PASS", "-passout", "env:WRAP_PASS",
             extra={"SOURCE_PASS": values["IOS_DIST_P12_PASSWORD"], "WRAP_PASS": wrap})
        incoming.unlink()
        data = encrypted.read_bytes()
        check(data.count(b"-----BEGIN ENCRYPTED PRIVATE KEY-----") == 1
              and data.count(b"-----BEGIN CERTIFICATE-----") == 1 and data.count(b"-----BEGIN ") == 2)
        call(folder, OPENSSL, "pkcs12", "-export", "-in", encrypted, "-out", target,
             "-passin", "env:WRAP_PASS", "-passout", "env:IMPORT_PASS",
             "-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-3DES", "-macalg", "sha1",
             "-iter", "100000", extra={"WRAP_PASS": wrap, "IMPORT_PASS": transient})
        encrypted.unlink()
        yield target, transient


def import_identity(folder, values, keychain):
    with keychain_bundle(folder, values) as (p12, transfer_password):
        call(folder, SEC, "import", p12, "-k", keychain, "-P", transfer_password,
             "-T", "/usr/bin/codesign", "-T", SEC)


@contextlib.contextmanager
def imported(folder, values):
    """Use only the ephemeral runner. Restore the user's search list even on failure."""
    keychain = folder / "two.keychain-db"
    password = secrets.token_hex(32)
    original = shlex.split(call(folder, SEC, "list-keychains", "-d", "user").decode())
    check(original)
    call(folder, SEC, "create-keychain", "-p", password, keychain)
    try:
        call(folder, SEC, "set-keychain-settings", "-lut", "3600", keychain)
        call(folder, SEC, "unlock-keychain", "-p", password, keychain)
        import_identity(folder, values, keychain)
        call(folder, SEC, "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:",
             "-s", "-k", password, keychain)
        call(folder, SEC, "list-keychains", "-d", "user", "-s", keychain, *original)
        results = call(folder, SEC, "find-identity", "-v", "-p", "codesigning", keychain).decode()
        matches = re.findall(r'(?m)^\s*\d+\) ([a-fA-F0-9]{40}) "Apple Distribution: [^"]+"', results)
        check(len(matches) == 1)
        yield matches[0].lower()
    finally:
        try:
            call(folder, SEC, "list-keychains", "-d", "user", "-s", *original)
        finally:
            call(folder, SEC, "delete-keychain", keychain)


def install(folder, data, identifier, team, fingerprint, stack, audit):
    file = folder / (identifier + ".mobileprovision")
    file.write_bytes(data)
    profile = plistlib.loads(call(folder, SEC, "cms", "-D", "-i", file))
    leaf, = profile["DeveloperCertificates"]
    check(hashlib.sha1(leaf).hexdigest() == fingerprint)
    now = audit["datetime"].now(audit["timezone"].utc).replace(tzinfo=None)
    info = {"CFBundleIdentifier": identifier, "CFBundleVersion": "1", "CFBundleShortVersionString": "1.0.0"}
    if identifier != APP:
        info["NSExtension"] = {"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}
    audit["check_bundle"](identifier, info, profile["Entitlements"], profile, team, leaf, now)
    directory = Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    uid = str(uuid.UUID(profile["UUID"])).upper()
    target = directory / (uid + ".mobileprovision")
    with target.open("xb") as stream:
        stack.callback(target.unlink)
        stream.write(data)
    return uid


def release(root, work, values):
    global PHASE
    ios = root / "ios"
    exporter = ios / "Tools/staging-export.py"
    check(call(root, "/usr/bin/git", "rev-parse", "HEAD").decode().strip() == SOURCE)
    check(not call(root, "/usr/bin/git", "status", "--porcelain", "--untracked-files=all"))
    check(hashlib.sha256(exporter.read_bytes()).hexdigest() == EXPORT_HASH)
    check(b"testFlightInternalTestingOnly" in call(work, "/usr/bin/xcodebuild", "-help"))
    src = runpy.run_path(str(exporter))
    audit = runpy.run_path(str(SCRIPT / "verify-signed.py"))
    team = values["TWO_TEAM_ID"]
    PHASE = "distribution identity and profiles"
    with contextlib.ExitStack() as stack:
        fingerprint = stack.enter_context(imported(work, values))
        selectors = {"TWO_TEAM_ID": team, "TWO_DISTRIBUTION_SHA1": fingerprint}
        for slot, bundle in [("APP", APP), ("WIDGET", APP + ".widgets")]:
            data = decode(values, "IOS_" + slot + "_PROFILE_BASE64")
            selectors["TWO_" + slot + "_PROFILE"] = install(work, data, bundle, team, fingerprint, stack, audit)
        PHASE = "internal-only archive and local export"
        build = src["build"]
        # Override only export options in this private in-memory instance. The checked
        # application tree stays byte-for-byte identical to the validated source.
        local_options = src["export_options"]
        build.__globals__["export_options"] = lambda v: dict(local_options(v), testFlightInternalTestingOnly=True)
        ipa = build(ios, work, selectors)
        check(plistlib.loads((work / "ExportOptions.plist").read_bytes())["testFlightInternalTestingOnly"] is True)
        PHASE = "independent IPA audit"
        with tempfile.TemporaryDirectory(dir=work) as auditdir:
            audit["audit"](ipa, Path(auditdir), team, fingerprint)
        print("Checked IPA SHA-256", hashlib.sha256(ipa.read_bytes()).hexdigest(), flush=True)
        PHASE = "remove temporary signing identity and profiles"
    PHASE = "App Store Connect validation"
    key = values["IOS_ASC_KEY_ID"]
    private = work / "private_keys"
    private.mkdir(mode=0o700)
    (private / ("AuthKey_" + key + ".p8")).write_bytes(decode(values, "IOS_ASC_KEY_BASE64"))
    for action in ("--validate-app", "--upload-app"):
        if action == "--upload-app":
            PHASE = "internal-only upload, check App Store Connect before any retry"
        call(work, "/usr/bin/xcrun", "altool", action, "-f", ipa, "-t", "ios",
             "--apiKey", key, "--apiIssuer", values["IOS_ASC_ISSUER_ID"], extra={"API_PRIVATE_KEYS_DIR": str(private)})


def main(args):
    missing = [k for k in REQUIRED if not os.environ.get(k)]
    if missing:
        print("Missing settings:", ", ".join(missing))
        return 2
    if args != ["--internal-only"]:
        print("No operation requested.")
        return 2
    try:
        guard(os.environ)
        os.umask(0o077)
        values = {k: os.environ.pop(k) for k in REQUIRED}
        with tempfile.TemporaryDirectory(prefix="two-internal-", dir="/private/tmp") as tmp:
            release(Path(os.environ["GITHUB_WORKSPACE"]) / "source", Path(tmp), values)
    except Exception:
        print("Stopped during", PHASE, file=sys.stderr)
        return 1
    print("Upload request sent. Verify processing and owner-only distribution in App Store Connect.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
