"""Build the data for the live stipple hero on /fibregraph/.

FibreGraph streamlines from donor S-21-46 (50 um run, MNI152 mm), seen from the left (sagittal).
The streamline density is split into five left-to-right depth layers and stored at 12 px/mm.
The browser does the rest (fibregraph/hero.js): it blurs and dims the layers away from a moving
plane of focus, lights the result, turns tone into stipple and draws the bold strands on top.

Usage: python tools/fibregraph_hero.py TRK fibregraph/hero [--preview PREVIEW.png]
Writes: layers-a.webp (layers 1-3 as R,G,B), layers-b.webp (layers 4-5 as R,G), strands.json
        (bold strands and nodes, mm), meta.json, static-light.jpg / static-dark.jpg (still frame
        for browsers without WebGL 2, same maths as the shader).
"""
import sys, json, argparse, numpy as np, nibabel as nib
from PIL import Image
from scipy.ndimage import gaussian_filter, uniform_filter, zoom

ap = argparse.ArgumentParser()
ap.add_argument("trk"); ap.add_argument("out"); ap.add_argument("--preview")
args = ap.parse_args()

Y0, Y1, Z0, Z1, PX = -140.0, 36.0, -40.0, 47.0, 12.0     # texture extent (mm) and resolution (px/mm)
W, H = int(round((Y1 - Y0) * PX)), int(round((Z1 - Z0) * PX))
EDGES = [-90.0, -36.0, -12.0, 12.0, 36.0, 90.0]           # x (left -> right) layer boundaries, mm
CENTRES = [-50.0, -24.0, 0.0, 24.0, 50.0]
VIEW = {"z": [-32.0, 38.7], "right": 30.0}                 # what the hero frames: z fitted to height, right edge at y
LIGHT = {"y": -27.6, "z": -0.2, "r": 42.4}                 # home of the light, mm
LEVELS = 16
rng = np.random.default_rng(3)

f = nib.streamlines.load(args.trk, lazy_load=True)
ALL = [np.asarray(s, np.float32) for s in f.streamlines]
ALL = [s for s in ALL if len(s) >= 4]
sub = [ALL[i] for i in rng.choice(len(ALL), 60000, replace=False)]
print("streamlines", len(ALL), "texture", W, H)

# ---- layer density -----------------------------------------------------------
D = np.zeros((5, H, W), np.float32)
for s in sub:
    p = np.c_[(s[:, 1] - Y0) * PX, (Z1 - s[:, 2]) * PX, s[:, 0]]
    seg = np.diff(p, axis=0)
    L = np.hypot(seg[:, 0], seg[:, 1])
    k = np.maximum(1, np.ceil(L / 0.7)).astype(int)
    idx = np.repeat(np.arange(len(seg)), k)
    t = (np.arange(k.sum()) - np.repeat(np.cumsum(k) - k, k)) / np.repeat(k, k)
    r = p[idx] + seg[idx] * t[:, None]
    li = np.searchsorted(EDGES, r[:, 2]) - 1
    ok = (r[:, 0] >= 0) & (r[:, 0] < W) & (r[:, 1] >= 0) & (r[:, 1] < H) & (li >= 0) & (li < 5)
    r, li = r[ok], li[ok]
    np.add.at(D, (li, r[:, 1].astype(int), r[:, 0].astype(int)), 1)
K = -np.log(0.12) / np.percentile(D[D > 0], 97)
T = 1 - np.exp(-D * K)
T = np.round(T * (LEVELS - 1)) / (LEVELS - 1)

WEBP = dict(lossless=True, method=6)
u8 = lambda a: (np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)
Image.fromarray(u8(np.stack([T[0], T[1], T[2]], -1))).save(f"{args.out}/layers-a.webp", **WEBP)
Image.fromarray(u8(np.stack([T[3], T[4], np.zeros_like(T[0])], -1))).save(f"{args.out}/layers-b.webp", **WEBP)

# ---- bold strands: long front-to-back arcs on the left, as in the static study -------------
def frame_mm(aspect):
    zh = VIEW["z"][1] - VIEW["z"][0]
    return (VIEW["right"] - zh * aspect, VIEW["right"]), tuple(VIEW["z"])

(fy0, fy1), (fz0, fz1) = frame_mm(2.55)
cands = []
for s in ALL:
    if s[:, 0].mean() >= -25 or np.ptp(s[:, 1]) <= 60:
        continue
    q = s[:, [1, 2]]
    ins = (q[:, 0] > fy0) & (q[:, 0] < fy1) & (q[:, 1] > fz0) & (q[:, 1] < fz1)
    if ins.sum() < 10:
        continue
    qi = q[ins]
    Lm = np.hypot(*np.diff(qi, axis=0).T).sum()
    chord = np.hypot(*(qi[-1] - qi[0]))
    if Lm < 70 or chord < 1e-3 or Lm / chord > 1.25:
        continue
    cands.append((Lm * (1 + np.ptp(s[:, 1]) / 50), s, qi))
cands.sort(key=lambda c: -c[0])
chosen = []
for sc, s, qi in cands:
    qq = qi[:: max(1, len(qi) // 30)]
    if all(np.min(np.hypot(*(qq[:, None, :] - c[None]).transpose(2, 0, 1)), axis=1).mean() > 3.0
           for c in [c2 for _, c2 in chosen]):
        chosen.append((s, qq))
    if len(chosen) >= 12:
        break


def simplify(q, tol=0.03):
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


strands, ends = [], []
for i, (s, _) in enumerate(chosen):
    q = simplify(s[:, [1, 2]].astype(np.float64))
    strands.append({"w": round(float(np.linspace(0.167, 0.084, len(chosen))[i]), 3),
                    "p": [[round(float(a), 2), round(float(b), 2)] for a, b in q]})
    ends += [s[0, [1, 2]], s[-1, [1, 2]]]
rng.shuffle(ends)
nodes, kept = [], []
for e in ends:
    if not (fy0 + 0.04 * (fy1 - fy0) < e[0] < fy1 - 0.04 * (fy1 - fy0) and fz0 + 3.5 < e[1] < fz1 - 3.5):
        continue
    if any(np.hypot(*(e - q)) < 3.5 for q in kept):
        continue
    kept.append(e)
kinds = ["dot", "dot", "ring", "dot", "target", "ring", "dot", "ring"]
for i, e in enumerate(kept[:8]):
    kind = kinds[i]
    r = {"dot": rng.uniform(0.28, 0.57), "ring": rng.uniform(0.7, 1.27), "target": rng.uniform(1.0, 1.4)}[kind]
    nodes.append({"y": round(float(e[0]), 2), "z": round(float(e[1]), 2), "kind": kind, "r": round(float(r), 2)})
print("strands", len(strands), "nodes", len(nodes))

meta = {"size": [W, H], "px_per_mm": PX, "extent_mm": {"y": [Y0, Y1], "z": [Z0, Z1]},
        "layers_x_mm": EDGES, "centres_mm": CENTRES, "view": VIEW, "light": LIGHT, "levels": LEVELS}
json.dump(meta, open(f"{args.out}/meta.json", "w"), indent=1)
json.dump({"strands": strands, "nodes": nodes}, open(f"{args.out}/strands.json", "w"), separators=(",", ":"))


# ---- still frame: same maths as the shader ----------------------------------------------
def frame(focus, w_px=2400, aspect=2.4, ss=2):
    """Render the hero as the shader would, ss x supersampled, for a frame of the given aspect."""
    Wf, Hf = w_px * ss, int(w_px / aspect) * ss
    (vy0, vy1), (vz0, vz1) = frame_mm(aspect)
    ys = vy0 + (np.arange(Wf) + 0.5) / Wf * (vy1 - vy0)
    zs = vz1 - (np.arange(Hf) + 0.5) / Hf * (vz1 - vz0)
    Ym, Zm = np.meshgrid(ys, zs)
    tx, ty = (Ym - Y0) * PX, (Z1 - Zm) * PX
    inside = (tx >= 0) & (tx < W) & (ty >= 0) & (ty < H)

    def sample(img):
        from scipy.ndimage import map_coordinates
        return map_coordinates(img, [ty, tx], order=1, mode="constant") * inside

    mass_keep = np.ones_like(Ym)
    glow = np.zeros_like(Ym)
    for i, c in enumerate(CENTRES):
        d = abs(c - focus)
        lod = min(d / 24 * 1.6, 3.0)
        w = 0.12 + 0.88 * np.exp(-(d / 22) ** 2)        # out-of-focus layers fade to a faint haze
        layer = T[i]
        if lod > 0.05:
            layer = gaussian_filter(layer, 0.5 * 2 ** lod)
        mass_keep *= 1 - w * sample(layer)
        glow += sample(uniform_filter(T[i], 22))
    mass = 1 - mass_keep
    g = 1 - np.exp(-glow * 2.2)
    d2 = ((Ym - LIGHT["y"]) ** 2 + (Zm - LIGHT["z"]) ** 2) / LIGHT["r"] ** 2
    Lf = np.exp(-d2)
    lit = 0.22 + 0.78 * Lf
    Tm = np.clip(0.08 * Lf + 1.0 * mass * lit + 0.25 * g * Lf, 0, 1)
    nr = np.random.default_rng(11)
    N = gaussian_filter(nr.random((256, 256)), 0.75, mode="wrap")
    R = np.empty(N.size); R[np.argsort(N, axis=None)] = np.linspace(0, 1, N.size)
    noise = np.tile(R.reshape(256, 256), (Hf // 256 + 1, Wf // 256 + 1))[:Hf, :Wf]
    B = (noise < Tm ** 1.15).astype(np.float32)
    o = np.clip(0.72 * B + 0.28 * Tm, 0, 1)
    return o.reshape(Hf // ss, ss, Wf // ss, ss).mean((1, 3)), R.reshape(256, 256)


S, noise_tex = frame(-35.0)
# bold strands and nodes on the still frame, as the page draws them
from PIL import ImageDraw
Hs, Ws = S.shape
pxmm = Hs / (VIEW["z"][1] - VIEW["z"][0]); vy0 = VIEW["right"] - Ws / pxmm; SSf = 3
M = Image.new("L", (Ws * SSf, Hs * SSf), 0); dr = ImageDraw.Draw(M)
P = lambda y, z: ((y - vy0) * pxmm * SSf, (VIEW["z"][1] - z) * pxmm * SSf)
for st in strands:
    dr.line([P(y, z) for y, z in st["p"]], fill=255, width=max(1, round(st["w"] * pxmm * SSf)), joint="curve")
for n in nodes:
    cx, cy = P(n["y"], n["z"]); r = n["r"] * pxmm * SSf; lw = max(1, round(1.3 * SSf))
    if n["kind"] == "dot":
        dr.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    else:
        dr.ellipse([cx - r, cy - r, cx + r, cy + r], outline=255, width=lw)
        if n["kind"] == "target":
            dr.ellipse([cx - r * .32, cy - r * .32, cx + r * .32, cy + r * .32], fill=255)
            dr.ellipse([cx - r * 1.7, cy - r * 1.7, cx + r * 1.7, cy + r * 1.7], outline=150, width=max(1, lw // 2))
M = np.asarray(M.resize((Ws, Hs), Image.LANCZOS), np.float32) / 255
S = np.maximum(S, M)
Image.fromarray((noise_tex * 255).astype(np.uint8)).convert("RGB").save(f"{args.out}/noise.webp", **WEBP)
for name, ground, ink in [("light", (237, 234, 227), (22, 22, 26)), ("dark", (13, 14, 16), (244, 241, 234))]:   # fibregraph/design.css paper / night
    g, k_ = np.array(ground) / 255, np.array(ink) / 255
    Image.fromarray(((g + (k_ - g) * S[..., None]) * 255).astype(np.uint8)).save(
        f"{args.out}/static-{name}.jpg", quality=80, optimize=True, progressive=True)
if args.preview:
    Image.fromarray((255 - S * 255).astype(np.uint8)).save(args.preview)
print("done")
