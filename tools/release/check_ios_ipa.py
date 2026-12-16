"""Refuse a Fire for iPhone and iPad IPA that a target device can't install, before it goes on the updates page.

    python3 tools/release/check_ios_ipa.py <Fire-N.ipa> [--build N] [--devices <devices.json>]

An over-the-air install of a development-signed IPA succeeds only on a device its embedded provisioning profile lists;
on any other device iOS downloads the IPA and then won't install it, and the app already there stays through every
update. So the IPA is refused when:

- its profile has expired, or lacks a device the list marks as a target (``"target": true``), named with its UDID;
- it is not the app (bundle id ``com.dearsaintelmo.fire.phone``) or not built for the iPad too (``UIDeviceFamily`` 1
  and 2);
- its version doesn't say its build (``CFBundleShortVersionString`` 0.1.N for ``CFBundleVersion`` N), or N is not the
  ``--build`` asked for.

The device list is the maintainers' own and not published: ``--devices``, else the file ``FIRE_IOS_DEVICES`` names
(``{"devices": [{"name", "udid", "target"}, ...]}``). A device missing from the
profile is registered in the Apple developer portal by the account holder; the next export, with
``-allowProvisioningUpdates``, carries a profile that lists it. Exit 0 and one line when the IPA is fit; exit 1 and
each reason otherwise.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import plistlib
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEVICES = os.environ.get("FIRE_IOS_DEVICES")
BUNDLE_ID = "com.dearsaintelmo.fire.phone"


def _app_entry(names: list[str], leaf: str) -> str | None:
    for name in names:
        parts = name.split("/")
        if len(parts) == 3 and parts[0] == "Payload" and parts[1].endswith(".app") and parts[2] == leaf:
            return name
    return None


def profile_plist(raw: bytes) -> dict:
    """The provisioning profile's plist: the CMS envelope opened by macOS's ``security``, or a bare plist (tests)."""
    try:
        return plistlib.loads(raw)
    except Exception:  # noqa: BLE001  (a CMS envelope, not a bare plist)
        pass
    opened = subprocess.run(["security", "cms", "-D"], input=raw, capture_output=True, timeout=30)
    if opened.returncode != 0:
        raise ValueError("the embedded provisioning profile could not be read")
    return plistlib.loads(opened.stdout)


def problems(ipa: Path, devices: list[dict], build: str | None = None, now: dt.datetime | None = None) -> list[str]:
    """Every reason the IPA must not be published; empty when it is fit."""
    with zipfile.ZipFile(ipa) as archive:
        names = archive.namelist()
        info_name, profile_name = _app_entry(names, "Info.plist"), _app_entry(names, "embedded.mobileprovision")
        if info_name is None:
            return ["no Payload/<app>.app/Info.plist in the IPA"]
        info = plistlib.loads(archive.read(info_name))
        raw_profile = archive.read(profile_name) if profile_name else None
    out: list[str] = []
    if info.get("CFBundleIdentifier") != BUNDLE_ID:
        out.append(f"bundle id is {info.get('CFBundleIdentifier')!r}, not {BUNDLE_ID}")
    family = set(info.get("UIDeviceFamily") or [])
    if not {1, 2} <= family:
        out.append(f"UIDeviceFamily is {sorted(family)}: not built for the iPhone and the iPad (1 and 2)")
    number = str(info.get("CFBundleVersion") or "")
    version = str(info.get("CFBundleShortVersionString") or "")
    if not number.isdigit():
        out.append(f"CFBundleVersion {number!r} is not a build number")
    elif version != f"0.1.{number}":
        out.append(f"version {version!r} doesn't say build {number} (0.1.{number})")
    if build is not None and number != str(build):
        out.append(f"build {number!r}, not the {build} asked for")
    if raw_profile is None:
        return out + ["no embedded.mobileprovision: no device can install it over the air"]
    profile = profile_plist(raw_profile)
    expires = profile.get("ExpirationDate")
    now = now or dt.datetime.now(dt.timezone.utc)
    if isinstance(expires, dt.datetime):
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=dt.timezone.utc)
        if expires <= now:
            out.append(f"the profile {profile.get('Name')!r} expired on {expires:%d %b %Y}")
    listed = {str(u).upper() for u in profile.get("ProvisionedDevices") or []}
    if not profile.get("ProvisionsAllDevices"):
        for device in devices:
            if device.get("target") and str(device.get("udid", "")).upper() not in listed:
                out.append(f"the profile lacks {device.get('name')} ({device.get('model')}, {device.get('udid')}): iOS "
                           "won't install this IPA there; register it in the developer portal, then export again")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("ipa", type=Path)
    parser.add_argument("--build", help="the build number this IPA must carry")
    parser.add_argument("--devices", type=Path, default=Path(DEVICES) if DEVICES else None,
                        help="the target devices (default: the file FIRE_IOS_DEVICES names)")
    args = parser.parse_args(argv)
    if args.devices is None:
        parser.error("no device list: pass --devices or set FIRE_IOS_DEVICES")
    devices = json.loads(args.devices.read_text())["devices"]
    found = problems(args.ipa, devices, args.build)
    if found:
        print(f"check_ios_ipa: {args.ipa.name} must not be published:")
        for reason in found:
            print(f"  - {reason}")
        return 1
    targets = ", ".join(d["name"] for d in devices if d.get("target"))
    print(f"check_ios_ipa: {args.ipa.name} installs on every target device ({targets})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
