from io import BytesIO

import pytest
from pypdf import PdfWriter
from pypdf.generic import RectangleObject
from reportlab.lib.colors import yellow
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas


@pytest.fixture(scope="session")
def six(tmp_path_factory) -> bytes:
    source = BytesIO()
    pdf = Canvas(source, pagesize=(595, 842), invariant=True)
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    pdf.setFont("STSong-Light", 24)
    pdf.drawString(48, 760, "中文页面")
    pdf.showPage()

    pdf.setPageSize((480, 300))
    pdf.setFillColorRGB(0, 0, 1)
    pdf.rect(0, 280, 20, 20, fill=1, stroke=0)
    pdf.drawString(30, 280, "Landscape")
    pdf.acroForm.textfield(
        name="sample", value="Visible form value", x=100, y=110, width=180, height=32,
        fillColor=yellow, fontSize=14,
    )
    pdf.showPage()

    pdf.setPageSize((595, 842))
    pdf.setFillColorRGB(1, 0, 0)
    pdf.rect(0, 0, 20, 20, fill=1, stroke=0)
    pdf.drawString(30, 40, "Rotated page")
    pdf.showPage()

    pdf.setPageSize((360, 480))
    pdf.setFillColorRGB(1, 0, 0)
    pdf.rect(0, 0, 360, 480, fill=1, stroke=0)
    pdf.setFillColorRGB(0, 1, 0)
    pdf.rect(30, 40, 300, 400, fill=1, stroke=0)
    pdf.setFillColorRGB(0, 0, 0)
    pdf.drawString(60, 250, "Visible CropBox")
    pdf.showPage()

    for size in [(2000, 72), (1201, 1200)]:
        pdf.setPageSize(size)
        pdf.drawString(10, 30, "Large page")
        pdf.showPage()
    pdf.save()

    writer = PdfWriter(clone_from=source)
    writer.pages[2].rotate(90)
    writer.pages[3].cropbox = RectangleObject((30, 40, 330, 440))
    path = tmp_path_factory.mktemp("pdf") / "six_pages.pdf"
    writer.write(path)
    return path.read_bytes()


@pytest.fixture(scope="session")
def locked(tmp_path_factory, six) -> bytes:
    writer = PdfWriter(clone_from=BytesIO(six))
    writer.encrypt("1234")
    path = tmp_path_factory.mktemp("pdf") / "locked.pdf"
    writer.write(path)
    return path.read_bytes()


@pytest.fixture(scope="session")
def broken(tmp_path_factory, six) -> bytes:
    path = tmp_path_factory.mktemp("pdf") / "broken.pdf"
    path.write_bytes(six[:32])
    return path.read_bytes()
