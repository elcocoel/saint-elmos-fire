"""The registry's Windows ACL (saint_elmo_kit/windows_registry.py): the flags cross pywin32's signed C long boundary.

pywin32 b312 parses SetNamedSecurityInfo's SecurityInfo with PyArg_ParseTuple("Oll|OOOO"): a C long, 32 bits signed
on Windows. Its PROTECTED_DACL_SECURITY_INFORMATION constant is PyLong_FromLong((long)0x80000000L), so -2147483648.
Off Windows the binding is faked with that same boundary; on Windows the last tests use the real module.
"""

from __future__ import annotations

import importlib
import os
import sys
import types

import pytest

LONG_MIN, LONG_MAX = -2**31, 2**31 - 1  # Windows LLP64: long is 32 bits everywhere
DACL, PROTECTED_DACL = 0x4, 0x80000000
FILE_ALL_ACCESS = 0x1F01FF
USER = "S-1-5-21-1-2-3-1001"


def windows_long(value):
    """What PyArg_ParseTuple's "l" does on Windows: OverflowError past a 32-bit signed long."""
    if not LONG_MIN <= value <= LONG_MAX:
        raise OverflowError("Python int too large to convert to C long")
    return value


class FakeAcl:
    def __init__(self):
        self.aces = []

    def AddAccessAllowedAceEx(self, revision, flags, mask, sid):
        self.aces.append((revision, flags, mask, sid))


def load(monkeypatch, *, protected=-2**31, aces=(), owner=USER):
    """Import windows_registry over a fake pywin32 that keeps the real binding's numeric boundary."""
    calls = []
    sec = types.SimpleNamespace(
        ACL=FakeAcl, ACL_REVISION=2, SE_FILE_OBJECT=1, TokenUser=1, ACCESS_DENIED_ACE_TYPE=1,
        OWNER_SECURITY_INFORMATION=0x1, DACL_SECURITY_INFORMATION=DACL, PROTECTED_DACL_SECURITY_INFORMATION=protected,
        OpenProcessToken=lambda process, access: "token",
        GetTokenInformation=lambda token, kind: (USER, 0),
        ConvertSidToStringSid=lambda sid: sid,
    )

    def set_named(name, kind, info, owner_sid, group, dacl, sacl):
        calls.append({"name": name, "kind": windows_long(kind), "info": windows_long(info), "owner": owner_sid,
                      "group": group, "aces": dacl.aces, "sacl": sacl})

    class Descriptor:
        def GetSecurityDescriptorOwner(self):
            return owner

        def GetSecurityDescriptorDacl(self):
            dacl = types.SimpleNamespace(GetAceCount=lambda: len(aces), GetAce=lambda i: aces[i])
            return dacl

    sec.SetNamedSecurityInfo = set_named
    sec.GetNamedSecurityInfo = lambda name, kind, info: (windows_long(kind), windows_long(info), Descriptor())[-1]
    monkeypatch.setitem(sys.modules, "win32security", sec)
    monkeypatch.setitem(sys.modules, "win32api", types.SimpleNamespace(GetCurrentProcess=lambda: -1))
    monkeypatch.setitem(sys.modules, "win32con", types.SimpleNamespace(TOKEN_QUERY=0x8))
    monkeypatch.setitem(sys.modules, "ntsecuritycon", types.SimpleNamespace(FILE_ALL_ACCESS=FILE_ALL_ACCESS))
    monkeypatch.delitem(sys.modules, "saint_elmo_kit.windows_registry", raising=False)
    module = importlib.import_module("saint_elmo_kit.windows_registry")
    monkeypatch.delitem(sys.modules, "saint_elmo_kit.windows_registry")
    return module, calls


def test_the_old_positive_flags_overflow_a_windows_c_long():
    old = DACL | PROTECTED_DACL
    assert old == 0x80000004 == 2147483652 > LONG_MAX
    with pytest.raises(OverflowError, match="too large to convert to C long"):
        windows_long(old)


@pytest.mark.skipif(os.name == "nt", reason="fake binding; the native test below covers Windows")
@pytest.mark.parametrize("protected", [-2**31, PROTECTED_DACL], ids=["pywin32-signed", "unsigned"])
@pytest.mark.parametrize("folder,ace_flags", [(True, 3), (False, 0)], ids=["folder", "file"])
def test_protect_passes_a_signed_long_with_the_same_low_32_bits(monkeypatch, protected, folder, ace_flags):
    registry, calls = load(monkeypatch, protected=protected)
    registry.protect("C:/scratch/homes", folder)
    [call] = calls
    assert call["info"] == -2147483644 and LONG_MIN <= call["info"] <= LONG_MAX
    assert call["info"] & 0xFFFFFFFF == DACL | PROTECTED_DACL == 0x80000004
    assert (call["name"], call["kind"], call["owner"], call["group"], call["sacl"]) == ("C:/scratch/homes", 1, None,
                                                                                       None, None)
    assert call["aces"] == [(2, ace_flags, FILE_ALL_ACCESS, USER)]  # one grant: the user, inheritance on folders only


@pytest.mark.skipif(os.name == "nt", reason="fake binding; the native test below covers Windows")
@pytest.mark.parametrize("access", [0x80000000, -2**31], ids=["unsigned", "signed"])
def test_problems_masks_are_python_only_and_keep_their_meaning(monkeypatch, access):
    stranger = ((0, 0), access, "S-1-5-21-9-9-9-1002")  # GENERIC_READ for an ordinary account
    registry, _ = load(monkeypatch, aces=[stranger])
    assert registry.problems("C:/scratch/homes") == ["C:/scratch/homes grants access to another account"]
    assert registry.problems("C:/scratch/homes", write_only=True) == ["C:/scratch/homes grants access to another account"]
    registry, _ = load(monkeypatch, aces=[((0, 0), FILE_ALL_ACCESS, USER)])
    assert registry.problems("C:/scratch/homes") == []
    registry, _ = load(monkeypatch, owner="S-1-5-21-9-9-9-1002")
    assert registry.problems("C:/scratch/homes") == ["C:/scratch/homes belongs to another account"]


@pytest.mark.skipif(os.name == "nt", reason="fake binding; the native test below covers Windows")
@pytest.mark.parametrize("owner", ["S-1-5-32-544", "S-1-5-18"], ids=["Administrators", "SYSTEM"])
def test_a_folder_an_administrators_program_made_is_the_users(monkeypatch, owner):
    """Windows gives it to the Administrators group: with that refused, no app ever connected (0.2.106, seen on Windows:
    "Codex hasn't connected.")."""
    registry, _ = load(monkeypatch, owner=owner, aces=[((0, 0), FILE_ALL_ACCESS, USER)])
    assert registry.problems("C:/scratch/homes") == []
    assert registry.problems("C:/scratch/homes", write_only=True) == []
    registry, _ = load(monkeypatch, owner=owner, aces=[((0, 0), FILE_ALL_ACCESS, "S-1-5-21-9-9-9-1002")])
    assert registry.problems("C:/scratch/homes") == ["C:/scratch/homes grants access to another account"]


@pytest.mark.skipif(os.name != "nt", reason="future check: runs only on Windows with pywin32 (not run on this host)")
@pytest.mark.parametrize("folder", [True, False], ids=["folder", "file"])
def test_native_protect_leaves_only_the_user_with_inheritance_blocked(tmp_path, folder):
    sec = pytest.importorskip("win32security")
    ntsecuritycon = pytest.importorskip("ntsecuritycon")
    from saint_elmo_kit.windows_registry import problems, protect, user_sid

    target = tmp_path / "homes"
    target.mkdir() if folder else target.write_text("{}\n", encoding="utf-8")
    protect(target, folder)

    descriptor = sec.GetNamedSecurityInfo(str(target), sec.SE_FILE_OBJECT,
                                          sec.OWNER_SECURITY_INFORMATION | sec.DACL_SECURITY_INFORMATION)
    control, _ = descriptor.GetSecurityDescriptorControl()
    assert control & sec.SE_DACL_PROTECTED
    assert descriptor.GetSecurityDescriptorOwner() == user_sid()
    acl = descriptor.GetSecurityDescriptorDacl()
    assert acl.GetAceCount() == 1
    (kind, ace_flags), mask, sid = acl.GetAce(0)  # PyACL.GetAce: Py_BuildValue("(ll)lN")
    assert kind == sec.ACCESS_ALLOWED_ACE_TYPE and sid == user_sid()
    assert mask & 0xFFFFFFFF == ntsecuritycon.FILE_ALL_ACCESS
    assert ace_flags == (sec.OBJECT_INHERIT_ACE | sec.CONTAINER_INHERIT_ACE if folder else 0)
    assert problems(target) == []
