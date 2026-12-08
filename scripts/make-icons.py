#!/usr/bin/env python3
"""Generate the Nerdy Prince extension icons with a gradient + spark mark."""
import os
from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'icons')
os.makedirs(OUT, exist_ok=True)

# brand gradient (matches panel.css): cyan -> violet -> pink
C1 = (110, 231, 255)
C2 = (167, 139, 250)
C3 = (244, 114, 182)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def grad_color(t):
    return lerp(C1, C2, t * 2) if t < 0.5 else lerp(C2, C3, (t - 0.5) * 2)


def rounded_rect(size, radius_ratio=0.28):
    mask = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(mask)
    r = int(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=255)
    return mask


def make(size):
    # diagonal gradient background
    bg = Image.new('RGB', (size, size))
    px = bg.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = grad_color(t)

    icon = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    mask = rounded_rect(size)
    icon.paste(bg, (0, 0), mask)

    # subtle inner glow ring
    ring = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(ring)
    pad = max(1, size // 16)
    d.rounded_rectangle(
        [pad, pad, size - 1 - pad, size - 1 - pad],
        radius=int(size * 0.24),
        outline=(255, 255, 255, 60),
        width=max(1, size // 40),
    )
    icon = Image.alpha_composite(icon, ring)

    # white paper-plane "send" mark (the bridge between X and Telegram)
    mark = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    md = ImageDraw.Draw(mark)
    s = size
    pts = [
        (0.18 * s, 0.52 * s),
        (0.82 * s, 0.20 * s),
        (0.62 * s, 0.82 * s),
        (0.47 * s, 0.60 * s),
        (0.30 * s, 0.70 * s),
        (0.34 * s, 0.54 * s),
    ]
    md.polygon(pts, fill=(255, 255, 255, 240))
    # fold line
    md.line(
        [(0.34 * s, 0.54 * s), (0.82 * s, 0.20 * s)],
        fill=(255, 255, 255, 150),
        width=max(1, size // 48),
    )

    glow = mark.filter(ImageFilter.GaussianBlur(size // 22))
    icon = Image.alpha_composite(icon, glow)
    icon = Image.alpha_composite(icon, mark)

    icon.save(os.path.join(OUT, f'icon{size}.png'))
    print(f'  icon{size}.png')


for s in (16, 32, 48, 128):
    make(s)
print('✓ icons generated in assets/icons/')
