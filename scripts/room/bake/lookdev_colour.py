"""Light colours for the baked room's look-dev, shared by build_scene.py and render_lookdev.py.

Every light (and the emissive mesh that goes with it) carries its colour as data:
  ["kelvin"] = 4000            a blackbody colour (Blender's own blackbody), or
  ["rgb"] = [0.82, 0.94, 1.0]  a colour taken from the site's code,
  ["tint"] = [0.94, 1, 0.985]  optional, multiplied on top (the tubes' slight fluorescent green),
plus ["base_power"] (lights, watts) or ["base_strength"] (materials) at luminance 1.

Kelvin colours are expressed relative to the camera's white point (scene["white_point_k"]). The
white point sits at the tubes (4,000 K, the plan's tube colour), so the tubes read as a plain,
slightly green fluorescent white and every practical reads by its own temperature against them:
the 2,700 K pendant amber, the 2,000 K sodium lamp orange, the CRT's ~9,300 K phosphor cool
blue. The balance is in the light colours themselves, not in the view transform, so whatever is
approved is exactly what gets baked into the lightmaps (the site has no white balance of its
own). The site's RGB colours (LED strips, the screen still's tint) are display colours already
and are left alone.

Emitters can show a different strength to the camera (and in reflections) than they light the
room with: a material with ["camera_strength"] gets its emission from two Value nodes,
"emit_light" (diffuse rays: what the bake sees) and "emit_camera" (camera and glossy rays). The
wall screen uses it so its picture lights the room like a 300-nit panel without blowing out on
screen; the tubes and the pendant so they don't clip to one white slab.
"""

import bpy

TUBE_CODE_RGB = (0.82, 0.94, 1.0)
# A cool-white fluorescent's green spike, relative to the 4,000 K blackbody (plan: "about 4,000 K")
TUBE_TINT = (0.9, 1.0, 0.975)


def lum(rgb):
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def colour_and_gain(rgb):
    """Luminance-1 colour folded to max channel 1, and the gain that restores its luminance"""
    l = lum(rgb)
    c = [x / l for x in rgb]
    m = max(c)
    return tuple(x / m for x in c), m


def kelvin_rgb(kelvin):
    """Blender's blackbody colour at luminance 1"""
    probe = bpy.data.lights.new("_kelvin_probe", "POINT")
    probe.use_temperature = True
    probe.temperature = float(kelvin)
    rgb = tuple(probe.temperature_color)
    bpy.data.lights.remove(probe)
    return rgb


def resolve(item, white_point_k):
    """The linear RGB (luminance 1) of an object/material's colour data"""
    c = None
    if "kelvin" in item.keys():
        c = kelvin_rgb(item["kelvin"])
        if white_point_k:
            w = kelvin_rgb(white_point_k)
            c = tuple(c[i] / w[i] for i in range(3))
    elif "rgb" in item.keys():
        c = tuple(item["rgb"])
    if c is not None and "tint" in item.keys():
        t = tuple(item["tint"])
        c = tuple(c[i] * t[i] for i in range(3))
        l = lum(c)
        c = tuple(x / l for x in c)
    return c


def tube_choice(choice):
    """The tubes' colour data and a label for --tubes plan | code | <kelvin>"""
    if choice in (None, "", "plan"):
        return {"kelvin": 4000.0, "tint": TUBE_TINT}, "4000 K cool-white fluorescent (plan), slight green"
    if choice == "code":
        return {"rgb": TUBE_CODE_RGB}, "site TUBE_COLOR (0.82, 0.94, 1.0), about 7350 K"
    return {"kelvin": float(choice)}, f"{float(choice):.0f} K"


def set_tubes(scene, choice):
    data, label = tube_choice(choice)
    targets = [o for o in scene.objects if o.get("kind") == "tube"] + [m for m in bpy.data.materials if m.get("kind") == "tube"]
    for item in targets:
        for key in ("kelvin", "rgb", "tint"):
            if key in item.keys():
                del item[key]
        for key, value in data.items():
            item[key] = value
    scene["tube_variant"] = choice or "plan"
    scene["tube_label"] = label
    return label


def _emission_nodes(mat):
    nodes = mat.node_tree.nodes
    return nodes.get("emit_light"), nodes.get("emit_camera")


def apply(scene):
    """Re-colour every light and emissive material from its data and the scene's white point.
    scene["light_gain"] scales everything that lights the room (lights and the emitters' "light"
    strength, not what the camera sees of an emitter): the bake's overall level at exposure 0"""
    wp = scene.get("white_point_k") or None
    light_gain = scene.get("light_gain", 1.0)
    for obj in scene.objects:
        if obj.type != "LIGHT" or "base_power" not in obj.keys():
            continue
        rgb = resolve(obj, wp)
        if rgb is None:
            continue
        colour, gain = colour_and_gain(rgb)
        obj.data.use_temperature = False
        obj.data.color = colour
        obj.data.energy = obj["base_power"] * gain * obj.get("power_scale", 1.0) * light_gain
    for mat in bpy.data.materials:
        if "base_strength" not in mat.keys() or mat.node_tree is None:
            continue
        b = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if b is None:
            continue
        rgb = resolve(mat, wp)
        gain = 1.0
        if rgb is not None:
            colour, gain = colour_and_gain(rgb)
            b.inputs["Emission Color"].default_value = (*colour, 1.0)
            if not mat.get("keep_base_colour"):
                b.inputs["Base Color"].default_value = (*colour, 1.0)
        scale = mat.get("power_scale", 1.0)
        light_node, camera_node = _emission_nodes(mat)
        if light_node is not None:
            light_node.outputs[0].default_value = mat["base_strength"] * gain * scale * light_gain
            camera_node.outputs[0].default_value = mat.get("camera_strength", mat["base_strength"]) * gain * scale
        elif mat.node_tree.nodes.get("emit_plain") is not None:
            mat.node_tree.nodes["emit_plain"].outputs[0].default_value = mat["base_strength"] * gain * scale
        else:
            b.inputs["Emission Strength"].default_value = mat["base_strength"] * gain * scale
