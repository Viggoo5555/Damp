"""Poker chip and dealer button for Texas Hold'em — built in Blender.

Run it three ways:

  Blender GUI      Text editor -> Open -> Run Script
  Blender headless blender --background --python tools/blender/poker_models.py
  Blender MCP      ask the agent to "run tools/blender/poker_models.py"
                   (the MCP server executes this same code inside Blender)

It writes models/poker-chip.glb and models/dealer-button.glb. The numbers here
are the same ones games/texas-holdem/js/tabletop.js lathes at runtime, so what
you see in Blender is what the table draws.

Both shapes are lathed: one 2D profile (radius, height) swept round. The
profile is what makes a chip read as a chip — a rounded rim, a flat ring, then
a shallow recessed inlay the denomination sits in.
"""

import math
import os

import bpy

# ---------------------------------------------------------------- profiles
# Metres, mirrored by CHIP_SPEC / PUCK_SPEC in tabletop.js.
CHIP = dict(
    name="PokerChip",
    file="poker-chip.glb",
    radius=0.0195,        # 39 mm across, a real casino chip
    thickness=0.0033,     # 3.3 mm
    bevel=0.00055,        # rounded rim
    inlay_radius=0.0140,  # recessed centre the value is printed in
    inlay_depth=0.00035,
    segments=24,
    colours=((0.055, 0.031, 0.020, 1), (0.80, 0.76, 0.66, 1), (0.10, 0.07, 0.05, 1)),
)

PUCK = dict(
    name="DealerButton",
    file="dealer-button.glb",
    radius=0.0250,        # 50 mm dealer button
    thickness=0.0080,
    bevel=0.00110,
    inlay_radius=0.0195,
    inlay_depth=0.00040,
    segments=24,
    colours=((0.85, 0.80, 0.70, 1), (0.88, 0.84, 0.74, 1), (0.62, 0.56, 0.44, 1)),
)

BEVEL_STEPS = 3  # samples across each rim bevel


def bevel_arc(cx, cy, radius, start, end):
    """Sample a rim bevel: (radius, height, normal_radius, normal_height)."""
    points = []
    for i in range(1, BEVEL_STEPS + 1):
        angle = start + (end - start) * (i / BEVEL_STEPS)
        points.append((cx + radius * math.cos(angle), cy + radius * math.sin(angle),
                       math.cos(angle), math.sin(angle)))
    return points


def profile(spec):
    """The silhouette, split into segments so creases stay sharp.

    Each segment is swept on its own, so the vertices are duplicated at a
    joint and the bevels stay smooth. part is 'side' or a cap ('top',
    'bottom') and picks both the material and the UV mapping.
    """
    radius = spec["radius"]
    half = spec["thickness"] / 2
    bevel = spec["bevel"]
    inlay = spec["inlay_radius"]
    depth = spec["inlay_depth"]
    return [
        # flat underside
        ("bottom", [(0.0, -half, 0, -1), (radius - bevel, -half, 0, -1)]),
        # rounded lower rim
        ("side", bevel_arc(radius - bevel, -half + bevel, bevel, -math.pi / 2, 0)),
        # the straight edge that carries the stripes
        ("side", [(radius, -half + bevel, 1, 0), (radius, half - bevel, 1, 0)]),
        # rounded upper rim
        ("side", bevel_arc(radius - bevel, half - bevel, bevel, 0, math.pi / 2)),
        # flat ring around the inlay
        ("top", [(radius - bevel, half, 0, 1), (inlay, half, 0, 1)]),
        # wall of the recess
        ("top", [(inlay, half, -1, 0), (inlay, half - depth, -1, 0)]),
        # inlay floor
        ("top", [(inlay, half - depth, 0, 1), (0.0, half - depth, 0, 1)]),
    ]


def build(spec):
    radius = spec["radius"]
    half = spec["thickness"] / 2
    segments = spec["segments"]

    verts, normals, uvs, triangles, material_of = [], [], [], [], []
    triangles_of_material = {0: [], 1: [], 2: []}

    def push(r, height, nr, ny, angle, part):
        # Blender is Z-up; the game and glTF are Y-up, so the sweep is written
        # in game space and converted on the way in: (x, y, z) -> (x, -z, y).
        sin, cos = math.sin(angle), math.cos(angle)
        x, y, z = r * sin, height, r * cos
        verts.append((x, -z, y))
        normals.append((nr * sin, -nr * cos, ny))
        if part == "side":
            uvs.append((angle / (2 * math.pi), (height + half) / spec["thickness"]))
        else:
            uvs.append((0.5 + z / (2 * radius),
                        0.5 + (x if part == "top" else -x) / (2 * radius)))
        return len(verts) - 1

    def add(a, b, c):
        # keep every triangle facing the same way as its analytic normal
        pa, pb, pc = verts[a], verts[b], verts[c]
        ux, uy, uz = pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]
        vx, vy, vz = pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]
        nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        sx = normals[a][0] + normals[b][0] + normals[c][0]
        sy = normals[a][1] + normals[b][1] + normals[c][1]
        sz = normals[a][2] + normals[b][2] + normals[c][2]
        if nx * sx + ny * sy + nz * sz < 0:
            b, c = c, b
        triangles_of_material[material_index].append((a, b, c))

    for part, samples in profile(spec):
        material_index = {"side": 0, "top": 1, "bottom": 2}[part]
        for i in range(segments):
            a0 = 2 * math.pi * i / segments
            a1 = 2 * math.pi * (i + 1) / segments
            for j in range(len(samples) - 1):
                p0, p1 = samples[j], samples[j + 1]
                v0 = push(p0[0], p0[1], p0[2], p0[3], a0, part)
                v1 = push(p1[0], p1[1], p1[2], p1[3], a0, part)
                v2 = push(p1[0], p1[1], p1[2], p1[3], a1, part)
                v3 = push(p0[0], p0[1], p0[2], p0[3], a1, part)
                if p0[0] == 0.0:
                    add(v1, v2, v3)
                elif p1[0] == 0.0:
                    add(v0, v1, v3)
                else:
                    add(v0, v1, v2)
                    add(v0, v2, v3)

    faces = triangles_of_material[0] + triangles_of_material[1] + triangles_of_material[2]
    mesh = bpy.data.meshes.new(spec["name"])
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    uv_layer = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        uv_layer.data[loop.index].uv = uvs[loop.vertex_index]

    for colour in spec["colours"]:
        material = bpy.data.materials.new(f"{spec['name']}-{len(mesh.materials)}")
        material.use_nodes = True
        shader = material.node_tree.nodes["Principled BSDF"]
        shader.inputs["Base Color"].default_value = colour
        shader.inputs["Roughness"].default_value = 0.42
        mesh.materials.append(material)

    # 0 = edge, 1 = top, 2 = underside: the order the game's chip materials use
    for index in range(len(faces)):
        mesh.polygons[index].material_index = 0 if index < len(triangles_of_material[0]) else (
            1 if index < len(triangles_of_material[0]) + len(triangles_of_material[1]) else 2)

    mesh.shade_smooth()
    try:
        mesh.normals_split_custom_set_from_vertices(normals)
    except Exception as error:  # older Blender builds
        print(f"  (custom normals skipped: {error})")

    obj = bpy.data.objects.new(spec["name"], mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj, len(verts), len(faces)


def main():
    here = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out_dir = os.path.join(here, "models")
    os.makedirs(out_dir, exist_ok=True)

    bpy.ops.object.select_all(action="DESELECT")
    for spec in (CHIP, PUCK):
        obj, verts, faces = build(spec)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.export_scene.gltf(
            filepath=os.path.join(out_dir, spec["file"]),
            export_format="GLB",
            use_selection=True,
            export_apply=True,
            export_yup=True,
            export_normals=True,
            export_texcoords=True,
        )
        print(f"{spec['file']}: {verts} verts, {faces} triangles")
        obj.select_set(False)


if __name__ == "__main__":
    main()
