from pathlib import Path

from PIL import Image, ImageDraw


SIZE = 81
SCALE = 4
STROKE = 5 * SCALE
OUTPUT = Path(__file__).resolve().parents[1] / "miniprogram" / "assets" / "tabbar"


def scaled(*coordinates):
    return tuple(coordinate * SCALE for coordinate in coordinates)


def portrait(draw, color):
    draw.rounded_rectangle(scaled(17, 12, 64, 69), radius=7 * SCALE, outline=color, width=STROKE)
    draw.ellipse(scaled(32, 21, 49, 38), outline=color, width=STROKE)
    draw.arc(scaled(26, 43, 55, 68), start=180, end=360, fill=color, width=STROKE)


def stitch(draw, color):
    draw.rounded_rectangle(scaled(23, 12, 58, 69), radius=6 * SCALE, outline=color, width=STROKE)
    draw.line(scaled(26, 31, 55, 31), fill=color, width=STROKE)
    draw.line(scaled(26, 50, 55, 50), fill=color, width=STROKE)


def collage(draw, color):
    draw.rounded_rectangle(scaled(15, 15, 66, 66), radius=6 * SCALE, outline=color, width=STROKE)
    draw.line(scaled(40, 18, 40, 63), fill=color, width=STROKE)
    draw.line(scaled(18, 40, 63, 40), fill=color, width=STROKE)


def pdf(draw, color):
    draw.line(scaled(21, 13, 48, 13, 61, 26, 61, 68, 21, 68, 21, 13, 24, 13),
              fill=color, width=STROKE, joint="curve")
    draw.line(scaled(47, 14, 47, 27, 60, 27), fill=color, width=STROKE, joint="curve")
    draw.line(scaled(31, 42, 51, 42), fill=color, width=STROKE)
    draw.line(scaled(31, 53, 46, 53), fill=color, width=STROKE)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    icons = {"cutout": portrait, "stitch": stitch, "collage": collage, "pdf": pdf}
    for name, draw_icon in icons.items():
        for suffix, color in [("", "#5E6772"), ("-selected", "#245FB0")]:
            image = Image.new("RGBA", (SIZE * SCALE, SIZE * SCALE))
            draw_icon(ImageDraw.Draw(image), color)
            icon = image.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
            icon.save(OUTPUT / f"{name}{suffix}.png")


if __name__ == "__main__":
    main()
