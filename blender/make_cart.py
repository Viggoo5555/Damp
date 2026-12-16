# Run: blender --background --python make_cart.py   (writes cart.glb next to index.html)
import bpy, os, math
bpy.ops.wm.read_factory_settings(use_empty=True)
def mat(n,c,metal=0.0):
    m=bpy.data.materials.new(n);m.use_nodes=True
    b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*c,1);b.inputs['Metallic'].default_value=metal;b.inputs['Roughness'].default_value=0.4
    return m
steel,red,black=mat('steel',(0.55,0.58,0.65),0.8),mat('red',(0.75,0.03,0.02)),mat('black',(0.02,0.02,0.03))
def P(x,y,z): return (x,y,z)
def tube(a,b,m=steel,r=0.022):
    c=bpy.data.curves.new('t','CURVE');c.dimensions='3D';c.bevel_depth=r;c.bevel_resolution=1;c.use_fill_caps=True
    s=c.splines.new('POLY');s.points.add(1);s.points[0].co=(*a,1);s.points[1].co=(*b,1)
    c.materials.append(m);bpy.context.collection.objects.link(bpy.data.objects.new('t',c))
# Blender: +Y is forward, Z is up. Basket narrows toward the bottom and front.
top=[P(-.6,-.75,1.15),P(.6,-.75,1.15),P(.55,.85,1.15),P(-.55,.85,1.15)]
low=[P(-.45,-.65,.5),P(.45,-.65,.5),P(.4,.65,.6),P(-.4,.65,.6)]
lerp=lambda a,b,t: tuple(i+(j-i)*t for i,j in zip(a,b))
for k in range(4):
    j=(k+1)%4
    for h in (0,.5,1): tube(lerp(low[k],top[k],h),lerp(low[j],top[j],h),r=.035 if h==1 else .018)
    for n in range(7): tube(lerp(low[k],low[j],n/7),lerp(top[k],top[j],n/7))
for n in range(1,6): tube(lerp(low[0],low[1],n/6),lerp(low[3],low[2],n/6))
for x in (-.5,.5):
    tube((x,-.75,1.15),(x,-.92,1.3));tube((x,-.65,.5),(x,-.55,.2),r=.035);tube((x,-.55,.2),(x,.65,.2),r=.035);tube((x,.65,.6),(x,.65,.2),r=.035)
    for y in (-.55,.65):
        bpy.ops.mesh.primitive_torus_add(major_radius=.11,minor_radius=.045,location=(x,y,.155),rotation=(0,math.pi/2,0))
        bpy.context.object.data.materials.append(black)
tube((-.62,-.92,1.3),(.62,-.92,1.3),red,.06)
out=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','cart.glb')
bpy.ops.export_scene.gltf(filepath=out,export_format='GLB')
