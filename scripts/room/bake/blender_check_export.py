"""Open the room export in Blender (headless) and check it against the live room.

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup \
        -P scripts/room/bake/blender_check_export.py -- \
        --glb local-assets/room/blender/export/room-export.glb \
        --spec local-assets/room/blender/export/room-spec.json \
        --render /tmp/blender-overview.png [--objects /tmp/objects.json] [--camera desktopOverview] [--engine WORKBENCH]

Imports the GLB into an empty scene, prints every object with its world bounds (Blender Z-up),
checks the colour attributes the importer made, builds the camera from the spec (sensor fit
VERTICAL: three.js FOV is vertical) and renders one still for the framing check. Nothing is
saved unless --save is given.
"""
import argparse
import json
import math
import sys

import bpy
from mathutils import Quaternion, Vector

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--glb", required=True)
ap.add_argument("--spec", required=True)
ap.add_argument("--render", required=True)
ap.add_argument("--objects")
ap.add_argument("--camera", default="desktopOverview", help="a key of spec.cameras; stations.<id> for a station")
ap.add_argument("--engine", default="WORKBENCH")
ap.add_argument("--save")
args = ap.parse_args(argv)


def enable_metal():
    """Cycles on the Apple GPU (harmless for Workbench/EEVEE; logged so the run shows it)"""
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for device in prefs.devices:
            device.use = device.type == "METAL"
        print("cycles devices:", [(d.name, d.type, d.use) for d in prefs.devices])
    except Exception as error:  # noqa: BLE001
        print("cycles devices: unavailable", error)


# An empty scene
for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj, do_unlink=True)
for block in (bpy.data.meshes, bpy.data.materials, bpy.data.cameras, bpy.data.lights, bpy.data.images):
    for item in list(block):
        if item.users == 0:
            block.remove(item)

spec = json.load(open(args.spec))
bpy.ops.import_scene.gltf(filepath=args.glb)
scene = bpy.context.scene
deps = bpy.context.evaluated_depsgraph_get()

rows = []
total_tris = 0
for obj in sorted(scene.objects, key=lambda o: o.name):
    if obj.type != "MESH":
        rows.append({"name": obj.name, "type": obj.type})
        continue
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    lo = [min(c[i] for c in corners) for i in range(3)]
    hi = [max(c[i] for c in corners) for i in range(3)]
    mesh = obj.data
    tris = sum(len(p.vertices) - 2 for p in mesh.polygons)
    total_tris += tris
    mats = [s.material.name for s in obj.material_slots if s.material]
    uses_colour_node = False
    for s in obj.material_slots:
        if s.material and s.material.node_tree:
            uses_colour_node |= any(n.type in ("VERTEX_COLOR", "ATTRIBUTE") for n in s.material.node_tree.nodes)
    rows.append(
        {
            "name": obj.name,
            "type": "MESH",
            "parent": obj.parent.name if obj.parent else None,
            "min": [round(x, 3) for x in lo],
            "max": [round(x, 3) for x in hi],
            "tris": tris,
            "materials": mats,
            "colorAttributes": [a.name for a in mesh.color_attributes],
            "materialUsesColorAttribute": uses_colour_node,
            "uvLayers": [u.name for u in mesh.uv_layers],
        }
    )
print(f"OBJECTS {len(rows)} (meshes {sum(1 for r in rows if r['type'] == 'MESH')}), triangles {total_tris}")
for r in rows:
    if r["type"] == "MESH":
        print(f"  {r['name']:44} min {r['min']} max {r['max']} tris {r['tris']} col {','.join(r['colorAttributes']) or '-'}{' (used)' if r['materialUsesColorAttribute'] else ''}")
    else:
        print(f"  {r['name']:44} {r['type']}")
if args.objects:
    json.dump({"triangles": total_tris, "objects": rows}, open(args.objects, "w"), indent=1)

# The camera from the spec
c = spec["cameras"]
for key in args.camera.split("."):  # e.g. desktopOverview, phoneOverview, stations.table
    c = c[key]
cam_data = bpy.data.cameras.new(f"cam.{args.camera}")
cam_data.sensor_fit = "VERTICAL"
cam_data.sensor_height = 24
cam_data.angle_y = c["blender"]["angle_y_rad"]
cam_data.clip_start = c["clip"]["start"]
cam_data.clip_end = c["clip"]["end"]
cam = bpy.data.objects.new(f"cam.{args.camera}", cam_data)
scene.collection.objects.link(cam)
cam.location = Vector(c["zUp"]["location"])
cam.rotation_mode = "QUATERNION"
cam.rotation_quaternion = Quaternion(c["zUp"]["rotationQuaternionWXYZ"])
scene.camera = cam
scene.render.resolution_x, scene.render.resolution_y = c["resolution"]
scene.render.resolution_percentage = 100
forward = cam.rotation_quaternion @ Vector((0, 0, -1))
print(f"CAMERA {args.camera}: location {tuple(round(x, 4) for x in cam.location)} forward {tuple(round(x, 4) for x in forward)} angle_y {math.degrees(cam_data.angle_y):.4f} deg, {c['resolution']}")

def albedo_view():
    """Every material drawn as its own base colour (texture x vertex colour) plus its emission,
    alpha kept: an unlit 'albedo pass' for checking pictures, colours and cut-outs"""
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        nodes, links = mat.node_tree.nodes, mat.node_tree.links
        bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
        out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not bsdf or not out:
            continue
        emit = nodes.new("ShaderNodeEmission")
        base = bsdf.inputs["Base Color"]
        if base.is_linked:
            links.new(base.links[0].from_socket, emit.inputs["Color"])
        else:
            emit.inputs["Color"].default_value = base.default_value
        shader = emit.outputs["Emission"]
        glow = bsdf.inputs["Emission Color"]
        if glow.is_linked or tuple(glow.default_value)[:3] != (0.0, 0.0, 0.0):
            emit2 = nodes.new("ShaderNodeEmission")
            if glow.is_linked:
                links.new(glow.links[0].from_socket, emit2.inputs["Color"])
            else:
                emit2.inputs["Color"].default_value = glow.default_value
            emit2.inputs["Strength"].default_value = bsdf.inputs["Emission Strength"].default_value
            add = nodes.new("ShaderNodeAddShader")
            links.new(shader, add.inputs[0])
            links.new(emit2.outputs["Emission"], add.inputs[1])
            shader = add.outputs["Shader"]
        alpha = bsdf.inputs["Alpha"]
        if alpha.is_linked:
            mix = nodes.new("ShaderNodeMixShader")
            clear = nodes.new("ShaderNodeBsdfTransparent")
            links.new(alpha.links[0].from_socket, mix.inputs["Fac"])
            links.new(clear.outputs["BSDF"], mix.inputs[1])
            links.new(shader, mix.inputs[2])
            shader = mix.outputs["Shader"]
        links.new(shader, out.inputs["Surface"])


enable_metal()
if args.engine == "ALBEDO":
    albedo_view()
    for engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    scene.world = scene.world or bpy.data.worlds.new("World")
    scene.world.color = (0.004, 0.005, 0.0045)
else:
    scene.render.engine = "BLENDER_WORKBENCH" if args.engine == "WORKBENCH" else args.engine
if args.engine == "WORKBENCH":
    shading = scene.display.shading
    shading.light = "FLAT"
    shading.color_type = "TEXTURE"
    shading.show_backface_culling = False
    scene.display.render_aa = "8"
scene.view_settings.view_transform = "Standard"
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = args.render
bpy.ops.render.render(write_still=True)
print("RENDERED", args.render)
if args.save:
    bpy.ops.wm.save_as_mainfile(filepath=args.save)
