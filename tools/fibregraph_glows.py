"""Faint glows for the FibreGraph page's dark theme, taken from each image's own streamline density.

Each glow is a small RGBA PNG: thread-coloured, alpha = the image's ink density, heavily blurred and
padded by PAD of the image size on every side, so it can spill onto the page around the image.
fibregraph/page.js places it behind the image; design.css sets how strong it is.

Usage: python tools/fibregraph_glows.py   (run from the repository root)
"""
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

PAD = 0.35            # padding on each side, as a fraction of the image's width and height
WIDTH = 160           # output width in px, padding included (upscaled smoothly by the browser)
THREAD = (244, 241, 234)
SOURCES = [            # (image, ink is dark on light?)
    ("fibregraph/hero/static-dark.jpg", False, "fibregraph/img/glow-hero.png"),
    ("fibregraph/img/trunk-dark.jpg", False, "fibregraph/img/glow-trunk.png"),
    ("fibregraph/img/arc-dark.jpg", False, "fibregraph/img/glow-arc.png"),
    ("fibregraph/img/dome-light.jpg", True, "fibregraph/img/glow-dome.png"),
]

for src, dark_ink, out in SOURCES:
    im = Image.open(src).convert("L")
    inner_w = int(round(WIDTH / (1 + 2 * PAD)))
    inner_h = max(1, int(round(inner_w * im.height / im.width)))
    a = np.asarray(im.resize((inner_w, inner_h), Image.LANCZOS), np.float32) / 255
    ink = 1 - a if dark_ink else a
    ink -= np.percentile(ink, 5)                      # the plate's own ground carries no light
    ph, pw = int(round(inner_h * PAD)), int(round(inner_w * PAD))
    canvas = np.zeros((inner_h + 2 * ph, inner_w + 2 * pw), np.float32)
    canvas[ph:ph + inner_h, pw:pw + inner_w] = np.clip(ink, 0, None)
    g = gaussian_filter(canvas, 0.09 * WIDTH)
    g = np.clip(g / (np.percentile(g, 99.5) + 1e-6), 0, 1)
    rgba = np.zeros(g.shape + (4,), np.uint8)
    rgba[..., :3] = THREAD
    rgba[..., 3] = (g * 255 + 0.5).astype(np.uint8)
    Image.fromarray(rgba, "RGBA").save(out, optimize=True)
    print(out, rgba.shape[1], "x", rgba.shape[0])
