"""The bake's light layers (bake spec section 2), shared by bake_lightmaps.py and bake_validate.py:
the rest layer (every light at rest gain, the wall screen as a uniform emitter tinted c3rest, the
night sky) and each light channel alone (1 the failing tube, 2 the pendant, 3 the wall screen in
white), plus the runtime constants c1, c2, c3rest (luminance-1 colours from lookdev_colour)."""

import sys

import bpy
import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ in the repo (lookdev_colour is imported below)

import lookdev_colour

LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)


def log(*parts):
    print("[layers]", *parts, flush=True)


class LayerRig:
    """Switches the scene between the rest layer and each light channel alone (spec section 2)"""

    def __init__(self, scene):
        self.scene = scene
        self.chan_of_mat = {}
        for o in scene.objects:
            if o.type == "MESH" and o.get("channel") is not None:
                for m in o.data.materials:
                    if m:
                        self.chan_of_mat.setdefault(m.name, set()).add(str(o["channel"]))
        self.bias = [o for o in scene.objects if o.type == "LIGHT" and o.name.startswith("L.wallscreen-bias")]
        self.bias_rgb = {o.name: tuple(o["rgb"]) for o in self.bias}
        bg = next(n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND")
        self.bg = bg
        self.sky = bg.inputs["Strength"].default_value
        wp = scene.get("white_point_k") or None
        # the runtime multiplies each layer's luminance by its light's colour at luminance 1
        def lum1(c):
            l = lookdev_colour.lum(c)
            return tuple(x / l for x in c)

        self.c1 = lum1(lookdev_colour.resolve(bpy.data.objects["L.tube-3-over-rack-failing"], wp))
        self.c2 = lum1(lookdev_colour.resolve(bpy.data.objects["L.pendant-bulb"], wp))
        tint = self.bias_rgb[self.bias[0].name]
        lt = lookdev_colour.lum(tint)
        self.c3rest = tuple(x / lt for x in tint)
        # the wall screen's picture as a uniform emitter: the still's mean linear luminance
        self.screen_mat = bpy.data.objects["wallscreen.picture"].active_material
        b = next(n for n in self.screen_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        self.screen_bsdf = b
        tex = b.inputs["Emission Color"].links[0].from_node
        img = tex.image
        px = np.empty(img.size[0] * img.size[1] * img.channels, np.float32)
        img.pixels.foreach_get(px)  # byte images come back as stored (sRGB-encoded)
        px = px.reshape(-1, img.channels)[:, :3]
        if not img.is_float and img.colorspace_settings.name == "sRGB":
            px = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
        self.screen_lum = float((px @ LUMA).mean())
        self.screen_mean_rgb = [float(x) for x in px.mean(0)]
        self.screen_link = (tex.outputs["Color"], b.inputs["Emission Color"])
        nt = self.screen_mat.node_tree
        nt.links.remove(b.inputs["Emission Color"].links[0])
        log(f"wall screen still: mean linear luminance {self.screen_lum:.4f} (spec 0.0732), mean rgb {[round(x, 4) for x in self.screen_mean_rgb]}; c3rest {[round(x, 4) for x in self.c3rest]}")

    def set(self, layer):
        chan = {"rest": None, "L1": "1", "L2": "2", "L3": "3"}[layer]
        sc = self.scene
        for o in sc.objects:
            if o.type == "LIGHT" and o.get("channel") is not None:
                o.hide_render = chan is not None and str(o["channel"]) != chan
        for m in bpy.data.materials:
            if "base_strength" in m.keys():
                ch = self.chan_of_mat.get(m.name, {"steady"})
                m["power_scale"] = 1.0 if (chan is None or chan in ch) else 0.0
        for o in self.bias:
            o["rgb"] = (1.0, 1.0, 1.0) if layer == "L3" else self.bias_rgb[o.name]
        l = self.screen_lum
        col = (l, l, l) if layer == "L3" else tuple(l * c for c in self.c3rest)
        self.screen_bsdf.inputs["Emission Color"].default_value = (*col, 1.0)
        self.bg.inputs["Strength"].default_value = self.sky if layer == "rest" else 0.0
        lookdev_colour.apply(sc)
        on = [o.name for o in sc.objects if o.type == "LIGHT" and not o.hide_render]
        emit = sorted(m.name for m in bpy.data.materials if "base_strength" in m.keys() and m.get("power_scale", 1.0) > 0)
        return on, emit

    def scale_channel(self, chan, gain):
        """Multiply one channel's lights and emitters (on top of set()), e.g. the failing tube at 0.38"""
        for o in self.scene.objects:
            if o.type == "LIGHT" and str(o.get("channel")) == chan:
                o.data.energy *= gain
        for m in bpy.data.materials:
            if "base_strength" in m.keys() and chan in self.chan_of_mat.get(m.name, set()):
                m["power_scale"] = m.get("power_scale", 1.0) * gain
        # re-apply emitters only (lights were scaled in place)
        energies = {o.name: o.data.energy for o in self.scene.objects if o.type == "LIGHT"}
        lookdev_colour.apply(self.scene)
        for o in self.scene.objects:
            if o.type == "LIGHT" and str(o.get("channel")) == chan:
                o.data.energy = energies[o.name]

    def tint_screen(self, rgb_lum1):
        """The wall screen (picture and bias strip) in another colour, at luminance-normalised level:
        rgb_lum1 has luminance = the level (1 = rest brightness)"""
        for o in self.bias:
            o["rgb"] = tuple(rgb_lum1)
        lvl = lookdev_colour.lum(rgb_lum1)
        energies = {}
        lookdev_colour.apply(self.scene)
        for o in self.bias:
            o.data.energy *= lvl  # apply() normalises the colour to luminance 1
        l = self.screen_lum
        self.screen_bsdf.inputs["Emission Color"].default_value = (*(l * c for c in rgb_lum1), 1.0)
