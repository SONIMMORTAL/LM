"""Bake the room's lightmaps (plan 3.2, phase 2, stage 2), following the bake spec:
local-assets/room/blender/bake/bake-spec.json (and BAKE-SPEC.md beside it; the JSON wins).

Headless, idempotent, every number from the spec unless overridden:

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup \
        -P scripts/room/bake/bake_lightmaps.py -- --scratch <dir> [--stages uv,bake,post,encode,export]
        [--version N] [--test] [--layers rest,L1,L2,L3] [--samples-rest N] [--samples-dyn N]

Stages (each can be run alone; they hand over through <scratch>/v<N>/):
  uv      opens room.blend (never saves it), checks the posters gate, gives every receiver UVMap
          (metre box projection) before LightUV, probes which faces the site's 87 camera poses see
          and at how many screen pixels per metre, sizes each LightUV island by its density class
          (A 128 / B 64 / C 32 / D 8 texels per metre nominal; the exterior capped at C; unseen
          faces D; impossible faces collapsed), packs every receiver into one page, rasterises the
          island ids, and saves the bake scene to <scratch>/v<N>/bake.blend
  bake    Cycles on the Metal GPU, the look-dev integrator: AO validity (2 cm) and the rest layer
          at 4096, the three channel layers at 2048 (DIFFUSE, direct + indirect, no colour), each
          written as half-float EXR
  post    fills invalid texels (buried, or transparent: AO < 0.05 or exactly 0) from their own
          island, denoises (OIDN RT, hdr), re-dilates the gutters, takes luminance of the channel
          layers, area-averages inside the islands down to the tier sizes, encodes the 8-bit log
          curve and writes the PNGs to <out>/maps/
  encode  KTX2 (UASTC q2 + zstd 18, linear, no mipmaps) beside them, decoded again to measure
  export  room-static.glb: the receivers with TEXCOORD_0 (UVMap) and TEXCOORD_1 (LightUV), meshopt
Outputs: <out> = local-assets/room/blender/bake/v<N>/ (lm-rest-4096/2048/1024.ktx2,
lm-dyn-1024.ktx2, maps/*.png, preview/*.png, room-static.glb, bake-manifest.json). Intermediates
(EXR, masks, the bake scene) stay in <scratch>/v<N>/.

Lightmaps hold light only (irradiance E: outgoing diffuse = albedo x E; three adds PI x E to
irradiance). See the spec, section 2, for how the runtime recombines rest + the three layers."""

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import bpy
import numpy as np

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import lookdev_colour  # noqa: E402
from bake_layers import LayerRig  # noqa: E402

REPO = HERE.parents[2]
BLENDER_DIR = REPO / "local-assets/room/blender"
KTX = Path.home() / ".local/opt/ktx-software-4.4.2/bin/ktx"
GLTF_TRANSFORM = Path.home() / ".local/opt/gltf-transform-4.5.1/node_modules/.bin/gltf-transform"
LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser(prog="bake_lightmaps.py")
ap.add_argument("--spec", default=str(BLENDER_DIR / "bake/bake-spec.json"))
ap.add_argument("--blend", default=str(BLENDER_DIR / "room.blend"))
ap.add_argument("--layout", default=str(REPO / "art/posters-layout.json"))
ap.add_argument("--scratch", default=os.environ.get("ROOM_BAKE_SCRATCH"), help="big intermediates (EXR, masks, the bake scene)")
ap.add_argument("--out-root", default=str(BLENDER_DIR / "bake"))
ap.add_argument("--version", type=int, default=None, help="v<N>; default: a new one for the uv stage, else the latest in --scratch")
ap.add_argument("--stages", default="uv,bake,post,encode,export")
ap.add_argument("--layers", default="rest,L1,L2,L3")
ap.add_argument("--test", action="store_true", help="a quick run: rest 1024 / layers 512 at 32 spp, into <scratch>/test")
ap.add_argument("--size-rest", type=int, default=None)
ap.add_argument("--size-dyn", type=int, default=None)
ap.add_argument("--samples-rest", type=int, default=None)
ap.add_argument("--samples-dyn", type=int, default=None)
ap.add_argument("--seed-offset", type=int, default=0, help="added to every layer's seed (the two-seed noise check)")
ap.add_argument("--keep-versions", type=int, default=None)
ap.add_argument("--emax", type=float, default=64.0, help="top of the 8-bit log curve (spec: 16; 64 since bake v3: at 16 the faces lit from 1-8 cm by the "
                "LED strips, the new-release sign and the pegboard, clipped: -30%% and -17%% in the browser); post/encode only, the runtime reads it from the manifest")
ap.add_argument("--rest-passes", type=int, default=2, help="bake the rest layer this many times (seeds 1, 101, 201...) and average: "
                "the two-seed check failed at one 1024-spp pass (spec V2 on_fail: rest at 2048 spp)")
ap.add_argument("--raw-suffix", default="", help="bake stage: write raw_<layer>_<size><suffix>.exr and skip the AO (the two-seed noise check)")
ap.add_argument("--keep-bump", action="store_true", help="bake through the materials' bump and normal maps (default: off, spec 5.1)")
args = ap.parse_args(argv)
if not args.scratch:
    raise SystemExit("--scratch (or ROOM_BAKE_SCRATCH) is required: the EXR intermediates are big")

SPEC = json.load(open(args.spec))
STAGES = [s for s in args.stages.split(",") if s]
LAYERS = [s for s in args.layers.split(",") if s]
T0 = time.time()


def log(*parts):
    print(f"[bake {time.time() - T0:7.1f}s]", *parts, flush=True)


# ── Sizes and samples (spec, or the quick test) ──────────────────────────────────────────
L = SPEC["layers"]
SIZE_REST = args.size_rest or (1024 if args.test else L["rest"]["bake_size"])
SIZE_DYN = args.size_dyn or (512 if args.test else L["L1"]["bake_size"])
SAMPLES = {"rest": args.samples_rest or (32 if args.test else L["rest"]["samples"])}
for k in ("L1", "L2", "L3"):
    SAMPLES[k] = args.samples_dyn or (32 if args.test else L[k]["samples"])
SEEDS = {k: L[k]["seed"] + args.seed_offset for k in ("rest", "L1", "L2", "L3")}
ATLAS = SPEC["atlas"]
PAGE = ATLAS["bake_size"]  # the layout's nominal page (texel densities are per 4096)
TIERS_REST = sorted({ATLAS["tier_sizes"][t] for t in ATLAS["tier_sizes"]} | ({SIZE_REST} if args.test else set()), reverse=True)
if args.test:
    TIERS_REST = [SIZE_REST, SIZE_REST // 2, SIZE_REST // 4]
DYN_SHIP = 1024 if not args.test else SIZE_DYN // 2
if not args.test and (SIZE_REST < max(TIERS_REST) or SIZE_DYN < DYN_SHIP):
    raise SystemExit(f"--size-rest {SIZE_REST} / --size-dyn {SIZE_DYN} is below the largest tier ({max(TIERS_REST)} / {DYN_SHIP}): "
                     "every tier is a downsample of the bake (use --test for a quick low-resolution run)")
MARGIN_PX_PAGE = SPEC["bake_settings"]["bake_op"]["margin_px_at_4096"]  # 8 at 4096


def margin_at(size):
    return max(2, round(MARGIN_PX_PAGE * size / PAGE))


ENC = SPEC["encoding"]
E0, EMAX = ENC["E0"], (args.emax or ENC["Emax"])
K = math.log2(1 + EMAX / E0)

# ── Folders ──────────────────────────────────────────────────────────────────────────────
SCRATCH = Path(args.scratch) / ("test" if args.test else "")
OUT_ROOT = Path(args.out_root) if not args.test else SCRATCH / "out"
SCRATCH.mkdir(parents=True, exist_ok=True)
OUT_ROOT.mkdir(parents=True, exist_ok=True)


def versions(root):
    return sorted(int(p.name[1:]) for p in root.glob("v*") if p.name[1:].isdigit())


if args.version is not None:
    VERSION = args.version
elif "uv" in STAGES:
    VERSION = max(versions(SCRATCH) + versions(OUT_ROOT) + [0]) + 1
else:
    VERSION = max(versions(SCRATCH) or [1])
WORK = SCRATCH / f"v{VERSION}"
OUT = OUT_ROOT / f"v{VERSION}"
WORK.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)
(OUT / "maps").mkdir(exist_ok=True)
(OUT / "preview").mkdir(exist_ok=True)
MANIFEST = OUT / "bake-manifest.json"
log(f"version v{VERSION}: work {WORK}, out {OUT}; stages {STAGES}; rest {SIZE_REST} @ {SAMPLES['rest']} spp, layers {SIZE_DYN} @ {SAMPLES['L1']} spp")


def manifest_update(**kv):
    m = json.load(open(MANIFEST)) if MANIFEST.exists() else {}
    for k, v in kv.items():
        if isinstance(v, dict) and isinstance(m.get(k), dict):
            m[k].update(v)
        else:
            m[k] = v
    json.dump(m, open(MANIFEST, "w"), indent=1)


def file_hash(*paths):
    h = hashlib.sha256()
    for p in paths:
        h.update(Path(p).read_bytes())
    return h.hexdigest()[:16]


def placements_hash(layout):
    blob = json.dumps(layout["placements"], sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(blob).hexdigest()[:16]


def atlas_version():
    h = hashlib.sha1()
    for name in ("atlas-2048.webp", "atlas-1024.webp"):
        h.update((REPO / "public/room/posters" / name).read_bytes())
    return h.hexdigest()[:8]


# ── Receivers and the rest (spec section 1) ──────────────────────────────────────────────
RECEIVERS = [n for k, v in SPEC["receivers"].items() if isinstance(v, list) for n in v]
EXCLUDED = [n for n in SPEC["excluded"] if not n.startswith("collection:")]
SHELL_REBUILT = set(SPEC["receivers"]["shell_rebuilt"])
CLASSES = sorted(((v, k) for k, v in ATLAS["density"]["classes_texels_per_m_nominal"].items()), reverse=True)  # [(128, A), ...]
RHO_D = min(v for v, _ in CLASSES)
RHO_C = sorted(v for v, _ in CLASSES)[1]
K_PX = 6.0  # High screen pixels per lightmap texel at the p90 view (spec 4.2)
HIGH_PX = 1.8  # High renders 1800 px tall; the probe measures per 1000 px


def face_class(rhos):
    if not rhos:
        return RHO_D
    want = float(np.percentile(rhos, 90)) * HIGH_PX / K_PX
    for rho, _ in CLASSES:
        if want >= rho * 0.75:
            return rho
    return RHO_D


# ═════════════════════════════════════════════════════════════════════════════════════════
# Blender helpers
# ═════════════════════════════════════════════════════════════════════════════════════════


def enable_metal(scene):
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == "METAL"
    used = [d.name for d in prefs.devices if d.use]
    log("cycles devices:", [(d.name, d.type, d.use) for d in prefs.devices])
    if not used:
        raise SystemExit("no Metal GPU: refusing to bake on the CPU")
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"
    return used


def gate_posters():
    layout = json.load(open(args.layout))
    p = bpy.data.objects.get("shell.posters")
    if p is None:
        raise SystemExit("gate: no shell.posters")
    want = placements_hash(layout)
    if "posters-layout.json" not in str(p.get("source", "")):
        raise SystemExit(f"gate: shell.posters is the exported mesh ({p.get('source')!r}); rebuild room.blend with build_scene.py")
    if p.get("placements_hash") != want:
        raise SystemExit(f"gate: shell.posters placements {p.get('placements_hash')} != posters-layout.json {want}: rebuild room.blend")
    av = atlas_version()
    if p.get("atlas_version") != av or layout["atlas"].get("version") != av:
        raise SystemExit(f"gate: posters atlas {p.get('atlas_version')} / layout {layout['atlas'].get('version')} / files {av} disagree")
    log(f"gate: shell.posters rebuilt from posters-layout.json (placements {want}, atlas {av}, {len(p.data.polygons)} quads)")
    return {"placements_hash": want, "atlas_version": av}


def prepare_scene():
    scene = bpy.context.scene
    for n in EXCLUDED:
        o = bpy.data.objects.get(n)
        if o:
            o.hide_render = True
            o.hide_viewport = True
    integ = SPEC["bake_settings"]["integrator_same_as_lookdev"]
    c = scene.cycles
    diffs = {}
    for k, v in integ.items():
        if getattr(c, k) != v:
            diffs[k] = (getattr(c, k), v)
        setattr(c, k, v)
    if diffs:
        log("integrator set to the spec (was):", diffs)
    missing = [n for n in RECEIVERS if n not in bpy.data.objects]
    if missing:
        raise SystemExit(f"receivers missing from room.blend: {missing}")
    return scene


def obj_mesh_arrays(ob):
    me = ob.data
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    loops = np.empty(n * 3, np.int32)
    me.loop_triangles.foreach_get("loops", loops)
    polys = np.empty(n, np.int32)
    me.loop_triangles.foreach_get("polygon_index", polys)
    return loops.reshape(n, 3), polys


def uv_array(me, name):
    lu = me.uv_layers[name]
    a = np.empty(len(lu.data) * 2, np.float32)
    lu.data.foreach_get("uv", a)
    return a.reshape(-1, 2)


def metre_uvs(ob):
    """UVMap in metres by each face's dominant axis (build_scene.py's rule), as layer 0"""
    me = ob.data
    uv = me.uv_layers.new(name="UVMap")
    co = [v.co for v in me.vertices]
    for poly in me.polygons:
        nx, ny, nz = (abs(c) for c in poly.normal)
        for li in poly.loop_indices:
            p = co[me.loops[li].vertex_index]
            if nz >= nx and nz >= ny:
                uv.data[li].uv = (p.x, p.y)
            elif nx >= ny:
                uv.data[li].uv = (p.y, p.z)
            else:
                uv.data[li].uv = (p.x, p.z)
    uv.active_render = True


# ═════════════════════════════════════════════════════════════════════════════════════════
# Stage uv: the LightUV atlas
# ═════════════════════════════════════════════════════════════════════════════════════════


def rasterise(tris, tri_id, size, clashes=None):
    """ids[row(v), col(u)] = island id + 1 of the triangle whose LightUV covers the texel centre.
    The last triangle wins a texel; with `clashes` (a dict) every texel centre another island
    already holds is counted there: {(island a, island b): texels}"""
    ids = np.zeros((size, size), np.int32)
    for (a, b, c), isl in zip(tris * size, tri_id):
        x0 = max(0, int(math.floor(min(a[0], b[0], c[0]) - 0.5)))
        x1 = min(size - 1, int(math.ceil(max(a[0], b[0], c[0]) - 0.5)))
        y0 = max(0, int(math.floor(min(a[1], b[1], c[1]) - 0.5)))
        y1 = min(size - 1, int(math.ceil(max(a[1], b[1], c[1]) - 0.5)))
        if x1 < x0 or y1 < y0:
            continue
        d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(d) < 1e-12:
            continue
        xs = np.arange(x0, x1 + 1, dtype=np.float64) + 0.5
        ys = np.arange(y0, y1 + 1, dtype=np.float64)[:, None] + 0.5
        l1 = ((b[1] - c[1]) * (xs - c[0]) + (c[0] - b[0]) * (ys - c[1])) / d
        l2 = ((c[1] - a[1]) * (xs - c[0]) + (a[0] - c[0]) * (ys - c[1])) / d
        e = 1e-7
        inside = (l1 >= -e) & (l2 >= -e) & (l1 + l2 <= 1 + e)
        sub = ids[y0 : y1 + 1, x0 : x1 + 1]
        if clashes is not None:
            held = sub[inside & (sub > 0) & (sub != isl + 1)]
            for other, n in zip(*np.unique(held, return_counts=True)):
                pair = (int(min(other - 1, isl)), int(max(other - 1, isl)))
                clashes[pair] = clashes.get(pair, 0) + int(n)
        sub[inside] = isl + 1
    return ids


def island_clashes(tris, tri_id, size, gap):
    """Pairs of islands that share a texel centre at `size`, or whose texels come within `gap`
    texels of each other (Chebyshev): {(a, b): texels both claim (0 = only too close)}"""
    clashes = {}
    ids = rasterise(tris, tri_id, size, clashes).astype(np.int64)
    h, w = ids.shape
    n = int(ids.max()) + 1
    for dy in range(gap + 1):
        for dx in range(-gap, gap + 1):
            if dy == 0 and dx <= 0:
                continue
            a = ids[: h - dy, max(0, -dx) : w - max(0, dx)]
            b = ids[dy:, max(0, dx) : w - max(0, -dx)]
            m = (a > 0) & (b > 0) & (a != b)
            if m.any():
                for k in np.unique(np.minimum(a[m], b[m]) * n + np.maximum(a[m], b[m])):
                    pair = (int(k // n) - 1, int(k % n) - 1)
                    clashes.setdefault(pair, 0)
    return clashes


def separate_islands(tris, tri_id, n_islands):
    """Blender's packer can leave islands on top of each other. It packs an object's islands in the
    aspect of its material's image (`pack_islands` reads the active image texture), and crate.box's
    cardboard picture is 2048 x 1024: in bake v4 three of its islands (two rim strips and the floor)
    landed on each other, on poster 14 and on a counter island, and Cycles baked the crate rim's
    light (24x the poster's) into those texels: a sharp bright block on the snipe-loudest-loaf
    poster on every tier. Every island the packer placed apart stays where it is (the rest of the
    atlas is unchanged texel for texel); the fewest islands that clear every clash (the one in most
    clashes first, then the smaller) move whole, by whole texels at the page size, to the first free
    place with the full gutter around them. Clash: a shared texel centre at the page size, or texels
    closer than one texel of the smallest tier (they would share a texel there). Returns the moved
    tris, {island: (du, dv) texels}, and the clashes found"""
    gap = PAGE // min([*TIERS_REST, DYN_SHIP])
    clashes = island_clashes(tris, tri_id, PAGE, gap)
    if not clashes:
        return tris, {}, {}
    e1 = tris[:, 1] - tris[:, 0]
    e2 = tris[:, 2] - tris[:, 0]
    area = np.bincount(tri_id, weights=np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]) / 2, minlength=n_islands)
    left = dict(clashes)
    moved = []
    while left:
        deg = {}
        for a, b in left:
            deg[a] = deg.get(a, 0) + 1
            deg[b] = deg.get(b, 0) + 1
        i = min(deg, key=lambda k: (-deg[k], area[k], k))
        moved.append(i)
        left = {p: v for p, v in left.items() if i not in p}
    stay = ~np.isin(tri_id, moved)
    occ = (rasterise(tris[stay], tri_id[stay], PAGE) > 0).astype(np.int32)
    M = MARGIN_PX_PAGE
    tris = tris.copy()
    offsets = {}
    for i in sorted(moved, key=lambda k: (-area[k], k)):
        sel = tri_id == i
        own = rasterise(tris[sel], np.zeros(int(sel.sum()), np.int32), PAGE) > 0
        r, c = np.nonzero(own)
        H, W = int(r.max() - r.min()) + 1 + 2 * M, int(c.max() - c.min()) + 1 + 2 * M
        S = np.zeros((PAGE + 1, PAGE + 1), np.int64)
        S[1:, 1:] = occ.cumsum(0).cumsum(1)
        box = S[H:, W:] - S[:-H, W:] - S[H:, :-W] + S[:-H, :-W]  # box[y, x] = occ[y : y + H, x : x + W].sum()
        free = np.argwhere(box == 0)
        if not len(free):
            raise SystemExit(f"uv: no free place on the page for island {i} ({H} x {W} texels with the gutter)")
        y, x = (int(v) for v in free[0])
        dv, du = y + M - int(r.min()), x + M - int(c.min())
        tris[sel] += np.array([du, dv], np.float64) / PAGE
        occ[r + dv, c + du] = 1
        offsets[i] = (du, dv)
    after = island_clashes(tris, tri_id, PAGE, gap)
    if after:
        raise SystemExit(f"uv: islands still clash after moving {sorted(offsets)}: {after}")
    return tris, offsets, clashes


def stage_uv():
    import bmesh
    from bpy_extras import bmesh_utils

    import bake_poses

    bpy.ops.wm.open_mainfile(filepath=args.blend)
    gate = gate_posters()
    scene = prepare_scene()
    view_layer = bpy.context.view_layer
    for o in list(bpy.context.selected_objects):
        o.select_set(False)

    # every receiver: its own mesh, UVMap first (glTF writes UV maps in layer order)
    for name in RECEIVERS:
        ob = bpy.data.objects[name]
        if ob.data.users > 1:
            ob.data = ob.data.copy()
        if ob.modifiers:
            raise SystemExit(f"{name} has modifiers: apply them in build_scene.py")
        me = ob.data
        if not me.uv_layers:
            metre_uvs(ob)
        elif me.uv_layers[0].name != "UVMap":
            log(f"WARNING: {name}'s first UV layer is {me.uv_layers[0].name!r}")
        if "LightUV" in me.uv_layers:
            # the faces build_scene.py found impossible to see collapse; remember them
            lu = uv_array(me, "LightUV")
            ob["_impossible"] = [p.index for p in me.polygons if all(abs(lu[li]).sum() < 1e-12 for li in p.loop_indices)]
            me.uv_layers.remove(me.uv_layers["LightUV"])
        else:
            ob["_impossible"] = []

    # 1. the ray probe (lights don't take rays; the stand-in and the excluded are hidden)
    t = time.time()
    for o in scene.objects:
        if o.type == "LIGHT":
            o.hide_viewport = True
    stats = bake_poses.probe(scene, ["shell.wall-front", "shell.shutter.metal"])
    for o in scene.objects:
        if o.type == "LIGHT":
            o.hide_viewport = False
    t_probe = time.time() - t
    log(f"ray probe: {len(bake_poses.POSES)} poses in {t_probe:.1f}s")

    # 2. per face: kept (not impossible), seen (+1 ring), class
    exterior_note = []
    face_rho = {}
    kept = {}
    for name in RECEIVERS:
        ob = bpy.data.objects[name]
        me = ob.data
        s = stats.get(name, {"faces": set(), "face_rho": {}})
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.faces.ensure_lookup_table()
        seen = set(s["faces"])
        for fi in list(seen):
            for e in bm.faces[fi].edges:
                for f2 in e.link_faces:
                    seen.add(f2.index)
        impossible = set(ob["_impossible"])
        keep = [f.index for f in bm.faces if f.index not in impossible]
        mw = ob.matrix_world
        rho = {}
        for fi in keep:
            r = face_class(s["face_rho"].get(fi, []))
            if fi not in s["face_rho"] and fi in seen:
                r = RHO_D  # a ring neighbour: takes its island's class below
            if name == "shell.posters":
                r = max(r, sorted(v for v, _ in CLASSES)[2])  # under a later poster, seen through its tears: at least B
            if name == "shell.sidewalk":
                r = min(r, RHO_C)
            elif name == "shell.wall-front":
                f = bm.faces[fi]
                c = mw @ f.calc_center_median()
                nrm = (mw.to_3x3() @ f.normal).normalized()
                if nrm.y < -0.5 or c.z > SPEC_FACADE_TOP - 0.02 or abs(c.x) > SPEC_FACADE_X - 0.02:
                    r = min(r, RHO_C)
            rho[fi] = r
        face_rho[name] = rho
        kept[name] = keep
        bm.free()

    # 3. LightUV: Smart UV Project of the kept faces, islands scaled to their class
    from mathutils import Vector

    island_info = []  # per island: object, class, world area
    poly_island = {}
    widened = []  # (object, uv area before, after) of the islands stretched to MIN_WIDTH
    widened_ids = set()
    MIN_WIDTH = ATLAS["pack"].get("min_island_width_px_at_4096", 8) / PAGE
    for name in RECEIVERS:
        ob = bpy.data.objects[name]
        me = ob.data
        lu = me.uv_layers.new(name="LightUV", do_init=False)
        lu.data.foreach_set("uv", [0.0] * (2 * len(lu.data)))
        me.uv_layers.active = lu
        me.uv_layers[0].active_render = True
        view_layer.objects.active = ob
        ob.select_set(True)
        bpy.ops.object.mode_set(mode="EDIT")
        bm = bmesh.from_edit_mesh(me)
        bm.faces.ensure_lookup_table()
        keep = set(kept[name])
        for f in bm.faces:
            f.select_set(f.index in keep)
        bmesh.update_edit_mesh(me)
        bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.002, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
        bpy.ops.object.mode_set(mode="OBJECT")
        ob.select_set(False)
        me = ob.data
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.faces.ensure_lookup_table()
        uvl = bm.loops.layers.uv["LightUV"]
        mw = ob.matrix_world
        scl = mw.to_scale()
        islands = [isl for isl in bmesh_utils.bmesh_linked_uv_islands(bm, uvl) if isl and isl[0].index in keep]
        pi = {}
        for isl in islands:
            rho = max(face_rho[name][f.index] for f in isl)
            wa = sum(f.calc_area() for f in isl) * abs(scl.x * scl.y)  # uniform scale in this scene
            ua = 0.0
            for f in isl:
                uv = [l[uvl].uv for l in f.loops]
                for k in range(1, len(uv) - 1):
                    a, b = uv[k] - uv[0], uv[k + 1] - uv[0]
                    ua += abs(a.x * b.y - a.y * b.x) / 2
            if wa <= 1e-10 or ua <= 1e-14:
                continue
            want = rho / PAGE  # UV units per metre on the nominal page
            fct = want / math.sqrt(ua / wa)
            cen = sum((l[uvl].uv for f in isl for l in f.loops), Vector((0.0, 0.0))) / sum(len(f.loops) for f in isl)
            us = [cen + (l[uvl].uv - cen) * fct for f in isl for l in f.loops]
            ext = max(max(u.x for u in us) - min(u.x for u in us), max(u.y for u in us) - min(u.y for u in us))
            min_ext = ATLAS["pack"]["min_island_px_at_4096"] / PAGE
            if ext < min_ext:
                fct *= min_ext / max(ext, 1e-9)
            for f in isl:
                for l in f.loops:
                    l[uvl].uv = cen + (l[uvl].uv - cen) * fct
            # every island at least MIN_WIDTH_PX wide across its thin axis too (bake v4): a strip
            # (pipe facet, joist edge, bevel, crate rim) under ~1 texel wide had no texel centre at
            # 2048 / 1024 and came out black there. Stretched across its minor axis only (a
            # lightmap can take a different density per axis), so long strips stay cheap
            pts = np.array([[l[uvl].uv.x, l[uvl].uv.y] for f in isl for l in f.loops], np.float64)
            c0 = pts.mean(0)
            d = pts - c0
            _, vecs = np.linalg.eigh(d.T @ d / max(len(d), 1))
            proj = d @ vecs  # columns: minor axis, major axis
            ext2 = proj.max(0) - proj.min(0)
            k = np.where(ext2 < MIN_WIDTH, MIN_WIDTH / np.maximum(ext2, 1e-9), 1.0)
            if (k > 1).any():
                ua_before = ua * fct * fct
                for f in isl:
                    for l in f.loops:
                        q = (np.array([l[uvl].uv.x, l[uvl].uv.y]) - c0) @ vecs * k
                        uvn = c0 + vecs @ q
                        l[uvl].uv = (float(uvn[0]), float(uvn[1]))
                widened.append((name, float(ua_before), float(ua_before * k[0] * k[1])))
                widened_ids.add(len(island_info))
            iid = len(island_info)
            island_info.append({"object": name, "rho": rho, "area_m2": wa, "faces": len(isl)})
            for f in isl:
                pi[f.index] = iid
        bm.to_mesh(me)
        bm.free()
        poly_island[name] = pi
    need = sum(i["area_m2"] * i["rho"] ** 2 for i in island_info)
    log(f"LightUV: {len(island_info)} islands, nominal need {need / 1e6:.2f} M texels at {PAGE}")

    # 4. one page: pack every receiver's kept faces together
    scene.tool_settings.use_uv_select_sync = True
    for name in RECEIVERS:
        bpy.data.objects[name].select_set(True)
    view_layer.objects.active = bpy.data.objects[RECEIVERS[0]]
    bpy.ops.object.mode_set(mode="EDIT")
    for name in RECEIVERS:
        ob = bpy.data.objects[name]
        bm = bmesh.from_edit_mesh(ob.data)
        bm.faces.ensure_lookup_table()
        keep = set(kept[name])
        for f in bm.faces:
            f.select_set(f.index in keep)
        bmesh.update_edit_mesh(ob.data)
    t = time.time()
    pk = ATLAS["pack"]
    bpy.ops.uv.pack_islands(udim_source="CLOSEST_UDIM", rotate=pk["rotate"], rotate_method="ANY", scale=pk["scale"], margin_method=pk["margin_method"], margin=pk["margin"], shape_method=pk["shape_method"])
    bpy.ops.object.mode_set(mode="OBJECT")
    t_pack = time.time() - t
    for o in list(bpy.context.selected_objects):
        o.select_set(False)

    # 5. measure, collapse the impossible faces, rasterise the island ids
    tris_all, tri_isl = [], []
    uv_area_total = 0.0
    per_obj = {}
    fits = []
    for name in RECEIVERS:
        ob = bpy.data.objects[name]
        me = ob.data
        uv = uv_array(me, "LightUV")
        keep = set(kept[name])
        lu = me.uv_layers["LightUV"]
        for p in me.polygons:
            if p.index not in keep:
                for li in p.loop_indices:
                    lu.data[li].uv = (0.0, 0.0)
        uv = uv_array(me, "LightUV")
        loops, polys = obj_mesh_arrays(ob)
        pis = poly_island[name]
        sel = np.array([p in pis for p in polys], bool)
        tri = uv[loops[sel]]
        isl = np.array([pis[p] for p in polys[sel]], np.int32)
        tris_all.append(tri)
        tri_isl.append(isl)
        a = tri[:, 1] - tri[:, 0]
        b = tri[:, 2] - tri[:, 0]
        ua = float(np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]).sum() / 2)
        uv_area_total += ua
        wa = sum(i["area_m2"] for i in island_info if i["object"] == name)
        nominal = math.sqrt(sum(i["area_m2"] * i["rho"] ** 2 for i in island_info if i["object"] == name) / wa) if wa else 0
        achieved = math.sqrt(ua / wa) * PAGE if wa else 0
        if nominal:
            fits.append(achieved / nominal)
        cls = {}
        for i in island_info:
            if i["object"] == name:
                cls[str(i["rho"])] = round(cls.get(str(i["rho"]), 0) + i["area_m2"], 2)
        per_obj[name] = {"faces": len(me.polygons), "faces_kept": len(keep), "faces_seen_by_probe": len(stats.get(name, {"faces": ()})["faces"]),
                         "islands": len({pis[p] for p in pis}), "area_m2": round(wa, 3), "area_by_class_m2": cls,
                         "texels_per_m_nominal": round(nominal, 1), "texels_per_m_at_4096": round(achieved, 1), "uv_fraction": round(ua, 5)}
    scale_fit = float(np.median(fits))
    # the packer's own scale: islands not stretched to the minimum width, area-weighted (the
    # per-object median above counts the stretched thin islands as denser than they are)
    t_all = np.concatenate(tris_all).astype(np.float64)
    i_all = np.concatenate(tri_isl)
    a_ = t_all[:, 1] - t_all[:, 0]
    b_ = t_all[:, 2] - t_all[:, 0]
    ua_isl = np.bincount(i_all, weights=np.abs(a_[:, 0] * b_[:, 1] - a_[:, 1] * b_[:, 0]) / 2, minlength=len(island_info))
    plain = [i for i in range(len(island_info)) if i not in widened_ids and island_info[i]["area_m2"] > 0]
    wa_ = np.array([island_info[i]["area_m2"] for i in plain])
    fit_i = np.array([math.sqrt(ua_isl[i] / island_info[i]["area_m2"]) * PAGE / island_info[i]["rho"] for i in plain])
    order = np.argsort(fit_i)
    cw = np.cumsum(wa_[order]) / wa_.sum()
    scale_fit = float(fit_i[order][np.searchsorted(cw, 0.5)])
    if scale_fit < 1.0:
        log(f"WARNING: scale-to-fit {scale_fit:.3f} < 1: a second page is needed (spec 4.1)")
    tris_all = np.concatenate(tris_all).astype(np.float64)
    tri_isl = np.concatenate(tri_isl)
    # no two islands on the same texels (the packer can stack them: see separate_islands)
    t = time.time()
    tris_all, moved, clashes = separate_islands(tris_all, tri_isl, len(island_info))
    for name in RECEIVERS:
        pis = poly_island[name]
        if not any(i in moved for i in pis.values()):
            continue
        me = bpy.data.objects[name].data
        lu = me.uv_layers["LightUV"]
        for p in me.polygons:
            if pis.get(p.index) in moved:
                du, dv = moved[pis[p.index]]
                for li in p.loop_indices:
                    u, v = lu.data[li].uv
                    lu.data[li].uv = (u + du / PAGE, v + dv / PAGE)
    def _isl(i):
        return f"{island_info[i]['object']} island {i}"

    separation = {"clashes_found": [{"islands": [_isl(a), _isl(b)], "texels_overwritten_at_4096": n} for (a, b), n in sorted(clashes.items())],
                  "moved": [{"island": _isl(i), "texels_at_4096": [du, dv]} for i, (du, dv) in sorted(moved.items())],
                  "rule": f"no shared texel centre at {PAGE} and no two islands within {PAGE // min([*TIERS_REST, DYN_SHIP])} texels (one texel of the smallest tier); "
                          "the fewest islands move, whole, to free space with the gutter; the rest stay as packed",
                  "seconds": round(time.time() - t, 1)}
    log(f"island clashes after the pack: {len(clashes)}; moved {[_isl(i) for i in moved]} ({separation['seconds']}s)")
    sizes = sorted({SIZE_REST, SIZE_DYN, *TIERS_REST, DYN_SHIP})
    no_texel = {}
    for s in sizes:
        t = time.time()
        ids = rasterise(tris_all, tri_isl, s)
        np.save(WORK / f"ids{s}.npy", ids)
        no_texel[str(s)] = int((np.bincount(ids.ravel(), minlength=len(island_info) + 1)[1:] == 0).sum())
        log(f"island ids at {s}: {(ids > 0).mean() * 100:.1f}% of texels in islands, {no_texel[str(s)]} islands without a texel centre ({time.time() - t:.1f}s)")
    classes = {}
    for i in island_info:
        k = next(c for v, c in CLASSES if v == i["rho"])
        classes[k] = round(classes.get(k, 0.0) + i["area_m2"], 1)
    uvrep = {
        "pages": 1, "page_size": PAGE, "islands": len(island_info), "receivers": len(RECEIVERS),
        "triangles": int(sum(len(bpy.data.objects[n].data.loop_triangles) for n in RECEIVERS)),
        "uv_coverage": round(uv_area_total, 4), "scale_to_fit": round(scale_fit, 3),
        "nominal_texels_needed_at_4096": round(need), "area_by_class_m2": classes,
        "texels_per_m_achieved_at_4096": {c: round(v * scale_fit, 1) for v, c in CLASSES},
        "gutter_px_at_4096": MARGIN_PX_PAGE, "probe_seconds": round(t_probe, 1), "pack_seconds": round(t_pack, 1),
        "islands_without_a_texel_centre": no_texel,
        "min_island_width": {"px_at_4096_nominal": round(MIN_WIDTH * PAGE, 2), "islands_widened": len(widened),
                             "uv_area_added_pct_of_islands": round(100 * sum(b - a for _, a, b in widened) / max(sum(i["area_m2"] * (i["rho"] / PAGE) ** 2 for i in island_info), 1e-12), 2),
                             "by_object": {o: sum(1 for n, _, _ in widened if n == o) for o in sorted({n for n, _, _ in widened})},
                             "why": "strips under ~1 texel wide had no texel at 2048/1024 (bake v3: pipes, the pendant cord, joist edges, crate rims black on Mid/Low)"},
        "island_separation": separation,
        "objects": per_obj,
    }
    json.dump({"islands": island_info}, open(WORK / "islands.json", "w"))
    for name in RECEIVERS:
        if "_impossible" in bpy.data.objects[name].keys():
            del bpy.data.objects[name]["_impossible"]
    bpy.ops.wm.save_as_mainfile(filepath=str(WORK / "bake.blend"), compress=True, copy=True)
    log(f"atlas: {len(island_info)} islands, coverage {uv_area_total * 100:.1f}%, scale-to-fit x{scale_fit:.3f}, pack {t_pack:.1f}s; classes {classes}")
    manifest_update(version=VERSION, posters=gate, atlas=uvrep, inputs_hash=file_hash(args.blend, args.layout, args.spec),
                    inputs={"blend": str(Path(args.blend).relative_to(REPO)) if str(args.blend).startswith(str(REPO)) else args.blend, "spec_version": SPEC["version"]})


# facade numbers for the exterior cap (Blender Z-up): from room-spec, as build_scene.py
_RS = json.load(open(BLENDER_DIR / "export/room-spec.json"))
SPEC_FACADE_TOP = _RS["room"]["outside"]["facade_yUp"]["y"][1]
SPEC_FACADE_X = max(abs(x) for x in _RS["room"]["outside"]["facade_yUp"]["x"])


# ═════════════════════════════════════════════════════════════════════════════════════════
# Stage bake
# ═════════════════════════════════════════════════════════════════════════════════════════


def write_exr(path, arr):
    """arr: rows bottom-up (Blender), float; written top-down, half float, ZIP"""
    import OpenImageIO as oiio

    a = np.flipud(arr).astype(np.float32)
    if a.ndim == 2:
        a = a[..., None]  # OIIO mis-reads a 2-D array (seen: garbage and inf)
    a = np.ascontiguousarray(a)
    h, w, ch = a.shape
    spec = oiio.ImageSpec(w, h, ch, oiio.HALF)
    spec.attribute("compression", "zip")
    o = oiio.ImageOutput.create(str(path))
    o.open(str(path), spec)
    o.write_image(a)
    o.close()


def read_exr(path):
    import OpenImageIO as oiio

    i = oiio.ImageInput.open(str(path))
    a = i.read_image(oiio.FLOAT)
    i.close()
    return np.flipud(np.asarray(a)).copy()


def strip_bump(receivers):
    """Bake against each face's own flat normal (spec 5.1): bump and normal maps off, and the
    shading normal replaced by the geometric one on every receiver material.
    - The relief (brick, concrete, weave, grain) lives in the detail albedo at runtime. Baked
      through, it showed at 4096 only (5 mm texels), smeared at 2048, was gone at 1024, and would
      double up with the albedo relief (bake v1).
    - The exported meshes' smooth shading normals are not fit to bake from: with the bump simply
      unlinked, the rug's top came out 4x too bright and blue (bake v2; the Bump node had hidden
      it, falling back to the face normal in a bake, where it has no ray differentials).
    Returns how many materials were changed"""
    changed = 0
    for m in {m for n in receivers for m in bpy.data.objects[n].data.materials if m}:
        nt = m.node_tree
        geo = None
        for nd in list(nt.nodes):
            if nd.type == "BSDF_PRINCIPLED":
                geo = geo or nt.nodes.new("ShaderNodeNewGeometry")
                for name in ("Normal", "Coat Normal"):
                    for l in list(nd.inputs[name].links):
                        nt.links.remove(l)
                    nt.links.new(geo.outputs["True Normal"], nd.inputs[name])
        changed += geo is not None
    return changed


def bake_image(name, size):
    img = bpy.data.images.get(name)
    if img:
        bpy.data.images.remove(img)
    img = bpy.data.images.new(name, size, size, alpha=True, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    return img


def point_materials_at(img):
    mats = set()
    for n in RECEIVERS:
        for m in bpy.data.objects[n].data.materials:
            if m is None:
                raise SystemExit(f"{n} has an empty material slot: the bake needs one")
            mats.add(m)
    for m in mats:
        nd = m.node_tree.nodes.get("LM_BAKE") or m.node_tree.nodes.new("ShaderNodeTexImage")
        nd.name = "LM_BAKE"
        nd.image = img
        nd.interpolation = "Closest"
        m.node_tree.nodes.active = nd


def run_bake(kind, img, size, samples, seed, **kw):
    sc = bpy.context.scene
    sc.cycles.samples = samples
    sc.cycles.seed = seed
    sc.cycles.use_animated_seed = False
    sc.cycles.use_denoising = False
    point_materials_at(img)
    t = time.time()
    bpy.ops.object.bake(type=kind, margin=margin_at(size), margin_type="EXTEND", use_clear=True, uv_layer="LightUV",
                        target="IMAGE_TEXTURES", use_selected_to_active=False, cage_extrusion=0.0, max_ray_distance=0.0, **kw)
    secs = time.time() - t
    px = np.empty(size * size * 4, np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(size, size, 4), secs


POSTER_AO_PUSH = 0.0055  # build_scene POSTER_INSET is 0.006: the AO pass sees the paper 0.5 mm off the wall


def stage_bake():
    bpy.ops.wm.open_mainfile(filepath=str(WORK / "bake.blend"))
    scene = bpy.context.scene
    used = enable_metal(scene)
    prepare_scene()
    for o in list(bpy.context.selected_objects):
        o.select_set(False)
    for n in RECEIVERS:
        bpy.data.objects[n].select_set(True)
    bpy.context.view_layer.objects.active = bpy.data.objects[RECEIVERS[0]]
    rig = LayerRig(scene)
    normals = "material (bump and normal maps baked through)"
    if not args.keep_bump:
        cut = strip_bump(RECEIVERS)
        normals = "geometric: every receiver baked against its flat face normal, bump and normal maps off (spec 5.1: the relief is in the detail albedo)"
        log(f"receiver materials baked on the true (face) normal: {cut}")
    times = {}
    # validity: ambient occlusion within 2 cm, into the rest layout. An AO shader node baked as
    # emission (the AO bake pass ignored the world's AO distance here and traced 10 m)
    if "rest" in LAYERS and not args.raw_suffix:
        dist = 0.02  # spec bake_settings.validity: "AO, distance 0.02 m"
        saved = []
        for m in {m for n in RECEIVERS for m in bpy.data.objects[n].data.materials}:
            nt = m.node_tree
            outn = next(nd for nd in nt.nodes if nd.type == "OUTPUT_MATERIAL" and nd.is_active_output)
            link = outn.inputs["Surface"].links[0] if outn.inputs["Surface"].links else None
            ao_n = nt.nodes.new("ShaderNodeAmbientOcclusion")
            ao_n.name = "LM_AO"
            ao_n.samples = 16
            ao_n.inputs["Distance"].default_value = dist
            em = nt.nodes.new("ShaderNodeEmission")
            em.name = "LM_AO_EMIT"
            nt.links.new(ao_n.outputs["AO"], em.inputs["Strength"])
            saved.append((m, link.from_socket if link else None, outn, ao_n, em))
            nt.links.new(em.outputs["Emission"], outn.inputs["Surface"])
        # the posters hang 6 mm off the wall: 2 cm AO rays from the wall under them escape under
        # the paper (about 9% of a cosine hemisphere has cos < 0.3), so the wall there passed as
        # valid and kept its ~0 light (bake v3: a black wall in every poster's shape, which
        # bilinear filtering and torn or alpha edges show). For this pass only they sit 0.5 mm off
        pst = bpy.data.objects.get("shell.posters")
        pst_co = None
        if pst is not None:
            pme = pst.data
            pst_co = np.empty(len(pme.vertices) * 3, np.float32)
            pme.vertices.foreach_get("co", pst_co)
            co = pst_co.reshape(-1, 3).copy()
            sc_ = pst.matrix_world.to_scale()
            push = POSTER_AO_PUSH / max(abs(sc_.x), 1e-9)
            for poly in pme.polygons:
                nrm = np.array(poly.normal, np.float32)
                for vi in poly.vertices:
                    co[vi] = pst_co.reshape(-1, 3)[vi] - nrm * push
            pme.vertices.foreach_set("co", co.ravel())
            pme.update()
        img = bake_image("LM_AO", SIZE_REST)
        px, secs = run_bake("EMIT", img, SIZE_REST, 4, 7)  # 4 x 16 occlusion rays per texel
        if pst_co is not None:
            pst.data.vertices.foreach_set("co", pst_co)
            pst.data.update()
        for m, src, outn, ao_n, em in saved:
            nt = m.node_tree
            nt.nodes.remove(em)
            nt.nodes.remove(ao_n)
            if src is not None:
                nt.links.new(src, outn.inputs["Surface"])
        write_exr(WORK / f"ao_{SIZE_REST}.exr", px[..., 0])
        times[f"ao_{SIZE_REST}"] = round(secs, 1)
        log(f"AO validity {SIZE_REST}: {secs:.1f}s; AO < 0.05 on {(px[..., 0] < 0.05).mean() * 100:.1f}% of the page")
        bpy.data.images.remove(img)
    jobs = []
    for layer in LAYERS:
        passes = args.rest_passes if (layer == "rest" and not args.raw_suffix) else 1
        for k in range(passes):
            jobs.append((layer, k))
    for layer, k in jobs:
        size = SIZE_REST if layer == "rest" else SIZE_DYN
        on, emit = rig.set(layer)
        log(f"layer {layer}: lights {on}; emitters {emit}; sky {rig.bg.inputs['Strength'].default_value:.4f}")
        img = bake_image(f"LM_{layer}", size)
        seed = SEEDS[layer] + 100 * k
        px, secs = run_bake("DIFFUSE", img, size, SAMPLES[layer], seed, pass_filter={"DIRECT", "INDIRECT"})
        key = layer if k == 0 else f"{layer}_pass{k + 1}"
        times[key] = round(secs, 1)
        suffix = args.raw_suffix or ("" if k == 0 else f"_seed{k + 1}")
        write_exr(WORK / f"raw_{layer}_{size}{suffix}.exr", px[..., :3])
        lum = px[..., :3] @ LUMA
        log(f"baked {layer} (seed {seed}) at {size} @ {SAMPLES[layer]} spp: {secs:.1f}s; luminance p50 {np.percentile(lum, 50):.4g} p99 {np.percentile(lum, 99):.4g} max {lum.max():.4g}")
        bpy.data.images.remove(img)
    rig.set("rest")
    constants = {"c1": [round(x, 4) for x in rig.c1], "c2": [round(x, 4) for x in rig.c2], "c3rest": [round(x, 4) for x in rig.c3rest],
                 "screen_uniform_luminance": round(rig.screen_lum, 5), "screen_still_mean_rgb": [round(x, 5) for x in rig.screen_mean_rgb]}
    if args.raw_suffix:
        manifest_update(noise_check_bake={"suffix": args.raw_suffix, "seeds": {k: SEEDS[k] for k in LAYERS}, "seconds": times})
        return
    m = json.load(open(MANIFEST)) if MANIFEST.exists() else {}
    bt = m.get("times_seconds", {})
    bt.update(times)
    manifest_update(device=used, constants=constants, times_seconds=bt, shading_normals=normals,
                    bake={"rest": {"size": SIZE_REST, "samples": SAMPLES["rest"], "passes": args.rest_passes, "samples_total": SAMPLES["rest"] * args.rest_passes,
                                   "seeds": [SEEDS["rest"] + 100 * k for k in range(args.rest_passes)]},
                          **{k: {"size": SIZE_DYN, "samples": SAMPLES[k], "seed": SEEDS[k]} for k in ("L1", "L2", "L3")},
                          "type": "DIFFUSE", "pass_filter": ["DIRECT", "INDIRECT"], "margin_px": {str(SIZE_REST): margin_at(SIZE_REST), str(SIZE_DYN): margin_at(SIZE_DYN)},
                          "integrator": SPEC["bake_settings"]["integrator_same_as_lookdev"]})


# ═════════════════════════════════════════════════════════════════════════════════════════
# Stage post: fill, denoise, dilate, downsample, encode
# ═════════════════════════════════════════════════════════════════════════════════════════
NB8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def shift(a, dy, dx):
    """out[y, x] = a[y - dy, x - dx], zero outside"""
    out = np.zeros_like(a)
    h, w = a.shape[:2]
    out[max(dy, 0) : h + min(dy, 0), max(dx, 0) : w + min(dx, 0)] = a[max(-dy, 0) : h + min(-dy, 0), max(-dx, 0) : w + min(-dx, 0)]
    return out


def dilate(img, have, rings):
    """Grow `have` by `rings` texels, each new texel the mean of its filled 8-neighbours"""
    img = img.copy()
    have = have.copy()
    for _ in range(rings):
        acc = np.zeros_like(img)
        cnt = np.zeros(have.shape, np.float32)
        for dy, dx in NB8:
            h = shift(have, dy, dx)
            acc += shift(img, dy, dx) * h[..., None]
            cnt += h
        new = (~have) & (cnt > 0)
        img[new] = acc[new] / cnt[new][:, None]
        have |= new
    return img, have


def pushpull(img, valid):
    import OpenImageIO as oiio

    h, w, c = img.shape
    a = np.zeros((h, w, c + 1), np.float32)
    a[..., :c] = img * valid[..., None]
    a[..., c] = valid
    b = oiio.ImageBuf(oiio.ImageSpec(w, h, c + 1, oiio.FLOAT))
    b.set_pixels(oiio.ROI(), a)
    d = oiio.ImageBufAlgo.fillholes_pushpull(b)
    return np.asarray(d.get_pixels(oiio.FLOAT))[..., :c].copy()


def fill_and_dilate(img, ids, valid, rings):
    """Invalid island texels from their own island's neighbours (push-pull fallback), then the
    gutters `rings` deep from the islands; everything further out push-pulled (for clean blocks)"""
    inside = ids > 0
    holes = inside & ~valid
    out = img.copy()
    if holes.any():
        # first from same-island neighbours, a few rings (contact edges), then push-pull for the rest
        cur, have = out.copy(), valid.copy()
        for _ in range(6):
            if not (holes & ~have).any():
                break
            acc = np.zeros_like(cur)
            cnt = np.zeros(have.shape, np.float32)
            for dy, dx in NB8:
                ok = shift(have, dy, dx) & (shift(ids, dy, dx) == ids)
                acc += shift(cur, dy, dx) * ok[..., None]
                cnt += ok
            new = holes & ~have & (cnt > 0)
            cur[new] = acc[new] / cnt[new][:, None]
            have |= new
        rest = holes & ~have
        if rest.any():
            pp = pushpull(cur, have)
            cur[rest] = pp[rest]
        out = cur
    out, have = dilate(out, inside, rings)
    far = ~have
    if far.any():
        out[far] = pushpull(out, have)[far]
    return out, int(holes.sum())


def downsample(img, have_hi):
    """Area average in float over the texels that hold island light (spec 6.3), 2x2 -> 1.
    Returns the level and its coverage: every texel with at least one island sub-texel. The
    coverage, not the low size's own id raster (texel centre inside a triangle), seeds the next
    re-dilation: an island under a texel wide has no texel centre at the low size, and keying on
    the raster zeroed its correctly averaged light (bake v3: black thin parts on Mid and Low)"""
    h, w, c = img.shape
    m = have_hi.astype(np.float32)
    num = (img * m[..., None]).reshape(h // 2, 2, w // 2, 2, c).sum(axis=(1, 3))
    den = m.reshape(h // 2, 2, w // 2, 2).sum(axis=(1, 3))
    plain = img.reshape(h // 2, 2, w // 2, 2, c).mean(axis=(1, 3))
    out = np.where(den[..., None] > 0, num / np.maximum(den, 1e-9)[..., None], plain)
    return out, den > 0


def encode(E):
    return np.clip(np.round(np.log2(1 + np.maximum(E, 0) / E0) / K * 255), 0, 255).astype(np.uint8)


def decode(c):
    return (np.exp2(c.astype(np.float32) / 255 * K) - 1) * E0


def write_png(path, arr_u8):
    import OpenImageIO as oiio

    a = np.ascontiguousarray(np.flipud(arr_u8))
    h, w = a.shape[:2]
    o = oiio.ImageOutput.create(str(path))
    o.open(str(path), oiio.ImageSpec(w, h, a.shape[2], oiio.UINT8))
    o.write_image(a)
    o.close()


def read_png(path):
    import OpenImageIO as oiio

    i = oiio.ImageInput.open(str(path))
    a = i.read_image(oiio.UINT8)
    i.close()
    return np.flipud(np.asarray(a)).copy()


def neutral(x):
    """Khronos PBR Neutral (three.js NeutralToneMapping)"""
    x = np.asarray(x, np.float32)
    start, desat = 0.8 - 0.04, 0.15
    m = np.min(x, axis=-1, keepdims=True)
    off = np.where(m < 0.08, m - 6.25 * m * m, 0.04)
    x = x - off
    peak = np.max(x, axis=-1, keepdims=True)
    d = 1 - start
    newpeak = 1 - d * d / (peak + d - start)
    y = np.where(peak < start, x, x * (newpeak / np.maximum(peak, 1e-9)))
    g = 1 - 1 / (desat * (peak - newpeak) + 1)
    return np.where(peak < start, y, y * (1 - g) + newpeak * g)


def srgb8(y):
    y = np.clip(y, 0, 1)
    return np.where(y <= 0.0031308, 12.92 * y, 1.055 * np.power(y, 1 / 2.4) - 0.055) * 255


def shown(E, albedo=0.72):
    """the sRGB display code of a surface of `albedo` under E (three: albedo x E, PBR Neutral, exposure 0)"""
    if E.ndim == 2:
        E = np.repeat(E[..., None], 3, axis=-1)
    return srgb8(neutral(E * albedo))


def preview(path, E, ids, albedo=0.72):
    v = shown(E, albedo).astype(np.float32)
    v[ids == 0] *= 0.25
    write_png(path, np.clip(np.round(v), 0, 255).astype(np.uint8))


def stage_post():
    import bake_oidn

    ids = {s: np.load(WORK / f"ids{s}.npy") for s in sorted({SIZE_REST, SIZE_DYN, *TIERS_REST, DYN_SHIP})}
    stats = {}
    times = {}
    t_all = time.time()
    ao = read_exr(WORK / f"ao_{SIZE_REST}.exr")
    if ao.ndim == 3:
        ao = ao[..., 0]
    ao_thr = 0.05  # spec bake_settings.validity: invalid if AO < 0.05
    # rest
    if "rest" in LAYERS or (WORK / f"raw_rest_{SIZE_REST}.exr").exists():
        t = time.time()
        passes = [WORK / f"raw_rest_{SIZE_REST}.exr"] + sorted(WORK.glob(f"raw_rest_{SIZE_REST}_seed*.exr"))[: max(0, args.rest_passes - 1)]
        raw = sum(read_exr(p)[..., :3] for p in passes) / len(passes)
        log(f"rest: {len(passes)} pass(es) averaged ({SAMPLES['rest'] * len(passes)} spp in all): {[p.name for p in passes]}")
        idr = ids[SIZE_REST]
        lum = raw @ LUMA
        invalid = (ao < ao_thr) | (lum <= 0)
        valid = (idr > 0) & ~invalid
        filled, nholes = fill_and_dilate(raw, idr, valid, margin_at(SIZE_REST))
        t1 = time.time()
        den = np.maximum(bake_oidn.denoise(filled), 0)
        t_oidn = time.time() - t1
        den, _ = dilate(np.where((idr > 0)[..., None], den, 0), idr > 0, margin_at(SIZE_REST))
        write_exr(WORK / f"den_rest_{SIZE_REST}.exr", den)
        inside = idr > 0
        L_in = (den @ LUMA)[inside]
        stats["rest"] = {"passes": [p.name for p in passes], "samples_total": SAMPLES["rest"] * len(passes), "invalid_filled_pct": round(nholes / inside.sum() * 100, 2), "oidn_seconds": round(t_oidn, 1),
                         "luminance": {p: round(float(np.percentile(L_in, p)), 5) for p in (1, 50, 90, 99, 99.9)},
                         "zero_pct": round(float((L_in <= 0).mean() * 100), 3), "clipped_pct": round(float((den[inside] > EMAX).any(-1).mean() * 100), 3),
                         "below_E0_pct": round(float((L_in < E0).mean() * 100), 2)}
        level = den
        prev_size = SIZE_REST
        seed = idr > 0
        for s in TIERS_REST:
            if s != prev_size:
                while prev_size > s:
                    level, cov = downsample(level, seed)
                    prev_size //= 2
                    seed = cov | (ids[prev_size] > 0) if prev_size in ids else cov
                    level, _ = dilate(np.where(seed[..., None], level, 0), seed, margin_at(prev_size))
            code = encode(level)
            write_png(OUT / "maps" / f"lm-rest-{s}.png", code)
            preview(OUT / "preview" / f"lm-rest-{s}-wall072.png", level, ids[s])
            q = decode(code)
            d = np.abs(shown(q) - shown(level))[ids[s] > 0]
            stats[f"rest_{s}_quantise_codes_wall072"] = {"p50": round(float(np.percentile(d, 50)), 2), "p99": round(float(np.percentile(d, 99)), 2)}
            np.save(WORK / f"float_rest_{s}.npy", level.astype(np.float16))
            log(f"rest {s}: written; quantisation p99 {stats[f'rest_{s}_quantise_codes_wall072']['p99']} codes")
        times["post_rest"] = round(time.time() - t, 1)
        log(f"rest post {times['post_rest']}s (OIDN {t_oidn:.1f}s), invalid filled {stats['rest']['invalid_filled_pct']}%")
    # channel layers: luminance, packed R/G/B
    raws = {k: WORK / f"raw_{k}_{SIZE_DYN}.exr" for k in ("L1", "L2", "L3")}
    if all(p.exists() for p in raws.values()):
        t = time.time()
        idd = ids[SIZE_DYN]
        # validity at the layer size from the rest's AO and the rest itself
        f = SIZE_REST // SIZE_DYN
        ao_d = ao.reshape(SIZE_DYN, f, SIZE_DYN, f).mean(axis=(1, 3))
        rest_raw = read_exr(WORK / f"raw_rest_{SIZE_REST}.exr")[..., :3] @ LUMA
        rest_d = rest_raw.reshape(SIZE_DYN, f, SIZE_DYN, f).mean(axis=(1, 3))
        invalid = (ao_d < ao_thr) | (rest_d <= 0)
        valid = (idd > 0) & ~invalid
        Y = np.zeros((SIZE_DYN, SIZE_DYN, 3), np.float32)
        for k, (name, p) in enumerate(raws.items()):
            raw = read_exr(p)[..., :3]
            filled, _ = fill_and_dilate(raw, idd, valid, margin_at(SIZE_DYN))
            den = np.maximum(bake_oidn.denoise(filled), 0)
            write_exr(WORK / f"den_{name}_{SIZE_DYN}.exr", den)
            Y[..., k] = den @ LUMA
            inside = idd > 0
            Yi = Y[..., k][inside]
            stats[name] = {"luminance": {p_: round(float(np.percentile(Yi, p_)), 5) for p_ in (50, 90, 99, 99.9)}, "max": round(float(Yi.max()), 3)}
            del raw, filled, den
        Y, _ = dilate(np.where((idd > 0)[..., None], Y, 0), idd > 0, margin_at(SIZE_DYN))
        write_exr(WORK / f"den_dynY_{SIZE_DYN}.exr", Y)
        level, size = Y, SIZE_DYN
        seed = idd > 0
        while size > DYN_SHIP:
            level, cov = downsample(level, seed)
            size //= 2
            seed = cov | (ids[size] > 0)
            level, _ = dilate(np.where(seed[..., None], level, 0), seed, margin_at(size))
        code = encode(level)
        write_png(OUT / "maps" / f"lm-dyn-{DYN_SHIP}.png", code)
        np.save(WORK / f"float_dyn_{DYN_SHIP}.npy", level.astype(np.float16))
        for k, name in enumerate(("L1", "L2", "L3")):
            preview(OUT / "preview" / f"lm-dyn-{DYN_SHIP}-{name}-wall072.png", level[..., k], ids[DYN_SHIP])
        times["post_dyn"] = round(time.time() - t, 1)
        log(f"layers post {times['post_dyn']}s")
    times["post_total"] = round(time.time() - t_all, 1)
    m = json.load(open(MANIFEST)) if MANIFEST.exists() else {}
    bt = m.get("times_seconds", {})
    bt.update(times)
    deviations = [
        f"Emax {EMAX:g} (spec {ENC['Emax']:g}): at 16 the faces lit from 1-8 cm by the LED strips (the new-release sign, the pegboard) clip; K = log2(1 + Emax/E0) = {K:.3f}; the runtime reads E0/Emax/K from this manifest" if EMAX != ENC["Emax"] else None,
        f"rest layer: {args.rest_passes} passes of {SAMPLES['rest']} spp averaged (the spec's V2 on_fail: one pass failed the two-seed check)" if args.rest_passes > 1 else None,
        "receivers baked against their flat face normal, bump and normal maps off (spec 5.1: the relief belongs to the detail albedo)" if not args.keep_bump else None,
        "validity AO is an Ambient Occlusion shader node baked as emission (Blender 5.2's AO bake pass traced 10 m whatever the world AO distance); the posters sit 0.5 mm off the wall for that pass only (6 mm let the 2 cm AO rays escape: the wall under them kept ~0 light)",
        f"every LightUV island at least {ATLAS['pack'].get('min_island_width_px_at_4096', 8)} px wide at 4096 (stretched across its minor axis): thin strips had no texel at 2048/1024 (bake v3)",
        "tier downsample: coverage-seeded (a texel with any island sub-texel keeps its area average), not the low size's own id raster",
        "the wall 10 cm grid and hidden-texel reclaim (spec 4.4 fix 1) is not implemented",
    ]
    manifest_update(deviations_from_spec=[d for d in deviations if d])
    manifest_update(post=stats, times_seconds=bt,
                    encoding={"curve": "code = round(255 * log2(1 + E/E0) / log2(1 + Emax/E0))", "E0": E0, "Emax": EMAX, "K": round(K, 6),
                              "Emax_note": "spec 16; raised when the LED-lit faces (new-release sign, pegboard) clipped (V1)" if EMAX != ENC["Emax"] else "as the spec",
                              "decode_glsl": "vec3 lmDecode(vec3 c){ return E0 * (exp2(c * K) - 1.0); }", "orientation": "PNG/KTX2 rows top-down (glTF UV v = 0 at the top)"})


# ═════════════════════════════════════════════════════════════════════════════════════════
# Stage encode: KTX2
# ═════════════════════════════════════════════════════════════════════════════════════════


def stage_encode():
    codec = SPEC["encoding"]["codec"]["ktx_args"]
    res = {}
    t_all = time.time()
    for png in sorted((OUT / "maps").glob("lm-*.png")):
        ktx2 = OUT / (png.stem + ".ktx2")
        t = time.time()
        subprocess.run([str(KTX), "create", "--format", "R8G8B8_UNORM", "--assign-tf", "linear", *codec, str(png), str(ktx2)], check=True, capture_output=True)
        secs = time.time() - t
        back = WORK / (png.stem + "-decoded.png")
        subprocess.run([str(KTX), "extract", "--transcode", "rgba8", str(ktx2), str(back)], check=True, capture_output=True)
        a = read_png(back)[..., :3]
        q = read_png(png)
        size = q.shape[0]
        idsz = np.load(WORK / f"ids{size}.npy")
        inside = idsz > 0
        row = {"bytes": ktx2.stat().st_size, "encode_s": round(secs, 1), "gpu_mib": round(size * size / 2**20, 2)}
        fl = WORK / f"float_{png.stem.split('-')[1]}_{size}.npy"
        if fl.exists():
            ref = np.load(fl).astype(np.float32)
            if png.stem.startswith("lm-rest"):
                d = np.abs(shown(decode(a)) - shown(ref))[inside]
                d8 = np.abs(shown(decode(a)) - shown(decode(q)))[inside]
                row["vs_float_codes_wall072"] = {"p50": round(float(np.percentile(d, 50)), 2), "p99": round(float(np.percentile(d, 99)), 2), "p99.9": round(float(np.percentile(d, 99.9)), 2)}
                row["vs_8bit_codes_wall072"] = {"p50": round(float(np.percentile(d8, 50)), 2), "p99": round(float(np.percentile(d8, 99)), 2)}
            else:
                dec = decode(a)
                rel = {}
                for k, nm in enumerate(("L1", "L2", "L3")):
                    sel = inside & (ref[..., k] > 0.01)
                    r = np.abs(dec[..., k] - ref[..., k])[sel] / ref[..., k][sel]
                    rel[nm] = {"p50_pct": round(float(np.percentile(r, 50) * 100), 2), "p99_pct": round(float(np.percentile(r, 99) * 100), 2)}
                row["rel_error_where_L_gt_0.01"] = rel
        res[ktx2.name] = row
        back.unlink()
        log(f"{ktx2.name}: {row['bytes'] / 1e6:.2f} MB in {secs:.1f}s {row.get('vs_float_codes_wall072', row.get('rel_error_where_L_gt_0.01', ''))}")
    m = json.load(open(MANIFEST)) if MANIFEST.exists() else {}
    bt = m.get("times_seconds", {})
    bt["encode"] = round(time.time() - t_all, 1)
    manifest_update(ktx2=res, times_seconds=bt, codec={"args": ["--format", "R8G8B8_UNORM", "--assign-tf", "linear", *codec], "mipmaps": False})


# ═════════════════════════════════════════════════════════════════════════════════════════
# Stage export: room-static.glb
# ═════════════════════════════════════════════════════════════════════════════════════════


def stage_export():
    bpy.ops.wm.open_mainfile(filepath=str(WORK / "bake.blend"))
    for o in list(bpy.context.selected_objects):
        o.select_set(False)
    for n in RECEIVERS:
        ob = bpy.data.objects[n]
        me = ob.data
        for u in [u for u in me.uv_layers if u.name not in ("UVMap", "LightUV")]:
            me.uv_layers.remove(u)
        names = [u.name for u in me.uv_layers]
        if names != ["UVMap", "LightUV"]:
            raise SystemExit(f"{n}: UV layers {names}, want ['UVMap', 'LightUV'] (TEXCOORD_0, TEXCOORD_1)")
        ob.hide_set(False)
        ob.select_set(True)
    raw = WORK / "room-static-raw.glb"
    bpy.ops.export_scene.gltf(filepath=str(raw), export_format="GLB", use_selection=True, export_materials="PLACEHOLDER",
                              export_texcoords=True, export_normals=True, export_vertex_color="ACTIVE", export_extras=True,
                              export_apply=False, export_yup=True, export_animations=False, export_cameras=False, export_lights=False)
    out = OUT / "room-static.glb"
    env = dict(os.environ, PATH=f"{KTX.parent}:{os.environ.get('PATH', '')}")
    subprocess.run([str(GLTF_TRANSFORM), "meshopt", str(raw), str(out)], check=True, capture_output=True, env=env)
    info = subprocess.run([str(GLTF_TRANSFORM), "inspect", str(out), "--format", "md"], capture_output=True, text=True, env=env).stdout
    (WORK / "room-static-inspect.md").write_text(info)
    log(f"room-static.glb {out.stat().st_size / 1e6:.2f} MB (raw {raw.stat().st_size / 1e6:.2f} MB)")
    shipped = sorted(OUT.glob("lm-*.ktx2")) + [out]
    bake_hash = file_hash(*shipped)[:12]
    manifest_update(room_static={"bytes": out.stat().st_size, "raw_bytes": raw.stat().st_size, "objects": len(RECEIVERS), "uv": {"TEXCOORD_0": "UVMap (metres)", "TEXCOORD_1": "LightUV"}},
                    bake_hash=bake_hash, site_path=f"/room/bake/{bake_hash}/", files={p.name: p.stat().st_size for p in shipped})


def stage_noise():
    """V2: the rest layer baked twice with different seeds (raw_rest_<S>.exr and
    raw_rest_<S><suffix>.exr), each filled and denoised exactly as the post stage does; their
    difference in display codes on a cream wall (albedo 0.72) is sqrt(2) x one bake's noise"""
    import bake_oidn

    sfx = args.raw_suffix or "_seed2"
    S = SIZE_REST
    ids = np.load(WORK / f"ids{S}.npy")
    ao = read_exr(WORK / f"ao_{S}.exr")[..., 0]
    out, valids = [], []
    for name in (f"raw_rest_{S}.exr", f"raw_rest_{S}{sfx}.exr"):
        raw = read_exr(WORK / name)[..., :3]
        valid = (ids > 0) & ~((ao < 0.05) | (raw @ LUMA <= 0))
        filled, _ = fill_and_dilate(raw, ids, valid, margin_at(S))
        out.append(np.maximum(bake_oidn.denoise(filled), 0))
        valids.append(valid)
    # texels both bakes took as valid (a hidden texel is exactly 0 in one seed and filled from its
    # neighbours, or a speck in the other: that is the fill, not noise), with light to see
    lum = out[0] @ LUMA
    sel = valids[0] & valids[1] & (lum > E0)
    d = np.abs(shown(out[0]) - shown(out[1])).max(-1)[sel] / math.sqrt(2)
    rel = (np.abs(out[0] - out[1]) @ LUMA)[sel] / np.maximum(lum[sel], 1e-6) / math.sqrt(2)
    # where it shows: texels within 2 codes of the wall-072 display mid-range (20-200)
    disp = shown(out[0]).max(-1)[sel]
    mid = (disp > 20) & (disp < 200)
    res = {"size": S, "samples": SAMPLES["rest"], "texels": int(sel.sum()),
           "display_codes_wall072_one_bake": {"p50": round(float(np.percentile(d, 50)), 2), "p90": round(float(np.percentile(d, 90)), 2), "p99": round(float(np.percentile(d, 99)), 2)},
           "relative_one_bake_pct": {"p50": round(float(np.percentile(rel, 50) * 100), 2), "p90": round(float(np.percentile(rel, 90) * 100), 2), "p99": round(float(np.percentile(rel, 99) * 100), 2)},
           "display_codes_wall072_one_bake_display_20_200": {"share": round(float(mid.mean()), 3), "p50": round(float(np.percentile(d[mid], 50)), 2), "p90": round(float(np.percentile(d[mid], 90)), 2), "p99": round(float(np.percentile(d[mid], 99)), 2)},
           "mask": "texels valid in both bakes (not buried, not exactly 0) with E > E0",
           "criteria": SPEC["validation"]["V2_noise_two_seeds_4096"]["pass"]}
    c = res["display_codes_wall072_one_bake"]
    res["pass"] = bool(c["p90"] <= res["criteria"]["p90_codes"] and c["p99"] <= res["criteria"]["p99_codes"])
    log(f"V2 noise: {res}")
    m = json.load(open(MANIFEST)) if MANIFEST.exists() else {}
    val = m.get("validation", {})
    val["V2"] = res
    manifest_update(validation=val)


def prune_versions():
    keep = args.keep_versions or SPEC["outputs"]["keep_versions"]
    for root in (OUT_ROOT, SCRATCH):
        vs = versions(root)
        for v in vs[:-keep]:
            shutil.rmtree(root / f"v{v}", ignore_errors=True)
            log(f"pruned {root / f'v{v}'} (keeping {keep})")


for stage in STAGES:
    log(f"── stage {stage}")
    {"uv": stage_uv, "bake": stage_bake, "post": stage_post, "encode": stage_encode, "export": stage_export, "noise": stage_noise}[stage]()
if not args.test:
    prune_versions()
log("done")
