"""Retouch the carousel chevron (">") out of the wall screen's still, for the bake's emitter.

The LOAF train clip (public/room/stereo-screen-loop.mp4, 568 x 320) carries a white ">" carousel
chevron at its right edge in every frame, so there is no clean frame to take: the still
(public/room/stereo-screen-still.webp) is retouched instead. The chevron's strokes are found by
brightness inside a small box at the right edge, grown by two pixels for their soft edges, and
filled by harmonic diffusion from the pixels around them (the image's right edge is left free),
plus a little noise matched to the train's dark panel so the fill doesn't read as a smear.

Run with Blender's own Python (it has numpy and OpenImageIO):

    "/Applications/Blender 5.2.app/Contents/Resources/5.2/python/bin/python3.13" -I \
        scripts/room/bake/retouch_screen_still.py [--src public/room/stereo-screen-still.webp] \
        [--out local-assets/room/blender/screen/stereo-screen-still-clean.png]

The site's own still is not touched (flag it for the site separately). build_scene.py uses the
clean copy as the wall screen's emitter when it exists.
"""

import argparse
from pathlib import Path

import numpy as np
import OpenImageIO as oiio

REPO = Path(__file__).resolve().parents[3]
ap = argparse.ArgumentParser()
ap.add_argument("--src", default=str(REPO / "public/room/stereo-screen-still.webp"))
ap.add_argument("--out", default=str(REPO / "local-assets/room/blender/screen/stereo-screen-still-clean.png"))
ap.add_argument("--box", default="536,84,568,168", help="x0,y0,x1,y1 of the area searched for the chevron")
ap.add_argument("--threshold", type=float, default=0.30, help="sRGB luma above which a pixel in the box is chevron")
args = ap.parse_args()

buf = oiio.ImageBuf(args.src)
img = buf.get_pixels(oiio.FLOAT).reshape(buf.spec().height, buf.spec().width, -1)[..., :3].astype(np.float64)
h, w, _ = img.shape
x0, y0, x1, y1 = (int(v) for v in args.box.split(","))
x1, y1 = min(x1, w), min(y1, h)

luma = img @ np.array([0.2126, 0.7152, 0.0722])
sat = img.max(axis=2) - img.min(axis=2)
mask = np.zeros((h, w), bool)
box = (slice(y0, y1), slice(x0, x1))
mask[box] = (luma[box] > args.threshold) & (sat[box] < 0.16)
# grow by two pixels (the strokes' anti-aliased edges)
for _ in range(2):
    grown = mask.copy()
    grown[1:, :] |= mask[:-1, :]
    grown[:-1, :] |= mask[1:, :]
    grown[:, 1:] |= mask[:, :-1]
    grown[:, :-1] |= mask[:, 1:]
    mask = grown
mask[:, :x0] = False
print(f"chevron mask: {int(mask.sum())} px in box {x0},{y0}-{x1},{y1}")

# Harmonic fill: Jacobi iterations of the 4-neighbour mean over the masked pixels only;
# edge padding makes the image border a free (Neumann) edge
out = img.copy()
ys, xs = np.nonzero(mask)
seed = out[~mask].reshape(-1, 3)
out[mask] = np.median(img[max(0, y0 - 6) : y1 + 6, max(0, x0 - 12) : x0][~mask[max(0, y0 - 6) : y1 + 6, max(0, x0 - 12) : x0]], axis=0)
for _ in range(1500):
    p = np.pad(out, ((1, 1), (1, 1), (0, 0)), mode="edge")
    mean = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]) / 4.0
    out[mask] = mean[mask]

# Matched grain: the dark panel left of the box, high-passed
ref = img[y0:y1, max(0, x0 - 40) : x0 - 4]
ref_lo = ref.mean(axis=(0, 1))
dark = ref[(ref @ np.array([0.2126, 0.7152, 0.0722])) < 0.2]
std = float(dark.std(axis=0).mean()) * 0.6 if len(dark) else 0.01
rng = np.random.default_rng(7)
noise = rng.normal(0.0, std, size=(len(ys), 1))
out[ys, xs] = np.clip(out[ys, xs] + noise, 0.0, 1.0)

Path(args.out).parent.mkdir(parents=True, exist_ok=True)
spec = oiio.ImageSpec(w, h, 3, oiio.UINT8)
ob = oiio.ImageBuf(spec)
ob.set_pixels(oiio.ROI(0, w, 0, h), out.astype(np.float32))
ob.write(args.out)
print(f"wrote {args.out} ({w} x {h}); grain std {std:.4f}")
