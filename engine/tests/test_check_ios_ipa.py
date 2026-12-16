"""tools/release/check_ios_ipa.py refuses a Fire for iPhone and iPad IPA a target device can't install (an iPad
missing from the provisioning profile kept an old build through every update)."""
from __future__ import annotations

import datetime as dt
import plistlib
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/release"))
import check_ios_ipa  # noqa: E402

PHONE = {"name": "Phone", "model": "iPhone", "udid": "00008110-0000000000000001", "target": True}
PAD = {"name": "Pad", "model": "iPad", "udid": "00008027-0000000000000002", "target": True}
OLD = {"name": "Old", "model": "iPad", "udid": "00008020-0000000000000003", "target": False}
NOW = dt.datetime(2026, 12, 11, tzinfo=dt.timezone.utc)


def ipa(tmp_path: Path, *, build="6", version="0.1.6", family=(1, 2), devices=(PHONE["udid"], PAD["udid"]),
        expires=dt.datetime(2027, 7, 16), profile=True) -> Path:
    path = tmp_path / f"Fire-{build}.ipa"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("Payload/Fire.app/Info.plist", plistlib.dumps({
            "CFBundleIdentifier": "com.dearsaintelmo.fire.phone", "CFBundleVersion": build,
            "CFBundleShortVersionString": version, "UIDeviceFamily": list(family)}))
        if profile:
            archive.writestr("Payload/Fire.app/embedded.mobileprovision", plistlib.dumps({
                "Name": "iOS Team Provisioning Profile: *", "ExpirationDate": expires, "ProvisionedDevices": list(devices)}))
    return path


def test_a_fit_ipa_passes(tmp_path):
    assert check_ios_ipa.problems(ipa(tmp_path), [PHONE, PAD, OLD], "6", NOW) == []


def test_a_target_missing_from_the_profile_is_refused_by_name_and_udid(tmp_path):
    found = check_ios_ipa.problems(ipa(tmp_path, devices=(PHONE["udid"],)), [PHONE, PAD, OLD], None, NOW)
    assert len(found) == 1 and "Pad" in found[0] and PAD["udid"] in found[0] and "register" in found[0]


def test_an_ipad_less_old_version_or_expired_ipa_is_refused(tmp_path):
    assert any("UIDeviceFamily" in p for p in check_ios_ipa.problems(ipa(tmp_path, family=(1,)), [PHONE], None, NOW))
    assert any("doesn't say build 5" in p
               for p in check_ios_ipa.problems(ipa(tmp_path, build="5", version="0.1.0"), [PHONE], None, NOW))
    assert any("not the 7 asked for" in p for p in check_ios_ipa.problems(ipa(tmp_path), [PHONE], "7", NOW))
    assert any("expired" in p
               for p in check_ios_ipa.problems(ipa(tmp_path, expires=dt.datetime(2026, 1, 1)), [PHONE], None, NOW))
    assert any("no embedded.mobileprovision" in p for p in check_ios_ipa.problems(ipa(tmp_path, profile=False), [PHONE], None, NOW))


def test_the_command_says_why_and_fails(tmp_path, capsys):
    devices = tmp_path / "devices.json"
    devices.write_text('{"devices": [%s]}' % str(PAD).replace("'", '"').replace("True", "true"))
    assert check_ios_ipa.main([str(ipa(tmp_path, devices=())), "--devices", str(devices)]) == 1
    assert "must not be published" in capsys.readouterr().out
    assert check_ios_ipa.main([str(ipa(tmp_path)), "--devices", str(devices), "--build", "6"]) == 0
