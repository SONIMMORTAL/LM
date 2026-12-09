"""Build the look-dev scene for the baked room (plan phase 2, first stage; approval gate D2).

Rebuilds local-assets/room/blender/room.blend from the exporter's GLB and spec every time, with
no hand edits, so the scene can be rebuilt at any moment:

    "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup \
        -P scripts/room/bake/build_scene.py -- [--tubes plan|code|<kelvin>] [--out path.blend]

Inputs (defaults are relative to the repo; every one can be overridden):
  --glb      local-assets/room/blender/export/room-export.glb   (export-room.mjs + tidy-glb.mjs)
  --spec     local-assets/room/blender/export/room-spec.json    (write-spec.mts)
  --layout   art/posters-layout.json                            (the posters mesh: placements, cells, finish)
  --textures local-assets/room/blender/textures                 (Poly Haven CC0, 2K)
  --camo     public/brand/tiger-camo-tile.webp                  (the brand's own camo tile)
  --screen-still local-assets/room/blender/screen/stereo-screen-still-clean.png
             (the wall screen's still with the carousel chevron retouched out:
             retouch_screen_still.py; falls back to the still packed in the GLB)
Output: --out local-assets/room/blender/room.blend (compressed; textures stay external, relative)

What it does
  1. Imports the GLB (furniture, props, screens, as exported) into "room_export". The
     exported walls, floor, ceiling, facade, reveals, sidewalk and camo-band planes go to the
     excluded "export_replaced" collection (kept only for reference).
  2. Rebuilds the shell from the spec at exact size: floor and ceiling slabs, back/left/right
     walls (0.25 m), the front wall + facade with the shutter opening cut through it (8 mm bevels
     on its reveals), and a sidewalk of bevelled 1.5 m flags that runs under the front wall to the
     floor's edge (so the ground stays whole when the site cuts the front wall away). UVMap is in
     metres (tiling textures); LightUV is a Smart UV Project of the faces a camera can see
     (hidden faces collapsed), ready for the bake.
  3. Materials: concrete_floor_worn_001 floor (sealed, wear along the walking lanes, saw-cut
     joints on a 2 m grid shifted 1 m off the centre line), painted_brick walls at the site's
     brick scale (22.5 cm bricks, 7.5 cm courses) repainted the room's colours (dark wainscot,
     full camo band 1.02-1.2 m, cream upper under the site's 24% camo wash), all over the
     brick's relief; plywood pallets, counter top; the brand camo on the couch box-projected at
     its site scale over bevelled cushions with a woven-fabric sheen; rusty_painted_metal pipes,
     shutter and rack; dirty_carpet rug; kraft cardboard boxes; posters as paper that follows
     the brick. The posters mesh itself is rebuilt from art/posters-layout.json (one quad per
     placement, UVs from its cell) on the atlas in public/room/posters/ (its version checked
     against the layout), never taken from the export: the exported one carries an older atlas.
     It is tagged with the placements' hash, which the lightmap bake checks. The DVD tower's unmarked case spines are rebuilt from the live shader (the
     export lost them). Anything sold keeps its exported picture untouched. Every other albedo
     is floored at 0.03 linear (the site's near-blacks soak up bounce light that real
     materials don't).
  4. Lights from the spec (collections per bake channel): 5 twin-tube fixtures (area light down,
     a weaker one up into the joist bay, emissive tubes; tube 3 is channel 1), the 2,700 K
     pendant (channel 2), the wall screen (channel 3: its picture as an emitter plus a bias
     strip behind the panel), the CRT's cool spill, the pegboard LED frame and strips, a header
     strip on the new-release display, the rack LED bar, a 2,000 K sodium street lamp outside
     (a cut-off head pointing down, so only a wedge comes in under the shutter). World: a dark
     night sky, almost no ambient.
  5. Cameras: CAM_desktop_overview (16:10), CAM_phone_overview (390 x 844), both aimed from the
     spec's position and target with sensor fit VERTICAL (three.js FOV is vertical), and
     CAM_detail_screen_wall.
  6. Cycles GPU (Metal) defaults, OpenImageDenoise, the site's own view transform (Khronos PBR
     Neutral), and the High tier's grade as a compositor split-tone (teal into the shadows,
     warmth into the highlights only); render_lookdev.py writes the ungraded image (what Mid,
     Low and phones get) beside it.

The arcade cabinet stand-in is built but off for render (collection "reserved", hide_render):
it bakes as its own occlusion layer that stays off until the cabinet ships (phase 6), so the
room never shows a cabinet's shadow with no cabinet. render_lookdev.py --standin shows it.

Tube colour: --tubes plan (4,000 K cool-white fluorescent, the plan) is the default; --tubes
code uses the site's TUBE_COLOR (0.82, 0.94, 1.0, about 7,350 K); a number is a Kelvin value.
The camera white point is 4,000 K (at the tubes). render_lookdev.py can switch both at render
time without rebuilding.
"""

import argparse
import hashlib
import json
import math
import struct
import sys
import time
from pathlib import Path

import bmesh
import bpy

sys.dont_write_bytecode = True  # no __pycache__ in the repo (Blender ignores PYTHONDONTWRITEBYTECODE)
sys.path.insert(0, str(Path(__file__).resolve().parent))
import lookdev_colour  # noqa: E402  (shared with render_lookdev.py)
import numpy as np
from mathutils import Matrix, Quaternion, Vector, kdtree

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
BLENDER_DIR = REPO / "local-assets/room/blender"

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser(prog="build_scene.py")
ap.add_argument("--glb", default=str(BLENDER_DIR / "export/room-export.glb"))
ap.add_argument("--spec", default=str(BLENDER_DIR / "export/room-spec.json"))
ap.add_argument("--layout", default=str(REPO / "art/posters-layout.json"))
ap.add_argument("--textures", default=str(BLENDER_DIR / "textures"))
ap.add_argument("--camo", default=str(REPO / "public/brand/tiger-camo-tile.webp"))
ap.add_argument("--screen-still", default=str(BLENDER_DIR / "screen/stereo-screen-still-clean.png"))
ap.add_argument("--out", default=str(BLENDER_DIR / "room.blend"))
ap.add_argument("--tubes", default="plan", help="plan (4000 K cool-white), code (the site's TUBE_COLOR) or a Kelvin value")
ap.add_argument("--white-point", type=float, default=4000.0, help="camera white point in K for the Kelvin lights (0: none, i.e. D65); 4000: at the tubes, so they read white and the practicals warm")
ap.add_argument("--no-bias-light", action="store_true", help="leave out the wall screen's bias strip (the brick behind the screen then gets no halo)")
args = ap.parse_args(argv)

T0 = time.time()


def log(*parts):
    print(f"[build {time.time() - T0:6.1f}s]", *parts, flush=True)


SPEC = json.load(open(args.spec))
TEX = Path(args.textures)

# ── Numbers from the spec (Blender Z-up: x right, +y = back wall, -y = the shutter) ─────────
ROOM = SPEC["room"]
W, D, H = ROOM["size"]["width"], ROOM["size"]["depth"], ROOM["size"]["height"]
X0, X1 = -W / 2, W / 2  # -4.5, 4.5
Y0, Y1 = -D / 2, D / 2  # -3.5 (front, shutter), 3.5 (back)
T = ROOM["wallThickness"]  # 0.25
OPEN_HALF = ROOM["shutterOpening"]["width"] / 2  # 1.6
OPEN_TOP = ROOM["shutterOpening"]["top"]  # 2.6
FACADE_X = ROOM["outside"]["facade_yUp"]["x"]  # [-6, 6]
FACADE_TOP = ROOM["outside"]["facade_yUp"]["y"][1]  # 4
SIDEWALK_X = ROOM["outside"]["sidewalk_yUp"]["x"]  # [-6, 6]
SIDEWALK_FAR = -ROOM["outside"]["sidewalk_yUp"]["z"][1]  # -8
SLAB = 0.2  # floor and ceiling slab thickness (hidden; gives the walls something to sit on)
CEIL_SLAB = 0.25
BEVEL = 0.008  # plan 3.2 modelling rules: 5-10 mm on wall corners and edges

# Paint, from Shell.tsx (room-spec wallFinish)
DADO_TOP, BAND_TOP = 1.02, 1.2
COL_DADO = "#4f524b"
COL_UPPER = "#dedad1"
COL_FACADE = "#7d746c"
COL_CEILING = "#3d3c39"
CAMO_WASH = 0.24
# Real-world texture sizes (metres per repeat)
# painted_brick has 22 courses per repeat (FFT of the 2K map); at 1.65 m they are the site's 7.5 cm
# courses and ~22.5 cm bricks (Shell.tsx WALL_TILE 1.8 x 1.2 m = 8 bricks by 16 courses)
BRICK_TILE = 1.65
WALL_TILE = (1.8, 1.2)  # Shell.tsx WALL_TILE: the camo wash is stretched over this tile
CAMO_TILE = 0.9  # Shell.tsx CAMO_TILE: the full-strength band, its repeat starting at the band's foot
COUCH_CAMO_TILE = 0.95  # the couch's camo repeat on the site (Shell.tsx addCouch uvScale), now box-projected
CONCRETE_TILE = 2.4
JOINT_GRID = 2.0  # saw-cut joints on the site's 2 m grid ...
JOINT_OFFSET_X = 1.0  # ... shifted 1 m so no joint runs down the centre line (stereo, cable, screen)
PLYWOOD_TILE = 1.2
METAL_TILE = 0.9
CARPET_TILE = 0.8
ALBEDO_FLOOR = 0.03  # linear luminance: darker than almost any real material

# Light levels (Cycles watts / emission strengths), tuned in look-dev against the live room and
# the critiques: the tubes are pulled down so the practicals (screen, pendant, CRT, LEDs) carry
# the mood; the screen lights like a ~300-nit 55-inch panel (about 1/6 of a twin-tube fixture)
LEVELS = {
    "tube_area_w": 17.0,  # per fixture, facing down (spread 120 deg: the housing's cut-off)
    "tube_up_factor": 0.45,  # a weaker share up into the joist bay (bare tubes light the deck)
    "tube_mesh": 4.0,  # emission on the two tubes (lights the housing; what reflections see)
    "tube_mesh_camera": 1.4,  # what the camera sees: bright, but the two tubes stay two tubes
    "failing_factor": 0.34 / 0.42,  # the site bakes tube 3 dimmer
    "tube5_factor": 0.45,  # the tube just inside the shutter: dimmer, so the floor falls off to the threshold
    "pendant_w": 7.0,  # a bare ~60 W bulb: about half a twin-tube fixture's light, a local warm pool
    "pendant_mesh": 1.3,  # the bulb as the camera sees it (the point light does the lighting)
    "screen": 15.0,  # the still's emission as the room sees it (light channel 3)
    "screen_camera": 1.4,  # the picture as the camera sees it (the video's own brightness)
    "bias_w": 2.2,  # each of the bias strip's four runs behind the panel (channel 3)
    "crt": 0.9,  # the static as the camera sees it
    "crt_area_w": 12.0,  # its steady spill onto the stand, floor and corner
    "vfd": 1.6,
    "led_frame": 1.6,  # the pegboard's LED frame as seen (keeps its warm hue)
    "led_frame_light": 4.0,
    "led_top_area_w": 22.0,  # the frame's top channel, grazing down the board from 2 cm off it
    "led_shelf_area_w": 5.5,  # each under-shelf strip, onto the shelf below
    "header_mesh": 2.0,  # the new-release display's edge-lit header strip
    "header_area_w": 5.0,
    "rack_bar_mesh": 3.0,
    "rack_bar_area_w": 14.0,
    "sodium_w": 15.0,  # a cut-off street head pointing down
    "sodium_cone_deg": 90.0,
    "sky": (0.0026, 0.0040, 0.0072),
}
VIEW_EXPOSURE = 0.0  # Khronos PBR Neutral at exposure 0 = three.js NeutralToneMapping, toneMappingExposure 1
LIGHT_GAIN = 2.4  # every light's level together (lookdev_colour: scene["light_gain"]), so exposure stays 0
PENDANT_K = 2700  # plan 3.2: the warm pendant
SODIUM_K = 2000  # plan 3.2: the sodium street light
CRT_K = 9300  # a CRT's phosphor white: cool against the 4,000 K tubes


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_lin(h, alpha=1.0):
    h = h.lstrip("#")
    return tuple(srgb_to_linear(int(h[i : i + 2], 16) / 255) for i in (0, 2, 4)) + (alpha,)


def lum(rgb):
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


# ── Empty scene ──────────────────────────────────────────────────────────────────────────
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = "room"
scene.unit_settings.system = "METRIC"
scene.unit_settings.scale_length = 1.0
view_layer = bpy.context.view_layer


def new_collection(name, parent=None):
    col = bpy.data.collections.new(name)
    (parent or scene.collection).children.link(col)
    return col


def layer_collection(name, root=None):
    root = root or view_layer.layer_collection
    if root.name == name:
        return root
    for child in root.children:
        found = layer_collection(name, child)
        if found:
            return found
    return None


# ── 1. The export ───────────────────────────────────────────────────────────────────────
col_export = new_collection("room_export")
view_layer.active_layer_collection = layer_collection("room_export")
log("importing", args.glb)
bpy.ops.import_scene.gltf(filepath=args.glb)
OBJ = {o.name: o for o in bpy.data.objects}
log(f"imported {len(OBJ)} objects")

REPLACED = [
    "shell.floor",
    "shell.ceiling",
    "shell.sidewalk",
    "shell.wall-back",
    "shell.wall-left",
    "shell.wall-right",
    "shell.wall-front-inside",
    "shell.facade",
    "shell.opening-reveals",
    "shell.band-back.camo",
    "shell.band-left.camo",
    "shell.band-right.camo",
]
col_replaced = new_collection("export_replaced")
for name in REPLACED:
    o = OBJ.get(name)
    if not o:
        log("WARNING: missing exported", name)
        continue
    for c in list(o.users_collection):
        c.objects.unlink(o)
    col_replaced.objects.link(o)
    o.name = f"export.{name}"  # frees the name for the rebuilt piece
    o.data.name = f"export.{name}"
    o.hide_render = True
    o.hide_viewport = True
layer_collection("export_replaced").exclude = True

# ── Node helpers ─────────────────────────────────────────────────────────────────────────


def sock(node, ident, output=False):
    for s in node.outputs if output else node.inputs:
        if s.identifier == ident:
            return s
    for s in node.outputs if output else node.inputs:
        if s.name == ident:
            return s
    raise KeyError(f"{node.bl_idname} has no {'output' if output else 'input'} {ident}")


class Nodes:
    """A small builder over a material's node tree"""

    def __init__(self, mat, clear=True):
        self.mat = mat
        self.tree = mat.node_tree
        self.nodes = self.tree.nodes
        self.links = self.tree.links
        self.x = 0
        if clear:
            self.nodes.clear()

    def new(self, kind, **props):
        node = self.nodes.new(kind)
        node.location = (self.x, 0)
        self.x -= 40
        for key, value in props.items():
            setattr(node, key, value)
        return node

    def link(self, a, b):
        self.links.new(a, b)
        return b

    def val(self, v):
        node = self.new("ShaderNodeValue")
        node.outputs[0].default_value = v
        return node.outputs[0]

    def rgb(self, c):
        node = self.new("ShaderNodeRGB")
        node.outputs[0].default_value = c if len(c) == 4 else (*c, 1.0)
        return node.outputs[0]

    def math(self, op, a, b=None, clamp=False):
        node = self.new("ShaderNodeMath", operation=op, use_clamp=clamp)
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                node.inputs[i].default_value = v
            else:
                self.link(v, node.inputs[i])
        return node.outputs[0]

    def mix(self, fac, a, b, blend="MIX", clamp=False):
        node = self.new("ShaderNodeMix", data_type="RGBA", blend_type=blend, clamp_result=clamp)
        for ident, v in (("Factor_Float", fac), ("A_Color", a), ("B_Color", b)):
            s = sock(node, ident)
            if isinstance(v, (int, float)):
                s.default_value = v
            elif isinstance(v, tuple):
                s.default_value = v if len(v) == 4 else (*v, 1.0)
            else:
                self.link(v, s)
        return sock(node, "Result_Color", True)

    def map_range(self, v, a, b, c=0.0, d=1.0, clamp=True, interp="LINEAR"):
        node = self.new("ShaderNodeMapRange", interpolation_type=interp, clamp=clamp)
        self.link(v, node.inputs["Value"])
        node.inputs["From Min"].default_value = a
        node.inputs["From Max"].default_value = b
        node.inputs["To Min"].default_value = c
        node.inputs["To Max"].default_value = d
        return node.outputs["Result"]

    def image(self, path, vector=None, data=False, box=False, blend=0.2):
        node = self.new("ShaderNodeTexImage")
        node.image = load_image(path, data)
        node.interpolation = "Linear"
        if box:
            node.projection = "BOX"
            node.projection_blend = blend
        if vector is not None:
            self.link(vector, node.inputs["Vector"])
        return node

    def uv(self, name="UVMap"):
        return self.new("ShaderNodeUVMap", uv_map=name).outputs["UV"]

    def object_coords(self):
        return self.new("ShaderNodeTexCoord").outputs["Object"]

    def scale(self, vector, s, rotate_z=0.0):
        node = self.new("ShaderNodeMapping", vector_type="POINT")
        self.link(vector, node.inputs["Vector"])
        node.inputs["Scale"].default_value = (s, s, s)
        node.inputs["Rotation"].default_value = (0, 0, rotate_z)
        return node.outputs["Vector"]

    def scale_xy(self, vector, sx, sy, dx=0.0, dy=0.0):
        """(u + dx) / sx, (v + dy) / sy: a non-uniform repeat in metres"""
        node = self.new("ShaderNodeMapping", vector_type="POINT")
        self.link(vector, node.inputs["Vector"])
        node.inputs["Location"].default_value = (dx / sx, dy / sy, 0.0)
        node.inputs["Scale"].default_value = (1.0 / sx, 1.0 / sy, 1.0)
        return node.outputs["Vector"]

    def separate(self, colour):
        node = self.new("ShaderNodeSeparateColor")
        self.link(colour, node.inputs["Color"])
        return node.outputs["Red"], node.outputs["Green"], node.outputs["Blue"]

    def bw(self, colour):
        node = self.new("ShaderNodeRGBToBW")
        self.link(colour, node.inputs["Color"])
        return node.outputs["Val"]

    def xyz(self, vector):
        node = self.new("ShaderNodeSeparateXYZ")
        self.link(vector, node.inputs["Vector"])
        return node.outputs["X"], node.outputs["Y"], node.outputs["Z"]

    def combine(self, x, y, z=0.0):
        node = self.new("ShaderNodeCombineXYZ")
        for i, v in enumerate((x, y, z)):
            if isinstance(v, (int, float)):
                node.inputs[i].default_value = v
            else:
                self.link(v, node.inputs[i])
        return node.outputs["Vector"]

    def attribute(self, name, kind="GEOMETRY"):
        node = self.new("ShaderNodeAttribute", attribute_name=name, attribute_type=kind)
        return node

    def principled(self, **inputs):
        node = self.new("ShaderNodeBsdfPrincipled")
        for key, v in inputs.items():
            s = node.inputs[key]
            if isinstance(v, (int, float)):
                s.default_value = v
            elif isinstance(v, tuple):
                s.default_value = v if len(v) == 4 or s.type != "RGBA" else (*v, 1.0)
            else:
                self.link(v, s)
        return node

    def output(self, shader):
        out = self.new("ShaderNodeOutputMaterial", target="ALL")
        self.link(shader, out.inputs["Surface"])
        return out

    def normal_map(self, colour, strength=1.0, uv_name="UVMap"):
        node = self.new("ShaderNodeNormalMap", space="TANGENT", uv_map=uv_name)
        node.inputs["Strength"].default_value = strength
        self.link(colour, node.inputs["Color"])
        return node.outputs["Normal"]

    def bump(self, height, strength=1.0, distance=0.002, normal=None):
        node = self.new("ShaderNodeBump")
        node.inputs["Strength"].default_value = strength
        node.inputs["Distance"].default_value = distance
        self.link(height, node.inputs["Height"])
        if normal is not None:
            self.link(normal, node.inputs["Normal"])
        return node.outputs["Normal"]


_IMAGES = {}


def load_image(path, data=False):
    key = (str(path), data)
    if key not in _IMAGES:
        img = bpy.data.images.load(str(path), check_existing=True)
        if data:
            img.colorspace_settings.name = "Non-Color"
        _IMAGES[key] = img
    return _IMAGES[key]


def maps(name):
    base = TEX / name
    return {k: base / f"{name}_{k}_2k.jpg" for k in ("diff", "nor_gl", "arm", "disp")}


def new_material(name):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    return mat


def linear_luminance(path, stride=7):
    img = load_image(path)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(-1, 4)[::stride, :3]
    lin = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
    return lin @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def linear_mean_rgb(path, stride=11):
    img = load_image(path)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(-1, 4)[::stride, :3]
    lin = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
    return tuple(float(x) for x in lin.mean(axis=0))


def brick_face_luminance():
    """The 60th percentile of the brick map's linear luminance: what a clean brick face reads as,
    so the repaint keeps mortar and pits darker without dimming the paint"""
    return float(np.percentile(linear_luminance(maps("painted_brick")["diff"]), 60))


# ── 2. Materials for the rebuilt shell ─────────────────────────────────────────────────────


def painted_brick_material(name, zones, rough_upper=0.88):
    """Paint over painted_brick. zones: list of (z_top, kind) from the floor up; kind is a hex
    colour (washed with the site's 24% camo multiply) or 'camo' (the full camo band)."""
    mat = new_material(name)
    n = Nodes(mat)
    m = maps("painted_brick")
    uv = n.scale(n.uv(), 1 / BRICK_TILE)
    diff = n.image(m["diff"], uv)
    nor = n.image(m["nor_gl"], uv, data=True)
    arm = n.image(m["arm"], uv, data=True)
    ao, rough_map, _ = n.separate(arm.outputs["Color"])
    # The brick's shading only (its blue paint dropped): face ~1, mortar and pits darker
    shade = n.math("DIVIDE", n.bw(diff.outputs["Color"]), BRICK_FACE_LUM)
    shade = n.math("MINIMUM", shade, 1.25)
    shade = n.mix(0.85, (1, 1, 1, 1), n.combine(shade, shade, shade))
    ao_mul = n.mix(0.55, (1, 1, 1, 1), n.combine(ao, ao, ao))
    # As Shell.tsx paints it: the wash is the camo stretched over the 1.8 x 1.2 m wall tile; the
    # band repeats every 0.9 m from its own foot (1.02 m)
    camo_wash = n.image(args.camo, n.scale_xy(n.uv(), WALL_TILE[0], WALL_TILE[1]))
    camo = n.image(args.camo, n.scale_xy(n.uv(), CAMO_TILE, CAMO_TILE, 0.0, -DADO_TOP))
    wash = n.mix(CAMO_WASH, (1, 1, 1, 1), camo_wash.outputs["Color"])
    z = n.xyz(n.new("ShaderNodeNewGeometry").outputs["Position"])[2]
    # Build the paint from the top zone down: each lower zone replaces it below its top
    paint = None
    rough = None
    for z_top, kind, zone_rough in reversed(zones):
        colour = camo.outputs["Color"] if kind == "camo" else n.mix(1.0, hex_lin(kind), wash, "MULTIPLY")
        if paint is None:
            paint, rough = colour, n.val(zone_rough)
            continue
        below = n.math("LESS_THAN", z, z_top)
        paint = n.mix(below, paint, colour)
        rough = n.math("ADD", n.math("MULTIPLY", below, zone_rough), n.math("MULTIPLY", n.math("SUBTRACT", 1.0, below), rough))
    albedo = n.mix(1.0, n.mix(1.0, paint, shade, "MULTIPLY"), ao_mul, "MULTIPLY")
    roughness = n.math("ADD", n.math("MULTIPLY", rough, 0.75), n.math("MULTIPLY", rough_map, 0.25))
    bsdf = n.principled(**{"Base Color": albedo, "Roughness": roughness, "Normal": n.normal_map(nor.outputs["Color"], 1.0)})
    n.output(bsdf.outputs["BSDF"])
    return mat


def concrete_material(name, tint_hex, target_albedo, rough_lo, rough_hi, normal_strength=0.6, wear=False, joints=0.0):
    """concrete_floor_worn_001 at real scale, its mean brought to `target_albedo` in `tint_hex`"""
    mat = new_material(name)
    n = Nodes(mat)
    m = maps("concrete_floor_worn_001")
    uvm = n.uv()
    uv = n.scale(uvm, 1 / CONCRETE_TILE)
    diff = n.image(m["diff"], uv)
    nor = n.image(m["nor_gl"], uv, data=True)
    arm = n.image(m["arm"], uv, data=True)
    ao, rough_map, _ = n.separate(arm.outputs["Color"])
    # Slow variation across the slab (pours, sealer), so the 2.4 m repeat doesn't read
    noise = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
    noise.inputs["Scale"].default_value = 0.55
    noise.inputs["Detail"].default_value = 3.0
    n.link(uvm, noise.inputs["Vector"])
    slow = n.map_range(noise.outputs["Fac"], 0.3, 0.7, 0.9, 1.08)
    tint = hex_lin(tint_hex)
    gain = target_albedo / (CONCRETE_MEAN * lum(tint))
    albedo = n.mix(1.0, diff.outputs["Color"], tuple(min(10.0, c * gain) for c in tint[:3]), "MULTIPLY")
    albedo = n.mix(1.0, albedo, n.combine(slow, slow, slow), "MULTIPLY")
    albedo = n.mix(0.5, albedo, n.mix(1.0, albedo, n.combine(ao, ao, ao), "MULTIPLY"))
    roughness = n.map_range(rough_map, 0.0, 1.0, rough_lo, rough_hi)
    roughness = n.math("MULTIPLY", roughness, n.map_range(noise.outputs["Fac"], 0.3, 0.7, 1.12, 0.9))
    if wear:
        # Wear follows use: the lanes from the shutter to the counter, the crate, the couch, the
        # rack and the stereo are polished a little by feet and darker with ground-in grime,
        # with heel scuffs only where people walk
        w = n.attribute("wear").outputs["Fac"]
        scuff_noise = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
        scuff_noise.inputs["Scale"].default_value = 9.0
        scuff_noise.inputs["Detail"].default_value = 6.0
        scuff_noise.inputs["Roughness"].default_value = 0.65
        n.link(uvm, scuff_noise.inputs["Vector"])
        scuffs = n.math("MULTIPLY", n.map_range(scuff_noise.outputs["Fac"], 0.58, 0.7, 0.0, 1.0), w)
        darken = n.math("SUBTRACT", 1.0, n.math("ADD", n.math("MULTIPLY", w, 0.14), n.math("MULTIPLY", scuffs, 0.25)))
        albedo = n.mix(1.0, albedo, n.combine(darken, darken, darken), "MULTIPLY")
        roughness = n.math("MULTIPLY", roughness, n.math("SUBTRACT", 1.0, n.math("MULTIPLY", w, 0.3)))
    normal = n.normal_map(nor.outputs["Color"], normal_strength)
    if joints:
        # Saw-cut control joints on the slab, on the site's own 2 m grid (Shell.tsx CONCRETE_TILE),
        # shifted 1 m in x so no joint runs down the centre line of the stills
        ux, uy, _ = n.xyz(uvm)
        ux = n.math("ADD", ux, JOINT_OFFSET_X)

        def to_joint(v):
            f = n.math("FRACT", n.math("DIVIDE", v, joints))
            return n.math("MULTIPLY", n.math("MINIMUM", f, n.math("SUBTRACT", 1.0, f)), joints)

        d = n.math("MINIMUM", to_joint(ux), to_joint(uy))
        groove = n.map_range(d, 0.0055, 0.0025, 0.0, 1.0, interp="SMOOTHSTEP")
        dark = n.math("SUBTRACT", 1.0, n.math("MULTIPLY", groove, 0.5))
        albedo = n.mix(1.0, albedo, n.combine(dark, dark, dark), "MULTIPLY")
        roughness = n.math("ADD", roughness, n.math("MULTIPLY", groove, 0.25))
        normal = n.bump(n.math("SUBTRACT", 1.0, groove), 1.0, 0.003, normal)
    bsdf = n.principled(**{"Base Color": albedo, "Roughness": roughness, "Normal": normal})
    n.output(bsdf.outputs["BSDF"])
    return mat


# ── 2b. Geometry for the rebuilt shell ─────────────────────────────────────────────────────
col_shell = new_collection("shell_rebuilt")


def box_mesh(bm, mn, mx):
    """Append an axis-aligned box to a bmesh"""
    (x0, y0, z0), (x1, y1, z1) = mn, mx
    v = [bm.verts.new(p) for p in ((x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))]
    for f in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        bm.faces.new([v[i] for i in f])


def object_from_bmesh(name, bm, collection):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    collection.objects.link(obj)
    return obj


def apply_modifiers(obj):
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    evaluated = obj.evaluated_get(deps)
    mesh = bpy.data.meshes.new_from_object(evaluated, preserve_all_data_layers=True, depsgraph=deps)
    old = obj.data
    obj.modifiers.clear()
    obj.data = mesh
    old_name = old.name
    bpy.data.meshes.remove(old)
    mesh.name = old_name


def split(obj, planes):
    """Cut faces along axis planes (no shape change), e.g. where a wall meets the floor, so the
    part of a face inside the room is its own face. Only planes that pass through the inside of
    the mesh's bounds are used (a plane a face already lies on only makes slivers), and any
    degenerate faces left are dissolved."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    for axis, value in planes:
        lo = min(v.co[axis] for v in bm.verts)
        hi = max(v.co[axis] for v in bm.verts)
        if not (lo + 1e-4 < value < hi - 1e-4):
            continue
        normal = Vector([1.0 if i == axis else 0.0 for i in range(3)])
        co = Vector([value if i == axis else 0.0 for i in range(3)])
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=normal)
    clean_bmesh(bm)
    bm.to_mesh(obj.data)
    bm.free()


def clean_bmesh(bm):
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-6)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges[:])
    # zero-area faces that survive (collinear slivers) go too
    slivers = [f for f in bm.faces if f.calc_area() < 1e-9]
    if slivers:
        bmesh.ops.delete(bm, geom=slivers, context="FACES_ONLY")


def clean(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    clean_bmesh(bm)
    bm.to_mesh(obj.data)
    bm.free()


def zero_area_faces(obj):
    return sum(1 for p in obj.data.polygons if p.area < 1e-9)


ROOM_PLANES = [(0, X0), (0, X1), (1, Y0), (1, Y1), (2, 0.0), (2, H)]


def bevel(obj, width=BEVEL, segments=2):
    mod = obj.modifiers.new("bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(30)
    mod.miter_outer = "MITER_ARC"
    apply_modifiers(obj)
    clean(obj)


def metre_uvs(obj):
    """UVMap in metres from each face's dominant axis: floors (x, y); walls facing +-x (y, z);
    walls facing +-y (x, z). Posters use the same rule, so their brick relief lines up"""
    me = obj.data
    uv = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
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
    me.uv_layers.active = uv
    uv.active_render = True


def light_uvs(obj, visible):
    """LightUV: Smart UV Project of the faces a camera can see; hidden faces collapse to a point"""
    me = obj.data
    lu = me.uv_layers.get("LightUV") or me.uv_layers.new(name="LightUV")
    me.uv_layers.active = lu
    for o in list(bpy.context.selected_objects):
        o.select_set(False)
    view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(me)
    for f in bm.faces:
        f.select_set(bool(visible(f.calc_center_median(), f.normal)))
    bmesh.update_edit_mesh(me)
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.003, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    me = obj.data
    lu = me.uv_layers["LightUV"]  # re-fetched: leaving edit mode rebuilt the layers
    shown = 0
    for poly in me.polygons:
        if poly.select:
            shown += 1
            continue
        for li in poly.loop_indices:
            lu.data[li].uv = (0.0, 0.0)
    me.uv_layers.active = me.uv_layers["UVMap"]
    me.uv_layers["UVMap"].active_render = True
    obj.select_set(False)
    return shown


def tag(obj, **props):
    for k, v in props.items():
        obj[k] = v


log("building the shell")
BRICK_FACE_LUM = brick_face_luminance()
CONCRETE_MEAN = float(linear_luminance(maps("concrete_floor_worn_001")["diff"]).mean())
log(f"painted_brick face luminance (p60, linear) {BRICK_FACE_LUM:.4f}; concrete mean {CONCRETE_MEAN:.4f}")

mat_wall = painted_brick_material(
    "wall-interior",
    [(DADO_TOP, COL_DADO, 0.62), (BAND_TOP, "camo", 0.6), (99.0, COL_UPPER, 0.88)],
)
mat_wall_front = painted_brick_material("wall-interior-front", [(BAND_TOP, COL_DADO, 0.62), (99.0, COL_UPPER, 0.88)])
mat_facade = painted_brick_material("facade-brick", [(99.0, COL_FACADE, 0.9)])
mat_floor = concrete_material("floor-concrete", "#c4c4c0", 0.14, 0.32, 0.62, 0.55, wear=True, joints=JOINT_GRID)
mat_ceiling = concrete_material("ceiling-paint", COL_CEILING, lum(hex_lin(COL_CEILING)), 0.75, 0.95, 0.4)
mat_sidewalk = concrete_material("sidewalk-concrete", "#bdb8b0", 0.28, 0.7, 0.95, 0.8)

# Floor: a 10 cm grid (for the wear attribute) on a slab; the slab's sides and bottom are built
# face by face (not extruded) so the rebuild is the same, vertex for vertex, every time
bm = bmesh.new()
nx, ny = int(round(W / 0.1)), int(round(D / 0.1))
grid = [[bm.verts.new((X0 + W * i / nx, Y0 + D * j / ny, 0.0)) for i in range(nx + 1)] for j in range(ny + 1)]
for j in range(ny):
    for i in range(nx):
        bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
low = {key: bm.verts.new((x, y, -SLAB)) for key, (x, y) in {"a": (X0, Y0), "b": (X1, Y0), "c": (X1, Y1), "d": (X0, Y1)}.items()}
bm.faces.new((low["a"], low["d"], low["c"], low["b"]))  # bottom, facing down
bm.faces.new([grid[0][i] for i in range(nx + 1)] + [low["b"], low["a"]])  # front (-y)
bm.faces.new([grid[j][nx] for j in range(ny + 1)] + [low["c"], low["b"]])  # right (+x)
bm.faces.new([grid[ny][i] for i in range(nx, -1, -1)] + [low["d"], low["c"]])  # back (+y)
bm.faces.new([grid[j][0] for j in range(ny, -1, -1)] + [low["a"], low["d"]])  # left (-x)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
floor = object_from_bmesh("shell.floor", bm, col_shell)

# Wear along the walking lanes (Blender coords; the shutter is at y -3.5)
LANES = [
    # (points, weight): from the shutter to each place people go
    ([(0.0, -3.6), (-1.3, -2.55), (-3.3, -2.35)], 1.0),  # the counter
    ([(0.0, -3.6), (1.6, -2.4), (2.7, -1.15)], 0.85),  # the crate
    ([(0.0, -3.6), (-1.35, -1.9), (-2.05, -0.4), (-2.7, 1.4), (-3.2, 2.4)], 0.7),  # the rack
    ([(-2.05, -0.4), (-2.3, 2.1), (-2.55, 2.7)], 0.45),  # the pegboard: where people stand at it (y 2.4-2.8)
    ([(0.0, -3.6), (1.35, -2.1), (1.45, 0.5), (0.7, 2.3), (0.0, 2.45)], 0.55),  # round the couch to the stereo
    ([(1.45, 0.5), (2.35, 1.4), (2.55, 1.95)], 0.4),  # the TV and DVD tower: ~1.2 m in front of the CRT
    ([(-1.35, -1.9), (-1.2, -0.75)], 0.35),  # into the couch
    ([(1.35, -2.1), (1.2, -0.75)], 0.35),
]


def lane_wear(p):
    total = 0.0
    for pts, weight in LANES:
        best = 1e9
        for a, b in zip(pts, pts[1:]):
            ax, ay = a
            bx, by = b
            dx, dy = bx - ax, by - ay
            t = max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)))
            qx, qy = ax + t * dx - p[0], ay + t * dy - p[1]
            best = min(best, qx * qx + qy * qy)
        total += weight * math.exp(-best / (2 * 0.32**2))
    return min(1.0, total)


wear = floor.data.attributes.new("wear", "FLOAT", "POINT")
wear.data.foreach_set("value", [lane_wear(v.co) if v.co.z > -0.01 else 0.0 for v in floor.data.vertices])
floor.data.materials.append(mat_floor)

# Ceiling slab
bm = bmesh.new()
box_mesh(bm, (X0, Y0, H), (X1, Y1, H + CEIL_SLAB))
ceiling = object_from_bmesh("shell.ceiling", bm, col_shell)
ceiling.data.materials.append(mat_ceiling)

# Back, left and right walls: solid, from their inside faces outwards, floor slab to roof. Inside
# the room none of their edges show (every inside corner is where two pieces meet), so they are
# not bevelled: bevelling a wall's end where it butts the next wall only cut a groove into the
# corner
walls = {}
for name, mn, mx in (
    ("shell.wall-back", (X0 - T, Y1, -SLAB), (X1 + T, Y1 + T, H + CEIL_SLAB)),
    ("shell.wall-left", (X0 - T, Y0, -SLAB), (X0, Y1, H + CEIL_SLAB)),
    ("shell.wall-right", (X1, Y0, -SLAB), (X1 + T, Y1, H + CEIL_SLAB)),
):
    bm = bmesh.new()
    box_mesh(bm, mn, mx)
    wall = object_from_bmesh(name, bm, col_shell)
    split(wall, ROOM_PLANES)
    wall.data.materials.append(mat_wall)
    walls[name] = wall

# The front wall and facade: one 0.25 m slab, 12 m wide and 4 m tall, standing on the sidewalk
# (z 0), the opening cut through it to the ground. It is exactly what the site cuts away when the
# camera looks in from above the opening: the ground under it is the sidewalk's
bm = bmesh.new()
box_mesh(bm, (FACADE_X[0], Y0 - T, 0.0), (FACADE_X[1], Y0, FACADE_TOP))
front = object_from_bmesh("shell.wall-front", bm, col_shell)
bm = bmesh.new()
box_mesh(bm, (-OPEN_HALF, Y0 - T - 0.1, -0.1), (OPEN_HALF, Y0 + 0.1, OPEN_TOP))
cutter = object_from_bmesh("_opening_cutter", bm, col_shell)
mod = front.modifiers.new("opening", "BOOLEAN")
mod.operation = "DIFFERENCE"
mod.solver = "EXACT"
mod.object = cutter
apply_modifiers(front)
bpy.data.objects.remove(cutter, do_unlink=True)
split(front, ROOM_PLANES)
bevel(front)
front.data.materials.clear()  # the boolean leaves the cutter's empty slot behind
for m in (mat_wall_front, mat_facade):
    front.data.materials.append(m)
for poly in front.data.polygons:
    c, nrm = poly.center, poly.normal
    if nrm.y > 0.5 and abs(c.x) <= X1 + 0.01:
        poly.material_index = 0  # inside face, painted like the room
    else:
        poly.material_index = 1  # street face, reveals, head, ends and top

# Sidewalk: bevelled 1.5 m flags (NYC flags are 5 ft), the joints read from the bevels. Three rows
# from the floor slab's edge (y -3.5, under the front wall and the shutter) out to the kerb line
bm = bmesh.new()
xs = np.linspace(SIDEWALK_X[0], SIDEWALK_X[1], 9)
ys = np.linspace(Y0, SIDEWALK_FAR, 4)
for i in range(len(xs) - 1):
    for j in range(len(ys) - 1):
        box_mesh(bm, (xs[i], ys[j + 1], -0.15), (xs[i + 1], ys[j], 0.0))
sidewalk = object_from_bmesh("shell.sidewalk", bm, col_shell)
bevel(sidewalk, 0.006, 2)
sidewalk.data.materials.append(mat_sidewalk)

SHELL = [floor, ceiling, *walls.values(), front, sidewalk]
for obj in SHELL:
    metre_uvs(obj)
    tag(obj, source="build_scene.py (rebuilt from room-spec.json)", bake="shell")

EPS = 0.002
inside = lambda c: X0 - EPS <= c.x <= X1 + EPS and Y0 - EPS <= c.y <= Y1 + EPS and -EPS <= c.z <= H + EPS  # noqa: E731
VISIBLE = {
    "shell.floor": lambda c, n: n.z > 0.5,
    "shell.ceiling": lambda c, n: n.z < -0.5,
    "shell.wall-back": lambda c, n: n.y < -0.3 and inside(c),
    "shell.wall-left": lambda c, n: n.x > 0.3 and inside(c),
    "shell.wall-right": lambda c, n: n.x < -0.3 and inside(c),
    # the front wall: everything but its inside face outside the room, its bottom, and the
    # parts buried in the side walls, floor and ceiling
    "shell.wall-front": lambda c, n: not (n.z < -0.5 and c.z < 0.01) and not (n.y > 0.3 and not inside(c)) and c.z >= -EPS,
    "shell.sidewalk": lambda c, n: n.z > 0.2,
}
for obj in SHELL:
    shown = light_uvs(obj, VISIBLE[obj.name])
    log(f"  {obj.name}: {len(obj.data.polygons)} faces ({zero_area_faces(obj)} zero-area), LightUV over {shown} seen faces")

# ── 3. Materials for the exported pieces ─────────────────────────────────────────────────


def colour_attribute_or(n, obj, fallback):
    if obj and obj.type == "MESH" and obj.data.color_attributes:
        node = n.new("ShaderNodeVertexColor", layer_name=obj.data.color_attributes[0].name)
        return node.outputs["Color"]
    return n.rgb(fallback)


def painted_metal_material(name, obj, rust, paint_rough=0.42, metallic=0.55, fallback=(0.5, 0.5, 0.5)):
    """rusty_painted_metal re-painted in the piece's own colour (vertex colour), its rust kept
    where the map has rust, scaled by `rust`. Box-projected in object space (metres)."""
    mat = new_material(name)
    n = Nodes(mat)
    m = maps("rusty_painted_metal")
    co = n.scale(n.object_coords(), 1 / METAL_TILE)
    diff = n.image(m["diff"], co, box=True)
    arm = n.image(m["arm"], co, data=True, box=True)
    disp = n.image(m["disp"], co, data=True, box=True)
    _, rough_map, _ = n.separate(arm.outputs["Color"])
    paint = colour_attribute_or(n, obj, fallback)
    # rust where the map is dark and brown, paint where it is the bright red coat
    h = n.new("ShaderNodeSeparateColor", mode="HSV")
    n.link(diff.outputs["Color"], h.inputs["Color"])
    rust_mask = n.math("MULTIPLY", n.map_range(h.outputs["Blue"], 0.26, 0.09, 0.0, 1.0), rust)
    rust_colour = n.mix(0.5, diff.outputs["Color"], (0.09, 0.042, 0.022, 1.0))
    shade = n.math("MINIMUM", n.math("DIVIDE", n.bw(diff.outputs["Color"]), 0.16), 1.2)
    painted = n.mix(0.6, paint, n.mix(1.0, paint, n.combine(shade, shade, shade), "MULTIPLY"))
    albedo = n.mix(rust_mask, painted, rust_colour)
    roughness = n.mix(rust_mask, n.combine(paint_rough, paint_rough, paint_rough), n.combine(rough_map, rough_map, rough_map))
    metal = n.math("MULTIPLY", n.math("SUBTRACT", 1.0, rust_mask), metallic)
    bsdf = n.principled(
        **{
            "Base Color": albedo,
            "Roughness": n.bw(roughness),
            "Metallic": metal,
            "Normal": n.bump(disp.outputs["Color"], 0.5, 0.0015),
        }
    )
    n.output(bsdf.outputs["BSDF"])
    return mat


def plywood_material(name, obj, rough_sawn=False):
    mat = new_material(name)
    n = Nodes(mat)
    m = maps("plywood")
    co = n.scale(n.object_coords(), 1 / PLYWOOD_TILE)
    diff = n.image(m["diff"], co, box=True)
    arm = n.image(m["arm"], co, data=True, box=True)
    disp = n.image(m["disp"], co, data=True, box=True)
    _, rough_map, _ = n.separate(arm.outputs["Color"])
    # The pallet's own (slightly varied) wood tone from the export over the plywood grain
    tint = colour_attribute_or(n, obj, (0.6, 0.45, 0.3))
    tint_n = n.mix(0.65, (1, 1, 1, 1), n.mix(1.0, tint, (1 / 0.55, 1 / 0.42, 1 / 0.27, 1), "MULTIPLY"))
    albedo = n.mix(1.0, diff.outputs["Color"], tint_n, "MULTIPLY")
    if rough_sawn:
        # Pallet stock is rough-sawn pine, not sanded veneer: duller, greyer, with saw texture
        albedo = n.mix(0.25, albedo, n.mix(1.0, albedo, (0.62, 0.6, 0.56, 1), "MULTIPLY"))
        fibre = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
        fibre.inputs["Scale"].default_value = 55.0
        fibre.inputs["Detail"].default_value = 8.0
        n.link(n.scale_xy(n.object_coords(), 1.0, 1.0), fibre.inputs["Vector"])
        height = n.math("ADD", disp.outputs["Color"], n.math("MULTIPLY", fibre.outputs["Fac"], 0.6))
        bsdf = n.principled(**{"Base Color": albedo, "Roughness": n.map_range(rough_map, 0, 1, 0.78, 0.96), "Normal": n.bump(height, 0.9, 0.002)})
    else:
        bsdf = n.principled(**{"Base Color": albedo, "Roughness": n.map_range(rough_map, 0, 1, 0.55, 0.9), "Normal": n.bump(disp.outputs["Color"], 0.4, 0.002)})
    n.output(bsdf.outputs["BSDF"])
    return mat


def wood_top_material(name, tint_rgb):
    """A varnished plywood top in the piece's own colour (the counter's top slab)"""
    mat = new_material(name)
    n = Nodes(mat)
    m = maps("plywood")
    co = n.scale(n.object_coords(), 1 / PLYWOOD_TILE)
    diff = n.image(m["diff"], co, box=True, blend=0.1)
    arm = n.image(m["arm"], co, data=True, box=True, blend=0.1)
    disp = n.image(m["disp"], co, data=True, box=True, blend=0.1)
    _, rough_map, _ = n.separate(arm.outputs["Color"])
    mean = PLYWOOD_MEAN
    gain = tuple(min(8.0, c / mean[i]) for i, c in enumerate(tint_rgb))
    albedo = n.mix(1.0, diff.outputs["Color"], (*gain, 1.0), "MULTIPLY")
    bsdf = n.principled(
        **{
            "Base Color": albedo,
            "Roughness": n.map_range(rough_map, 0, 1, 0.38, 0.6),
            "Coat Weight": 0.35,
            "Coat Roughness": 0.18,
            "Normal": n.bump(disp.outputs["Color"], 0.25, 0.0015),
        }
    )
    n.output(bsdf.outputs["BSDF"])
    return mat


def cardboard_material(name, obj):
    """Kraft corrugated board in the box's own colour: fibre mottling, the flutes' faint ridges"""
    mat = new_material(name)
    n = Nodes(mat)
    tint = colour_attribute_or(n, obj, (0.38, 0.2, 0.07))
    co = n.object_coords()
    fibre = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
    fibre.inputs["Scale"].default_value = 38.0
    fibre.inputs["Detail"].default_value = 6.0
    fibre.inputs["Roughness"].default_value = 0.6
    n.link(co, fibre.inputs["Vector"])
    blotch = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
    blotch.inputs["Scale"].default_value = 4.0
    blotch.inputs["Detail"].default_value = 2.0
    n.link(co, blotch.inputs["Vector"])
    mott = n.math("MULTIPLY", n.map_range(fibre.outputs["Fac"], 0.3, 0.7, 0.88, 1.1), n.map_range(blotch.outputs["Fac"], 0.3, 0.7, 0.86, 1.08))
    albedo = n.mix(1.0, tint, n.combine(mott, mott, mott), "MULTIPLY")
    flutes = n.new("ShaderNodeTexWave", wave_type="BANDS", bands_direction="Z", wave_profile="SIN")
    flutes.inputs["Scale"].default_value = 1.0 / 0.0085 / 6.28
    flutes.inputs["Distortion"].default_value = 0.0
    n.link(co, flutes.inputs["Vector"])
    height = n.math("ADD", n.math("MULTIPLY", flutes.outputs["Fac"], 0.35), fibre.outputs["Fac"])
    bsdf = n.principled(**{"Base Color": albedo, "Roughness": 0.88, "Normal": n.bump(height, 0.25, 0.0012)})
    n.output(bsdf.outputs["BSDF"])
    return mat


def carpet_material(name, obj):
    mat = new_material(name)
    n = Nodes(mat)
    m = maps("dirty_carpet")
    co = n.scale(n.object_coords(), 1 / CARPET_TILE)
    diff = n.image(m["diff"], co, box=True)
    disp = n.image(m["disp"], co, data=True, box=True)
    # The carpet's pile and dirt, in the rug's own colour from the export
    tint = colour_attribute_or(n, obj, (0.2, 0.05, 0.05))
    shade = n.math("MINIMUM", n.math("DIVIDE", n.bw(diff.outputs["Color"]), 0.05), 1.6)
    albedo = n.mix(1.0, tint, n.combine(shade, shade, shade), "MULTIPLY")
    bsdf = n.principled(**{"Base Color": albedo, "Roughness": 0.95, "Sheen Weight": 0.35, "Sheen Roughness": 0.4, "Normal": n.bump(disp.outputs["Color"], 0.6, 0.003)})
    n.output(bsdf.outputs["BSDF"])
    return mat


def principled_of(mat):
    return next((nd for nd in mat.node_tree.nodes if nd.type == "BSDF_PRINCIPLED"), None)


def assign(obj_name, mat):
    o = OBJ.get(obj_name)
    if not o:
        log("WARNING: missing", obj_name)
        return
    o.data.materials.clear()
    o.data.materials.append(mat)


log("materials for the exported pieces")
PLYWOOD_MEAN = linear_mean_rgb(maps("plywood")["diff"])
assign("shell.pallet-table.matte", plywood_material("pallet-plywood", OBJ.get("shell.pallet-table.matte"), rough_sawn=True))
assign("shell.rug.matte", carpet_material("rug-carpet", OBJ.get("shell.rug.matte")))
assign("shell.ceiling-joists-pipes-fixtures.metal", painted_metal_material("pipes-painted-metal", OBJ.get("shell.ceiling-joists-pipes-fixtures.metal"), 0.4))
assign("shell.shutter.metal", painted_metal_material("shutter-metal", OBJ.get("shell.shutter.metal"), 0.55, 0.5, 0.6))
assign("rack.steel", painted_metal_material("rack-pipe", None, 0.12, 0.32, 0.9, fallback=(0.584, 0.604, 0.631)))


def face_colour(obj, poly):
    """A face's (linear) vertex colour, as exported"""
    ca = obj.data.color_attributes[0]
    if ca.domain == "CORNER":
        return tuple(ca.data[poly.loop_indices[0]].color[:3])
    return tuple(ca.data[poly.vertices[0]].color[:3])


def faces_by_colour(obj, test, mat):
    """Give the faces whose exported colour passes `test` their own material slot"""
    if not obj or not obj.data.color_attributes:
        return 0
    me = obj.data
    if mat.name not in [m.name for m in me.materials if m]:
        me.materials.append(mat)
    slot = [m.name if m else "" for m in me.materials].index(mat.name)
    count = 0
    for poly in me.polygons:
        if test(face_colour(obj, poly)):
            poly.material_index = slot
            count += 1
    return count


def is_kraft(c):
    r, g, b = c
    return r > 0.12 and r > 1.6 * g > 0 and g > 1.6 * b and r < 0.6


# The counter's top slab: varnished wood instead of a flat orange (its exported colour kept)
counter = OBJ.get("shell.counter.matte")
top_rgb = (0.195, 0.093, 0.037)
n_top = faces_by_colour(counter, lambda c: sum(abs(c[i] - top_rgb[i]) for i in range(3)) < 0.03, wood_top_material("counter-top-wood", top_rgb))
# The cardboard boxes (by the shutter and by the crate): kraft board, not flat paint
n_kraft = faces_by_colour(OBJ.get("shell.storage.matte"), is_kraft, cardboard_material("cardboard-kraft", OBJ.get("shell.storage.matte")))
log(f"counter top: {n_top} faces of wood; storage: {n_kraft} faces of cardboard")

# The coffee table's walnut top (its own grain picture): an oiled finish with the grain in relief
walnut = bpy.data.materials.get("walnut")
if walnut:
    b = principled_of(walnut)
    link = b.inputs["Base Color"].links[0] if b.inputs["Base Color"].links else None
    if link:
        n = Nodes(walnut, clear=False)
        n.x = -900
        grain = n.bw(link.from_socket)
        n.link(n.bump(n.math("SUBTRACT", 1.0, grain), 0.2, 0.0008), b.inputs["Normal"])
        n.link(n.map_range(grain, 0.0, 0.3, 0.5, 0.36), b.inputs["Roughness"])
    b.inputs["Coat Weight"].default_value = 0.25
    b.inputs["Coat Roughness"].default_value = 0.25


def bevel_pieces(obj, width, segments, smooth_angle=33.0):
    """Weld a box-built export mesh into closed pieces, quads again, and bevel it (the site's
    boxes have sharp 90-degree edges); the rounded edges shade smooth, the flat faces stay flat"""
    if not obj:
        return
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.join_triangles(bm, faces=bm.faces[:], angle_face_threshold=math.radians(1), angle_shape_threshold=math.radians(180))
    bm.to_mesh(obj.data)
    bm.free()
    mod = obj.modifiers.new("bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(30)
    mod.use_clamp_overlap = True
    mod.miter_outer = "MITER_ARC"
    mod.profile = 0.6
    apply_modifiers(obj)
    obj.data.shade_smooth()
    obj.data.set_sharp_from_angle(angle=math.radians(smooth_angle))


# The couch: upholstery is never a sharp box. Cushions and the frame get soft rounded edges, the
# leather arms a firmer round, the legs a small chamfer
bevel_pieces(OBJ.get("shell.couch.camo"), 0.024, 4)
bevel_pieces(OBJ.get("shell.couch.matte"), 0.016, 3)
bevel_pieces(OBJ.get("shell.couch.metal"), 0.003, 1)
# Plan 3.2 modelling rules: every edge bevelled (2-5 mm on furniture, 5-10 mm on counters)
for name, width in (
    ("shell.counter.matte", 0.006),
    ("shell.storage.matte", 0.004),
    ("shell.stereo-cabinet.matte", 0.003),
    ("shell.coffee-table.walnut", 0.004),
    ("shell.coffee-table.matte", 0.003),
):
    bevel_pieces(OBJ.get(name), width, 2)

# Camo upholstery (couch) and the counter's camo panel: the brand tile exactly as exported,
# box-projected at the site's couch scale (the site's top faces were stretched 2.4 m deep, which
# streaked), on a woven canvas: a fine weave in relief and a soft sheen
camo_mat = bpy.data.materials.get("tiger-camo")
if camo_mat:
    b = principled_of(camo_mat)
    tex = next((nd for nd in camo_mat.node_tree.nodes if nd.type == "TEX_IMAGE"), None)
    n = Nodes(camo_mat, clear=False)
    n.x = -1400
    co = n.object_coords()
    if tex is not None:
        tex.projection = "BOX"
        tex.projection_blend = 0.12
        n.link(n.scale(co, 1 / COUCH_CAMO_TILE), tex.inputs["Vector"])
    warp = n.new("ShaderNodeTexWave", wave_type="BANDS", bands_direction="X", wave_profile="SIN")
    weft = n.new("ShaderNodeTexWave", wave_type="BANDS", bands_direction="Z", wave_profile="SIN")
    for wv in (warp, weft):
        wv.inputs["Scale"].default_value = 1.0 / 0.0022 / 6.28  # ~2.2 mm threads
        wv.inputs["Distortion"].default_value = 0.6
        wv.inputs["Detail"].default_value = 1.0
        n.link(co, wv.inputs["Vector"])
    slub = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
    slub.inputs["Scale"].default_value = 30.0
    n.link(co, slub.inputs["Vector"])
    weave = n.math("ADD", n.math("MULTIPLY", warp.outputs["Fac"], weft.outputs["Fac"]), n.math("MULTIPLY", slub.outputs["Fac"], 0.3))
    n.link(n.bump(weave, 0.35, 0.0006), b.inputs["Normal"])
    b.inputs["Roughness"].default_value = 0.86
    b.inputs["Sheen Weight"].default_value = 0.6
    b.inputs["Sheen Roughness"].default_value = 0.35
    b.inputs["Sheen Tint"].default_value = (1.0, 1.0, 1.0, 1.0)

# The matte and metal props keep their exported colours; a little more believable response
for name, rough, metal in (("prop-matte", 0.72, None), ("prop-metal", 0.4, 0.6)):
    mat = bpy.data.materials.get(name)
    if mat:
        b = principled_of(mat)
        b.inputs["Roughness"].default_value = rough
        if metal is not None:
            b.inputs["Metallic"].default_value = metal

# ── Posters: paper that follows the brick ──────────────────────────────────────────────────
FINISH = {
    # relief (how much the brick shows through), paste (wheat-paste edge darkening), glass
    "wheat-paste": (1.0, 1.0, 0.0, 0.62),
    "stencil": (1.0, 0.0, 0.0, 0.8),
    "sticker": (0.7, 0.0, 0.0, 0.45),
    "taped": (0.3, 0.0, 0.0, 0.7),
    "framed": (0.0, 0.0, 1.0, 0.6),
}


def poster_islands(obj):
    """Each placement is one quad (two triangles): group faces by shared vertices"""
    me = obj.data
    parent = list(range(len(me.vertices)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for poly in me.polygons:
        vs = list(poly.vertices)
        for v in vs[1:]:
            a, b = find(vs[0]), find(v)
            if a != b:
                parent[b] = a
    groups = {}
    for poly in me.polygons:
        groups.setdefault(find(poly.vertices[0]), []).append(poly.index)
    return list(groups.values())


POSTER_INSET = 0.006  # Shell.tsx posterMatrix: off the wall,
POSTER_LAYER_STEP = 0.00001  # and each layer a hair nearer the room than the one under it
ATLAS_DIR = REPO / "public/room/posters"


def placements_hash(layout):
    """The placements' fingerprint (where the quads are): the bake records it, and refuses a
    posters mesh built from other placements. Art, cells and the atlas don't change it"""
    blob = json.dumps(layout["placements"], sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(blob).hexdigest()[:16]


def atlas_version():
    """scripts/room/posters.mts: sha1 of atlas-2048.webp then atlas-1024.webp, 8 hex"""
    h = hashlib.sha1()
    for name in ("atlas-2048.webp", "atlas-1024.webp"):
        h.update((ATLAS_DIR / name).read_bytes())
    return h.hexdigest()[:8]


def poster_quad(p, layer):
    """A placement's corners in Blender coordinates (top-left, top-right, bottom-left,
    bottom-right of the art), placed as Shell.tsx posterMatrix places its PlaneGeometry: centred at
    (along, y), turned `tilt` degrees counter-clockwise as seen from the room, `inset` off the wall.
    three's (x, y, z) is Blender's (x, -z, y): `along` is x on the back wall and the counter front,
    -y on the side walls"""
    inset = POSTER_INSET + layer * POSTER_LAYER_STEP
    wall, along, y = p["wall"], p["along"], p["y"]
    up = Vector((0.0, 0.0, 1.0))
    if wall == "back":
        origin, right = Vector((along, Y1 - inset, y)), Vector((1.0, 0.0, 0.0))
    elif wall == "counter":
        origin, right = Vector((along, -(SPEC["room"]["counter"]["front"] + 0.008 + inset), y)), Vector((1.0, 0.0, 0.0))
    elif wall == "left":
        origin, right = Vector((X0 + inset, -along, y)), Vector((0.0, 1.0, 0.0))
    elif wall == "right":
        origin, right = Vector((X1 - inset, -along, y)), Vector((0.0, -1.0, 0.0))
    else:
        raise SystemExit(f"posters: unknown wall {wall!r}")
    t = math.radians(p["tilt"])
    c, s = math.cos(t), math.sin(t)
    out = []
    for lx, ly in ((-p["w"] / 2, p["h"] / 2), (p["w"] / 2, p["h"] / 2), (-p["w"] / 2, -p["h"] / 2), (p["w"] / 2, -p["h"] / 2)):
        x, z = lx * c - ly * s, lx * s + ly * c
        out.append(origin + right * x + up * z)
    return out


def rebuild_posters(obj, layout):
    """The posters mesh from art/posters-layout.json and the current atlas, never the export's:
    the exported mesh carries an older atlas and its UVs (with stickers since retired at the
    owner's request). One quad per placement in paint order, its UVs from its cell in the 2048
    atlas (Shell.tsx posterGeometry), PosterLocal 0-1 over the quad, the finish per face. The
    exported quads are only used to check the placement maths (the placements didn't move)"""
    art, cells, placements = layout["art"], layout["cells"], layout["placements"]
    atlas = layout["atlas"]
    version = atlas_version()
    if atlas.get("version") and atlas["version"] != version:
        raise SystemExit(f"posters: atlas files are {version}, posters-layout.json says {atlas['version']}: rebuild the layout (scripts/room/posters.mts)")
    size = float(atlas["size"])
    # the check against the export: every new quad's centre should land on an exported quad's
    old = obj.data
    old_centres = []
    for faces in poster_islands(obj):
        vs = {v for f in faces for v in old.polygons[f].vertices}
        old_centres.append(obj.matrix_world @ (sum((old.vertices[v].co for v in vs), Vector()) / len(vs)))
    tree = kdtree.KDTree(max(1, len(old_centres)))
    for i, c in enumerate(old_centres):
        tree.insert(c, i)
    tree.balance()
    inv = obj.matrix_world.inverted()
    bm = bmesh.new()
    uv_atlas = bm.loops.layers.uv.new("UVMap")
    uv_local = bm.loops.layers.uv.new("PosterLocal")
    worst = 0.0
    for layer, p in enumerate(placements):
        corners = poster_quad(p, layer)
        centre = sum(corners, Vector()) / 4
        if old_centres:
            worst = max(worst, tree.find(centre)[2])
        x, y, w, h = cells[p["cell"]]["rect"]
        # (u, v) on the plane, top-left first; v runs bottom-up, the atlas top-down
        local = ((0.0, 1.0), (1.0, 1.0), (0.0, 0.0), (1.0, 0.0))
        vs = [bm.verts.new(inv @ c) for c in corners]
        face = bm.faces.new((vs[2], vs[3], vs[1], vs[0]))  # counter-clockwise from the room: faces into it
        for loop in face.loops:
            k = vs.index(loop.vert)
            u, v = local[k]
            loop[uv_atlas].uv = ((x + u * w) / size, 1.0 - (y + (1.0 - v) * h) / size)
            loop[uv_local].uv = (u, v)
    me = bpy.data.meshes.new("shell.posters")
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    for poly, p in zip(me.polygons, placements):
        want = {"back": Vector((0, -1, 0)), "counter": Vector((0, -1, 0)), "left": Vector((1, 0, 0)), "right": Vector((-1, 0, 0))}[p["wall"]]
        if (obj.matrix_world.to_3x3() @ poly.normal).dot(want) < 0.99:
            raise SystemExit(f"posters: placement {poly.index} faces the wall, not the room")
    finish = [art[p["art"]].get("finish", "taped") for p in placements]
    for name, k in (("poster_relief", 0), ("poster_paste", 1), ("poster_glass", 2), ("poster_rough", 3)):
        a = me.attributes.new(name, "FLOAT", "FACE")
        a.data.foreach_set("value", [FINISH.get(f, FINISH["taped"])[k] for f in finish])
    idx = me.attributes.new("poster_placement", "INT", "FACE")
    idx.data.foreach_set("value", list(range(len(placements))))
    col = me.color_attributes.new("Color", "BYTE_COLOR", "CORNER")  # white: the material multiplies it in
    col.data.foreach_set("color", [1.0] * (4 * len(me.loops)))
    me.color_attributes.active_color = col
    me.color_attributes.render_color_index = 0
    me.uv_layers["UVMap"].active_render = True
    me.uv_layers.active = me.uv_layers["UVMap"]
    for m in old.materials:
        me.materials.append(m)
    obj.data = me
    old_name = old.name
    bpy.data.meshes.remove(old)
    me.name = old_name
    # the atlas the site ships now, in place of the export's packed copy
    mat = obj.active_material
    tex = next(nd for nd in mat.node_tree.nodes if nd.type == "TEX_IMAGE" and nd.image and nd.image.size[0] == int(size) and not nd.image.filepath)
    retired = tex.image
    img = bpy.data.images.load(str(ATLAS_DIR / f"atlas-{int(size)}.webp"), check_existing=True)
    img.alpha_mode = "CHANNEL_PACKED"  # as the glTF importer had it: colour and alpha independent
    img.colorspace_settings.name = "sRGB"
    tex.image = img
    if retired.users == 0:
        bpy.data.images.remove(retired)
    else:
        log(f"WARNING: the export's poster atlas {retired.name} still has {retired.users} users")
    phash = placements_hash(layout)
    tag(obj, source="posters-layout.json (build_scene.py rebuilt shell.posters from art/posters-layout.json and the current atlas; not the export's mesh)",
        placements_hash=phash, atlas_version=version, placements=len(placements), cells=len(cells))
    log(f"posters: rebuilt {len(placements)} quads from posters-layout.json, atlas {version}, placements {phash}; worst centre vs the export {worst * 1000:.2f} mm")
    if old_centres and worst > 0.002:
        raise SystemExit(f"posters: a rebuilt quad is {worst * 1000:.1f} mm from every exported quad: the placement maths is off")
    return finish


posters = OBJ.get("shell.posters")
if posters:
    layout = json.load(open(args.layout))
    rebuild_posters(posters, layout)
    mat = posters.active_material
    nt = mat.node_tree
    b = principled_of(mat)
    n = Nodes(mat, clear=False)
    n.x = -1200
    # The brick under the paper: the wall's own UV rule from world position, same repeat
    geo = n.new("ShaderNodeNewGeometry")
    px, py, pz = n.xyz(geo.outputs["Position"])
    nx_, _, _ = n.xyz(geo.outputs["Normal"])
    side = n.math("GREATER_THAN", n.math("ABSOLUTE", nx_), 0.5)
    u = n.math("ADD", n.math("MULTIPLY", side, py), n.math("MULTIPLY", n.math("SUBTRACT", 1.0, side), px))
    brick_uv = n.scale(n.combine(u, pz, 0.0), 1 / BRICK_TILE)
    disp = n.image(maps("painted_brick")["disp"], brick_uv, data=True)
    relief_v = n.attribute("poster_relief", "GEOMETRY").outputs["Fac"]
    paste_v = n.attribute("poster_paste", "GEOMETRY").outputs["Fac"]
    glass_v = n.attribute("poster_glass", "GEOMETRY").outputs["Fac"]
    rough_v = n.attribute("poster_rough", "GEOMETRY").outputs["Fac"]
    # Wheat-paste: small wrinkles and bubbles, and darker where the paste soaked the edges
    wrinkle = n.new("ShaderNodeTexNoise", noise_dimensions="3D")
    wrinkle.inputs["Scale"].default_value = 14.0
    wrinkle.inputs["Detail"].default_value = 4.0
    n.link(geo.outputs["Position"], wrinkle.inputs["Vector"])
    height = n.math("ADD", n.math("MULTIPLY", disp.outputs["Color"], relief_v), n.math("MULTIPLY", n.math("MULTIPLY", wrinkle.outputs["Fac"], 0.35), paste_v))
    b_normal = n.bump(height, 1.0, 0.0035)
    lu, lv, _ = n.xyz(n.new("ShaderNodeUVMap", uv_map="PosterLocal").outputs["UV"])
    edge = n.math("MINIMUM", n.math("MINIMUM", lu, n.math("SUBTRACT", 1.0, lu)), n.math("MINIMUM", lv, n.math("SUBTRACT", 1.0, lv)))
    soak = n.math("MULTIPLY", n.map_range(edge, 0.0, 0.07, 1.0, 0.0), n.math("MULTIPLY", paste_v, 0.22))
    darken = n.math("SUBTRACT", 1.0, soak)
    base_link = b.inputs["Base Color"].links[0]
    src = base_link.from_socket
    nt.links.remove(base_link)
    n.link(n.mix(1.0, src, n.combine(darken, darken, darken), "MULTIPLY"), b.inputs["Base Color"])
    n.link(rough_v, b.inputs["Roughness"])
    n.link(b_normal, b.inputs["Normal"])
    # Framed pieces: glazing with a little diffusion, like museum glass, so a tube's reflection
    # is a soft sheen and not a hard white streak across the art
    n.link(n.math("MULTIPLY", glass_v, 0.6), b.inputs["Coat Weight"])
    b.inputs["Coat Roughness"].default_value = 0.09
    b.inputs["Specular IOR Level"].default_value = 0.45

# ── Small fixes to the export ─────────────────────────────────────────────────────────────
# The wall screen's black border and its picture are coplanar in the export (the site sorts
# them by draw order): set the border 1.5 mm back so Cycles never mixes them
border, picture = OBJ.get("wallscreen.glass-border"), OBJ.get("wallscreen.picture")
if border and picture:
    yb = max(v.co.y for v in border.data.vertices)
    yp = max(v.co.y for v in picture.data.vertices)
    if abs(yb - yp) < 0.001:
        for v in border.data.vertices:
            v.co.y += 0.0015
        log(f"wall screen: border moved back 1.5 mm (was {yb - yp:+.5f} m from the picture)")

# The wall screen's picture: the still with the carousel chevron retouched out (its ">" would
# otherwise sit in the middle of the loading poster and the share image)
def image_rows(img, size=(64, 36)):
    """A small luminance thumbnail of an image (rows bottom-up, as Blender stores them)"""
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(h, w, 4)[..., :3].mean(axis=2)
    ys = (np.arange(size[1]) * h // size[1]).astype(int)
    xs = (np.arange(size[0]) * w // size[0]).astype(int)
    return px[np.ix_(ys, xs)]


if picture and Path(args.screen_still).exists():
    nt = picture.active_material.node_tree
    for nd in [nd for nd in nt.nodes if nd.type == "TEX_IMAGE"]:
        old_img, new_img = nd.image, load_image(args.screen_still)
        # The export packs the still the way its UVs expect it (it may be stored upside down):
        # match the clean copy's orientation to it
        a, b_ = image_rows(old_img), image_rows(new_img)
        if np.abs(a - b_[::-1]).mean() < np.abs(a - b_).mean():
            n = Nodes(picture.active_material, clear=False)
            n.x = -1100
            flip = n.scale_xy(n.uv(), 1.0, -1.0, 0.0, -1.0)
            n.link(flip, nd.inputs["Vector"])
            log("wall screen: the packed still is stored upside down; the clean copy is flipped to match")
        nd.image = new_img
    picture["still"] = str(Path(args.screen_still).relative_to(REPO)) if str(args.screen_still).startswith(str(REPO)) else str(args.screen_still)
    log("wall screen: still", picture["still"])
elif picture:
    picture["still"] = "public/room/stereo-screen-still.webp (as packed in the export; the chevron is still in it)"
    log("WARNING: no retouched screen still; the chevron stays in the picture")


# ── The DVD tower's unmarked cases ─────────────────────────────────────────────────────────
# The site's amaray shader paints an unmarked case's spine per fragment (a muted sleeve with a
# pale title band, inset from the case's rounded ends). The exporter evaluated that test per
# vertex, and a spine face's vertices all sit on its edge, so every unmarked spine came out bare
# black plastic. Rebuilt here from the same numbers: each case's own frame (from its shape), its
# shade (from the export's float colours, exact: the 8-bit colours Blender imports can't carry
# it), and the shader's pick / tone / band / mark rule (src/components/room/materials/amarayCase.ts).
CASE_L, CASE_TH = 0.19, 0.014
CASE_TONES = [
    (0.88, (0.42, 0.38, 0.3)),
    (0.76, (0.26, 0.05, 0.05)),
    (0.64, (0.05, 0.09, 0.2)),
    (0.52, (0.17, 0.19, 0.11)),
    (0.4, (0.2, 0.2, 0.21)),
    (0.28, (0.03, 0.03, 0.035)),
    (0.16, (0.36, 0.14, 0.04)),
]


def glb_mesh_arrays(path, node_name):
    """POSITION and COLOR_0 (float) of a node's first primitive, read straight from the GLB"""
    data = open(path, "rb").read()
    jlen = struct.unpack("<I", data[12:16])[0]
    gl = json.loads(data[20 : 20 + jlen])
    bin_start = 20 + jlen + 8
    node = next(nd for nd in gl["nodes"] if nd.get("name") == node_name)
    prim = gl["meshes"][node["mesh"]]["primitives"][0]

    def accessor(i):
        acc = gl["accessors"][i]
        view = gl["bufferViews"][acc["bufferView"]]
        comps = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
        assert acc["componentType"] == 5126, "expected float"
        off = bin_start + view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        stride = view.get("byteStride", 4 * comps)
        raw = np.frombuffer(data, dtype=np.uint8, count=stride * acc["count"], offset=off)
        return np.ndarray((acc["count"], comps), dtype=np.float32, buffer=raw.tobytes(), strides=(stride, 4))

    return accessor(prim["attributes"]["POSITION"]), accessor(prim["attributes"]["COLOR_0"])


def rebuild_dvd_spines(obj):
    me = obj.data
    pos_g, col_g = glb_mesh_arrays(args.glb, "dvd.case-plastic")
    # glTF (x, y, z) -> Blender local (x, -z, y)
    pos_b = np.stack([pos_g[:, 0], -pos_g[:, 2], pos_g[:, 1]], axis=1)
    tree = kdtree.KDTree(len(pos_b))
    for i, p in enumerate(pos_b):
        tree.insert(p, i)
    tree.balance()
    # islands (one per case) over positions welded at 0.01 mm
    n_v = len(me.vertices)
    co = np.empty(n_v * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    key = {}
    canon = np.empty(n_v, dtype=np.int64)
    for i, c in enumerate(np.round(co / 1e-5).astype(np.int64)):
        canon[i] = key.setdefault(tuple(c), i)
    parent = list(range(n_v))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for poly in me.polygons:
        vs = [int(canon[v]) for v in poly.vertices]
        for v in vs[1:]:
            a, b = find(vs[0]), find(v)
            if a != b:
                parent[b] = a
    island_of_vert = np.array([find(int(canon[i])) for i in range(n_v)])
    islands = {}
    for poly in me.polygons:
        islands.setdefault(int(island_of_vert[poly.vertices[0]]), []).append(poly.index)
    cl = me.uv_layers.new(name="CaseLocal")
    sleeve_a = me.attributes.new("case_sleeve", "FLOAT", "FACE")
    lead_a = me.attributes.new("case_lead", "FLOAT", "FACE")
    tone_a = me.attributes.new("case_tone", "FLOAT_COLOR", "FACE")
    ink_a = me.attributes.new("case_ink", "FLOAT_COLOR", "FACE")
    sleeves = 0
    bare = 0
    titled = 0
    for faces in islands.values():
        verts = sorted({v for f in faces for v in me.polygons[f].vertices})
        P = co[verts]
        centre = P.mean(axis=0)
        _, S, Vt = np.linalg.svd(P - centre, full_matrices=False)
        Q = (P - centre) @ Vt.T
        ext = Q.max(axis=0) - Q.min(axis=0)
        if not (0.18 < ext[0] < 0.2 and 0.12 < ext[1] < 0.15 and ext[2] < 0.02):
            continue
        mid = centre + ((Q.max(axis=0) + Q.min(axis=0)) / 2) @ Vt
        x_ax, z_ax = Vector(Vt[0]), Vector(Vt[1])
        out = Vector((mid[0], mid[1], 0.0))
        if z_ax.dot(out) < 0:
            z_ax = -z_ax  # the spine faces out of the tower
        if x_ax.z > 0:
            x_ax = -x_ax  # the case's top toward -x
        y_ax = z_ax.cross(x_ax)
        spine = [f for f in faces if Vector(me.polygons[f].normal).dot(z_ax) > 0.55]
        flat = sum(me.polygons[f].area for f in spine if Vector(me.polygons[f].normal).dot(z_ax) > 0.98)
        if flat < 0.001:
            titled += 1
            continue  # a titled case: its spine face is in dvd.case-spines
        # the case's plastic level from the export's float colours (ends are * 0.55, so the max)
        level = max(col_g[tree.find(co[v])[1]][0] for v in verts)
        shade = level / 0.016 - 1.0
        pick = (shade * 13.7 + 0.5) % 1.0
        if pick <= 0.16:
            bare += 1
            continue  # a few stay bare black
        tone = next(t for at, t in CASE_TONES if pick > at)
        ink = tuple(x * 0.35 for x in tone) if sum(tone) * 0.33 > 0.22 else tuple(t + (g - t) * 0.6 for t, g in zip(tone, (0.62, 0.6, 0.56)))
        lead = ((pick * 7.3) % 1.0) * 0.03 - 0.015
        m = Vector(mid)
        for f in spine:
            poly = me.polygons[f]
            sleeve_a.data[f].value = 1.0
            lead_a.data[f].value = lead
            tone_a.data[f].color = (*tone, 1.0)
            ink_a.data[f].color = (*ink, 1.0)
            for li in poly.loop_indices:
                d = Vector(co[me.loops[li].vertex_index]) - m
                cl.data[li].uv = (d.dot(x_ax), d.dot(y_ax))
        sleeves += 1
    # the case material: the exported plastic, with the sleeve painted on the spine faces
    mat = obj.active_material
    b = principled_of(mat)
    n = Nodes(mat, clear=False)
    n.x = -1600
    lx, ly, _ = n.xyz(n.new("ShaderNodeUVMap", uv_map="CaseLocal").outputs["UV"])
    alx, aly = n.math("ABSOLUTE", lx), n.math("ABSOLUTE", ly)
    edge = n.math("MULTIPLY", n.math("LESS_THAN", alx, CASE_L / 2 - 0.004), n.math("LESS_THAN", aly, CASE_TH / 2 - 0.0015))
    lead = n.attribute("case_lead").outputs["Fac"]
    band = n.math("MULTIPLY", n.math("LESS_THAN", n.math("ABSOLUTE", n.math("SUBTRACT", lx, lead)), 0.052), n.math("LESS_THAN", aly, 0.0021))
    mark = n.math("MULTIPLY", n.math("LESS_THAN", n.math("ABSOLUTE", n.math("SUBTRACT", lx, 0.079)), 0.007), n.math("LESS_THAN", aly, 0.0032))
    ink_f = n.math("MAXIMUM", n.math("MULTIPLY", band, 0.8), n.math("MULTIPLY", mark, 0.6))
    sleeve = n.mix(ink_f, n.attribute("case_tone").outputs["Color"], n.attribute("case_ink").outputs["Color"])
    on = n.math("MULTIPLY", edge, n.attribute("case_sleeve").outputs["Fac"])
    base_link = b.inputs["Base Color"].links[0] if b.inputs["Base Color"].links else None
    plastic = base_link.from_socket if base_link else n.rgb(tuple(b.inputs["Base Color"].default_value))
    n.link(n.mix(on, plastic, sleeve), b.inputs["Base Color"])
    n.link(n.map_range(on, 0.0, 1.0, 0.62, 0.22), b.inputs["Roughness"])
    return sleeves, bare, titled, len(islands)


dvd = OBJ.get("dvd.case-plastic")
if dvd:
    made, bare, titled, cases = rebuild_dvd_spines(dvd)
    log(f"DVD tower: {cases} cases: {titled} titled (spine atlas), {made} unmarked spines rebuilt as sleeves, {bare} left bare black (the shader's pick)")

# ── 4. Lights ─────────────────────────────────────────────────────────────────────────────
col_lights = new_collection("lights")
COLS = {
    "steady": new_collection("lights.steady", col_lights),
    1: new_collection("lights.ch1-failing-tube", col_lights),
    2: new_collection("lights.ch2-pendant", col_lights),
    3: new_collection("lights.ch3-wall-screen", col_lights),
}


def place_light(name, kind, location, channel, power, colour, rotation=(0.0, 0.0, 0.0), **props):
    """colour: {"kelvin": K} or {"rgb": (r, g, b)}; lookdev_colour.apply() sets the light from it"""
    data = bpy.data.lights.new(name, kind)
    for k, v in props.items():
        setattr(data, k, v)
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    obj.rotation_euler = rotation
    obj.visible_camera = False
    obj.visible_glossy = False  # the emissive meshes carry the reflections
    COLS[channel].objects.link(obj)
    tag(obj, channel=str(channel), base_power=power, **colour)
    return obj


def emissive(target, strength, colour=None, camera=None, **extra):
    """An emitter's strength (and colour data); `target` is an exported object or a material.
    With `camera`, the camera (and reflections) see that strength while the room is lit with
    `strength` (see lookdev_colour)"""
    mat = target if isinstance(target, bpy.types.Material) else (OBJ[target].active_material if target in OBJ else None)
    if not mat:
        log("WARNING: missing emitter", target)
        return None
    mat["base_strength"] = strength
    for k, v in {**(colour or {}), **extra}.items():
        mat[k] = v
    if camera is not None:
        mat["camera_strength"] = camera
        b = principled_of(mat)
        n = Nodes(mat, clear=False)
        n.x = -900
        lp = n.new("ShaderNodeLightPath")
        seen = n.math("MAXIMUM", lp.outputs["Is Camera Ray"], lp.outputs["Is Glossy Ray"])
        light = n.new("ShaderNodeValue")
        light.name = "emit_light"
        cam = n.new("ShaderNodeValue")
        cam.name = "emit_camera"
        mix = n.new("ShaderNodeMix", data_type="FLOAT")
        n.link(seen, sock(mix, "Factor_Float"))
        n.link(light.outputs[0], sock(mix, "A_Float"))
        n.link(cam.outputs[0], sock(mix, "B_Float"))
        n.link(sock(mix, "Result_Float", True), b.inputs["Emission Strength"])
    return mat


def move_to(obj_name, channel):
    o = OBJ.get(obj_name)
    if o:
        tag(o, channel=str(channel))


def face_light(obj, direction, x_axis=None):
    """Turn a light (which shines down its -Z) to shine along `direction`, its local X (an area
    light's `size`) along `x_axis` if given"""
    obj.rotation_mode = "QUATERNION"
    d = Vector(direction).normalized()
    if x_axis is None:
        obj.rotation_quaternion = Vector((0.0, 0.0, -1.0)).rotation_difference(d)
        return
    z = -d
    x = (Vector(x_axis) - z * Vector(x_axis).dot(z)).normalized()
    y = z.cross(x)
    obj.rotation_quaternion = Matrix((x, y, z)).transposed().to_quaternion()


TUBE_COLOUR, TUBE_LABEL = lookdev_colour.tube_choice(args.tubes)
log("tubes:", TUBE_LABEL)
tube_mat = OBJ["light.tube-1-over-crate"].active_material
tube_mat.name = "emit-tube"
failing_mat = tube_mat.copy()
failing_mat.name = "emit-tube-failing"
OBJ["light.tube-3-over-rack-failing"].data.materials[0] = failing_mat
tube5_mat = tube_mat.copy()
tube5_mat.name = "emit-tube-5"
OBJ["light.tube-5-inside-shutter"].data.materials[0] = tube5_mat

for spec_light in SPEC["lights"]:
    lid = spec_light["id"]
    if spec_light["kind"] != "twin-tube fluorescent fixture":
        continue
    cx, cy, cz = spec_light["centre"]["zUp"]
    along_x = spec_light["tubes"]["axis"]["zUp"] == "x"
    length = spec_light["tubes"]["length"]
    channel = spec_light["channel"] if spec_light["channel"] != "steady" else "steady"
    factor = LEVELS["failing_factor"] if channel == 1 else LEVELS["tube5_factor"] if lid.startswith("tube-5") else 1.0
    power = LEVELS["tube_area_w"] * factor
    size = dict(shape="RECTANGLE", size=length if along_x else 0.1, size_y=0.1 if along_x else length)
    obj = place_light(f"L.{lid}", "AREA", (cx, cy, cz - 0.025), channel, power, TUBE_COLOUR, spread=math.radians(120), **size)
    tag(obj, kind="tube")
    # Bare tubes also throw light up: a hot spot on the joists and deck that falls off across the
    # bay (the strongest "fluorescent basement" cue). Above the housing (top at ~2.93 m)
    up = place_light(f"L.{lid}-up", "AREA", (cx, cy, cz + 0.045), channel, power * LEVELS["tube_up_factor"], TUBE_COLOUR, rotation=(math.pi, 0.0, 0.0), spread=math.radians(170), **size)
    tag(up, kind="tube")
    mesh = OBJ.get(f"light.{lid}")
    if mesh:
        mesh.visible_shadow = False
        tag(mesh, channel=str(channel), kind="tube")
emissive(tube_mat, LEVELS["tube_mesh"], TUBE_COLOUR, camera=LEVELS["tube_mesh_camera"], kind="tube")
emissive(failing_mat, LEVELS["tube_mesh"] * LEVELS["failing_factor"], TUBE_COLOUR, camera=LEVELS["tube_mesh_camera"] * LEVELS["failing_factor"], kind="tube")
emissive(tube5_mat, LEVELS["tube_mesh"] * LEVELS["tube5_factor"], TUBE_COLOUR, camera=LEVELS["tube_mesh_camera"] * LEVELS["tube5_factor"], kind="tube")

pend = next(l for l in SPEC["lights"] if l["id"] == "pendant-bulb")
place_light("L.pendant-bulb", "POINT", tuple(pend["centre"]["zUp"]), 2, LEVELS["pendant_w"], {"kelvin": PENDANT_K}, shadow_soft_size=pend["size"]["sphereRadius"])
bulb_mat = emissive("light.pendant-bulb", LEVELS["pendant_mesh"], {"kelvin": PENDANT_K})
bulb = OBJ.get("light.pendant-bulb")
if bulb_mat:
    # A frosted bulb: brightest face-on, falling off to its rim, so it reads as glass, not a
    # flat white egg
    b = principled_of(bulb_mat)
    n = Nodes(bulb_mat, clear=False)
    n.x = -700
    lw = n.new("ShaderNodeLayerWeight")
    lw.inputs["Blend"].default_value = 0.45
    frost = n.map_range(lw.outputs["Facing"], 0.0, 1.0, 1.0, 0.35)
    val = n.new("ShaderNodeValue")
    val.name = "emit_plain"
    n.link(n.math("MULTIPLY", frost, val.outputs[0]), b.inputs["Emission Strength"])
    bulb_mat["frosted"] = 1
if bulb:
    bulb.visible_shadow = False  # the point light sits inside it
    bulb.visible_diffuse = False  # and does its lighting
    tag(bulb, channel="2")

# The wall screen (light channel 3): its picture lights the room like a ~300-nit panel; the
# camera sees the picture at the video's own brightness
screen_mat = emissive("wallscreen.picture", LEVELS["screen"], camera=LEVELS["screen_camera"])
if screen_mat:
    principled_of(screen_mat).inputs["Roughness"].default_value = 0.22
move_to("wallscreen.picture", 3)
SCREEN_TINT = (1.0, 0.74, 0.505)  # Lights.tsx SCREEN_STILL_TINT: the still's hue, linear
ws = SPEC["screens"]["wallScreen"]["picture"]
scx, scy, scz = ws["centre"]["zUp"]
if not args.no_bias_light:
    # A bias strip on the panel's back, 2.2 cm off the brick, facing the wall: the coloured halo
    # round the screen (channel 3, so it follows the video at runtime). Inset 5 cm from the edges
    back_y = 3.478
    hw, hh = ws["width"] / 2 + 0.02 - 0.05, ws["height"] / 2 + 0.03 - 0.05
    for name, loc, sx, sy in (
        ("top", (scx, back_y, scz + hh), 2 * hw, 0.012),
        ("bottom", (scx, back_y, scz - hh), 2 * hw, 0.012),
        ("left", (scx - hw, back_y, scz), 0.012, 2 * hh),
        ("right", (scx + hw, back_y, scz), 0.012, 2 * hh),
    ):
        place_light(f"L.wallscreen-bias-{name}", "AREA", loc, 3, LEVELS["bias_w"] * (sx + sy) / (2 * hw + 0.012), {"rgb": SCREEN_TINT}, rotation=(math.pi / 2, 0.0, 0.0), shape="RECTANGLE", size=sx, size_y=sy)

# The CRT: its static as the camera sees it, and a steady cool spill onto its stand, the floor
# and the TV corner (not a light channel; a CRT's phosphor white reads blue against the tubes)
emissive("crt.screen", LEVELS["crt"], {"kelvin": CRT_K}, keep_base_colour=1)
crt_s = SPEC["screens"]["crt"]["picture"]
crt_n = Vector(crt_s["facing"]["zUp"]).normalized()
crt_c = Vector(crt_s["centre"]["zUp"]) + crt_n * 0.03
crt_light = place_light("L.crt-spill", "AREA", tuple(crt_c), "steady", LEVELS["crt_area_w"], {"kelvin": CRT_K}, shape="RECTANGLE", size=crt_s["width"] * 0.95, size_y=crt_s["height"] * 0.95, spread=math.radians(150))
face_light(crt_light, crt_n)
emissive("stereo.lcd", LEVELS["vfd"])
for name in ("crt.screen", "stereo.lcd", "accessory.led-strips", "rack.led-bar-diffuser"):
    move_to(name, "steady")

led = next(l for l in SPEC["lights"] if l["id"] == "accessory-led-frame")
led_rgb = {"rgb": tuple(led["colour"]["linear"])}
emissive("accessory.led-strips", LEVELS["led_frame_light"], led_rgb, camera=LEVELS["led_frame"])
# The strips themselves are 6-12 mm wide: thin area lights do their lighting (the site paints
# this wash into the board's picture, which the export stripped)
board = OBJ.get("accessory.pegboard")
board_y = min(v.co.y for v in board.data.vertices) if board else 3.44
for strip in led["strips_yUp"]:
    x, y3, z3 = strip["centre"]
    if strip["name"] == "top":
        # 2 cm off the board, pointing down and tipped 12 deg into it: the light grazes the
        # board, so its holes and the merch catch a warm falloff from the top
        place_light("L.pegboard-led-top", "AREA", (x, board_y - 0.02, y3 - 0.01), "steady", LEVELS["led_top_area_w"], led_rgb, rotation=(math.radians(12), 0.0, 0.0), shape="RECTANGLE", size=strip["size"][0], size_y=0.012)
    elif strip["name"].startswith("under-shelf"):
        place_light(f"L.pegboard-led-{strip['name']}", "AREA", (x, -z3, y3 - 0.006), "steady", LEVELS["led_shelf_area_w"], led_rgb, shape="RECTANGLE", size=strip["size"][0], size_y=0.012)
bar = next(l for l in SPEC["lights"] if l["id"] == "rack-bay-led-bar")
emissive("rack.led-bar-diffuser", LEVELS["rack_bar_mesh"] * 3.0, {"rgb": tuple(bar["colour"]["linear"])}, camera=LEVELS["rack_bar_mesh"])
bx, by, bz = bar["centre"]["zUp"]
place_light("L.rack-bay-led-bar", "AREA", (bx, by, bz - 0.006), "steady", LEVELS["rack_bar_area_w"], {"rgb": tuple(bar["colour"]["linear"])}, shape="RECTANGLE", size=0.03, size_y=3.6)

# The new-release display (sold covers): an edge-lit header strip along its top front edge, warm
# LED like the pegboard's, washing down over the covers
stand, covers = OBJ.get("newrelease.stand"), OBJ.get("newrelease.covers")
if stand and covers:
    Mc = covers.matrix_world
    nsum = Vector()
    for poly in covers.data.polygons:
        nsum += (Mc.to_3x3() @ poly.normal) * poly.area
    facing = Vector((nsum.x, nsum.y, 0.0)).normalized()
    across = Vector((-facing.y, facing.x, 0.0))
    pts = [stand.matrix_world @ v.co for v in stand.data.vertices]
    top = max(p.z for p in pts)
    centre = sum(pts, Vector()) / len(pts)
    head = Vector((centre.x, centre.y, top + 0.008)) + facing * 0.07
    bm = bmesh.new()
    box_mesh(bm, (-0.21, -0.008, -0.006), (0.21, 0.008, 0.006))
    strip = object_from_bmesh("newrelease.header-led", bm, col_export)
    strip.matrix_world = Matrix.Translation(head) @ Matrix.Rotation(math.atan2(across.y, across.x), 4, "Z")
    hm = new_material("emit-header-led")
    n = Nodes(hm)
    hb = n.principled(**{"Base Color": (1.0, 0.95, 0.84, 1.0), "Emission Color": (1.0, 0.95, 0.84, 1.0), "Emission Strength": 1.0, "Roughness": 0.5})
    n.output(hb.outputs["BSDF"])
    strip.data.materials.append(hm)
    strip.visible_shadow = False
    tag(strip, channel="steady", emitter=True, note="look-dev addition: an edge-lit header strip on the new-release display")
    emissive(hm, LEVELS["header_mesh"] * 2.0, led_rgb, camera=LEVELS["header_mesh"])
    hl = place_light("L.newrelease-header", "AREA", tuple(head - Vector((0, 0, 0.01))), "steady", LEVELS["header_area_w"], led_rgb, shape="RECTANGLE", size=0.4, size_y=0.012, spread=math.radians(130))
    face_light(hl, -facing * 0.75 + Vector((0, 0, -1.0)), across)
    log(f"new-release header strip at {tuple(round(c, 3) for c in head)}, facing {tuple(round(c, 2) for c in facing)}")

# The sodium street lamp: a cut-off head pointing down (street lights don't throw sideways), so
# it lights the sidewalk and facade and only a wedge comes in under the shutter onto the threshold
sod = next(l for l in SPEC["lights"] if l["id"] == "sodium-street-light")
place_light("L.sodium-street-light", "SPOT", tuple(sod["centre"]["zUp"]), "steady", LEVELS["sodium_w"], {"kelvin": SODIUM_K}, shadow_soft_size=0.2, spot_size=math.radians(LEVELS["sodium_cone_deg"]), spot_blend=0.45)

scene["white_point_k"] = args.white_point
scene["light_gain"] = LIGHT_GAIN
scene["levels"] = json.dumps(LEVELS)
lookdev_colour.set_tubes(scene, args.tubes)
lookdev_colour.apply(scene)
log(f"light colours applied (camera white point {args.white_point:.0f} K)")

# The arcade cabinet's stand-in (plan 3.2 step 10: reserved in the first bake, shadow-casting)
col_reserved = new_collection("reserved")
arc = SPEC["reserved"]["arcadeCabinet"]
size = arc["size"]
bm = bmesh.new()
box_mesh(bm, (-size["width"] / 2, -size["depth"] / 2, -size["height"] / 2), (size["width"] / 2, size["depth"] / 2, size["height"] / 2))
standin = object_from_bmesh("reserved.arcade-cabinet-standin", bm, col_reserved)
bevel(standin, 0.004, 2)
standin.location = tuple(arc["proposedStandIn"]["centre"]["zUp"])
standin.rotation_euler = (0.0, 0.0, math.radians(arc["proposedStandIn"]["yawDeg"]))
mat = new_material("standin-matte")
n = Nodes(mat)
n.output(n.principled(**{"Base Color": (0.05, 0.05, 0.052, 1.0), "Roughness": 0.55}).outputs["BSDF"])
standin.data.materials.append(mat)
# Off for render: baked into the steady layer it would put a cabinet's shadow on the TV corner
# from phase 2 until the cabinet ships in phase 6. The bake renders it as its own occlusion layer
# (steady with it / without it), kept off until then; render_lookdev.py --standin shows it
standin.hide_render = True
tag(standin, note="arcade cabinet stand-in (0.66 x 0.80 x 1.78 m, yaw -12 deg); the real cabinet is phase 6", bake="separate occlusion layer, off until phase 6")

# ── Albedo floor ─────────────────────────────────────────────────────────────────────────
# The site's darkest colours (#151815 is 0.008 linear) are darker than almost any real material
# and soak up the bounce light in Cycles. Plain and vertex-colour albedos are floored at 0.03
# linear luminance, keeping their hue. Pictures (anything sold, posters, screens) and emitters
# are left alone
SOLD_MATS = {m.name for o in bpy.data.objects if o.type == "MESH" and (o.get("sold") or o.get("picture")) for m in o.data.materials if m}
floored = []


def floor_albedo(mat):
    b = principled_of(mat)
    if b is None or "base_strength" in mat.keys() or mat.name in SOLD_MATS or mat.name.startswith(("posters", "screen", "standin")):
        return False
    s_in = b.inputs["Base Color"]
    if not s_in.links:
        c = tuple(s_in.default_value)[:3]
        l = lum(c)
        if l >= ALBEDO_FLOOR:
            return False
        k = ALBEDO_FLOOR / max(l, 1e-4)
        s_in.default_value = (*(min(1.0, max(x * k, ALBEDO_FLOOR * 0.5)) for x in c), 1.0)
        return True
    src = s_in.links[0].from_node
    if src.type not in ("VERTEX_COLOR", "ATTRIBUTE", "MIX", "MIX_RGB") and not (src.type == "RGB"):
        return False
    if any(nd.type == "TEX_IMAGE" for nd in mat.node_tree.nodes) and src.type in ("MIX", "MIX_RGB"):
        return False
    n = Nodes(mat, clear=False)
    n.x = -700
    sock_in = s_in.links[0].from_socket
    l = n.bw(sock_in)
    k = n.math("MINIMUM", n.math("DIVIDE", ALBEDO_FLOOR, n.math("MAXIMUM", l, 0.004)), 8.0)
    k = n.math("MAXIMUM", k, 1.0)
    scaled = n.mix(1.0, sock_in, n.combine(k, k, k), "MULTIPLY")
    vm = n.new("ShaderNodeVectorMath", operation="MAXIMUM")
    n.link(scaled, vm.inputs[0])
    vm.inputs[1].default_value = (ALBEDO_FLOOR * 0.5,) * 3
    n.link(vm.outputs["Vector"], s_in)
    return True


for mat in bpy.data.materials:
    if mat.node_tree and floor_albedo(mat):
        floored.append(mat.name)
log(f"albedo floor {ALBEDO_FLOOR}: {len(floored)} materials ({', '.join(sorted(floored))})")

# ── World ────────────────────────────────────────────────────────────────────────────────
world = bpy.data.worlds.new("night")
scene.world = world
if world.node_tree is None:
    world.use_nodes = True
bg = next(nd for nd in world.node_tree.nodes if nd.type == "BACKGROUND")
bg.inputs["Color"].default_value = (*LEVELS["sky"], 1.0)
bg.inputs["Strength"].default_value = 1.0

# ── 5. Cameras ───────────────────────────────────────────────────────────────────────────
col_cams = new_collection("cameras")


def camera(name, location, rotation_quat, angle_y, res, clip=(0.05, 40.0)):
    data = bpy.data.cameras.new(name)
    data.sensor_fit = "VERTICAL"
    data.sensor_height = 24.0
    data.angle_y = angle_y
    data.clip_start, data.clip_end = clip
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = rotation_quat
    obj["res_x"], obj["res_y"] = res
    col_cams.objects.link(obj)
    return obj


def look_at(location, target):
    direction = Vector(target) - Vector(location)
    return direction.to_track_quat("-Z", "Y")


cams = SPEC["cameras"]
# Aimed from the spec's position and target (look_at), not its rounded quaternion
c = cams["desktopOverview"]
camera("CAM_desktop_overview", c["zUp"]["location"], look_at(c["zUp"]["location"], c["zUp"]["target"]), c["blender"]["angle_y_rad"], (1920, 1200), (c["clip"]["start"], c["clip"]["end"]))
c = cams["phoneOverview"]
camera("CAM_phone_overview", c["zUp"]["location"], look_at(c["zUp"]["location"], c["zUp"]["target"]), c["blender"]["angle_y_rad"], (1170, 2532), (c["clip"]["start"], c["clip"]["end"]))
# The back wall for judging materials: the tag over the pegboard, Malcolm X, the screen and
# the Black Panther Party collage, the camo band and the stereo under them
detail_loc, detail_target = (-0.62, -0.3, 1.66), (-0.66, Y1, 1.98)
camera("CAM_detail_screen_wall", detail_loc, look_at(detail_loc, detail_target), math.radians(45.0), (1600, 1000))
scene.camera = bpy.data.objects["CAM_desktop_overview"]

# ── 6. Render defaults ───────────────────────────────────────────────────────────────────
scene.render.engine = "CYCLES"
cy = scene.cycles
cy.device = "GPU"
cy.samples = 384
cy.use_adaptive_sampling = True
cy.adaptive_threshold = 0.012
cy.use_denoising = True
cy.denoiser = "OPENIMAGEDENOISE"
cy.denoising_input_passes = "RGB_ALBEDO_NORMAL"
cy.denoising_prefilter = "ACCURATE"
cy.denoising_use_gpu = True
cy.use_light_tree = True
cy.max_bounces = 10
cy.diffuse_bounces = 4
cy.glossy_bounces = 4
cy.transmission_bounces = 6
cy.transparent_max_bounces = 48
cy.caustics_reflective = False
cy.caustics_refractive = False
cy.sample_clamp_indirect = 6.0
cy.blur_glossy = 0.5
scene.render.film_transparent = False
scene.render.resolution_x, scene.render.resolution_y = 1920, 1200
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_depth = "8"
scene.display_settings.display_device = "sRGB"
vs = scene.view_settings
# The site's own tone mapping (three.js NeutralToneMapping is Khronos PBR Neutral) at the site's
# exposure: what is approved here is what the bake will show, with no look or exposure trick
vs.view_transform = "Khronos PBR Neutral"
vs.look = "None"
vs.exposure = VIEW_EXPOSURE
vs.gamma = 1.0

# The High tier's grade (plan 3.4: teal-leaning shadows, warm highlights) as a split-tone in
# scene linear, before the view transform. It only touches the ends of the range: a teal tint and
# a small teal lift under a smooth shadow mask, a warm gain under a smooth highlight mask, and
# nothing across all tones. These numbers are what the High tier's post pass reproduces (Mid, Low
# and phones get no grade); render_lookdev.py writes the ungraded image from the same render
GRADE = {
    "shadow_luma": [0.0, 0.07],  # scene-linear luma (at exposure 0): full teal at 0, none above 0.07
    "shadow_tint": [0.85, 1.0, 1.12],  # multiplied in the shadows
    "shadow_lift": [0.0, 0.0026, 0.005],  # added in the shadows (linear)
    "highlight_luma": [0.22, 0.9],  # none below 0.22, full warmth above 0.9
    "highlight_gain": [1.06, 1.0, 0.9],
}
grade = bpy.data.node_groups.new("lookdev_grade", "CompositorNodeTree")
grade.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
g = grade.nodes
g_rl = g.new("CompositorNodeRLayers")
g_out = g.new("NodeGroupOutput")
luma = g.new("CompositorNodeRGBToBW")
grade.links.new(g_rl.outputs["Image"], luma.inputs[0])
ev = 2.0 ** VIEW_EXPOSURE


def g_mask(lo_hi, to_min, to_max):
    node = g.new("ShaderNodeMapRange")
    node.interpolation_type = "SMOOTHSTEP"
    node.clamp = True
    grade.links.new(luma.outputs[0], node.inputs["Value"])
    node.inputs["From Min"].default_value = lo_hi[0] / ev
    node.inputs["From Max"].default_value = lo_hi[1] / ev
    node.inputs["To Min"].default_value = to_min
    node.inputs["To Max"].default_value = to_max
    return node.outputs["Result"]


def g_mix(blend, fac, image, colour):
    node = g.new("ShaderNodeMix")
    node.data_type = "RGBA"
    node.blend_type = blend
    grade.links.new(fac, sock(node, "Factor_Float"))
    grade.links.new(image, sock(node, "A_Color"))
    sock(node, "B_Color").default_value = (*colour, 1.0)
    return sock(node, "Result_Color", True)


shadow = g_mask(GRADE["shadow_luma"], 1.0, 0.0)
high = g_mask(GRADE["highlight_luma"], 0.0, 1.0)
img = g_mix("MULTIPLY", shadow, g_rl.outputs["Image"], GRADE["shadow_tint"])
img = g_mix("ADD", shadow, img, tuple(x / ev for x in GRADE["shadow_lift"]))
img = g_mix("MULTIPLY", high, img, GRADE["highlight_gain"])
grade.links.new(img, g_out.inputs[0])
scene.compositing_node_group = grade
scene.render.use_compositing = True
scene["grade"] = json.dumps(GRADE)
scene["view"] = json.dumps({"view_transform": vs.view_transform, "look": vs.look, "exposure": vs.exposure})

# ── Save ─────────────────────────────────────────────────────────────────────────────────
for o in bpy.data.objects:
    o.select_set(False)
out = Path(args.out)
out.parent.mkdir(parents=True, exist_ok=True)
bpy.context.preferences.filepaths.save_version = 0  # no room.blend1 next to it (disk is tight)
bpy.ops.wm.save_as_mainfile(filepath=str(out), compress=True, relative_remap=True)
stale = out.with_suffix(".blend1")
if stale.exists():
    stale.unlink()
tris = 0
deps = bpy.context.evaluated_depsgraph_get()
for o in scene.objects:
    if o.type == "MESH" and not o.hide_render and o.visible_get():
        tris += sum(len(p.vertices) - 2 for p in o.data.polygons)
log(f"saved {out} ({out.stat().st_size / 1e6:.1f} MB), {tris} render triangles, tubes {TUBE_LABEL}")
