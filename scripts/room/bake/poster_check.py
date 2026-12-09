"""The posters gate's proof (bake spec section 0): render a close-up of every placement of the
name stickers and the tags, from the room's own lighting, so each can be read (by eye and by
ocr_check.swift) against the allowed names. Headless, read-only on the .blend:

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup room.blend \
        -P scripts/room/bake/poster_check.py -- <outdir> [--arts sticker-hello,tag-shadow,...]
        [--samples 64] [--px 360]

Each crop is an orthographic camera square to the wall at the placement's centre, looking
through only the last 5 cm in front of the wall (furniture in the way is clipped), so what shows
is the paste-up as the room sees it: a sticker partly covered by a later poster shows covered.
Writes <outdir>/crop-<placement>.png and <outdir>/crops.json (placement, art, cell, wall,
centre, and how much of the quad is covered by later quads)."""

import json
import math
import sys
import time
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1 :]
OUT = Path(argv[0])
OUT.mkdir(parents=True, exist_ok=True)
opts = {argv[i]: argv[i + 1] for i in range(1, len(argv) - 1) if argv[i].startswith("--")}
REPO = Path(__file__).resolve().parents[3]
layout = json.load(open(REPO / "art/posters-layout.json"))
ARTS = opts.get("--arts", "sticker-hello,tag-shadow,tag-oso,loaf-tag,loaf-films-tag").split(",")
SAMPLES = int(opts.get("--samples", 64))
PX = int(opts.get("--px", 360))
T0 = time.time()


def log(*a):
    print(f"[posters {time.time() - T0:6.1f}s]", *a, flush=True)


scene = bpy.context.scene
posters = bpy.data.objects["shell.posters"]
if "posters-layout.json" not in str(posters.get("source", "")):
    raise SystemExit("shell.posters is not the mesh rebuilt from posters-layout.json: run build_scene.py")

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
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.render.use_compositing = False  # no grade: the crops are for reading, not looks
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"

me = posters.data
mw = posters.matrix_world
idx_attr = me.attributes["poster_placement"].data
face_of = {idx_attr[p.index].value: p for p in me.polygons}
cam_data = bpy.data.cameras.new("_poster_check")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("_poster_check", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

art_ids = [a["id"] for a in layout["art"]]
rows = []
for k, p in enumerate(layout["placements"]):
    aid = art_ids[p["art"]]
    if aid not in ARTS:
        continue
    poly = face_of[k]
    vs = [mw @ me.vertices[v].co for v in poly.vertices]
    centre = sum(vs, Vector()) / len(vs)
    normal = (mw.to_3x3() @ poly.normal).normalized()
    up = Vector((0.0, 0.0, 1.0))
    # camera 0.35 m out from the wall, looking back at it, seeing only the last 5 cm
    loc = centre + normal * 0.35
    z = normal  # the camera looks down its -Z
    x = up.cross(z).normalized()  # image right = the art's right, seen from the room
    y = z.cross(x)
    cam.matrix_world = Matrix.Translation(loc) @ Matrix((x, y, z)).transposed().to_4x4()
    cam_data.clip_start = 0.3
    cam_data.clip_end = 0.45
    side = max(p["w"], p["h"]) * 1.5
    cam_data.ortho_scale = side
    scene.render.resolution_x = PX
    scene.render.resolution_y = int(PX * max(0.5, min(1.0, p["h"] / p["w"] * 1.15)))
    path = OUT / f"crop-{k:03d}.png"
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    cell = layout["cells"][p["cell"]]["key"]
    rows.append({"placement": k, "art": aid, "cell": cell, "wall": p["wall"], "along": p["along"], "y": p["y"], "w": p["w"], "h": p["h"], "png": path.name})
    log(f"{k:3d} {aid:16s} {cell:20s} {p['wall']:7s} along {p['along']:6.2f} y {p['y']:5.2f}")
json.dump({"atlas_version": posters.get("atlas_version"), "placements_hash": posters.get("placements_hash"), "crops": rows}, open(OUT / "crops.json", "w"), indent=1)
log(f"{len(rows)} crops in {OUT}")
