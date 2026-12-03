"""Ground, road and grass assets, built headlessly with Blender.

    tools/blender/run.sh tools/blender/build_ground.py

Two jobs:

1. Web-size the Poly Haven photographs. The 4k road and 2k ground maps are
   several megabytes each; the copies written to games/offroad/assets/textures
   are 1k for ground detail, 2k for the trail, and a 1k environment HDR for the
   car paint reflections.
2. Generate the grass tufts. Poly Haven has no usable grass clump model, so the
   tufts are real geometry here (tapered, curved blades with a dark base and
   light tip) rather than alpha cards. That costs a few hundred triangles per
   tuft but no alpha overdraw, which is the expensive part at forest density.

Everything written here is derived from CC0 Poly Haven sources.
"""

import math
import os
import random

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, "tools", "polyhaven", "cache")
OUT = os.path.join(ROOT, "games", "offroad", "assets", "forest")
TEX_OUT = os.path.join(ROOT, "games", "offroad", "assets", "textures")


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def load(path):
    return bpy.data.images.load(path, check_existing=False)


def save_jpg(image, name, size, quality=82):
    if size and (image.size[0] > size or image.size[1] > size):
        image.scale(size, size)
    dst = os.path.join(TEX_OUT, name)
    scene = bpy.context.scene
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = quality
    scene.render.image_settings.color_mode = "RGB"
    image.save_render(dst, scene=scene)
    print("wrote", dst, os.path.getsize(dst) // 1024, "KB")


def save_hdr(image, name, size):
    if size and (image.size[0] > size or image.size[1] > size):
        image.scale(size, size // 2)
    dst = os.path.join(TEX_OUT, name)
    image.file_format = "HDR"
    image.filepath_raw = dst
    image.save()
    print("wrote", dst, os.path.getsize(dst) // 1024, "KB")


def textures():
    """Web-size the photo scans used by the ground, trail and shoulders."""
    pairs = [
        ("forest_floor_diff_2k.jpg", "ground_diff.jpg", 1024),
        ("forest_floor_nor_gl_2k.jpg", "ground_nor.jpg", 1024),
        ("dirt_diff_4k.jpg", "road_dirt_diff.jpg", 2048),
        ("dirt_nor_gl_4k.jpg", "road_dirt_nor.jpg", 2048),
        ("gravel_floor_diff_2k.jpg", "road_gravel_diff.jpg", 1024),
        ("gravel_floor_nor_gl_2k.jpg", "road_gravel_nor.jpg", 1024),
    ]
    for src, dst, size in pairs:
        path = os.path.join(CACHE, "textures", src)
        if not os.path.exists(path):
            print("missing", path, "- run tools/polyhaven/fetch_assets.py")
            continue
        save_jpg(load(path), dst, size)

    hdr = os.path.join(CACHE, "hdri", "forest_slope_2k.hdr")
    if os.path.exists(hdr):
        save_hdr(load(hdr), "env_forest.hdr", 1024)


def grass_material():
    mat = bpy.data.materials.new("grass")
    mat.use_nodes = True
    mat.use_backface_culling = False
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.88
    bsdf.inputs["Metallic"].default_value = 0.0
    attr = nodes.new("ShaderNodeVertexColor")
    attr.layer_name = "Col"
    attr.location = (-420, 220)
    links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def build_grass(name, blades, segments, height, seed, tilt=1.0):
    """A tuft of tapered, curved blades. Double sided, vertex coloured."""
    rng = random.Random(seed)
    verts, faces, colours = [], [], []
    dark = (0.15, 0.19, 0.075)
    light = (0.52, 0.60, 0.24)

    for _ in range(blades):
        angle = rng.uniform(0, math.tau)
        ca, sa = math.cos(angle), math.sin(angle)
        h = height * rng.uniform(0.55, 1.25)
        w = 0.0055 * rng.uniform(0.6, 1.5)
        lean = rng.uniform(0.12, 0.6) * tilt
        hue = rng.uniform(0.85, 1.15)
        sway = rng.uniform(0.0, 0.08)
        start = len(verts)

        for i in range(segments + 1):
            t = i / segments
            r = lean * h * t * t + math.sin(t * math.pi) * sway
            y = h * (t - 0.18 * t * t)
            width = w * (1.0 - 0.92 * t)
            px, pz = -sa * width, ca * width
            cx, cz = ca * r, sa * r
            verts.append((cx - px, y, cz - pz))
            verts.append((cx + px, y, cz + pz))
            mix = t ** 0.65
            col = [dark[k] + (light[k] - dark[k]) * mix for k in range(3)]
            col = [min(1.0, c * hue) for c in col]
            colours.append(tuple(col) + (1.0,))
            colours.append(tuple(col) + (1.0,))

        for i in range(segments):
            a = start + i * 2
            faces.append((a, a + 1, a + 3, a + 2))

    mesh = bpy.data.meshes.new(name)
    # Build along +Y, then swap to the exporter's Y-up frame.
    up = [(x, -z, y) for (x, y, z) in verts]
    mesh.from_pydata(up, [], faces)
    mesh.materials.append(grass_material())
    layer = mesh.color_attributes.new(name="Col", type="BYTE_COLOR", domain="POINT")
    for i, col in enumerate(colours):
        layer.data[i].color = col
    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def export(obj, name):
    for other in bpy.context.scene.objects:
        other.select_set(other is obj)
    dst = os.path.join(OUT, name)
    bpy.ops.export_scene.gltf(
        filepath=dst,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
    )
    print("wrote", dst, os.path.getsize(dst) // 1024, "KB")


def grass():
    reset()
    export(build_grass("grass", 36, 2, 0.52, 11), "grass.glb")
    reset()
    export(build_grass("grass_lod", 10, 1, 0.48, 12), "grass_lod.glb")


def main():
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(TEX_OUT, exist_ok=True)
    textures()
    grass()
    print("done")


if __name__ == "__main__":
    main()
