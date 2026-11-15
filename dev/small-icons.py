#!/usr/bin/env python3
# Regenerate: python3 dev/small-icons.py assets   (needs Pillow). The 48 and 128 px icons
# are the full illustration; at toolbar size it turned to a dark smudge, hence these.
import sys
from PIL import Image, ImageDraw

S = 1024  # working size

def bez(p0, p1, p2, p3, n=60):
    out = []
    for i in range(n + 1):
        t = i / n
        a = (1 - t) ** 3; b = 3 * (1 - t) ** 2 * t; c = 3 * (1 - t) * t ** 2; d = t ** 3
        out.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))
    return out

def P(pts):
    return [(x * S, y * S) for x, y in pts]

def hood(i=0.0):
    # Outer silhouette: a peaked hood falling to the shoulders.
    left = bez((0.48, 0.02 + i), (0.24 + i, 0.04 + i), (0.12 + i, 0.50), (0.06 + i, 0.98 - i * 0.4))
    right = bez((0.94 - i, 0.98 - i * 0.4), (0.88 - i, 0.50), (0.74 - i, 0.04 + i), (0.48, 0.02 + i))
    return P(left + right)

def opening(o=0.0):
    # The face opening: an arch peaking a third of the way down, its sides drawing in a
    # little towards the bottom, where the cloak closes.
    left = bez((0.31 - o, 0.98), (0.24 - o, 0.70), (0.26 - o, 0.30 - o), (0.50, 0.29 - o))
    right = bez((0.50, 0.29 - o), (0.74 + o, 0.30 - o), (0.76 + o, 0.70), (0.69 + o, 0.98))
    return P(left + right)

def face(size):
    # A face low in the shadow: the brow hidden, cheeks and a pointed chin catching the light.
    if size <= 16:
        return P([(0.37, 0.56), (0.63, 0.56), (0.62, 0.74), (0.50, 0.86), (0.38, 0.74)])
    return P(bez((0.36, 0.55), (0.36, 0.70), (0.42, 0.84), (0.50, 0.87)) + bez((0.50, 0.87), (0.58, 0.84), (0.64, 0.70), (0.64, 0.55)) + [(0.50, 0.52)])

def draw(size):
    big = size <= 16
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    rim = 0.07 if big else 0.045
    edge = 0.055 if big else 0.032  # dark outline, so it holds on light toolbars too
    d.polygon(hood(), fill=(30, 25, 23, 255))
    d.polygon(hood(edge), fill=(126, 112, 104, 255))
    d.polygon(opening(rim), fill=(238, 228, 210, 255))   # the rim, lit
    d.polygon(opening(), fill=(14, 11, 11, 255))         # the shadow inside
    d.polygon(face(size), fill=(150, 100, 66, 255))
    # The hood's shadow over the eyes: the face's top third stays dark.
    d.polygon(P([(0.30, 0.50), (0.70, 0.50), (0.70, 0.60 if big else 0.62), (0.30, 0.60 if big else 0.62)]), fill=(14, 11, 11, 255))
    if not big:
        d.polygon(P([(0.36, 0.62), (0.64, 0.62), (0.64, 0.66), (0.36, 0.66)]), fill=(96, 64, 44, 255))  # soft edge of the shadow
    return im.resize((size, size), Image.LANCZOS)

out = sys.argv[1]
for size in (16, 32):
    draw(size).save(f'{out}/icon-{size}.png')
