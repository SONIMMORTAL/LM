"""The site's camera poses (room-spec.json + the stations.ts rules) and the camera ray probe the
lightmap atlas is sized from (bake spec section 4.2). Used by bake_lightmaps.py inside Blender.

87 poses: the desktop overview at four aspects and +-3 deg parallax, the desktop and phone
entrance (the phone one with the front wall cut away), the phone overview, the 8 stations with
+-12 deg orbit corners, a portrait-phone version and 3 glide points from the overview, and the
close shots (tv-watch, book, magazine, rack close-up)."""

import json
import math
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

REPO = Path(__file__).resolve().parents[3]
SPEC = json.load(open(REPO / "local-assets/room/blender/export/room-spec.json"))


def look(loc, tgt):
    loc, tgt = Vector(loc), Vector(tgt)
    f = (tgt - loc).normalized()
    r = f.cross(Vector((0, 0, 1))).normalized()
    u = r.cross(f)
    return loc, f, r, u


def orbit(loc, tgt, daz, dpol):
    loc, tgt = Vector(loc), Vector(tgt)
    v = loc - tgt
    v = Matrix.Rotation(math.radians(daz), 3, "Z") @ v
    axis = v.cross(Vector((0, 0, 1))).normalized()
    v = Matrix.Rotation(math.radians(dpol), 3, axis) @ v
    return tuple(tgt + v), tuple(tgt)


def z3(p):  # three (x, y, z) -> Blender
    return (p[0], -p[2], p[1])


def clamp_box(p):
    return (max(-4.3, min(4.3, p[0])), max(-5.8, min(3.3, p[1])), max(0.3, min(3.0, p[2])))


def build_poses():
    """[(label, kind, loc, tgt, vfov_deg, aspect, hide_front)]"""
    poses = []
    dov = SPEC["cameras"]["desktopOverview"]["zUp"]
    for asp in (1.6, 16 / 9, 4 / 3, 2.37):
        fov = min(56, max(40, math.degrees(2 * math.atan(3.95 / 4.8 / asp))))
        poses.append((f"overview@{asp:.2f}", "desktop", dov["location"], dov["target"], fov, asp, False))
    for daz, dpol in ((3, 0), (-3, 0), (0, 3), (0, -3)):
        l, t = orbit(dov["location"], dov["target"], daz, dpol)
        poses.append((f"overview-parallax{daz},{dpol}", "desktop", l, t, 54.44, 1.6, False))
    poses.append(("entrance-desktop", "desktop", z3((0, 1.7, 5.6)), z3((0, 1.2, 0)), 52.5, 1.6, False))
    pov = SPEC["cameras"]["phoneOverview"]["zUp"]
    poses.append(("overview-phone", "phone", pov["location"], pov["target"], 55, 0.4621, False))
    poses.append(("entrance-phone", "phone", z3((0, 3.2, 5.6)), z3((0, 0.9, 0)), 55, 0.4621, True))
    for name, s in SPEC["cameras"]["stations"].items():
        if name == "entrance":
            continue
        loc, tgt = s["zUp"]["location"], s["zUp"]["target"]
        poses.append((f"station-{name}", "desktop", loc, tgt, 40, 1.6, False))
        for daz, dpol in ((12, 0), (-12, 0), (0, 12), (0, -12)):
            l, t = orbit(loc, tgt, daz, dpol)
            poses.append((f"station-{name}-orbit{daz},{dpol}", "desktop", clamp_box(l), t, 40, 1.6, False))
        d = Vector(loc) - Vector(tgt)
        poses.append((f"phone-{name}", "phone", clamp_box(tuple(Vector(tgt) + d * 1.45)), tgt, 55, 0.4621, False))
        for t_ in (0.25, 0.5, 0.75):
            gl = Vector(dov["location"]).lerp(Vector(loc), t_)
            gt = Vector(dov["target"]).lerp(Vector(tgt), t_)
            poses.append((f"glide-{name}@{t_}", "desktop", clamp_box(tuple(gl)), tuple(gt), 47, 1.6, False))
    crt = SPEC["screens"]["crt"]["picture"]
    c = Vector(crt["centre"]["zUp"])
    n = Vector(crt["facing"]["zUp"]).normalized()
    poses.append(("close-tv-watch", "desktop", tuple(c + n * 0.73), tuple(c), 40, 1.6, False))
    for nm, x in (("close-book", -0.27), ("close-mag", 0.26)):
        tgt = Vector((x, -0.19, 0.47))
        loc = tgt + Vector((0, -0.64 * math.cos(math.radians(62)), 0.64 * math.sin(math.radians(62))))
        poses.append((nm, "desktop", tuple(loc), tuple(tgt), 40, 1.6, False))
    poses.append(("close-rack", "desktop", (-2.57, 1.53, 1.4), (-4.07, 1.53, 1.36), 40, 1.6, False))
    return poses


POSES = build_poses()


def probe(scene, front_names, res={"desktop": (224, 140), "phone": (96, 208)}):
    """Ray-cast every pose. Returns {object name: {"faces": set, "face_rho": {face: [px/m at 1000 px tall]}}}"""
    stats = {}
    front = [bpy.data.objects[n] for n in front_names if n in bpy.data.objects]
    for label, kind, loc, tgt, vfov, asp, hide_front in POSES:
        for o in front:
            o.hide_viewport = hide_front
        bpy.context.view_layer.update()
        deps = bpy.context.evaluated_depsgraph_get()
        w, h = res[kind]
        p, f, r, u = look(loc, tgt)
        th = math.tan(math.radians(vfov) / 2)
        tw = th * asp
        for j in range(h):
            y = (1 - 2 * (j + 0.5) / h) * th
            for i in range(w):
                x = (2 * (i + 0.5) / w - 1) * tw
                d = (f + r * x + u * y).normalized()
                hit, hp, _hn, fi, ob, _ = scene.ray_cast(deps, p, d, distance=40.0)
                if not hit:
                    continue
                s = stats.setdefault(ob.name, {"faces": set(), "face_rho": {}})
                s["faces"].add(fi)
                s["face_rho"].setdefault(fi, []).append(1000.0 / (2 * (hp - p).length * th))
    for o in front:
        o.hide_viewport = False
    bpy.context.view_layer.update()
    return stats
