"""Render a 180x180 PNG version of icon.svg for the plugin storefront.

    python tools/make-icon.py

Writes ``assets/icon-180.png`` next to this checkout, not to a fixed path, so it
works wherever the repository is cloned.
"""

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "assets" / "icon-180.png"

SIZE = 180
SS = 4  # supersampling factor
S = SIZE * SS / 64.0  # svg units -> pixels


def box(x, y, w, h):
    return [x * S, y * S, (x + w) * S, (y + h) * S]


def rounded(draw, x, y, w, h, r, fill, alpha=255):
    color = fill + (alpha,) if len(fill) == 3 else fill
    draw.rounded_rectangle(box(x, y, w, h), radius=r * S, fill=color)


canvas = Image.new("RGBA", (SIZE * SS, SIZE * SS), (0, 0, 0, 0))
draw = ImageDraw.Draw(canvas)

# rounded dark background
rounded(draw, 4, 4, 56, 56, 14, (14, 16, 24, 255))
# microphone capsule
rounded(draw, 24, 14, 16, 24, 8, (242, 243, 245, 255))
# arc under the capsule (bottom half circle, centre 32,33 r 13)
arc_box = box(32 - 13, 33 - 13, 26, 26)
draw.arc(arc_box, start=0, end=180, fill=(242, 243, 245, 255), width=int(3.4 * S))
# stand
draw.line(
    [(32 * S, 46 * S), (32 * S, 52 * S)],
    fill=(242, 243, 245, 255),
    width=int(3.4 * S),
)
# caption bars
rounded(draw, 14, 50, 18, 4, 2, (34, 197, 94, 255))
rounded(draw, 36, 50, 14, 4, 2, (34, 197, 94, 140))

icon = canvas.resize((SIZE, SIZE), Image.LANCZOS)
OUT.parent.mkdir(parents=True, exist_ok=True)
icon.save(OUT, "PNG")
print("written", OUT, icon.size)
