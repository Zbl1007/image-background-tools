"""PDF rasterization. Callers serialize PDFium access within each process."""

import re
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from io import BytesIO
from math import inf
from threading import Lock
from typing import Literal

import pypdfium2 as pdfium
from PIL import Image
from pypdfium2 import raw as pdfium_c

from app.errors import MESSAGES


_PAGE_PART = re.compile(r"\s*([0-9]+)\s*(?:-\s*([0-9]+)\s*)?")
PDFIUM_LOCK = Lock()


class PdfError(Exception):
    def __init__(self, code: str, message: str | None = None, **extra) -> None:
        self.code = code
        self.message = MESSAGES[code] if message is None else message
        self.extra = extra
        super().__init__(self.message)


@dataclass
class PdfInfo:
    encrypted: bool
    page_count: int | None


@dataclass
class LongPlan:
    width: int
    height: int
    heights: list[int]
    gap: int


@dataclass
class Rendered:
    data: bytes
    width: int
    height: int
    mime: str
    thumbnail: bytes | None = None


def inspect(data: bytes, password: str | None = None) -> PdfInfo:
    try:
        with open_document(data, password) as doc:
            encrypted = pdfium_c.FPDF_GetSecurityHandlerRevision(doc) >= 0
            page_count = None if encrypted and password is None else len(doc)
            return PdfInfo(encrypted, page_count)
    except PdfError as error:
        if error.code == "PDF_PASSWORD_REQUIRED":
            return PdfInfo(True, None)
        raise


def open_document(data: bytes, password: str | None) -> pdfium.PdfDocument:
    """Open a document. The caller owns the returned handle."""
    # PDFium accepts a C string and would otherwise treat a NUL as the end.
    if password is not None and "\x00" in password:
        raise PdfError("PDF_PASSWORD_WRONG")
    try:
        password_bytes = None if password is None else password.encode("utf-8")
    except UnicodeEncodeError:
        raise PdfError("PDF_PASSWORD_WRONG") from None

    handle = pdfium_c.FPDF_LoadMemDocument64(data, len(data), password_bytes)
    if not handle:
        if pdfium_c.FPDF_GetLastError() == pdfium_c.FPDF_ERR_PASSWORD:
            code = "PDF_PASSWORD_REQUIRED" if password is None else "PDF_PASSWORD_WRONG"
            raise PdfError(code)
        raise PdfError("PDF_INVALID")
    # The finalizer keeps the handle alive until PDFium is done reading these bytes.
    handle.input_bytes = data
    doc = pdfium.PdfDocument(handle)

    try:
        form_type = doc.get_formtype()
        if form_type in (pdfium_c.FORMTYPE_XFA_FULL, pdfium_c.FORMTYPE_XFA_FOREGROUND):
            raise PdfError("PDF_XFA_UNSUPPORTED")
        # PDFium can open a zero-page document without updating its last error.
        if len(doc) == 0:
            raise PdfError("PDF_INVALID")
        if form_type == pdfium_c.FORMTYPE_ACRO_FORM:
            doc.init_forms()
    except pdfium.PdfiumError:
        doc.close()
        raise PdfError("PDF_INVALID") from None
    except PdfError:
        doc.close()
        raise
    return doc


def _page_limit_error(max_pages: int) -> PdfError:
    return PdfError("PDF_TOO_MANY_PAGES", f"每次最多转换 {max_pages} 页，请用「指定页码」分批转换。")


def parse_pages(text: str | None, page_count: int, max_pages: int = 100) -> list[int]:
    if text is None:
        if page_count > max_pages:
            raise _page_limit_error(max_pages)
        return list(range(1, page_count + 1))

    text = text.strip()
    if not text or len(text) > 2000:
        raise PdfError("PAGE_RANGE_INVALID")

    pages: set[int] = set()
    for part in text.replace("，", ",").split(","):
        match = _PAGE_PART.fullmatch(part)
        if match is None:
            raise PdfError("PAGE_RANGE_INVALID")
        first, last = match.groups()
        start, end = int(first), int(last or first)
        if start < 1 or end < start or end > page_count:
            raise PdfError(
                "PAGE_RANGE_INVALID", f"页码须在 1–{page_count} 之间，范围须从小到大。"
            )
        if end - start + 1 > max_pages:
            raise _page_limit_error(max_pages)
        pages.update(range(start, end + 1))
        if len(pages) > max_pages:
            raise _page_limit_error(max_pages)
    return sorted(pages)


def _valid_size(width: float, height: float) -> bool:
    return 0 < width < inf and 0 < height < inf


def page_size_points(doc, page: int) -> tuple[float, float]:
    try:
        # PDFium's effective page size includes the CropBox and intrinsic rotation.
        width, height = doc.get_page_size(page - 1)
    except pdfium.PdfiumError:
        raise PdfError("PDF_INVALID") from None
    if not _valid_size(width, height):
        raise PdfError("PDF_INVALID")
    return width, height


def plan_long(
    sizes: list[tuple[float, float]],
    width: int,
    gap: int,
    max_height: int = 20000,
    max_pixels: int = 24_000_000,
) -> LongPlan:
    if type(width) is not int or not 1 <= width <= 2048:
        raise PdfError("PAGE_RANGE_INVALID", "长图宽度须为 1–2048 的整数像素。")
    if type(gap) is not int or not 0 <= gap <= 500:
        raise PdfError("PAGE_RANGE_INVALID", "页间距须为 0–500 的整数像素。")
    if not sizes or any(not _valid_size(w, h) for w, h in sizes):
        raise PdfError("PDF_INVALID")

    gap_height = gap * (len(sizes) - 1)

    def layout(at_width: int) -> LongPlan:
        heights = [max(1, round(h * at_width / w)) for w, h in sizes]
        return LongPlan(at_width, sum(heights) + gap_height, heights, gap)

    def fits(plan: LongPlan) -> bool:
        return plan.height <= max_height and plan.width * plan.height <= max_pixels

    plan = layout(width)
    if fits(plan):
        return plan

    # Both height and pixel count are nondecreasing in width. Zero means no fit.
    low, high = 0, width - 1
    while low < high:
        middle = (low + high + 1) // 2
        if fits(layout(middle)):
            low = middle
        else:
            high = middle - 1

    if low == 0:
        raise PdfError("LONG_IMAGE_TOO_LARGE", suggestedMaxWidth=0)
    raise PdfError(
        "LONG_IMAGE_TOO_LARGE",
        "长图超过高度 20000 px 或总计 2400 万像素的上限。"
        f"可将宽度调为 {low} px 或更小，也可减少页数或间距。",
        suggestedMaxWidth=low,
    )


def _raster_page(doc, page: int, width: int, height: int) -> Image.Image:
    try:
        with (
            closing(doc[page - 1]) as source,
            closing(pdfium.PdfBitmap.new_native(width, height, pdfium_c.FPDFBitmap_BGR)) as bitmap,
        ):
            bitmap.fill_rect((255, 255, 255, 255), 0, 0, width, height)
            # Render to the planned integer size. PdfPage.render would ceil each axis.
            args = (bitmap, source, 0, 0, width, height, 0, pdfium_c.FPDF_ANNOT)
            pdfium_c.FPDF_RenderPageBitmap(*args)
            if source.formenv:
                pdfium_c.FPDF_FFLDraw(source.formenv, *args)
            return bitmap.to_pil()
    except pdfium.PdfiumError:
        raise PdfError("PDF_INVALID") from None


def _encode(image: Image.Image, fmt: Literal["png", "jpeg"], *, preview_bounds: tuple[int, int]) -> Rendered:
    with BytesIO() as output:
        if fmt == "jpeg":
            image.save(output, format="JPEG", quality=90)
        else:
            image.save(output, format="PNG")
        rendered = Rendered(output.getvalue(), image.width, image.height, f"image/{fmt}")

    # Reuse the raster after encoding the original to avoid decoding it again on each phone.
    try:
        image.thumbnail(preview_bounds, Image.Resampling.LANCZOS)
        with BytesIO() as preview:
            image.save(preview, format="JPEG", quality=80)
            rendered.thumbnail = preview.getvalue()
    except OSError:
        # The full result is already encoded and remains usable without a thumbnail.
        pass
    return rendered


def render_source_thumbnail(doc, page: int) -> bytes:
    width, height = page_size_points(doc, page)
    scale = 240 / max(width, height)
    with _raster_page(doc, page, max(1, round(width * scale)), max(1, round(height * scale))) as image:
        with BytesIO() as preview:
            image.save(preview, format="JPEG", quality=80)
            return preview.getvalue()


def page_size_pixels(doc, page: int, dpi: int) -> tuple[int, int]:
    w, h = page_size_points(doc, page)
    scale = dpi / 72
    width, height = max(1, round(w * scale)), max(1, round(h * scale))
    if width * height > 25_000_000 or max(width, height) > 8192:
        raise PdfError(
            "PDF_PAGE_TOO_LARGE", f"第 {page} 页按所选清晰度超过 2500 万像素，请降低清晰度。"
        )
    return width, height


def render_page(doc, page: int, dpi: int, fmt: Literal["png", "jpeg"]) -> Rendered:
    width, height = page_size_pixels(doc, page, dpi)
    with _raster_page(doc, page, width, height) as image:
        return _encode(image, fmt, preview_bounds=(360, 360))


def render_long(doc, pages: list[int], plan: LongPlan, fmt, cancelled: Callable[[], bool]) -> Rendered | None:
    if cancelled():
        return None

    with Image.new("RGB", (plan.width, plan.height), "white") as image:
        y = 0
        for index, (page, height) in enumerate(zip(pages, plan.heights, strict=True)):
            if index > 0 and cancelled():
                return None
            with _raster_page(doc, page, plan.width, height) as part:
                image.paste(part, (0, y))
            y += height + plan.gap
        return _encode(image, fmt, preview_bounds=(360, 1440))
