"""Export the baked room for the site (plan 3.2, phase 2, stage 3: the packer, step 1 of 2).

Headless, read-only on every input (never saves a .blend):

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup \
        -P scripts/room/bake/export_baked.py -- --work <scratch>/v<N> [--bake local-assets/room/blender/bake/v<N>]
        [--out <work>/export]

Inputs: <work>/bake.blend (the bake's scene: every receiver with UVMap then LightUV, the posters
mesh rebuilt from art/posters-layout.json), the bake's manifest (<bake>/bake-manifest.json), the
spec (local-assets/room/blender/bake/bake-spec.json), build_scene.py (its look-dev constants are
read from the source, not copied), the Poly Haven maps (local-assets/room/blender/textures), the
camo tile (public/brand/tiger-camo-tile.webp) and the live room's export
(local-assets/room/blender/export/room-export.glb + .report.json, for the receivers' own pictures
and for which live meshes each baked one replaces).

Writes to <out>/:
  room-baked-raw.glb   the 35 receivers, world space (transforms applied), glTF Y-up, metres; no
                       lights, cameras or other objects. TEXCOORD_0 = UVMap (detail: metres, or
                       the live picture's own UVs), TEXCOORD_1 = LightUV (the bake's atlas).
                       Node names are the live export's dotted names (shell.floor, crate.box...);
                       node extras.room says which live meshes each one replaces. Materials are
                       plain glTF PBR (paint as baseColorFactor, albedo vertex colours as COLOR_0)
                       with extras.room naming the detail texture, its tiling and alpha mode:
                       pack_baked.mjs wires the KTX2 textures from that.
  textures/*.png       the detail textures' sources (derived as the look-dev materials use them)
                       and the receivers' own pictures (from the live export)
  textures.json        per texture: kind, source, colour space, size, mean, notes
  posters-placements.json  every poster quad's centre / normal / size (three.js Y-up), for the
                       sticker check (not shipped)
  export-report.json   what was done to each object (UVs regenerated, walls split by paint
                       zone, vertex colours rewritten) and the checks

Why the lightmap isn't in the glTF material: glTF has no lightmap slot (the occlusion-socket
trick would make three's GLTFLoader treat it as AO), the decode needs a shader patch anyway
(bake spec 2), and every tier swaps the lightmap's size after the first frame. So the glTF carries
TEXCOORD_1 and the manifest carries the maps; the runtime binds them (bake spec 2 / pack manifest)."""

import argparse
import ast
import hashlib
import json
import math
import struct
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
BLENDER_DIR = REPO / "local-assets/room/blender"
LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser(prog="export_baked.py")
ap.add_argument("--work", required=True, help="<scratch>/v<N>: the bake's work folder (bake.blend)")
ap.add_argument("--bake", default=None, help="the bake's output folder (bake-manifest.json); default: local-assets/room/blender/bake/<work's v<N>>")
ap.add_argument("--out", default=None, help="default: <work>/export")
ap.add_argument("--spec", default=str(BLENDER_DIR / "bake/bake-spec.json"))
ap.add_argument("--build-scene", default=str(HERE / "build_scene.py"))
ap.add_argument("--layout", default=str(REPO / "art/posters-layout.json"))
ap.add_argument("--textures", default=str(BLENDER_DIR / "textures"))
ap.add_argument("--camo", default=str(REPO / "public/brand/tiger-camo-tile.webp"))
ap.add_argument("--export-glb", default=str(BLENDER_DIR / "export/room-export.glb"))
ap.add_argument("--export-report", default=str(BLENDER_DIR / "export/room-export.report.json"))
ap.add_argument("--skip-textures", action="store_true", help="geometry only (the texture sources already exist)")
ap.add_argument("--exclude-art", default="", help="comma-separated art ids (posters-layout.json) to leave out of the shipped posters, e.g. the two "
                "'supplied' pieces if the owner says no (local-assets/room/artwork/RIGHTS.md): their quads are dropped here and pack_baked.mjs "
                "blanks their atlas cells. No re-bake: the wall under every poster is filled from the wall around it (bake v4)")
args = ap.parse_args(argv)

WORK = Path(args.work)
BAKE = Path(args.bake) if args.bake else BLENDER_DIR / "bake" / WORK.name
OUT = Path(args.out) if args.out else WORK / "export"
(OUT / "textures").mkdir(parents=True, exist_ok=True)
SPEC = json.load(open(args.spec))
MANIFEST = json.load(open(BAKE / "bake-manifest.json"))
RECEIVERS = [n for k, v in SPEC["receivers"].items() if isinstance(v, list) for n in v]
T0 = time.time()
REPORT = {"objects": {}, "checks": {}, "notes": []}


def log(*parts):
    print(f"[export {time.time() - T0:6.1f}s]", *parts, flush=True)


# ── build_scene.py's look-dev constants, read from its source (never copied by hand) ─────────


class Consts:
    """Module-level literals of build_scene.py, and the literal arguments of its material calls"""

    def __init__(self, path):
        self.tree = ast.parse(Path(path).read_text())
        self.v = {}
        for node in self.tree.body:
            if isinstance(node, ast.Assign):
                for tgt in node.targets:
                    try:
                        val = self.lit(node.value)
                    except ValueError:
                        continue
                    if isinstance(tgt, ast.Name):
                        self.v[tgt.id] = val
                    elif isinstance(tgt, ast.Tuple) and isinstance(val, tuple) and len(val) == len(tgt.elts):
                        for e, x in zip(tgt.elts, val):
                            if isinstance(e, ast.Name):
                                self.v[e.id] = x

    def lit(self, n):
        """Fold a literal expression (constants, names already read, tuples, unary minus, + - * /); anything else raises"""
        if isinstance(n, ast.Constant):
            return n.value
        if isinstance(n, ast.Name):
            if n.id in self.v:
                return self.v[n.id]
            raise ValueError(n.id)
        if isinstance(n, (ast.Tuple, ast.List)):
            return tuple(self.lit(e) for e in n.elts)
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.USub):
            return -self.lit(n.operand)
        if isinstance(n, ast.BinOp):
            a, b = self.lit(n.left), self.lit(n.right)
            if isinstance(n.op, ast.Add):
                return a + b
            if isinstance(n.op, ast.Sub):
                return a - b
            if isinstance(n.op, ast.Mult):
                return a * b
            if isinstance(n.op, ast.Div):
                return a / b
        raise ValueError(ast.dump(n)[:60])

    def calls(self, func):
        """[(positional, keywords)] of every call to `func` whose arguments are literals"""
        out = []
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == func:
                pos, kw = [], {}
                for a in node.args:
                    try:
                        pos.append(self.lit(a))
                    except ValueError:
                        pos.append(None)
                for k in node.keywords:
                    try:
                        kw[k.arg] = self.lit(k.value)
                    except ValueError:
                        kw[k.arg] = None
                out.append((pos, kw))
        return out

    def call(self, func, first):
        for pos, kw in self.calls(func):
            if pos and pos[0] == first:
                return pos, kw
        raise SystemExit(f"build_scene.py: no {func}({first!r}, ...) call")


C = Consts(args.build_scene)
need = ["COL_DADO", "COL_UPPER", "COL_FACADE", "COL_CEILING", "CAMO_WASH", "BRICK_TILE", "WALL_TILE", "CAMO_TILE", "COUCH_CAMO_TILE",
        "CONCRETE_TILE", "PLYWOOD_TILE", "METAL_TILE", "CARPET_TILE", "ALBEDO_FLOOR", "DADO_TOP", "BAND_TOP", "JOINT_GRID", "JOINT_OFFSET_X"]
missing = [k for k in need if k not in C.v]
if missing:
    raise SystemExit(f"build_scene.py constants not found: {missing}")
K_ = C.v


def srgb_to_lin(x):
    x = np.asarray(x, np.float64)
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def hex_lin(h):
    h = h.lstrip("#")
    return tuple(float(srgb_to_lin(int(h[i : i + 2], 16) / 255)) for i in (0, 2, 4))


def lum(c):
    return float(np.dot(np.asarray(c[:3], np.float64), LUMA))


# ── Images (OpenImageIO: the stored values, no colour conversion) ───────────────────────────


def read_img(path):
    """float array [rows top-down, cols, ch] of the stored (encoded) values in 0..1"""
    p = str(path)
    if p.lower().endswith(".webp"):
        img = bpy.data.images.load(p, check_existing=True)
        w, h = img.size
        a = np.empty(w * h * 4, np.float32)
        img.pixels.foreach_get(a)
        # Blender converts 8-bit sRGB to its float buffer unchanged (pixels are the encoded values),
        # rows bottom-up
        return np.flipud(a.reshape(h, w, 4))[..., : (4 if img.depth == 32 else 3)].copy()
    import OpenImageIO as oiio

    i = oiio.ImageInput.open(p)
    if i is None:
        raise SystemExit(f"cannot read {p}")
    a = i.read_image(oiio.FLOAT)
    i.close()
    return np.asarray(a, np.float32).copy()


def write_png8(path, a, bits=8):
    """a: float 0..1 encoded values, rows top-down"""
    import OpenImageIO as oiio

    a = np.asarray(a, np.float32)
    if a.ndim == 2:
        a = a[..., None]
    if bits == 16:
        u = np.clip(np.round(a * 65535), 0, 65535).astype(np.uint16)
        fmt = oiio.UINT16
    else:
        u = np.clip(np.round(a * 255), 0, 255).astype(np.uint8)
        fmt = oiio.UINT8
    u = np.ascontiguousarray(u)
    h, w, ch = u.shape
    o = oiio.ImageOutput.create(str(path))
    o.open(str(path), oiio.ImageSpec(w, h, ch, fmt))
    o.write_image(u)
    o.close()


def lin_to_srgb(y):
    y = np.clip(np.asarray(y, np.float64), 0, 1)
    return np.where(y <= 0.0031308, 12.92 * y, 1.055 * np.power(y, 1 / 2.4) - 0.055)


def maps(name):
    base = Path(args.textures) / name
    return {k: base / f"{name}_{k}_2k.jpg" for k in ("diff", "nor_gl", "arm", "disp")}


# ── 1. The bake scene and its gates ──────────────────────────────────────────────────────────
bpy.ops.wm.open_mainfile(filepath=str(WORK / "bake.blend"))
log("opened", WORK / "bake.blend")
layout = json.load(open(args.layout))
blob = json.dumps(layout["placements"], sort_keys=True, separators=(",", ":")).encode()
placements_hash = hashlib.sha256(blob).hexdigest()[:16]
h = hashlib.sha1()
for name in ("atlas-2048.webp", "atlas-1024.webp"):
    h.update((REPO / "public/room/posters" / name).read_bytes())
atlas_version = h.hexdigest()[:8]
posters = bpy.data.objects["shell.posters"]
gate = {
    "posters_source": "posters-layout.json" in str(posters.get("source", "")),
    "placements_hash": [posters.get("placements_hash"), placements_hash, MANIFEST["posters"]["placements_hash"]],
    "atlas_version": [posters.get("atlas_version"), atlas_version, layout["atlas"]["version"], MANIFEST["posters"]["atlas_version"]],
}
if not gate["posters_source"] or len(set(gate["placements_hash"])) != 1 or len(set(gate["atlas_version"])) != 1:
    raise SystemExit(f"posters gate failed: {gate}")
log(f"posters gate: rebuilt from the layout, placements {placements_hash}, atlas {atlas_version}")
REPORT["checks"]["posters_gate"] = gate
missing = [n for n in RECEIVERS if n not in bpy.data.objects]
if missing:
    raise SystemExit(f"receivers missing from bake.blend: {missing}")
EXCLUDE_ART = [a for a in args.exclude_art.split(",") if a]
if EXCLUDE_ART:
    art_ids = [a["id"] for a in layout["art"]]
    unknown = [a for a in EXCLUDE_ART if a not in art_ids]
    if unknown:
        raise SystemExit(f"--exclude-art: no such art in posters-layout.json: {unknown}")
    pme = posters.data
    pl_attr = pme.attributes["poster_placement"].data
    drop = [p.index for p in pme.polygons if art_ids[layout["placements"][pl_attr[p.index].value]["art"]] in EXCLUDE_ART]
    bm_ = bmesh.new()
    bm_.from_mesh(pme)
    bm_.faces.ensure_lookup_table()
    bmesh.ops.delete(bm_, geom=[bm_.faces[i] for i in drop], context="FACES")
    bm_.to_mesh(pme)
    bm_.free()
    pme.update()
    REPORT["excluded_art"] = {"art": EXCLUDE_ART, "quads_dropped": len(drop)}
    log(f"posters: left out {EXCLUDE_ART} ({len(drop)} quads)")
REPORT["excluded_art"] = REPORT.get("excluded_art", {"art": [], "quads_dropped": 0})

export_report = json.load(open(args.export_report))
live_nodes = {n["name"]: n for n in export_report["nodes"]}
# the rebuilt shell replaces these live (exported) meshes; build_scene.py REPLACED
REPLACES = {
    "shell.floor": ["shell.floor"],
    "shell.ceiling": ["shell.ceiling"],
    "shell.sidewalk": ["shell.sidewalk"],
    "shell.wall-back": ["shell.wall-back", "shell.band-back.camo"],
    "shell.wall-left": ["shell.wall-left", "shell.band-left.camo"],
    "shell.wall-right": ["shell.wall-right", "shell.band-right.camo"],
    "shell.wall-front": ["shell.wall-front-inside", "shell.facade", "shell.opening-reveals"],
}
for n, lst in REPLACES.items():
    for x in lst:
        if x not in live_nodes:
            raise SystemExit(f"{n} replaces {x}, which the live export doesn't have")

# ── 2. Look-dev numbers the materials need ──────────────────────────────────────────────────
DADO_TOP, BAND_TOP = K_["DADO_TOP"], K_["BAND_TOP"]
RELIEF = {"brick": 1.2125, "metal": 1.12, "carpet": 1.6, "kraft": 1.188}  # max of each relief term (stored / max)
texinfo = {}


def stat_rgb(a):
    return [round(float(x), 5) for x in a.reshape(-1, a.shape[-1]).mean(0)[:3]]


def make_textures():
    """The detail textures' sources, derived the way the look-dev materials use the maps"""
    T = OUT / "textures"
    # brick relief: the brick's shading only (shade x ao_mul of painted_brick_material), grey
    m = maps("painted_brick")
    diff = srgb_to_lin(read_img(m["diff"])[..., :3])
    arm = read_img(m["arm"])
    L = diff @ LUMA
    face = float(np.percentile(L[::7, ::7], 60))  # BRICK_FACE_LUM (build_scene: p60, stride 7)
    shade = 0.15 + 0.85 * np.minimum(L / face, 1.25)
    ao_mul = 0.45 + 0.55 * arm[..., 0]
    relief = shade * ao_mul
    write_png8(T / "brick-relief.png", lin_to_srgb(np.repeat((relief / RELIEF["brick"])[..., None], 3, -1)))
    texinfo["brick-relief"] = {"kind": "albedo", "space": "srgb", "size": list(relief.shape[::-1]), "source": str(m["diff"].relative_to(REPO)) + " + arm.R",
                               "stored": f"relief / {RELIEF['brick']} (relief = (0.15 + 0.85 min(lum/p60, 1.25)) x (0.45 + 0.55 ao))",
                               "relief_mean": round(float(relief.mean()), 4), "scale": RELIEF["brick"], "brick_face_lum": round(face, 4),
                               "roughness_mean": round(float(arm[..., 1].mean()), 4)}
    # concrete albedo: the diffuse map with its AO mix (concrete_material: x (0.5 + 0.5 ao)), colour
    m = maps("concrete_floor_worn_001")
    diff = srgb_to_lin(read_img(m["diff"])[..., :3])
    arm = read_img(m["arm"])
    alb = diff * (0.5 + 0.5 * arm[..., :1])
    # the map is dark (mean ~0.09): stored brightened by `scale` (its p99.9 at 0.9) so the paint factor,
    # tint x gain / scale, stays under glTF's 1.0 cap (the sidewalk needs ~3x the map's own albedo)
    scale = round(0.9 / float(np.percentile(alb.max(-1), 99.9)), 4)
    stored = np.clip(alb * scale, 0, 1)
    write_png8(T / "concrete-albedo.png", lin_to_srgb(stored))
    texinfo["concrete-albedo"] = {"kind": "albedo", "space": "srgb", "size": list(alb.shape[1::-1]), "source": str(m["diff"].relative_to(REPO)) + " x (0.5 + 0.5 arm.R)",
                                  "stored": f"albedo x {scale} (the factor divides it out)", "scale": scale, "clipped_pct": round(float((alb * scale > 1).any(-1).mean() * 100), 3),
                                  "mean_rgb": stat_rgb(stored), "diff_mean_lum": round(float((diff @ LUMA).mean()), 5), "roughness_mean": round(float(arm[..., 1].mean()), 4)}
    nor = read_img(m["nor_gl"])[..., :3]
    write_png8(T / "concrete-normal.png", nor)
    texinfo["concrete-normal"] = {"kind": "normal", "space": "linear", "size": list(nor.shape[1::-1]), "source": str(m["nor_gl"].relative_to(REPO)), "convention": "OpenGL (+Y), as glTF"}
    # plywood albedo: the diffuse map as it is (colour); the counter top and the pallets tint it
    m = maps("plywood")
    diff = srgb_to_lin(read_img(m["diff"])[..., :3])
    arm = read_img(m["arm"])
    write_png8(T / "plywood-albedo.png", lin_to_srgb(diff))
    texinfo["plywood-albedo"] = {"kind": "albedo", "space": "srgb", "size": list(diff.shape[1::-1]), "source": str(m["diff"].relative_to(REPO)),
                                 "mean_rgb": stat_rgb(diff), "roughness_mean": round(float(arm[..., 1].mean()), 4)}
    # rusty metal relief: painted_metal_material's paint shading (0.4 + 0.6 min(lum/0.16, 1.2)), grey;
    # the rust colour is not carried (it needs a second texture)
    m = maps("rusty_painted_metal")
    diff = srgb_to_lin(read_img(m["diff"])[..., :3])
    rel = 0.4 + 0.6 * np.minimum((diff @ LUMA) / 0.16, 1.2)
    write_png8(T / "metal-relief.png", lin_to_srgb(np.repeat((rel / RELIEF["metal"])[..., None], 3, -1)))
    texinfo["metal-relief"] = {"kind": "albedo", "space": "srgb", "size": list(rel.shape[::-1]), "source": str(m["diff"].relative_to(REPO)),
                               "stored": f"(0.4 + 0.6 min(lum/0.16, 1.2)) / {RELIEF['metal']}", "relief_mean": round(float(rel.mean()), 4), "scale": RELIEF["metal"],
                               "omitted": "the rust colour and mask (rust 0.4 pipes / 0.55 shutter in look-dev)"}
    # carpet relief: carpet_material's pile and dirt (min(lum/0.05, 1.6)), grey
    m = maps("dirty_carpet")
    diff = srgb_to_lin(read_img(m["diff"])[..., :3])
    rel = np.minimum((diff @ LUMA) / 0.05, 1.6)
    write_png8(T / "carpet-relief.png", lin_to_srgb(np.repeat((rel / RELIEF["carpet"])[..., None], 3, -1)))
    texinfo["carpet-relief"] = {"kind": "albedo", "space": "srgb", "size": list(rel.shape[::-1]), "source": str(m["diff"].relative_to(REPO)),
                                "stored": f"min(lum/0.05, 1.6) / {RELIEF['carpet']}", "relief_mean": round(float(rel.mean()), 4), "scale": RELIEF["carpet"]}
    # kraft board: cardboard_material's mottling (fibre 38/m x blotch 4/m), generated tileable over
    # 0.5 m (periodic band-limited noise), grey
    rng = np.random.default_rng(20261209)
    N, tile = 1024, 0.5

    def periodic_noise(cycles_per_m, octaves, rough):
        out = np.zeros((N, N))
        fy, fx = np.meshgrid(np.fft.fftfreq(N) * N / tile, np.fft.fftfreq(N) * N / tile, indexing="ij")
        f = np.hypot(fx, fy)
        amp = 1.0
        for o in range(octaves):
            c = cycles_per_m * (2**o)
            band = np.exp(-0.5 * ((f - c) / (0.45 * c)) ** 2)
            spec = (rng.standard_normal((N, N)) + 1j * rng.standard_normal((N, N))) * band
            n = np.fft.ifft2(spec).real
            out += amp * n / n.std()
            amp *= rough
        out = out / out.std() * 0.11 + 0.5  # Blender noise Fac: mean ~0.5, sd ~0.1
        return out

    fibre = periodic_noise(38.0, 3, 0.6)
    blotch = periodic_noise(4.0, 2, 0.5)

    def mr(x, a, b, c, d):
        return c + (d - c) * np.clip((x - a) / (b - a), 0, 1)

    mott = mr(fibre, 0.3, 0.7, 0.88, 1.1) * mr(blotch, 0.3, 0.7, 0.86, 1.08)
    write_png8(T / "kraft-mottle.png", lin_to_srgb(np.repeat((mott / RELIEF["kraft"])[..., None], 3, -1)))
    texinfo["kraft-mottle"] = {"kind": "albedo", "space": "srgb", "size": [N, N], "source": "generated (periodic noise, seed 20261209): cardboard_material's fibre x blotch",
                               "tile_m": tile, "stored": f"mottle / {RELIEF['kraft']}", "relief_mean": round(float(mott.mean()), 4), "scale": RELIEF["kraft"],
                               "omitted": "the flutes' relief (bump only)"}
    # camo: the brand tile (its mean is needed for the wall wash and the band)
    camo = read_img(args.camo)[..., :3]
    camo_lin = srgb_to_lin(camo)
    texinfo["camo"] = {"kind": "albedo", "space": "srgb", "size": list(camo.shape[1::-1]), "source": str(Path(args.camo).relative_to(REPO)),
                       "mean_rgb": stat_rgb(camo_lin), "file": str(Path(args.camo).relative_to(REPO)), "note": "encoded by pack_baked.mjs straight from the WebP"}
    # the posters atlas: straight from public/room/posters (pack_baked.mjs reads the WebPs)
    texinfo["posters-atlas"] = {"kind": "albedo-alpha", "space": "srgb", "size": [2048, 2048], "source": "public/room/posters/atlas-2048.webp, atlas-1024.webp",
                                "atlas_version": atlas_version, "files": {"2048": "public/room/posters/atlas-2048.webp", "1024": "public/room/posters/atlas-1024.webp"}}
    # the receivers' own pictures, from the live export (as the site draws them today)
    b = Path(args.export_glb).read_bytes()
    jl = struct.unpack("<I", b[12:16])[0]
    j = json.loads(b[20 : 20 + jl])
    bin0 = 20 + jl + 8
    wanted = {("crate-box", "baseColorTexture"): "crate-box", ("newrelease-stand", "baseColorTexture"): "newrelease-stand",
              ("pegboard-dark", "baseColorTexture"): "pegboard", ("bay-whitewash", "baseColorTexture"): "bay-whitewash",
              ("walnut", "baseColorTexture"): "walnut", ("walnut", "metallicRoughnessTexture"): "walnut-mr"}
    for m_ in j["materials"]:
        pbr = m_.get("pbrMetallicRoughness", {})
        for slot in ("baseColorTexture", "metallicRoughnessTexture"):
            key = wanted.get((m_["name"], slot))
            if not key or slot not in pbr:
                continue
            im = j["images"][j["textures"][pbr[slot]["index"]]["source"]]
            bv = j["bufferViews"][im["bufferView"]]
            data = b[bin0 + bv.get("byteOffset", 0) : bin0 + bv.get("byteOffset", 0) + bv["byteLength"]]
            ext = "jpg" if "jpeg" in im["mimeType"] else "png"
            p = T / f"live-{key}.{ext}"
            p.write_bytes(data)
            a = read_img(p)
            texinfo[f"live-{key}"] = {"kind": "mr" if key.endswith("-mr") else ("albedo-alpha" if a.shape[-1] == 4 and float(a[..., 3].min()) < 0.99 else "albedo"),
                                      "space": "linear" if key.endswith("-mr") else "srgb", "size": [a.shape[1], a.shape[0]],
                                      "source": f"room-export.glb material {m_['name']} {slot} (the live room's own picture)", "file": p.name}
    # the floor's saw-cut joints (concrete_material joints=JOINT_GRID): one 2 m cell, the joint lines
    # through the middle of both axes, the groove's darkening 1 - 0.5 smoothstep(5.5 mm -> 2.5 mm)
    # from the joint's centre line, supersampled 8x. Linear; the occlusion slot (a gain on the baked
    # light, which is all the light a receiver gets: the same as darkening the albedo)
    G = K_["JOINT_GRID"]
    N = 512
    ss = 8
    x = (np.arange(N * ss) + 0.5) / (N * ss) * G - G / 2  # metres from the joint line
    d = np.abs(x)
    t = np.clip((d - 0.0055) / (0.0025 - 0.0055), 0, 1)
    groove = t * t * (3 - 2 * t)
    g1 = groove.reshape(N, ss).mean(1)  # per texel, 1-D; the 2-D groove is the max of both axes'
    gx = np.maximum(g1[None, :], g1[:, None])
    jm = 1 - 0.5 * gx
    write_png8(T / "floor-joints.png", np.repeat(jm[..., None], 3, -1))
    texinfo["floor-joints"] = {"kind": "ao", "space": "linear", "size": [N, N], "source": f"generated: concrete_material's saw-cut joints ({G} m grid, x offset {K_['JOINT_OFFSET_X']} m, groove x0.5 within 2.5-5.5 mm)",
                               "cell_m": G, "stored": "1 - 0.5 groove (linear), joint lines through u = 0.5 and v = 0.5", "mean": round(float(jm.mean()), 5)}
    for k in ("brick-relief", "concrete-albedo", "concrete-normal", "plywood-albedo", "metal-relief", "carpet-relief", "kraft-mottle", "floor-joints"):
        texinfo[k]["file"] = f"{k}.png"
    json.dump(texinfo, open(OUT / "textures.json", "w"), indent=1)
    log("texture sources:", ", ".join(sorted(texinfo)))


if args.skip_textures and (OUT / "textures.json").exists() and "floor-joints" in json.load(open(OUT / "textures.json")):
    texinfo = json.load(open(OUT / "textures.json"))
else:
    make_textures()

CAMO_MEAN = np.array(texinfo["camo"]["mean_rgb"])
WASH_MEAN = (1 - K_["CAMO_WASH"]) + K_["CAMO_WASH"] * CAMO_MEAN  # mix(0.24, white, camo) = 0.76 + 0.24 camo
BRICK = texinfo["brick-relief"]
CONC = texinfo["concrete-albedo"]
PLY = texinfo["plywood-albedo"]


def clamp01(c):
    """a glTF baseColorFactor: never silently clipped (a clipped factor darkens the surface)"""
    if max(c) > 1.0005 or min(c) < 0:
        raise SystemExit(f"a base colour factor is out of 0..1: {[round(float(x), 4) for x in c]} (store the texture brighter and divide its scale out)")
    return [round(float(min(1.0, max(0.0, x))), 5) for x in c]


def concrete_factor(tint_hex, target, slow=1.0):
    tint = hex_lin(tint_hex)
    gain = target / (CONC["diff_mean_lum"] * lum(tint)) * slow
    return clamp01([c * gain / CONC.get("scale", 1.0) for c in tint])


# the floor's procedural terms (concrete_material), carried as means or as the joints texture
SLOW_MEAN = 0.99  # map_range(noise 0.55/m, 0.3-0.7 -> 0.9-1.08): mean of a ~N(0.5, 0.1) noise
SCUFF_MEAN = 0.1  # map_range(noise 9/m, 0.58-0.7 -> 0-1): the share of a ~N(0.5, 0.1) noise above 0.58, softened
WEAR_DARKEN = round(0.14 + 0.25 * SCUFF_MEAN, 4)
_G, _OX = K_["JOINT_GRID"], K_["JOINT_OFFSET_X"]
# glTF UV = (x, 1 - y) in Blender metres; the texture's joint lines are at 0.5: joints at x = kG - offset, y = kG
JOINT_TF = {"scale": [round(1 / _G, 6), round(1 / _G, 6)], "offset": [round((0.5 + _OX / _G) % 1.0, 6), round((0.5 - 1 / _G) % 1.0, 6)]}


fl_pos, _ = C.call("concrete_material", "floor-concrete")
ce_pos, _ = C.call("concrete_material", "ceiling-paint")
sw_pos, _ = C.call("concrete_material", "sidewalk-concrete")
ce_target = ce_pos[2] if ce_pos[2] is not None else lum(hex_lin(K_["COL_CEILING"]))
pipes_pos, pipes_kw = C.call("painted_metal_material", "pipes-painted-metal")
shut_pos, shut_kw = C.call("painted_metal_material", "shutter-metal")


def metal_params(pos, kw):
    rust = pos[2]
    paint_rough = kw.get("paint_rough", pos[3] if len(pos) > 3 else 0.42) or 0.42
    metallic = kw.get("metallic", pos[4] if len(pos) > 4 else 0.55) or 0.55
    return rust, paint_rough, metallic


TOP_RGB = (0.195, 0.093, 0.037)
for node in ast.walk(C.tree):  # counter top colour: build_scene's top_rgb
    if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "top_rgb" for t in node.targets):
        TOP_RGB = C.lit(node.value)


def brick_factor(col_hex):
    return clamp01(np.array(hex_lin(col_hex)) * WASH_MEAN * BRICK["scale"])


def brick_rough(zone_rough):
    return round(zone_rough * 0.75 + BRICK["roughness_mean"] * 0.25, 3)


brick_tf = {"tile_m": K_["BRICK_TILE"]}
WASH_NOTE = f"the {K_['CAMO_WASH']:.0%} camo wash over the {K_['WALL_TILE'][0]} x {K_['WALL_TILE'][1]} m tile is not carried (one texture per material); its mean is in the factor"

# Export materials: name -> (glTF PBR, extras.room). factor x COLOR_0 x texture = the look-dev albedo
# (up to what each note says is left out)
MATS = {
    "wall-dado": dict(factor=brick_factor(K_["COL_DADO"]), rough=brick_rough(0.62), detail="brick-relief", tf=brick_tf, notes=[WASH_NOTE]),
    "wall-band-camo": dict(factor=[1.0, 1.0, 1.0], rough=brick_rough(0.6), detail="camo",
                           tf={"tile_m": K_["CAMO_TILE"], "foot_m": DADO_TOP},
                           occlusion={"texture": "brick-relief", "tiling": brick_tf, "gain": RELIEF["brick"]},
                           notes=["the brick relief under the band is the occlusion texture (brick-relief, the walls' own), applied as a gain of "
                                  f"{RELIEF['brick']} on the baked light (lightmap-material.mjs: ao = texel.r x aoMapIntensity): albedo = camo x relief, as look-dev"]),
    "wall-upper": dict(factor=brick_factor(K_["COL_UPPER"]), rough=brick_rough(0.88), detail="brick-relief", tf=brick_tf, notes=[WASH_NOTE]),
    "facade-brick": dict(factor=brick_factor(K_["COL_FACADE"]), rough=brick_rough(0.9), detail="brick-relief", tf=brick_tf, notes=[WASH_NOTE]),
    "floor-concrete": dict(factor=concrete_factor(fl_pos[1], fl_pos[2], SLOW_MEAN), rough=round(fl_pos[3] + (fl_pos[4] - fl_pos[3]) * CONC["roughness_mean"], 3),
                           detail="concrete-albedo", normal="concrete-normal", normal_scale=fl_pos[5] if len(fl_pos) > 5 else 0.55,
                           tf={"tile_m": K_["CONCRETE_TILE"]}, vc="wear",
                           occlusion={"texture": "floor-joints", "transform": JOINT_TF, "gain": 1.0},
                           notes=[f"wear (walking lanes) is COLOR_0: 1 - {WEAR_DARKEN} wear (0.14 ground-in grime + the heel scuffs' mean 0.25 x {SCUFF_MEAN})",
                                  f"the slow variation's mean ({SLOW_MEAN}) is in the factor", "the saw-cut joints are the occlusion texture floor-joints (gain 1)",
                                  "the joints' roughness and bump are not carried"]),
    "ceiling-paint": dict(factor=concrete_factor(ce_pos[1] if isinstance(ce_pos[1], str) else K_["COL_CEILING"], ce_target),
                          rough=round(ce_pos[3] + (ce_pos[4] - ce_pos[3]) * CONC["roughness_mean"], 3), detail="concrete-albedo", tf={"tile_m": K_["CONCRETE_TILE"]}),
    "sidewalk-concrete": dict(factor=concrete_factor(sw_pos[1], sw_pos[2]), rough=round(sw_pos[3] + (sw_pos[4] - sw_pos[3]) * CONC["roughness_mean"], 3),
                              detail="concrete-albedo", tf={"tile_m": K_["CONCRETE_TILE"]}),
    "posters-collage": dict(factor=[1, 1, 1], rough=0.7, detail="posters-atlas", alpha="BLEND",
                            notes=["the paper's relief, paste edges and the framed pieces' glazing are not carried"]),
    "prop-matte": dict(factor=[1, 1, 1], rough=0.72, vc="albedo"),
    "prop-metal": dict(factor=[1, 1, 1], rough=0.4, metal=0.6, vc="albedo"),
    "pipes-painted-metal": dict(factor=[1, 1, 1], rough=metal_params(pipes_pos, pipes_kw)[1], metal=round(metal_params(pipes_pos, pipes_kw)[2] * (1 - 0.5 * metal_params(pipes_pos, pipes_kw)[0]), 3),
                                detail="metal-relief", tf={"tile_m": K_["METAL_TILE"]}, vc="albedo x relief scale", uv="metres",
                                notes=["rust colour not carried; metalness lowered by half the rust amount"]),
    "shutter-metal": dict(factor=[1, 1, 1], rough=metal_params(shut_pos, shut_kw)[1], metal=round(metal_params(shut_pos, shut_kw)[2] * (1 - 0.5 * metal_params(shut_pos, shut_kw)[0]), 3),
                          detail="metal-relief", tf={"tile_m": K_["METAL_TILE"]}, vc="albedo x relief scale", uv="metres",
                          notes=["rust colour not carried; metalness lowered by half the rust amount"]),
    "tiger-camo": dict(factor=[1, 1, 1], rough=0.86, detail="camo", tf={"tile_m": K_["COUCH_CAMO_TILE"]}, uv="metres",
                       notes=["box-projected at the site's couch scale, as look-dev; the canvas weave and sheen are not carried"]),
    "counter-top-wood": dict(factor=clamp01([TOP_RGB[i] / PLY["mean_rgb"][i] for i in range(3)]), rough=0.49, detail="plywood-albedo",
                             tf={"tile_m": K_["PLYWOOD_TILE"]}, uv="metres", vc="white", notes=["the varnish coat is not carried"]),
    "walnut": dict(factor=[1, 1, 1], rough=1.0, metal=0.0, detail="live-walnut", mr="live-walnut-mr", notes=["the oiled coat is not carried"]),
    "rug-carpet": dict(factor=[1, 1, 1], rough=0.95, detail="carpet-relief", tf={"tile_m": K_["CARPET_TILE"]}, uv="metres", vc="albedo x relief scale"),
    "pallet-plywood": dict(factor=[1, 1, 1], rough=0.87, detail="plywood-albedo", tf={"tile_m": K_["PLYWOOD_TILE"]}, uv="metres", vc="plywood tint",
                           notes=["COLOR_0 = the pallet's tint normalised to the plywood (plywood_material), x the rough-sawn grey"]),
    "crate-box": dict(factor=[1, 1, 1], rough=0.7, detail="live-crate-box"),
    "cardboard-kraft": dict(factor=[1, 1, 1], rough=0.88, detail="kraft-mottle", tf={"tile_m": texinfo["kraft-mottle"]["tile_m"]}, uv="metres", vc="albedo x relief scale"),
    "newrelease-stand": dict(factor=[1, 1, 1], rough=0.62, detail="live-newrelease-stand", vc="albedo"),
    "pegboard-dark": dict(factor=[1, 1, 1], rough=0.85, detail="live-pegboard"),
    "bay-whitewash": dict(factor=[1, 1, 1], rough=0.92, detail="live-bay-whitewash", alpha="MASK"),
    "dvd-tower-body": dict(factor=[1, 1, 1], rough=0.5, vc="albedo"),
    "crt-set-and-stand": dict(factor=[1, 1, 1], rough=0.52, vc="albedo"),
}
# ── Calibration: the browser (lightmap x albedo through lightmap-material.mjs) against the approved
# look minus reflections (Cycles with every object hidden from glossy rays), measured per receiver
# over the site's poses by the bake's viewer check (README, step 7; bake v4, High). What it
# corrects is what the lightmap-times-albedo model can't carry: Cycles' coats (varnish, oil,
# glazing), sheen (the couch canvas, the rug's pile), bump-shaded relief, and specular layers
# beyond three's single dielectric one. The look-dev albedo stays in the glTF untouched:
#   CALIBRATION        export material -> light gain, shipped as the manifest's
#                      materials[name].lightMapIntensity (patchReceiver multiplies the decoded
#                      lightmap by it; a gain may exceed 1, which a glTF factor can't)
#   OBJECT_CALIBRATION object -> {export material: factor} on its COLOR_0 (materials shared by
#                      several pieces, e.g. prop-matte: the counter front, the joists)
#   VC_TINT            export material -> per-channel factor on COLOR_0 (the rug's sheen lifts green
#                      and blue in Cycles)
# Medians over the poses that see each piece (luminance > 0.002), High, energy term on. Re-measure
# after any material change in build_scene.py; keep it short
CALIBRATION = {
    "wall-upper": 0.96,  # cream walls +3.9 to +4.5% (overview, detail)
    "wall-dado": 0.97,  # +2.4 to +4.9%
    "wall-band-camo": 0.94,  # +3.3 (detail) to +9.6% (overview)
    "facade-brick": 0.96,  # the walls' model, outside
    "floor-concrete": 0.97,  # median +2.9% (+0.2 to +7.9) over 15 poses
    "posters-collage": 1.0,  # the 1024 atlas: within 1%; the 2048 one gets UPGRADE_CALIBRATION below
    "pipes-painted-metal": 0.94,  # +10.2% over 9 poses (dark: the tone curve's toe roughly squares a gain, so dark pieces take about its square root)
    "crt-set-and-stand": 0.91,  # +10 to +14%
    "walnut": 0.94,  # +6.7% (oiled coat)
    "counter-top-wood": 0.89,  # the counter +12% at the shelf station (varnish coat)
    "tiger-camo": 1.06,  # couch -4.6 to -9.9%, counter panel -7% (canvas sheen)
    "cardboard-kraft": 1.05,  # storage boxes -5.3%
    "shutter-metal": 0.93,  # +8.7% (dark)
    "sidewalk-concrete": 0.96,  # +4.4%
}
OBJECT_CALIBRATION = {
    "shell.counter.matte": {"prop-matte": 0.82},  # the counter front +17 to +26% (dark, glossy paint)
    "shell.ceiling-joists-pipes-fixtures.matte": {"prop-matte": 1.04},  # -4.1%
    "shell.wall-screen-body.matte": {"prop-matte": 1.02},  # -4.7% (dark: 1.05 overshot to +3.3%)
}
VC_TINT = {
    # the sheen's white: Cycles sRGB [48, 3.6, 14] vs [48.7, 0.8, 6.3] at the pendant, table and book
    # poses; through the inverse of PBR Neutral's toe (it crushes the darkest channel) that is about
    # x1.13 / x1.9 / x1.85 in scene linear
    "rug-carpet": [1.13, 1.9, 1.85],
}
# a light gain that comes with an upgrade texture (set with it): the 2048 poster atlas reads 3-4%
# brighter than the 1024 one at the same poses (+3.0% over 18 poses on High; -3.9% on Mid phone and
# Low at 0.97 for both)
UPGRADE_CALIBRATION = {"posters-collage": {"posters-atlas@2048": 0.97}}
for _n, _k in CALIBRATION.items():
    MATS[_n]["calibration"] = _k
for _n, _k in UPGRADE_CALIBRATION.items():
    MATS[_n]["upgrade_calibration"] = _k

FLOORED = {"prop-matte", "prop-metal", "dvd-tower-body", "crt-set-and-stand", "cardboard-kraft"}  # build_scene floor_albedo
VC_SCALE = {"pipes-painted-metal": RELIEF["metal"], "shutter-metal": RELIEF["metal"], "rug-carpet": RELIEF["carpet"], "cardboard-kraft": RELIEF["kraft"]}
SOURCE_MAT = {  # look-dev material -> export material (walls are split by paint zone below)
    "floor-concrete": "floor-concrete", "ceiling-paint": "ceiling-paint", "sidewalk-concrete": "sidewalk-concrete", "facade-brick": "facade-brick",
    "posters-collage": "posters-collage", "prop-matte": "prop-matte", "prop-metal": "prop-metal", "pipes-painted-metal": "pipes-painted-metal",
    "shutter-metal": "shutter-metal", "tiger-camo": "tiger-camo", "counter-top-wood": "counter-top-wood", "walnut": "walnut", "rug-carpet": "rug-carpet",
    "pallet-plywood": "pallet-plywood", "crate-box": "crate-box", "cardboard-kraft": "cardboard-kraft", "newrelease-stand": "newrelease-stand",
    "pegboard-dark": "pegboard-dark", "bay-whitewash": "bay-whitewash", "dvd-tower-body": "dvd-tower-body", "crt-set-and-stand": "crt-set-and-stand",
}


def export_material(name):
    m = bpy.data.materials.get(f"x.{name}")
    if m:
        return m
    spec = MATS[name]
    m = bpy.data.materials.new(f"x.{name}")
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(b.outputs["BSDF"], out.inputs["Surface"])
    b.inputs["Base Color"].default_value = (*spec["factor"], 1.0)
    b.inputs["Roughness"].default_value = spec["rough"]
    b.inputs["Metallic"].default_value = spec.get("metal", 0.0)
    room = {"material": name, "albedo": "factor" + (" x COLOR_0" if spec.get("vc") else "") + (f" x {spec['detail']}" if spec.get("detail") else "")}
    for k in ("detail", "normal", "normal_scale", "mr", "alpha", "vc", "uv", "occlusion", "calibration", "upgrade_calibration"):
        if spec.get(k) is not None:
            room[k] = spec[k]
    if spec.get("tf"):
        room["tiling"] = spec["tf"]
    if spec.get("notes"):
        room["notes"] = spec["notes"]
    m["room"] = room
    return m


# ── 3. The receivers: world space, UVs, paint zones, vertex colours, export materials ────────


def uv_np(me, name):
    lu = me.uv_layers[name]
    a = np.empty(len(lu.data) * 2, np.float32)
    lu.data.foreach_get("uv", a)
    return a.reshape(-1, 2)


def metre_uvs(me):
    """UVMap in metres by each face's dominant axis (build_scene / bake_lightmaps rule)"""
    uv = me.uv_layers["UVMap"]
    co = [v.co for v in me.vertices]
    for poly in me.polygons:
        nx, ny, nz = (abs(c) for c in poly.normal)
        for li in poly.loop_indices:
            p = co[me.loops[li].vertex_index]
            uv.data[li].uv = (p.x, p.y) if (nz >= nx and nz >= ny) else ((p.y, p.z) if nx >= ny else (p.x, p.z))


def lightuv_area(me):
    """Total LightUV area (texel coverage): shoelace per polygon, right for concave n-gons too"""
    lu = uv_np(me, "LightUV")
    tot = 0.0
    for p in me.polygons:
        q = lu[list(p.loop_indices)].astype(np.float64)
        tot += 0.5 * abs(float(np.dot(q[:, 0], np.roll(q[:, 1], -1)) - np.dot(np.roll(q[:, 0], -1), q[:, 1])))
    return tot


def affine_check(before, me_after, face_map):
    """max LightUV error (texels at 4096) of the split faces' loops against the affine map of the
    face they came from (bisecting must not move the lightmap)"""
    worst = 0.0
    lu = uv_np(me_after, "LightUV")
    for fa, (P, U) in face_map.items():
        poly = me_after.polygons[fa]
        for li in poly.loop_indices:
            p = np.array(me_after.vertices[me_after.loops[li].vertex_index].co)
            pred = np.append(p, 1.0) @ U
            worst = max(worst, float(np.abs(pred - lu[li]).max()) * 4096)
    return worst


def coarsen_floor(ob):
    """The floor's 10 cm grid (kept for the wear lanes) rebuilt at 20 cm from its own even-numbered
    vertices (they keep their wear exactly; the lanes are smooth over 20 cm). The floor's top is one
    planar LightUV island, so LightUV (and UVMap) are affine in position: fitted on the old loops
    and checked (max error in texels at 4096, LightUV area unchanged). 44% of the room's triangles
    were this grid (bake v3)"""
    me = ob.data
    bm = bmesh.new()
    bm.from_mesh(me)
    uvL = bm.loops.layers.uv["LightUV"]
    uvM = bm.loops.layers.uv["UVMap"]
    tops = [f for f in bm.faces if f.normal.z > 0.99 and abs(f.calc_center_median().z) < 1e-4]
    P, UL, UM = [], [], []
    for f in tops:
        for l in f.loops:
            P.append((l.vert.co.x, l.vert.co.y, 1.0))
            UL.append(tuple(l[uvL].uv))
            UM.append(tuple(l[uvM].uv))
    P, UL, UM = np.array(P), np.array(UL), np.array(UM)
    AL, *_ = np.linalg.lstsq(P, UL, rcond=None)
    AM, *_ = np.linalg.lstsq(P, UM, rcond=None)
    fit = max(float(np.abs(P @ AL - UL).max()) * 4096, float(np.abs(P @ AM - UM).max()) * 1000)
    before_area, before_tris = lightuv_area(me), sum(len(p.vertices) - 2 for p in me.polygons)
    key = lambda v: (round(v.co.x * 1000), round(v.co.y * 1000))
    vmap = {key(v): v for f in tops for v in f.verts}
    xs, ys = sorted({k[0] for k in vmap}), sorted({k[1] for k in vmap})
    if fit > 0.05 or (len(xs) - 1) % 2 or (len(ys) - 1) % 2 or len(vmap) != len(xs) * len(ys) or len(tops) != (len(xs) - 1) * (len(ys) - 1):
        bm.free()
        return {"skipped": f"not a regular even grid with an affine LightUV (fit {fit:.3f}, {len(xs)} x {len(ys)} vertices, {len(tops)} faces)"}
    mat_index, smooth = tops[0].material_index, tops[0].smooth
    bmesh.ops.delete(bm, geom=tops, context="FACES_ONLY")
    xe, ye = xs[0::2], ys[0::2]
    for i in range(len(xe) - 1):
        for j in range(len(ye) - 1):
            f = bm.faces.new([vmap[(xe[i], ye[j])], vmap[(xe[i + 1], ye[j])], vmap[(xe[i + 1], ye[j + 1])], vmap[(xe[i], ye[j + 1])]])
            f.material_index = mat_index
            f.smooth = smooth
            for l in f.loops:
                q = np.array([l.vert.co.x, l.vert.co.y, 1.0])
                l[uvL].uv = tuple(q @ AL)
                l[uvM].uv = tuple(q @ AM)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.update()
    after_area = lightuv_area(me)
    rep = {"grid_m": [round((xs[1] - xs[0]) / 1000, 3), round((xe[1] - xe[0]) / 1000, 3)], "triangles_before": before_tris,
           "triangles_after": sum(len(p.vertices) - 2 for p in me.polygons), "affine_fit_texels_at_4096": round(fit, 4),
           "lightuv_area_before": round(before_area, 8), "lightuv_area_after": round(after_area, 8), "loose_vertices_removed": len(loose)}
    if abs(after_area - before_area) > 1e-6:
        raise SystemExit(f"coarsening the floor moved its lightmap: {rep}")
    return rep


def split_walls(ob, zones_by_slot):
    """Bisect the wall at its paint-zone heights (LightUV and UVMap interpolate, exactly, inside a
    planar face) and give each face its zone's export material"""
    me = ob.data
    before = lightuv_area(me)
    # the affine LightUV map of every original face (to check the split moves nothing)
    affine = []
    lu = uv_np(me, "LightUV")
    for p in me.polygons:
        pts = np.array([list(me.vertices[me.loops[li].vertex_index].co) for li in p.loop_indices])
        P = np.hstack([pts, np.ones((len(pts), 1))])
        U = lu[list(p.loop_indices)]
        sol, *_ = np.linalg.lstsq(P, U, rcond=None)
        n = np.array(p.normal)
        drop = int(np.argmax(np.abs(n)))
        affine.append((sol, pts, n, np.delete(pts, drop, 1), drop))
    bm = bmesh.new()
    bm.from_mesh(me)
    heights = sorted({z for zones in zones_by_slot.values() for z, _ in zones[:-1]})
    zone_slots = {i for i, m in enumerate(me.materials) if m.name in zones_by_slot}
    for z in heights:
        faces = [f for f in bm.faces if f.material_index in zone_slots]
        geom = list({v for f in faces for v in f.verts}) + list({e for f in faces for e in f.edges}) + faces
        bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-6, plane_co=(0, 0, z), plane_no=(0, 0, 1), clear_inner=False, clear_outer=False)
    bm.to_mesh(me)
    bm.free()
    me.update()
    after = lightuv_area(me)

    def inside(pt2, poly2):
        x, y = pt2
        c = False
        for i in range(len(poly2)):
            (x1, y1), (x2, y2) = poly2[i], poly2[i - 1]
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-30) + x1:
                c = not c
        return c

    # which original face each new face lies in: same plane, and its centre inside the old polygon
    face_map = {}
    unmatched = 0
    me.calc_loop_triangles()
    tri_of = {}
    for t in me.loop_triangles:
        tri_of.setdefault(t.polygon_index, t)
    for p in me.polygons:
        t = tri_of[p.index]  # a point surely inside the polygon (concave ones too): its first triangle's centroid
        c = np.mean([np.array(me.vertices[v].co) for v in t.vertices], axis=0)
        n = np.array(p.normal)
        hit = None
        for sol, pts, n0, pts2, drop in affine:
            if np.dot(n, n0) < 0.999 or abs(np.dot(c - pts[0], n0)) > 1e-4:
                continue
            if inside(np.delete(c, drop), pts2):
                hit = sol
                break
        if hit is None:
            unmatched += 1
        else:
            face_map[p.index] = (None, hit)
    err = affine_check(None, me, face_map)
    slots = [m.name for m in me.materials]
    names = []
    counts = {}
    for p in me.polygons:
        zones = zones_by_slot.get(slots[p.material_index])
        if zones is None:
            names.append(SOURCE_MAT[slots[p.material_index]])
        else:
            z = float(np.mean([me.vertices[v].co.z for v in tri_of[p.index].vertices]))
            names.append(next(nm for top, nm in zones if z < top))
        counts[names[-1]] = counts.get(names[-1], 0) + 1
    return names, {"lightuv_area_before": round(float(before), 8), "lightuv_area_after": round(float(after), 8), "max_lightuv_error_texels_at_4096": round(err, 4),
                   "faces_checked": len(face_map), "faces_unmatched": unmatched, "faces_by_material": counts}


WALL_ZONES = {
    "wall-interior": [(DADO_TOP, "wall-dado"), (BAND_TOP, "wall-band-camo"), (1e9, "wall-upper")],
    "wall-interior-front": [(BAND_TOP, "wall-dado"), (1e9, "wall-upper")],
}
# sanity: build_scene.py's zones for these two materials are the ones above
wz = C.call("painted_brick_material", "wall-interior")[0][1]
wzf = C.call("painted_brick_material", "wall-interior-front")[0][1]
if [z[0] for z in wz[:-1]] != [DADO_TOP, BAND_TOP] or [z[1] for z in wz] != [K_["COL_DADO"], "camo", K_["COL_UPPER"]] or [z[0] for z in wzf[:-1]] != [BAND_TOP]:
    raise SystemExit(f"build_scene.py wall zones changed: {wz} / {wzf}: update WALL_ZONES and MATS")

for o in list(bpy.context.selected_objects):
    o.select_set(False)
tris_total = 0
for name in RECEIVERS:
    ob = bpy.data.objects[name]
    rep = {}
    if ob.data.users > 1:
        ob.data = ob.data.copy()
    me = ob.data
    mw = ob.matrix_world.copy()
    if mw != Matrix.Identity(4):
        me.transform(mw)
        rep["transform_applied"] = [round(x, 4) for x in mw.translation]
    ob.parent = None
    ob.matrix_world = Matrix.Identity(4)
    for u in [u for u in me.uv_layers if u.name not in ("UVMap", "LightUV")]:
        me.uv_layers.remove(u)
    if [u.name for u in me.uv_layers] != ["UVMap", "LightUV"]:
        raise SystemExit(f"{name}: UV layers {[u.name for u in me.uv_layers]}, want UVMap then LightUV")
    if name == "shell.floor":
        rep["coarsened"] = coarsen_floor(ob)
        log(f"floor grid: {rep['coarsened']}")
    # faces the bake found impossible to see (slab bottoms, wall exteriors beyond the room, buried
    # faces: bake_lightmaps collapsed their LightUV to a point) are not shipped (bake v4: 755 of the
    # sidewalk's 1,259 faces, 28-29 of each wall's 30)
    lu_ = uv_np(me, "LightUV")
    dead = [p.index for p in me.polygons if float(np.abs(lu_[list(p.loop_indices)]).max()) < 1e-12]
    if dead and len(dead) < len(me.polygons):
        bm_ = bmesh.new()
        bm_.from_mesh(me)
        bm_.faces.ensure_lookup_table()
        bmesh.ops.delete(bm_, geom=[bm_.faces[i] for i in dead], context="FACES")
        bm_.to_mesh(me)
        bm_.free()
        me.update()
        rep["impossible_faces_dropped"] = len(dead)
    slots = [m.name for m in me.materials]
    if name in ("shell.wall-back", "shell.wall-left", "shell.wall-right", "shell.wall-front"):
        per_face, rep["paint_zones"] = split_walls(ob, {k: v for k, v in WALL_ZONES.items() if k in slots})
        pz = rep["paint_zones"]
        if pz["max_lightuv_error_texels_at_4096"] > 0.05 or pz["faces_unmatched"] or abs(pz["lightuv_area_after"] - pz["lightuv_area_before"]) > 1e-6:
            raise SystemExit(f"{name}: splitting the paint zones moved the lightmap: {rep['paint_zones']}")
    else:
        per_face = [SOURCE_MAT[slots[p.material_index]] for p in me.polygons]
    # UVMap in metres where the detail tiles but the live UVs are the live picture's (look-dev box-projects these)
    if any(MATS[n].get("uv") == "metres" for n in set(per_face)):
        metre_uvs(me)
        rep["uvmap"] = "regenerated in metres (dominant axis, world space), as look-dev box-projects it"
    # vertex colours: one linear float attribute "Color" (corner), or none
    cols = None
    if "Color" in me.color_attributes:
        ca = me.color_attributes["Color"]
        a = np.empty(len(ca.data) * 4, np.float32)
        ca.data.foreach_get("color", a)
        a = a.reshape(-1, 4)
        if ca.domain == "POINT":
            vi = np.empty(len(me.loops), np.int32)
            me.loops.foreach_get("vertex_index", vi)
            a = a[vi]
        cols = a[:, :3].astype(np.float64)
    loop_face = np.empty(len(me.loops), np.int32)
    for p in me.polygons:
        loop_face[p.loop_start : p.loop_start + p.loop_total] = p.index
    face_mat = np.array(per_face)[loop_face]
    want_vc = {n for n in set(per_face) if MATS[n].get("vc")}
    if want_vc:
        if cols is None and "wear" not in me.attributes:
            raise SystemExit(f"{name}: {want_vc} want vertex colours and there are none")
        if cols is None:
            cols = np.ones((len(me.loops), 3))
        clamped = 0
        for n in want_vc:
            sel = face_mat == n
            c = cols[sel]
            vc = MATS[n]["vc"]
            if vc == "wear":
                w = np.empty(len(me.vertices), np.float32)
                me.attributes["wear"].data.foreach_get("value", w)
                vi = np.empty(len(me.loops), np.int32)
                me.loops.foreach_get("vertex_index", vi)
                c = np.repeat((1 - WEAR_DARKEN * w[vi][sel])[:, None], 3, 1)
            elif vc == "white":
                c = np.ones_like(c)
            elif vc == "plywood tint":
                c = (0.35 + 0.65 * c / np.array([0.55, 0.42, 0.27])) * np.array([0.905, 0.9, 0.89])
            if n in FLOORED:  # build_scene floor_albedo: raise to 0.03 linear luminance, hue kept
                l = c @ LUMA
                k = np.clip(K_["ALBEDO_FLOOR"] / np.maximum(l, 0.004), 1.0, 8.0)
                c = np.maximum(c * k[:, None], K_["ALBEDO_FLOOR"] * 0.5)
            if n in VC_SCALE:
                c = c * VC_SCALE[n]
            if n in VC_TINT:
                c = c * np.array(VC_TINT[n])
            if n in OBJECT_CALIBRATION.get(name, {}):
                c = c * OBJECT_CALIBRATION[name][n]
            clamped += int((c > 1.0).any(1).sum())
            cols[sel] = np.minimum(c, 1.0)
        for n in set(per_face) - want_vc:  # faces whose material takes no vertex colour: white
            cols[face_mat == n] = 1.0
        rep["vertex_colours"] = {"materials": sorted(want_vc), "loops_clamped_at_1": clamped}
    for ca in list(me.color_attributes):
        me.color_attributes.remove(ca)
    if want_vc:
        ca = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
        ca.data.foreach_set("color", np.hstack([cols, np.ones((len(cols), 1))]).astype(np.float32).ravel())
        me.color_attributes.active_color = ca
    # export materials
    order = sorted(set(per_face), key=per_face.index)
    me.materials.clear()
    for n in order:
        me.materials.append(export_material(n))
    idx = np.array([order.index(n) for n in per_face], np.int32)
    me.polygons.foreach_set("material_index", idx)
    me.update()
    # node extras: which live meshes this one stands in for
    for k in list(ob.keys()):
        del ob[k]
    live = live_nodes.get(name)
    replaces = REPLACES.get(name, [name])
    parts = []
    for x in replaces:
        bits = x.split(".")
        parts.append({"export_name": x, "component": bits[0], "part": bits[1], "kind": bits[2] if len(bits) > 2 else None,
                      "live_source": live_nodes[x].get("source"), "live_material": live_nodes[x].get("material")})
    ob["room"] = {"receiver": True, "lightmap": {"texcoord": 1, "maps": "bake manifest: lm-rest (+ lm-dyn on Mid/High)"},
                  "replaces": parts, "rebuilt": name in REPLACES, "space": "world (transforms applied), Y-up, metres"}
    me.calc_loop_triangles()
    rep["triangles"] = len(me.loop_triangles)
    rep["materials"] = order
    tris_total += rep["triangles"]
    REPORT["objects"][name] = rep
    ob.hide_set(False)
    ob.hide_viewport = False
    ob.select_set(True)
log(f"{len(RECEIVERS)} receivers, {tris_total} triangles")

# ── 4. The posters' placements (for the sticker check; not shipped) ─────────────────────────
me = posters.data
pl = me.attributes["poster_placement"].data
art_ids = [a["id"] for a in layout["art"]]
rows = []
for p in me.polygons:
    k = pl[p.index].value
    c, n = p.center, p.normal
    pp = layout["placements"][k]
    corners = [me.vertices[v].co for v in p.vertices]
    rows.append({"placement": k, "polygon": p.index, "art": art_ids[pp["art"]], "cell": layout["cells"][pp["cell"]]["key"], "wall": pp["wall"], "w": pp["w"], "h": pp["h"],
                 "centre": [round(c.x, 5), round(c.z, 5), round(-c.y, 5)], "normal": [round(n.x, 5), round(n.z, 5), round(-n.y, 5)],
                 "corners": [[round(v.x, 5), round(v.z, 5), round(-v.y, 5)] for v in corners]})
rows.sort(key=lambda r: r["placement"])
json.dump({"atlas_version": atlas_version, "placements_hash": placements_hash, "space": "three.js Y-up, metres", "polygon_order_is_paste_order": [r["placement"] for r in sorted(rows, key=lambda r: r["polygon"])] == sorted(r["placement"] for r in rows), "placements": rows}, open(OUT / "posters-placements.json", "w"), indent=0)

# ── 5. Export ───────────────────────────────────────────────────────────────────────────────
# the export materials take the plain names (the look-dev ones step aside; nothing is saved)
for n in MATS:
    xm = bpy.data.materials.get(f"x.{n}")
    if xm is None:
        continue
    old = bpy.data.materials.get(n)
    if old is not None:
        old.name = f"lookdev.{n}"
    xm.name = n
raw = OUT / "room-baked-raw.glb"
bpy.context.view_layer.update()
bpy.ops.export_scene.gltf(
    filepath=str(raw), export_format="GLB", use_selection=True, export_materials="EXPORT", export_image_format="NONE",
    export_texcoords=True, export_normals=True, export_tangents=False, export_vertex_color="NAME", export_vertex_color_name="Color",
    export_all_vertex_colors=False, export_active_vertex_color_when_no_material=False, export_attributes=False, export_extras=True,
    export_yup=True, export_apply=False, export_animations=False, export_cameras=False, export_lights=False, export_skins=False, export_morph=False,
)
# verify what the exporter wrote: the node names, TEXCOORD_0/1 on every primitive, no stray nodes
b = raw.read_bytes()
jl = struct.unpack("<I", b[12:16])[0]
j = json.loads(b[20 : 20 + jl])
names = sorted(n["name"] for n in j["nodes"])
bad = []
if names != sorted(RECEIVERS):
    bad.append(f"nodes {set(names) ^ set(RECEIVERS)}")
for mesh in j["meshes"]:
    for prim in mesh["primitives"]:
        if "TEXCOORD_0" not in prim["attributes"] or "TEXCOORD_1" not in prim["attributes"] or "TEXCOORD_2" in prim["attributes"]:
            bad.append(f"{mesh['name']}: {sorted(prim['attributes'])}")
for n in j["nodes"]:
    if any(k in n for k in ("matrix", "rotation", "scale")) or any(abs(x) > 1e-9 for x in n.get("translation", [0, 0, 0])):
        bad.append(f"{n['name']} has a transform")
if any(k in j for k in ("cameras",)) or "KHR_lights_punctual" in json.dumps(j.get("extensionsUsed", [])):
    bad.append("cameras or lights exported")
if bad:
    raise SystemExit("export check failed: " + "; ".join(bad))
REPORT["checks"]["gltf"] = {"nodes": len(j["nodes"]), "meshes": len(j["meshes"]), "primitives": sum(len(m["primitives"]) for m in j["meshes"]),
                            "materials": sorted(m["name"] for m in j["materials"]), "texcoords": "TEXCOORD_0 + TEXCOORD_1 on every primitive",
                            "bytes": raw.stat().st_size}
REPORT["triangles"] = tris_total
def rel(path):
    path = Path(path).resolve()
    return str(path.relative_to(REPO)) if path.is_relative_to(REPO) else str(path)


REPORT["inputs"] = {"bake_blend": str(WORK / "bake.blend"), "bake_manifest": rel(BAKE / "bake-manifest.json"), "bake_hash": MANIFEST.get("bake_hash"),
                    "placements_hash": placements_hash, "atlas_version": atlas_version}
REPORT["materials"] = {n: {k: v for k, v in s.items()} for n, s in MATS.items()}
REPORT["calibration"] = {"light_gain": CALIBRATION, "light_gain_with_upgrade": UPGRADE_CALIBRATION, "object_vertex_colour": OBJECT_CALIBRATION, "vertex_colour_tint": VC_TINT}
json.dump(REPORT, open(OUT / "export-report.json", "w"), indent=1, default=str)
log(f"wrote {raw} ({raw.stat().st_size / 1e6:.2f} MB, {len(j['meshes'])} meshes, {REPORT['checks']['gltf']['primitives']} primitives, {len(j['materials'])} materials)")
log("done")
