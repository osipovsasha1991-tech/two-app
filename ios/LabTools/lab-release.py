"""Owner-approved TWO Lab TestFlight release eligible for external testing. Never retry an uncertain upload."""
import contextlib
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import plistlib
import re
import runpy
import subprocess
import sys
import tempfile
import uuid

SOURCE = "781f2fc9c7837da2e5ebb1af4cdfaafb11ed2a15"
OWNER = Path(__file__).resolve().parents[1] / "OwnerTools"
APP = "ru.only-two.app.lab"
WIDGET = APP + ".widgets"
PROFILES = {
    APP: "33963ae95d83e25c762c58581ecac8a087e71b14f7267c79222fb5abb4de50ac",
    WIDGET: "b49cb0230f7a327edb6156516d4646609554d52ddcf7038209cb9f129034b05e",
}
PHASE = "initial checks"


def check(ok):
    if not ok:
        raise ValueError("Check failed")


def pinned(path, digest):
    check(not path.is_symlink() and path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == digest)
    return runpy.run_path(str(path))


# Reuse only the reviewed keychain and subprocess helpers. Never invoke the
# original build-1 release path or change any bytes in either checkout.
tools = pinned(OWNER / "owner-release.py", "c006908217f65f5608cae20168b2ec142e5688cd4f8583252146a2bcabc24988")
call, decode, imported = tools["call"], tools["decode"], tools["imported"]
SEC, OPENSSL, REQUIRED = tools["SEC"], tools["OPENSSL"], tools["REQUIRED"]


def guard(env):
    check(sys.platform == "darwin" and env.get("GITHUB_ACTIONS") == "true")
    check(env.get("GITHUB_REPOSITORY") == "osipovsasha1991-tech/two-app")
    check(env.get("GITHUB_REF") == "refs/heads/codex/two-ios-1-0")
    check(env.get("GITHUB_ACTOR") == env.get("GITHUB_TRIGGERING_ACTOR")
          == env.get("GITHUB_REPOSITORY_OWNER") == "osipovsasha1991-tech")
    check(env.get("GITHUB_RUN_ATTEMPT") == "1" and env.get("GITHUB_EVENT_NAME") == "push")
    check(env.get("RUNNER_ENVIRONMENT") == "github-hosted" and env.get("RUNNER_DEBUG") != "1")
    check(re.fullmatch("[a-f0-9]{40}", SOURCE) and len(set(SOURCE)) > 1 and env.get("APPROVED_SOURCE") == SOURCE)
    check(re.fullmatch("[A-Z0-9]{10}", env["TWO_TEAM_ID"]))
    check(re.fullmatch("[A-Z0-9]{10}", env["IOS_ASC_KEY_ID"]))
    check(str(uuid.UUID(env["IOS_ASC_ISSUER_ID"])) == env["IOS_ASC_ISSUER_ID"].lower())
    check(len(env["IOS_DIST_P12_PASSWORD"]) >= 16)


def check_profile(identifier, signed, profile, team, leaf, now):
    # Same distribution and entitlement policy as build 1, applied both before
    # installation and independently on the two signed bundles in the IPA.
    prefixes = profile.get("ApplicationIdentifierPrefix")
    check(identifier in (APP, WIDGET) and isinstance(prefixes, list) and len(prefixes) == 1
          and re.fullmatch("[A-Z0-9]{10}", prefixes[0]) and profile.get("TeamIdentifier") == [team])
    check(profile["CreationDate"] <= now < profile["ExpirationDate"])
    permitted = profile["Entitlements"]
    check(isinstance(profile.get("Platform"), list) and "iOS" in profile["Platform"]
          and "ProvisionedDevices" not in profile and profile.get("ProvisionsAllDevices", False) is False
          and permitted.get("beta-reports-active") is True and permitted.get("get-task-allow") is False
          and profile.get("DeveloperCertificates") == [leaf])
    for rights in (signed, permitted):
        check(rights.get("application-identifier") == prefixes[0] + "." + identifier
              and rights.get("com.apple.developer.team-identifier") == team
              and rights.get("com.apple.security.application-groups") == ["group." + APP])
        check(rights.get("get-task-allow", False) is False and not {
            "aps-environment", "com.apple.developer.aps-environment", "com.apple.developer.associated-domains",
            "com.apple.security.get-task-allow", "com.apple.security.cs.debugger",
        }.intersection(rights))


def check_info(identifier, info):
    """Apply the same product policy to the archive and each freshly extracted signed bundle."""
    check(info.get("CFBundleIdentifier") == identifier and info.get("CFBundleVersion") == "1"
          and info.get("CFBundleShortVersionString") == "2.0.0")
    check(info.get("CFBundleDisplayName") == "TWO Lab")
    if identifier == APP:
        check(info.get("TWOServiceHost") == "only-two.ru")
        check(info.get("BGTaskSchedulerPermittedIdentifiers") == [APP + ".calendar"])
        check(info.get("CFBundleURLTypes") == [{"CFBundleURLName": APP, "CFBundleURLSchemes": ["two-lab"]}])
    else:
        check(identifier == WIDGET)
        check(info.get("NSExtension", {}).get("NSExtensionPointIdentifier") == "com.apple.widgetkit-extension")


def check_bundle(identifier, info, signed, profile, team, leaf, now):
    check_info(identifier, info)
    check_profile(identifier, signed, profile, team, leaf, now)


def install(work, data, identifier, team, fingerprint, stack):
    check(hashlib.sha256(data).hexdigest() == PROFILES[identifier])
    path = work / (identifier + ".mobileprovision")
    with path.open("xb") as stream:
        stack.callback(path.unlink)
        stream.write(data)
    profile = plistlib.loads(call(work, SEC, "cms", "-D", "-i", path))
    leaf, = profile["DeveloperCertificates"]
    check(hashlib.sha1(leaf).hexdigest() == fingerprint)
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    check_profile(identifier, profile["Entitlements"], profile, team, leaf, now)
    # Install under the UUID, but pass the signed profile name to Xcode.
    name, uid = profile["Name"], str(uuid.UUID(profile["UUID"])).upper()
    check(re.fullmatch(r"TWO [A-Za-z0-9 ]{1,100}", name) and name == name.strip())
    directory = Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = directory / (uid + ".mobileprovision")
    with target.open("xb") as stream:
        stack.callback(target.unlink)
        stream.write(data)
    return name


def audit_ipa(ipa, work, team, fingerprint):
    module = pinned(OWNER / "verify-signed.py", "46e8cb5f5564430a1295cbcbc4487d36631aca4d27da63ff0086b4ea9674d61b")
    # Reuse the pinned offline verifier in an isolated module. Keep its exact file layout.
    targets = module["BUNDLES"]
    check(set(targets) == {"Payload/TWO.app", "Payload/TWO.app/PlugIns/TwoWidgets.appex"})
    targets.update({module["APP"]: APP, module["WIDGET"]: WIDGET})
    run = module["run"]

    def audit_command(folder, *cmd):
        if cmd[:4] == (SEC, "cms", "-D", "-i"):
            path = cmd[4]
            check(path.name == "embedded.mobileprovision" and path.is_file() and not path.is_symlink())
            identifier = module["BUNDLES"][path.parent.relative_to(work).as_posix()]
            check(hashlib.sha256(path.read_bytes()).hexdigest() == PROFILES[identifier])
            # security cms needs the actual user's Keychain context. No secrets.
            env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "LOGNAME") if k in os.environ}
            env["TMPDIR"] = str(folder) + "/"
            return subprocess.run(cmd, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, check=True, timeout=90).stdout
        if cmd[0] == OPENSSL and cmd[1] == "smime":
            cmd += ("-no-CAstore",)  # Only the Apple roots and empty CApath supplied by the verifier.
        return run(folder, *cmd)

    # Scope the adaptations to this private verifier instance, never subprocess.run.
    audit = module["audit"]
    audit.__globals__.update(check_bundle=check_bundle, run=audit_command, OPENSSL=OPENSSL)
    audit(ipa, work, team, fingerprint)


def build_ipa(src, ios, work, selectors):
    """Use the pinned export policy and manual profiles with the dedicated TestFlight target settings."""
    check(selectors["TWO_APP_PROFILE"].casefold() != selectors["TWO_WIDGET_PROFILE"].casefold())
    for directory in ("TWO/Resources", "Widgets"):
        rights = plistlib.loads((ios / directory / "Lab.entitlements").read_bytes())
        check(rights == {"com.apple.security.application-groups": ["group." + APP]})
    expected = dict(src["export_options"](selectors), testFlightInternalTestingOnly=False)
    expected["provisioningProfiles"] = {APP: selectors["TWO_APP_PROFILE"],
                                        WIDGET: selectors["TWO_WIDGET_PROFILE"]}
    check(expected["method"] == "app-store-connect" and expected["destination"] == "export"
          and expected["signingStyle"] == "manual" and expected["manageAppVersionAndBuildNumber"] is False
          and expected["uploadSymbols"] is False)

    # Keep the two verified profile names and identity out of command arguments.
    config = work / "Signing.xcconfig"
    config.write_text(
        "CODE_SIGN_STYLE = Manual\n"
        f"DEVELOPMENT_TEAM = {selectors['TWO_TEAM_ID']}\n"
        f"CODE_SIGN_IDENTITY = {selectors['TWO_DISTRIBUTION_SHA1']}\n"
        f"TWO_LAB_APP_PROFILE = {selectors['TWO_APP_PROFILE']}\n"
        f"TWO_LAB_WIDGET_PROFILE = {selectors['TWO_WIDGET_PROFILE']}\n",
        encoding="ascii",
    )
    archive = work / "TWO-Lab.xcarchive"
    options = work / "ExportOptions.plist"
    output = work / "Export"

    def xcodebuild(*args):
        env = {key: os.environ[key] for key in ("HOME", "USER", "LOGNAME") if key in os.environ}
        env.update(PATH="/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR=str(work) + "/")
        subprocess.run(["/usr/bin/xcodebuild", *args], cwd=work, env=env, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    print("Archiving TWO Lab.", flush=True)
    xcodebuild("archive", "-project", ios / "TWO.xcodeproj", "-scheme", "TWO-Lab",
               "-configuration", "Lab", "-destination", "generic/platform=iOS",
               "-disableAutomaticPackageResolution", "-skipPackageUpdates",
               "-derivedDataPath", work / "DerivedData", "-archivePath", archive, "-xcconfig", config)
    app = archive / "Products/Applications/TWO.app"
    for bundle, identifier in ((app, APP), (app / "PlugIns/TwoWidgets.appex", WIDGET)):
        check_info(identifier, plistlib.loads((bundle / "Info.plist").read_bytes()))
        check((bundle / "embedded.mobileprovision").is_file())

    options.write_bytes(plistlib.dumps(expected))
    print("Exporting TestFlight package.", flush=True)
    xcodebuild("-exportArchive", "-archivePath", archive, "-exportOptionsPlist", options,
               "-exportPath", output)
    actual = plistlib.loads(options.read_bytes())
    check(actual == expected and actual["testFlightInternalTestingOnly"] is False)
    ipa, = output.glob("*.ipa")
    return ipa


def digest_ipa(ipa, work):
    check(ipa.is_file() and not ipa.is_symlink() and ipa.parent.resolve() == work.resolve() / "Export"
          and ipa.suffix == ".ipa" and 0 < ipa.stat().st_size <= 512 * 1024 * 1024)
    return hashlib.sha256(ipa.read_bytes()).hexdigest()


def release(root, work, values):
    global PHASE
    ios = root / "ios"
    check(call(root, "/usr/bin/git", "rev-parse", "HEAD").decode().strip() == SOURCE)
    check(not call(root, "/usr/bin/git", "status", "--porcelain", "--untracked-files=all"))
    src = pinned(ios / "Tools/staging-export.py", tools["EXPORT_HASH"])
    check(b"testFlightInternalTestingOnly" in call(work, "/usr/bin/xcodebuild", "-help"))
    PHASE = "distribution identity and profiles"
    team = values["TWO_TEAM_ID"]
    with contextlib.ExitStack() as stack:
        fingerprint = stack.enter_context(imported(work, values))
        check(re.fullmatch("[0-9a-f]{40}", fingerprint))
        selectors = {"TWO_TEAM_ID": team, "TWO_DISTRIBUTION_SHA1": fingerprint.upper()}
        for slot, bundle in [("APP", APP), ("WIDGET", WIDGET)]:
            data = decode(values, "IOS_" + slot + "_PROFILE_BASE64")
            selectors["TWO_" + slot + "_PROFILE"] = install(work, data, bundle, team, fingerprint, stack)
        PHASE = "private beta archive and local export"
        ipa = build_ipa(src, ios, work, selectors)
        PHASE = "independent IPA audit"
        digest = digest_ipa(ipa, work)
        with tempfile.TemporaryDirectory(dir=work) as auditdir:
            audit_ipa(ipa, Path(auditdir), team, fingerprint)
        check(digest_ipa(ipa, work) == digest)
        print("Checked IPA SHA-256", digest, flush=True)
        PHASE = "remove temporary signing identity and profiles"
    PHASE = "App Store Connect validation"
    key = values["IOS_ASC_KEY_ID"]
    private = work / "private_keys"
    private.mkdir(mode=0o700)
    auth_file = private / ("AuthKey_" + key + ".p8")
    with contextlib.ExitStack() as cleanup:
        cleanup.callback(private.rmdir)
        with auth_file.open("xb") as stream:
            cleanup.callback(auth_file.unlink)
            stream.write(decode(values, "IOS_ASC_KEY_BASE64"))
        for action in ("--validate-app", "--upload-app"):
            check(digest_ipa(ipa, work) == digest)
            if action == "--upload-app":
                PHASE = "beta upload, check App Store Connect before any retry"
            call(work, "/usr/bin/xcrun", "altool", action, "-f", ipa, "-t", "ios",
                 "--apiKey", key, "--apiIssuer", values["IOS_ASC_ISSUER_ID"], extra={"API_PRIVATE_KEYS_DIR": str(private)})


def main(args):
    if args != ["--private-beta"]:
        print("No operation requested.")
        return 2
    if not all(os.environ.get(k) for k in REQUIRED):
        print("Missing settings.")
        return 2
    try:
        guard(os.environ)
        os.umask(0o077)
        values = {k: os.environ.pop(k) for k in REQUIRED}
        with tempfile.TemporaryDirectory(prefix="two-beta-", dir="/private/tmp") as tmp:
            release(Path(os.environ["GITHUB_WORKSPACE"]) / "source", Path(tmp), values)
    except Exception as error:
        # Never log exception strings, arguments, arbitrary paths or child output.
        print("Stopped during", PHASE, file=sys.stderr)
        tb = error.__traceback__
        while tb:
            name = Path(tb.tb_frame.f_code.co_filename).name
            if name in ("lab-release.py", "owner-release.py", "verify-signed.py", "staging-export.py"):
                print(name, tb.tb_lineno, file=sys.stderr)
            tb = tb.tb_next
        return 1
    print("Upload request sent. No review or invitations submitted. Verify processing in App Store Connect.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
