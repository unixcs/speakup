#!/usr/bin/env python3
# 九言截图拼图：每个主题一张 4 列网格（对齐微信 DevTools 导出风格）
import sys, os
from PIL import Image

base = "/mnt/Projects/speakup/tests/e2e-wxa/artifacts/shots"
COLS, GAP, PAD = 4, 10, 20

def montage(theme):
    d = os.path.join(base, theme)
    files = sorted(f for f in os.listdir(d) if f.endswith(".png"))
    imgs = [Image.open(os.path.join(d, f)) for f in files]
    cols = min(COLS, len(imgs))
    rows = (len(imgs) + cols - 1) // cols
    col_w = [0] * cols
    col_h = [0] * rows
    for i, im in enumerate(imgs):
        c, r = i % cols, i // cols
        col_w[c] = max(col_w[c], im.width)
        col_h[r] = max(col_h[r], im.height)
    W = sum(col_w) + GAP * (cols - 1) + PAD * 2
    H = sum(col_h) + GAP * (rows - 1) + PAD * 2
    canvas = Image.new("RGB", (W, H), (230, 230, 230))
    for i, im in enumerate(imgs):
        c, r = i % cols, i // cols
        x = PAD + sum(col_w[:c]) + GAP * c
        y = PAD + sum(col_h[:r]) + GAP * r
        canvas.paste(im, (x, y))
    out = os.path.join(base, f"montage-{theme}.png")
    canvas.save(out, optimize=True)
    print(out, canvas.size)

for t in sys.argv[1:]:
    montage(t)
