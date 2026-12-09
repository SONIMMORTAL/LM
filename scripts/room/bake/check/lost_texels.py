"""Texels a lower tier loses (ids-free): a 2048/1024 texel whose 2x2 / 4x4 block of the 4096 map is
fully lit (E > 0.01) but which is under 10% (near-black) or 50% (> 1 stop darker) of that block's mean.
    python3.13 -I lost_texels.py <bake v<N>/maps dir> [outdir]   (decodes with E0 / K from the args below)"""
import sys
import numpy as np
import OpenImageIO as oiio
M = sys.argv[1].rstrip("/") + "/"
OUT = sys.argv[2] if len(sys.argv) > 2 else None
E0, K = 0.015625, 12.000352
L = np.array([0.2126, 0.7152, 0.0722])
def load(p):
    b = oiio.ImageBuf(p); s = b.spec()
    c = b.get_pixels(oiio.UINT8).reshape(s.height, s.width, -1)[..., :3].astype(np.float64)
    return (E0 * (np.exp2(c / 255 * K) - 1)) @ L
e4 = load(M + "lm-rest-4096.png")
for name, f in (("2048", 2), ("1024", 4)):
    el = load(M + f"lm-rest-{name}.png")
    h, w = e4.shape
    b = e4.reshape(h // f, f, w // f, f).transpose(0, 2, 1, 3).reshape(h // f, w // f, f * f)
    lit = b.min(axis=2) > 0.01
    mean = b.mean(axis=2)
    lost, half = lit & (el < 0.1 * mean), lit & (el < 0.5 * mean)
    print(f"{name}: fully lit blocks {int(lit.sum())}; near-black {int(lost.sum())} ({100 * lost.sum() / lit.sum():.2f}%); >1 stop darker {int(half.sum())} ({100 * half.sum() / lit.sum():.2f}%)")
    if OUT:
        vis = np.zeros(lost.shape + (3,)); vis[..., 1] = np.clip(np.sqrt(mean / 0.5), 0, 1) * 120; vis[half] = [255, 200, 0]; vis[lost] = [255, 0, 0]
        vis = np.ascontiguousarray(vis.astype(np.uint8)); p = f"{OUT}/lost-{name}.png"
        o = oiio.ImageOutput.create(p); o.open(p, oiio.ImageSpec(vis.shape[1], vis.shape[0], 3, oiio.UINT8)); o.write_image(vis); o.close()
