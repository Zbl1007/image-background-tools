from io import BytesIO
from unittest.mock import Mock

import pypdfium2 as pdfium
import pytest
from PIL import Image
from pdf_fixtures import broken, locked, six
from pypdf import PdfWriter
from pypdfium2 import raw as pdfium_c

from core.pdf_render import (
    LongPlan,
    PdfError,
    PdfInfo,
    inspect,
    open_document,
    page_size_points,
    parse_pages,
    plan_long,
    render_long,
    render_page,
)


def test_inspect_counts(six):
    assert inspect(six) == PdfInfo(False, 6)


def test_locked(locked):
    assert inspect(locked) == PdfInfo(True, None)
    assert inspect(locked, "1234") == PdfInfo(True, 6)

    with pytest.raises(PdfError) as required:
        open_document(locked, None)
    assert required.value.code == "PDF_PASSWORD_REQUIRED"

    for password in ["0000", "", "1234\x00wrong", "\ud800"]:
        with pytest.raises(PdfError) as wrong:
            inspect(locked, password)
        assert wrong.value.code == "PDF_PASSWORD_WRONG"
        assert wrong.value.message == "密码不正确，请重新输入。"
        assert wrong.value.extra == {}


def test_broken(broken):
    with pytest.raises(PdfError) as error:
        inspect(broken)
    assert error.value.code == "PDF_INVALID"


def test_zero_page_pdf_after_password_error(locked):
    with pytest.raises(PdfError) as wrong:
        inspect(locked, "0000")
    assert wrong.value.code == "PDF_PASSWORD_WRONG"

    with BytesIO() as empty:
        PdfWriter().write(empty)
        with pytest.raises(PdfError) as invalid:
            inspect(empty.getvalue())
    assert invalid.value.code == "PDF_INVALID"


@pytest.mark.parametrize("form_type", [pdfium_c.FORMTYPE_XFA_FULL, pdfium_c.FORMTYPE_XFA_FOREGROUND])
def test_xfa(monkeypatch, six, form_type):
    monkeypatch.setattr(pdfium.PdfDocument, "get_formtype", lambda self: form_type)

    with pytest.raises(PdfError) as error:
        inspect(six)
    assert error.value.code == "PDF_XFA_UNSUPPORTED"


@pytest.mark.parametrize(
    "text,expected",
    [("1-3, 5", [1, 2, 3, 5]), ("5，1-2,2", [1, 2, 5]), (None, [1, 2, 3, 4, 5, 6])],
)
def test_parse_pages(text, expected):
    assert parse_pages(text, 6) == expected


@pytest.mark.parametrize("text", ["0", "3-1", "7"])
def test_parse_pages_out_of_range(text):
    with pytest.raises(PdfError) as error:
        parse_pages(text, 6)
    assert error.value.code == "PAGE_RANGE_INVALID"
    assert error.value.message == "页码须在 1–6 之间，范围须从小到大。"


@pytest.mark.parametrize("text", ["a", "1--2", "", "1,", "１", "0" * 2000 + "1"])
def test_parse_pages_invalid(text):
    with pytest.raises(PdfError) as error:
        parse_pages(text, 6)
    assert error.value.code == "PAGE_RANGE_INVALID"
    assert error.value.message == "页码格式不正确，请使用 1-3, 5 这样的写法。"


@pytest.mark.parametrize("text", [None, "1-101", "1-100,101"])
def test_too_many_pages(text):
    with pytest.raises(PdfError) as error:
        parse_pages(text, 101)
    assert error.value.code == "PDF_TOO_MANY_PAGES"
    assert error.value.message == "每次最多转换 100 页，请用「指定页码」分批转换。"


def test_custom_page_limit_applies_after_deduplication():
    assert parse_pages("103， 101 - 103, 101", 103, max_pages=3) == [101, 102, 103]
    with pytest.raises(PdfError) as error:
        parse_pages("100-103", 103, max_pages=3)
    assert error.value.code == "PDF_TOO_MANY_PAGES"


def test_rotated_page_size(six):
    with open_document(six, None) as doc:
        width, height = page_size_points(doc, 1)
        assert page_size_points(doc, 2) == (480, 300)
        assert page_size_points(doc, 3) == (height, width)
        assert page_size_points(doc, 4) == (300, 400)


@pytest.mark.parametrize("dpi", [200, 150])
def test_render_page_dpi(six, dpi):
    with open_document(six, None) as doc:
        rendered = render_page(doc, 1, dpi, "png")

    assert (rendered.width, rendered.height) == (round(595 * dpi / 72), round(842 * dpi / 72))
    assert rendered.mime == "image/png"
    with Image.open(BytesIO(rendered.data)) as image:
        assert image.format == "PNG"
        assert image.size == (rendered.width, rendered.height)
        assert image.getpixel((0, 0)) == (255, 255, 255)


def test_render_rotated_and_cropped_pages(six):
    with open_document(six, None) as doc:
        rotated = render_page(doc, 3, 72, "png")
        cropped = render_page(doc, 4, 72, "png")

    with Image.open(BytesIO(rotated.data)) as image:
        assert image.size == (842, 595)
        assert image.getpixel((10, 10)) == (255, 0, 0)
        assert image.getpixel((10, 584)) == (255, 255, 255)
    with Image.open(BytesIO(cropped.data)) as image:
        assert image.size == (300, 400)
        assert image.getpixel((0, 0)) == (0, 255, 0)
        assert image.getpixel((299, 399)) == (0, 255, 0)


def test_render_acroform(six):
    with open_document(six, None) as doc:
        rendered = render_page(doc, 2, 72, "png")

    with Image.open(BytesIO(rendered.data)) as image:
        assert image.getpixel((270, 174)) == (255, 255, 0)


def test_render_page_jpeg_quality(six):
    with open_document(six, None) as doc:
        rendered = render_page(doc, 2, 150, "jpeg")

    assert rendered.mime == "image/jpeg"
    with BytesIO() as reference, Image.new("RGB", (1, 1), "white") as blank:
        blank.save(reference, format="JPEG", quality=90)
        with Image.open(reference) as expected, Image.open(BytesIO(rendered.data)) as image:
            assert image.format == "JPEG"
            assert image.size == (1000, 625)
            assert image.getpixel((999, 624)) == (255, 255, 255)
            assert image.quantization == expected.quantization


@pytest.mark.parametrize("page", [5, 6])
def test_page_too_large(monkeypatch, six, page):
    rasterize = Mock(side_effect=AssertionError("Oversized pages must be rejected before rendering"))
    monkeypatch.setattr(pdfium_c, "FPDF_RenderPageBitmap", rasterize)

    with open_document(six, None) as doc, pytest.raises(PdfError) as error:
        render_page(doc, page, 300, "png")

    assert error.value.code == "PDF_PAGE_TOO_LARGE"
    assert error.value.message == f"第 {page} 页按所选清晰度超过 2500 万像素，请降低清晰度。"
    rasterize.assert_not_called()


@pytest.mark.parametrize("sizes", [[(595, 842)] * 30, [(1, 1)] * 9])
def test_plan_long_and_suggestion(sizes):
    height = round(842 * 1200 / 595)
    assert plan_long([(595, 842)] * 3, 1200, 14) == LongPlan(1200, height * 3 + 28, [height] * 3, 14)
    with pytest.raises(PdfError) as error:
        plan_long(sizes, 2048, 0)

    assert error.value.code == "LONG_IMAGE_TOO_LARGE"
    width = error.value.extra["suggestedMaxWidth"]
    assert 0 < width < 2048
    assert error.value.message == (
        "长图超过高度 20000 px 或总计 2400 万像素的上限。"
        f"可将宽度调为 {width} px 或更小，也可减少页数或间距。"
    )
    plan = plan_long(sizes, width, 0)
    assert plan.height <= 20000
    assert plan.width * plan.height <= 24_000_000
    with pytest.raises(PdfError) as next_width:
        plan_long(sizes, width + 1, 0)
    assert next_width.value.code == "LONG_IMAGE_TOO_LARGE"


def test_plan_long_no_width_fits():
    with pytest.raises(PdfError) as error:
        plan_long([(1, 20001)], 2048, 0)
    assert error.value.code == "LONG_IMAGE_TOO_LARGE"
    assert error.value.extra == {"suggestedMaxWidth": 0}
    assert error.value.message == (
        "长图超过高度 20000 px 或总计 2400 万像素的上限。请减少页数或页间距后重试。"
    )


@pytest.mark.parametrize("width,gap", [(0, 0), (2049, 0), (1, -1), (1, 501)])
def test_plan_long_invalid_options(width, gap):
    with pytest.raises(PdfError) as error:
        plan_long([(595, 842)], width, gap)
    assert error.value.code == "PAGE_RANGE_INVALID"


def test_render_long(six):
    with open_document(six, None) as doc:
        plan = plan_long([page_size_points(doc, page) for page in [2, 3]], 120, 14)
        rendered = render_long(doc, [2, 3], plan, "png", lambda: False)

    assert rendered is not None
    assert rendered.mime == "image/png"
    assert (rendered.width, rendered.height) == (120, 174)
    with Image.open(BytesIO(rendered.data)) as image:
        assert image.size == (rendered.width, rendered.height)
        assert image.getpixel((1, 1)) == (0, 0, 255)
        with image.crop((0, 75, 120, 89)) as gap:
            assert gap.getextrema() == ((255, 255),) * 3
        assert image.getpixel((1, 90)) == (255, 0, 0)


@pytest.mark.parametrize("checks,rendered_pages", [([True], 0), ([False, True], 1)])
def test_render_long_cancel(monkeypatch, six, checks, rendered_pages):
    rasterize = Mock(wraps=pdfium_c.FPDF_RenderPageBitmap)
    monkeypatch.setattr(pdfium_c, "FPDF_RenderPageBitmap", rasterize)
    cancelled = Mock(side_effect=checks)
    with open_document(six, None) as doc:
        plan = plan_long([page_size_points(doc, page) for page in [1, 2]], 120, 0)
        assert render_long(doc, [1, 2], plan, "jpeg", cancelled) is None

    assert rasterize.call_count == rendered_pages
    assert cancelled.call_count == len(checks)
