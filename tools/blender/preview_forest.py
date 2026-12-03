"""Render the forest GLBs to a contact sheet with Cycles (headless preview)."""
import os, sys, math
import bpy
from mathutils import Vector

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "games", "offroad", "assets", "forest")
DEST = sys.argv[-1] if sys.argv[-1].endswith(".png") else "/tmp/forest_preview.png"

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 24
scene.cycles.device = "CPU"
scene.render.resolution_x = 1200
scene.render.resolution_y = 820
scene.render.film_transparent = False

files = ["pine_c.glb", "pine_a.glb", "pine_b.glb", "pine_d.glb", "snag.glb", "fern.glb"]
x = 0.0
for f in files:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, f))
    new = [o for o in bpy.data.objects if o not in before]
    for o in new:
        o.location.x = x
        o.location.y = 0
    x += 9.0

world = bpy.data.worlds.new("w")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.35, 0.42, 0.36, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.9
scene.world = world

sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 4.0
sun.data.angle = math.radians(6)
sun.rotation_euler = (math.radians(52), math.radians(8), math.radians(35))
scene.collection.objects.link(sun)

cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
cam.data.lens = 45
cam.location = (x * 0.5 - 4.5, -78, 14)
scene.collection.objects.link(cam)
scene.camera = cam
target = Vector((x * 0.5 - 4.5, 0, 12.0))
direction = target - cam.location
cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()

scene.render.filepath = DEST
scene.render.image_settings.file_format = "PNG"
bpy.ops.render.render(write_still=True)
print("rendered", DEST)
