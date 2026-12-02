"""Build the Offroad Explorer trucks in Blender and export GLB models.

Run headless:
    blender -b -P tools/blender/build_trucks.py

Coordinates (Blender): +X right, +Y forward, +Z up. The exporter converts to
glTF's Y-up, so a body point maps to the game's art space (forward = -Z) with
no extra rotation; the game rotates the body group by PI to face physics +Z.

Outputs games/offroad/assets/models/<id>.glb and artifacts/blender-<id>.png.
"""

import math
import os
import sys

import bpy
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(ROOT, "games", "offroad", "assets", "models")
SHOT_DIR = os.path.join(ROOT, "artifacts")

# ---------------------------------------------------------------- utilities


def srgb(hex_value):
    def channel(c):
        c = c / 255.0
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r = (hex_value >> 16) & 0xFF
    g = (hex_value >> 8) & 0xFF
    b = hex_value & 0xFF
    return (channel(r), channel(g), channel(b), 1.0)


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.curves, bpy.data.lights, bpy.data.cameras):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def material(name, color, rough=0.5, metal=0.0, emit=None, emit_strength=0.0, alpha=1.0):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = alpha
    if emit is not None:
        bsdf.inputs["Emission Color"].default_value = emit
        bsdf.inputs["Emission Strength"].default_value = emit_strength
    if alpha < 1.0:
        mat.blend_method = "BLEND"
    return mat


def _finish(obj, mat, bevel, segments=2):
    obj.data.materials.append(mat)
    if bevel > 0:
        mod = obj.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = segments
        mod.limit_method = "ANGLE"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return obj


def box(name, size, loc, mat, bevel=0.02, rot=(0, 0, 0), segments=2):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    return _finish(obj, mat, bevel, segments)


def cyl(name, radius, depth, loc, mat, axis="X", verts=20, bevel=0.0, rot_extra=0.0):
    rot = {"X": (0, math.pi / 2, 0), "Y": (math.pi / 2, 0, 0), "Z": (0, 0, 0)}[axis]
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot
    )
    obj = bpy.context.object
    obj.name = name
    if rot_extra:
        obj.rotation_euler.rotate_axis("X", rot_extra)
    return _finish(obj, mat, bevel)


def tube(name, a, b, radius, mat, verts=12):
    a, b = Vector(a), Vector(b)
    delta = b - a
    length = delta.length
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=verts, radius=radius, depth=length, location=(a + b) * 0.5
    )
    obj = bpy.context.object
    obj.name = name
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = delta.to_track_quat("Z", "Y")
    return _finish(obj, mat, 0.0)


def arch(name, radius, half_width, thickness, x, y, z, mat, seg=16):
    """Curved wheel-arch band standing proud of the body side."""
    verts = []
    for i in range(seg + 1):
        angle = math.pi * i / seg
        cy, cz = math.cos(angle), math.sin(angle)
        for offset, width in ((0.0, -half_width), (thickness, -half_width),
                              (thickness, half_width), (0.0, half_width)):
            verts.append((x + width, y + cy * (radius + offset), z + cz * (radius + offset)))
    faces = []
    for i in range(seg):
        a0, a1 = i * 4, (i + 1) * 4
        for k in range(4):
            k2 = (k + 1) % 4
            faces.append((a0 + k, a0 + k2, a1 + k2, a1 + k))
    faces.append((0, 1, 2, 3))
    last = seg * 4
    faces.append((last + 3, last + 2, last + 1, last))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.validate()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    return _finish(obj, mat, 0.01)


def join_objects(objects, name):
    if not objects:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    joined = bpy.context.object
    joined.name = name
    return joined


def join_by_material(objects, prefix):
    groups = {}
    for obj in objects:
        key = obj.data.materials[0].name if obj.data.materials else "none"
        groups.setdefault(key, []).append(obj)
    joined = []
    for key, items in groups.items():
        joined.append(join_objects(items, f"{prefix}_{key}"))
    return joined


# ---------------------------------------------------------------- the wheels


def build_wheel(radius, width, mat_rubber, mat_rim, mat_steel):
    parts = []
    # Tyre carcass: a fat torus reads as a rounded off-road tyre.
    bpy.ops.mesh.primitive_torus_add(
        major_radius=radius - width * 0.34,
        minor_radius=width * 0.42,
        major_segments=28,
        minor_segments=14,
        location=(0, 0, 0),
        rotation=(0, math.pi / 2, 0),
    )
    tyre = bpy.context.object
    tyre.name = "tyre"
    parts.append(_finish(tyre, mat_rubber, 0.0))

    # Tread blocks, alternating left/right shoulders.
    for i in range(26):
        angle = (i / 26.0) * math.pi * 2
        offset = width * 0.2 if i % 2 else -width * 0.2
        bpy.ops.mesh.primitive_cube_add(
            size=1.0,
            location=(offset, math.cos(angle) * radius * 0.97, math.sin(angle) * radius * 0.97),
            rotation=(angle, 0, 0),
        )
        lug = bpy.context.object
        lug.name = f"lug{i}"
        lug.scale = (width * 0.42, radius * 0.13, radius * 0.055)
        parts.append(_finish(lug, mat_rubber, 0.006))

    # Rim barrel, face and spokes.
    parts.append(cyl("rim_barrel", radius * 0.62, width * 0.8, (0, 0, 0), mat_rim, "X", 20))
    for side in (-1, 1):
        parts.append(
            cyl(f"rim_face{side}", radius * 0.6, 0.04, (side * width * 0.36, 0, 0),
                mat_rim, "X", 20)
        )
        for i in range(6):
            angle = (i / 6.0) * math.pi * 2
            bpy.ops.mesh.primitive_cube_add(
                size=1.0,
                location=(side * width * 0.4,
                          math.cos(angle) * radius * 0.34,
                          math.sin(angle) * radius * 0.34),
                rotation=(angle, 0, 0),
            )
            spoke = bpy.context.object
            spoke.name = f"spoke{i}"
            spoke.scale = (0.045, radius * 0.4, radius * 0.085)
            parts.append(_finish(spoke, mat_rim, 0.006))
    parts.append(cyl("hub", radius * 0.2, width * 0.9, (0, 0, 0), mat_steel, "X", 12))
    parts.append(cyl("disc", radius * 0.45, 0.04, (0, 0, 0), mat_steel, "X", 18))
    return join_objects(parts, "wheel")


# ---------------------------------------------------------------- trucks


def base_frame(parts, P, trim, steel):
    z = P["frame_z"]
    for sx in (-1, 1):
        parts.append(box(f"rail{sx}", (0.12, P["L"] * 0.88, 0.16),
                         (sx * P["W"] * 0.31, 0, z), trim, 0.015))
    for i, y in enumerate((-P["L"] * 0.32, 0, P["L"] * 0.32)):
        parts.append(box(f"cross{i}", (P["W"] * 0.62, 0.1, 0.1), (0, y, z), trim, 0.01))
    return parts


def wheels_and_arches(parts, P, paint, trim, rubber):
    for sx in (-1, 1):
        for sy in (-1, 1):
            y = sy * P["base"] / 2
            # Chunky painted flare arch over each tyre.
            parts.append(
                arch(f"flare{sx}{sy}", P["radius"] * 1.1, 0.13, 0.1,
                     sx * (P["W"] * 0.5 - 0.02), y, P["hub_z"], paint)
            )
            # Mud flap behind each wheel.
            parts.append(
                box(f"flap{sx}{sy}", (P["radius"] * 0.55, 0.03, P["radius"] * 0.42),
                    (sx * (P["track"] / 2 - 0.06), y - sy * (P["radius"] * 1.02),
                     P["hub_z"] - P["radius"] * 0.68), rubber, 0.008)
            )
    return parts


def front_end(parts, P, paint, trim, chrome, steel, glass, paint_dark):
    front = P["front"]
    belt = P["belt_z"]
    grille_w = P["W"] * 0.62
    # Grille recess and slats.
    parts.append(box("grille", (grille_w, 0.06, P["radius"] * 0.62),
                     (0, front + 0.01, belt - P["radius"] * 0.62), trim, 0.01))
    for i in range(5):
        z = belt - P["radius"] * 0.78 + i * P["radius"] * 0.16
        parts.append(box(f"slat{i}", (grille_w * 0.92, 0.03, 0.035), (0, front + 0.045, z),
                         chrome, 0.005))
    # Headlights in bezels, plus amber indicators.
    for sx in (-1, 1):
        parts.append(cyl(f"bezel{sx}", P["radius"] * 0.33, 0.05,
                         (sx * P["W"] * 0.33, front + 0.02, belt - P["radius"] * 0.12),
                         chrome, "Y", 16))
        parts.append(cyl(f"head{sx}", P["radius"] * 0.27, 0.08,
                         (sx * P["W"] * 0.33, front + 0.05, belt - P["radius"] * 0.12),
                         P["mat_head"], "Y", 16))
        parts.append(box(f"ind{sx}", (0.1, 0.04, 0.09),
                         (sx * P["W"] * 0.45, front + 0.02, belt - P["radius"] * 0.72),
                         P["mat_amber"], 0.01))
    # Steel bumper with recovery points and a skid plate.
    parts.append(box("bumperF", (P["W"] * 0.98, 0.16, P["radius"] * 0.34),
                     (0, front + 0.06, P["frame_z"] + P["radius"] * 0.05), trim, 0.03))
    for sx in (-1, 1):
        parts.append(cyl(f"tow{sx}", 0.045, 0.12,
                         (sx * P["W"] * 0.3, front + 0.14, P["frame_z"]), steel, "Y", 10))
    parts.append(box("skid", (P["W"] * 0.5, 0.42, 0.06),
                     (0, front - 0.16, P["frame_z"] - 0.1), steel, 0.02))
    # Hood.
    hood_len = P["hood_len"]
    parts.append(box("hood", (P["W"] * 0.82, hood_len, 0.14),
                     (0, front - hood_len / 2 - 0.06, belt - 0.03), paint, 0.05))
    for sx in (-1, 1):
        parts.append(box(f"hoodrib{sx}", (0.05, hood_len * 0.8, 0.04),
                         (sx * P["W"] * 0.2, front - hood_len / 2 - 0.06, belt + 0.05),
                         paint_dark, 0.01))
    parts.append(box("cowl", (P["W"] * 0.8, 0.14, 0.08),
                     (0, front - hood_len - 0.1, belt + 0.03), trim, 0.02))
    return parts


def greenhouse(parts, P, paint, trim, glass, style):
    belt = P["belt_z"]
    roof = P["roof_z"]
    front = P["cab_front"]
    back = P["cab_back"]
    height = max(0.22, roof - belt)
    length = abs(front - back)
    mid = (front + back) / 2
    skin = P["W"] * 0.45
    # Solid cabin shell so the truck never reads as hollow.
    parts.append(box("cabin", (P["W"] * 0.9, length, height), (0, mid, belt + height / 2),
                     paint, 0.05))
    # Glazing sits just proud of the shell, so it catches light and reads as glass.
    for sx in (-1, 1):
        parts.append(box(f"sideglass{sx}", (0.025, length * 0.84, height * 0.6),
                         (sx * (skin + 0.012), mid, belt + height * 0.6), glass, 0.006))
    parts.append(box("windshield", (P["W"] * 0.78, 0.035, height * 0.8),
                     (0, front + 0.02, belt + height * 0.56), glass, 0.008,
                     rot=(math.radians(20), 0, 0)))
    parts.append(box("rearwindow", (P["W"] * 0.74, 0.035, height * 0.55),
                     (0, back - 0.015, belt + height * 0.6), glass, 0.008))
    # Pillars proud of the glass.
    for sx in (-1, 1):
        parts.append(box(f"apil{sx}", (0.055, 0.09, height), (sx * skin, front, belt + height / 2),
                         trim, 0.012))
        parts.append(box(f"cpil{sx}", (0.07, 0.09, height), (sx * skin, back, belt + height / 2),
                         trim, 0.012))
        parts.append(box(f"bpil{sx}", (0.045, 0.06, height),
                         (sx * skin, mid + length * 0.12, belt + height / 2), trim, 0.008))
    # Roof cap with a drip rail.
    parts.append(box("roofcap", (P["W"] * 0.93, length + 0.06, 0.06), (0, mid, roof), paint, 0.03))
    # Interior: two seats and a dash, visible through the glass.
    parts.append(box("dash", (P["W"] * 0.74, 0.2, 0.16), (0, front - 0.16, belt + 0.1),
                     trim, 0.02))
    for sx in (-1, 1):
        parts.append(box(f"seat{sx}", (P["W"] * 0.28, 0.42, 0.12),
                         (sx * P["W"] * 0.2, mid - 0.08, belt + 0.1), trim, 0.03))
        parts.append(box(f"back{sx}", (P["W"] * 0.28, 0.09, 0.4),
                         (sx * P["W"] * 0.2, mid - 0.28, belt + 0.28), trim, 0.03))
    return parts


def paint_dark_for(P):
    return P["mat_paint_dark"]


def roof_rack(parts, P, trim, steel):
    roof = P["roof_z"]
    front = P["cab_front"]
    back = P["cab_back"]
    half = P["W"] * 0.4
    for sx in (-1, 1):
        tube(f"rackrail{sx}", (sx * half, front, roof + 0.06), (sx * half, back, roof + 0.06),
             0.025, steel)
    for i, y in enumerate((front, back, (front + back) / 2)):
        tube(f"rackbar{i}", (-half, y, roof + 0.06), (half, y, roof + 0.06), 0.022, steel)
    # Light bar across the front of the rack.
    parts.append(box("lightbar", (P["W"] * 0.62, 0.09, 0.1),
                     (0, front - 0.02, roof + 0.16), trim, 0.02))
    for i in range(4):
        x = (i - 1.5) * P["W"] * 0.15
        parts.append(cyl(f"spot{i}", 0.055, 0.05, (x, front - 0.08, roof + 0.16),
                         P["mat_head"], "Y", 12))
    # Snorkel up the A pillar.
    tube("snorkel", (half + 0.04, front - 0.28, P["frame_z"] + 0.1),
         (half + 0.04, front - 0.06, roof + 0.12), 0.055, trim)
    parts.append(box("snorkel_head", (0.1, 0.18, 0.09), (half + 0.04, front - 0.03, roof + 0.16),
                     trim, 0.02))
    # Mirrors.
    for sx in (-1, 1):
        tube(f"mirrorarm{sx}", (sx * half, front - 0.1, P["belt_z"] + 0.12),
             (sx * (half + 0.14), front - 0.12, P["belt_z"] + 0.18), 0.02, trim)
        parts.append(box(f"mirror{sx}", (0.06, 0.16, 0.12),
                         (sx * (half + 0.18), front - 0.12, P["belt_z"] + 0.19), trim, 0.02))
    return parts


def rear_end(parts, P, trim, steel, paint):
    rear = P["rear"]
    belt = P["belt_z"]
    # Tailgate / rear door face.
    parts.append(box("tailgate", (P["W"] * 0.92, 0.09, P["radius"] * 0.95),
                     (0, rear - 0.02, belt - P["radius"] * 0.55), paint, 0.03))
    for sx in (-1, 1):
        parts.append(box(f"tail{sx}", (0.12, 0.05, 0.2),
                         (sx * P["W"] * 0.4, rear - 0.08, belt - P["radius"] * 0.35),
                         P["mat_tail"], 0.02))
        # Reverse lamp.
        parts.append(box(f"rev{sx}", (0.07, 0.04, 0.07),
                         (sx * P["W"] * 0.32, rear - 0.08, belt - P["radius"] * 0.78),
                         P["mat_head"], 0.01))
    parts.append(box("bumperR", (P["W"] * 0.96, 0.14, P["radius"] * 0.3),
                     (0, rear - 0.07, P["frame_z"] + P["radius"] * 0.02), trim, 0.03))
    parts.append(box("hitch", (0.1, 0.22, 0.1), (0, rear - 0.16, P["frame_z"] - 0.02),
                     steel, 0.02))
    parts.append(box("plate", (0.32, 0.02, 0.12), (0, rear - 0.09, P["frame_z"] + 0.16),
                     steel, 0.005))
    # Exhaust.
    tube("exhaust", (-P["W"] * 0.34, rear - 0.02, P["frame_z"] - 0.06),
         (-P["W"] * 0.34, rear - 0.22, P["frame_z"] - 0.08), 0.04, steel)
    return parts


def sides(parts, P, paint, trim, chrome, steel, accent):
    half = P["W"] * 0.5
    belt = P["belt_z"]
    front = P["cab_front"]
    back = P["cab_back"]
    # Doors with shut lines, handles and a rub strip.
    for sx in (-1, 1):
        door_len = abs(front - back) * 0.55
        parts.append(box(f"door{sx}", (0.04, door_len, P["radius"] * 1.15),
                         (sx * half, (front + back) / 2 + 0.05, belt - P["radius"] * 0.5),
                         paint, 0.02))
        for i in (-1, 1):
            parts.append(box(f"shut{sx}{i}", (0.03, 0.02, P["radius"] * 1.05),
                             (sx * (half + 0.005),
                              (front + back) / 2 + 0.05 + i * door_len * 0.5,
                              belt - P["radius"] * 0.5), trim, 0.004))
        parts.append(box(f"handle{sx}", (0.05, 0.16, 0.045),
                         (sx * (half + 0.03), (front + back) / 2 - door_len * 0.2,
                          belt - P["radius"] * 0.15), chrome, 0.012))
        parts.append(box(f"rub{sx}", (0.035, abs(front - back) * 0.95, 0.06),
                         (sx * (half + 0.01), (front + back) / 2, belt - P["radius"] * 0.95),
                         accent, 0.01))
        # Side step.
        parts.append(box(f"step{sx}", (0.18, abs(front - back) * 0.8, 0.06),
                         (sx * (P["track"] * 0.5 - 0.14),
                          (front + back) / 2 - 0.1, P["frame_z"] - 0.06), steel, 0.02))
    return parts


def build_truck(spec):
    P = dict(spec)
    P["front"] = spec["L"] / 2
    P["rear"] = -spec["L"] / 2
    P["hub_z"] = -(spec["hubY"] + spec["rest"])
    P["frame_z"] = P["hub_z"] + spec["radius"] * 0.18
    P["belt_z"] = P["hub_z"] + spec["radius"] * 1.72

    mats = {
        "paint": material("Paint", srgb(spec["color"]), 0.32, 0.45),
        "paint_dark": material("PaintDark", srgb(spec["accent"]), 0.4, 0.3),
        "trim": material("Trim", srgb(0x23262a), 0.7, 0.15),
        "accent": material("Accent", srgb(0x2f3336), 0.55, 0.4),
        "glass": material("Glass", srgb(0x3a5a63), 0.04, 0.15, alpha=0.3),
        "chrome": material("Chrome", srgb(0xd7dbde), 0.16, 1.0),
        "steel": material("Steel", srgb(0x8e9296), 0.35, 0.85),
        "rubber": material("Rubber", srgb(0x141619), 0.95, 0.02),
        "rim": material("Rim", srgb(0xbfc4c7), 0.24, 0.92),
        "head": material("Headlight", srgb(0xfff4d6), 0.2, 0.0,
                         emit=srgb(0xfff0c0), emit_strength=1.2),
        "tail": material("Taillight", srgb(0x8f1410), 0.3, 0.0,
                         emit=srgb(0xff2a12), emit_strength=1.6),
        "amber": material("Amber", srgb(0xffa62b), 0.35, 0.0,
                          emit=srgb(0xff8c1a), emit_strength=1.2),
    }
    P.update({
        "mat_head": mats["head"], "mat_tail": mats["tail"], "mat_amber": mats["amber"],
        "mat_paint_dark": mats["paint_dark"],
    })

    parts = []
    base_frame(parts, P, mats["trim"], mats["steel"])

    style = spec["style"]
    if style == "pickup":
        P["cab_front"] = P["front"] - P["L"] * 0.34
        P["cab_back"] = P["rear"] + P["L"] * 0.26
        cab_len = P["cab_front"] - P["cab_back"]
        P["hood_len"] = P["front"] - P["cab_front"] - 0.08
        P["cab_height"] = spec["radius"] * 0.95
    elif style == "suv":
        P["cab_front"] = P["front"] - P["L"] * 0.3
        P["cab_back"] = P["rear"] + 0.12
        cab_len = P["cab_front"] - P["cab_back"]
        P["hood_len"] = P["front"] - P["cab_front"] - 0.06
        P["cab_height"] = spec["radius"] * 1.0
    else:  # open jeep
        P["cab_front"] = P["front"] - P["L"] * 0.26
        P["cab_back"] = P["rear"] + P["L"] * 0.34
        cab_len = P["cab_front"] - P["cab_back"]
        P["hood_len"] = P["front"] - P["cab_front"] - 0.06
        P["cab_height"] = 0.0
    P["roof_z"] = P["belt_z"] + P["cab_height"]

    # Central body tub: full length except on the pickup, where the bed takes over.
    tub_back = P["cab_back"] + 0.04 if style == "pickup" else P["rear"] + P["L"] * 0.03
    tub_len = P["front"] + 0.02 - tub_back
    parts.append(box("tub", (P["W"] * 0.98, tub_len, P["radius"] * 1.05),
                     (0, tub_back + tub_len / 2, P["belt_z"] - P["radius"] * 0.55),
                     mats["paint"], 0.06))
    parts.append(box("sill", (P["W"] * 1.0, tub_len * 0.96, 0.09),
                     (0, tub_back + tub_len / 2, P["frame_z"] + 0.05), mats["trim"], 0.02))

    front_end(parts, P, mats["paint"], mats["trim"], mats["chrome"], mats["steel"],
              mats["glass"], mats["paint_dark"])
    sides(parts, P, mats["paint"], mats["trim"], mats["chrome"], mats["steel"], mats["accent"])
    rear_end(parts, P, mats["trim"], mats["steel"], mats["paint"])
    wheels_and_arches(parts, P, mats["paint"], mats["trim"], mats["rubber"])

    if style == "open":
        # Open tub: seats, dashboard, roll cage, windscreen only.
        for sx in (-1, 1):
            parts.append(box(f"seat{sx}", (P["W"] * 0.28, 0.46, 0.14),
                             (sx * P["W"] * 0.2, P["cab_back"] + cab_len * 0.4,
                              P["belt_z"] + 0.1), mats["trim"], 0.03))
            parts.append(box(f"seatback{sx}", (P["W"] * 0.28, 0.1, 0.4),
                             (sx * P["W"] * 0.2, P["cab_back"] + cab_len * 0.16,
                              P["belt_z"] + 0.3), mats["trim"], 0.03))
        parts.append(box("dash", (P["W"] * 0.78, 0.16, 0.13),
                         (0, P["cab_front"] - 0.12, P["belt_z"] + 0.08), mats["trim"], 0.02))
        # Windscreen frame + raked glass.
        frame_z0, frame_z1 = P["belt_z"] + 0.08, P["belt_z"] + 0.62
        for sx in (-1, 1):
            tube(f"wsframe{sx}", (sx * P["W"] * 0.44, P["cab_front"], frame_z0),
                 (sx * P["W"] * 0.44, P["cab_front"] - 0.16, frame_z1), 0.035, mats["trim"])
        tube("wstop", (-P["W"] * 0.44, P["cab_front"] - 0.16, frame_z1),
             (P["W"] * 0.44, P["cab_front"] - 0.16, frame_z1), 0.035, mats["trim"])
        parts.append(box("wsglass", (P["W"] * 0.8, 0.03, 0.5),
                         (0, P["cab_front"] - 0.08, (frame_z0 + frame_z1) / 2),
                         mats["glass"], 0.006, rot=(math.radians(-18), 0, 0)))
        # Roll cage.
        cage_top = P["belt_z"] + 0.78
        for sx in (-1, 1):
            for sy in (-1, 1):
                y = P["cab_back"] + (0.06 if sy < 0 else cab_len * 0.66)
                tube(f"cagepost{sx}{sy}", (sx * P["W"] * 0.44, y, P["belt_z"] + 0.1),
                     (sx * P["W"] * 0.44, y, cage_top), 0.04, mats["trim"])
            tube(f"cagetop{sx}", (sx * P["W"] * 0.44, P["cab_back"] + 0.06, cage_top),
                 (sx * P["W"] * 0.44, P["cab_back"] + cab_len * 0.66, cage_top),
                 0.035, mats["trim"])
        tube("cagefront", (-P["W"] * 0.44, P["cab_back"] + cab_len * 0.66, cage_top),
             (P["W"] * 0.44, P["cab_back"] + cab_len * 0.66, cage_top), 0.035, mats["trim"])
        tube("cagerear", (-P["W"] * 0.44, P["cab_back"] + 0.06, cage_top),
             (P["W"] * 0.44, P["cab_back"] + 0.06, cage_top), 0.035, mats["trim"])
        # Spare wheel on the tailgate: tyre, rim and hub, axis along +Y.
        spare_z = P["belt_z"] - P["radius"] * 0.25
        spare_y = P["rear"] - 0.16
        parts.append(cyl("spare_tyre", P["radius"] * 0.72, P["width"] * 0.7,
                         (0, spare_y, spare_z), mats["rubber"], "Y", 22))
        parts.append(cyl("spare_rim", P["radius"] * 0.42, P["width"] * 0.75,
                         (0, spare_y, spare_z), mats["rim"], "Y", 18))
        parts.append(cyl("spare_hub", P["radius"] * 0.15, P["width"] * 0.85,
                         (0, spare_y, spare_z), mats["steel"], "Y", 12))
        tube("sparemount", (0, P["rear"] + 0.02, spare_z), (0, spare_y + 0.05, spare_z),
             0.05, mats["steel"])
    else:
        greenhouse(parts, P, mats["paint"], mats["trim"], mats["glass"], style)
        roof_rack(parts, P, mats["trim"], mats["steel"])
        # Wheels arches on the closed trucks get a paint-coloured flare too.
        if style == "pickup":
            # Long bed with walls, floor, tailgate and load rails.
            bed_front = P["cab_back"] + 0.02
            bed_rear = P["rear"] + 0.03
            bed_len = bed_front - bed_rear
            floor_z = P["belt_z"] - P["radius"] * 0.95
            wall_h = P["radius"] * 1.05
            mid_bed = (bed_front + bed_rear) / 2
            parts.append(box("bedfloor", (P["W"] * 0.9, bed_len, 0.07),
                             (0, mid_bed, floor_z), mats["accent"], 0.01))
            for sx in (-1, 1):
                parts.append(box(f"bedwall{sx}", (0.07, bed_len, wall_h),
                                 (sx * (P["W"] * 0.46), mid_bed, floor_z + wall_h / 2),
                                 mats["paint"], 0.025))
                parts.append(box(f"bedtop{sx}", (0.11, bed_len, 0.05),
                                 (sx * (P["W"] * 0.46), mid_bed, floor_z + wall_h),
                                 mats["trim"], 0.015))
            parts.append(box("bedgate", (P["W"] * 0.92, 0.08, wall_h),
                             (0, bed_rear, floor_z + wall_h / 2), mats["paint"], 0.025))
            parts.append(box("bedgatecap", (P["W"] * 0.92, 0.12, 0.05),
                             (0, bed_rear, floor_z + wall_h), mats["trim"], 0.015))
            # Cargo box with straps.
            cargo_z = floor_z + 0.19
            parts.append(box("cargo", (P["W"] * 0.46, bed_len * 0.45, 0.36),
                             (0, mid_bed + 0.15, cargo_z), mats["accent"], 0.03))
            for i in range(3):
                y = mid_bed + 0.15 - 0.3 + i * 0.3
                tube(f"cargostrap{i}", (-P["W"] * 0.23, y, cargo_z + 0.18),
                     (P["W"] * 0.23, y, cargo_z + 0.18), 0.012, mats["trim"])

    body_objs = [o for o in parts if o is not None]
    joined = join_by_material(body_objs, spec["id"])
    root = bpy.data.objects.new("body", None)
    bpy.context.collection.objects.link(root)
    for obj in joined:
        obj.parent = root

    # Wheels.
    wheel_template = build_wheel(P["radius"], P["width"], mats["rubber"], mats["rim"], mats["steel"])
    wheel_template.name = "wheel_FL"
    positions = {
        "wheel_FL": (-P["track"] / 2, P["base"] / 2),
        "wheel_FR": (P["track"] / 2, P["base"] / 2),
        "wheel_RL": (-P["track"] / 2, -P["base"] / 2),
        "wheel_RR": (P["track"] / 2, -P["base"] / 2),
    }
    bpy.ops.object.select_all(action="DESELECT")
    wheel_template.location = (positions["wheel_FL"][0], positions["wheel_FL"][1], P["hub_z"])
    for name, (x, y) in positions.items():
        if name == "wheel_FL":
            continue
        dup = wheel_template.copy()
        dup.data = wheel_template.data.copy()
        dup.name = name
        dup.location = (x, y, P["hub_z"])
        bpy.context.collection.objects.link(dup)
    return P, root


# ---------------------------------------------------------------- render


def render_preview(path, P, spec):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 960
    scene.render.resolution_y = 560
    scene.render.film_transparent = False

    world = bpy.data.worlds.new("W")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.05, 0.06, 0.07, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.6

    ground = box("ground", (30, 30, 0.2), (0, 0, P["hub_z"] - P["radius"] - 0.1),
                 material("Ground", srgb(0x4a3b28), 0.9, 0.0), 0.0)
    ground.parent = None

    # Sun + fill.
    bpy.ops.object.light_add(type="SUN", location=(6, 8, 12))
    sun = bpy.context.object
    sun.data.energy = 4.0
    sun.data.angle = math.radians(4)
    sun.rotation_euler = (math.radians(52), math.radians(6), math.radians(38))
    bpy.ops.object.light_add(type="AREA", location=(-8, -6, 6))
    fill = bpy.context.object
    fill.data.energy = 900
    fill.data.size = 8
    fill.rotation_euler = (math.radians(55), 0, math.radians(-150))

    cam_data = bpy.data.cameras.new("cam")
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.collection.objects.link(cam)
    cam_data.lens = 55
    target = Vector((0, 0.1, P["hub_z"] + 0.25))
    cam.location = target + Vector((4.6, 6.2, 2.4))
    direction = target - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam

    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------- main

SPECS = [
    {
        "id": "dingo", "style": "open", "color": 0xd9662b, "accent": 0x2c2f31,
        "L": 3.5, "W": 1.78, "radius": 0.46, "width": 0.38,
        "base": 2.4, "track": 1.7, "hubY": 0.3, "rest": 0.38,
    },
    {
        "id": "ranger", "style": "suv", "color": 0x3f7c78, "accent": 0x24403d,
        "L": 4.2, "W": 1.9, "radius": 0.45, "width": 0.34,
        "base": 2.86, "track": 1.72, "hubY": 0.3, "rest": 0.4,
    },
    {
        "id": "bison", "style": "pickup", "color": 0xa6332b, "accent": 0x3e4a3a,
        "L": 4.9, "W": 2.06, "radius": 0.51, "width": 0.4,
        "base": 3.3, "track": 1.88, "hubY": 0.36, "rest": 0.44,
    },
]


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(SHOT_DIR, exist_ok=True)
    only = None
    if "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1]
    for spec in SPECS:
        if only and spec["id"] != only:
            continue
        clear_scene()
        P, _root = build_truck(spec)
        glb = os.path.join(OUT_DIR, f"{spec['id']}.glb")
        bpy.ops.object.select_all(action="SELECT")
        bpy.ops.export_scene.gltf(
            filepath=glb,
            export_format="GLB",
            export_apply=True,
            export_yup=True,
            use_selection=False,
        )
        size = os.path.getsize(glb)
        print(f"[truck] {spec['id']} -> {glb} ({size / 1024:.0f} KB)")
        render_preview(os.path.join(SHOT_DIR, f"blender-{spec['id']}.png"), P, spec)
        print(f"[truck] rendered artifacts/blender-{spec['id']}.png")


main()
