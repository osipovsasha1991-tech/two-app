"""Audit a local TWO-Staging IPA on a trusted, disconnected Mac before any upload.

python3 verify-signed.py PATH.ipa
Set TWO_TEAM_ID and TWO_DISTRIBUTION_SHA1 to independently verified public
identifiers. The host needs current Apple roots, security, codesign and OpenSSL
with smime support. No signing, upload, or online revocation check is performed.
"""
from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unicodedata
import zipfile


APP = "Payload/TWO.app"
WIDGET = APP + "/PlugIns/TwoWidgets.appex"
APP_ID = "ru.only-two.app.staging"
BUNDLES = {APP: APP_ID, WIDGET: APP_ID + ".widgets"}
GROUP = "group." + APP_ID
CODESIGN = "/usr/bin/codesign"
SECURITY = "/usr/bin/security"
OPENSSL = "/usr/bin/openssl"
ROOTS = "/System/Library/Keychains/SystemRootCertificates.keychain"
LIMIT = 512 * 1024 * 1024


class Rejected(Exception):
    """Only fixed, non-private messages may be shown."""


def require(condition, reason):
    if not condition:
        raise Rejected(reason)


def unpack(ipa, work):
    require(ipa.is_file() and ipa.stat().st_size <= LIMIT, "IPA size or type")
    seen, packages = set(), set()
    with zipfile.ZipFile(ipa) as archive:
        items = archive.infolist()
        require(len(items) <= 10000 and sum(i.file_size for i in items) <= LIMIT, "ZIP limits")
        for item in items:
            name = item.filename.removesuffix("/")
            parts = name.split("/")
            key = unicodedata.normalize("NFD", name).casefold()
            kind = stat.S_IFMT(item.external_attr >> 16)
            require(item.orig_filename == item.filename and key not in seen and len(name) <= 1024
                    and not any(p in ("", ".", "..") for p in parts) and not re.search(r"[\\:\x00-\x1f]", name)
                    and kind in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG)
                    and not item.flag_bits & 1, "unsafe ZIP entry")
            seen.add(key)
            for i, part in enumerate(parts):
                if part.casefold().endswith((".app", ".appex", ".xctest", ".xpc", ".bundle", ".framework")):
                    packages.add("/".join(parts[:i + 1]))
            if not name.startswith("Payload/"):
                require(parts[0].casefold() != "payload" or (name == "Payload" and item.is_dir()), "unexpected payload")
                continue
            require(name == APP or name.startswith(APP + "/"), "unexpected payload")
            if item.is_dir():
                continue
            target = work / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            target.chmod(0o700 if (item.external_attr >> 16) & 0o111 else 0o600)
    require(packages == set(BUNDLES), "expected just TWO and TwoWidgets")


def check_bundle(identifier, info, signed, profile, team, leaf, now):
    require(info.get("CFBundleIdentifier") == identifier and info.get("CFBundleVersion") == "1"
            and info.get("CFBundleShortVersionString") == "1.0.0", "bundle ID or version")
    if identifier != APP_ID:
        require(info.get("NSExtension", {}).get("NSExtensionPointIdentifier")
                == "com.apple.widgetkit-extension", "widget type")
    prefixes = profile.get("ApplicationIdentifierPrefix")
    require(isinstance(prefixes, list) and len(prefixes) == 1 and re.fullmatch("[A-Z0-9]{10}", prefixes[0])
            and profile.get("TeamIdentifier") == [team], "profile identifier prefix or team")
    require(profile["CreationDate"] <= now < profile["ExpirationDate"], "profile dates")
    permitted = profile["Entitlements"]
    require(isinstance(profile.get("Platform"), list) and "iOS" in profile["Platform"]
            and "ProvisionedDevices" not in profile and profile.get("ProvisionsAllDevices", False) is False
            and permitted.get("beta-reports-active") is True and permitted.get("get-task-allow") is False
            and profile.get("DeveloperCertificates") == [leaf], "App Store profile or certificate")
    for entitlements in (signed, permitted):
        require(entitlements.get("application-identifier") == prefixes[0] + "." + identifier
                and entitlements.get("com.apple.developer.team-identifier") == team
                and entitlements.get("com.apple.security.application-groups") == [GROUP],
                "entitlement identity or App Group")
        require(entitlements.get("get-task-allow", False) is False and not {
            "aps-environment", "com.apple.developer.aps-environment",
            "com.apple.developer.associated-domains", "com.apple.security.get-task-allow",
            "com.apple.security.cs.debugger",
        }.intersection(entitlements), "push, associated domains or debugging")


def run(work, *args):
    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TMPDIR": str(work) + "/", "HOME": str(work)}
    return subprocess.run(args, cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=90).stdout


def read_profile(work, path, roots):
    # Decoding alone is insufficient. Verify the same CMS content against only
    # system Apple roots and restrict the signer to the provisioning service.
    profile = plistlib.loads(run(work, SECURITY, "cms", "-D", "-i", path))
    signer = work / "signer.pem"
    content = run(work, OPENSSL, "smime", "-verify", "-binary", "-inform", "DER", "-in", path,
                  "-CAfile", roots, "-CApath", work / "empty", "-purpose", "any", "-signer", signer)
    require(plistlib.loads(content) == profile and signer.read_bytes().count(b"BEGIN CERTIFICATE") == 1,
            "CMS content or signer count")
    subject = run(work, OPENSSL, "x509", "-in", signer, "-noout", "-subject", "-nameopt", "sep_multiline,sname")
    require(re.search(rb"(?m)^[ \t]*CN[ \t]*=[ \t]*(?:Apple )?(?:iPhone OS )?Provisioning Profile Signing(?: [0-9]+)?$", subject),
            "CMS signer")
    return profile


def audit(ipa, work, team, fingerprint):
    unpack(ipa, work)
    roots = work / "AppleRoots.pem"
    roots.write_bytes(run(work, SECURITY, "find-certificate", "-a", "-p", "-c", "Apple Root CA", ROOTS))
    require(b"BEGIN CERTIFICATE" in roots.read_bytes(), "Apple roots unavailable")
    for relative, identifier in BUNDLES.items():
        bundle = work / relative
        scratch = work / bundle.stem
        (scratch / "empty").mkdir(parents=True)
        info = plistlib.loads((bundle / "Info.plist").read_bytes())
        require(info.get("CFBundleExecutable") == bundle.stem and (bundle / bundle.stem).is_file(),
                "unexpected bundle executable")
        # Displaying entitlements reads one slice. Accept only the thin arm64
        # binaries produced by this project's iOS device archive.
        with (bundle / bundle.stem).open("rb") as binary:
            magic, cpu, _, kind = struct.unpack("<4I", binary.read(16))
        require((magic, cpu, kind) == (0xFEEDFACF, 0x0100000C, 2), "expected thin arm64 executable")
        requirement = ('anchor apple generic and certificate leaf[subject.CN] = "Apple Distribution: "* '
                       f'and certificate leaf[subject.OU] = "{team}" and identifier "{identifier}"')
        run(scratch, CODESIGN, "--verify", "--strict", "--all-architectures",
            "-R=" + requirement, bundle)
        run(scratch, CODESIGN, "-d", "--extract-certificates", bundle)
        leaf = (scratch / "codesign0").read_bytes()
        require(hashlib.sha1(leaf).hexdigest() == fingerprint, "unexpected distribution certificate")
        chain = [arg for path in sorted(scratch.glob("codesign[0-9]*")) for arg in ("-c", path)]
        run(scratch, SECURITY, "verify-cert", "-L", "-p", "codeSign", *chain)
        signed = plistlib.loads(run(scratch, CODESIGN, "-d", "--entitlements", "-", "--xml", bundle))
        profile = read_profile(scratch, bundle / "embedded.mobileprovision", roots)
        now = datetime.now(timezone.utc).replace(tzinfo=None)  # plistlib uses naive UTC dates
        check_bundle(identifier, info, signed, profile, team, leaf, now)
    run(work, CODESIGN, "--verify", "--deep", "--strict", "--all-architectures", work / APP)


def main(args):
    team = os.getenv("TWO_TEAM_ID", "")
    fingerprint = os.getenv("TWO_DISTRIBUTION_SHA1", "")
    if len(args) != 1 or not args[0].lower().endswith(".ipa") or sys.platform != "darwin":
        print("Requires an offline Mac. Usage: python3 verify-signed.py PATH.ipa", file=sys.stderr)
        return 2
    if not re.fullmatch("[A-Z0-9]{10}", team) or not re.fullmatch("[0-9a-fA-F]{40}", fingerprint):
        print("Check TWO_TEAM_ID and TWO_DISTRIBUTION_SHA1.", file=sys.stderr)
        return 2
    try:
        with tempfile.TemporaryDirectory(prefix="TWO-audit-", dir="/private/tmp") as tmp:
            audit(Path(args[0]), Path(tmp), team, fingerprint.lower())
    except Rejected as error:
        print("Rejected:", error, file=sys.stderr)
        return 1
    except Exception:
        print("Rejected. Local verification failed or input is malformed.", file=sys.stderr)
        return 1
    print("Offline checks passed for TWO-Staging and TwoWidgets 1.0.0 (1). Revocation status is unknown.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
