"""Windows path and file-URI handling shared by the engine and its shipped bridges."""
import ntpath
from pathlib import PureWindowsPath
import re
from urllib.parse import unquote, urlsplit

_DRIVE = re.compile(r"^[a-zA-Z]:/")
_PREFIX = r"(?:[A-Za-z]:[\\/]|\\\\|//)"
_WORD = re.compile(r"""(?<![\w./\\-])(?:"(""" + _PREFIX + r"""[^"\n]+)"|'(""" + _PREFIX +
                   r"""[^'\n]+)'|`(""" + _PREFIX + r"""[^`\n]+)`|<(""" + _PREFIX +
                   r"""[^<>\n]+)>|(""" + _PREFIX + r"""[^\s"'\x60<>()\[\]{}|;,*?]+))""")


def absolute(value):
    if not isinstance(value, str):
        return None
    value = value.strip().replace("\\", "/")
    if any(ord(c) < 32 for c in value) or value.startswith(("//?/", "//./")):
        return None
    if not (_DRIVE.match(value) or value.startswith("//")):
        return None
    drive, rest = ntpath.splitdrive(value)
    if not drive or (drive.startswith("//") and len(drive.strip("/").split("/")) != 2):
        return None
    if any(part == ".." or part.endswith((".", " ")) or ":" in part or PureWindowsPath(part).is_reserved()
           for part in rest.split("/") if part not in ("", ".")):
        return None
    return ntpath.normpath(value).replace("\\", "/")


def from_uri(value):
    parsed = urlsplit(value)
    if parsed.scheme != "file" or parsed.username or parsed.password:
        return None
    path = unquote(parsed.path)
    if parsed.netloc and parsed.netloc.lower() != "localhost":
        path = "//" + parsed.netloc + path
    elif path.startswith("/") and _DRIVE.match(path[1:]):
        path = path[1:]
    return absolute(path)


def to_uri(value):
    path = absolute(str(value))
    if path is None:
        raise ValueError("Expected an absolute Windows path")
    return PureWindowsPath(path).as_uri()


def share(value):
    """The network share a path is on (``//host/share``, in one case), or None: a drive's path, or no path at all."""
    path = absolute(value)
    return ntpath.normcase(ntpath.splitdrive(path)[0]) if path and path.startswith("//") else None


def contains(folder, path):
    folder, path = absolute(folder), absolute(path)
    if not folder or not path:
        return False
    try:
        return ntpath.normcase(ntpath.commonpath([folder, path])) == ntpath.normcase(folder)
    except ValueError:  # different drives
        return False


def mentioned(text):
    for match in _WORD.finditer(text):
        value = next(group for group in match.groups() if group)
        yield value.rstrip(".,:;!?") if match.group(5) else value
