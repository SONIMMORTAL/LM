"""Numbers for the visual validation (Blender's Python: numpy + OpenImageIO).

    python3.13 -I analyze.py <valdir>

Per pose: receiver masks (masks/<pose>.exr), the Cycles references (cycles-refl = the approved look
with the new posters, cycles-norefl = the approved look minus reflections), the approved still
(look-dev cameras only; old posters, numbers only) and the viewer shots per tier.
Writes numbers.json and ratio maps (ratio/<pose>-<tier>.png: viewer / no-reflection reference,
9x9-blurred linear luminance on receiver pixels; blue = viewer darker, red = brighter, 1 stop full)."""

import json
import sys
from pathlib import Path

import numpy as np
import OpenImageIO as oiio

V = Path(sys.argv[1])
POSES = json.load(open(V / "poses.json"))
IDX = json.load(open(V / "mask-index.json"))["receivers"]
NAME = {i: n for n, i in IDX.items()}
APPROVED = Path(__file__).resolve().parents[4] / "local-assets/room/blender/lookdev/final"  # numbers only: those stills carry retired stickers
TIERS = ["high", "mid-desktop", "mid-phone", "low"]
LUMA = np.array([0.2126, 0.7152, 0.0722])


def png(path):
    buf = oiio.ImageBuf(str(path))
    s = buf.spec()
    return buf.get_pixels(oiio.UINT8).reshape(s.height, s.width, -1)[..., :3].astype(np.float64)


def lin(c8):
    c = c8 / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def mask(pose):
    buf = oiio.ImageBuf(str(V / "masks" / f"{pose}.exr"))
    s = buf.spec()
    px = buf.get_pixels(oiio.FLOAT).reshape(s.height, s.width, -1)
    r, g = px[..., 0], px[..., 1]
    ids = np.zeros(r.shape, np.int32)
    rec = np.abs(g - 1.0) < 0.02
    ri = np.rint(r * 64.0)
    clean = rec & (np.abs(r * 64.0 - ri) < 0.05)
    ids[clean] = ri[clean].astype(np.int32)
    ids[np.abs(g - 0.5) < 0.02] = -1
    ids[~clean & rec] = -2  # mixed edge
    # erode: keep a pixel only if its 5x5 neighbourhood has the same id
    er = ids.copy()
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            sh = np.roll(np.roll(ids, dy, 0), dx, 1)
            er[sh != ids] = -3
    return ids, er


def box_blur(a, k=9):
    """separable box blur with edge clamp, on a 2-D array"""
    pad = k // 2
    p = np.pad(a, ((pad, pad), (0, 0)), mode="edge")
    c = np.cumsum(p, 0)
    c = np.vstack([np.zeros((1, a.shape[1])), c])
    a = (c[k:] - c[:-k]) / k
    p = np.pad(a, ((0, 0), (pad, pad)), mode="edge")
    c = np.cumsum(p, 1)
    c = np.hstack([np.zeros((a.shape[0], 1)), c])
    return (c[:, k:] - c[:, :-k]) / k


def stats(img, sel):
    if sel.sum() < 50:
        return None
    rgb = img[sel].mean(0)
    L = (lin(img[sel]) @ LUMA).mean()
    return {"rgb": [round(float(x), 1) for x in rgb], "lin_luma": round(float(L), 5), "b_over_r": round(float(rgb[2] / max(rgb[0], 1e-6)), 3), "px": int(sel.sum())}


def pct(a, b):
    return None if (a is None or b is None or b["lin_luma"] <= 0) else round(100 * (a["lin_luma"] / b["lin_luma"] - 1), 1)


def write_png(path, arr):
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    spec = oiio.ImageSpec(arr.shape[1], arr.shape[0], 3, oiio.UINT8)
    out = oiio.ImageOutput.create(str(path))
    out.open(str(path), spec)
    out.write_image(arr)
    out.close()


# named regions (pixel boxes at each pose's own size) intersected with one receiver
REGIONS = json.load(open(V / "regions.json")) if (V / "regions.json").exists() else {}

result = {}
(V / "ratio").mkdir(exist_ok=True)
for pose in POSES:
    ids, er = mask(pose)
    refs = {}
    for kind in ("cycles-norefl", "cycles-refl"):
        p = V / kind / f"{pose}-v1-neutral.png"
        if p.exists():
            refs[kind] = png(p)
    ap = {"desktop_overview": "desktop_overview-v3-neutral.png", "phone_overview": "phone_overview-v3-neutral.png", "detail_screen_wall": "detail_screen_wall-v3-neutral.png"}.get(pose)
    if ap:
        refs["approved"] = png(APPROVED / ap)
    shots = {}
    for t in TIERS:
        p = V / "shots" / t / f"{pose}-full.png"
        if p.exists():
            shots[t] = png(p)
        p = V / "shots" / t / f"{pose}-first.png"
        if p.exists():
            shots[t + "-first"] = png(p)
    if "cycles-norefl" not in refs or not shots:
        continue
    R = result[pose] = {"objects": {}, "regions": {}, "whole": {}}
    recv = er > 0
    for k, img in {**refs, **shots}.items():
        R["whole"][k] = stats(img, recv)
    for i in sorted(set(np.unique(er)) - {-3, -2, -1, 0}):
        sel = er == i
        if sel.sum() < 400:
            continue
        row = {k: stats(img, sel) for k, img in {**refs, **shots}.items()}
        row["pct_vs_norefl"] = {k: pct(row[k], row["cycles-norefl"]) for k in shots}
        if "cycles-refl" in row:
            row["norefl_vs_refl_pct"] = pct(row["cycles-norefl"], row["cycles-refl"])
        if "approved" in row and "cycles-refl" in row:
            row["refl_vs_approved_pct"] = pct(row["cycles-refl"], row["approved"])
        R["objects"][NAME[int(i)]] = row
    for rname, spec in REGIONS.get(pose, {}).items():
        x0, y0, x1, y1 = spec["box"]
        sel = np.zeros_like(recv)
        sel[y0:y1, x0:x1] = True
        objs = spec.get("objects")
        if objs:
            sel &= np.isin(er, [IDX[o] for o in objs])
        else:
            sel &= recv
        row = {k: stats(img, sel) for k, img in {**refs, **shots}.items()}
        row["pct_vs_norefl"] = {k: pct(row[k], row["cycles-norefl"]) for k in shots}
        if "approved" in row:
            row["pct_vs_approved"] = {k: pct(row[k], row["approved"]) for k in shots}
            row["norefl_vs_approved"] = pct(row["cycles-norefl"], row["approved"])
        if "cycles-refl" in row:
            row["pct_vs_refl"] = {k: pct(row[k], row["cycles-refl"]) for k in shots}
            row["norefl_vs_refl"] = pct(row["cycles-norefl"], row["cycles-refl"])
        R["regions"][rname] = row
    # ratio maps
    ref = lin(refs["cycles-norefl"]) @ LUMA
    refb = box_blur(ref)
    for t, img in shots.items():
        if t.endswith("-first"):
            continue
        v = lin(img) @ LUMA
        vb = box_blur(v)
        r = np.log2((vb + 1e-4) / (refb + 1e-4))
        r = np.clip(r, -1, 1)
        rgb = np.zeros(r.shape + (3,))
        rgb[..., 0] = np.where(r > 0, 255, 255 * (1 + r))
        rgb[..., 1] = 255 * (1 - np.abs(r))
        rgb[..., 2] = np.where(r < 0, 255, 255 * (1 - r))
        base = (refs["cycles-norefl"] @ LUMA)[..., None] / 255.0
        rgb = rgb * (0.35 + 0.65 * base)
        rgb[er <= 0] = (refs["cycles-norefl"][er <= 0] * 0.25)
        write_png(V / "ratio" / f"{pose}-{t}.png", rgb)
        # local outliers: share of receiver pixels more than half a stop off
        sel = er > 0
        R.setdefault("ratio_px", {})[t] = {
            "darker_0.5stop_pct": round(float((r[sel] < -0.5).mean() * 100), 2),
            "brighter_0.5stop_pct": round(float((r[sel] > 0.5).mean() * 100), 2),
            "median_stops": round(float(np.median(r[sel])), 3),
        }
    print(pose, "done", flush=True)
json.dump(result, open(V / "numbers.json", "w"), indent=1)
print("numbers.json written")
