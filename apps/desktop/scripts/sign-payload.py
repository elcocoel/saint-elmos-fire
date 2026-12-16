"""Stage a desktop feed locally with the same detached Ed25519 envelopes as the Mac feed."""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

src, target, version, seq, dest = sys.argv[1:]
root = Path(__file__).resolve().parents[3]
config = root / "apps/mac/Release.xcconfig"
release = dict(line.split(" = ", 1) for line in config.read_text().splitlines() if " = " in line)
minimum = release["FIRE_MINIMUM_SHELL"]
dest = Path(dest).resolve()
if dest.exists():
    raise SystemExit(f"Output already exists: {dest}")
dest.parent.mkdir(parents=True, exist_ok=True)
signer = Path(os.getenv("SPARKLE_BIN", root / ".gate/mac-app-2/build/SourcePackages/artifacts/sparkle/Sparkle/bin")) / "sign_update"
args = ["--account", "com.dearsaintelmo.fire.payload"]
if os.getenv("FIRE_OFFLINE_KEY"):
    args = ["--ed-key-file", os.environ["FIRE_OFFLINE_KEY"]]


def sign(file):
    return subprocess.check_output([signer, *args, "-p", file], text=True).strip()


with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
    stage = Path(temp) / "feed"
    stage.mkdir()
    archive = stage / f"payload-{target}-{version}.tar.gz"
    subprocess.run(["tar", "--no-xattrs", "--no-acls", "--no-fflags", "-czf", archive, "-C", src, "."],
                   env={**os.environ, "COPYFILE_DISABLE": "1"}, check=True)
    content = dict(target=target, version=version, sequence=int(seq), minimumShell=minimum, bytes=archive.stat().st_size,
                   sha256=hashlib.sha256(archive.read_bytes()).hexdigest(), archiveSignature=sign(archive),
                   # GitHub's latest link twice, as in the Mac manifest (Mac shells need exactly two): the second is a retry.
                   archives=[f"https://github.com/{release['FIRE_RELEASE_REPO']}/releases/latest/download/{archive.name}"] * 2)
    meta = Path(temp) / "metadata"
    meta.write_bytes(json.dumps(content, sort_keys=True, separators=(",", ":")).encode())
    (stage / f"manifest-{target}.json").write_text(json.dumps(dict(content=base64.b64encode(meta.read_bytes()).decode(),
                                                                   signature=sign(meta))) + "\n")
    stage.rename(dest)
