"""Draws captions on a meme template.

Reads one line of JSON on stdin, {"boxes": [[left, top, width, height, color, angle?]], "texts": [...]},
then the picture. Writes a JPEG on stdout.
"""
import io
import json
import os
import re
import sys

from PIL import Image, ImageDraw, ImageFont

FONT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts", "Anton-Regular.ttf")
SIDE = 900  # long side: sharp text on small templates, small files from huge ones


def wrap(words, font, width, stroke):
    lines = []
    for word in words:
        line = f"{lines[-1]} {word}" if lines else word
        if lines and font.getlength(line) + 2 * stroke <= width:
            lines[-1] = line
        else:
            lines.append(word)
    return lines


def fit(text, width, height, outlined):
    """The biggest text that fits the box, in as many lines as that takes."""
    words = text.split()
    for size in range(int(min(height, SIDE / 11)), 7, -1):
        font = ImageFont.truetype(FONT, size)
        stroke = max(1, round(size / 13)) if outlined else 0
        lines = wrap(words, font, width, stroke)
        step = size * 1.16 + stroke
        if step * len(lines) <= height and all(font.getlength(line) + 2 * stroke <= width for line in lines):
            break
    return font, lines, step, stroke


def draw(picture, box, text):
    left, top, width, height, color, angle = [*box, 0][:6]
    w, h = width * picture.width, height * picture.height
    outlined = color == "white"
    if outlined and len(re.findall("[a-z][A-Z]", text)) < 2:  # leave mOcKiNg text alone
        text = text.upper()
    font, lines, step, stroke = fit(text, w, h, outlined)
    layer = Image.new("RGBA", (round(w) + 40, round(h) + 40))
    pen = ImageDraw.Draw(layer)
    y = layer.height / 2 - step * (len(lines) - 1) / 2
    for line in lines:
        pen.text((layer.width / 2, y), line, font=font, anchor="mm", fill=color,
                 stroke_width=stroke, stroke_fill="black" if outlined else color)
        y += step
    layer = layer.rotate(-angle, expand=True, resample=Image.Resampling.BICUBIC)
    middle = (left * picture.width + w / 2, top * picture.height + h / 2)
    picture.paste(layer, (round(middle[0] - layer.width / 2), round(middle[1] - layer.height / 2)), layer)


job = json.loads(sys.stdin.buffer.readline())
image = Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB")
scale = SIDE / max(image.size)
image = image.resize([round(n * scale) for n in image.size], Image.Resampling.LANCZOS)
for box, text in zip(job["boxes"], job["texts"]):
    if text.strip():
        draw(image, box, text)
image.save(sys.stdout.buffer, "JPEG", quality=90)
