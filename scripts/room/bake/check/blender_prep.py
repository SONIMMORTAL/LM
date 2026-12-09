"""Visual check, Blender side (headless; from the bake v3 visual validation). Opens room.blend READ-ONLY and writes three scratch copies
(never saves room.blend itself):

  refl.blend    room.blend + CAM_<pose> cameras for the stations / close poses (the approved look)
  norefl.blend  the same, with every object, light and the world invisible to glossy rays: the
                approved look minus reflections (what a diffuse lightmap can hold)
  mask.blend    the same cameras; every mesh an emission of its object colour: receivers coded by
                index (R = i / 64, G = 1), everything else (live objects) G = 0.5, nothing = 0

    Blender -b --factory-startup -P blender_prep.py -- <outdir>
"""

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

out = Path(sys.argv[sys.argv.index("--") + 1])
REPO = Path(__file__).resolve().parents[4]
BL = REPO / "local-assets/room/blender"
SPEC = json.load(open(BL / "export/room-spec.json"))
MAN = json.load(open(sorted((BL / "bake").glob("v*/bake-manifest.json"), key=lambda q: int(q.parent.name[1:]))[-1]))
RECEIVERS = sorted(MAN["atlas"]["objects"].keys())
POSES = json.load(open(out / "poses.json"))

bpy.ops.wm.open_mainfile(filepath=str(BL / "room.blend"))
scene = bpy.context.scene
col = bpy.data.collections.new("val-cams")
scene.collection.children.link(col)


def z3(p):
    return (p[0], -p[2], p[1])


for name, p in POSES.items():
    if bpy.data.objects.get(f"CAM_{name}"):
        continue
    cd = bpy.data.cameras.new(f"CAM_{name}")
    cd.sensor_fit = "VERTICAL"
    cd.sensor_height = 24.0
    cd.angle_y = math.radians(p["fov"])
    cd.clip_start, cd.clip_end = p.get("near", 0.05), p.get("far", 40)
    ob = bpy.data.objects.new(f"CAM_{name}", cd)
    ob.location = z3(p["position"])
    d = Vector(z3(p["target"])) - Vector(z3(p["position"]))
    ob.rotation_mode = "QUATERNION"
    ob.rotation_quaternion = d.to_track_quat("-Z", "Y")
    ob["res_x"], ob["res_y"] = p["width"], p["height"]
    col.objects.link(ob)

missing = [n for n in RECEIVERS if n not in bpy.data.objects]
print("receivers", len(RECEIVERS), "missing", missing, flush=True)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "refl.blend"), copy=True, relative_remap=True)

# minus reflections: nothing is visible to glossy rays
n = 0
for o in scene.objects:
    if hasattr(o, "visible_glossy"):
        o.visible_glossy = False
        n += 1
w = scene.world
wv = getattr(w, "cycles_visibility", None)
if wv is not None and hasattr(wv, "glossy"):
    wv.glossy = False
elif hasattr(w, "visible_glossy"):
    w.visible_glossy = False
print("glossy-invisible objects:", n, "world:", getattr(wv, "glossy", None), getattr(w, "visible_glossy", None), flush=True)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "norefl.blend"), copy=True, relative_remap=True)

# masks
mat = bpy.data.materials.new("VAL_MASK")
mat.use_nodes = True
nt = mat.node_tree
for nd in list(nt.nodes):
    nt.nodes.remove(nd)
info = nt.nodes.new("ShaderNodeObjectInfo")
em = nt.nodes.new("ShaderNodeEmission")
outn = nt.nodes.new("ShaderNodeOutputMaterial")
nt.links.new(info.outputs["Color"], em.inputs["Color"])
nt.links.new(em.outputs["Emission"], outn.inputs["Surface"])
scene.view_layers[0].material_override = mat
idx = {}
for o in scene.objects:
    if o.type == "LIGHT":
        o.hide_render = True
    if o.type in {"MESH", "CURVE", "FONT", "SURFACE", "META"}:
        if o.name in RECEIVERS:
            i = RECEIVERS.index(o.name) + 1
            idx[o.name] = i
            o.color = (i / 64.0, 1.0, 0.0, 1.0)
        else:
            o.color = (0.0, 0.5, 0.0, 1.0)
bg = next((nd for nd in w.node_tree.nodes if nd.type == "BACKGROUND"), None)
if bg:
    bg.inputs["Strength"].default_value = 0.0
scene.cycles.samples = 4
scene.cycles.use_denoising = False
scene.cycles.filter_width = 0.01
scene.view_settings.view_transform = "Standard"
scene.view_settings.look = "None"
scene.view_settings.exposure = 0
scene.view_settings.gamma = 1
scene.render.use_compositing = False
scene.render.image_settings.file_format = "OPEN_EXR"
scene.render.image_settings.color_depth = "32"
json.dump({"receivers": idx}, open(out / "mask-index.json", "w"), indent=1)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "mask.blend"), copy=True, relative_remap=True)
print("PREP DONE", flush=True)
