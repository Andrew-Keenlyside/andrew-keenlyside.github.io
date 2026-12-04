"""Render the FibreGraph page's still plates (trunk, arc, dome) from S-21-46 FibreGraph streamlines.

Cropped compositions, a few bold strands over a faint mass, density glow, tone made of stipple,
depth from the third axis, nodes only at strand ends (the mood board's version 3 studies).

Usage: python tools/fibregraph_plates.py TRK OUTDIR [trunk arc dome]
Writes per plate: <name>-strands.json (the bold strands and nodes, for the trace when it appears),
<name>-dark.jpg and/or <name>-light.jpg (the arc at 2880 px, with
the live hero's grain so the two match, plus arc-tone.webp, from which the page draws that grain at
the screen's own pixels; the others at render size with clumped stipple). Set PALETTE=site for the plain site
greys; the default is the page's paper and night.
"""
import sys, json, numpy as np, nibabel as nib
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection
from PIL import Image
from scipy.ndimage import gaussian_filter

TRK, OUT = sys.argv[1], sys.argv[2]
rng = np.random.default_rng(3)

f = nib.streamlines.load(TRK, lazy_load=True)
ALL = [np.asarray(s, np.float32) for s in f.streamlines]
ALL = [s for s in ALL if len(s) >= 4]
print("streamlines", len(ALL))

# colours: warm paper, cool night
NIGHT = np.array([13, 14, 16]) / 255
THREAD = np.array([244, 241, 234]) / 255
PAPER = np.array([237, 234, 227]) / 255
INK = np.array([22, 22, 26]) / 255
import os
if os.environ.get("PALETTE") == "site":       # the personal site's greys (css/site.css --ground / --ink)
    PAPER, INK = np.array([229, 229, 227]) / 255, np.array([17, 17, 17]) / 255
    NIGHT, THREAD = np.array([13, 13, 13]) / 255, np.array([236, 236, 234]) / 255


def to_px(P, crop, W, H):
    (x0, x1), (y0, y1) = crop
    return np.c_[(P[:, 0] - x0) / (x1 - x0) * W, (y1 - P[:, 1]) / (y1 - y0) * H]


def density(strs, axes, crop, W, H, step=0.7):
    """Additive line density: resample each segment at <= step px and histogram."""
    D = np.zeros((H, W), np.float32)
    batch = []
    def flush():
        if not batch:
            return
        Q = np.concatenate(batch)
        ok = (Q[:, 0] >= 0) & (Q[:, 0] < W) & (Q[:, 1] >= 0) & (Q[:, 1] < H)
        Q = Q[ok].astype(np.int32)
        np.add.at(D, (Q[:, 1], Q[:, 0]), 1)
        batch.clear()
    n = 0
    for s in strs:
        p = to_px(s[:, list(axes)], crop, W, H)
        seg = np.diff(p, axis=0)
        L = np.hypot(seg[:, 0], seg[:, 1])
        k = np.maximum(1, np.ceil(L / step)).astype(int)
        idx = np.repeat(np.arange(len(seg)), k)
        t = (np.arange(k.sum()) - np.repeat(np.cumsum(k) - k, k)) / np.repeat(k, k)
        batch.append(p[idx] + seg[idx] * t[:, None])
        n += len(idx)
        if n > 8_000_000:
            flush(); n = 0
    flush()
    return D


def tone(D, k):
    return 1 - np.exp(-D * k)


def light_field(W, H, cx, cy, r):
    Y, X = np.mgrid[0:H, 0:W]
    d = np.hypot((X / W - cx) * W / H, Y / H - cy) / r
    return np.exp(-d ** 2)


def uniform_rank(a):
    r = np.empty(a.size, np.float32)
    r[np.argsort(a, axis=None)] = np.linspace(0, 1, a.size, dtype=np.float32)
    return r.reshape(a.shape)


def stipple(T, seed, dot=0.75, mix=0.7, gamma=1.15):
    """Tone made of grain: threshold clumped noise against the tone, then keep some continuous tone."""
    r = np.random.default_rng(seed)
    N = uniform_rank(gaussian_filter(r.random(T.shape).astype(np.float32), dot))
    B = (N < np.clip(T, 0, 1) ** gamma).astype(np.float32)
    out = mix * B + (1 - mix) * T
    out += 0.035 * r.normal(0, 1, T.shape)
    return np.clip(gaussian_filter(out, 0.45), 0, 1)


def strand_layer(W, H, strands, axes, crop, color, widths, nodes, ring_color=None, dpi=100):
    fig = plt.figure(figsize=(W / dpi, H / dpi), dpi=dpi)
    ax = fig.add_axes([0, 0, 1, 1]); ax.set_xlim(0, W); ax.set_ylim(H, 0); ax.axis("off")
    fig.patch.set_alpha(0); ax.patch.set_alpha(0)
    segs = [to_px(s[:, list(axes)], crop, W, H) for s in strands]
    ax.add_collection(LineCollection(segs, colors=[color], linewidths=widths, capstyle="round", joinstyle="round"))
    for (x, y, kind, size) in nodes:
        if kind == "dot":
            ax.add_patch(plt.Circle((x, y), size, color=color, lw=0))
        elif kind == "ring":
            ax.add_patch(plt.Circle((x, y), size, fill=False, ec=color, lw=2.0))
        elif kind == "target":
            ax.add_patch(plt.Circle((x, y), size * 0.32, color=color, lw=0))
            ax.add_patch(plt.Circle((x, y), size, fill=False, ec=color, lw=1.8))
            ax.add_patch(plt.Circle((x, y), size * 1.7, fill=False, ec=color, lw=1.0, alpha=.6))
    fig.canvas.draw()
    a = np.asarray(fig.canvas.buffer_rgba()).astype(np.float32)[..., 3] / 255
    plt.close(fig)
    return a  # coverage mask; colour applied later


def pick_strands(cands, axes, crop, n, min_len, max_tort, sep, prefer=None):
    (x0, x1), (y0, y1) = crop
    scored = []
    for s in cands:
        p = s[:, list(axes)]
        inside = (p[:, 0] > x0) & (p[:, 0] < x1) & (p[:, 1] > y0) & (p[:, 1] < y1)
        if inside.sum() < 10:
            continue
        q = p[inside]
        L = np.hypot(*np.diff(q, axis=0).T).sum()
        chord = np.hypot(*(q[-1] - q[0]))
        if L < min_len or chord < 1e-3 or L / chord > max_tort:
            continue
        sc = L * (prefer(s) if prefer else 1.0)
        scored.append((sc, s, q))
    scored.sort(key=lambda t: -t[0])
    chosen = []
    for sc, s, q in scored:
        qq = q[:: max(1, len(q) // 30)]
        if all(np.min(np.hypot(*(qq[:, None, :] - c[None, :, :]).transpose(2, 0, 1)), axis=1).mean() > sep for c in [c2 for _, c2 in chosen]):
            chosen.append((s, qq))
        if len(chosen) >= n:
            break
    return [c[0] for c in chosen]


def place_nodes(strands, axes, crop, W, H, k=10, seed=0):
    r = np.random.default_rng(seed)
    pts = []
    for s in strands:
        for e in (s[0], s[-1]):
            p = to_px(e[None, list(axes)], crop, W, H)[0]
            if 0.04 * W < p[0] < 0.96 * W and 0.05 * H < p[1] < 0.95 * H:
                pts.append(p)
    r.shuffle(pts)
    nodes, kept = [], []
    for p in pts:
        if any(np.hypot(*(p - q)) < 0.05 * H for q in kept):
            continue
        kept.append(p)
    for i, p in enumerate(kept[:k]):
        kind = ["dot", "dot", "ring", "dot", "target", "ring", "dot", "ring", "dot", "target"][i % 10]
        size = {"dot": r.uniform(0.004, 0.008), "ring": r.uniform(0.010, 0.018), "target": r.uniform(0.014, 0.020)}[kind] * H
        nodes.append((p[0], p[1], kind, size))
    return nodes


def hero_grain(T, seed, grain=0.64, smin=0.45):
    """Grain as fibregraph/hero.js draws it: per pixel a random threshold and a random strength, a soft
    threshold that narrows towards tone 0 and 1 (so its mean is the tone), then 36 % continuous tone."""
    r = np.random.default_rng(seed)
    n = r.random(T.shape, dtype=np.float32)
    strength = smin + (1 - smin) * r.random(T.shape, dtype=np.float32)
    tt = np.clip(T, 0, 1) ** 1.15
    w = np.maximum(1e-4, np.minimum(0.4, 2 * np.minimum(tt, 1 - tt)))
    B = np.clip((tt - n) / w + 0.5, 0, 1)
    return np.clip(grain * B * strength + (1 - grain) * np.clip(T, 0, 1), 0, 1)


# plates drawn with the hero's grain: output width (2880 = 2 x 1440, one texel per device pixel on a
# 1440 px 2x screen) and a lighter grain than the hero's (grain share, least dot strength), matching page.js
HERO_GRAIN = {"arc": dict(width=2880, grain=0.5, smin=0.6)}


def export_strands(name, W, H, strands, axes, crop, widths, nodes):
    """The bold strands and nodes as drawn into the plate, in its pixels (OUTDIR/<name>-strands.json), so
    fibregraph/page.js can trace them on top of the image when the plate first appears."""
    def simplify(q, tol=0.4):
        keep = np.zeros(len(q), bool); keep[[0, -1]] = True
        stack = [(0, len(q) - 1)]
        while stack:
            a, b = stack.pop()
            if b <= a + 1:
                continue
            seg = q[b] - q[a]; Ln = np.hypot(*seg) + 1e-9
            d = np.abs(seg[0] * (q[a + 1:b, 1] - q[a, 1]) - seg[1] * (q[a + 1:b, 0] - q[a, 0])) / Ln
            i = int(np.argmax(d))
            if d[i] > tol:
                keep[a + 1 + i] = True; stack += [(a, a + 1 + i), (a + 1 + i, b)]
        return q[keep]
    PT = 100 / 72                                   # matplotlib line widths are points, at 100 dpi
    out = {"w": W, "h": H, "strands": [], "nodes": []}
    for s_, lw in zip(strands, widths):
        q = simplify(to_px(s_[:, list(axes)], crop, W, H).astype(np.float64))
        out["strands"].append({"w": round(lw * PT, 2), "p": [[round(float(x), 1), round(float(y), 1)] for x, y in q]})
    for (x, y, kind, size) in nodes:
        out["nodes"].append({"x": round(float(x), 1), "y": round(float(y), 1), "kind": kind, "r": round(float(size), 2),
                             "ring": round(2.0 * PT, 2) if kind == "ring" else round(1.8 * PT, 2), "halo": round(1.0 * PT, 2)})
    json.dump(out, open(f"{OUT}/{name}-strands.json", "w"), separators=(",", ":"))


def compose(name, W, H, axes, depth_axis, near_is_less, crop, mass, strands_from, light, k_tone,
            strand_n=14, min_len=40, max_tort=1.35, sep=2.5, node_k=9, prefer=None, ground=0.10,
            variants=("dark", "light"), seed=0):
    print("compose", name)
    dmed = np.median(np.concatenate([s[:, depth_axis] for s in mass[:2000]]))
    near = [s for s in mass if (s[:, depth_axis].mean() < dmed) == near_is_less]
    far = [s for s in mass if (s[:, depth_axis].mean() < dmed) != near_is_less]
    Dn = density(near, axes, crop, W, H)
    Df = density(far, axes, crop, W, H)
    Lf = light_field(W, H, *light)
    lit = 0.22 + 0.78 * Lf
    Tn = tone(Dn, k_tone) * lit
    Tf = gaussian_filter(tone(Df, k_tone) * lit, 2.2) * 0.55
    glow = gaussian_filter(Dn + Df, 22)
    glow = glow / (np.percentile(glow, 99.7) + 1e-6)
    T = ground * Lf + 0.62 * np.maximum(Tn, 0) + Tf + 0.22 * np.clip(glow, 0, 1) * Lf
    strands = pick_strands(strands_from, axes, crop, strand_n, min_len, max_tort, sep, prefer)
    nodes = place_nodes(strands, axes, crop, W, H, node_k, seed)
    widths = list(np.linspace(2.6, 1.3, len(strands)))
    M = strand_layer(W, H, strands, axes, crop, "black", widths, nodes)
    export_strands(name, W, H, strands, axes, crop, widths, nodes)
    T = T + 0.35 * gaussian_filter(M, 5)          # strands glow a little
    if name in HERO_GRAIN:                         # the live hero's grain, one random value per output pixel
        g = HERO_GRAIN[name]; tw = g["width"]; th = int(round(H * tw / W))
        rs = lambda x: np.asarray(Image.fromarray(np.clip(x, 0, 1).astype(np.float32), "F").resize((tw, th), Image.LANCZOS))
        S = np.maximum(hero_grain(rs(T), seed + 200, g["grain"], g["smin"]), rs(M) * 0.97)
        # the tone before grain (R) and the strands (G), 24 levels: fibregraph/page.js draws the grain
        # from it at the screen's own pixels, so it is never resampled (resampled pixel noise aliases)
        rg = np.round(np.stack([np.clip(rs(T), 0, 1), np.clip(rs(M), 0, 1), np.zeros((th, tw), np.float32)], -1) * 23) / 23
        Image.fromarray((rg * 255 + 0.5).astype(np.uint8)).save(f"{OUT}/{name}-tone.webp", lossless=True, method=6)
    else:
        S = stipple(np.clip(T, 0, 1), seed + 100)
        S = np.maximum(S, M * 0.97)                # strands and nodes crisp over the grain
    outs = {}
    for v in variants:
        if v == "dark":
            img = NIGHT + (THREAD - NIGHT) * S[..., None]
        else:
            img = PAPER + (INK - PAPER) * S[..., None]
        Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).save(f"{OUT}/{name}-{v}.jpg", quality=90)
        outs[v] = f"{name}-{v}.jpg"
    (x0, x1), (y0, y1) = crop
    return {"name": name, "W": W, "H": H, "mm_per_px": (x1 - x0) / W, "crop_mm": crop,
            "axes": axes, "strands": len(strands), "nodes": len(nodes), "files": outs}


meta = []
sub = [ALL[i] for i in rng.choice(len(ALL), 60000, replace=False)]
desc = [s for s in ALL if s[:, 2].min() < -30 and s[:, 2].max() > 25]
X, Y, Z = 0, 1, 2

# 1. Hero: sagittal, lateral left hemisphere only (long front-to-back association arcs), light at the front.
ONLY = sys.argv[3:] or ["trunk", "arc", "dome"]
lat = [s for s in sub if s[:, 0].mean() < -15]
assoc = [s for s in ALL if s[:, 0].mean() < -25 and np.ptp(s[:, 1]) > 60]
if "hero" in ONLY:
    meta.append(compose("hero", 2800, 1100, (Y, Z), X, True, ((-150, 30), (-32, 38.7)), lat, assoc,
                    light=(0.68, 0.55, 0.6), k_tone=0.55, strand_n=12, min_len=70, max_tort=1.25, sep=3.0,
                    prefer=lambda s: 1.0 + np.ptp(s[:, 1]) / 50, node_k=8, seed=1))

# 2. Trunk: coronal, right hemisphere, internal capsule rising from the bottom edge.
if "trunk" in ONLY:
    meta.append(compose("trunk", 1300, 1900, (X, Z), Y, False, ((6, 70), (-40, 53.5)), sub, desc,
                    light=(0.4, 0.95, 0.55), k_tone=0.5, strand_n=14, min_len=45, max_tort=1.35, sep=1.6,
                    node_k=8, seed=2))

# 3. Arc: sagittal, upper brain, viewer on the left (x < 0 is near).
if "arc" in ONLY:
    meta.append(compose("arc", 2880, 1286, (Y, Z), X, True, ((-104, 72), (-8, 70.6)), sub, sub[:30000],
                    light=(0.55, 0.15, 0.6), k_tone=0.45, strand_n=14, min_len=60, max_tort=1.3, sep=2.5,
                    prefer=lambda s: 1.0 + (np.ptp(s[:, 1]) > 70) * 2.0, node_k=8, seed=3, variants=("dark",)))

# 4. Dome: coronal, upper brain cut by the bottom edge.
if "dome" in ONLY:
    meta.append(compose("dome", 2400, 1300, (X, Z), Y, False, ((-75, 75), (-3, 78.25)), sub, sub[:30000],
                    light=(0.5, 0.45, 0.7), k_tone=0.5, strand_n=10, min_len=50, max_tort=1.3, sep=3.0,
                    node_k=7, seed=4, variants=("light",)))

json.dump(meta, open(f"{OUT}/meta-{'-'.join(ONLY)}.json", "w"), indent=1, default=float)
print(json.dumps(meta, default=float))
