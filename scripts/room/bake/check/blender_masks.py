"""Render the receiver masks (mask.blend) for every pose in poses.json: EXR, R = receiver index / 64,
G = 1 receiver / 0.5 other mesh / 0 nothing."""
import json, sys
from pathlib import Path
import bpy
out = Path(sys.argv[sys.argv.index("--") + 1])
bpy.ops.wm.open_mainfile(filepath=str(out / "mask.blend"))
scene = bpy.context.scene
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices:
    d.use = d.type == "METAL"
print("devices", [(d.name, d.use) for d in prefs.devices], flush=True)
scene.cycles.device = "GPU"
(out / "masks").mkdir(exist_ok=True)
for name in json.load(open(out / "poses.json")):
    cam = bpy.data.objects[f"CAM_{name}"]
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = cam["res_x"], cam["res_y"]
    scene.render.resolution_percentage = 100
    scene.render.filepath = str(out / "masks" / f"{name}.exr")
    bpy.ops.render.render(write_still=True)
    print("MASK", name, flush=True)
