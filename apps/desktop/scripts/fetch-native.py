"""Extract only regular files from the pinned native runtime release archives.

A pin is ``[url, sha256]`` (the whole archive into ``<dest>/<name>``) or ``{url, sha256, files}``: only the listed
members, each checked against its own sha256, flat into ``<dest>/<name>`` (Microsoft's C++ runtime from its VS package).
"""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

target, dest = sys.argv[1:]
pins = json.loads(Path(__file__).with_name("native-pins.json").read_text())
for name, pin in pins[target].items():
    url, digest = (pin["url"], pin["sha256"]) if isinstance(pin, dict) else pin
    with tempfile.TemporaryFile() as archive:
        with urllib.request.urlopen(url, timeout=120) as resp:
            shutil.copyfileobj(resp, archive)
        archive.seek(0)
        if hashlib.file_digest(archive, "sha256").hexdigest() != digest:
            raise RuntimeError("Native runtime hash mismatch")
        archive.seek(0)
        root = Path(dest) / name
        root.mkdir(parents=True, exist_ok=True)
        if isinstance(pin, dict):
            with zipfile.ZipFile(archive) as z:
                for member, want in pin["files"].items():
                    data = z.read(member)
                    if hashlib.sha256(data).hexdigest() != want:
                        raise RuntimeError(f"Native runtime hash mismatch: {member}")
                    (root / Path(member).name).write_bytes(data)
        elif url.endswith(".zip"):
            with zipfile.ZipFile(archive) as z:
                for member in z.infolist():
                    path = root / member.filename
                    if not path.resolve().is_relative_to(root.resolve()):
                        raise ValueError(member.filename)
                    z.extract(member, root)
                    if target.startswith("linux") and path.name == "speech" and path.is_file():
                        path.chmod(0o755)
        else:
            with tarfile.open(fileobj=archive) as tar:
                # Materialize library aliases in the regular-file-only signed payload.
                for m in tar:
                    path = root / m.name
                    if not path.resolve().is_relative_to(root.resolve()):
                        raise ValueError(m.name)
                    if m.isfile() or m.issym() or m.islnk():
                        path.parent.mkdir(parents=True, exist_ok=True)
                        with tar.extractfile(m) as src, path.open("wb") as dst:
                            shutil.copyfileobj(src, dst)
                        path.chmod(0o755)
        print(target, name, digest)
