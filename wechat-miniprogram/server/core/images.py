# ported from server.py (desktop)
import io

from PIL import Image, ImageOps


class ImageRejected(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def decode_image(
    data: bytes,
    *,
    max_bytes: int,
    max_pixels: int = 16_000_000,
    max_side: int = 4096,
) -> Image.Image:
    if len(data) > max_bytes:
        raise ImageRejected("FILE_TOO_LARGE")

    try:
        with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > max_pixels or max(image.size) > max_side:
                raise ImageRejected("IMAGE_TOO_LARGE")
            return ImageOps.exif_transpose(image).convert("RGBA")
    except Image.DecompressionBombError:
        raise ImageRejected("IMAGE_TOO_LARGE") from None
    except (OSError, SyntaxError, ValueError):
        raise ImageRejected("IMAGE_INVALID") from None


def encode_mask_png(mask: Image.Image) -> bytes:
    if mask.mode != "L":
        mask = mask.convert("L")
    with io.BytesIO() as output:
        mask.save(output, format="PNG")
        return output.getvalue()
