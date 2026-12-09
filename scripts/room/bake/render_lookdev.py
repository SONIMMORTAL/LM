"""Render the look-dev stills of the baked room on Cycles GPU (Metal), for the owner's sign-off (D2).

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup \
        -P scripts/room/bake/render_lookdev.py -- --version 3 \
        [--cameras desktop_overview,phone_overview,detail_screen_wall] [--samples 384] \
        [--tubes plan|code|<kelvin>] [--white-point <K>] [--tag <name>] [--percent 100] [--exposure <stops>] \
        [--standin] [--only-channel steady|1|2|3] [--view 'Khronos PBR Neutral'] [--no-neutral] \
        [--blend <room.blend>] [--out <dir>]

For each camera (CAM_<name> in room.blend) it writes, in local-assets/room/blender/lookdev/:
  <name>-v<N>[-<tag>].png          graded: the High tier (the compositor's split-tone over the site's
                                   Khronos PBR Neutral tone mapping)
  <name>-v<N>[-<tag>]-neutral.png  the same render without the grade: what Mid, Low and phones get
  regions-<name>.json              each station's box on screen (full size), for lookdev_measure.py
and appends a line per render to render-log.jsonl (time, samples, device, variant). Sizes:
desktop 1920 x 1200, phone 1170 x 2532, detail 1600 x 1000 (camera custom props res_x/res_y).

--tubes / --white-point change the light colours for this render only (the .blend is not saved;
see lookdev_colour.py for how colours are kept). --standin shows the arcade cabinet stand-in
(off in the scene: it bakes as its own layer). --only-channel renders one bake layer alone (the
others' lights and emitters off, no sky), e.g. 3 to show what the wall screen lights.
The first GPU render compiles Metal kernels (about 2 minutes, once per Blender version).
"""

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import lookdev_colour  # noqa: E402

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
BLENDER_DIR = REPO / "local-assets/room/blender"

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser(prog="render_lookdev.py")
ap.add_argument("--blend", default=str(BLENDER_DIR / "room.blend"))
ap.add_argument("--out", default=str(BLENDER_DIR / "lookdev"))
ap.add_argument("--cameras", default="desktop_overview,phone_overview,detail_screen_wall")
ap.add_argument("--version", type=int, help="v<N> in the file names (default: the next free one)")
ap.add_argument("--samples", type=int, default=384)
ap.add_argument("--tubes", help="plan (4000 K), code (site TUBE_COLOR) or a Kelvin value; default: as built")
ap.add_argument("--white-point", type=float, help="camera white point in K for the Kelvin lights (0: none, D65); default: as built")
ap.add_argument("--tag", default="", help="extra name part, e.g. tubes-code")
ap.add_argument("--percent", type=int, default=100)
ap.add_argument("--exposure", type=float)
ap.add_argument("--view", default="", help="view transform override (default: as built, Khronos PBR Neutral)")
ap.add_argument("--standin", action="store_true", help="show the arcade cabinet stand-in")
ap.add_argument("--only-channel", default="", help="steady, 1, 2 or 3: render that bake layer alone")
ap.add_argument("--no-neutral", action="store_true")
ap.add_argument("--cpu", action="store_true", help="render on the CPU (debugging only)")
args = ap.parse_args(argv)

bpy.ops.wm.open_mainfile(filepath=args.blend)
scene = bpy.context.scene
out_dir = Path(args.out)
out_dir.mkdir(parents=True, exist_ok=True)


def enable_metal():
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for device in prefs.devices:
        device.use = device.type == "METAL"
    used = [d.name for d in prefs.devices if d.use]
    print("cycles devices:", [(d.name, d.type, d.use) for d in prefs.devices], flush=True)
    if not used:
        raise SystemExit("no Metal GPU found: refusing to fall back to the CPU silently")
    scene.cycles.device = "GPU"
    return used


def neutral_output(path_stem):
    """A File Output node beside the grade, writing the ungraded render"""
    tree = scene.compositing_node_group
    rl = next(n for n in tree.nodes if n.bl_idname == "CompositorNodeRLayers")
    old = tree.nodes.get("neutral-out")
    if old:
        tree.nodes.remove(old)
    fo = tree.nodes.new("CompositorNodeOutputFile")
    fo.name = "neutral-out"
    tmp = out_dir / "_neutral_tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir()
    fo.directory = str(tmp) + "/"
    fo.file_name = path_stem
    fo.format.media_type = "IMAGE"
    fo.format.file_format = "PNG"
    fo.format.color_depth = "8"
    item = fo.file_output_items.new("RGBA", "neutral")
    item.save_as_render = True
    tree.links.new(rl.outputs["Image"], fo.inputs[0])
    return tmp


def next_version(name):
    n = 1
    while any(out_dir.glob(f"{name}-v{n}.png")) or any(out_dir.glob(f"{name}-v{n}-*.png")):
        n += 1
    return n


def only_channel(channel):
    """Leave one bake layer lit: every other light hidden, every other emitter dark, no sky"""
    keep = str(channel)
    for obj in scene.objects:
        if obj.type == "LIGHT" and obj.get("channel") is not None and str(obj.get("channel")) != keep:
            obj.hide_render = True
    channel_of = {}
    for obj in scene.objects:
        if obj.type == "MESH" and obj.get("channel") is not None:
            for m in obj.data.materials:
                if m:
                    channel_of.setdefault(m.name, set()).add(str(obj["channel"]))
    for mat in bpy.data.materials:
        if "base_strength" in mat.keys():
            mat["power_scale"] = 1.0 if keep in channel_of.get(mat.name, {"steady"}) else 0.0
    bg = next((n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg:
        bg.inputs["Strength"].default_value = 0.0


STATIONS = {
    # what each box covers (objects' world bounds projected), for lookdev_measure.py
    "new-release display": ["newrelease.stand", "newrelease.covers"],
    "pegboard": ["accessory.pegboard"],
    "tv-dvd corner": ["crt.set-and-stand", "dvd.tower-body"],
    "dvd tower": ["dvd.tower-body"],
    "couch": ["shell.couch.camo"],
    "counter camo": ["shell.counter.camo"],
    "wall screen": ["wallscreen.picture"],
    "stereo": ["shell.stereo-cabinet.matte", "stereo.satin"],
}


def regions(cam, res):
    deps = bpy.context.evaluated_depsgraph_get()
    out = {}
    for label, names in STATIONS.items():
        xs, ys = [], []
        for name in names:
            obj = bpy.data.objects.get(name)
            if not obj or obj.type != "MESH":
                continue
            ev = obj.evaluated_get(deps)
            for corner in ev.bound_box:
                p = world_to_camera_view(scene, cam, obj.matrix_world @ Vector(corner))
                if p.z <= 0:
                    continue
                xs.append(p.x * res[0])
                ys.append((1 - p.y) * res[1])
        if xs:
            x0, x1 = max(0, min(xs)), min(res[0], max(xs))
            y0, y1 = max(0, min(ys)), min(res[1], max(ys))
            if x1 - x0 > 4 and y1 - y0 > 4:
                out[label] = [round(x0), round(y0), round(x1), round(y1)]
    return out


devices = ["CPU"] if args.cpu else enable_metal()
if args.cpu:
    scene.cycles.device = "CPU"
if args.white_point is not None:
    scene["white_point_k"] = args.white_point
if args.tubes:
    lookdev_colour.set_tubes(scene, args.tubes)
if args.only_channel:
    only_channel(args.only_channel)
lookdev_colour.apply(scene)
label = f'{scene.get("tube_label", "as built")}, white point {scene.get("white_point_k") or "none (D65)"}'
if args.exposure is not None:
    scene.view_settings.exposure = args.exposure
if args.view:
    scene.view_settings.view_transform = args.view
    scene.view_settings.look = "None"
standin = bpy.data.objects.get("reserved.arcade-cabinet-standin")
if standin:
    standin.hide_render = not args.standin
scene.cycles.samples = args.samples
scene.render.resolution_percentage = args.percent
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_depth = "8"
print(f"tubes: {label}; samples {args.samples}; exposure {scene.view_settings.exposure}; view {scene.view_settings.view_transform} / {scene.view_settings.look}; only channel {args.only_channel or 'all'}", flush=True)

log_path = out_dir / "render-log.jsonl"
for name in [c.strip() for c in args.cameras.split(",") if c.strip()]:
    cam = bpy.data.objects.get(f"CAM_{name}")
    if not cam:
        raise SystemExit(f"no camera CAM_{name} in {args.blend}")
    version = args.version or next_version(name)
    stem = f"{name}-v{version}" + (f"-{args.tag}" if args.tag else "")
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = cam["res_x"], cam["res_y"]
    (out_dir / f"regions-{name}.json").write_text(json.dumps({"size": [cam["res_x"], cam["res_y"]], "regions": regions(cam, (cam["res_x"], cam["res_y"]))}, indent=1))
    scene.render.filepath = str(out_dir / f"{stem}.png")
    tmp = None if args.no_neutral else neutral_output(stem)
    print(f"rendering {stem} at {cam['res_x'] * args.percent // 100} x {cam['res_y'] * args.percent // 100}", flush=True)
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    seconds = time.time() - t0
    if tmp is not None:
        made = sorted(tmp.glob("*.png"))
        if made:
            made[-1].replace(out_dir / f"{stem}-neutral.png")
        shutil.rmtree(tmp, ignore_errors=True)
    row = {
        "file": f"{stem}.png",
        "camera": cam.name,
        "seconds": round(seconds, 1),
        "samples": args.samples,
        "resolution": [cam["res_x"] * args.percent // 100, cam["res_y"] * args.percent // 100],
        "device": devices,
        "tubes": label,
        "exposure": scene.view_settings.exposure,
        "view": f"{scene.view_settings.view_transform} / {scene.view_settings.look}",
        "graded": "split-tone (scene['grade'])",
        "standin": bool(args.standin),
        "only_channel": args.only_channel or None,
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    with open(log_path, "a") as fh:
        fh.write(json.dumps(row) + "\n")
    print(f"RENDERED {stem}: {seconds:.1f} s", flush=True)
