"""The cashier's light probes: what the room's light is at chest height, on a grid over the floor.

Run by probes.mjs, never by hand on the real scene:

    "$B" -b --factory-startup <a COPY of room.blend> --python scripts/room/cashier/bake-probes.py -- \
        --out <raw.json> --originals local-assets/room/blender [--samples 1024] [--step 0.5] [--height 1.0]

Each probe is a 2 cm white cube that no ray can see. Cycles bakes DIFFUSE direct + indirect (no
colour) onto its six faces: E, "what a white wall facing that way would show", the very quantity
the room's lightmaps store. Four layers as the lightmap has them, switched with the room bake's own
LayerRig (scripts/room/bake/bake_layers.py): rest (RGB), L1 the failing tube, L2 the pendant, L3 the
wall screen (luminance each). The runtime adds them up with the room's live gains, so he dims with
the tube as the walls do.

Nothing is saved: the scene this runs on is a throw-away copy, and the script refuses to run on the
original. Axes in the output are three.js axes (x, y up, z); Blender is (x, -z, y).
"""
import argparse
import json
import math
import os
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Vector

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "bake"))
import bake_layers  # noqa: E402  (LayerRig: read-only use)

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--originals", required=True, help="local-assets/room/blender: where the copy's relative image paths really point, and the bake spec")
ap.add_argument("--samples", type=int, default=1024)
ap.add_argument("--step", type=float, default=0.5)
ap.add_argument("--height", type=float, default=1.0)
args = ap.parse_args(sys.argv[sys.argv.index("--") + 1:])

ORIG = os.path.realpath(args.originals)
here = os.path.realpath(bpy.data.filepath)
if not here or here == os.path.join(ORIG, "room.blend") or here.startswith(ORIG + os.sep):
    raise SystemExit(f"[probes] refusing to run on {here or 'an unsaved scene'}: give it a copy of room.blend outside {ORIG}")


def log(*a):
    print("[probes]", *a, flush=True)


# The copy's relative image paths (//textures/…, the poster atlas) point at the original's folder
fixed = 0
for im in bpy.data.images:
    if im.source == "FILE" and not im.packed_file and im.filepath.startswith("//"):
        im.filepath = os.path.normpath(os.path.join(ORIG, im.filepath[2:]))
        im.reload()
        fixed += 1
missing = [im.name for im in bpy.data.images if im.source == "FILE" and not im.packed_file and not os.path.exists(bpy.path.abspath(im.filepath))]
if missing:
    raise SystemExit(f"[probes] images missing after re-pointing: {missing}")
log(f"images re-pointed: {fixed}")

scene = bpy.context.scene
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices:
    d.use = d.type == "METAL"
if not [d for d in prefs.devices if d.use]:
    raise SystemExit("[probes] no Metal GPU (the room's bake is GPU only; no silent fall back to the CPU)")
scene.render.engine = "CYCLES"
scene.cycles.device = "GPU"

# The room bake's own scene preparation (bake_lightmaps.prepare_scene): the excluded hidden, the look-dev integrator
spec = json.load(open(os.path.join(ORIG, "bake", "bake-spec.json")))
for name in [n for n in spec["excluded"] if not n.startswith("collection:")]:
    o = bpy.data.objects.get(name)
    if o:
        o.hide_render = True
        o.hide_viewport = True
for k, v in spec["bake_settings"]["integrator_same_as_lookdev"].items():
    setattr(scene.cycles, k, v)

# The grid: probe centres, row by row (z outer, x inner)
xs = np.arange(-4.5 + args.step / 2, 4.5, args.step)
zs = np.arange(-3.5 + args.step / 2, 3.5, args.step)
probes = [(float(x), float(args.height), float(z)) for z in zs for x in xs]
N = len(probes)
HALF = 0.01
# Faces in three.js order +x, -x, +y, -y, +z, -z, as Blender normals
NORMALS = [(1, 0, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1), (0, -1, 0), (0, 1, 0)]
B = 4  # texels a face side
COLS = 96
rows = math.ceil(N * 6 / COLS)
W, H = COLS * B, rows * B

me = bpy.data.meshes.new("cashier-probes")
bm = bmesh.new()
uvl = bm.loops.layers.uv.new("LightUV")
for i, (x, y, z) in enumerate(probes):
    c = Vector((x, -z, y))
    for f, n in enumerate(NORMALS):
        n = Vector(n)
        a = Vector((0, 0, 1)) if abs(n.z) < 0.5 else Vector((1, 0, 0))
        u = n.cross(a).normalized()
        v = n.cross(u).normalized()
        verts = [bm.verts.new(c + n * HALF + (u * su + v * sv) * HALF) for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        face = bm.faces.new(verts)
        face.normal_update()
        if face.normal.dot(n) < 0:
            face.normal_flip()
        b = i * 6 + f
        col, row = b % COLS, b // COLS
        u0, v0, u1, v1 = col * B / W, row * B / H, (col + 1) * B / W, (row + 1) * B / H
        for loop, (uu, vv) in zip(face.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
            loop[uvl].uv = (uu, vv)
bm.normal_update()
bm.to_mesh(me)
bm.free()
ob = bpy.data.objects.new("cashier-probes", me)
scene.collection.objects.link(ob)
# No ray sees a probe, so they neither light nor shade the room or each other. visible_camera stays
# on: with it off Cycles bakes nothing and returns zeros
for attr in ("visible_diffuse", "visible_glossy", "visible_transmission", "visible_volume_scatter", "visible_shadow"):
    setattr(ob, attr, False)
mat = bpy.data.materials.new("cashier-probe-white")
mat.use_nodes = True
nt = mat.node_tree
bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
bsdf.inputs["Base Color"].default_value = (1, 1, 1, 1)
bsdf.inputs["Roughness"].default_value = 1.0
if "Specular IOR Level" in bsdf.inputs:
    bsdf.inputs["Specular IOR Level"].default_value = 0.0
img = bpy.data.images.new("CASHIER_PROBES", W, H, alpha=True, float_buffer=True)
img.colorspace_settings.name = "Non-Color"
node = nt.nodes.new("ShaderNodeTexImage")
node.image = img
node.interpolation = "Closest"
nt.nodes.active = node
me.materials.append(mat)
for o in list(bpy.context.selected_objects):
    o.select_set(False)
ob.select_set(True)
bpy.context.view_layer.objects.active = ob

rig = bake_layers.LayerRig(scene)
LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)
SEEDS = {"rest": 1, "L1": 2, "L2": 3, "L3": 4}  # the room bake's
result = {
    "origin": [float(xs[0]), float(zs[0])], "step": args.step, "nx": len(xs), "nz": len(zs), "height": args.height,
    "order": "+x,-x,+y,-y,+z,-z (three.js axes); probes row by row, z outer, x inner",
    "samples": args.samples, "texels_a_face": B * B,
    "constants": {"c1": [round(v, 4) for v in rig.c1], "c2": [round(v, 4) for v in rig.c2], "c3rest": [round(v, 4) for v in rig.c3rest]},
    "blender": bpy.app.version_string, "seconds": {}, "noise": {}, "lights": {}, "layers": {},
}
for layer in ("rest", "L1", "L2", "L3"):
    on, emit = rig.set(layer)
    scene.cycles.samples = args.samples
    scene.cycles.seed = SEEDS[layer]
    scene.cycles.use_denoising = False
    t = time.time()
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=0, use_clear=True, uv_layer="LightUV",
                        target="IMAGE_TEXTURES", use_selected_to_active=False, cage_extrusion=0.0, max_ray_distance=0.0)
    secs = time.time() - t
    px = np.empty(W * H * 4, np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(H, W, 4)[..., :3]
    if not np.isfinite(px).all():
        raise SystemExit(f"[probes] {layer}: the bake has a NaN or an infinity")
    texels = px.reshape(rows, B, COLS, B, 3).transpose(0, 2, 1, 3, 4).reshape(rows * COLS, B * B, 3)[: N * 6]
    faces = texels.mean(axis=1).reshape(N, 6, 3)
    # Noise: the sixteen texels of a 2 cm face see the same light, so their spread is the sampling's.
    # The standard error of a face's mean, relative to it, over the faces that get light
    lum = texels @ LUMA
    mean = lum.mean(axis=1)
    lit = mean > 0.02
    sem = lum.std(axis=1, ddof=1) / math.sqrt(B * B)
    rel = sem[lit] / mean[lit]
    result["seconds"][layer] = round(secs, 1)
    result["noise"][layer] = {"faces_lit": int(lit.sum()), "p50": round(float(np.percentile(rel, 50)), 4), "p90": round(float(np.percentile(rel, 90)), 4), "max": round(float(rel.max()), 4)} if lit.any() else {"faces_lit": 0}
    result["lights"][layer] = {"lights": len(on), "emitters": len(emit)}
    result["layers"][layer] = np.round(faces if layer == "rest" else faces @ LUMA, 5).tolist()
    log(f"{layer}: {N} probes, {args.samples} spp x {B * B} texels a face, {secs:.1f} s; lights on {len(on)}, emitters {len(emit)}; mean E {faces.mean():.4f}, max {faces.max():.3f}; noise p50 {result['noise'][layer].get('p50')}")
rig.set("rest")
# Where the lamps are (three.js axes), for the picture and the "brightest under the tubes" check
result["lamps"] = [
    {"name": o.name, "type": o.data.type, "channel": str(o.get("channel")), "at": [round(o.matrix_world.translation.x, 3), round(o.matrix_world.translation.z, 3), round(-o.matrix_world.translation.y, 3)]}
    for o in scene.objects if o.type == "LIGHT"
]
with open(args.out, "w") as fh:
    json.dump(result, fh)
log("wrote", args.out)
