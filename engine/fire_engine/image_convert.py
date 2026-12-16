"""Decode a user-selected image in a separate, time-bounded process."""
from pathlib import Path
import sys
from PIL import Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener

if __name__ == "__main__":
    source, out, fmt = sys.argv[1:]
    register_heif_opener()
    try:
        image = Image.open(source)
    except UnidentifiedImageError:
        import rawpy
        with rawpy.imread(source) as raw:
            image = Image.fromarray(raw.postprocess(use_camera_wb=True))
    with image:
        result = ImageOps.exif_transpose(image)
        if fmt == "jpeg":
            result = result.convert("RGB")
        result.save(Path(out), format=fmt)
