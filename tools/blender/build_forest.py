"""Build the offroad forest assets headlessly with Blender.

Run through the bpy module (see tools/blender/run.sh):

    tools/blender/run.sh tools/blender/build_forest.py

Sources come from tools/polyhaven/cache/ (fetch with
tools/polyhaven/fetch_assets.py). Output goes to
games/offroad/assets/forest/*.glb plus the needle alpha atlas.

The conifers are generated here rather than downloaded: Poly Haven's hero
trees are 500 MB - 1 GB of geometry each, which is far too heavy for a browser
game on this box. Their bark, needle and fern/bark assets are used as the
surface detail, and one Polygon-Haven sapling and dead trunk are decimated for
understory variety.
"""

import math
import os
import random
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, "tools", "polyhaven", "cache")
OUT = os.path.join(ROOT, "games", "offroad", "assets", "forest")
TEX_OUT = os.path.join(ROOT, "games", "offroad", "assets", "textures")


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.engine = "BLENDER_EEVEE"


def img(path, size):
    image = bpy.data.images.load(path, check_existing=True)
    if size and (image.size[0] > size or image.size[1] > size):
        image.scale(size, size)
        # Re-pack so the exporter embeds the downscaled pixels instead of
        # copying the original 1k/2k file into the GLB.
        image.pack()
    return image


def pbr_material(name, diffuse, normal=None, roughness=0.92):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0.0
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = diffuse
    tex.location = (-500, 200)
    links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    if normal:
        n = nodes.new("ShaderNodeTexImage")
        n.image = normal
        n.image.colorspace_settings.name = "Non-Color"
        n.location = (-500, -150)
        nm = nodes.new("ShaderNodeNormalMap")
        nm.location = (-220, -150)
        links.new(n.outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def alpha_material(name, rgba_png):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.95
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = rgba_png
    tex.image.colorspace_settings.name = "sRGB"
    tex.location = (-500, 200)
    links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    # The glTF exporter maps CLIP to MASK; the game also sets alphaTest again
    # after loading, so the foliage stays cut out either way.
    try:
        mat.blend_method = "CLIP"
        mat.alpha_threshold = 0.45
    except Exception:
        pass
    return mat


def make_needle_atlas():
    """Draw a pine bough sprite (stem + needles) with an alpha channel.

    Poly Haven's pine twig atlas turned out to be bark islands rather than
    foliage, so the boughs are drawn here instead; the trunk, understory and
    road still use Poly Haven textures.
    """
    w, h = 256, 128
    px = np.zeros((h, w, 4), dtype=np.float32)
    rng = random.Random(5)

    def stamp(x, y, colour, radius=0.9):
        x0, x1 = int(max(0, x - radius)), int(min(w, x + radius + 1))
        y0, y1 = int(max(0, y - radius)), int(min(h, y + radius + 1))
        if x0 >= x1 or y0 >= y1:
            return
        px[y0:y1, x0:x1, 0] = colour[0]
        px[y0:y1, x0:x1, 1] = colour[1]
        px[y0:y1, x0:x1, 2] = colour[2]
        px[y0:y1, x0:x1, 3] = 1.0

    def line(x0, y0, x1, y1, colour, radius=0.9):
        steps = int(max(abs(x1 - x0), abs(y1 - y0)) * 1.6) + 1
        for i in range(steps + 1):
            t = i / steps
            stamp(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, colour, radius)

    stem = (0.24, 0.17, 0.11)
    line(4, h * 0.52, w - 6, h * 0.5, stem, 1.1)
    for i in range(46):
        t = i / 45
        x = 8 + t * (w - 18)
        y = h * (0.52 - t * 0.02)
        length = h * (0.46 - t * 0.2) * (0.75 + rng.random() * 0.5)
        for side in (-1, 1):
            spread = 0.55 + rng.random() * 0.45
            nx = x + (10 + rng.random() * 16) * (1 - t * 0.5)
            ny = y + side * length * spread
            shade = 0.55 + rng.random() * 0.45
            colour = (0.16 * shade + 0.04, 0.30 * shade + 0.06, 0.14 * shade + 0.03)
            line(x, y, nx, ny, colour, 0.75)
            # A second, shorter needle pair gives the bough some width.
            line(x + 3, y + side * 2, nx + 5, ny + side * length * 0.25, colour, 0.6)

    image = bpy.data.images.new("needles", w, h, alpha=True)
    image.pixels.foreach_set(px.ravel())
    image.pack()
    os.makedirs(TEX_OUT, exist_ok=True)
    path = os.path.join(TEX_OUT, "needles.png")
    image.filepath_raw = path
    image.file_format = "PNG"
    image.save()
    return image


def add_trunk(verts, faces, uvs, h, base_r, seed):
    """Tapered, slightly irregular trunk with tiling bark UVs."""
    rng = random.Random(seed)
    seg = 7
    rings = [0.0, 0.12, 0.3, 0.5, 0.68, 0.82, 0.93, 1.0]
    ring_start = len(verts)
    for ri, t in enumerate(rings):
        y = h * t
        r = base_r * (1.0 - t * 0.86) * (1.0 + rng.uniform(-0.06, 0.06))
        for si in range(seg):
            a = (si / seg) * math.tau + rng.uniform(-0.03, 0.03)
            verts.append((math.cos(a) * r, y, math.sin(a) * r))
    for ri in range(len(rings) - 1):
        for si in range(seg):
            a0 = ring_start + ri * seg + si
            a1 = ring_start + ri * seg + (si + 1) % seg
            b0 = a0 + seg
            b1 = a1 + seg
            faces.append((a0, a1, b1, b0))
            v0 = rings[ri] * 3.2
            v1 = rings[ri + 1] * 3.2
            u0 = si / seg
            u1 = (si + 1) / seg
            uvs.append(((u0, v0), (u1, v0), (u1, v1), (u0, v1)))
    # Cap the top so the spire is not hollow.
    top = ring_start + (len(rings) - 1) * seg
    c = len(verts)
    verts.append((0, h, 0))
    for si in range(seg):
        faces.append((top + si, top + (si + 1) % seg, c))
        uvs.append(((0, 1), (1, 1), (0.5, 1)))


def add_card(verts, faces, uvs, origin, direction, width, length, tilt, u0, v0, u1, v1):
    """One alpha-cut branch card, anchored at origin and pointing outward."""
    side = Vector((direction.z, 0, -direction.x)).normalized()
    out = Vector((direction.x, -math.sin(tilt), direction.z)).normalized()
    base = Vector(origin)
    tip = base + out * length
    w = side * (width * 0.5)
    i = len(verts)
    verts.extend([
        tuple(base - w),
        tuple(base + w),
        tuple(tip + w),
        tuple(tip - w),
    ])
    faces.append((i, i + 1, i + 2, i + 3))
    uvs.append(((u0, v0), (u0, v1), (u1, v1), (u1, v0)))


def build_conifer(name, height, seed, sparse=1.0, detail=1.0):
    rng = random.Random(seed)
    verts, faces, uvs = [], [], []
    add_trunk(verts, faces, uvs, height, height * 0.022, seed)
    trunk_count = len(faces)

    # Generated bough sprite: a stem with needles, 2:1 with alpha.
    SPRITE = (0.0, 0.0, 1.0, 1.0)
    ASPECT = 2.2

    levels = max(4, int(height * 1.5 * detail))
    for level in range(levels):
        t = 0.1 + 0.88 * (level / max(1, levels - 1))
        y = height * t
        span = (1.0 - t) ** 1.35
        length = (0.35 + span * 2.9) * sparse * (0.85 + rng.random() * 0.3)
        width = max(0.3, length / ASPECT)
        count = max(3, int((5 + span * 6) * (0.55 + 0.45 * detail)))
        base = rng.random() * math.tau
        for k in range(count):
            a = base + (k / count) * math.tau + rng.uniform(-0.3, 0.3)
            direction = Vector((math.cos(a), 0, math.sin(a)))
            r = height * 0.018 + 0.08
            origin = (direction.x * r, y + rng.uniform(-0.12, 0.12), direction.z * r)
            tilt = math.radians(22 + rng.random() * 18)
            add_card(
                verts, faces, uvs, origin, direction, width, length, tilt,
                SPRITE[0], SPRITE[1], SPRITE[2], SPRITE[3],
            )
            if detail > 0.8 and rng.random() < 0.6:
                # A crossed card at a slightly different angle fills the bough
                # out without adding many triangles.
                add_card(
                    verts, faces, uvs, origin, direction, width * 0.75, length * 0.68,
                    tilt + math.radians(18), SPRITE[2], SPRITE[1], SPRITE[0], SPRITE[3],
                )

    # Top spire: a few short cards pointing up.
    for k in range(5 if detail > 0.8 else 2):
        a = k / 5 * math.tau + rng.random()
        direction = Vector((math.cos(a), 0, math.sin(a)))
        add_card(
            verts, faces, uvs, (0, height * 0.9, 0), direction,
            0.32, height * 0.11, math.radians(78), SPRITE[0], SPRITE[1], SPRITE[2], SPRITE[3],
        )

    # The tree is built along +Y for convenience; the exporter assumes Blender
    # Z-up, so tip it into Z-up here and let the glTF conversion put it back on
    # +Y in the GLB.
    verts = [(x, -z, y) for (x, y, z) in verts]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    uv_layer = mesh.uv_layers.new(name="UVMap")
    for pi, poly in enumerate(mesh.polygons):
        poly.use_smooth = False
        for li, loop in enumerate(poly.loop_indices):
            uv = uvs[pi][li % len(uvs[pi])]
            uv_layer.data[loop].uv = uv
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(bark_material)
    obj.data.materials.append(needle_material)
    for poly in mesh.polygons:
        poly.material_index = 0 if poly.index < trunk_count else 1
    return obj


def decimate(obj, target_ratio, shade_smooth=False):
    mod = obj.modifiers.new("dec", "DECIMATE")
    mod.ratio = max(0.02, min(1.0, target_ratio))
    mod.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    if shade_smooth:
        for p in obj.data.polygons:
            p.use_smooth = True
    return obj


def join_objects(objs):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def import_model(model_id):
    path = os.path.join(CACHE, model_id, model_id + "_1k.gltf")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    return join_objects(meshes)


def scale_images(size):
    for image in bpy.data.images:
        if image.size[0] > size or image.size[1] > size:
            image.scale(size, size)


def export(obj, filename):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, filename)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_image_format="AUTO",
        export_normals=True,
        export_materials="EXPORT",
    )
    print("wrote", path, os.path.getsize(path) // 1024, "KB")


def main():
    reset()
    needles = make_needle_atlas()
    bark_diff = img(os.path.join(CACHE, "textures", "pine_tree_01_bark_diff_1k.jpg"), 512)
    bark_nor = img(os.path.join(CACHE, "textures", "pine_tree_01_bark_nor_gl_1k.jpg"), 512)
    global bark_material, needle_material
    bark_material = pbr_material("bark", bark_diff, bark_nor, 0.9)
    needle_material = alpha_material("needles", needles)

    variants = [
        ("pine_a", 21.0, 11, 1.0),
        ("pine_b", 16.5, 22, 0.94),
        ("pine_c", 26.0, 33, 1.06),
        ("pine_d", 12.5, 44, 0.9),
    ]
    for name, height, seed, sparse in variants:
        # LOD0 for the trees near the trail, LOD1 for everything past the fog.
        for suffix, detail in (("", 1.0), ("_lod", 0.55)):
            obj = build_conifer(name + suffix, height, seed, sparse, detail)
            export(obj, name + suffix + ".glb")
            bpy.data.objects.remove(obj, do_unlink=True)

    # Poly Haven understory: a fern clump and a dead standing trunk.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    fern = import_model("fern_02")
    decimate(fern, 0.25)
    scale_images(256)
    export(fern, "fern.glb")

    # Mid and low fern LODs. The full 1.5k-triangle fern is only worth it in
    # the strip the camera actually drives past.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    fern_mid = import_model("fern_02")
    decimate(fern_mid, 0.11)
    scale_images(192)
    export(fern_mid, "fern_mid.glb")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    fern_lod = import_model("fern_02")
    decimate(fern_lod, 0.05)
    scale_images(128)
    export(fern_lod, "fern_lod.glb")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    snag = import_model("dead_tree_trunk_02")
    decimate(snag, 0.12)
    scale_images(512)
    export(snag, "snag.glb")

    # Dead logs are a background prop; ten thousand triangles each is absurd.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    snag_lod = import_model("dead_tree_trunk_02")
    decimate(snag_lod, 0.015)
    scale_images(256)
    export(snag_lod, "snag_lod.glb")

    # Poly Haven dirt for the trail ribbon.
    for src, dst in (("dirt_diff_2k.jpg", "road_dirt_diff.jpg"), ("dirt_nor_gl_2k.jpg", "road_dirt_nor.jpg")):
        image = img(os.path.join(CACHE, "textures", src), 1024)
        image.filepath_raw = os.path.join(TEX_OUT, dst)
        image.file_format = "JPEG"
        image.save()
        print("wrote", image.filepath_raw)
    print("done")


if __name__ == "__main__":
    sys.exit(main())
