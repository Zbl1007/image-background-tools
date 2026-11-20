"""Small, deterministic documents exercising complete-page rasterization."""
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor
from pypdf import PdfReader, PdfWriter
from pypdf.generic import RectangleObject

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'tmp/pdfs'
OUT.mkdir(parents=True, exist_ok=True)
pdfmetrics.registerFont(TTFont('PDFChinese', '/System/Library/Fonts/Supplemental/Arial Unicode.ttf'))
source = OUT / 'source.pdf'
c = canvas.Canvas(str(source), pagesize=(360, 480))

def corners(width, height):
    for x, y, color in [(0, height-18, '#ff0000'), (width-18, height-18, '#00ff00'), (0, 0, '#0000ff'), (width-18, 0, '#ffcc00')]:
        c.setFillColor(HexColor(color)); c.rect(x, y, 18, 18, fill=1, stroke=0)

corners(360, 480)
c.setFillColor(HexColor('#386349')); c.setFont('PDFChinese', 22); c.drawString(30, 420, '整页转换测试')
c.setFillColor(HexColor('#242a26')); c.setFont('Helvetica', 12); c.drawString(30, 393, 'Complete page - text, table and chart')
c.setFont('PDFChinese', 12); c.drawString(30, 363, '中文内容、四角标记与页面边距均应保留。')
for index, height in enumerate([50, 100, 70, 135]):
    c.setFillColor(HexColor('#386349')); c.rect(35+index*65, 180, 40, height, fill=1, stroke=0)
for y in [60, 90, 120, 150]: c.line(30, y, 330, y)
for x in [30, 130, 230, 330]: c.line(x, 60, x, 150)
c.setFont('PDFChinese', 12); c.drawString(40, 130, '项目'); c.drawString(140, 130, '数量'); c.drawString(240, 130, '状态')
c.setFont('Helvetica', 11); c.drawString(40, 100, 'Sample A'); c.drawString(140, 100, '12'); c.drawString(240, 100, 'Ready')
c.showPage()
c.setPageSize((480, 300)); corners(480, 300)
c.setFillColor(HexColor('#242a26')); c.setFont('Helvetica', 18); c.drawString(30, 255, 'LANDSCAPE PAGE')
c.drawImage(str(ROOT/'output/playwright/portrait-closeup.jpg'), 30, 55, width=300, height=169, preserveAspectRatio=True)
c.setFont('Helvetica', 11); c.drawString(345, 140, 'Original image'); c.showPage()
c.setPageSize((240, 360)); corners(240, 360)
c.setFillColor(HexColor('#242a26')); c.setFont('Helvetica', 18); c.drawString(30, 270, 'ROTATED 90'); c.showPage()
c.setPageSize((360, 480)); corners(360, 480)
c.setFillColor(HexColor('#242a26')); c.setFont('Helvetica', 18); c.drawString(30, 420, 'FORM AND ANNOTATION')
c.acroForm.textfield(name='sample', value='VISIBLE FORM VALUE', x=30, y=335, width=300, height=30, fontSize=14)
c.setStrokeColor(HexColor('#a23930')); c.rect(30, 250, 300, 60)
c.setFont('Helvetica', 13); c.drawString(45, 275, 'This entire box must be visible.'); c.showPage()
c.setPageSize((360, 480)); c.showPage()
c.setPageSize((360, 480)); c.setFillColor(HexColor('#386349')); c.rect(30, 40, 300, 400, fill=1, stroke=0)
c.setFillColor(HexColor('#ffffff')); c.setFont('Helvetica', 20); c.drawString(60, 250, 'VISIBLE CROP BOX'); c.showPage(); c.save()

reader=PdfReader(source); writer=PdfWriter(); writer.clone_document_from_reader(reader)
writer.pages[2].rotate(90); writer.pages[5].cropbox=RectangleObject([30,40,330,440])
writer.write(OUT/'整页测试.pdf')
protected=PdfWriter()
for page in PdfReader(OUT/'整页测试.pdf').pages: protected.add_page(page)
protected.encrypt('test-password'); protected.write(OUT/'locked.pdf')
many=PdfWriter()
for _ in range(40): many.add_page(PdfReader(OUT/'整页测试.pdf').pages[0])
many.write(OUT/'many-pages.pdf')
limit=PdfWriter()
for _ in range(201): limit.add_blank_page(width=36,height=36)
limit.write(OUT/'201-pages.pdf')
huge=PdfWriter(); huge.add_blank_page(width=10000,height=10000); huge.write(OUT/'huge-page.pdf')
(OUT/'broken.pdf').write_bytes(b'%PDF-1.7\ninvalid document')
print('PDF fixtures created in',OUT)
