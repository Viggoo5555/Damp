# Run: blender --background --python blender/make_character.py  (writes character.glb)
import bpy, os, json
root=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..')
src=open(os.path.join(root,'index.html'),encoding='utf-8').read()
body=json.loads(src.split('const BODY=')[1].split(';\n//END BODY')[0])
bpy.ops.wm.read_factory_settings(use_empty=True)
mats={}
def mat(h):
    if h not in mats:
        m=mats[h]=bpy.data.materials.new(h);m.use_nodes=True
        lin=[(int(h[i:i+2],16)/255)**2.2 for i in (1,3,5)]
        m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value=(*lin,1)
    return mats[h]
for w,h,d,c,x,y,z,rx in body:
    # game is Y up, Blender is Z up
    bpy.ops.mesh.primitive_cube_add(size=1,location=(x,-z,y+0.6))
    o=bpy.context.object;o.scale=(w,d,h);bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    o.rotation_euler.x=rx;o.data.materials.append(mat(c))
    b=o.modifiers.new('round','BEVEL');b.width=min(w,h,d)*0.28;b.segments=2
bpy.ops.export_scene.gltf(filepath=os.path.join(root,'character.glb'),export_format='GLB',export_apply=True)
