"""Numbers for judging a look-dev still (and the live screenshot at the same pose).

    "/Applications/Blender 5.2.app/Contents/Resources/5.2/python/bin/python3.13" -I \
        scripts/room/bake/lookdev_measure.py <image.png> [<image.png> ...] [--regions regions-<camera>.json]

For each image, on 8-bit Rec.709 luma of the sRGB pixels:
  below10    share of the frame under luma 10 (crushed blacks)
  bands      mean RGB and B/R in the shadows (luma 10-50), mids (50-150) and highlights (150-235);
             the grade's gate: shadow B/R above mid B/R (teal shadows, warm highlights)
  regions    mean RGB in each station's box (regions-<camera>.json from render_lookdev.py, scaled to
             the image's size, so a 1440 x 900 live screenshot can be measured with the same boxes)
Prints one JSON object per image.
"""

import argparse
import json

import numpy as np
import OpenImageIO as oiio

ap = argparse.ArgumentParser()
ap.add_argument("images", nargs="+")
ap.add_argument("--regions")
args = ap.parse_args()
reg = json.load(open(args.regions)) if args.regions else None


def load(path):
    buf = oiio.ImageBuf(path)
    spec = buf.spec()
    px = buf.get_pixels(oiio.UINT8).reshape(spec.height, spec.width, -1)[..., :3].astype(np.float64)
    return px


for path in args.images:
    px = load(path)
    h, w, _ = px.shape
    luma = px @ np.array([0.2126, 0.7152, 0.0722])
    out = {"image": path, "size": [w, h], "below10": round(float((luma < 10).mean()) * 100, 1), "bands": {}}
    for name, lo, hi in (("shadows", 10, 50), ("mids", 50, 150), ("highlights", 150, 235)):
        m = (luma >= lo) & (luma < hi)
        if m.sum() == 0:
            continue
        mean = px[m].mean(axis=0)
        out["bands"][name] = {"rgb": [round(float(x)) for x in mean], "b/r": round(float(mean[2] / max(mean[0], 1e-6)), 3), "share": round(float(m.mean()) * 100, 1)}
    if reg:
        sx, sy = w / reg["size"][0], h / reg["size"][1]
        out["regions"] = {}
        for name, (x0, y0, x1, y1) in reg["regions"].items():
            box = px[int(y0 * sy) : int(y1 * sy), int(x0 * sx) : int(x1 * sx)]
            if box.size:
                out["regions"][name] = [round(float(x)) for x in box.reshape(-1, 3).mean(axis=0)]
    top = luma[: h // 4]
    out["top_quarter_luma"] = round(float(top.mean()), 1)
    print(json.dumps(out))
