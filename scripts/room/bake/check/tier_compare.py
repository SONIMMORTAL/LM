"""Lower tiers against High, lightmap only (grey cards): where does a lower tier go much darker or
brighter than High? (black rims on thin parts, bleed, mush). Blender's Python.

    python3.13 -I tier_compare.py <valdir>
Writes tiercmp/<pose>-<tier>.png (High grey with pixels > 0.7 stop darker in blue, brighter in red)
and tiercmp.json (share of lit receiver pixels off by more than 0.7 / 1.5 stops)."""
import json
import sys
from pathlib import Path

import numpy as np
import OpenImageIO as oiio

V = Path(sys.argv[1])
LUMA = np.array([0.2126, 0.7152, 0.0722])


def png(path):
    buf = oiio.ImageBuf(str(path))
    s = buf.spec()
    return buf.get_pixels(oiio.UINT8).reshape(s.height, s.width, -1)[..., :3].astype(np.float64)


def lin(c8):
    c = c8 / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def write_png(path, arr):
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    out = oiio.ImageOutput.create(str(path))
    out.open(str(path), oiio.ImageSpec(arr.shape[1], arr.shape[0], 3, oiio.UINT8))
    out.write_image(arr)
    out.close()


(V / "tiercmp").mkdir(exist_ok=True)
res = {}
for hp in sorted((V / "shots" / "high").glob("*-grey.png")):
    pose = hp.name[: -len("-grey.png")]
    H = png(hp)
    hl = lin(H) @ LUMA
    for tier in ("mid-desktop", "mid-phone", "low"):
        tp = V / "shots" / tier / hp.name
        if not tp.exists():
            continue
        T = png(tp)
        tl = lin(T) @ LUMA
        lit = hl > 0.01  # High shows something there
        r = np.log2((tl + 2e-3) / (hl + 2e-3))
        dark = lit & (r < -0.7)
        bright = lit & (r > 0.7)
        res.setdefault(pose, {})[tier] = {
            "darker_0.7stop_pct": round(float(dark.mean() * 100), 3),
            "darker_1.5stop_pct": round(float((lit & (r < -1.5)).mean() * 100), 3),
            "brighter_0.7stop_pct": round(float(bright.mean() * 100), 3),
            "median_stops": round(float(np.median(r[lit])), 3) if lit.any() else None,
        }
        vis = H * 0.6
        vis[dark] = [40, 90, 255]
        vis[bright] = [255, 60, 40]
        write_png(V / "tiercmp" / f"{pose}-{tier}.png", vis)
json.dump(res, open(V / "tiercmp.json", "w"), indent=1)
for pose, d in res.items():
    print(pose, {t: (v["darker_0.7stop_pct"], v["darker_1.5stop_pct"], v["brighter_0.7stop_pct"]) for t, v in d.items()})
