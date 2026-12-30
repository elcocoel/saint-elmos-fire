"""Extract the pinned uv executable for an installer or a standalone bootstrap."""
import hashlib
import json
from pathlib import Path
import os
import shutil
import tarfile
import tempfile
import urllib.request
import zipfile

from fire_engine.desktop_platform import download_tls_context


def fetch(target, destination):
    pins = json.loads((Path(__file__).parent / "boxes/uv-desktop.json").read_bytes())
    archive_name, digest = pins[target]
    url = f"https://github.com/astral-sh/uv/releases/download/{pins['version']}/{archive_name}"
    folder = Path(destination)
    folder.mkdir(exist_ok=True, parents=True)
    windows = target.startswith("win-")
    binary = folder / ("uv.exe" if windows else "uv")
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        output = Path(tmp) / binary.name
        with tempfile.TemporaryFile() as archive:
            with urllib.request.urlopen(url, timeout=120, context=download_tls_context()) as response:
                shutil.copyfileobj(response, archive)
            archive.seek(0)
            if hashlib.file_digest(archive, "sha256").hexdigest() != digest:
                raise ValueError("uv archive digest mismatch")
            archive.seek(0)
            with output.open("wb") as dst:
                if windows:
                    with zipfile.ZipFile(archive) as z, z.open("uv.exe") as src:
                        shutil.copyfileobj(src, dst)
                else:
                    with tarfile.open(fileobj=archive) as tar:
                        member = next(m for m in tar if m.isfile() and Path(m.name).name == "uv")
                        with tar.extractfile(member) as src:
                            shutil.copyfileobj(src, dst)
        output.chmod(0o755)
        os.replace(output, binary)
    return binary
