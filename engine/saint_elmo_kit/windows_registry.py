"""Restrict registry secrets to the current Windows user, and fail closed on foreign ACLs."""
import ctypes

import ntsecuritycon
import win32api
import win32con
import win32security as sec


def user_sid():
    token = sec.OpenProcessToken(win32api.GetCurrentProcess(), win32con.TOKEN_QUERY)
    return sec.GetTokenInformation(token, sec.TokenUser)[0]


def protect(path, folder):
    acl = sec.ACL()
    flags = 3 if folder else 0  # OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
    acl.AddAccessAllowedAceEx(sec.ACL_REVISION, flags, ntsecuritycon.FILE_ALL_ACCESS, user_sid())
    # Set the DACL and block inheritance. pywin32 reads this as a C long (32-bit signed on Windows), so the protected
    # bit 31 must arrive negative: the positive 0x80000004 overflows.
    security_info = ctypes.c_int32(sec.DACL_SECURITY_INFORMATION | sec.PROTECTED_DACL_SECURITY_INFORMATION).value
    sec.SetNamedSecurityInfo(str(path), sec.SE_FILE_OBJECT, security_info, None, None, acl, None)


def problems(path, *, write_only=False):
    descriptor = sec.GetNamedSecurityInfo(str(path), sec.SE_FILE_OBJECT,
                                         sec.OWNER_SECURITY_INFORMATION | sec.DACL_SECURITY_INFORMATION)
    # SYSTEM and Administrators already control the machine. What an administrator's own programs make can belong to the
    # Administrators group instead of to them (Windows' choice, not Fire's). Ordinary accounts must own and hold nothing.
    trusted = {sec.ConvertSidToStringSid(user_sid()), "S-1-5-18", "S-1-5-32-544"}
    if sec.ConvertSidToStringSid(descriptor.GetSecurityDescriptorOwner()) not in trusted:
        return [f"{path} belongs to another account"]
    acl = descriptor.GetSecurityDescriptorDacl()
    if acl is None:
        return [f"{path} has unrestricted access"]
    mask = 0xD00D0156 if write_only else 0xffffffff
    for index in range(acl.GetAceCount()):
        header, access, *rest = acl.GetAce(index)
        if header[0] != sec.ACCESS_DENIED_ACE_TYPE and access & mask and sec.ConvertSidToStringSid(rest[-1]) not in trusted:
            return [f"{path} grants access to another account"]
    return []
