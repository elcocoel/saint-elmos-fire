"""Windows' own folder window, the one its file windows are (IFileOpenDialog, FOS_PICKFOLDERS), as a small program of its
own: ``python -m fire_engine.desktop_folder_window <start folder> <title> <app id>`` prints the folder chosen, or nothing
when the user cancels. desktop_platform.folder_dialog runs it and reads the answer. .NET Framework's
FolderBrowserDialog, which PowerShell offers, is the folder tree from Windows 95.

learn.microsoft.com/windows/win32/api/shobjidl_core/nn-shobjidl_core-ifileopendialog; the numbers below are each
method's place in shobjidl_core.h."""
import sys
import uuid

FILE_OPEN_DIALOG = "DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7"
I_FILE_OPEN_DIALOG = "D57C7288-D4AD-4768-BE02-9D969532D960"
I_SHELL_ITEM = "43826D1E-E718-42EE-BC55-A1E261C37BFE"
RELEASE, SHOW, SET_OPTIONS, GET_OPTIONS, SET_FOLDER, SET_TITLE, GET_RESULT = 2, 3, 9, 10, 12, 17, 20
GET_DISPLAY_NAME = 5  # IShellItem's
PICK_FOLDERS, FORCE_FILE_SYSTEM = 0x20, 0x40
FILE_SYSTEM_PATH = 0x80058000
CANCELLED = 0x800704C7


def pick(start, title, app_id):
    """The folder chosen, or None when cancelled. OSError when the window can't open."""
    import ctypes
    from ctypes import POINTER, byref, c_uint, c_void_p, c_wchar_p

    ole32, shell32 = ctypes.WinDLL("ole32"), ctypes.WinDLL("shell32")
    guid = lambda text: ctypes.create_string_buffer(uuid.UUID(text).bytes_le, 16)  # noqa: E731

    def call(thing, method, *args):
        table = ctypes.cast(thing, POINTER(POINTER(c_void_p))).contents
        kinds = [c_uint if isinstance(arg, int) else c_wchar_p if isinstance(arg, str) else c_void_p for arg in args]
        return ctypes.WINFUNCTYPE(c_uint, c_void_p, *kinds)(table[method])(thing, *args)

    def done(result):
        if result & 0x80000000:
            raise OSError(f"the folder window: 0x{result:08x}")

    # In the taskbar the window is Fire's (main.cjs setAppUserModelId), not Python's.
    shell32.SetCurrentProcessExplicitAppUserModelID(c_wchar_p(app_id))
    # As sharp as the desktop's other windows at 125% and more (per monitor, version 2).
    ctypes.WinDLL("user32").SetProcessDpiAwarenessContext(c_void_p(-4))
    done(ole32.CoInitializeEx(None, 2) & 0xFFFFFFFF)  # COINIT_APARTMENTTHREADED, as a window needs
    dialog, folder, chosen, name, options = c_void_p(), c_void_p(), c_void_p(), c_void_p(), c_uint()
    done(ole32.CoCreateInstance(guid(FILE_OPEN_DIALOG), None, 1, guid(I_FILE_OPEN_DIALOG), byref(dialog)) & 0xFFFFFFFF)
    done(call(dialog, GET_OPTIONS, byref(options)))
    done(call(dialog, SET_OPTIONS, options.value | PICK_FOLDERS | FORCE_FILE_SYSTEM))
    done(call(dialog, SET_TITLE, title))
    # A start folder that is gone is no reason not to open: Windows then starts where it was last.
    if not shell32.SHCreateItemFromParsingName(c_wchar_p(start), None, guid(I_SHELL_ITEM), byref(folder)):
        call(dialog, SET_FOLDER, folder)
        call(folder, RELEASE)
    shown = call(dialog, SHOW, None)
    if shown == CANCELLED:
        return None
    done(shown)
    done(call(dialog, GET_RESULT, byref(chosen)))
    done(call(chosen, GET_DISPLAY_NAME, FILE_SYSTEM_PATH, byref(name)))
    return ctypes.wstring_at(name)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    print(pick(*sys.argv[1:4]) or "")
