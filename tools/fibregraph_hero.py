"""Build the data for the live stipple hero on /fibregraph/.

Side view (sagittal) of S-21-46 FibreGraph streamlines, MNI152 mm. The browser sweeps a 12 mm slab
left to right; everything here is precomputed density, the stipple and lighting happen in WebGL.

Usage: python tools/fibregraph_hero.py fibregraph/hero
Writes: tone.webp (slab density atlas, 3 slabs per RGB tile, 16 levels), glow.webp (same layout, quarter size),
        ghost.webp (whole brain, blurred), noise.webp (tileable clumped noise), strands.json,
        meta.json, static-light.jpg / static-dark.jpg (fallback frame without WebGL).
"""
import sys, json, numpy as np, nibabel as nib
from PIL import Image
from scipy.ndimage import gaussian_filter, zoom

OUT = sys.argv[1]
TRK = "/home/andrew/BRIDGE_runs/upload/S-21-46_res-50um_space-MNI152_desc-bridgedeependsbest500mb.trk"

Y0, Y1, Z0, Z1 = -200.0, 45.0, -55.0, 80.0          # mm; brain sits in the right two thirds
W = 960
H = int(round(W * (Z1 - Z0) / (Y1 - Y0)))           # 529
PX = W / (Y1 - Y0)                                  # px per mm
XB0, XB1, XBW = -76.0, 76.0, 2.0                    # x bins, mm
NXB = int((XB1 - XB0) / XBW)
NSLAB, SLAB_T = 24, 12.0
CENTRES = np.linspace(-66, 66, NSLAB)
COLS, ROWS = 4, 2                                    # 8 RGB tiles = 24 slabs
STEP = 0.7                                           # resample step, px

f = nib.streamlines.load(TRK, lazy_load=True)
ALL = [np.asarray(s, np.float32) for s in f.streamlines]
ALL = [s for s in ALL if len(s) >= 4]
print("streamlines", len(ALL), "tile", W, H)


def px(s):
    return np.c_[(s[:, 1] - Y0) * PX, (Z1 - s[:, 2]) * PX]


# ---- 3D histogram: x bin x tile pixel ---------------------------------------
hist = np.zeros(NXB * H * W, np.int64)
buf_i, n = [], 0


def flush():
    global hist
    if buf_i:
        hist += np.bincount(np.concatenate(buf_i), minlength=hist.size)
        buf_i.clear()


for s in ALL:
    p = px(s)
    q = np.c_[p, s[:, 0]]
    seg = np.diff(q, axis=0)
    L = np.hypot(seg[:, 0], seg[:, 1])
    k = np.maximum(1, np.ceil(L / STEP)).astype(int)
    idx = np.repeat(np.arange(len(seg)), k)
    t = (np.arange(k.sum()) - np.repeat(np.cumsum(k) - k, k)) / np.repeat(k, k)
    r = q[idx] + seg[idx] * t[:, None]
    xi = ((r[:, 2] - XB0) / XBW).astype(int)
    ok = (r[:, 0] >= 0) & (r[:, 0] < W) & (r[:, 1] >= 0) & (r[:, 1] < H) & (xi >= 0) & (xi < NXB)
    r, xi = r[ok], xi[ok]
    buf_i.append(xi * (H * W) + r[:, 1].astype(int) * W + r[:, 0].astype(int))
    n += len(xi)
    if n > 30_000_000:
        flush(); n = 0
flush()
hist = hist.reshape(NXB, H, W).astype(np.float32)
xcent = XB0 + XBW * (np.arange(NXB) + 0.5)
print("histogram done", hist.sum())

slabs = np.stack([hist[np.abs(xcent - c) <= SLAB_T / 2].sum(0) for c in CENTRES])
nz = slabs[slabs > 0]
K = -np.log(0.15) / np.percentile(nz, 96)
tone = 1 - np.exp(-slabs * K)
tone = gaussian_filter(tone, (0, 0.5, 0.5))

glow = np.stack([gaussian_filter(s, 6) for s in slabs])
glow = np.clip(glow / np.percentile(glow, 99.7), 0, 1)
glow_small = np.stack([zoom(g, 0.25, order=1) for g in glow])
gh, gw = glow_small.shape[1:]

total = hist.sum(0)
ghost = gaussian_filter(1 - np.exp(-total * K * 0.35), 2.5)


def atlas(stack, w, h):
    A = np.zeros((ROWS * h, COLS * w, 3), np.float32)
    for i in range(NSLAB):
        t, c = divmod(i, 3)
        col, row = t % COLS, t // COLS
        A[row * h:(row + 1) * h, col * w:(col + 1) * w, c] = stack[i]
    return (np.clip(A, 0, 1) * 255 + 0.5).astype(np.uint8)


def levels(a, n):
    """Quantise to n grey levels: stippling hides the steps, and WebP compresses it far better."""
    return (np.round(a.astype(np.float32) / 255 * (n - 1)) / (n - 1) * 255).astype(np.uint8)


WEBP = dict(lossless=True, method=6)
Image.fromarray(levels(atlas(tone, W, H), 16)).save(f"{OUT}/tone.webp", **WEBP)
Image.fromarray(levels(atlas(glow_small, gw, gh), 32)).save(f"{OUT}/glow.webp", **WEBP)
Image.fromarray(levels((np.clip(ghost, 0, 1) * 255 + .5).astype(np.uint8), 32)).convert("RGB").save(f"{OUT}/ghost.webp", **WEBP)

# ---- tileable clumped noise, uniform after ranking --------------------------
r = np.random.default_rng(5)
N = gaussian_filter(r.random((256, 256)), 0.75, mode="wrap")
R = np.empty(N.size); R[np.argsort(N, axis=None)] = np.linspace(0, 1, N.size)
Image.fromarray((R.reshape(N.shape) * 255).astype(np.uint8)).convert("RGB").save(f"{OUT}/noise.webp", **WEBP)

# ---- bold strands: two per slab, flat in x, long and straight -------------
cands = []
for s in ALL:
    if np.std(s[:, 0]) > 3.0:
        continue
    p = px(s)
    inside = (p[:, 0] > 0) & (p[:, 0] < W) & (p[:, 1] > 0) & (p[:, 1] < H)
    if inside.sum() < 10:
        continue
    q = p[inside]
    L = np.hypot(*np.diff(q, axis=0).T).sum() / PX
    chord = np.hypot(*(q[-1] - q[0])) / PX
    if L < 45 or chord < 1 or L / chord > 1.35:
        continue
    cands.append((L, float(s[:, 0].mean()), q))
print("strand candidates", len(cands))

strands = []
half = (CENTRES[1] - CENTRES[0]) / 2
for i, c in enumerate(CENTRES):
    pool = sorted([t for t in cands if abs(t[1] - c) <= half], key=lambda t: -t[0])
    chosen = []
    for L, xm, q in pool:
        qq = q[:: max(1, len(q) // 30)]
        if all(np.min(np.hypot(*(qq[:, None, :] - o[None]).transpose(2, 0, 1)), axis=1).mean() > 4 * PX for o in chosen):
            chosen.append(qq)
            step = max(1, len(q) // 48)
            pts = q[::step]
            if not np.array_equal(pts[-1], q[-1]):
                pts = np.vstack([pts, q[-1]])
            strands.append({"slab": i, "x": round(xm, 1), "len_mm": round(float(L), 1),
                            "d": "M" + " L".join(f"{a:.1f} {b:.1f}" for a, b in pts)})
        if len(chosen) >= 2:
            break
print("strands", len(strands))

meta = {"tile": [W, H], "grid": [COLS, ROWS], "glow_tile": [gw, gh], "slabs": NSLAB,
        "slab_mm": SLAB_T, "centres_mm": [round(float(c), 1) for c in CENTRES],
        "crop_mm": {"y": [Y0, Y1], "z": [Z0, Z1]}, "px_per_mm": PX, "k": float(K)}
json.dump(meta, open(f"{OUT}/meta.json", "w"), indent=1)
json.dump(strands, open(f"{OUT}/strands.json", "w"), separators=(",", ":"))

# ---- static fallback frame (same maths as the shader) ------------------------
def frame(i, ly, lz, rad=55.0, scale=2):
    Hh, Ww = H * scale, W * scale
    tn = zoom(tone[i], scale, order=1)
    gl = zoom(glow[i], scale, order=1)
    gs = zoom(ghost, scale, order=1)
    Yg, Xg = np.mgrid[0:Hh, 0:Ww]
    ymm = Y0 + Xg / (PX * scale); zmm = Z1 - Yg / (PX * scale)
    Lf = np.exp(-(((ymm - ly) ** 2 + (zmm - lz) ** 2) / rad ** 2))
    lit = 0.22 + 0.78 * Lf
    fade = np.clip((Xg / Ww - 0.30) / 0.14, 0, 1)
    T = (0.08 * Lf + 0.72 * tn * lit + 0.30 * gs * lit + 0.25 * gl * Lf) * (fade * fade * (3 - 2 * fade))
    nz_ = np.tile(R.reshape(256, 256), (Hh // 256 + 1, Ww // 256 + 1))[:Hh, :Ww]
    B = (nz_ < np.clip(T, 0, 1) ** 1.15).astype(np.float32)
    return 0.72 * B + 0.28 * np.clip(T, 0, 1)


S = frame(6, -20, 10)
for name, ground, ink in [("light", (229, 229, 227), (17, 17, 17)), ("dark", (13, 13, 13), (236, 236, 234))]:
    g, k_ = np.array(ground) / 255, np.array(ink) / 255
    img = g + (k_ - g) * S[..., None]
    Image.fromarray((img * 255).astype(np.uint8)).save(f"{OUT}/static-{name}.jpg", quality=78, optimize=True, progressive=True)
print("done")
