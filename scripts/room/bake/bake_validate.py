"""Checks of a lightmap bake against Cycles (bake spec 6.6), headless on the Metal GPU:

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup \
        -P scripts/room/bake/bake_validate.py -- --work <scratch>/v<N> --out <bake>/v<N> \
        [--checks v1,v3,v4,v5ref] [--percent 50] [--samples 1024] [--tier 4096]

  v1     the lightmap-only render against Cycles' own diffuse light, per camera (the three look-dev
         cameras and the 8 stations): truth E = DiffDir + DiffInd on receiver pixels; test E = the
         shipped KTX2 (decoded by ktx, filtered in encoded space as the GPU does, decoded by the
         curve in the shader) through LightUV. Compared in PBR Neutral display codes of DiffCol x E,
         and as region / per-object mean luminance
  v3     the channel layers: bakes of the room with the failing tube at 0.38 and with the wall
         screen a strong blue, against rest + (g1 - 1) L1 c1 and rest + L3 (c3 - c3rest) from the
         shipped maps (per-island means); and that the sum never goes negative over the gains' range
  v4     seams: both sides of every LightUV seam, 3 points each, on the shipped map
  v5ref  the reference for the three.js viewer: receivers only, albedo 0.18 x E, at three poses,
         and the poses (viewer/poses.json)
Results go into <out>/bake-manifest.json ("validation") and <work>/validate/."""

import argparse
import json
import math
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
from bake_layers import LUMA, LayerRig  # noqa: E402

REPO = HERE.parents[2]
BLENDER_DIR = REPO / "local-assets/room/blender"
KTX = Path.home() / ".local/opt/ktx-software-4.4.2/bin/ktx"
argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser(prog="bake_validate.py")
ap.add_argument("--work", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--spec", default=str(BLENDER_DIR / "bake/bake-spec.json"))
ap.add_argument("--checks", default="v1,v3,v4,v5ref")
ap.add_argument("--percent", type=int, default=50)
ap.add_argument("--samples", type=int, default=1024)
ap.add_argument("--tier", type=int, default=4096)
ap.add_argument("--cameras", default="desktop_overview,phone_overview,detail_screen_wall,stations")
ap.add_argument("--v3-size", type=int, default=1024)
ap.add_argument("--v3-samples", type=int, default=512)
ap.add_argument("--reuse-truth", action="store_true", help="v1: keep existing truth renders (the bake and scene unchanged, only the encoding)")
args = ap.parse_args(argv)
WORK, OUT = Path(args.work), Path(args.out)
VAL = WORK / "validate"
VAL.mkdir(exist_ok=True)
SPEC = json.load(open(args.spec))
MAN = json.load(open(OUT / "bake-manifest.json"))
E0, EMAX = MAN["encoding"]["E0"], MAN["encoding"]["Emax"]
K = math.log2(1 + EMAX / E0)
RECEIVERS = [n for k, v in SPEC["receivers"].items() if isinstance(v, list) for n in v]
CHECKS = args.checks.split(",")
T0 = time.time()


def log(*a):
    print(f"[validate {time.time() - T0:7.1f}s]", *a, flush=True)


# ── shared maths (as bake_lightmaps.py) ───────────────────────────────────────────────────
def decode(c):
    return (np.exp2(c.astype(np.float32) / 255 * K) - 1) * E0


def neutral(x):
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


def read_png(path):
    import OpenImageIO as oiio

    i = oiio.ImageInput.open(str(path))
    a = i.read_image(oiio.UINT8)
    i.close()
    return np.flipud(np.asarray(a)).copy()


def read_layers(path):
    """a multilayer EXR (Blender 5 writes one part per pass) -> {pass: HxWxC (rows bottom-up)}"""
    import OpenImageIO as oiio

    i = oiio.ImageInput.open(str(path))
    res = {}
    n = 0
    while i.seek_subimage(n, 0):
        spec = i.spec()
        a = np.asarray(i.read_image(n, 0, 0, spec.nchannels, oiio.FLOAT))
        if a.ndim == 2:
            a = a[..., None]
        groups = {}
        for k, name in enumerate(spec.channelnames):
            parts = name.split(".")
            groups.setdefault(parts[-2] if len(parts) >= 2 else name, []).append((parts[-1], k))
        for pname, chans in groups.items():
            order = {c: k for c, k in chans}
            keys = [c for c in ("R", "G", "B", "A", "X", "V") if c in order] or [c for c, _ in chans]
            res[pname] = np.flipud(np.stack([a[..., order[c]] for c in keys], -1))
        n += 1
    i.close()
    return res


def shipped(name):
    """the KTX2 as the GPU sees it: transcoded to RGBA8 by ktx, rows bottom-up, as codes"""
    png = VAL / f"{name}-decoded.png"
    subprocess.run([str(KTX), "extract", "--transcode", "rgba8", str(OUT / f"{name}.ktx2"), str(png)], check=True, capture_output=True)
    return read_png(png)[..., :3]


# ── scene ───────────────────────────────────────────────────────────────────────────────
bpy.ops.wm.open_mainfile(filepath=str(WORK / "bake.blend"))
scene = bpy.context.scene
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices:
    d.use = d.type == "METAL"
if not any(d.use for d in prefs.devices):
    raise SystemExit("no Metal GPU")
log("devices", [d.name for d in prefs.devices if d.use])
scene.render.engine = "CYCLES"
scene.cycles.device = "GPU"
for n in SPEC["excluded"]:
    o = bpy.data.objects.get(n)
    if o:
        o.hide_render = True
rig = LayerRig(scene)
results = {}
if str(MAN.get("shading_normals", "")).startswith("geometric"):
    # the bake ran on the receivers' flat face normals with bump and normal maps off: so does the truth
    changed = 0
    for m in {m for n in RECEIVERS for m in bpy.data.objects[n].data.materials if m}:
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
    log(f"receiver materials on the true normal (as the bake): {changed}")


def lm_image(name, codes):
    """the encoded codes as a float image (code / 255, Non-Color), Linear filtered like the GPU"""
    h, w = codes.shape[:2]
    img = bpy.data.images.get(name) or bpy.data.images.new(name, w, h, alpha=True, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = codes.astype(np.float32) / 255
    img.pixels.foreach_set(px.ravel())
    img.pack()
    return img


def lightmap_materials(img, albedo=None, keep_alpha=True):
    """Swap every receiver material's surface for emission = decode(LightUV sample) [x albedo];
    alpha kept (posters' tears). Returns an undo list"""
    undo = []
    for m in {m for n in RECEIVERS for m in bpy.data.objects[n].data.materials}:
        nt = m.node_tree
        outn = next(nd for nd in nt.nodes if nd.type == "OUTPUT_MATERIAL" and nd.is_active_output)
        old = outn.inputs["Surface"].links[0].from_socket if outn.inputs["Surface"].links else None
        b = next((nd for nd in nt.nodes if nd.type == "BSDF_PRINCIPLED"), None)
        new = []

        def add(kind, **kw):
            nd = nt.nodes.new(kind)
            for k, v in kw.items():
                setattr(nd, k, v)
            new.append(nd)
            return nd

        uv = add("ShaderNodeUVMap", uv_map="LightUV")
        tex = add("ShaderNodeTexImage", image=img, interpolation="Linear", extension="EXTEND")
        nt.links.new(uv.outputs["UV"], tex.inputs["Vector"])
        sep = add("ShaderNodeSeparateColor")
        nt.links.new(tex.outputs["Color"], sep.inputs["Color"])
        comb = add("ShaderNodeCombineColor")
        for ch in ("Red", "Green", "Blue"):
            mul = add("ShaderNodeMath", operation="MULTIPLY")
            mul.inputs[1].default_value = K
            nt.links.new(sep.outputs[ch], mul.inputs[0])
            pw = add("ShaderNodeMath", operation="POWER")
            pw.inputs[0].default_value = 2.0
            nt.links.new(mul.outputs[0], pw.inputs[1])
            sub = add("ShaderNodeMath", operation="MULTIPLY_ADD")
            nt.links.new(pw.outputs[0], sub.inputs[0])
            sub.inputs[1].default_value = E0
            sub.inputs[2].default_value = -E0
            nt.links.new(sub.outputs[0], comb.inputs[ch])
        em = add("ShaderNodeEmission")
        if albedo is None:
            nt.links.new(comb.outputs["Color"], em.inputs["Color"])
        else:
            mm = add("ShaderNodeMix", data_type="RGBA", blend_type="MULTIPLY")
            mm.inputs["Factor"].default_value = 1.0
            nt.links.new(comb.outputs["Color"], mm.inputs[6])
            mm.inputs[7].default_value = (albedo, albedo, albedo, 1.0)
            nt.links.new(mm.outputs[2], em.inputs["Color"])
        last = em.outputs["Emission"]
        if keep_alpha and b is not None and b.inputs["Alpha"].is_linked:
            tr = add("ShaderNodeBsdfTransparent")
            mix = add("ShaderNodeMixShader")
            nt.links.new(b.inputs["Alpha"].links[0].from_socket, mix.inputs["Fac"])
            nt.links.new(tr.outputs["BSDF"], mix.inputs[1])
            nt.links.new(em.outputs["Emission"], mix.inputs[2])
            last = mix.outputs["Shader"]
        nt.links.new(last, outn.inputs["Surface"])
        undo.append((m, outn, old, new))
    return undo


def restore_materials(undo):
    for m, outn, old, new in undo:
        nt = m.node_tree
        for nd in new:
            nt.nodes.remove(nd)
        if old is not None:
            nt.links.new(old, outn.inputs["Surface"])


def all_lights(on):
    for o in scene.objects:
        if o.type == "LIGHT":
            o.hide_render = not on
    for m in bpy.data.materials:
        if "base_strength" in m.keys():
            m["power_scale"] = 1.0 if on else 0.0
    rig.bg.inputs["Strength"].default_value = rig.sky if on else 0.0
    lookdev_colour.apply(scene)


def cameras():
    """[(label, camera object)]: the look-dev cameras and one per station (bake_poses)"""
    import bake_poses
    from mathutils import Vector

    out = []
    for name in args.cameras.split(","):
        if name == "stations":
            for label, kind, loc, tgt, vfov, asp, hide_front in bake_poses.POSES:
                if not label.startswith("station-") or "orbit" in label:
                    continue
                cd = bpy.data.cameras.new(label)
                cd.sensor_fit = "VERTICAL"
                cd.angle_y = math.radians(vfov)
                cd.clip_start = 0.05
                cd.clip_end = 40
                ob = bpy.data.objects.new(label, cd)
                scene.collection.objects.link(ob)
                ob.location = loc
                d = Vector(tgt) - Vector(loc)
                ob.rotation_mode = "QUATERNION"
                ob.rotation_quaternion = d.to_track_quat("-Z", "Y")
                ob["res_x"], ob["res_y"] = 1600, 1000
                out.append((label, ob))
        else:
            ob = bpy.data.objects.get(f"CAM_{name}")
            if ob:
                out.append((name, ob))
    return out


def set_camera(ob, percent):
    scene.camera = ob
    scene.render.resolution_x = int(ob.get("res_x", 1920))
    scene.render.resolution_y = int(ob.get("res_y", 1200))
    scene.render.resolution_percentage = percent


PASS_OUT = {  # view layer switch -> (Render Layers output, name in the EXR)
    "use_pass_diffuse_direct": ("Diffuse Direct", "DiffDir"),
    "use_pass_diffuse_indirect": ("Diffuse Indirect", "DiffInd"),
    "use_pass_diffuse_color": ("Diffuse Color", "DiffCol"),
    "use_pass_object_index": ("Object Index", "IndexOB"),
    "use_pass_emit": ("Emission", "Emit"),
}


def render_passes(path, samples, passes, filter_width=1.5):
    """Render and write the chosen passes (plus Combined with alpha) to one multilayer EXR. Blender 5
    writes only the composite from write_still, so a File Output node in a throwaway compositor
    tree does it"""
    import shutil

    vl = scene.view_layers[0]
    for p in PASS_OUT:
        setattr(vl, p, p in passes)
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.cycles.filter_width = filter_width
    scene.render.film_transparent = True
    scene.render.use_compositing = True
    keep = scene.compositing_node_group
    ng = bpy.data.node_groups.new("_validate", "CompositorNodeTree")
    scene.compositing_node_group = ng
    rl = ng.nodes.new("CompositorNodeRLayers")
    fo = ng.nodes.new("CompositorNodeOutputFile")
    tmp = Path(str(path) + ".d")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir()
    fo.directory = str(tmp) + "/"
    fo.file_name = "r"
    fo.format.media_type = "MULTI_LAYER_IMAGE"
    fo.format.file_format = "OPEN_EXR_MULTILAYER"
    fo.format.color_depth = "32"
    fo.format.exr_codec = "ZIP"
    items = [("Image", "Combined", "RGBA")] + [(PASS_OUT[p][0], PASS_OUT[p][1], "FLOAT" if p == "use_pass_object_index" else "RGBA") for p in PASS_OUT if p in passes]
    for out_name, name, kind in items:
        fo.file_output_items.new(kind, name)
        ng.links.new(rl.outputs[out_name], fo.inputs[name])
    t = time.time()
    bpy.ops.render.render(write_still=False)
    secs = time.time() - t
    files = sorted(tmp.glob("*.exr"))
    if not files:
        raise SystemExit(f"no EXR written for {path}")
    shutil.move(str(files[0]), str(path))
    shutil.rmtree(tmp, ignore_errors=True)
    scene.compositing_node_group = keep
    bpy.data.node_groups.remove(ng)
    return secs


for i, n in enumerate(RECEIVERS):
    bpy.data.objects[n].pass_index = i + 1
for o in scene.objects:
    if o.type == "MESH" and o.name not in RECEIVERS:
        o.pass_index = 0

# ═════════════════════════════════════════════════════════════════════════════════════════
if "v1" in CHECKS:
    codes = shipped(f"lm-rest-{args.tier}")
    img = lm_image("LM_V1", codes)
    regions_dir = BLENDER_DIR / "lookdev"
    v1 = {}
    allpct = []
    for label, cam in cameras():
        set_camera(cam, args.percent)
        rig.set("rest")
        truth = VAL / f"v1-{label}-truth.exr"
        if args.reuse_truth and truth.exists():
            st = 0.0
        else:
            st = render_passes(truth, args.samples, {"use_pass_diffuse_direct", "use_pass_diffuse_indirect", "use_pass_diffuse_color", "use_pass_object_index"})
        all_lights(False)
        undo = lightmap_materials(img)
        test = VAL / f"v1-{label}-lightmap.exr"
        sl = render_passes(test, 64, {"use_pass_emit", "use_pass_object_index"})
        restore_materials(undo)
        all_lights(True)
        T = read_layers(truth)
        L = read_layers(test)
        Et = T["DiffDir"][..., :3] + T["DiffInd"][..., :3]
        col = T["DiffCol"][..., :3]
        El = L["Emit"][..., :3]
        idx = np.round(T["IndexOB"][..., 0]).astype(int)
        idx_l = np.round(L["IndexOB"][..., 0]).astype(int)
        mask = (idx > 0) & (idx == idx_l)
        # 3x3 box blur of both (the truth carries Monte Carlo noise at this sample count)
        def blur(a):
            p = np.pad(a, ((1, 1), (1, 1), (0, 0)), mode="edge")
            return sum(p[1 + dy : p.shape[0] - 1 + dy, 1 + dx : p.shape[1] - 1 + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1)) / 9
        er = np.ones_like(mask)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                er &= np.roll(np.roll(mask, dy, 0), dx, 1) & (np.roll(np.roll(idx, dy, 0), dx, 1) == idx)
        dt = srgb8(neutral(col * Et))
        dl = srgb8(neutral(col * El))
        d = np.abs(dl - dt).max(-1)[er]
        db = np.abs(srgb8(neutral(blur(col * El))) - srgb8(neutral(blur(col * Et)))).max(-1)[er]
        row = {"pixels": int(er.sum()), "render_s": [round(st, 1), round(sl, 1)],
               "codes_raw": {p: round(float(np.percentile(d, p)), 2) for p in (50, 95, 99)},
               "codes_blur3": {p: round(float(np.percentile(db, p)), 2) for p in (50, 95, 99)},
               "mean_E_ratio": round(float((El[er] @ LUMA).mean() / max((Et[er] @ LUMA).mean(), 1e-9)), 4)}
        # per object (receivers with enough pixels): mean displayed luminance, lightmap vs truth
        objs = {}
        for i, n in enumerate(RECEIVERS):
            m_ = er & (idx == i + 1)
            if m_.sum() < 800:
                continue
            a = float((dl[m_] @ LUMA).mean())
            b = float((dt[m_] @ LUMA).mean())
            objs[n] = round((a - b) / max(b, 1e-6) * 100, 2)
        row["object_mean_luma_diff_pct"] = objs
        rf = regions_dir / f"regions-{label}.json"
        if rf.exists():
            reg = json.load(open(rf))
            h, w = dt.shape[:2]
            sx, sy = w / reg["size"][0], h / reg["size"][1]
            rr = {}
            for rn, (x0, y0, x1, y1) in reg["regions"].items():
                # boxes are top-down image coordinates; arrays are bottom-up
                ys = slice(h - int(y1 * sy), h - int(y0 * sy))
                xs = slice(int(x0 * sx), int(x1 * sx))
                m_ = er[ys, xs]
                if m_.sum() < 50:
                    continue
                a = float((dl[ys, xs][m_] @ LUMA).mean())
                b = float((dt[ys, xs][m_] @ LUMA).mean())
                rr[rn] = round((a - b) / max(b, 1e-6) * 100, 2)
            row["region_mean_luma_diff_pct"] = rr
            allpct += [abs(v) for v in rr.values()]
        v1[label] = row
        log(f"V1 {label}: raw p50/p95/p99 {row['codes_raw']}, blurred {row['codes_blur3']}, E ratio {row['mean_E_ratio']}; regions {row.get('region_mean_luma_diff_pct')}")
        # side-by-side for eyes: truth | lightmap (display, x albedo), rows top-down
        import OpenImageIO as oiio

        sbs = np.concatenate([dt, dl], axis=1)
        sbs[~np.concatenate([er, er], axis=1)] *= 0.3
        a8 = np.ascontiguousarray(np.flipud(np.clip(np.round(sbs), 0, 255).astype(np.uint8)))
        p = str(VAL / f"v1-{label}-truth-vs-lightmap.png")
        o = oiio.ImageOutput.create(p)
        o.open(p, oiio.ImageSpec(a8.shape[1], a8.shape[0], 3, oiio.UINT8))
        o.write_image(a8)
        o.close()
    passes = SPEC["validation"]["V1_lightmap_only_vs_cycles_diffuse"]["pass"]
    worst = {p: max(r["codes_blur3"][p] for r in v1.values()) for p in (50, 95, 99)}
    v1_pass = worst[50] <= passes["display_codes_p50"] and worst[95] <= passes["p95"] and worst[99] <= passes["p99"] and (max(allpct) if allpct else 0) <= passes["station_region_mean_luminance_pct"]
    results["V1"] = {"tier": args.tier, "percent": args.percent, "truth_samples": args.samples, "cameras": v1, "worst_blur3": worst,
                     "worst_region_pct": round(max(allpct), 2) if allpct else None, "pass": bool(v1_pass), "criteria": passes}

# ═════════════════════════════════════════════════════════════════════════════════════════
if "v3" in CHECKS:
    S = args.v3_size
    rest_c = shipped(f"lm-rest-{S}")
    dyn_c = shipped("lm-dyn-1024")
    if dyn_c.shape[0] != S:
        raise SystemExit("v3 compares at the lm-dyn size (1024)")
    R = decode(rest_c)
    D = decode(dyn_c)
    ids = np.load(WORK / f"ids{S}.npy")
    # only texels the bake kept as they were (not buried, not exactly 0 and filled from their
    # neighbours): fully valid at 4096 over the whole 1024 texel
    import OpenImageIO as oiio

    def exr(path):
        i = oiio.ImageInput.open(str(path))
        a = np.asarray(i.read_image(oiio.FLOAT))
        i.close()
        return np.flipud(a)

    big = int(MAN["bake"]["rest"]["size"])
    f = big // S
    ao4 = exr(WORK / f"ao_{big}.exr")[..., 0]
    raw4 = exr(WORK / f"raw_rest_{big}.exr")[..., :3] @ LUMA
    ok4 = ((ao4 >= 0.05) & (raw4 > 0)).astype(np.float32)
    keep = ok4.reshape(S, f, S, f).mean(axis=(1, 3)) > 0.999
    c1, c2, c3rest = (np.array(rig.c1, np.float32), np.array(rig.c2, np.float32), np.array(rig.c3rest, np.float32))
    for o in list(bpy.context.selected_objects):
        o.select_set(False)
    for n in RECEIVERS:
        bpy.data.objects[n].select_set(True)
    bpy.context.view_layer.objects.active = bpy.data.objects[RECEIVERS[0]]
    timg = bpy.data.images.new("LM_V3", S, S, alpha=True, float_buffer=True)
    timg.colorspace_settings.name = "Non-Color"
    for m in {m for n in RECEIVERS for m in bpy.data.objects[n].data.materials}:
        nd = m.node_tree.nodes.new("ShaderNodeTexImage")
        nd.image = timg
        m.node_tree.nodes.active = nd

    def bake_now(seed):
        scene.cycles.samples = args.v3_samples
        scene.cycles.seed = seed
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=2, margin_type="EXTEND", use_clear=True, uv_layer="LightUV", target="IMAGE_TEXTURES")
        px = np.empty(S * S * 4, np.float32)
        timg.pixels.foreach_get(px)
        return px.reshape(S, S, 4)[..., :3]

    def island_compare(truth, pred, where):
        """per island: mean luminance of truth vs prediction over `where` texels; returns % diffs weighted by texels"""
        lt, lp = truth @ LUMA, pred @ LUMA
        sel = where & (ids > 0) & keep
        isl = ids[sel]
        n = np.bincount(isl, minlength=ids.max() + 1)
        st = np.bincount(isl, lt[sel], minlength=ids.max() + 1)
        sp = np.bincount(isl, lp[sel], minlength=ids.max() + 1)
        ok = (n >= 64) & (st / np.maximum(n, 1) > 0.005)
        pct = (sp[ok] - st[ok]) / st[ok] * 100
        w = n[ok]
        o = np.argsort(np.abs(pct))
        cum = np.cumsum(w[o]) / w.sum()
        return {"islands": int(ok.sum()), "texels": int(w.sum()), "abs_pct_p50_w": round(float(np.abs(pct)[o][np.searchsorted(cum, 0.5)]), 2),
                "abs_pct_p90_w": round(float(np.abs(pct)[o][np.searchsorted(cum, 0.9)]), 2), "mean_pct_w": round(float((pct * w).sum() / w.sum()), 2),
                "overall_pct": round(float((sp[ok].sum() - st[ok].sum()) / st[ok].sum() * 100), 2)}

    v3 = {}
    # rest itself at this size (noise floor of the comparison: a fresh rest bake vs the shipped map)
    rig.set("rest")
    t = time.time()
    tr = bake_now(11)
    v3["rest_vs_shipped"] = island_compare(tr, R, np.ones_like(ids, bool))
    log(f"V3 rest (fresh bake vs shipped) {v3['rest_vs_shipped']} ({time.time() - t:.0f}s)")
    # the failing tube at 0.38
    rig.set("rest")
    rig.scale_channel("1", 0.38)
    tr = bake_now(12)
    pred = R + (0.38 - 1) * D[..., 0:1] * c1
    near = D[..., 0] > 0.15 * (R @ LUMA)  # where the tube carries >= 15% of the light
    v3["g1_0.38"] = {"where_tube_ge_15pct": island_compare(tr, pred, near), "all": island_compare(tr, pred, np.ones_like(ids, bool))}
    log(f"V3 g1 0.38: {v3['g1_0.38']}")
    # a strong blue wall screen (luminance-normalised level 1)
    rig.set("rest")
    blue = np.array([0.15, 0.35, 1.0], np.float32)
    blue = blue / float(blue @ LUMA)
    rig.tint_screen(tuple(float(x) for x in blue))
    tr = bake_now(13)
    pred = R + D[..., 2:3] * (blue - c3rest)
    near = D[..., 2] > 0.15 * (R @ LUMA)
    v3["c3_blue"] = {"where_screen_ge_15pct": island_compare(tr, pred, near), "all": island_compare(tr, pred, np.ones_like(ids, bool))}
    # blue-channel check where the screen matters: the colour shift itself
    sel = near & (ids > 0) & keep
    v3["c3_blue"]["mean_rgb_truth_vs_pred_near"] = [[round(float(x), 4) for x in tr[sel].mean(0)], [round(float(x), 4) for x in pred[sel].mean(0)]]
    log(f"V3 c3 blue: {v3['c3_blue']}")
    rig.set("rest")
    # never negative over the gains' range (the shader clamps; how often would it have to)
    worst = R + (0.38 - 1) * D[..., 0:1] * c1 + (0.68 - 1) * D[..., 1:2] * c2 + D[..., 2:3] * (np.array([0.0, 0.0, 0.0]) - c3rest)
    inside = ids > 0
    v3["negative_texels_pct_at_g1_0.38_g2_0.68_screen_black"] = round(float((worst[inside] < -1e-4).any(-1).mean() * 100), 3)
    crit = SPEC["validation"]["V3_channels"]
    v3["pass"] = bool(abs(v3["g1_0.38"]["where_tube_ge_15pct"]["abs_pct_p50_w"]) <= crit["g1_0.38_vs_render_region_means_pct"]
                      and abs(v3["c3_blue"]["where_screen_ge_15pct"]["abs_pct_p50_w"]) <= crit["blue_c3_vs_render_near_screen_pct"])
    v3["note"] = "per-island mean luminance, texel-weighted percentiles; truth = a fresh Cycles bake at this size with the light changed (not denoised), prediction = the shipped KTX2s decoded"
    results["V3"] = v3

# ═════════════════════════════════════════════════════════════════════════════════════════
if "v4" in CHECKS:
    import bmesh

    import bake_poses

    codes = shipped(f"lm-rest-{args.tier}")
    E = decode(codes)
    S = E.shape[0]
    for o in scene.objects:
        if o.type == "LIGHT":
            o.hide_viewport = True
    seen = {n: v["faces"] for n, v in bake_poses.probe(scene, ["shell.wall-front", "shell.shutter.metal"]).items()}

    def sample(u, v):
        x, y = u * S - 0.5, v * S - 0.5
        x0, y0 = int(math.floor(x)), int(math.floor(y))
        fx, fy = x - x0, y - y0

        def px(i, j):
            return E[min(max(j, 0), S - 1), min(max(i, 0), S - 1)]

        return px(x0, y0) * (1 - fx) * (1 - fy) + px(x0 + 1, y0) * fx * (1 - fy) + px(x0, y0 + 1) * (1 - fx) * fy + px(x0 + 1, y0 + 1) * fx * fy

    rows = {"flat": [], "crease": []}
    worst = []
    for n in RECEIVERS:
        ob = bpy.data.objects[n]
        vis = seen.get(n, set())
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        uvl = bm.loops.layers.uv["LightUV"]
        for e in bm.edges:
            if len(e.link_faces) != 2:
                continue
            f1, f2 = e.link_faces
            if f1.index not in vis or f2.index not in vis:
                continue  # only seams a camera pose sees (both sides)
            l1 = {l.vert: l[uvl].uv.copy() for l in f1.loops}
            l2 = {l.vert: l[uvl].uv.copy() for l in f2.loops}
            a, b = e.verts
            ua1, ub1, ua2, ub2 = l1[a], l1[b], l2[a], l2[b]
            if (ua1 - ua2).length < 1e-7 and (ub1 - ub2).length < 1e-7:
                continue  # not a seam
            if (ua1 - ub1).length < 1e-9 or (ua2 - ub2).length < 1e-9:
                continue
            ang = math.degrees(f1.normal.angle(f2.normal, 0.0))
            c1 = sum((l[uvl].uv for l in f1.loops), ua1 * 0) / len(f1.loops)
            c2 = sum((l[uvl].uv for l in f2.loops), ua2 * 0) / len(f2.loops)
            rel, codes_d = [], []
            for t in (0.2, 0.5, 0.8):
                p1, p2 = ua1.lerp(ub1, t), ua2.lerp(ub2, t)
                q1 = p1 + (c1 - p1).normalized() * (0.5 / S) if (c1 - p1).length > 1e-9 else p1
                q2 = p2 + (c2 - p2).normalized() * (0.5 / S) if (c2 - p2).length > 1e-9 else p2
                s1, s2 = sample(q1.x, q1.y), sample(q2.x, q2.y)
                y1, y2 = float(s1 @ LUMA), float(s2 @ LUMA)
                if max(y1, y2) > E0:
                    rel.append(abs(y1 - y2) / max((y1 + y2) / 2, 1e-6))
                    codes_d.append(float(np.abs(srgb8(neutral(s1[None] * 0.72)) - srgb8(neutral(s2[None] * 0.72))).max()))
            if not rel:
                continue
            r, c = float(np.median(rel)), float(np.median(codes_d))
            kind = "flat" if ang < 15 else "crease"
            rows[kind].append((r, c))
            if kind == "flat":
                worst.append((c, r, n, e.index, round(ang, 1)))
        bm.free()
    for o in scene.objects:
        if o.type == "LIGHT":
            o.hide_viewport = False
    worst.sort(reverse=True)

    def summ(v):
        if not v:
            return None
        r = np.array([x[0] for x in v]) * 100
        c = np.array([x[1] for x in v])
        return {"seams": len(v), "rel_pct_median": round(float(np.median(r)), 2), "rel_pct_p90": round(float(np.percentile(r, 90)), 2),
                "codes_wall072_median": round(float(np.median(c)), 2), "codes_wall072_p90": round(float(np.percentile(c, 90)), 2)}

    v4 = {"tier": args.tier, "flat": summ(rows["flat"]), "crease": summ(rows["crease"]),
          "worst_flat": [{"codes": round(w[0], 1), "rel_pct": round(w[1] * 100, 1), "object": w[2], "edge": w[3], "angle": w[4]} for w in worst[:12]]}
    v4["pass"] = bool(rows["flat"] and v4["flat"]["rel_pct_median"] <= SPEC["validation"]["V4_seams"]["median_abs_rel_diff_pct"])
    v4["note"] = ("seams whose two faces a camera pose sees; flat = within 15 deg (a step there is an artefact), crease = a real edge "
                  "(the light may differ across it, so it is reported, not judged); samples half a texel inside each side")
    log(f"V4 {v4}")
    results["V4"] = v4

# ═════════════════════════════════════════════════════════════════════════════════════════
if "v5ref" in CHECKS:
    codes = shipped(f"lm-rest-{args.tier}")
    img = lm_image("LM_V5", codes)
    # receivers only, as the viewer loads room-static.glb
    hidden = []
    for o in scene.objects:
        if o.type == "MESH" and o.name not in RECEIVERS and not o.hide_render:
            o.hide_render = True
            hidden.append(o)
    all_lights(False)
    undo = lightmap_materials(img, albedo=0.18, keep_alpha=False)  # the viewer draws every quad opaque
    poses = []
    import bake_poses

    picks = [p for p in bake_poses.POSES if p[0] in ("overview@1.60", "station-stereo", "station-rack")]
    for label, kind, loc, tgt, vfov, asp, hide_front in picks:
        from mathutils import Vector

        cd = bpy.data.cameras.new(f"v5-{label}")
        cd.sensor_fit = "VERTICAL"
        cd.angle_y = math.radians(vfov)
        cd.clip_start = 0.05
        cd.clip_end = 60
        ob = bpy.data.objects.new(f"v5-{label}", cd)
        scene.collection.objects.link(ob)
        ob.location = loc
        ob.rotation_mode = "QUATERNION"
        ob.rotation_quaternion = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y")
        w, h = (960, 600) if kind == "desktop" else (390, 844)
        ob["res_x"], ob["res_y"] = w, h
        set_camera(ob, 100)
        path = VAL / f"v5-{label}-blender.exr"
        render_passes(path, 16, {"use_pass_emit"}, filter_width=0.01)
        poses.append({"label": label, "loc": list(loc), "tgt": list(tgt), "vfov": vfov, "width": w, "height": h, "exr": path.name})
    restore_materials(undo)
    all_lights(True)
    for o in hidden:
        o.hide_render = False
    json.dump({"tier": args.tier, "albedo": 0.18, "poses": poses}, open(VAL / "v5-poses.json", "w"), indent=1)
    log(f"V5 reference renders: {[p['label'] for p in poses]}")

man = json.load(open(OUT / "bake-manifest.json"))
val = man.get("validation", {})
val.update(results)
man["validation"] = val
json.dump(man, open(OUT / "bake-manifest.json", "w"), indent=1)
log("done", list(results))
