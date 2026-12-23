from pathlib import Path

from PIL import Image, ImageDraw


SIZE = 81
SCALE = 8
OUTPUT = Path(__file__).resolve().parents[1] / "miniprogram" / "assets" / "tabbar"
LINE = "#6F6373"
FILL = "#D23A29"
WHITE = "#FFFFFF"


def scaled(*coordinates):
    return tuple(round(coordinate * SCALE) for coordinate in coordinates)


def frame(draw, box, selected, radius=5):
    """A print: outlined when idle, solid red when selected."""
    draw.rounded_rectangle(scaled(*box), radius=radius * SCALE, fill=FILL if selected else None,
                           outline=FILL if selected else LINE, width=5 * SCALE)


def portrait(draw, selected):
    frame(draw, (15, 11, 66, 70), selected)
    mark = WHITE if selected else LINE
    draw.ellipse(scaled(32, 21, 49, 39), fill=mark)
    draw.pieslice(scaled(24, 43, 57, 81), start=180, end=360, fill=mark)
    if not selected:
        draw.rectangle(scaled(18, 62, 63, 65), fill=(0, 0, 0, 0))
        draw.line(scaled(17, 67.5, 64, 67.5), fill=LINE, width=5 * SCALE)
    else:
        draw.rectangle(scaled(20, 62, 61, 70), fill=FILL)


def stitch(draw, selected):
    for top in (10, 31, 52):
        frame(draw, (19, top, 62, top + 18), selected, radius=4)


def collage(draw, selected):
    for box in ((12, 12, 38, 69), (43, 12, 69, 36), (43, 41, 69, 69)):
        frame(draw, box, selected, radius=4)


def pdf(draw, selected):
    outline = scaled(18, 11, 48, 11, 63, 26, 63, 70, 18, 70)
    mark = WHITE if selected else LINE
    if selected:
        draw.polygon(outline, fill=FILL)
    draw.line(outline + outline[:4], fill=FILL if selected else LINE, width=5 * SCALE, joint="curve")
    draw.line(scaled(47, 12, 47, 27, 62, 27), fill=mark, width=4 * SCALE, joint="curve")
    draw.line(scaled(29, 42, 52, 42), fill=mark, width=5 * SCALE)
    draw.line(scaled(29, 54, 45, 54), fill=mark, width=5 * SCALE)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    icons = {"cutout": portrait, "stitch": stitch, "collage": collage, "pdf": pdf}
    for name, draw_icon in icons.items():
        for suffix, selected in [("", False), ("-selected", True)]:
            image = Image.new("RGBA", (SIZE * SCALE, SIZE * SCALE))
            draw_icon(ImageDraw.Draw(image), selected)
            image.resize((SIZE, SIZE), Image.Resampling.LANCZOS).save(OUTPUT / f"{name}{suffix}.png", optimize=True)


if __name__ == "__main__":
    main()
