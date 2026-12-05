import io

import pytest
from PIL import Image

from core.images import ImageRejected, decode_image, encode_mask_png


def to_bytes(image, image_format, **options):
    with io.BytesIO() as buffer:
        image.save(buffer, format=image_format, **options)
        return buffer.getvalue()


def test_exif_orientation_applied():
    image = Image.new("RGB", (40, 20))
    image.paste((255, 0, 0), (0, 0, 20, 10))
    exif = image.getexif()
    exif[0x0112] = 6  # 6 = 顺时针转 90°
    data = to_bytes(image, "JPEG", exif=exif)

    decoded = decode_image(data, max_bytes=10_000_000)

    assert decoded.size == (20, 40)
    assert decoded.mode == "RGBA"
    assert decoded.getpixel((15, 5))[0] > 200
    assert decoded.getpixel((5, 5))[0] < 32


@pytest.mark.parametrize(
    ("data", "max_bytes", "code"),
    [
        (b"more than 10 bytes", 10, "FILE_TOO_LARGE"),
        (b"not image", 10_000, "IMAGE_INVALID"),
        (b"", 10_000, "IMAGE_INVALID"),
    ],
)
def test_limits(data, max_bytes, code):
    with pytest.raises(ImageRejected) as caught:
        decode_image(data, max_bytes=max_bytes)
    assert caught.value.code == code


@pytest.mark.parametrize("size", [(4097, 10), (4001, 4000)])
def test_dimension_limits(size):
    data = to_bytes(Image.new("1", size), "PNG")

    with pytest.raises(ImageRejected) as caught:
        decode_image(data, max_bytes=10**8)
    assert caught.value.code == "IMAGE_TOO_LARGE"


@pytest.mark.parametrize("image_format", ["JPEG", "PNG", "WEBP"])
def test_supported_images_at_limits(image_format):
    data = to_bytes(Image.new("RGB", (40, 20)), image_format)

    decoded = decode_image(data, max_bytes=len(data), max_pixels=800, max_side=40)

    assert decoded.size == (40, 20)
    assert decoded.mode == "RGBA"


def test_unsupported_format():
    data = to_bytes(Image.new("RGB", (40, 20)), "GIF")

    with pytest.raises(ImageRejected) as caught:
        decode_image(data, max_bytes=len(data))
    assert caught.value.code == "IMAGE_INVALID"


def test_truncated_image():
    data = to_bytes(Image.new("RGB", (40, 20)), "JPEG")[:-10]

    with pytest.raises(ImageRejected) as caught:
        decode_image(data, max_bytes=len(data))
    assert caught.value.code == "IMAGE_INVALID"


def test_decompression_bomb_is_too_large(monkeypatch):
    data = to_bytes(Image.new("RGB", (40, 20)), "PNG")
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100)

    with pytest.raises(ImageRejected) as caught:
        decode_image(data, max_bytes=len(data))
    assert caught.value.code == "IMAGE_TOO_LARGE"


def test_encode_mask_png():
    mask = Image.new("RGB", (40, 20), (123, 123, 123))

    with Image.open(io.BytesIO(encode_mask_png(mask))) as decoded:
        assert decoded.format == "PNG"
        assert decoded.mode == "L"
        assert decoded.size == mask.size
        assert decoded.getextrema() == (123, 123)
