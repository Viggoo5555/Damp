"""A proper head for the Hold'em players — built in Blender.

Run it three ways:

  Blender GUI      Text editor -> Open -> Run Script
  Blender headless blender --background --python tools/blender/poker_head.py
  Blender MCP      ask the agent to "run tools/blender/poker_head.py"

It exports models/poker-head.glb, and with --preview it also renders a
turnaround to /tmp/poker-head-*.png so the face can be judged before it ships.

The head is parametric: one subdivided skull ellipsoid pushed around by a
handful of gaussian deformations (jaw taper, chin, brow ridge, eye sockets,
cheekbones, temples), plus nose, lips, ears and brows placed by projecting onto
the surface so nothing floats. Everything is in the head bone's local space —
origin at the jaw hinge, +y up, +z forward — so the hair, hats, glasses and the
game's eyeballs still land where they should.

games/texas-holdem/js/head.js repeats these numbers, so the table draws the
same head without waiting on a download.
"""

import math
import os
import sys

import bpy

# ---------------------------------------------------------------- numbers
# Head-local metres. Mirrored by HEAD in games/texas-holdem/js/head.js.
CENTRE = (0.0, 0.118, 0.020)     # skull centre
RADII = (0.112, 0.118, 0.108)    # half width, half height, half depth
RINGS = 24                       # latitudes
SEGMENTS = 30                    # longitudes

EYE_Y = 0.101                    # where the game's eyeballs sit
EYE_X = 0.039
EYE_Z = 0.110                    # proud of the socket, so the eye reads
EYE_SOCKET_Y = 0.120
MOUTH_Y = 0.042
CHIN_Y = 0.006


def clamp(value, low=0.0, high=1.0):
    return max(low, min(high, value))


def bell(value, centre, width):
    return math.exp(-((value - centre) / width) ** 2)


def deform(x, y, z):
    """Push a point on the skull around until it reads as a face."""
    # jaw: narrow and pull in below the cheekbones
    taper = clamp((0.070 - y) / 0.070)
    x *= 1.0 - 0.24 * taper ** 1.2
    z *= 1.0 - 0.14 * taper ** 1.5
    # jaw corner, so the lower face has a line instead of a point
    x *= 1.0 + 0.06 * bell(y, 0.078, 0.026)

    # chin
    z += 0.012 * bell(y, 0.020, 0.030) * bell(x, 0.0, 0.040)

    # cheekbones, just under the outer eye corner
    for side in (-1.0, 1.0):
        cheek = bell(x, side * 0.072, 0.032) * bell(y, 0.092, 0.030)
        x += side * 0.006 * cheek
        z += 0.005 * cheek

    # brow ridge: a shelf over the eyes, then a dip into the socket
    z += 0.009 * bell(y, 0.128, 0.018) * bell(z, 0.075, 0.060)
    for side in (-1.0, 1.0):
        z -= 0.015 * bell(x, side * EYE_X, 0.030) * bell(y, EYE_SOCKET_Y, 0.022)
        # temple hollow, so the skull stops reading as a ball
        x -= side * 0.005 * bell(x, side * 0.090, 0.020) * bell(y, 0.150, 0.030)

    # forehead sits back a little from the brow
    z -= 0.006 * bell(y, 0.185, 0.040) * clamp(z / 0.06)
    return x, y, z


def surface_z(x, y):
    """Front of the deformed skull at (x, y), or None outside the silhouette."""
    nx = (x - CENTRE[0]) / RADII[0]
    ny = (y - CENTRE[1]) / RADII[1]
    remaining = 1.0 - nx * nx - ny * ny
    if remaining <= 0.0:
        return None
    return deform(x, y, CENTRE[2] + RADII[2] * math.sqrt(remaining))[2]


def skull():
    verts, faces = [], []
    for i in range(RINGS + 1):
        phi = math.pi * i / RINGS
        y_dir = math.cos(phi)
        r_dir = math.sin(phi)
        for j in range(SEGMENTS + 1):
            theta = 2 * math.pi * j / SEGMENTS
            x = CENTRE[0] + r_dir * math.cos(theta) * RADII[0]
            y = CENTRE[1] + y_dir * RADII[1]
            z = CENTRE[2] + r_dir * math.sin(theta) * RADII[2]
            verts.append(deform(x, y, z))
    for i in range(RINGS):
        for j in range(SEGMENTS):
            a = i * (SEGMENTS + 1) + j
            b = a + SEGMENTS + 1
            faces.append((a, b, b + 1, a + 1))
    return verts, faces


def tube(sections, sides=8, cap_start=True, cap_end=True):
    """Loft a chain of (centre, half_width, half_depth) rings into a tube."""
    verts, faces = [], []
    for centre, half_width, half_depth in sections:
        for s in range(sides):
            angle = 2 * math.pi * s / sides
            verts.append((
                centre[0] + math.cos(angle) * half_width,
                centre[1],
                centre[2] + math.sin(angle) * half_depth
            ))
    for ring in range(len(sections) - 1):
        for s in range(sides):
            a = ring * sides + s
            b = ring * sides + (s + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    if cap_start:
        faces.append(tuple(range(sides - 1, -1, -1)))
    if cap_end:
        base = (len(sections) - 1) * sides
        faces.append(tuple(base + s for s in range(sides)))
    return verts, faces


def nose():
    """Bridge down from between the eyes, then the tip and its wings."""
    sections = []
    for y, width, depth, proud in (
        (0.118, 0.0080, 0.008, 0.0020),
        (0.106, 0.0100, 0.009, 0.0035),
        (0.094, 0.0130, 0.010, 0.0055),
        (0.082, 0.0170, 0.011, 0.0075),
        (0.070, 0.0210, 0.012, 0.0095),
        (0.062, 0.0235, 0.010, 0.0080),
    ):
        base_z = surface_z(0.0, y) or 0.10
        sections.append(((0.0, y, base_z + proud), width, depth))
    verts, faces = tube(sections, sides=10)
    for side in (-1, 1):
        wing_verts, wing_faces = tube([
            ((side * 0.018, 0.067, (surface_z(side * 0.018, 0.067) or 0.10) + 0.006), 0.010, 0.008),
            ((side * 0.026, 0.061, (surface_z(side * 0.026, 0.061) or 0.09) + 0.004), 0.008, 0.006),
        ], sides=7)
        offset = len(verts)
        verts += wing_verts
        faces += [tuple(index + offset for index in face) for face in wing_faces]
    return verts, faces


def lip(width, y, thickness):
    sections = []
    for i in range(7):
        t = i / 6
        x = -width + 2 * width * t
        bow = 1.0 - 0.55 * abs(2 * t - 1) ** 1.5
        z = (surface_z(x, y) or 0.10) + 0.0050 * bow
        sections.append(((x, y + 0.003 * bow, z), thickness * (0.5 + 0.5 * bow),
                         thickness * (0.5 + 0.5 * bow)))
    return tube(sections, sides=6)


def ears():
    verts, faces = [], []
    for side in (-1, 1):
        ear_verts, ear_faces = tube([
            ((side * 0.104, 0.132, 0.012), 0.011, 0.020),
            ((side * 0.112, 0.112, 0.004), 0.015, 0.034),
            ((side * 0.113, 0.090, 0.002), 0.014, 0.030),
            ((side * 0.106, 0.074, 0.008), 0.008, 0.016),
        ], sides=8)
        offset = len(verts)
        verts += ear_verts
        faces += [tuple(index + offset for index in face) for face in ear_faces]
    return verts, faces


def brows():
    verts, faces = [], []
    for side in (-1, 1):
        sections = []
        for i in range(7):
            t = i / 6
            x = side * (0.010 + 0.052 * t)
            y = 0.131 - 0.008 * t * t
            sections.append(((x, y, (surface_z(x, y) or 0.11) + 0.0025), 0.0090, 0.0060))
        brow_verts, brow_faces = tube(sections, sides=6)
        offset = len(verts)
        verts += brow_verts
        faces += [tuple(index + offset for index in face) for face in brow_faces]
    return verts, faces


def to_blender(point):
    """Head space is +y up and +z forward; Blender is +z up and -y forward."""
    x, y, z = point
    return (x, -z, y)


def build_mesh(name, parts):
    """parts: list of (verts, faces, material)."""
    verts, faces, materials = [], [], []
    for part_verts, part_faces, material in parts:
        offset = len(verts)
        verts += [to_blender(point) for point in part_verts]
        for face in part_faces:
            faces.append(tuple(index + offset for index in face))
            materials.append(material)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for index in range(len(faces)):
        mesh.polygons[index].material_index = materials[index]
    mesh.shade_smooth()
    return mesh


def add_material(mesh, name, colour, roughness):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*colour, 1)
    shader.inputs["Roughness"].default_value = roughness
    mesh.materials.append(material)


def build_head():
    skull_verts, skull_faces = skull()
    nose_verts, nose_faces = nose()
    upper_verts, upper_faces = lip(0.036, MOUTH_Y + 0.004, 0.0145)
    lower_verts, lower_faces = lip(0.032, MOUTH_Y - 0.006, 0.0155)
    ear_verts, ear_faces = ears()
    brow_verts, brow_faces = brows()

    # 0 skin, 1 lip, 2 brow
    parts = [
        (skull_verts, skull_faces, 0),
        (nose_verts, nose_faces, 0),
        (ear_verts, ear_faces, 0),
        (upper_verts, upper_faces, 1),
        (lower_verts, lower_faces, 1),
        (brow_verts, brow_faces, 2),
    ]
    mesh = build_mesh("PokerHead", parts)
    add_material(mesh, "skin", (0.56, 0.38, 0.27), 0.72)
    add_material(mesh, "lip", (0.42, 0.23, 0.20), 0.60)
    add_material(mesh, "brow", (0.16, 0.13, 0.10), 0.90)
    obj = bpy.data.objects.new("PokerHead", mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj, len(mesh.vertices), len(mesh.polygons)


def preview(path):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.device = "CPU"
    scene.render.resolution_x = 480
    scene.render.resolution_y = 480
    scene.world = bpy.data.worlds.new("W")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.04, 0.04, 0.05, 1)

    # stand-in eyeballs, so the sockets can be judged
    for side in (-1, 1):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=16, ring_count=10)
        eye = bpy.context.active_object
        eye.scale = (0.0125, 0.0085, 0.0068)  # the game's eye shape
        eye.location = to_blender((side * EYE_X, EYE_Y, EYE_Z))
        material = bpy.data.materials.new(f"eye{side}")
        material.use_nodes = True
        material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.9, 0.88, 0.84, 1)
        eye.data.materials.append(material)

    target = bpy.data.objects.new("Target", None)
    target.location = to_blender((0.0, 0.118, 0.02))
    scene.collection.objects.link(target)

    camera_data = bpy.data.cameras.new("Cam")
    camera_data.lens = 60
    camera = bpy.data.objects.new("Cam", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    track = camera.constraints.new(type="TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"

    light_data = bpy.data.lights.new("Key", type="AREA")
    light_data.energy = 40
    light_data.size = 0.6
    light = bpy.data.objects.new("Key", light_data)
    light.location = to_blender((0.35, 0.45, 0.55))
    light.rotation_euler = (0.9, 0.1, 0.6)
    scene.collection.objects.link(light)

    fill_data = bpy.data.lights.new("Fill", type="AREA")
    fill_data.energy = 14
    fill_data.size = 1.0
    fill = bpy.data.objects.new("Fill", fill_data)
    fill.location = to_blender((-0.5, 0.15, 0.35))
    fill.rotation_euler = (1.35, 0, -0.9)
    scene.collection.objects.link(fill)

    images = []
    for name, yaw in {"front": 0.0, "three-quarter": 0.62, "profile": 1.45}.items():
        radius = 0.52
        camera.location = to_blender((math.sin(yaw) * radius, 0.150, math.cos(yaw) * radius))
        scene.render.filepath = path.replace(".png", f"-{name}.png")
        bpy.ops.render.render(write_still=True)
        images.append(scene.render.filepath)
    return images


def main():
    here = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out_dir = os.path.join(here, "models")
    os.makedirs(out_dir, exist_ok=True)
    obj, verts, faces = build_head()
    print(f"poker-head.glb: {verts} verts, {faces} faces")

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(out_dir, "poker-head.glb"),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_normals=True,
        export_texcoords=False,
    )
    if "--preview" in sys.argv:
        for image in preview("/tmp/poker-head.png"):
            print("rendered", image)


if __name__ == "__main__":
    main()
