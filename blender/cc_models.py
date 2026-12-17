# CART CHAOS - Blender model library.
# Builds every game asset as low-poly, flat-shaded geometry with named materials and exports GLBs.
#   blender --background --python blender/make_models.py        (writes GLBs + models.js next to index.html)
# or paste/exec this file in a live Blender and call build_all(out_dir, showcase=True).
#
# Conventions: Blender Z is up and +Y is the way the cart drives. The glTF exporter turns that into the
# game's Y-up with the cart driving toward -Z. Every asset is built around its own origin:
#   ground-based (origin on the floor): cart, character, flag, tree, finish, island (origin = grass top)
#   centred: coin, crate, barrier, barrel, cloud, ramp (origin = ramp floor centre)
# Materials are named "cc#rrggbb" because the game recolours cart / kid materials by that name.
import bpy, bmesh, math, os, json, base64, random
from mathutils import Matrix, Vector, Euler

# ---------------------------------------------------------------- materials
def _lin(c): return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
def hex2lin(h): return tuple(_lin(int(h[i:i + 2], 16) / 255) for i in (1, 3, 5))

def mat(hexcol, rough=0.65, metal=0.0, emit=0.0, tag=''):
    name = 'cc' + hexcol + tag
    m = bpy.data.materials.get(name)
    if m: return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    c = hex2lin(hexcol)
    b.inputs['Base Color'].default_value = (*c, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*c, 1)
        b.inputs['Emission Strength'].default_value = emit
    m.diffuse_color = (*c, 1)
    m.roughness = rough
    m.metallic = metal
    return m

# ---------------------------------------------------------------- mesh builder
class Mesh:
    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.mats = []
        self.done = self.bm.faces.layers.int.new('done')

    def _seal(self, m):
        if m not in self.mats: self.mats.append(m)
        mi = self.mats.index(m)
        for f in self.bm.faces:
            if not f[self.done]:
                f[self.done] = 1
                f.material_index = mi

    def _M(self, c, rot=(0, 0, 0), s=(1, 1, 1)):
        return Matrix.Translation(c) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((*s, 1))

    def box(self, m, c=(0, 0, 0), s=(1, 1, 1), rot=(0, 0, 0), bevel=0):
        r = bmesh.ops.create_cube(self.bm, size=1.0, matrix=self._M(c, rot, s))
        if bevel:
            es = list({e for v in r['verts'] for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=es, offset=bevel, segments=1, affect='EDGES')
        self._seal(m)

    def bar(self, m, a, b, w, w2=None):
        a, b = Vector(a), Vector(b)
        d = b - a
        q = Vector((0, 0, 1)).rotation_difference(d)
        M = Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4() @ Matrix.Diagonal((w, w2 or w, d.length, 1))
        bmesh.ops.create_cube(self.bm, size=1.0, matrix=M)
        self._seal(m)

    def cyl(self, m, a, b, r1, r2=None, sides=8, cap=True, twist=0.0):
        a, b = Vector(a), Vector(b)
        d = b - a
        q = Vector((0, 0, 1)).rotation_difference(d)
        M = Matrix.Translation((a + b) / 2) @ q.to_matrix().to_4x4() @ Matrix.Rotation(twist, 4, 'Z')
        bmesh.ops.create_cone(self.bm, cap_ends=cap, cap_tris=False, segments=sides, radius1=r1,
                              radius2=r1 if r2 is None else r2, depth=d.length, matrix=M)
        self._seal(m)

    def sphere(self, m, c, r, sc=(1, 1, 1), seg=8, rings=6, rot=(0, 0, 0)):
        bmesh.ops.create_uvsphere(self.bm, u_segments=seg, v_segments=rings, radius=1.0,
                                  matrix=self._M(c, rot, (r * sc[0], r * sc[1], r * sc[2])))
        self._seal(m)

    def ico(self, m, c, r, sc=(1, 1, 1), sub=1, rot=(0, 0, 0)):
        bmesh.ops.create_icosphere(self.bm, subdivisions=sub, radius=1.0,
                                   matrix=self._M(c, rot, (r * sc[0], r * sc[1], r * sc[2])))
        self._seal(m)

    def pyramid(self, m, c, r, h, sides=7, twist=0.0, jit=0.0, rnd=None):
        rnd = rnd or random.Random(1)
        ring = []
        for i in range(sides):
            a = twist + 2 * math.pi * i / sides
            rr = r * (1 + rnd.uniform(-jit, jit))
            ring.append(self.bm.verts.new((c[0] + rr * math.cos(a), c[1] + rr * math.sin(a), c[2])))
        apex = self.bm.verts.new((c[0], c[1], c[2] + h))
        fs = [self.bm.faces.new((ring[(i + 1) % sides], ring[i], apex)) for i in range(sides)]
        fs.append(self.bm.faces.new(ring[::-1]))
        bmesh.ops.recalc_face_normals(self.bm, faces=fs)
        self._seal(m)

    def prism(self, m, pts, c0, c1, axis='y'):
        """Extrude the 2D polygon pts between c0 and c1 along `axis` (x: pts=(y,z) | y: pts=(x,z) | z: pts=(x,y))."""
        def P(p, t): return {'x': (t, p[0], p[1]), 'y': (p[0], t, p[1]), 'z': (p[0], p[1], t)}[axis]
        a = [self.bm.verts.new(P(p, c0)) for p in pts]
        b = [self.bm.verts.new(P(p, c1)) for p in pts]
        n = len(pts)
        fs = [self.bm.faces.new(a), self.bm.faces.new(b[::-1])]
        fs += [self.bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i])) for i in range(n)]
        bmesh.ops.recalc_face_normals(self.bm, faces=fs)
        self._seal(m)

    def lathe(self, m, prof, sides=10, axis='x', c=(0, 0, 0), cap=True, twist=0.0):
        rings = []
        for t, r in prof:
            ring = []
            for i in range(sides):
                a = twist + 2 * math.pi * i / sides
                u, v = r * math.cos(a), r * math.sin(a)
                p = {'x': (t, u, v), 'y': (v, t, u), 'z': (u, v, t)}[axis]
                ring.append(self.bm.verts.new(Vector(p) + Vector(c)))
            rings.append(ring)
        fs = []
        for k in range(len(rings) - 1):
            for i in range(sides):
                j = (i + 1) % sides
                fs.append(self.bm.faces.new((rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i])))
        if cap:
            fs.append(self.bm.faces.new(rings[0]))
            fs.append(self.bm.faces.new(rings[-1][::-1]))
        bmesh.ops.recalc_face_normals(self.bm, faces=fs)
        self._seal(m)

    def outward(self, centre):
        """Flip faces that point toward `centre` (for convex-ish blobs built from open bands)."""
        centre = Vector(centre)
        self.bm.normal_update()
        for f in self.bm.faces:
            if f.normal.dot(f.calc_center_median() - centre) < 0: f.normal_flip()

    def build(self, coll, name=None):
        bm = self.bm
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        me = bpy.data.meshes.new(name or self.name)
        bm.to_mesh(me)
        bm.free()
        for m in self.mats: me.materials.append(m)
        for p in me.polygons: p.use_smooth = False
        ob = bpy.data.objects.new(name or self.name, me)
        coll.objects.link(ob)
        return ob

def lerp(a, b, t): return tuple(i + (j - i) * t for i, j in zip(a, b))

# ---------------------------------------------------------------- palette
STEEL, RED, DRED = '#aeb4c2', '#e5322d', '#c4231f'
NAVY, CREAM, GOLD, DGOLD = '#232a3d', '#f7efe0', '#ffc928', '#e59a0c'
BLACK = '#1b1d26'

# ---------------------------------------------------------------- CART
def build_cart(coll):
    b = Mesh('cart')
    steel = mat(STEEL, 0.38, 0.25)
    red = mat(RED, 0.5)
    tire = mat(BLACK, 0.95)
    hub = mat('#8a91a3', 0.4, 0.3)
    orange = mat('#ff8a1f', 0.6)
    lamp = mat('#fff1a8', 0.3, 0, 0.9, 'lamp')
    dark = mat('#3a4056', 0.6, 0.2)
    top_z, bot_z = 1.1, 0.46
    T = [(-.58, -.78), (.58, -.78), (.5, .78), (-.5, .78)]       # basket rim: back-left, back-right, front-right, front-left
    B = [(-.42, -.62), (.42, -.62), (.36, .6), (-.36, .6)]        # basket floor
    P = lambda pt, z: (pt[0], pt[1], z)
    for k in range(4):
        j = (k + 1) % 4
        b.bar(steel, P(T[k], top_z), P(T[j], top_z), 0.06, 0.05)        # chunky rim
        b.bar(steel, P(B[k], bot_z), P(B[j], bot_z), 0.04)
        b.bar(steel, P(B[k], bot_z), P(T[k], top_z), 0.05)             # corner posts
        for t in (1 / 3, 2 / 3):                                        # horizontal wires
            za = bot_z + (top_z - bot_z) * t
            b.bar(steel, P(lerp(B[k], T[k], t), za), P(lerp(B[j], T[j], t), za), 0.03)
        n = 5 if k % 2 == 0 else 7                                      # vertical wires
        for s in range(1, n):
            u = s / n
            b.bar(steel, P(lerp(B[k], B[j], u), bot_z), P(lerp(T[k], T[j], u), top_z), 0.026)
    for s in range(1, 5):                                               # floor wires
        u = s / 5
        b.bar(steel, P(lerp(B[0], B[1], u), bot_z), P(lerp(B[3], B[2], u), bot_z), 0.026)
    for s in range(1, 7):
        u = s / 7
        b.bar(steel, P(lerp(B[0], B[3], u), bot_z), P(lerp(B[1], B[2], u), bot_z), 0.026)
    # lower tray + frame
    tz = 0.27
    for x in (-.42, .42):
        b.bar(steel, (x, -.6, tz), (x, .6, tz), 0.05)
        b.bar(steel, (x, -.6, tz), (x * 1.0, -.62, bot_z), 0.045)
        b.bar(steel, (x, .6, tz), (x * .86, .6, bot_z), 0.045)
    for y in (-.6, .6): b.bar(steel, (-.42, y, tz), (.42, y, tz), 0.045)
    for x in (-.28, -.14, 0, .14, .28): b.bar(steel, (x, -.6, tz), (x, .6, tz), 0.028)
    # caster mounts (the wheels are separate so the game can animate suspension)
    for x in (-.42, .42):
        for y in (-.56, .56):
            b.box(dark, (x, y, .43), (.13, .13, .035))
            for s in (-1, 1): b.box(dark, (x + s * .06, y, .32), (.026, .11, .22))
    # handle
    for x in (-.52, .52): b.bar(steel, (x, -.76, 1.08), (x * 1.04, -.9, 1.3), 0.05)
    b.cyl(red, (-.6, -.9, 1.3), (.6, -.9, 1.3), 0.05, sides=8)
    for x in (-.6, .6): b.cyl(mat(NAVY, .6), (x, -.9, 1.3), (x * 1.04, -.9, 1.3), .058, sides=8)
    # child seat flap + legs
    b.box(red, (0, -.5, .7), (.8, .44, .045), bevel=.01)
    for x in (-.36, .36): b.bar(steel, (x, -.3, .68), (x, -.32, .46), 0.03)
    # front bumper
    b.cyl(red, (-.4, .72, .34), (.4, .72, .34), .04, sides=8)
    for x in (-.36, .36): b.bar(steel, (x, .6, tz), (x, .72, .34), 0.03)
    # headlights
    for x in (-.3, .3):
        b.cyl(dark, (x, .74, .98), (x, .81, .98), .085, sides=8)
        b.cyl(lamp, (x, .8, .98), (x, .835, .98), .062, sides=8)
    # antenna flag
    b.bar(dark, (.5, -.82, 1.1), (.5, -.82, 1.95), 0.022)
    b.prism(orange, [(-.82, 1.95), (-.82, 1.66), (-1.2, 1.8)], .49, .51, axis='x')
    return b.build(coll)

# ---------------------------------------------------------------- WHEEL (centred, axle along X, radius 0.17)
def build_wheel(coll):
    b = Mesh('wheel')
    tire, tread = mat(BLACK, .95), mat('#2d3140', .9)
    rim, hub = mat(STEEL, .38, .25), mat('#6c7386', .4, .35)
    R, W = .17, .13
    b.cyl(tire, (-W / 2, 0, 0), (W / 2, 0, 0), R, sides=14, twist=.12)
    for i in range(12):                                             # chunky low-poly tread lugs
        a = 2 * math.pi * i / 12
        b.box(tread, (0, R * .98 * math.cos(a), R * .98 * math.sin(a)), (W * .86, .065, .04), rot=(a, 0, 0))
    b.cyl(rim, (-W / 2 - .008, 0, 0), (W / 2 + .008, 0, 0), R * .64, sides=12, twist=.12)
    b.cyl(hub, (-W / 2 - .02, 0, 0), (W / 2 + .02, 0, 0), R * .3, sides=8)
    for i in range(5):                                              # hub bolts
        a = 2 * math.pi * i / 5
        b.cyl(hub, (-W / 2 - .026, R * .42 * math.cos(a), R * .42 * math.sin(a)),
              (W / 2 + .026, R * .42 * math.cos(a), R * .42 * math.sin(a)), .022, sides=6)
    return b.build(coll)

# ---------------------------------------------------------------- CHARACTER (seated in the cart)
# ---------------------------------------------------------------- CHARACTER RIG (root + legs + torso + head, with NLA clips)
CHAR_TORSO_PIVOT = (0, -.45, 1.0)
CHAR_HEAD_PIVOT = (0, -.45, 1.31)

def _char_part(coll, name, pivot, build_fn):
    b = Mesh(name)
    build_fn(b)
    ob = b.build(coll)
    ob.data.transform(Matrix.Translation(-Vector(pivot)))
    ob.location = pivot
    ob.rotation_mode = 'XYZ'
    return ob

def _char_clip(ob, clip, keys):
    """keys: [(frame, (rx, ry, rz)), ...] -> action pushed onto an NLA track named clip."""
    ad = ob.animation_data_create()
    act = bpy.data.actions.new(ob.name + '_' + clip)
    ad.action = act
    for f, rot in keys:
        ob.rotation_euler = rot
        ob.keyframe_insert('rotation_euler', frame=f)
    ad.action = None
    ob.rotation_euler = (0, 0, 0)
    tr = ad.nla_tracks.new(); tr.name = clip
    st = tr.strips.new(clip, int(keys[0][0]), act); st.name = clip
    st.action_frame_start = keys[0][0]; st.action_frame_end = keys[-1][0]

def build_character(coll):
    skin, hood, dhood, hair = mat('#f2b98d', .8), mat(RED, .85), mat(DRED, .85), mat('#5a3320', .9)
    jeans, shoe, sole = mat('#34507a', .9), mat(CREAM, .7), mat(NAVY, .8)
    toe = mat(RED, .6)
    strap, lens, eye, mouth = mat(NAVY, .6), mat('#6fd6ff', .15, .0, .45, 'lens'), mat(BLACK, .5), mat('#b5483a', .8)
    root = bpy.data.objects.new('CharRoot', None); coll.objects.link(root)
    # legs, pelvis and sneakers stay planted in the cart
    def legs(b):
        b.box(jeans, (0, -.45, .82), (.42, .3, .2), bevel=.04)
        for s in (-1, 1):
            hip, knee, ank = (s * .12, -.4, .82), (s * .13, .1, .88), (s * .14, .26, .58)
            b.sphere(jeans, hip, .105, seg=7, rings=5)
            b.cyl(jeans, hip, knee, .1, .088, sides=7)
            b.sphere(jeans, knee, .09, seg=7, rings=5)
            b.cyl(jeans, knee, ank, .086, .068, sides=7)
            b.box(shoe, (s * .14, .33, .53), (.15, .28, .12), bevel=.03)
            b.box(sole, (s * .14, .33, .475), (.16, .29, .03))
            b.box(toe, (s * .14, .42, .54), (.12, .08, .1), bevel=.025)
    # torso, hoodie and arms pivot at the waist
    def torso(b):
        b.box(hood, (0, -.47, 1.06), (.46, .3, .4), bevel=.07)
        b.box(dhood, (0, -.47, .89), (.48, .32, .06), bevel=.02)
        b.sphere(dhood, (0, -.58, 1.27), .2, sc=(1.1, .65, .55), seg=8, rings=5)
        b.box(dhood, (0, -.33, .98), (.28, .06, .13), bevel=.02)
        b.cyl(skin, (0, -.45, 1.22), (0, -.45, 1.33), .075, sides=7)
        for s in (-1, 1):
            sh, el, hd = (s * .27, -.45, 1.2), (s * .43, -.33, 1.02), (s * .52, .02, 1.1)
            b.sphere(hood, sh, .1, seg=7, rings=5)
            b.cyl(hood, sh, el, .08, .072, sides=7)
            b.cyl(hood, el, hd, .072, .066, sides=7)
            b.cyl(dhood, lerp(el, hd, .8), hd, .07, .07, sides=7)
            b.sphere(skin, (hd[0], hd[1] + .05, hd[2]), .068, seg=7, rings=5)
    # head, hair and goggles pivot at the neck
    def head(b):
        hc = (0, -.45, 1.52)
        b.ico(skin, hc, .24, sc=(1.05, .98, 1.0), sub=2)
        for s in (-1, 1):
            b.sphere(skin, (s * .25, -.45, 1.5), .06, sc=(.5, .8, 1), seg=6, rings=4)
            b.sphere(eye, (s * .09, -.217, 1.5), .028, seg=6, rings=4)
        b.sphere(skin, (0, -.215, 1.46), .04, seg=6, rings=4)
        b.box(mouth, (0, -.222, 1.4), (.1, .02, .03))
        b.ico(hair, (0, -.5, 1.575), .26, sc=(1.02, .98, .78), sub=2)
        rnd = random.Random(4)
        for k, (x, y, rz) in enumerate([(-.15, -.45, .5), (-.03, -.38, -.2), (.12, -.47, .3), (.02, -.58, -.5), (-.14, -.6, .6), (.15, -.6, -.3)]):
            b.pyramid(hair, (x, y, 1.72 + rnd.uniform(-.02, .02)), .075, .15 + rnd.uniform(0, .05), sides=5, twist=rz)
        for i in range(14):
            a = 2 * math.pi * i / 14
            px, py = .265 * math.cos(a), -.45 + .245 * math.sin(a)
            b.box(strap, (px, py, 1.645), (.075, .075, .07), rot=(0, 0, a + math.pi / 2))
        for s in (-1, 1):
            b.cyl(strap, (s * .1, -.2, 1.65), (s * .1, -.255, 1.65), .08, sides=8)
            b.cyl(lens, (s * .1, -.195, 1.65), (s * .1, -.22, 1.65), .056, sides=8)
    legs_ob = _char_part(coll, 'CharLegs', (0, 0, 0), legs)
    torso_ob = _char_part(coll, 'CharTorso', CHAR_TORSO_PIVOT, torso)
    head_ob = _char_part(coll, 'CharHead', CHAR_HEAD_PIVOT, head)
    for ob in (legs_ob, torso_ob, head_ob): ob.parent = root
    # Blender clips (24 fps): idle, air, crash, finish. Torso and head share track names so NLA export merges them.
    clips = {
        'idle': {
            'torso': [(1, (0, 0, 0)), (16, (.03, .045, .02)), (31, (0, 0, 0)), (46, (-.025, -.04, -.02)), (61, (0, 0, 0))],
            'head': [(1, (0, 0, 0)), (16, (-.03, -.05, .05)), (31, (.02, .16, -.08)), (46, (.02, .06, .06)), (61, (0, 0, 0))]},
        'air': {
            'torso': [(1, (-.42, 0, 0)), (11, (-.5, .06, .03)), (21, (-.42, 0, 0))],
            'head': [(1, (.18, 0, 0)), (11, (.24, -.08, -.04)), (21, (.18, 0, 0))]},
        'crash': {
            'torso': [(1, (.35, .3, .25)), (6, (-.28, -.36, -.3)), (11, (.32, .26, .22)), (16, (-.2, -.22, -.16)), (22, (.2, .14, .1)), (31, (0, 0, 0))],
            'head': [(1, (-.2, -.3, -.25)), (6, (.26, .36, .3)), (11, (-.22, -.26, -.2)), (16, (.16, .2, .15)), (22, (-.1, -.1, -.08)), (31, (0, 0, 0))]},
        'finish': {
            'torso': [(1, (0, 0, 0)), (7, (.12, .1, 0)), (13, (-.3, -.12, 0)), (19, (-.12, .12, 0)), (25, (-.32, -.1, 0)), (31, (-.14, .1, 0)), (37, (-.28, -.08, 0)), (43, (-.1, .05, 0)), (49, (0, 0, 0))],
            'head': [(1, (0, 0, 0)), (7, (-.08, -.08, 0)), (13, (.22, .12, 0)), (19, (.08, -.12, 0)), (25, (.24, .1, 0)), (31, (.1, -.1, 0)), (37, (.2, .08, 0)), (43, (.08, -.04, 0)), (49, (0, 0, 0))]},
    }
    for clip, parts in clips.items():
        _char_clip(torso_ob, clip, parts['torso'])
        _char_clip(head_ob, clip, parts['head'])
    return root

# ---------------------------------------------------------------- RAMP  (origin: centre of the floor, low end at -Y, 6 wide x 5 long x 1.8 high)
def build_ramp(coll):
    b = Mesh('ramp')
    pa, pb, dw, hz, steel = mat('#d99c5c', .85), mat('#c98b4e', .85), mat('#7a4f2d', .9), mat('#ffc928', .6), mat('#3a4056', .6, .2)
    blk = mat(BLACK, .7)
    W, Lh, H = 3.0, 2.5, 1.8
    L = math.hypot(2 * Lh, H)
    th = math.atan2(H, 2 * Lh)
    u = Vector((0, math.cos(th), math.sin(th)))      # along the slope
    n = Vector((0, -math.sin(th), math.cos(th)))     # slope normal
    start = Vector((0, -Lh, 0))
    # solid core slightly below the boards (sides stay visible)
    b.prism(dw, [(-Lh, 0), (Lh, 0), (Lh, H - .13), (-Lh + .15, 0.001)], -W + .08, W - .08, axis='x')
    # planks across the slope
    N = 12
    seg = L / N
    for i in range(N):
        c = start + u * (seg * (i + .5)) - n * .05
        b.box(pa if i % 2 == 0 else pb, tuple(c), (2 * W, seg - .035, .1), rot=(th, 0, 0))
    # side beams, posts and braces
    for s in (-1, 1):
        x = s * (W - .03)
        b.bar(dw, (x, -Lh, .08), (x, Lh, .08), .14, .16)
        b.bar(dw, (x, -Lh + .1, .12), (x, Lh - .05, H - .08), .1, .14)           # top stringer follows the slope
        for yy in (-1.5, -.5, .5, 1.5, 2.4):
            zz = (yy + Lh) / (2 * Lh) * H
            b.bar(dw, (x, yy, .05), (x, yy, max(.12, zz - .12)), .13, .13)
        b.bar(steel, (x, -1.6, .1), (x, 1.5, H - .35), .05, .09)                 # diagonal brace
    # hazard lip at the high edge
    segs = 8
    w = 2 * W / segs
    for i in range(segs):
        x0 = -W + i * w
        c = start + u * (L - .22) + n * .015
        b.box(hz if i % 2 == 0 else blk, (x0 + w / 2, c.y, c.z), (w, .42, .035), rot=(th, 0, 0))
    return b.build(coll)

# ---------------------------------------------------------------- CRATE (1.2 cube, centred)
def build_crate(coll):
    b = Mesh('crate')
    wood, dwood, nail = mat('#c98b4e', .9), mat('#9c6535', .9), mat('#4a4f5e', .5, .3)
    b.box(wood, (0, 0, 0), (1.12, 1.12, 1.12))
    for x in (-.53, .53):
        for y in (-.53, .53): b.box(dwood, (x, y, 0), (.14, .14, 1.2))                # corner posts
    for z in (-.53, .53):                                                              # rim bars top and bottom
        for x in (-.53, .53): b.box(dwood, (x, 0, z), (.14, .92, .14))
        for y in (-.53, .53): b.box(dwood, (0, y, z), (.92, .14, .14))
    d = .78
    for s in (-1, 1):
        b.bar(dwood, (s * .585, -d / 2 * 1.0, -d / 2), (s * .585, d / 2, d / 2), .06, .11)     # diagonals on the x faces
        b.bar(dwood, (-d / 2, s * .585, -d / 2), (d / 2, s * .585, d / 2), .11, .06)           # on the y faces
    b.bar(dwood, (-d / 2, -d / 2, .585), (d / 2, d / 2, .585), .11, .06)                       # top
    b.bar(dwood, (-d / 2, d / 2, -.585), (d / 2, -d / 2, -.585), .11, .06)                     # bottom
    for x in (-.53, .53):
        for y in (-.53, .53):
            for z in (-.53, .53): b.box(nail, (x * 1.0, y * 1.0, z * 1.0), (.17, .17, .17))
    return b.build(coll)

# ---------------------------------------------------------------- BARRIER (3 x 0.6 x 1, centred)
def build_barrier(coll):
    b = Mesh('barrier')
    white, red, leg = mat(CREAM, .7), mat(RED, .7), mat('#3a4056', .6, .2)
    amber = mat('#ffb400', .3, 0, .9, 'amber')
    for zc in (.28, -.12):                                                              # two striped boards
        hh = .3
        b.box(white, (0, 0, zc), (3.0, .09, hh), bevel=.012)
        for k in range(-7, 7):                                                          # diagonal stripes, both faces
            x0 = k * .21
            pts = [(x0, zc - hh / 2), (x0 + .105, zc - hh / 2), (x0 + .105 + .12, zc + hh / 2), (x0 + .12, zc + hh / 2)]
            pts = [(min(max(x, -1.5), 1.5), z) for x, z in pts]
            if abs(pts[0][0] - pts[1][0]) < .01 and abs(pts[2][0] - pts[3][0]) < .01: continue
            b.prism(red, pts, .045, .052, axis='y')
            b.prism(red, pts, -.052, -.045, axis='y')
    for x in (-1.2, 1.2):                                                               # A-frame legs
        for s in (-1, 1): b.bar(leg, (x, s * .05, .4), (x, s * .27, -.5), .07, .06)
        b.bar(leg, (x, -.21, -.28), (x, .21, -.28), .04)
    b.cyl(leg, (1.2, 0, .42), (1.2, 0, .5), .1, .08, sides=8)
    b.cyl(amber, (1.2, 0, .5), (1.2, 0, .6), .08, .07, sides=8)                         # warning lamp
    return b.build(coll)

# ---------------------------------------------------------------- BARREL (axis = X, 1.6 long, centred)
def build_barrel(coll):
    b = Mesh('barrel')
    red, steel, yel, dk = mat(RED, .55), mat('#c3c8d4', .4, .4), mat('#ffc928', .6), mat(DRED, .6)
    prof = lambda x: .56 + .14 * (1 - (x / .8) ** 2)                  # bulged barrel
    xs = [-.8, -.65, -.4, -.15, 0, .15, .4, .65, .8]
    b.lathe(red, [(x, prof(x)) for x in xs], sides=10)
    b.lathe(yel, [(x, prof(x) + .02) for x in (-.2, -.1, 0, .1, .2)], sides=10, cap=False)
    for x0 in (-.6, .6):
        b.lathe(steel, [(x0 - .05, prof(x0 - .05) + .025), (x0 + .05, prof(x0 + .05) + .025)], sides=10, cap=False)
    for s in (-1, 1):
        b.lathe(dk, [(s * .8, .5), (s * .83, .5)], sides=10, cap=True)          # raised end lids
        b.cyl(steel, (s * .83, 0, .2), (s * .86, 0, .2), .07, sides=6)              # bung
    return b.build(coll)

# ---------------------------------------------------------------- COIN (disc faces +/-Y, 0.8 across)
def build_coin(coll):
    b = Mesh('coin')
    rim, face, star = mat(DGOLD, .35, .4, .25, 'rim'), mat(GOLD, .3, .5, .35, 'face'), mat('#fff2a8', .3, .2, .5, 'star')
    b.cyl(rim, (0, -.06, 0), (0, .06, 0), .4, sides=14, twist=.2)
    b.cyl(face, (0, -.07, 0), (0, .07, 0), .33, sides=14, twist=.2)
    pts = []
    for i in range(10):
        r = .22 if i % 2 == 0 else .09
        a = math.pi / 2 + i * math.pi / 5
        pts.append((r * math.cos(a), r * math.sin(a)))
    b.prism(star, pts, .07, .085, axis='y')
    b.prism(star, pts[::-1], -.085, -.07, axis='y')
    return b.build(coll)

# ---------------------------------------------------------------- CHECKPOINT FLAG (origin on the ground, flag toward +X)
def build_flag(coll):
    b = Mesh('flag')
    pole, base, gold, dk, wh = mat(CREAM, .6), mat(RED, .6), mat(GOLD, .3, .5, .3, 'face'), mat(NAVY, .7), mat(CREAM, .8)
    b.cyl(base, (0, 0, 0), (0, 0, .12), .3, .26, sides=8)
    b.cyl(pole, (0, 0, .12), (0, 0, 2.75), .045, sides=8)
    b.sphere(gold, (0, 0, 2.8), .09, seg=8, rings=6)
    nx, nz, w, h = 8, 6, 1.0, .72
    for i in range(nx):
        for k in range(nz):
            m = dk if (i + k) % 2 == 0 else wh
            def vtx(ii, kk, t):
                u = ii / nx
                wave = .07 * math.sin(u * 5.0) * u
                return (.05 + w * u, wave + t, 1.85 + h * kk / nz)
            vs = [b.bm.verts.new(vtx(i + di, k + dk_, t)) for t in (-.012, .012) for di, dk_ in ((0, 0), (1, 0), (1, 1), (0, 1))]
            fs = [b.bm.faces.new(f) for f in ((vs[0], vs[1], vs[2], vs[3]), (vs[7], vs[6], vs[5], vs[4]), (vs[0], vs[4], vs[5], vs[1]),
                                              (vs[1], vs[5], vs[6], vs[2]), (vs[2], vs[6], vs[7], vs[3]), (vs[3], vs[7], vs[4], vs[0]))]
            bmesh.ops.recalc_face_normals(b.bm, faces=fs)
            b._seal(m)
    return b.build(coll)

# ---------------------------------------------------------------- FINISH GATE (origin: centre of the line on the ground)
def build_finish(coll):
    b = Mesh('finish')
    red, white, dk, gold = mat(RED, .55), mat(CREAM, .7), mat(NAVY, .7), mat(GOLD, .3, .4, .3, 'face')
    for x in (-5.5, 5.5):
        b.box(dk, (x, 0, .2), (1.0, 1.0, .4), bevel=.04)                              # base block
        b.box(red, (x, 0, 2.2), (.6, .6, 3.6), bevel=.04)
        for z in (.8, 1.6, 2.4, 3.2): b.box(white, (x, 0, z), (.68, .68, .26), bevel=.02)
        b.box(dk, (x, 0, 4.05), (.8, .8, .2), bevel=.03)
        pts = [(x + (.34 if i % 2 == 0 else .14) * math.cos(math.pi / 2 + i * math.pi / 5), 4.5 + (.34 if i % 2 == 0 else .14) * math.sin(math.pi / 2 + i * math.pi / 5)) for i in range(10)]
        b.prism(gold, pts, -.06, .06, axis='y')
    b.box(white, (0, 0, 3.4), (10.5, .3, .9), bevel=.03)                               # banner
    cell = .3
    for k in range(35):
        for r in range(3):
            if (k + r) % 2: continue
            z = 3.4 - .45 + cell * (r + .5)
            b.box(dk, (-5.25 + cell * (k + .5), .16, z), (cell, .03, cell))
            b.box(dk, (-5.25 + cell * (k + .5), -.16, z), (cell, .03, cell))
    cols = [mat(RED, .6), mat('#3d9bf0', .6), mat(GOLD, .6), mat('#3fae5a', .6)]      # bunting under the banner
    for i in range(14):
        x = -4.8 + i * .74
        b.prism(cols[i % 4], [(x - .27, 2.94), (x + .27, 2.94), (x, 2.45)], -.03, .03, axis='y')
    # painted finish line on the road
    b.box(white, (0, 0, .018), (10.8, 1.2, .036))
    for k in range(36):
        for r in range(4):
            if (k + r) % 2: continue
            b.box(dk, (-5.4 + .3 * (k + .5), -.6 + .3 * (r + .5), .04), (.3, .3, .02))
    return b.build(coll)

# ---------------------------------------------------------------- TREE (origin on the ground)
def build_tree(coll):
    b = Mesh('tree')
    rnd = random.Random(3)
    trunk = mat('#7a4f2d', .95)
    greens = [mat('#2f7d4a', .85), mat('#3a9158', .85), mat('#47a86a', .85)]
    b.cyl(trunk, (0, 0, 0), (0, 0, 1.2), .17, .11, sides=7)
    for i, (z, r, h) in enumerate([(.8, 1.05, 1.25), (1.5, .85, 1.15), (2.15, .62, 1.1)]):
        b.pyramid(greens[i], (0, 0, z), r, h, sides=7, twist=i * .6, jit=.08, rnd=rnd)
    return b.build(coll)

# ---------------------------------------------------------------- FLOATING ISLAND (origin: centre of the grass top)
def build_island(coll):
    b = Mesh('island')
    rnd = random.Random(11)
    n = 12
    ang = [2 * math.pi * i / n for i in range(n)]
    s = [1 + rnd.uniform(-.07, .07) for _ in range(n)]
    def ring(r, z, off=0.0, jit=.03):
        return [b.bm.verts.new((r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.cos(ang[i] + off),
                                r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.sin(ang[i] + off), z)) for i in range(n)]
    def band(m, A, B, rev=False):
        for i in range(n):
            j = (i + 1) % n
            b.bm.faces.new((A[i], B[i], B[j], A[j]))
        b._seal(m)
    g1, g2 = mat('#5fb34c', .9), mat('#56a844', .9)
    top = ring(4.2, 0, jit=0)
    centre = b.bm.verts.new((0, 0, .12))
    for i in range(n):
        b.bm.faces.new((centre, top[i], top[(i + 1) % n]))
        b._seal(g1 if i % 2 == 0 else g2)
    prev = top
    for r, z, off, m in [(4.32, -.3, 0, mat('#3f8f3a', .9)), (3.9, -.95, 0, mat('#8a5a35', .95)),
                         (3.2, -1.85, .2, mat('#7a6a78', .95)), (2.0, -2.8, .1, mat('#6a5a68', .95))]:
        nxt = ring(r, z, off)
        band(m, prev, nxt)
        prev = nxt
    apex = b.bm.verts.new((0, 0, -3.9))
    for i in range(n): b.bm.faces.new((prev[i], apex, prev[(i + 1) % n]))
    b._seal(mat('#5f5262', .95))
    b.outward((0, 0, -1.6))
    # dressing on top: bushes, boulder, flowers (trees are placed by the game)
    bush = mat('#3f9a4a', .9)
    for x, y, r in [(2.6, 2.3, .5), (-.8, -3.0, .42), (-3.3, -.8, .55)]: b.ico(bush, (x, y, r * .55), r, sc=(1, 1, .8), sub=1)
    b.ico(mat('#9a9aa8', .9), (.6, 3.0, .2), .38, sc=(1.2, 1, .7), sub=1)
    for k, (x, y) in enumerate([(2.0, 1.3), (-1.5, -2.0), (1.1, -2.6), (-2.8, 1.0), (3.0, -.5), (.3, 1.6)]):
        b.cyl(mat('#3f8f3a', .9), (x, y, 0), (x, y, .2), .012, sides=4)
        b.ico(mat(['#ff7ab6', '#ffd23f', '#ffffff'][k % 3], .8), (x, y, .24), .08, sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- CLOUD (8 x 4 x 2, centred)
def build_cloud(coll):
    b = Mesh('cloud')
    white, belly = mat('#ffffff', 1.0), mat('#dcebf9', 1.0)
    for x, y, z, r in [(-2.7, 0, -.15, 1.0), (-1.4, .35, .1, 1.35), (.1, -.15, .25, 1.65), (1.7, .3, .05, 1.35), (3.0, 0, -.2, .95), (.2, 1.0, -.1, 1.1), (-.9, -.9, -.2, .95)]:
        b.ico(white, (x, y, z), r, sc=(1, 1, .72), sub=2)
    for v in b.bm.verts: v.co.z = max(v.co.z, -.5)
    b.bm.normal_update()
    b.mats.append(belly)
    for f in b.bm.faces:
        if f.normal.z < -.5: f.material_index = 1
    return b.build(coll)


# ================================================================ LEVEL 2: FROSTY PEAKS ASSETS
SNOW, SNOW2, ICE = '#f4f8fc', '#e1ecf6', '#9fd6f2'

# ---------------------------------------------------------------- SNOWMAN (origin on the ground, faces -Y = toward the oncoming cart)
def build_snowman(coll):
    b = Mesh('snowman')
    snow, snow2, coal, carrot = mat(SNOW, .9), mat(SNOW2, .9), mat(BLACK, .6), mat('#ff8a1f', .6)
    scarf, hat, twig = mat(RED, .85), mat(NAVY, .6), mat('#7a4f2d', .95)
    b.ico(snow, (0, 0, .62), .68, sc=(1, 1, .92), sub=2)
    b.ico(snow2, (0, 0, 1.42), .5, sub=2)
    b.ico(snow, (0, 0, 2.0), .37, sub=2)
    for x in (-.13, .13): b.sphere(coal, (x, -.33, 2.08), .045, seg=6, rings=4)           # eyes
    b.cyl(carrot, (0, -.33, 1.99), (0, -.72, 1.95), .06, .01, sides=6)                    # nose
    for i in range(5):                                                                      # smile
        a = math.radians(-60 + i * 30)
        b.sphere(coal, (.2 * math.sin(a), -.31, 1.9 - .06 * math.cos(a) * 0 - .07 * (1 - math.cos(a))), .03, seg=5, rings=3)
    for z in (1.22, 1.4, 1.58): b.sphere(coal, (0, -.46 + (z - 1.4) ** 2 * .5, z), .05, seg=6, rings=4)   # buttons
    b.cyl(scarf, (0, 0, 1.64), (0, 0, 1.76), .41, .4, sides=9)                              # scarf + tail
    b.box(scarf, (.22, -.36, 1.5), (.14, .05, .42), rot=(0, .15, 0))
    b.cyl(hat, (0, 0, 2.33), (0, 0, 2.37), .46, sides=10)                                   # top hat
    b.cyl(hat, (0, 0, 2.37), (0, 0, 2.72), .27, sides=10)
    b.cyl(scarf, (0, 0, 2.37), (0, 0, 2.45), .275, sides=10)
    for s in (-1, 1):                                                                       # stick arms
        b.bar(twig, (s * .4, 0, 1.45), (s * 1.0, 0, 1.95), .05)
        b.bar(twig, (s * .78, 0, 1.75), (s * .98, 0, 1.65), .035)
    return b.build(coll)

# ---------------------------------------------------------------- SNOWBALL (radius .8, centred; rolls around X)
def build_snowball(coll):
    b = Mesh('snowball')
    rnd = random.Random(5)
    snow, patch = mat(SNOW, .95), mat('#bcd6ee', .95)
    b.ico(snow, (0, 0, 0), .8, sub=2)
    for v in b.bm.verts: v.co *= 1 + rnd.uniform(-.05, .04)
    b.mats.append(patch)
    for f in b.bm.faces:
        if rnd.random() < .28: f.material_index = 1
    return b.build(coll)

# ---------------------------------------------------------------- ICE CUBE (1.2 cube, centred; pushable obstacle)
def build_icecube(coll):
    b = Mesh('icecube')
    ice, ice2, frost = mat(ICE, .18), mat('#d6f1fd', .12), mat(SNOW, .9)
    b.box(ice, (0, 0, 0), (1.2, 1.2, 1.2), bevel=.14)
    for s in (-1, 1):                                                                       # glassy facets + cracks
        b.box(ice2, (s * .61, 0, 0), (.02, .7, .7), bevel=.05)
        b.box(ice2, (0, s * .61, 0), (.7, .02, .7), bevel=.05)
        b.bar(ice2, (s * .612, -.3, -.4), (s * .612, .2, .35), .03, .03)
        b.bar(ice2, (-.25, s * .612, .35), (.3, s * .612, -.3), .03, .03)
    b.box(frost, (0, 0, .6), (1.0, 1.0, .12), bevel=.04)                                    # snow cap with drips
    for x, y, d in [(-.45, -.52, .22), (.1, .52, .3), (.48, -.5, .18), (-.5, .3, .26)]:
        b.box(frost, (x, y, .6 - d / 2 - .03), (.14, .1, d), bevel=.02)
    return b.build(coll)

# ---------------------------------------------------------------- SNOWY PINE (origin on the ground)
def build_pine(coll):
    b = Mesh('pine')
    trunk, snow = mat('#6b4a2f', .95), mat(SNOW, .9)
    greens = [mat('#2a6e4a', .85), mat('#2f8050', .85), mat('#3a9561', .85)]
    b.cyl(trunk, (0, 0, 0), (0, 0, 1.2), .17, .11, sides=7)
    for i, (z, r, h) in enumerate([(.8, 1.05, 1.25), (1.5, .85, 1.15), (2.15, .62, 1.1)]):
        b.pyramid(greens[i], (0, 0, z), r, h, sides=7, twist=i * .6)
        k = .42                                                                              # snow cap covers the upper part of each tier
        b.pyramid(snow, (0, 0, z + h * k - .02), r * (1 - k) * 1.04 + .03, h * (1 - k) + .05, sides=7, twist=i * .6)
    b.ico(snow, (0, 0, .06), .42, sc=(1, 1, .35), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- SNOWY FLOATING ISLAND (origin: centre of the snow top)
def build_snowisland(coll):
    b = Mesh('snowisland')
    rnd = random.Random(21)
    n = 12
    ang = [2 * math.pi * i / n for i in range(n)]
    s = [1 + rnd.uniform(-.07, .07) for _ in range(n)]
    def ring(r, z, off=0.0, jit=.03):
        return [b.bm.verts.new((r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.cos(ang[i] + off),
                                r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.sin(ang[i] + off), z)) for i in range(n)]
    def band(m, A, B):
        for i in range(n): b.bm.faces.new((A[i], B[i], B[(i + 1) % n], A[(i + 1) % n]))
        b._seal(m)
    top = ring(4.2, 0, jit=0)
    centre = b.bm.verts.new((0, 0, .15))
    for i in range(n):
        b.bm.faces.new((centre, top[i], top[(i + 1) % n]))
        b._seal(mat(SNOW if i % 2 == 0 else '#e8f0f8', .9))
    prev = top
    for r, z, off, m in [(4.34, -.35, 0, mat('#cfe3f2', .9)), (3.9, -.95, 0, mat('#9fcbe6', .35)),
                         (3.2, -1.85, .2, mat('#5d6b85', .95)), (2.0, -2.8, .1, mat('#4c5870', .95))]:
        nxt = ring(r, z, off)
        band(m, prev, nxt)
        prev = nxt
    apex = b.bm.verts.new((0, 0, -3.9))
    for i in range(n): b.bm.faces.new((prev[i], apex, prev[(i + 1) % n]))
    b._seal(mat('#3f4a60', .95))
    b.outward((0, 0, -1.6))
    crys = mat('#8fd8ff', .15, 0, .35, 'crystal')
    for x, y, h in [(2.6, 2.3, 1.0), (2.9, 1.8, .6), (-3.1, -1.0, .9), (-2.7, -1.5, .55)]:   # ice crystals
        b.cyl(crys, (x, y, 0), (x, y, h), .2, .2, sides=6)
        b.pyramid(crys, (x, y, h), .2, .35, sides=6)
    for x, y, r in [(-.8, -3.0, .6), (.6, 3.1, .5)]: b.ico(mat(SNOW, .9), (x, y, .1), r, sc=(1, 1, .45), sub=1)
    b.ico(mat('#7f8ca5', .9), (3.0, -.6, .2), .4, sc=(1.2, 1, .7), sub=1)
    return b.build(coll)

# ================================================================ LEVEL 3: MAGMA RUSH ASSETS
BASALT, BASALT2, OBSIDIAN = '#443650', '#2e2540', '#201a2f'
LAVA, LAVA_HOT, LAVA_YEL = '#ff5a1f', '#ffb02e', '#ffe36e'

# ---------------------------------------------------------------- EMBER CRATE (1.2 cube, centred; pushable)
def build_embercrate(coll):
    b = Mesh('embercrate')
    rock, frame = mat('#382e4a', .85), mat('#6d5a88', .55, .35)
    iron = mat('#262033', .6, .4)
    lava, hot = mat(LAVA, .45, 0, 1.4, 'lava'), mat('#ffc23d', .4, 0, 1.6, 'lavahot')
    b.box(rock, (0, 0, 0), (1.08, 1.08, 1.08), bevel=.06)
    for z in (-.53, .53):                                                                # top + bottom frames
        for s in (-1, 1):
            b.box(frame, (0, s * .53, z), (1.16, .12, .13), bevel=.025)
            b.box(frame, (s * .53, 0, z), (.13, 1.16, .12), bevel=.025)
    for x in (-.53, .53):                                                               # corner posts + iron caps
        for y in (-.53, .53):
            b.box(frame, (x, y, 0), (.13, .13, 1.16), bevel=.025)
            for z in (-.56, .56): b.box(iron, (x, y, z), (.17, .17, .1), bevel=.02)
    for s in (-1, 1):                                                                   # glowing diamond inlays
        b.box(lava, (0, s * .575, 0), (.44, .04, .44), rot=(0, math.pi / 4, 0), bevel=.015)
        b.box(hot, (0, s * .6, 0), (.18, .035, .18), rot=(0, math.pi / 4, 0))
        b.box(lava, (s * .575, 0, 0), (.04, .44, .44), rot=(math.pi / 4, 0, 0), bevel=.015)
        b.box(hot, (s * .6, 0, 0), (.035, .18, .18), rot=(math.pi / 4, 0, 0))
    b.box(lava, (0, 0, .575), (.46, .46, .035), rot=(0, 0, math.pi / 4), bevel=.015)      # top rune
    b.box(hot, (0, 0, .6), (.2, .2, .035), rot=(0, 0, math.pi / 4))
    return b.build(coll)

# ---------------------------------------------------------------- LAVA BOULDER (radius .8, centred; rolls around X)
def build_lavaboulder(coll):
    b = Mesh('lavaboulder')
    rock, rock2, crust = mat('#3d324d', .88), mat('#2a233b', .9), mat('#56415d', .85)
    lava, hot = mat(LAVA, .45, 0, 1.5, 'lava'), mat('#ffc23d', .4, 0, 1.6, 'lavahot')
    b.ico(rock, (0, 0, 0), .8, sc=(1, 1, .97), sub=2)
    for v in b.bm.verts:                                                                 # lumpy volcanic silhouette
        v.co *= 1 + .06 * math.sin(v.co.x * 9 + v.co.y * 7 + 1.3) + .04 * math.sin(v.co.z * 11 + .4)
    b.mats.append(lava)                                                                  # glowing fracture facets
    for f in b.bm.faces:
        c = f.calc_center_median().normalized()
        if abs(c.x * .72 + c.y * .38 + c.z * .58) < .085 or abs(c.x * .25 - c.y * .82 + c.z * .5) < .055:
            f.material_index = 1
    for mat_, pos, rad, sc, rot in [(rock2, (.52, .28, .2), .26, (1, 1, .8), (.3, .2, 0)),
                                    (crust, (-.5, .38, -.16), .27, (1.1, 1, .8), (0, .4, .2)),
                                    (rock2, (-.22, -.5, .32), .25, (1, 1, .85), (0, 0, .3)),
                                    (crust, (.1, .3, -.55), .28, (1, .9, .7), (.2, 0, 0))]:
        b.ico(mat_, pos, rad, sc=sc, sub=1, rot=rot)                                    # protruding rock lumps
    for mat_, pos, rad in [(hot, (.2, .52, .58), .11), (lava, (-.52, -.22, .5), .08), (hot, (.58, -.26, -.42), .09)]:
        b.ico(mat_, pos, rad, sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- EMBER TREE (origin on the ground)
def build_embertree(coll):
    b = Mesh('embertree')
    trunk, bark = mat('#352a33', .95), mat('#56333c', .9)
    fl1, fl2, fl3 = mat('#e8452c', .65, 0, .25, 'flame'), mat('#ff7a1f', .6, 0, .35, 'flame'), mat('#ffc23d', .55, 0, .4, 'flame')
    b.cyl(trunk, (0, 0, 0), (.06, .04, 1.05), .23, .16, sides=7)                          # twisted trunk
    b.cyl(trunk, (.06, .04, 1.0), (.26, .08, 1.9), .16, .12, sides=7)
    b.bar(bark, (.08, .03, 1.25), (-.55, .12, 1.95), .12, .1)
    b.bar(trunk, (-.55, .12, 1.9), (-.86, .2, 2.35), .09, .07)
    b.bar(bark, (.2, .05, 1.55), (.7, -.15, 2.1), .1, .08)
    b.bar(trunk, (.68, -.14, 2.05), (.95, -.28, 2.32), .07, .06)
    for a in (.4, 2.5, 4.5):                                                             # roots
        b.bar(trunk, (.02, .02, .22), (.38 * math.cos(a), .38 * math.sin(a), .02), .1, .08)
    b.box(fl2, (.03, -.18, .55), (.05, .035, .24), rot=(0, .15, .08))                     # glowing bark seams
    b.box(fl1, (.16, -.16, 1.35), (.045, .035, .2), rot=(0, -.25, -.2))
    for mat_, pos, rad, sc, rot in [(fl1, (.1, .05, 2.45), .78, (1.08, 1.0, .82), (.2, .3, .1)),
                                    (fl2, (.32, .1, 2.72), .55, (1.0, .95, .9), (.5, .1, .3)),
                                    (fl1, (-.55, .16, 2.35), .46, (1.0, .9, .85), (.1, .4, .2)),
                                    (fl2, (.62, -.2, 2.23), .4, (.95, 1.0, .85), (.3, .2, .5)),
                                    (fl3, (.28, .06, 3.02), .31, (.95, .9, 1.1), (.2, .3, .2))]:
        b.ico(mat_, pos, rad, sc=sc, sub=1, rot=rot)                                     # faceted ember canopy
    for x, y, z, r, h, tw in [(-.2, 0, 2.85, .22, .55, .3), (.62, .08, 2.74, .19, .5, .8),
                              (.12, -.3, 2.68, .18, .45, .2), (.38, .32, 2.66, .17, .42, .5)]:
        b.pyramid(fl3 if r < .19 else fl2, (x, y, z), r, h, sides=5, twist=tw)             # flame tips
    return b.build(coll)

# ---------------------------------------------------------------- MAGMA FLOATING ISLAND (origin: centre of the basalt top)
def build_magmaisland(coll):
    b = Mesh('magmaisland')
    rnd = random.Random(31)
    n = 12
    ang = [2 * math.pi * i / n for i in range(n)]
    s = [1 + rnd.uniform(-.07, .07) for _ in range(n)]
    def ring(r, z, off=0.0, jit=.03):
        return [b.bm.verts.new((r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.cos(ang[i] + off),
                                r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.sin(ang[i] + off), z)) for i in range(n)]
    def band(m, A, B):
        for i in range(n): b.bm.faces.new((A[i], B[i], B[(i + 1) % n], A[(i + 1) % n]))
        b._seal(m)
    top = ring(4.2, 0, jit=0)
    centre = b.bm.verts.new((0, 0, .15))
    for i in range(n):
        b.bm.faces.new((centre, top[i], top[(i + 1) % n]))
        b._seal(mat('#4a3a53', .9) if i % 2 == 0 else mat('#42344c', .9))
    prev = top
    for r, z, off, m in [(4.34, -.32, 0, mat('#8a3a3e', .9)), (3.95, -.95, 0, mat('#5a2d44', .95)),
                         (3.2, -1.85, .2, mat('#3e2742', .95)), (2.0, -2.8, .1, mat('#2c203a', .95))]:
        nxt = ring(r, z, off, jit=0 if r < 3 else .03)
        band(m, prev, nxt)
        prev = nxt
    apex = b.bm.verts.new((0, 0, -3.9))
    for i in range(n): b.bm.faces.new((prev[i], apex, prev[(i + 1) % n]))
    b._seal(mat('#20182c', .95))
    b.outward((0, 0, -1.6))
    lava, hot, yel = mat(LAVA, .45, 0, 1.4, 'lava'), mat('#ffb02e', .4, 0, 1.6, 'lavahot'), mat('#ffe36e', .4, 0, 1.5, 'lavayel')
    obsid, rim, ash = mat('#261f3a', .4, .2), mat('#2e2438', .9), mat('#5a4862', .9)
    b.cyl(rim, (0, -.1, .12), (0, -.1, .2), 1.78, 1.78, sides=11, twist=.2)                # lava pool + hot rings
    b.cyl(lava, (0, -.1, .18), (0, -.1, .24), 1.52, 1.52, sides=11, twist=.2)
    b.cyl(hot, (.12, -.15, .23), (.12, -.15, .29), .95, .95, sides=9, twist=.5)
    b.cyl(yel, (-.08, -.05, .28), (-.08, -.05, .33), .42, .42, sides=7, twist=.2)
    for x, y, z, rx, ry, rz, w, d in [(-.75, .35, .3, .7, .2, -.4, .55, .25), (.7, -.6, .31, .2, .1, 1.1, .5, .22),
                                      (.9, .6, .3, .1, -.3, .5, .42, .2), (-.5, -.85, .3, -.25, .1, -.8, .46, .2)]:
        b.box(obsid, (x, y, z), (w, d, .07), rot=(rx, ry, rz), bevel=.02)                  # floating crust shards
    for i in range(9):                                                                   # rim boulders
        a = 2 * math.pi * i / 9 + .2
        rr = 1.72 + rnd.uniform(-.06, .1)
        b.ico(rim, (rr * math.cos(a), rr * math.sin(a) - .1, .19), rnd.uniform(.2, .3), sc=(1.2, .95, .65), sub=1, rot=(0, 0, a))
    for a, l, w in [(0.2, 1.25, .09), (1.0, .9, .075), (1.95, 1.3, .085), (2.9, .85, .07), (3.8, 1.2, .08), (4.75, 1.0, .075), (5.55, .9, .07)]:
        r1, r2 = 1.85, 1.85 + l                                                # glowing cracks across the top
        for ang_, rr1, rr2 in [(a, r1, r2)] + ([(a + .35, r1 + l * .55, r1 + l * .95)] if l > 1 else []):
            mid = (rr1 + rr2) / 2
            z = .15 * (1 - mid / 4.2) + .025
            b.box(lava, (mid * math.cos(ang_), mid * math.sin(ang_) - .05, z), (rr2 - rr1, w if ang_ == a else w * .7, .05), rot=(0, 0, ang_))
    crys, crys2 = mat('#2b2244', .3, .25), mat('#4a3670', .35, .2)
    for x, y, h, sd in [(3.05, .3, 1.05, .2), (2.7, .7, .62, .16), (-3.05, .0, .95, .2), (-2.7, .55, .55, .15), (-.9, -3.05, .8, .18), (-.45, -3.15, .5, .13)]:
        b.cyl(crys, (x, y, 0), (x + .08 * sd, y, h * .95), sd, sd * .75, sides=6)
        b.pyramid(crys2 if h < .9 else crys, (x + .08 * sd, y, h * .95), sd * .72, h * .36, sides=6, twist=.2)
        b.pyramid(hot, (x + .11 * sd, y, h * 1.05), sd * .28, h * .22, sides=5, twist=.4)       # glowing tips
    for x, y, r in [(2.6, -1.9, .55), (-3.0, -1.2, .5), (.9, 2.9, .45)]:
        b.ico(ash, (x, y, .12), r, sc=(1.15, 1, .45), sub=1)                               # ash mounds
    return b.build(coll)

# ---------------------------------------------------------------- FIRE TOTEM (origin on the ground, faces -Y)
def build_firetotem(coll):
    b = Mesh('firetotem')
    basalt, basalt2, obsid = mat(BASALT, .85), mat(BASALT2, .85), mat(OBSIDIAN, .5, .3)
    frame = mat('#6d5a88', .5, .35)
    lava, hot, yel = mat(LAVA, .45, 0, 1.4, 'lava'), mat('#ffb02e', .4, 0, 1.6, 'lavahot'), mat('#ffe36e', .4, 0, 1.5, 'lavayel')
    b.cyl(basalt2, (0, 0, 0), (0, 0, .22), .64, .58, sides=8, twist=.2)                    # plinth
    b.cyl(basalt, (0, 0, .2), (0, 0, 1.12), .46, .42, sides=8, twist=.2)                   # body column
    b.cyl(lava, (0, 0, 1.0), (0, 0, 1.1), .47, .47, sides=8, twist=.2, cap=False)           # glowing belt
    b.cyl(hot, (0, 0, 1.035), (0, 0, 1.07), .475, .475, sides=8, twist=.2, cap=False)
    b.box(basalt2, (0, -.02, 1.38), (1.02, .78, .46), bevel=.08)                          # shoulders
    for s in (-1, 1):
        b.box(basalt, (s * .5, -.04, 1.42), (.28, .62, .38), bevel=.06)
        b.pyramid(obsid, (s * .52, .0, 1.62), .13, .36, sides=6, twist=.3)                 # stone horns
    b.box(basalt, (0, -.06, 1.92), (.84, .72, .6), bevel=.09)                             # carved head
    b.box(frame, (0, -.06, 2.23), (.92, .8, .1), bevel=.03)
    for s in (-1, 1):                                                                     # angry brows + glowing eyes
        b.box(obsid, (s * .2, -.435, 2.09), (.34, .05, .11), rot=(0, -s * .32, 0), bevel=.015)
        b.box(hot, (s * .2, -.43, 1.98), (.25, .04, .115), rot=(0, -s * .34, 0), bevel=.012)
        b.box(yel, (s * .2, -.455, 1.985), (.12, .03, .06), rot=(0, -s * .34, 0))
    b.box(frame, (0, -.45, 1.9), (.13, .1, .25), bevel=.03)                               # nose bridge
    b.box(obsid, (0, -.43, 1.7), (.46, .07, .14), bevel=.02)                              # mouth
    for k in range(4): b.box(yel, (-.165 + k * .11, -.47, 1.7), (.065, .04, .1), bevel=.012)
    for s in (-1, 1):                                                                     # glowing seams
        b.bar(lava, (s * .44, .22, .35), (s * .44, .12, .95), .055, .04)
        b.bar(lava, (s * .3, -.38, .3), (s * .34, -.34, .95), .05, .04)
    b.cyl(obsid, (0, 0, 2.26), (0, 0, 2.44), .3, .5, sides=8)                             # brazier bowl
    b.cyl(frame, (0, 0, 2.4), (0, 0, 2.5), .55, .5, sides=8)
    b.ico(hot, (0, 0, 2.5), .37, sc=(1, 1, .28), sub=1)                                   # coals
    for a in (0.3, 2.3, 4.1): b.ico(obsid, (.32 * math.cos(a), .32 * math.sin(a), 2.5), .12, sub=1)
    b.pyramid(lava, (0, 0, 2.5), .4, .72, sides=5, twist=.2)                              # layered low-poly flame
    b.pyramid(hot, (0, 0, 2.5), .3, .66, sides=5, twist=.85)
    b.pyramid(yel, (.03, .02, 2.53), .18, .5, sides=5, twist=.3)
    return b.build(coll)

# ---------------------------------------------------------------- VOLCANIC SMOKE CLOUD (8 x 4 x 2, centred)
def build_smokecloud(coll):
    b = Mesh('smokecloud')
    dk, mid, glow = mat('#4c3d5d', 1.0), mat('#715c80', 1.0), mat('#ff8a4c', .9, 0, .5, 'under')
    for x, y, z, r in [(-2.8, 0, -.1, 1.0), (-1.5, .3, .1, 1.35), (.1, -.1, .2, 1.65), (1.8, .3, .05, 1.3), (3.0, 0, -.15, 1.0), (.2, .9, -.1, 1.05), (-.9, -.85, -.2, .95)]:
        b.ico(dk, (x, y, z), r, sc=(1, 1, .74), sub=2)
    for v in b.bm.verts: v.co.z = max(v.co.z, -.48)
    b.bm.normal_update()
    b.mats.append(glow)
    for f in b.bm.faces:
        if f.normal.z < -.42: f.material_index = 1                                      # ember-lit underside
    for x, y, z, r in [(-1.5, .2, .75, .8), (.2, .1, 1.0, .95), (1.75, .2, .7, .78)]:
        b.ico(mid, (x, y, z), r, sc=(1, 1, .68), sub=1)                                  # lighter ash caps
    return b.build(coll)

# ================================================================ WORLD & COURSE PROPS (Stage 11)
# ---------------------------------------------------------------- BIG DETAILED TREE (origin on the ground)
def build_bigtree(coll):
    b = Mesh('bigtree')
    rnd = random.Random(44)
    bark, bark2 = mat('#6f4630', .95), mat('#85583a', .9)
    g1, g2, g3, g4 = mat('#2e7d45', .88), mat('#3b9452', .88), mat('#4cab62', .88), mat('#63c276', .85)
    b.cyl(bark, (0, 0, 0), (.08, .04, 1.6), .34, .24, sides=8, twist=.2)
    b.cyl(bark2, (.08, .04, 1.5), (-.12, .1, 2.9), .24, .17, sides=7, twist=.4)
    for a in (.3, 1.9, 3.4, 4.9):                                           # roots
        b.bar(bark, (.02, .03, .28), (.72 * math.cos(a), .72 * math.sin(a), .02), .16, .12)
    for a, l, z in [(.4, 1.35, 2.1), (2.3, 1.2, 2.35), (4.1, 1.45, 2.0), (5.4, 1.1, 2.55)]:
        ex, ey = l * math.cos(a), l * math.sin(a)
        b.bar(bark2, (.02, .05, z), (ex, ey, z + .65), .17, .12)
    # layered faceted canopy
    for m, pos, r, sc, rot in [(g1, (-1.15, -.45, 3.55), 1.2, (1.12, 1.0, .82), (.2, .2, .4)),
                               (g2, (1.05, -.25, 3.45), 1.3, (1.08, 1.05, .8), (.1, -.3, .2)),
                               (g3, (.15, 1.0, 3.65), 1.15, (1.05, 1.0, .82), (.3, .1, .1)),
                               (g1, (-.25, -.85, 3.35), 1.1, (1.0, 1.05, .78), (.1, .2, .5)),
                               (g2, (.25, .15, 4.45), 1.35, (1.08, 1.05, .88), (.15, .25, .2)),
                               (g3, (-.65, .35, 4.25), 1.0, (1.0, 1.0, .85), (.25, .1, .3)),
                               (g4, (.55, -.45, 4.25), .95, (1.0, 1.0, .85), (.2, .2, .5)),
                               (g2, (.05, .1, 5.25), .8, (1.0, 1.0, .9), (.2, .1, .2))]:
        b.ico(m, pos, r, sc=sc, sub=1, rot=rot)
    for x, y, z, r in [(-1.8, .2, 4.1, .45), (1.75, .55, 4.0, .5), (.25, -1.35, 4.2, .42), (-.6, 1.15, 4.9, .38)]:
        b.ico(g4 if rnd.random() < .5 else g3, (x, y, z), r, sc=(1, 1, .8), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- MOSSY ROCK (origin on the ground)
def build_rock(coll):
    b = Mesh('rock')
    r1, r2, r3 = mat('#878896', .95), mat('#6c6e7d', .95), mat('#a3a4b0', .92)
    moss, moss2 = mat('#4f9b4d', .92), mat('#67b35f', .9)
    for m, pos, rad, sc, rot in [(r1, (-.45, .1, .55), .62, (1.2, 1.0, .9), (.2, .3, .1)),
                                 (r2, (.55, -.15, .42), .52, (1.1, 1.15, .82), (.1, -.2, .4)),
                                 (r3, (.2, .55, .3), .38, (1.15, 1.0, .8), (.3, .1, .2)),
                                 (r2, (-.15, -.55, .26), .32, (1.1, 1.0, .75), (0, .3, .3))]:
        b.ico(m, pos, rad, sc=sc, sub=1, rot=rot)
    for pos, rad, sc in [((-.5, .1, .98), .36, (1.3, 1.05, .32)), ((.5, -.05, .78), .3, (1.2, 1.1, .3)), ((.15, .55, .55), .22, (1.1, 1, .32))]:
        b.ico(moss if rad > .25 else moss2, pos, rad, sc=sc, sub=1)
    for k, (x, y) in enumerate([(-.95, .55), (.95, .5), (-.15, .95)]):
        b.pyramid(moss if k % 2 else moss2, (x, y, 0), .09, .32 + .08 * (k % 2), sides=4, twist=k)
    return b.build(coll)

# ---------------------------------------------------------------- GRASS TUFT WITH FLOWERS (origin on the ground)
def build_grass(coll):
    b = Mesh('grass')
    rnd = random.Random(51)
    greens = [mat('#3f9e4f', .9), mat('#55b55b', .9), mat('#2f8344', .9), mat('#73c66b', .9)]
    for i in range(11):
        x, y = rnd.uniform(-.4, .4), rnd.uniform(-.4, .4)
        h = rnd.uniform(.32, .62)
        b.pyramid(greens[i % 4], (x, y, 0), rnd.uniform(.07, .12), h, sides=4, twist=rnd.uniform(0, 3))
    for k, (x, y, col) in enumerate([(-.28, .2, '#ffd23f'), (.3, -.15, '#ffffff'), (.12, .32, '#ff7ab6')]):
        b.cyl(greens[2], (x, y, 0), (x, y, .35), .022, sides=5)
        for a in range(5):
            ang = 2 * math.pi * a / 5
            b.ico(mat(col, .75), (x + .07 * math.cos(ang), y + .07 * math.sin(ang), .39), .065, sc=(1, 1, .55), sub=1)
        b.ico(mat('#ffd23f' if k != 1 else '#ffb02e', .7), (x, y, .41), .055, sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- WOODEN BRIDGE POST (origin on the ground)
def build_bridgepost(coll):
    b = Mesh('bridgepost')
    wood, dwood, stone = mat('#a86b3d', .9), mat('#7a4a2b', .92), mat('#7d8493', .95)
    rope, metal = mat('#d7b57e', .95), mat('#343a4c', .55, .4)
    lamp, lamp2 = mat('#ffd66b', .35, 0, 1.2, 'lamp'), mat('#ff9f43', .4, 0, .9, 'lamp2')
    b.box(stone, (0, 0, .14), (.72, .72, .28), bevel=.05)
    b.box(dwood, (0, 0, .38), (.5, .5, .2), bevel=.03)
    b.cyl(wood, (0, 0, .42), (0, 0, 2.75), .19, .15, sides=7)
    for z in (.85, 1.55, 2.2):
        b.cyl(dwood, (0, 0, z), (0, 0, z + .11), .21, .21, sides=7)
    b.box(dwood, (0, 0, 2.55), (1.0, .18, .18), bevel=.03)                         # rope crossbar
    for s in (-1, 1):
        b.cyl(metal, (s * .42, 0, 2.42), (s * .42, 0, 2.56), .045, sides=6)
        for y in (-.06, .06):
            b.cyl(rope, (s * .42, y, 2.42), (s * .2, y, 2.4), .025, sides=5)       # short rope loops
    # lantern hanging from the front arm
    b.bar(metal, (0, 0, 2.7), (.52, 0, 3.05), .055, .055)
    b.cyl(metal, (.52, 0, 2.82), (.52, 0, 3.02), .03, sides=5)
    b.box(metal, (.52, 0, 2.82), (.28, .28, .08), bevel=.02)
    b.box(lamp, (.52, 0, 2.66), (.23, .23, .28), bevel=.02)
    b.box(lamp2, (.52, 0, 2.52), (.16, .16, .1), bevel=.015)
    b.pyramid(metal, (.52, 0, 2.88), .23, .18, sides=4, twist=.78)
    return b.build(coll)

# ---------------------------------------------------------------- STONE TUNNEL MODULE (12 m long, 13.4 m clear opening)
def build_tunnel(coll):
    b = Mesh('tunnel')
    rnd = random.Random(61)
    stone1, stone2, stone3 = mat('#6f7484', .95), mat('#868b9b', .93), mat('#5a5f70', .95)
    dark, wood, beam = mat('#3b4052', .9), mat('#8a5a36', .92), mat('#a86b3d', .9)
    moss, moss2 = mat('#4c9a4c', .92), mat('#68b15d', .9)
    lamp, lamp2 = mat('#ffd66b', .35, 0, 1.3, 'lamp'), mat('#ffb14e', .4, 0, 1.0, 'lamp2')
    L = 12.0
    # side walls (three low-poly stone bands)
    for s in (-1, 1):
        x = s * 7.15
        for k, (z, h, m) in enumerate([(.9, 1.8, stone2), (2.45, 1.3, stone1), (3.65, 1.1, stone3)]):
            off = (k % 2) * .04
            b.box(m, (x + s * off, 0, z), (1.5, L, h), bevel=.06)
        # buttress columns every 4 m
        for y in (-4.6, 0, 4.6):
            b.box(stone3, (x + s * .62, y, 2.25), (1.0, 1.15, 4.5), bevel=.06)
            b.box(stone2, (x + s * .66, y, 4.45), (1.25, 1.35, .35), bevel=.05)
        # moss strips on top edge
        for y in (-5.2, -1.4, 2.8):
            b.box(moss if y != -1.4 else moss2, (x + s * .1, y, 4.25), (.55, 2.1, .2), bevel=.04)
        # interior timber posts and wall lamps
        for y in (-5.2, 0, 5.2):
            b.box(wood, (s * 6.52, y, 2.1), (.28, .32, 4.2), bevel=.03)
            b.box(beam, (s * 6.44, y, 4.12), (.42, .5, .3), bevel=.04)
            b.box(dark, (s * 6.38, y + .55, 2.35), (.16, .36, .5), bevel=.02)
            b.box(lamp2, (s * 6.3, y + .55, 2.35), (.08, .24, .34), bevel=.015)
    # arched stone roof built from angled slabs, with an inner ceiling shell and spring beams so no sky shows through
    N = 16
    for i in range(N):
        x = -7.4 + 14.8 * (i + .5) / N
        u = x / 7.7
        if abs(u) > 1: u = math.copysign(1, u)
        z = 4.75 + 2.0 * math.sqrt(max(0, 1 - u * u))
        u2 = (x + 14.8 / N / 7.7)
        if abs(u2) > 1: u2 = math.copysign(1, u2)
        z2 = 4.75 + 2.0 * math.sqrt(max(0, 1 - u2 * u2))
        th = math.atan2(z2 - z, 14.8 / N)
        m = [stone1, stone2, stone3][i % 3]
        b.box(m, (x, 0, z + .30), (14.8 / N + .55, L, 1.0), rot=(0, -th, 0), bevel=.05)
        b.box(stone3, (x, 0, 4.75 + 1.86 * math.sqrt(max(0, 1 - u * u))), (14.8 / N + .6, L - .1, .28), rot=(0, -th, 0), bevel=.04)
    for s in (-1, 1):
        b.box(stone2, (s * 7.05, 0, 4.55), (1.35, L, .9), bevel=.05)
    # inner roof band + hanging lanterns down the centre line
    for y in (-5.2, 0, 5.2):
        b.box(beam, (0, y, 6.46), (11.8, .32, .34), bevel=.04)
        for x in (-2.2, 2.2):
            b.cyl(dark, (x, y, 6.32), (x, y, 5.68), .05, sides=5)
            b.box(dark, (x, y, 5.62), (.36, .36, .1), bevel=.02)
            b.box(lamp, (x, y, 5.43), (.28, .28, .3), bevel=.02)
            b.pyramid(dark, (x, y, 5.66), .28, .18, sides=4, twist=.78)
    # outer cap stones and little flags at both portals
    for y in (-5.95, 5.95):
        for x in (-7.8, 7.8):
            b.box(stone3, (x, y, 4.85), (1.9, .5, .55), bevel=.06)
            b.box(moss, (x - math.copysign(.25, x), y, 5.15), (.9, .45, .18), bevel=.03)
    for y in (-6.05, 6.05):
        for s in (-1, 1):
            b.cyl(dark, (s * 5.9, y, 0), (s * 5.9, y, 3.6), .06, sides=5)
            b.box(mat('#e5322d', .7) if s < 0 else mat('#ffc928', .7), (s * 5.9 + .45, y, 3.25), (.9, .06, .5), bevel=.02)
    return b.build(coll)

# ---------------------------------------------------------------- SPEED BOOST PAD (4 x 6 m, arrows point +Y)
def build_boostpad(coll):
    b = Mesh('boostpad')
    base, rim = mat('#1f2b45', .55, .25), mat('#344a70', .5, .35)
    glow, hot = mat('#42e6ff', .35, 0, 1.5, 'glow'), mat('#fff3a0', .35, 0, 1.7, 'hot')
    b.box(base, (0, 0, .035), (4.0, 6.0, .07), bevel=.02)
    for s in (-1, 1):
        b.box(rim, (s * 1.92, 0, .075), (.16, 6.0, .08))
        b.box(glow, (s * 1.72, 0, .086), (.07, 5.2, .03))
    for y in (-2.94, 2.94): b.box(rim, (0, y, .075), (4.0, .16, .08))
    for k in range(3):                                                       # glowing forward chevrons
        y = -1.65 + k * 1.55
        for s in (-1, 1):
            b.bar(glow, (0, y + .52, .095), (s * 1.28, y - .42, .095), .34, .035)
            b.bar(hot, (0, y + .4, .105), (s * .72, y - .15, .105), .13, .03)
    for s in (-1, 1): b.box(hot, (s * 1.5, 2.72, .1), (.28, .22, .03))
    return b.build(coll)

# ---------------------------------------------------------------- TRAFFIC CONE (origin on the ground)
def build_cone(coll):
    b = Mesh('cone')
    orange, white, dark = mat('#ff7a1f', .65), mat('#f7efe0', .7), mat('#232a3d', .9)
    b.box(dark, (0, 0, .055), (.5, .5, .11), bevel=.03)
    b.cyl(orange, (0, 0, .1), (0, 0, .36), .2, .14, sides=9)
    b.cyl(white, (0, 0, .36), (0, 0, .46), .14, .115, sides=9)
    b.cyl(orange, (0, 0, .46), (0, 0, .68), .115, .045, sides=9)
    return b.build(coll)

# ---------------------------------------------------------------- WOODEN ARROW SIGN (origin on the ground, faces -Y)
def build_sign(coll):
    b = Mesh('sign')
    wood, dwood, cream, red = mat('#a86b3d', .9), mat('#754829', .92), mat('#f7efe0', .8), mat('#e5322d', .7)
    metal, gold = mat('#343a4c', .55, .35), mat('#ffc928', .55)
    b.box(dwood, (0, 0, .14), (.62, .62, .28), bevel=.04)
    b.cyl(wood, (0, 0, .25), (0, 0, 2.25), .13, .11, sides=7)
    b.box(dwood, (0, 0, 1.9), (1.95, .16, 1.08), bevel=.04)
    b.box(cream, (0, -.088, 1.9), (1.72, .05, .86), bevel=.02)
    for x in (-.86, .86):
        b.box(dwood, (x, 0, 1.9), (.14, .2, 1.14), bevel=.03)
    for z in (1.48, 2.32): b.box(dwood, (0, 0, z), (1.9, .2, .12), bevel=.03)
    # raised arrow pointing +X on the front (-Y) face, proud of the cream board
    pts = [(-.62, -.14), (.12, -.14), (.12, -.3), (.68, 0), (.12, .3), (.12, .14), (-.62, .14)]
    b.prism(red, pts, -.175, -.112, axis='y')
    b.box(gold, (.78, 0, 2.47), (.22, .22, .22), rot=(0, 0, math.pi / 4))
    b.box(metal, (0, 0, 1.32), (1.7, .18, .12), bevel=.025)
    return b.build(coll)

# ---------------------------------------------------------------- LOOKOUT TOWER LANDMARK (origin on the ground)
def build_tower(coll):
    b = Mesh('tower')
    stone, stone2 = mat('#7f8595', .95), mat('#999eab', .92)
    cream, wood, dwood = mat('#f3e3c4', .9), mat('#9a613a', .92), mat('#6e4428', .92)
    roof1, roof2 = mat('#e5322d', .75), mat('#c4231f', .78)
    glass, gold, lamp = mat('#63c7f2', .25, .1, .45, 'glass'), mat('#ffc928', .5), mat('#ffd66b', .35, 0, 1.2, 'lamp')
    b.cyl(stone, (0, 0, 0), (0, 0, .9), 2.05, 1.85, sides=8, twist=.18)
    b.cyl(stone2, (0, 0, .9), (0, 0, 1.4), 1.82, 1.72, sides=8, twist=.18)
    b.cyl(cream, (0, 0, 1.4), (0, 0, 5.3), 1.58, 1.22, sides=8, twist=.18)
    for z, r in [(2.2, 1.52), (3.5, 1.4), (4.8, 1.3)]:                                    # timber bands
        b.cyl(dwood, (0, 0, z), (0, 0, z + .2), r + .06, r + .04, sides=8, twist=.18)
    for k in range(8):                                                                     # corner beams
        a = .18 + 2 * math.pi * k / 8
        b.bar(dwood, (1.62 * math.cos(a), 1.62 * math.sin(a), 1.4), (1.26 * math.cos(a), 1.26 * math.sin(a), 5.3), .16, .14)
    # windows with glowing glass
    for k in range(4):
        a = 2 * math.pi * k / 4 + .55
        x, y = 1.32 * math.cos(a), 1.32 * math.sin(a)
        rot = (0, 0, a + math.pi / 2)
        b.box(dwood, (x, y, 3.95), (.82, .16, .95), rot=rot, bevel=.04)
        b.box(glass, (x * 1.04, y * 1.04, 3.95), (.56, .08, .68), rot=rot, bevel=.03)
        b.box(dwood, (x * 1.06, y * 1.06, 3.95), (.09, .14, .72), rot=rot)
    # wooden gallery / balcony
    b.cyl(dwood, (0, 0, 5.25), (0, 0, 5.5), 2.0, 1.95, sides=8, twist=.18)
    b.cyl(wood, (0, 0, 5.5), (0, 0, 5.74), 1.95, 1.8, sides=8, twist=.18)
    for k in range(8):
        a = .18 + 2 * math.pi * k / 8
        b.cyl(dwood, (1.86 * math.cos(a), 1.86 * math.sin(a), 5.55), (1.86 * math.cos(a), 1.86 * math.sin(a), 6.45), .06, sides=5)
    b.cyl(wood, (0, 0, 6.42), (0, 0, 6.55), 1.9, 1.88, sides=8, twist=.18, cap=False)
    # peaked roof
    b.pyramid(roof1, (0, 0, 5.72), 2.18, 2.45, sides=8, twist=.18)
    b.pyramid(roof2, (0, 0, 7.25), 1.16, 1.55, sides=8, twist=.18)
    b.cyl(stone2, (0, 0, 5.72), (0, 0, 5.9), 2.1, 2.05, sides=8, twist=.18)
    b.cyl(gold, (0, 0, 8.35), (0, 0, 9.0), .07, .03, sides=5)
    b.ico(gold, (0, 0, 9.05), .17, sub=1)
    b.box(roof1, (.55, 0, 8.72), (1.05, .06, .46), bevel=.02)                              # pennant
    # little lantern over the door
    b.box(dwood, (0, -1.62, 2.25), (.86, .16, 1.5), bevel=.04)
    b.box(wood, (0, -1.68, 1.55), (.66, .1, 1.05), bevel=.03)
    b.box(lamp, (.78, -1.48, 2.72), (.22, .22, .28), bevel=.02)
    return b.build(coll)

# ---------------------------------------------------------------- WIDE CURVED WOODEN KICKER RAMP
# 8 m wide x 6 m long, top profile H * t^1.6 (t = 0 at low -Y end, 1 at high +Y lip)
def build_rampwood(coll):
    b = Mesh('rampwood')
    pa, pb, dw, hz, blk = mat('#d99c5c', .88), mat('#c4874d', .88), mat('#7a4f2d', .92), mat('#ffc928', .6), mat('#232a3d', .8)
    steel, red = mat('#3a4056', .6, .2), mat('#e5322d', .65)
    W, L, H = 4.0, 6.0, 1.25
    prof = lambda t: H * max(0.0, t) ** 1.6
    N = 14
    for i in range(N):
        t0, t1 = i / N, (i + 1) / N
        y0, y1 = -L / 2 + L * t0, -L / 2 + L * t1
        z0, z1 = prof(t0), prof(t1)
        ym, zm = (y0 + y1) / 2, (z0 + z1) / 2
        th = math.atan2(z1 - z0, y1 - y0)
        nx, nz = 0, 1
        # planks across the top (slightly below the collision line)
        seg = math.hypot(y1 - y0, z1 - z0) - .035
        b.box(pa if i % 2 == 0 else pb, (0, ym, zm - .065), (2 * W, seg, .12), rot=(th, 0, 0))
        b.box(dw, (0, ym, zm - .26), (2 * W - .12, seg, .26), rot=(th, 0, 0))
    # side frames following the curved profile
    for s in (-1, 1):
        x = s * (W - .05)
        for i in range(8):
            t0, t1 = i / 8, (i + 1) / 8
            y0, y1 = -L / 2 + L * t0, -L / 2 + L * t1
            b.bar(dw, (x, y0, prof(t0) - .16), (x, y1, prof(t1) - .16), .18, .22)
        for yy, hh in [(-2.4, .17), (-1.5, .38), (-.5, .69), (.55, .96), (1.6, 1.17), (2.45, 1.26)]:
            b.bar(dw, (x, yy, 0), (x, yy, hh), .18, .2)
            b.bar(steel, (x, yy - .55, .08), (x, yy + .35, max(.2, hh - .35)), .05, .09)
        b.bar(red, (x, -L / 2 + .3, .1), (x, L / 2 - .35, H - .2), .05, .07)
        for yy in (-2.2, -.6, 1.0, 2.5):                                                    # little side pennants
            hh = prof((yy + L / 2) / L)
            b.cyl(dw, (x, yy, hh), (x, yy, hh + .8), .035, sides=5)
            b.box(red if yy < 0 else hz, (x + s * .22, yy, hh + .64), (.42, .05, .28), bevel=.015)
    # hazard lip at the top edge
    segs = 10
    w = 2 * W / segs
    th_lip = math.atan2(1.6 * H / L, 1.0)
    for i in range(segs):
        b.box(hz if i % 2 == 0 else blk, (-W + w * (i + .5), L / 2 - .18, H - .13), (w, .48, .045), rot=(th_lip, 0, 0))
    # cross braces under the deck
    for yy in (-1.8, -.2, 1.4, 2.3):
        hh = prof((yy + L / 2) / L)
        b.box(dw, (0, yy, hh - .55), (2 * W - .5, .16, .22), bevel=.03)
    return b.build(coll)

# ================================================================ CUSTOMISATION ASSETS (Progression update)
# ---------------------------------------------------------------- shared cart basket core for the custom carts
def _cart_core(b, main, accent, dark, wire=None, grip=None, thick=1.0, light=None, add_wires=True):
    wire = wire or main
    grip = grip or dark
    light = light or mat('#fff1a8', .3, 0, .9, 'lamp')
    top_z, bot_z = 1.1, .46
    T = [(-.58, -.78), (.58, -.78), (.5, .78), (-.5, .78)]
    B = [(-.42, -.62), (.42, -.62), (.36, .6), (-.36, .6)]
    P = lambda pt, z: (pt[0], pt[1], z)
    for k in range(4):
        j = (k + 1) % 4
        b.bar(main, P(T[k], top_z), P(T[j], top_z), .06 * thick, .05 * thick)
        b.bar(main, P(B[k], bot_z), P(B[j], bot_z), .04 * thick)
        b.bar(main, P(B[k], bot_z), P(T[k], top_z), .05 * thick)
        for t in (1 / 3, 2 / 3):
            za = bot_z + (top_z - bot_z) * t
            b.bar(wire, P(lerp(B[k], T[k], t), za), P(lerp(B[j], T[j], t), za), .03 * thick)
        if add_wires:
            n = 5 if k % 2 == 0 else 7
            for s in range(1, n):
                u = s / n
                b.bar(wire, P(lerp(B[k], B[j], u), bot_z), P(lerp(T[k], T[j], u), top_z), .026 * thick)
    if add_wires:
        for s in range(1, 5):
            u = s / 5
            b.bar(wire, P(lerp(B[0], B[1], u), bot_z), P(lerp(B[3], B[2], u), bot_z), .026 * thick)
        for s in range(1, 7):
            u = s / 7
            b.bar(wire, P(lerp(B[0], B[3], u), bot_z), P(lerp(B[1], B[2], u), bot_z), .026 * thick)
    tz = .27
    for x in (-.42, .42):
        b.bar(main, (x, -.6, tz), (x, .6, tz), .05 * thick)
        b.bar(main, (x, -.6, tz), (x, -.62, bot_z), .045 * thick)
        b.bar(main, (x, .6, tz), (x * .86, .6, bot_z), .045 * thick)
    for y in (-.6, .6): b.bar(main, (-.42, y, tz), (.42, y, tz), .045 * thick)
    for x in (-.28, -.14, 0, .14, .28): b.bar(wire, (x, -.6, tz), (x, .6, tz), .028)
    for x in (-.42, .42):
        for y in (-.56, .56):
            b.box(dark, (x, y, .43), (.13, .13, .035))
            for s in (-1, 1): b.box(dark, (x + s * .06, y, .32), (.026, .11, .22))
    for x in (-.52, .52): b.bar(main, (x, -.76, 1.08), (x * 1.04, -.9, 1.3), .05 * thick)
    b.cyl(accent, (-.6, -.9, 1.3), (.6, -.9, 1.3), .052 * thick, sides=8)
    for x in (-.6, .6): b.cyl(grip, (x, -.9, 1.3), (x * 1.04, -.9, 1.3), .06 * thick, sides=8)
    b.box(accent, (0, -.5, .7), (.8, .44, .045), bevel=.01)
    for x in (-.36, .36): b.bar(main, (x, -.3, .68), (x, -.32, .46), .03)
    b.cyl(accent, (-.4, .72, .34), (.4, .72, .34), .042 * thick, sides=8)
    for x in (-.36, .36): b.bar(main, (x, .6, tz), (x, .72, .34), .03)
    for x in (-.3, .3):
        b.cyl(dark, (x, .74, .98), (x, .81, .98), .085, sides=8)
        b.cyl(light, (x, .8, .98), (x, .835, .98), .062, sides=8)

def build_cart_gold(coll):
    b = Mesh('cart_gold')
    gold, dgold, deep = mat('#ffc928', .28, .72), mat('#e59a0c', .32, .65), mat('#6b3b10', .5, .5)
    bright = mat('#ffe88a', .24, .68, .12, 'goldglow')
    _cart_core(b, gold, bright, deep, wire=bright, grip=mat('#5a3210', .6), thick=1.12)
    star = []
    for i in range(10):
        r = .13 if i % 2 == 0 else .055; a = math.pi / 2 + i * math.pi / 5
        star.append((-.05 + r * math.cos(a), .82 + r * math.sin(a)))
    for s in (-1, 1):
        b.cyl(dgold, (s * .59, -.05, .82), (s * .63, -.05, .82), .19, sides=10, twist=.2)
        b.prism(bright, star, s * .63, s * .65, axis='x')
        b.prism(bright, star[::-1], s * .654, s * .64, axis='x')
    for x in (-.56, .56):
        for y in (-.76, .76): b.ico(bright, (x, y, 1.17), .055, sub=1)
    b.bar(dgold, (.5, -.82, 1.1), (.5, -.82, 1.98), .024)
    b.prism(bright, [(-.82, 1.98), (-.82, 1.74), (-1.14, 1.86)], .49, .51, axis='x')
    b.cyl(bright, (-.2, .82, .82), (.2, .82, .82), .1, sides=8)
    return b.build(coll)

def build_cart_racing(coll):
    b = Mesh('cart_racing')
    red, white, dark = mat('#e5322d', .45), mat('#f7efe0', .55), mat('#232a3d', .5, .25)
    tire = mat('#1b1d26', .9); steel = mat('#8a91a3', .35, .5)
    _cart_core(b, red, white, dark, wire=mat('#2a2e38', .6, .25), grip=tire, thick=1.02)
    for s in (-1, 1):
        b.box(dark, (s * .585, .0, .79), (.035, .98, .42), bevel=.02)
        b.box(white, (s * .606, .05, .89), (.012, .86, .075), bevel=.01)
        b.box(white, (s * .606, .05, .68), (.012, .86, .055), bevel=.01)
        b.cyl(white, (s * .605, .08, .79), (s * .62, .08, .79), .145, sides=10, twist=.2)
        b.cyl(dark, (s * .62, .08, .79), (s * .63, .08, .79), .095, sides=8, twist=.2)
        b.box(dark, (s * .632, .08, .79), (.012, .05, .13), rot=(math.pi / 8, 0, 0))
        b.bar(red, (s * .4, .62, .5), (s * .62, .84, .38), .1, .06)
        b.bar(steel, (s * .45, -.86, 1.34), (s * .45, -.92, 1.57), .045)
    b.box(dark, (0, .86, .295), (1.32, .22, .055), bevel=.02)                 # front splitter
    b.box(red, (0, .925, .35), (1.16, .035, .09), bevel=.02)
    b.box(red, (0, -.93, 1.56), (1.46, .2, .055), bevel=.02)                    # rear wing
    b.box(white, (0, -.935, 1.595), (.95, .17, .015))
    for s in (-1, 1): b.box(dark, (s * .72, -.93, 1.6), (.045, .26, .25), bevel=.02)
    b.bar(steel, (0, -.72, 1.1), (0, -.9, 1.55), .04)
    b.bar(steel, (-.32, -.42, 1.3), (-.32, -.42, 1.62), .04); b.bar(steel, (.32, -.42, 1.3), (.32, -.42, 1.62), .04)
    b.cyl(steel, (-.32, -.42, 1.62), (.32, -.42, 1.62), .038, sides=7)
    b.bar(dark, (.52, -.78, 1.12), (.72, -.8, 2.05), .026)
    b.prism(white, [(-.8, 2.05), (-.8, 1.8), (-1.15, 1.93)], .71, .73, axis='x')
    return b.build(coll)

def build_cart_wood(coll):
    b = Mesh('cart_wood')
    w1, w2, w3 = mat('#b37640', .9), mat('#96603a', .9), mat('#6b4226', .92)
    pale, rope = mat('#d2a36b', .88), mat('#d7b57e', .95)
    iron = mat('#6f7482', .5, .4)
    _cart_core(b, w1, w2, w3, wire=pale, grip=rope, thick=1.12, add_wires=False)
    T = [(-.58, -.78), (.58, -.78), (.5, .78), (-.5, .78)]; B = [(-.42, -.62), (.42, -.62), (.36, .6), (-.36, .6)]
    for k in range(4):
        j = (k + 1) % 4
        for t, c in ((.12, w2), (.48, pale), (.84, w1)):
            p1 = lerp(B[k], T[k], t); p2 = lerp(B[j], T[j], t); za = .46 + (.64 * t)
            a = (p1[0], p1[1], za); d = (p2[0], p2[1], za)
            ang = math.atan2(d[0] - a[0], d[1] - a[1]); ln = math.hypot(d[0] - a[0], d[1] - a[1])
            b.box(c, ((a[0] + d[0]) / 2, (a[1] + d[1]) / 2, za), (.06, ln, .15), rot=(0, 0, ang), bevel=.015)
    for k in range(5):                                                                     # floor boards
        x = -.34 + k * .17
        b.box(pale if k % 2 else w1, (x, -.01, .47), (.155, 1.12, .055), bevel=.015)
    for x in (-.56, -.28, 0, .28, .56):
        b.box(w3, (x, .0, .445), (.06, 1.22, .045), bevel=.01)
    for s in (-1, 1):
        b.bar(iron, (s * .59, -.7, .85), (s * .59, .68, .85), .035, .08)
        b.bar(iron, (s * .59, -.7, 1.02), (s * .59, .68, 1.02), .035, .08)
        for y in (-.76, .74): b.ico(iron, (s * .6, y, .94), .035, sub=1)
    for y in (-.78, .74): b.box(w3, (0, y, 1.1), (1.08, .07, .07), bevel=.015)
    for x in (-.56, .56):
        for y in (-.76, .76): b.box(iron, (x, y, 1.115), (.1, .1, .09), bevel=.02)
    for y in (-.93, -.87): b.cyl(rope, (-.6, -1.0 - .0, 1.3 + (y + .9) * .2), (.6, -1.0, 1.3 + (y + .9) * .2), .063, sides=8)
    b.box(w2, (0, .86, .86), (.66, .06, .22), bevel=.015)                                 # front sign board
    b.ico(pale, (0, .9, .86), .07, sub=1)
    for y in (-.2, .0, .2): b.cyl(w3, (0, .5, .64 + y * .1), (0, .64, .5), .03, sides=5)
    b.bar(w3, (.5, -.82, 1.1), (.5, -.82, 1.86), .03)
    b.prism(rope, [(-.82, 1.86), (-.82, 1.63), (-1.14, 1.75)], .49, .51, axis='x')
    return b.build(coll)

def build_cart_neon(coll):
    b = Mesh('cart_neon')
    dark, deep = mat('#1d193c', .32, .35), mat('#0d0b22', .45, .2)
    cyan = mat('#3ee0ff', .3, 0, 1.7, 'nglow'); pink = mat('#ff3df2', .3, 0, 1.7, 'nglow')
    _cart_core(b, dark, pink, deep, wire=cyan, grip=pink, thick=.92, light=cyan)
    for k in range(4):
        j = (k + 1) % 4
        b.bar(pink if k % 2 == 0 else cyan, (T0 := [(-.59, -.79), (.59, -.79), (.51, .79), (-.51, .79)])[k] + (1.13,), T0[j] + (1.13,), .035)
    for s in (-1, 1):
        x = s * .60
        pts = [(-.5, .64), (-.14, .86), (-.3, .9), (.12, 1.06), (.42, .98)]
        for i in range(len(pts) - 1):
            b.bar(pink if i % 2 == 0 else cyan, (x, pts[i][0], pts[i][1]), (x, pts[i + 1][0], pts[i + 1][1]), .034, .034)
        b.box(cyan, (x, .02, .24), (.055, 1.22, .035))
        b.box(pink, (x, -.05, .32), (.045, .86, .03))
    b.box(cyan, (0, .5, .52), (.7, .045, .03)); b.box(cyan, (0, .2, .52), (.7, .045, .03)); b.box(cyan, (0, -.1, .52), (.7, .045, .03))
    for s in (-1, 1): b.box(pink, (s * .42, .12, .52), (.035, .8, .03))
    b.bar(cyan, (.5, -.82, 1.1), (.5, -.82, 2.08), .024)
    b.ico(pink, (.5, -.82, 2.12), .085, sub=1)
    b.cyl(pink, (-.2, .83, .82), (.2, .83, .82), .09, sides=8)
    return b.build(coll)

def build_cart_heavy(coll):
    b = Mesh('cart_heavy')
    yel, steel, dark = mat('#f2b400', .55, .22), mat('#3a3f4a', .55, .45), mat('#15181e', .72, .25)
    black = mat('#1b1d26', .85); amber = mat('#ffb000', .3, 0, 1.3, 'amber')
    _cart_core(b, yel, steel, dark, wire=steel, grip=black, thick=1.42, light=amber)
    for s in (-1, 1):
        b.box(steel, (s * .585, .02, .79), (.075, 1.06, .46), bevel=.03)
        for y in (-.42, .44):
            for z in (.64, .94): b.ico(steel, (s * .63, y, z), .035, sub=1)
        for k in range(4):
            b.box(black, (s * .63, -.32 + k * .25, .79), (.012, .08, .44), rot=(.5, 0, 0))
        b.box(steel, (s * .52, .78, .6), (.12, .12, .42), bevel=.02)
    b.box(steel, (0, .93, .34), (1.25, .14, .14), bevel=.03)
    b.box(steel, (0, .94, .64), (1.05, .1, .1), bevel=.025)
    for x in (-.52, .52): b.box(steel, (x, .94, .64), (.11, .12, .65), bevel=.025)
    for k in range(5):
        b.box(black, (-.42 + k * .21, .995, .34), (.09, .02, .13), rot=(0, .6, 0))
    b.box(dark, (-.42, -.74, 1.17), (.32, .24, .1), bevel=.025)
    b.cyl(amber, (-.42, -.74, 1.22), (-.42, -.74, 1.36), .095, .075, sides=8)
    b.cyl(steel, (.46, -.84, .58), (.46, -1.08, .58), .06, sides=7)
    b.cyl(dark, (.46, -1.1, .58), (.46, -1.14, .58), .07, sides=7)
    b.bar(yel, (.5, -.84, 1.1), (.5, -.84, 1.96), .04, .04)
    b.prism(amber, [(-.84, 1.96), (-.84, 1.68), (-1.18, 1.82)], .49, .52, axis='x')
    for x in (-.42, .42): b.bar(steel, (x, -.78, 1.09), (x, -.94, 1.45), .055)
    b.cyl(steel, (-.42, -.95, 1.47), (.42, -.95, 1.47), .055, sides=7)
    return b.build(coll)

def build_cart_future(coll):
    b = Mesh('cart_future')
    white, dark, blue = mat('#f4f7ff', .24, .48), mat('#141a2d', .34, .42), mat('#4ce8ff', .28, 0, 1.6, 'fglow')
    _cart_core(b, white, dark, dark, wire=blue, grip=blue, thick=.9, light=blue)
    for s in (-1, 1):
        b.box(white, (s * .56, .02, .8), (.06, 1.2, .42), bevel=.025)
        b.box(dark, (s * .596, .03, .8), (.016, .92, .28), bevel=.012)
        b.box(blue, (s * .61, .0, .86), (.014, .8, .045))
        b.box(blue, (s * .61, .0, .73), (.014, .56, .028))
        b.bar(white, (s * .58, -.28, 1.04), (s * .74, -.62, 1.0), .17, .05)
        b.bar(blue, (s * .585, -.3, 1.075), (s * .72, -.6, 1.03), .035, .03)
        b.cyl(dark, (s * .24, -.7, .49), (s * .24, -1.06, .49), .095, sides=9)
        b.cyl(white, (s * .24, -1.07, .49), (s * .24, -1.1, .49), .082, sides=9)
        b.cyl(blue, (s * .24, -1.1, .49), (s * .24, -1.115, .49), .064, sides=8)
        b.box(white, (s * .24, -.95, .6), (.035, .34, .15), rot=(0, s * .12, 0), bevel=.01)
    b.box(dark, (0, .84, .3), (1.34, .2, .055), bevel=.025)
    b.box(blue, (0, .945, .325), (1.1, .03, .05))
    b.box(white, (0, .7, .69), (.78, .2, .24), bevel=.06)
    b.box(blue, (0, .805, .7), (.5, .02, .045))
    for s in (-1, 1): b.box(white, (s * .48, .68, .67), (.12, .34, .18), rot=(.25, 0, s * .12), bevel=.03)
    b.bar(blue, (.5, -.82, 1.1), (.53, -.86, 2.18), .022)
    b.bar(white, (.5, -.82, 1.85), (.72, -.9, 2.26), .035, .07)
    b.ico(blue, (.53, -.86, 2.2), .06, sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- hair styles and funny hats (absolute character coordinates)
def build_hair_spiky(coll):
    b = Mesh('hair_spiky'); hair = mat('#5a3320', .9); rnd = random.Random(8)
    b.ico(hair, (0, -.5, 1.66), .255, sc=(1.05, 1.0, .62), sub=2)
    spikes = [(-.17, -.66, 1.74), (.16, -.64, 1.75), (0, -.74, 1.7), (-.1, -.46, 1.82), (.09, -.43, 1.83), (-.2, -.38, 1.72), (.21, -.36, 1.73), (0, -.28, 1.77), (0, -.55, 1.86), (-.1, -.58, 1.81), (.11, -.55, 1.82)]
    for i, (x, y, z) in enumerate(spikes):
        b.pyramid(hair, (x, y, z), .085 + .02 * (i % 3 == 0), .21 + rnd.uniform(0, .08), sides=5, twist=i * .7)
    for s in (-1, 1):
        b.pyramid(hair, (s * .23, -.48, 1.58), .07, .17, sides=4, twist=.5)
        b.box(hair, (s * .22, -.42, 1.52), (.08, .16, .15), rot=(0, 0, 0), bevel=.02)
    return b.build(coll)

def build_hair_long(coll):
    b = Mesh('hair_long'); hair = mat('#5a3320', .9)
    b.ico(hair, (0, -.5, 1.67), .255, sc=(1.06, 1.02, .64), sub=2)
    b.box(hair, (0, -.67, 1.44), (.5, .2, .5), bevel=.08)
    b.ico(hair, (0, -.67, 1.25), .27, sc=(.95, .48, .8), sub=1)
    b.box(hair, (0, -.66, 1.12), (.38, .16, .24), bevel=.06)
    for s in (-1, 1):
        b.cyl(hair, (s * .25, -.5, 1.22), (s * .25, -.5, 1.68), .085, .105, sides=7)
        b.pyramid(hair, (s * .25, -.5, 1.12), .085, .1, sides=5, twist=.2)
        b.bar(hair, (s * .1, -.72, 1.66), (s * .3, -.52, 1.36), .1, .07)
    return b.build(coll)

def build_hair_mohawk(coll):
    b = Mesh('hair_mohawk'); hair = mat('#5a3320', .9); root = mat('#3d2417', .9)
    b.ico(hair, (0, -.5, 1.66), .24, sc=(.55, .96, .58), sub=1)
    b.box(root, (0, -.46, 1.77), (.11, .52, .05), bevel=.015)
    for i, (y, h) in enumerate([(-.72, .17), (-.62, .26), (-.5, .33), (-.38, .38), (-.27, .33), (-.18, .24)]):
        b.pyramid(hair, (0, y, 1.78), .08, h, sides=4, twist=.78)
    for s in (-1, 1): b.bar(hair, (0, -.66, 1.76), (s * .14, -.74, 1.68), .075, .06)
    return b.build(coll)

def build_hair_bun(coll):
    b = Mesh('hair_bun'); hair = mat('#5a3320', .9); tie = mat('#ffd23e', .6)
    b.ico(hair, (0, -.5, 1.66), .255, sc=(1.04, 1.0, .62), sub=2)
    b.ico(hair, (0, -.53, 1.93), .165, sc=(1.0, 1.0, .96), sub=2)
    b.cyl(tie, (0, -.53, 1.82), (0, -.53, 1.87), .105, .115, sides=8)
    b.bar(hair, (-.12, -.68, 1.68), (-.26, -.56, 1.46), .09, .06)
    b.bar(hair, (.12, -.68, 1.68), (.26, -.56, 1.46), .09, .06)
    return b.build(coll)

def build_hat_cap(coll):
    b = Mesh('hat_cap'); cap = mat('#ff8a1f', .82); dark = mat('#232a3d', .72); cream = mat('#f7efe0', .75)
    b.ico(cap, (0, -.45, 1.85), .27, sc=(1.06, 1.04, .6), sub=2)
    b.cyl(cap, (0, -.45, 2.0), (0, -.45, 2.07), .28, .27, sides=12, cap=False)
    b.box(dark, (0, -.78, 1.83), (.4, .3, .045), rot=(.1, 0, 0), bevel=.035)
    b.cyl(cream, (0, -.45, 2.055), (0, -.45, 2.09), .045, sides=7)
    b.ico(cream, (0, -.67, 1.98), .055, sub=1); b.ico(dark, (.08, -.67, 1.975), .03, sub=1); b.ico(dark, (-.08, -.67, 1.975), .03, sub=1)
    return b.build(coll)

def build_hat_crown(coll):
    b = Mesh('hat_crown'); gold = mat('#ffc928', .26, .76, .1, 'crown'); cyan = mat('#3ee0ff', .2, 0, .45, 'jewel'); pink = mat('#ff5d73', .3, .15, .3, 'jewel')
    b.cyl(gold, (0, -.45, 1.86), (0, -.45, 2.02), .24, .25, sides=10)
    b.cyl(gold, (0, -.45, 1.99), (0, -.45, 2.06), .275, .275, sides=10)
    for i in range(6):
        a = 2 * math.pi * i / 6 + .3; r = .225
        x, y = r * math.cos(a), -.45 + r * math.sin(a)
        b.pyramid(gold, (x, y, 2.03), .085, .24, sides=5, twist=a)
        b.ico(cyan if i % 2 == 0 else pink, (x * .98, -.45 + (y + .45) * .98, 2.07), .04, sub=1)
    b.ico(pink, (0, -.695, 1.94), .055, sc=(1, .5, 1.2), sub=1); b.ico(cyan, (0, -.715, 1.94), .034, sc=(1, .4, 1.2), sub=1)
    for s in (-1, 1): b.ico(cyan, (s * .13, -.66, 1.94), .04, sub=1)
    return b.build(coll)

def build_hat_party(coll):
    b = Mesh('hat_party'); cyan = mat('#3ee0ff', .65); yel = mat('#ffd23e', .65); pink = mat('#ff5d73', .65); white = mat('#f4f7ff', .7)
    b.cyl(cyan, (0, -.45, 1.84), (.06, -.42, 2.42), .215, .025, sides=10)
    for t, c in ((.22, yel), (.44, pink), (.66, yel), (.86, pink)):
        x = .06 * t; z = 1.84 + .58 * t; r = .215 * (1 - t) + .028
        b.cyl(c, (x - .015, -.45 + .03 * t, z - .018), (x + .015, -.45 + .03 * t, z + .018), r + .012, r + .004, sides=10, cap=False)
    b.ico(white, (.065, -.42, 2.45), .085, sub=2)
    b.cyl(yel, (0, -.45, 1.83), (0, -.45, 1.87), .222, .225, sides=10, cap=False)
    return b.build(coll)

def build_hat_propeller(coll):
    b = Mesh('hat_propeller'); cap = mat('#3d9bf0', .65); yel = mat('#ffd23e', .55); org = mat('#ff8a1f', .55); dark = mat('#232a3d', .6); white = mat('#f4f7ff', .6)
    b.ico(cap, (0, -.46, 1.85), .275, sc=(1.07, 1.04, .6), sub=2)
    b.cyl(white, (0, -.46, 1.82), (0, -.46, 1.88), .278, .278, sides=12, cap=False)
    b.cyl(dark, (0, -.45, 2.05), (0, -.45, 2.18), .028, sides=6)
    b.cyl(white, (0, -.45, 2.17), (0, -.45, 2.22), .055, sides=8)
    for s, c in ((-1, yel), (1, org)):
        b.box(c, (s * .25, -.45, 2.22), (.46, .095, .026), rot=(0, 0, s * .22), bevel=.015)
    b.cyl(dark, (0, -.45, 2.22), (0, -.45, 2.26), .035, sides=6)
    return b.build(coll)

def build_hat_beanie(coll):
    b = Mesh('hat_beanie'); pink = mat('#ff5d73', .9); cream = mat('#fff1d6', .9); dark = mat('#c7364d', .9)
    b.ico(pink, (0, -.46, 1.86), .275, sc=(1.06, 1.04, .64), sub=2)
    b.cyl(cream, (0, -.46, 1.79), (0, -.46, 1.88), .276, .28, sides=12)
    for i in range(6):
        a = 2 * math.pi * i / 6
        b.box(dark, (.125 * math.cos(a), -.46 + .12 * math.sin(a), 1.72), (.065, .065, .13), rot=(0, 0, a))
    b.ico(cream, (0, -.46, 2.09), .09, sub=2)
    return b.build(coll)

def build_acc_shades(coll):
    b = Mesh('acc_shades'); frame = mat('#15171f', .35, .3); lens = mat('#38d6ff', .15, .1, .45, 'shades'); shine = mat('#d8f7ff', .2, .1, .25, 'shades')
    for s in (-1, 1):
        cx = s * .105
        b.cyl(frame, (cx, -.235, 1.5), (cx, -.285, 1.5), .082, sides=10, twist=.15)
        b.cyl(lens, (cx, -.285, 1.5), (cx, -.3, 1.5), .064, sides=10, twist=.15)
        b.box(shine, (cx - .02, -.303, 1.53), (.045, .012, .018), rot=(0, 0, -.5))
        b.bar(frame, (s * .17, -.27, 1.545), (s * .26, -.44, 1.56), .07, .03)
    b.box(frame, (0, -.28, 1.565), (.34, .035, .032), bevel=.01)
    b.box(frame, (0, -.29, 1.51), (.06, .03, .03), bevel=.01)
    return b.build(coll)

def build_acc_pack(coll):
    b = Mesh('acc_pack'); body = mat('#2a9df4', .5, .15); dark = mat('#1c2744', .6, .25); yel = mat('#ffd23e', .55); glow = mat('#7fe8ff', .3, 0, .8, 'packglow'); flame = mat('#ff8a1f', .4, 0, 1.0, 'packglow')
    b.box(body, (0, -.72, 1.07), (.42, .25, .5), bevel=.06)
    b.box(dark, (0, -.73, .85), (.44, .27, .08), bevel=.02)
    b.box(yel, (0, -.855, 1.03), (.28, .06, .22), bevel=.04)
    b.box(dark, (0, -.888, 1.06), (.2, .02, .05), bevel=.01); b.box(yel, (0, -.89, 1.06), (.1, .018, .03))
    for s in (-1, 1):
        b.cyl(dark, (s * .13, -.82, .97), (s * .13, -.96, .97), .062, sides=8)
        b.cyl(glow, (s * .13, -.965, .97), (s * .13, -.975, .97), .045, sides=8)
        b.pyramid(flame, (s * .13, -.965, .97), .04, .15, sides=5, twist=.3) if False else None
        b.bar(dark, (s * .15, -.58, 1.27), (s * .2, -.68, 1.12), .06, .035)
    b.cyl(dark, (.17, -.7, 1.3), (.17, -.7, 1.62), .018, sides=5)
    b.box(flame, (.25, -.7, 1.56), (.15, .02, .1), bevel=.01)
    return b.build(coll)

def build_acc_scarf(coll):
    b = Mesh('acc_scarf'); org = mat('#ff8a1f', .88); cream = mat('#fff1d6', .88); deep = mat('#d9561b', .88)
    b.cyl(org, (0, -.45, 1.27), (0, -.45, 1.38), .295, .27, sides=10)
    b.cyl(cream, (0, -.45, 1.305), (0, -.45, 1.34), .292, .288, sides=10, cap=False)
    b.ico(org, (.16, -.63, 1.3), .09, sc=(1, .85, .85), sub=1)
    b.box(org, (.21, -.73, 1.17), (.16, .28, .075), rot=(.38, 0, .12), bevel=.025)
    b.box(deep, (.245, -.86, 1.05), (.16, .12, .075), rot=(.55, 0, .12), bevel=.02)
    b.box(cream, (.225, -.8, 1.11), (.165, .045, .078), rot=(.46, 0, .12))
    b.box(org, (-.02, -.66, 1.12), (.14, .32, .07), rot=(.32, 0, -.1), bevel=.02)
    b.box(cream, (-.04, -.76, 1.02), (.145, .04, .072), rot=(.45, 0, -.1))
    return b.build(coll)

# ---------------------------------------------------------------- wheel designs (rim metal uses cc#aeb4c2 so wheel colour applies)
def build_wheel_sport(coll):
    b = Mesh('wheel_sport'); tire, tread = mat(BLACK, .95), mat('#2d3140', .9); rim, hub = mat(STEEL, .32, .35), mat('#6c7386', .35, .45)
    R, W = .17, .13
    b.cyl(tire, (-W / 2, 0, 0), (W / 2, 0, 0), R, sides=16, twist=.1)
    for i in range(10):
        a = 2 * math.pi * i / 10
        b.box(tread, (0, R * .985 * math.cos(a), R * .985 * math.sin(a)), (W * .84, .05, .032), rot=(a, 0, 0))
    b.cyl(rim, (-W / 2 - .006, 0, 0), (W / 2 + .006, 0, 0), R * .82, sides=14, twist=.1)
    for i in range(5):
        a = 2 * math.pi * i / 5 + .2
        p = (0, R * .64 * math.cos(a), R * .64 * math.sin(a))
        b.bar(hub, (-W / 2 - .015, p[1], p[2]), (W / 2 + .015, p[1], p[2]), .034, .05)
        b.bar(rim, (-W / 2 - .012, 0, 0), (-W / 2 - .012, R * .78 * math.cos(a + .3), R * .78 * math.sin(a + .3)), .022, .028)
        b.bar(rim, (W / 2 + .012, 0, 0), (W / 2 + .012, R * .78 * math.cos(a + .3), R * .78 * math.sin(a + .3)), .022, .028)
    b.cyl(hub, (-W / 2 - .038, 0, 0), (W / 2 + .038, 0, 0), R * .3, sides=8)
    return b.build(coll)

def build_wheel_chunky(coll):
    b = Mesh('wheel_chunky'); tire, tread = mat(BLACK, .95), mat('#2d3140', .92); rim, hub = mat(STEEL, .42, .3), mat('#545a6b', .45, .35)
    R, W = .17, .19
    b.cyl(tire, (-W / 2, 0, 0), (W / 2, 0, 0), R, sides=14, twist=.06)
    for i in range(14):
        a = 2 * math.pi * i / 14
        b.box(tread, (0, R * .96 * math.cos(a), R * .96 * math.sin(a)), (W * .98, .075, .05), rot=(a, 0, 0))
    b.cyl(hub, (-W / 2 - .01, 0, 0), (W / 2 + .01, 0, 0), R * .64, sides=8, twist=.2)
    b.cyl(rim, (-W / 2 - .024, 0, 0), (W / 2 + .024, 0, 0), R * .48, sides=8, twist=.2)
    for i in range(6):
        a = 2 * math.pi * i / 6
        b.ico(hub, (-W / 2 - .04, R * .4 * math.cos(a), R * .4 * math.sin(a)), .028, sub=1, rot=(a, 0, 0))
        b.ico(hub, (W / 2 + .04, R * .4 * math.cos(a), R * .4 * math.sin(a)), .028, sub=1, rot=(a, 0, 0))
    return b.build(coll)

def build_wheel_star(coll):
    b = Mesh('wheel_star'); tire, tread = mat(BLACK, .95), mat('#2d3140', .9); rim, hub = mat(STEEL, .3, .4), mat('#6c7386', .35, .45)
    R, W = .17, .13
    b.cyl(tire, (-W / 2, 0, 0), (W / 2, 0, 0), R, sides=14, twist=.06)
    for i in range(12):
        a = 2 * math.pi * i / 12
        b.box(tread, (0, R * .98 * math.cos(a), R * .98 * math.sin(a)), (W * .86, .06, .036), rot=(a, 0, 0))
    pts = []
    for i in range(10):
        r = R * (.82 if i % 2 == 0 else .36); a = math.pi / 2 + i * math.pi / 5
        pts.append((r * math.cos(a), r * math.sin(a)))
    b.prism(rim, pts, -W / 2 - .018, W / 2 + .018, axis='x')
    b.cyl(hub, (-W / 2 - .045, 0, 0), (W / 2 + .045, 0, 0), R * .25, sides=8)
    b.ico(hub, (-W / 2 - .055, 0, 0), .032, sub=1); b.ico(hub, (W / 2 + .055, 0, 0), .032, sub=1)
    return b.build(coll)

# ================================================================ WORLD LANDMARKS & THEME ASSETS
# ---------------------------------------------------------------- GREEN HIGHLANDS PINE (origin on the ground)
def build_pinegreen(coll):
    b = Mesh('pinegreen'); rnd = random.Random(12)
    trunk, bark = mat('#6f4a30', .95), mat('#805738', .92)
    g = [mat('#1f6f46', .86), mat('#27824f', .86), mat('#32965a', .86), mat('#43aa66', .84)]
    b.cyl(trunk, (0, 0, 0), (.03, .02, 1.25), .18, .11, sides=7)
    for a in (.4, 2.5, 4.6): b.bar(trunk, (.02, .02, .2), (.36 * math.cos(a), .36 * math.sin(a), .02), .09, .07)
    for i, (z, r, h) in enumerate([(.82, 1.15, 1.3), (1.52, .94, 1.22), (2.22, .7, 1.14), (2.9, .45, 1.02)]):
        b.pyramid(g[i], (0, 0, z), r, h, sides=7, twist=i * .6 + (i % 2) * .3, jit=.07, rnd=rnd)
    for i in range(4):
        a = i * 1.7 + .4; z = .95 + (i % 3) * .55
        b.ico(bark, (.42 * math.cos(a), .42 * math.sin(a), z), .1, sc=(1.2, .8, 1.3), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- DISTANT FLOATING CASTLE (origin at grass top centre)
def build_castle(coll):
    b = Mesh('castle'); rnd = random.Random(17)
    rock, rock2, rock3 = mat('#8a7f92', .95), mat('#71667e', .95), mat('#5d536c', .95)
    grass, grass2 = mat('#5fb34c', .9), mat('#4ea344', .9)
    stone, stone2, stone3 = mat('#e2ded6', .88), mat('#cbc6bd', .9), mat('#aaa59f', .92)
    red, dred = mat('#e5322d', .75), mat('#b92521', .78)
    blue, dblue = mat('#3d8be0', .72), mat('#2a64b8', .75)
    cream, wood, gold = mat('#fff1cf', .85), mat('#8a5a36', .92), mat('#ffc928', .45, .3)
    glass = mat('#ffe08a', .3, 0, .7, 'castlewindow')
    b.cyl(rock, (0, 0, -4.2), (0, 0, -1.0), 3.2, 5.7, sides=12, twist=.2)
    b.cyl(rock2, (-.3, .2, -6.0), (-.2, .1, -4.2), 1.5, 3.2, sides=10, twist=.4)
    b.cyl(rock3, (.2, .3, -7.0), (0, .2, -6.0), .4, 1.5, sides=8, twist=.2)
    b.cyl(grass, (0, 0, -1.05), (0, 0, -.55), 5.78, 5.86, sides=12)
    b.cyl(grass2, (0, 0, -.55), (0, 0, 0), 5.55, 5.3, sides=12)
    # rocky outcrops hanging under the island
    for a, r, zz, rad in [(.4, 4.4, -2.4, .85), (2.6, 4.2, -2.1, .7), (4.5, 4.6, -2.8, .9), (5.6, 3.9, -1.9, .6)]:
        b.ico(rock2, (r * math.cos(a), r * math.sin(a), zz), rad, sc=(1.1, 1, .9), sub=1)
    # curtain wall (Blender -Y is the approach side in game)
    for s in (-1, 1):
        b.box(stone, (0, s * 2.2, 1.45), (6.6, 1.0, 2.9), bevel=.08)
        b.box(stone2, (s * 3.25, 0, 1.45), (.9, 4.5, 2.9), bevel=.08)
        for k in range(5):
            b.box(stone3, (-2.7 + k * 1.35, s * 2.2, 3.0), (.72, 1.06, .34), bevel=.04)
        for k in range(3):
            b.box(stone3, (s * 3.25, -1.35 + k * 1.35, 3.0), (.96, .72, .34), bevel=.04)
    # gatehouse on the front wall (approach side y = -2.75)
    b.box(stone2, (0, -2.62, 2.0), (2.6, .75, 4.0), bevel=.1)
    b.box(wood, (0, -3.02, 1.15), (1.35, .12, 2.1), bevel=.08)
    b.prism(stone3, [(-.85, 2.2), (-.85, 2.75), (0, 3.15), (.85, 2.75), (.85, 2.2)], -3.22, -2.95, axis='y')
    for s in (-1, 1):
        b.box(gold, (s * .26, -3.09, 1.8), (.08, .05, .08)); b.box(gold, (0, -3.09, 1.2), (.09, .05, .09))
    # corner towers
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * 3.3, sy * 2.28
            b.cyl(stone, (x, y, 0), (x, y, 5.4), 1.05, .92, sides=8, twist=.2)
            b.cyl(stone2, (x, y, 5.3), (x, y, 5.85), 1.1, 1.16, sides=8, twist=.2)
            for k in range(6):
                a = 2 * math.pi * k / 6
                b.box(stone3, (x + 1.0 * math.cos(a), y + 1.0 * math.sin(a), 5.95), (.45, .45, .42), rot=(0, 0, a), bevel=.03)
            b.pyramid(red if (sx + sy) > 0 else blue, (x, y, 5.8), 1.28, 2.35, sides=8, twist=.2)
            b.cyl(gold, (x, y, 8.0), (x, y, 8.65), .06, .025, sides=5)
            b.box(cream, (x + .28, y, 8.5), (.62, .045, .34), bevel=.02)
            for zz in (3.1, 4.45):
                b.box(wood, (x - sx * .04, y - sy * .93, zz), (.42, .16, .72), bevel=.04)
                b.box(glass, (x - sx * .04, y - sy * 1.01, zz), (.28, .08, .52), bevel=.02)
    # central keep
    b.box(stone, (0, .4, 3.25), (3.1, 2.7, 6.5), bevel=.12)
    b.box(stone2, (0, .4, 6.35), (3.4, 3.0, .45), bevel=.08)
    for k in range(4):
        b.box(stone3, (-1.2 + k * .8, -1.02, 6.8), (.5, .5, .5), bevel=.03)
    for s in (-1, 1):
        b.box(stone2, (s * 1.62, .4, 4.6), (.5, .8, 3.8), bevel=.06)
    b.cyl(stone, (0, .4, 6.5), (0, .4, 9.4), 1.25, 1.05, sides=8, twist=.2)
    b.cyl(stone2, (0, .4, 9.25), (0, .4, 9.65), 1.34, 1.4, sides=8, twist=.2)
    b.pyramid(blue, (0, .4, 9.6), 1.55, 2.9, sides=8, twist=.2)
    b.pyramid(red, (0, .4, 11.4), .66, 1.35, sides=8, twist=.2)
    b.cyl(gold, (0, .4, 12.65), (0, .4, 13.6), .07, .03, sides=5)
    b.box(cream, (.4, .4, 13.35), (.86, .05, .45), bevel=.02)
    b.box(red, (0, -.98, 8.0), (.5, .16, .92), bevel=.05); b.box(glass, (0, -1.08, 8.0), (.32, .08, .66), bevel=.02)
    for s in (-1, 1):
        b.box(wood, (s * .95, -1.0, 4.4), (.48, .16, .86), bevel=.05); b.box(glass, (s * .95, -1.09, 4.4), (.32, .08, .62), bevel=.02)
    # little banners and shrubs on the grass crown
    for k, (x, y) in enumerate([(2.4, -3.3), (-2.9, 2.9), (3.9, 1.6), (-4.0, -2.1), (1.5, 3.8)]):
        b.ico(mat('#3f9a4a', .9), (x, y, .35), .55, sc=(1.15, 1, .75), sub=1)
        b.cyl(stone3, (x + .5, y, 0), (x + .5, y, 1.5), .045, sides=5)
        b.box(red if k % 2 else gold, (x + .78, y, 1.25), (.56, .04, .34), bevel=.02)
    return b.build(coll)

# ---------------------------------------------------------------- FLOATING WATERFALL (origin at the top pool lip, water falls down -Z)
def build_waterfall(coll):
    b = Mesh('waterfall'); rnd = random.Random(23)
    rock, rock2, rock3 = mat('#7c8296', .95), mat('#646a7e', .95), mat('#8f95a7', .93)
    moss, moss2 = mat('#4c9a4c', .92), mat('#68b15d', .9)
    water, deep, light = mat('#3bb7f2', .25, 0, .15, 'waterfall'), mat('#1f8bd6', .3, 0, .08, 'waterfall'), mat('#c9f2ff', .25, 0, .35, 'waterfall')
    foam, mist = mat('#f2fbff', .85), mat('#d6f3ff', .9)
    # cliff body behind the cascade (Blender +Y is game -Z, so the wall sits behind the falling sheet)
    b.box(rock, (0, 1.15, -2.55), (4.5, 1.7, 5.1), bevel=.3)
    b.box(rock2, (-1.9, .55, -2.0), (1.3, 1.2, 4.0), rot=(.12, .1, .15), bevel=.2)
    b.box(rock3, (1.95, .6, -2.25), (1.2, 1.15, 4.5), rot=(-.08, .08, -.12), bevel=.2)
    b.ico(rock2, (0, .6, -5.15), 2.2, sc=(1.2, 1, .55), sub=1)
    b.ico(rock, (-1.7, .4, -4.4), 1.05, sc=(1, 1.1, 1.1), sub=1)
    b.ico(rock3, (1.8, .3, -4.15), .95, sc=(1, 1.05, 1.2), sub=1)
    # top basin + grassy rim
    b.box(rock3, (0, .65, .12), (4.9, 2.5, .42), bevel=.16)
    b.box(rock, (0, 1.5, .38), (4.4, .9, .62), bevel=.2)
    b.box(water, (0, .45, .35), (3.05, 1.55, .12), bevel=.05)
    b.box(light, (0, .02, .41), (3.15, .28, .12), bevel=.05)
    b.ico(moss, (-1.75, 1.1, .62), .55, sc=(1.2, 1, .5), sub=1); b.ico(moss2, (1.65, .7, .58), .42, sc=(1.3, .9, .5), sub=1)
    for s in (-1, 1):
        for k in range(3):
            b.ico(rock if k % 2 else rock2, (s * (2.0 + rnd.uniform(-.15, .2)), 1.0 - k * .55, .35 - k * .15), .48 - k * .07, sc=(1.1, 1, .85), sub=1, rot=(0, 0, a if False else k * .5))
    # falling ribbon, curved slightly outward
    for k in range(9):
        t = k / 8; z = -.15 - t * 4.85; y = -.05 - .28 * t - .45 * t * t
        w = 2.85 + t * .45
        b.box(water if k % 2 == 0 else deep, (0, y, z), (w, .16, .62), rot=(-.12 - .2 * t, 0, 0), bevel=.03)
        b.box(light, (-w * .22, y - .1, z + .02), (.34, .05, .55), rot=(-.12 - .2 * t, 0, 0))
        b.box(light, (w * .27, y - .1, z - .02), (.2, .05, .5), rot=(-.12 - .2 * t, 0, 0))
    b.box(foam, (0, -.52, -.2), (3.2, .28, .26), bevel=.1)
    # splash pool and mist at the bottom
    b.ico(foam, (0, -1.25, -5.15), 1.95, sc=(1.35, 1.15, .35), sub=1)
    b.ico(mist, (0, -1.5, -4.75), 1.25, sc=(1.15, 1, .55), sub=1)
    b.ico(foam, (-1.15, -1.75, -4.9), .7, sc=(1, .9, .6), sub=1); b.ico(foam, (1.2, -1.7, -4.85), .62, sc=(1, .9, .55), sub=1)
    b.ico(mist, (.5, -1.85, -4.6), .5, sub=1)
    return b.build(coll)

# ================================================================ DESERT RUSH ASSETS
def build_cactus(coll):
    b = Mesh('cactus'); rnd = random.Random(41)
    c1, c2, c3 = mat('#3f8f5a', .86), mat('#2f7249', .88), mat('#59a96a', .82)
    dry, spine, flower, flower2 = mat('#c9a35f', .9), mat('#fff1c9', .7), mat('#ff6b8a', .7), mat('#ffd23e', .65)
    b.cyl(c1, (0, 0, 0), (.03, .02, 2.5), .33, .27, sides=9, twist=.15)
    b.sphere(c1, (.03, .02, 2.52), .27, sc=(1, 1, .55), seg=9, rings=4)
    for z, r in [(.7, .345), (1.15, .33), (1.62, .31), (2.08, .29)]:
        b.cyl(c2, (0, 0, z), (0, 0, z + .09), r + .008, r, sides=9, twist=.15, cap=False)
    for x in (-.16, 0, .16):
        b.box(c2, (x, -.3 if x == 0 else (-.26 if x < 0 else .26), 1.25), (.035, .045, 2.2), rot=(0, 0, 0), bevel=.01)
    # left arm
    b.cyl(c1, (-.25, 0, 1.05), (-.98, 0, 1.05), .21, sides=8)
    b.sphere(c1, (-.98, 0, 1.05), .22, sc=(1, 1, 1), seg=8, rings=5)
    b.cyl(c1, (-.98, 0, 1.02), (-.98, 0, 1.95), .2, .17, sides=8, twist=.2)
    b.sphere(c1, (-.98, 0, 1.94), .17, sc=(1, 1, .6), seg=8, rings=4)
    # right arm
    b.cyl(c1, (.25, 0, 1.5), (.86, 0, 1.5), .2, sides=8)
    b.sphere(c1, (.86, 0, 1.5), .21, seg=8, rings=5)
    b.cyl(c1, (.86, 0, 1.48), (.86, 0, 2.28), .19, .16, sides=8, twist=.2)
    b.sphere(c1, (.86, 0, 2.27), .16, sc=(1, 1, .6), seg=8, rings=4)
    for x, z, y in [(-.98, 1.95, 0), (.86, 2.28, 0), (.03, 2.66, .02)]:
        for k in range(5):
            a = 2 * math.pi * k / 5
            b.ico(flower if k % 2 == 0 else flower2, (x + .07 * math.cos(a), y + .07 * math.sin(a), z + .02), .075, sc=(1, 1, .6), sub=1)
        b.ico(flower2 if x == 0 else flower, (x, y, z + .07), .055, sub=1)
    for k in range(14):
        a = rnd.uniform(0, 6.28); z = rnd.uniform(.25, 2.4); rr = .32 - z * .022
        b.pyramid(spine, (rr * math.cos(a), rr * math.sin(a), z), .035, .12, sides=4, twist=a)
        if k % 2 == 0: b.ico(dry, (rr * 1.05 * math.cos(a + .4), rr * 1.05 * math.sin(a + .4), z + .05), .045, sc=(1, 1, .5), sub=1)
    for a in (.5, 2.9, 4.7):
        b.ico(dry, (.28 * math.cos(a), .28 * math.sin(a), .12), .14, sc=(1.3, .7, .5), sub=1)
    return b.build(coll)

def build_desertrock(coll):
    b = Mesh('desertrock'); rnd = random.Random(43)
    r1, r2, r3, r4 = mat('#c97745', .95), mat('#a85234', .95), mat('#e0a05f', .93), mat('#8a3f2d', .95)
    dry, gold = mat('#9aa35a', .9), mat('#ffd27a', .9)
    for m, pos, rad, sc, rot in [(r1, (-.55, .1, .55), .72, (1.25, 1.0, .8), (.1, .25, .15)),
                                 (r2, (.62, -.1, .48), .62, (1.15, 1.1, .8), (.05, -.2, .35)),
                                 (r3, (.1, .35, .9), .55, (1.15, .9, .55), (.15, .1, .2)),
                                 (r2, (-.2, -.5, .35), .42, (1.2, 1.0, .7), (0, .3, .4)),
                                 (r4, (.5, .55, .25), .35, (1.1, 1, .7), (.2, 0, .2))]:
        b.ico(m, pos, rad, sc=sc, sub=1, rot=rot)
    for z, w, d, x, y, m in [(.36, 2.5, 1.8, -.1, 0, r2), (.7, 1.9, 1.4, .1, -.05, r4), (1.08, 1.35, 1.0, .15, .1, r1), (1.33, .8, .62, .12, .12, r3)]:
        b.box(m, (x, y, z), (w, d, .17), rot=(.03, .02, .12), bevel=.05)
    for k, (x, y) in enumerate([(-1.05, .55), (.95, .5), (-.1, 1.05)]):
        b.pyramid(dry if k % 2 else gold, (x, y, .05), .1, .34, sides=4, twist=k)
        b.ico(dry, (x - .12, y, .08), .14, sc=(1.2, .8, .6), sub=1)
    return b.build(coll)

def build_desertisland(coll):
    b = Mesh('desertisland'); rnd = random.Random(47); n = 12
    ang = [2 * math.pi * i / n for i in range(n)]; s = [1 + rnd.uniform(-.08, .08) for _ in range(n)]
    def ring(r, z, off=0.0, jit=.03):
        return [b.bm.verts.new((r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.cos(ang[i] + off), r * s[i] * (1 + rnd.uniform(-jit, jit)) * math.sin(ang[i] + off), z)) for i in range(n)]
    def band(m, A, B):
        for i in range(n): b.bm.faces.new((A[i], B[i], B[(i + 1) % n], A[(i + 1) % n]))
        b._seal(m)
    top = ring(4.2, 0, jit=0); centre = b.bm.verts.new((.04, .02, .13))
    for i in range(n): b.bm.faces.new((centre, top[i], top[(i + 1) % n])); b._seal(mat('#e9bd72', .95) if i % 2 == 0 else mat('#dca862', .95))
    prev = top
    for r, z, off, m in [(4.32, -.28, 0, mat('#d89a58', .95)), (4.05, -.9, 0, mat('#c97745', .95)), (3.45, -1.7, .12, mat('#b5603c', .95)),
                         (2.75, -2.25, .05, mat('#e0a05f', .95)), (2.0, -3.0, .1, mat('#9c4c33', .95)), (1.15, -3.6, .2, mat('#7e3d2c', .95))]:
        nxt = ring(r, z, off); band(m, prev, nxt); prev = nxt
    apex = b.bm.verts.new((0, 0, -4.35))
    for i in range(n): b.bm.faces.new((prev[i], apex, prev[(i + 1) % n]))
    b._seal(mat('#6b3328', .95)); b.outward((0, 0, -1.8))
    # oasis pool, sandstone slabs, dry shrubs and dune ripples on top
    water, wlight = mat('#2fb8c6', .25, 0, .1, 'oasis'), mat('#9fe9ef', .3, 0, .12, 'oasis')
    b.cyl(mat('#b86a42', .9), (1.6, 1.5, .14), (1.6, 1.5, .22), 1.15, 1.15, sides=9, twist=.3)
    b.cyl(water, (1.6, 1.5, .2), (1.6, 1.5, .27), .95, .95, sides=9, twist=.3)
    b.cyl(wlight, (1.4, 1.65, .26), (1.4, 1.65, .3), .5, .5, sides=7, twist=.2)
    for k, (x, y, l, a) in enumerate([(-1.8, 1.8, 2.4, .4), (-1.0, 2.8, 1.8, .9), (2.6, -1.6, 2.2, -.3), (.5, -2.9, 2.6, .15), (-2.9, -.2, 1.6, 1.3)]):
        b.box(mat('#f1cd88', .95) if k % 2 == 0 else mat('#dfa961', .95), (x, y, .16), (l, .28, .07), rot=(0, 0, a), bevel=.03)
    for x, y, rad in [(-2.6, 1.4, .5), (-.6, -3.0, .44), (2.9, .6, .48), (-.5, 2.0, .3)]:
        b.ico(mat('#8f9a52', .9), (x, y, .3), rad, sc=(1.2, 1, .65), sub=1)
        b.ico(mat('#6f8a4a', .9), (x + .2, y - .1, .34), rad * .7, sc=(1.1, 1, .6), sub=1)
    for x, y, r, m in [(-2.2, -1.4, .55, mat('#c97745', .95)), (3.0, 1.9, .45, mat('#a85234', .95)), (-.2, 3.2, .4, mat('#c97745', .95))]:
        b.ico(m, (x, y, .3), r, sc=(1.3, 1, .7), sub=1, rot=(0, 0, .4))
    for k in range(5):
        a = 2 * math.pi * k / 5 + .3
        b.pyramid(mat('#d7a55e', .9), (3.2 * math.cos(a), 3.2 * math.sin(a), 0), .08, .3, sides=4, twist=a)
    return b.build(coll)

def build_mesaruins(coll):
    b = Mesh('mesaruins')
    sand, sand2, stone, stone2, deep = mat('#e2b66c', .95), mat('#cf9858', .93), mat('#d5a064', .92), mat('#b56743', .93), mat('#8f4a35', .94)
    glyph = mat('#39d6cf', .3, 0, .9, 'glyph'); gold = mat('#ffc928', .4, .72, .08, 'gold'); vine = mat('#7f9a52', .9)
    # stepped plinth with drifted sand
    b.box(sand2, (0, 0, .25), (4.4, 3.8, .5), bevel=.14)
    b.box(sand, (0, 0, .55), (3.8, 3.2, .22), bevel=.1)
    b.ico(sand, (-1.9, -1.6, .2), .8, sc=(1.2, 1, .4), sub=1); b.ico(sand, (1.8, 1.5, .38), .72, sc=(1.2, 1, .45), sub=1)
    # broken columns
    for x, y, h, brk in [(-1.55, -1.15, 2.7, .12), (-1.55, 1.15, 1.35, .25), (1.55, -1.15, 1.75, .2), (1.55, 1.15, 3.0, .05)]:
        for k in range(int(h / .5)):
            z = .68 + .25 + k * .5
            if z > h: break
            b.cyl(stone if k % 2 == 0 else stone2, (x, y, z - .22), (x, y, z + .22), .3, .29, sides=9, twist=k * .25)
            b.cyl(deep, (x, y, z + .2), (x, y, z + .26), .31, .31, sides=9, twist=k * .25)
        top = .68 + math.floor((h - .68) / .5) * .5
        if h > 1.5:
            b.box(stone2, (x + brk, y, top + .1), (.72, .72, .22), rot=(0, 0, .2), bevel=.05)
        else:
            b.cyl(stone2, (x, y, top + .04), (x + .12, y + .08, top + .18), .3, .2, sides=9, twist=.4)
    # central arch gateway (front faces Blender -Y / game +Z)
    for s in (-1, 1):
        b.box(stone, (s * .95, .35, 1.75), (.62, .9, 2.3), bevel=.08)
        b.box(stone2, (s * .95, .35, .85), (.8, 1.08, .3), bevel=.06)
        b.box(deep, (s * .95, .35, 2.15), (.68, .95, .2), bevel=.04)
    for k in range(7):
        a = math.pi * k / 6; x = .95 * math.cos(a); z = 2.78 + .72 * math.sin(a)
        th = -math.atan2(.72 * math.cos(a), -.95 * math.sin(a))
        b.box(stone2 if k % 2 == 0 else stone, (x, .35, z), (.62, .94, .38), rot=(0, -th, 0), bevel=.05)
    b.box(stone, (0, .35, 3.55), (1.4, 1.0, .26), bevel=.06)
    # glowing runes, idol and vines
    for s in (-1, 1):
        for z in (1.4, 1.85, 2.3):
            b.box(glyph, (s * .95, -.115, z), (.2, .05, .2), rot=(0, math.pi / 4, 0)) if z == 1.4 else b.box(glyph, (s * .95, -.115, z), (.14, .05, .26), bevel=.02)
    b.box(glyph, (0, -.175, 3.56), (.55, .06, .12), bevel=.02)
    b.box(gold, (0, .35, 3.76), (.5, .5, .18), rot=(0, 0, math.pi / 4), bevel=.04)
    b.ico(glyph, (0, .35, 3.93), .14, sc=(1, 1, .55), sub=1)
    # fallen block and urn
    b.box(stone2, (1.55, -.4, .85), (.7, .62, .48), rot=(.12, .05, .3), bevel=.07)
    b.cyl(stone, (-.2, -1.2, .66), (-.2, -1.2, 1.16), .22, .32, sides=9, twist=.2)
    b.cyl(deep, (-.2, -1.2, 1.14), (-.2, -1.2, 1.24), .34, .26, sides=9, twist=.2)
    for x, y, z in [(-1.7, -.3, 1.0), (1.7, .4, 1.6), (.3, 1.3, 2.4)]:
        for k in range(4):
            b.ico(vine, (x + .12 * math.sin(k * 1.7), y - .42, z - k * .28), .13, sc=(1, .5, 1.2), sub=1)
    return b.build(coll)

def build_sandcloud(coll):
    b = Mesh('sandcloud')
    warm, peach, rose, glow = mat('#ffe4c4', 1.0), mat('#ffd0a1', 1.0), mat('#e99a8d', 1.0), mat('#ffe9b8', .95, 0, .15, 'suncloud')
    for x, y, z, r in [(-2.7, 0, -.15, 1.0), (-1.4, .35, .1, 1.35), (.1, -.15, .25, 1.65), (1.7, .3, .05, 1.35), (3.0, 0, -.2, .95), (.2, 1.0, -.1, 1.1), (-.9, -.9, -.2, .95)]:
        b.ico(warm, (x, y, z), r, sc=(1, 1, .72), sub=2)
    for v in b.bm.verts: v.co.z = max(v.co.z, -.5)
    b.bm.normal_update(); b.mats.extend([rose, glow])
    for f in b.bm.faces:
        if f.normal.z < -.5: f.material_index = 1
    for x, y, z, r, m in [(-1.7, .2, .65, .72, glow), (1.65, .22, .58, .66, glow), (-.2, .8, .78, .55, peach), (2.45, .12, .4, .46, peach)]:
        b.ico(m, (x, y, z), r, sc=(1, 1, .62), sub=1)
    return b.build(coll)

def build_tumbleweed(coll):
    b = Mesh('tumbleweed'); rnd = random.Random(53)
    tw1, tw2, tw3, leaf = mat('#b9884f', .95), mat('#8a6238', .95), mat('#d8ad6d', .92), mat('#9aa35a', .9)
    R = .78
    for ring in range(6):
        ax = Vector((math.cos(ring * 1.1), math.sin(ring * 1.1), .35 * math.cos(ring * 1.9))).normalized()
        u = ax.cross(Vector((0, 0, 1))).normalized() if abs(ax.z) < .9 else Vector((1, 0, 0))
        v = ax.cross(u)
        pts = []
        for i in range(11):
            a = 2 * math.pi * i / 11 + ring * .4; rr = R * rnd.uniform(.86, 1.0)
            pts.append(Vector((0, 0, .05)) + (u * math.cos(a) + v * math.sin(a)) * rr)
        for i in range(11):
            b.bar([tw1, tw2, tw3][(ring + i) % 3], pts[i], pts[(i + 1) % 11], .052 if i % 2 else .038, .045)
    for k in range(18):
        d = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))).normalized() * R * rnd.uniform(.45, .86)
        d2 = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))).normalized() * R * rnd.uniform(.5, .98)
        b.bar(tw1 if k % 2 else tw2, d, d2, .04, .035)
        if k % 4 == 0: b.pyramid(leaf, tuple(d * 1.02), .09, .2, sides=4, twist=k)
    return b.build(coll)

def build_sandcrate(coll):
    b = Mesh('sandcrate')
    sand, sand2, frame, iron = mat('#e0b56e', .9), mat('#c99558', .9), mat('#a85c39', .8), mat('#5c4a48', .6, .3)
    turq, gold, dark = mat('#35cfc9', .3, 0, .7, 'glyph'), mat('#ffc928', .45, .35), mat('#7a4a32', .8)
    b.box(sand, (0, 0, 0), (1.08, 1.08, 1.08), bevel=.08)
    for z in (-.52, .52):
        for s in (-1, 1):
            b.box(frame, (0, s * .53, z), (1.17, .12, .14), bevel=.03)
            b.box(frame, (s * .53, 0, z), (.12, 1.17, .14), bevel=.03)
    for x in (-.53, .53):
        for y in (-.53, .53): b.box(iron, (x, y, 0), (.14, .14, 1.17), bevel=.03)
    for s in (-1, 1):
        b.box(frame, (s * .565, 0, 0), (.035, .92, .2), bevel=.02)
        b.box(frame, (0, s * .565, 0), (.92, .035, .2), bevel=.02)
        b.box(dark, (0, s * .59, 0), (.5, .03, .5), rot=(0, 0, math.pi / 4), bevel=.015)
        b.box(turq, (0, s * .61, 0), (.3, .025, .3), rot=(0, 0, math.pi / 4), bevel=.015)
        b.ico(gold, (0, s * .63, 0), .1, sc=(1, .35, 1), sub=1)
        b.box(turq, (s * .59, 0, 0), (.03, .3, .3), rot=(math.pi / 4, 0, 0), bevel=.015)
    b.box(turq, (0, 0, .585), (.34, .34, .025), rot=(0, 0, math.pi / 4)); b.ico(gold, (0, 0, .61), .09, sc=(1, 1, .4), sub=1)
    for a, x, y in [(0, .38, .38), (1.5, -.4, .36), (3, -.36, -.4)]: b.ico(sand2, (x, y, .54), .22, sc=(1.1, 1, .3), sub=1)
    return b.build(coll)

def build_deserttower(coll):
    b = Mesh('deserttower')
    wood, dwood, plank, rope = mat('#a0613a', .9), mat('#6f4228', .92), mat('#c88f55', .88), mat('#e0c28a', .95)
    adobe, sand = mat('#c97745', .93), mat('#e9bd72', .93)
    canvas, canvas2 = mat('#fff0d0', .88), mat('#e2602f', .88)
    metal, lantern, gold, turq = mat('#4a4048', .6, .35), mat('#ffd66b', .35, 0, 1.3, 'lamp'), mat('#ffc928', .4, .4), mat('#35cfc9', .3, 0, .7, 'glyph')
    # sandstone footing
    b.box(adobe, (0, 0, .25), (3.2, 3.2, .5), bevel=.12); b.box(sand, (0, 0, .52), (2.6, 2.6, .18), bevel=.08)
    # splayed legs + cross braces
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.bar(wood, (sx * 1.15, sy * 1.15, .1), (sx * .85, sy * .85, 3.45), .22, .2)
            b.bar(dwood, (sx * 1.1, sy * 1.1, .45), (sx * .88, sy * .88, 1.7), .1, .12)
    for z in (.85, 1.75, 2.65):
        w = 2.18 - (z - .85) * .13
        for s in (-1, 1):
            b.bar(dwood, (-w, s * w, z), (w, s * w, z + .16), .12, .12)
            b.bar(dwood, (s * w, -w, z + .16), (s * w, w, z), .12, .12)
            b.bar(dwood, (-w, s * w, z), (-w * .15, s * w * .45, z + .9), .09, .1)
    # plank lookout deck
    b.box(dwood, (0, 0, 3.42), (3.1, 3.1, .22), bevel=.05)
    for k in range(7): b.box(plank if k % 2 == 0 else wood, (-1.22 + k * .41, 0, 3.56), (.36, 3.0, .09), bevel=.02)
    for s in (-1, 1):
        b.bar(dwood, (-1.42, s * 1.42, 4.25), (1.42, s * 1.42, 4.25), .11, .11)
        b.bar(dwood, (s * 1.42, -1.42, 4.25), (s * 1.42, 1.42, 4.25), .11, .11)
        for k in range(5):
            xx = -1.35 + k * .675
            b.box(wood, (xx, s * 1.4, 3.92), (.11, .11, .68), bevel=.02)
            b.box(wood, (s * 1.4, xx, 3.92), (.11, .11, .68), bevel=.02)
    # striped awning roof (pyramid + canvas sails)
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        b.bar(canvas if k % 2 == 0 else canvas2, (3.2 * math.cos(a), 3.2 * math.sin(a), 3.95), (0, 0, 5.55), .45 if False else 1.55, .13)
    b.cyl(dwood, (0, 0, 5.45), (0, 0, 6.1), .07, .04, sides=6)
    b.box(gold, (.35, 0, 5.95), (.72, .05, .4), bevel=.02)
    # ladder on the approach side
    for s in (-1, 1): b.bar(wood, (s * .32, -1.6, .1), (s * .32, -.98, 3.55), .08, .08)
    for k in range(6):
        t = (k + .5) / 6; y = -1.6 + .62 * t; z = .2 + 3.3 * t
        b.bar(plank, (-.34, y, z), (.34, y, z), .07, .07)
    # hanging lanterns and star sign
    for sx, sy in [(-1.25, -1.25), (1.25, -1.25), (0, 1.25)]:
        b.cyl(metal, (sx, sy, 4.3), (sx, sy, 3.95), .035, sides=5)
        b.box(metal, (sx, sy, 3.78), (.34, .34, .1), bevel=.02); b.box(lantern, (sx, sy, 3.6), (.26, .26, .28), bevel=.02)
    b.box(turq, (0, -1.48, 4.0), (.5, .07, .5), rot=(0, 0, math.pi / 4), bevel=.03)
    b.box(gold, (0, -1.52, 4.0), (.26, .05, .26), rot=(0, 0, math.pi / 4), bevel=.02)
    # water barrel + crate on the deck
    b.cyl(wood, (-.85, .55, 3.62), (-.85, .55, 4.18), .3, .3, sides=9); b.cyl(metal, (-.85, .55, 3.78), (-.85, .55, 3.87), .31, sides=9); b.cyl(metal, (-.85, .55, 4.02), (-.85, .55, 4.11), .31, sides=9)
    b.box(plank, (.78, .65, 3.86), (.55, .55, .55), rot=(0, .2, 0), bevel=.04)
    # drift of sand and dry brush at the base
    for x, y, r in [(1.25, -1.05, .55), (-1.15, 1.1, .5), (-1.2, -1.2, .38)]:
        b.ico(sand, (x, y, .2), r, sc=(1.3, 1, .42), sub=1)
        for k in range(4): b.pyramid(mat('#9aa35a', .9), (x + .1 * math.sin(k * 2), y, .25), .08, .34, sides=4, twist=k * 1.1)
    return b.build(coll)

def build_desertarch(coll):
    b = Mesh('desertarch'); rnd = random.Random(59)
    rock, rock2, rock3 = mat('#8c4a35', .95), mat('#6e382c', .95), mat('#59302a', .95)
    sand, sand2 = mat('#e9bd72', .95), mat('#d39a5a', .95)
    s1, s2, s3, s4 = mat('#d38a52', .94), mat('#c07045', .94), mat('#e3a460', .93), mat('#a85234', .94)
    dry, glow = mat('#9aa35a', .9), mat('#ffd27a', .5, 0, .2, 'suncloud')
    # floating mesa island with strata layers
    b.cyl(rock, (0, 0, -3.1), (0, 0, -.65), 3.6, 6.2, sides=13, twist=.15)
    b.cyl(rock2, (.3, .2, -4.8), (.2, .1, -3.1), 2.2, 3.6, sides=11, twist=.3)
    b.cyl(rock3, (-.2, .2, -6.0), (0, 0, -4.8), .7, 2.2, sides=9, twist=.2)
    b.cyl(sand2, (0, 0, -.7), (0, 0, -.35), 6.42, 6.5, sides=13, twist=.15)
    b.cyl(sand, (0, 0, -.35), (0, 0, 0), 6.2, 6.0, sides=13, twist=.15)
    for a, r, zz, rad in [(.5, 5.1, -1.9, .9), (2.3, 4.8, -1.7, .8), (4.1, 5.0, -2.1, 1.0), (5.4, 4.6, -1.6, .7)]:
        b.ico(rock2 if int(a * 10) % 2 else s4, (r * math.cos(a), r * math.sin(a), zz), rad, sc=(1.15, 1, .9), sub=1, rot=(0, 0, a))
    # secondary rock spires and boulders
    for x, y, w, d, h in [(-4.5, 1.6, 1.2, 1.2, 3.0), (4.4, 1.9, 1.0, 1.1, 2.4), (3.9, -2.6, .9, .9, 1.7)]:
        b.box(s2, (x, y, h * .5), (w * 1.2, d * 1.2, .7), bevel=.16); b.box(s1, (x + .1, y, h * .55 + .4), (w, d, h * .62), bevel=.2); b.box(s3, (x - .08, y, h * .9 + .5), (w * .72, d * .78, h * .32), bevel=.16)
    # great arch: two layered pillars + curved crown of sandstone blocks
    for sx in (-1, 1):
        for k, (w, d, h, m) in enumerate([(3.0, 2.6, 1.35, s2), (3.1, 2.65, .6, s4), (2.7, 2.4, 1.55, s1), (2.75, 2.45, .55, s3), (2.35, 2.15, 1.6, s2), (2.45, 2.2, .55, s4), (2.0, 1.95, 1.35, s1)]):
            z = .68 + sum([1.35, .6, 1.55, .55, 1.6, .55, 1.35][:k]) + h * .5
            b.box(m, (sx * 3.25 - sx * k * .045, 0, z), (w, d, h), rot=(0, 0, .02 * k * sx), bevel=.2)
    b.box(s1, (0, 0, 6.15), (8.4, 2.3, 1.2), bevel=.25)
    b.box(s2, (0, 0, 7.15), (7.1, 2.1, .95), bevel=.22)
    a0, a1, rx, rz, zc = math.pi, 0, 3.05, 2.75, 6.35
    for k in range(9):
        a = math.pi * (k + .5) / 9; x = rx * math.cos(a); z = zc + rz * math.sin(a)
        th = -math.atan2(rz * math.cos(a), -rx * math.sin(a))
        b.box([s3, s1, s2][k % 3], (x, 0, z), (1.42, 2.55, 1.34), rot=(0, th, 0), bevel=.22)
        b.box(s4 if k % 2 == 0 else s2, (x * .99, 0, z + .35), (1.5, 2.75, .28), rot=(0, th, 0), bevel=.12)
    # crown boulders and spires on top of the arch
    for x, z, rad in [(-1.8, 9.1, .9), (.2, 9.55, .8), (1.7, 9.0, .75)]:
        b.box(s2 if x < 0 else s3, (x, 0, z), (rad * 2.2, 2.0, rad * 1.2), rot=(0, .12 * (x / 2), 0), bevel=.18)
        b.box(s1, (x + .1, 0, z + rad * .7), (rad * 1.4, 1.6, rad * .8), bevel=.16)
    # glowing seams, sand drifts and desert scrub
    for x, y, z, w, d, r in [(2.7, -1.26, 2.6, .32, .1, .018), (-3.4, -1.5, 4.3, .26, .1, -.1), (.6, -1.26, 8.5, 1.9, .12, .02)]:
        b.box(glow, (x, y, z), (w, d, .22), rot=(0, r, 0), bevel=.05)
    for x, y, rad in [(-3.8, -2.9, .75), (1.5, 3.6, .65), (3.0, -3.0, .5)]:
        b.ico(dry, (x, y, .3), rad, sc=(1.2, 1, .5), sub=1)
    return b.build(coll)

# ================================================================ SNOWY SUMMIT ASSETS
FS, FS2, FICE, FICE2, FDEEP = '#f4f8fc', '#dceaf6', '#9fd6f2', '#c9edff', '#6fb8e6'

# ---------------------------------------------------------------- TALL SNOW-COVERED PINE (origin on the ground)
def build_snowpine(coll):
    b = Mesh('snowpine'); rnd = random.Random(67)
    trunk, bark = mat('#5d4a3f', .95), mat('#735c4d', .92)
    g = [mat('#285f48', .86), mat('#2f7254', .86), mat('#388462', .86), mat('#439673', .84), mat('#4fa57e', .84)]
    snow, snow2 = mat(FS, .9), mat(FS2, .9)
    b.cyl(trunk, (0, 0, 0), (.04, .03, 1.5), .21, .13, sides=7)
    for a in (.5, 2.6, 4.7): b.bar(trunk, (.02, .02, .25), (.42 * math.cos(a), .42 * math.sin(a), .02), .1, .08)
    for i, (z, r, h) in enumerate([(.95, 1.26, 1.42), (1.72, 1.04, 1.34), (2.47, .82, 1.26), (3.17, .6, 1.16), (3.82, .37, .98)]):
        b.pyramid(g[i], (0, 0, z), r, h, sides=7, twist=i * .55 + (i % 2) * .2, jit=.06, rnd=rnd)
        k = .4
        b.pyramid(snow if i % 2 else snow2, (0, 0, z + h * k - .03), r * (1 - k) * 1.06 + .035, h * (1 - k) + .08, sides=7, twist=i * .55 + (i % 2) * .2)
        for j in range(3):
            a = i * 1.3 + j * 2.1
            b.ico(snow, (.68 * r * math.cos(a), .68 * r * math.sin(a), z + h * .42 + .5), .17 * r + .05, sc=(1.2, 1.1, .6), sub=1)
    b.ico(snow, (0, 0, .09), .5, sc=(1, 1, .32), sub=1)
    for i in range(3):
        b.ico(bark, (.42 * math.cos(i * 2.1), .42 * math.sin(i * 2.1), .95 + i * .5), .09, sc=(1.2, .8, 1.3), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- SNOW-CAPPED FROST ROCK (origin on the ground)
def build_frostrock(coll):
    b = Mesh('frostrock')
    r1, r2, r3 = mat('#6b7b94', .95), mat('#52617c', .95), mat('#93a4bd', .92)
    snow, snow2 = mat(FS, .92), mat(FS2, .92); ice, ice2 = mat(FICE, .22), mat(FICE2, .18)
    for m, pos, rad, sc, rot in [(r1, (-.5, .1, .5), .68, (1.2, 1.0, .85), (.15, .25, .1)),
                                 (r2, (.55, -.15, .4), .56, (1.15, 1.1, .8), (.1, -.2, .4)),
                                 (r3, (.15, .5, .34), .44, (1.15, 1, .8), (.25, .1, .2)),
                                 (r2, (-.15, -.52, .24), .34, (1.1, 1, .72), (0, .3, .3))]:
        b.ico(m, pos, rad, sc=sc, sub=1, rot=rot)
    for pos, rad, sc, m in [((-.5, .1, .92), .38, (1.35, 1.08, .34), snow), ((.5, -.05, .72), .32, (1.25, 1.12, .3), snow2), ((.15, .5, .52), .24, (1.1, 1, .32), snow)]:
        b.ico(m, pos, rad, sc=sc, sub=1)
    for x, y, z, h in [(-.95, .45, .1, .85), (-.72, .63, .1, .5), (1.0, .42, .1, .7), (.82, -.55, .05, .52)]:
        b.cyl(ice, (x, y, z), (x + .05, y, z + h), .11, .085, sides=6); b.pyramid(ice2, (x + .05, y, z + h), .085, .26, sides=6, twist=.2)
    b.ico(snow2, (0, 0, .02), .95, sc=(1.25, 1.1, .2), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- FROZEN WATERFALL (origin at the top lip, ice falls down -Z)
def build_frozenwaterfall(coll):
    b = Mesh('frozenwaterfall'); rnd = random.Random(71)
    rock, rock2, rock3 = mat('#6b7b94', .95), mat('#53627d', .95), mat('#8b9cb5', .93)
    snow, snow2 = mat(FS, .92), mat(FS2, .92)
    ice, ice2, deep, white = mat(FICE, .2, 0, .08, 'icefall'), mat(FICE2, .16, 0, .15, 'icefall'), mat(FDEEP, .24, 0, .06, 'icefall'), mat('#eefaff', .3, 0, .2, 'icefall')
    # frozen cliff and surrounding rocks
    b.box(rock, (0, 1.15, -2.55), (4.7, 1.75, 5.1), bevel=.3)
    b.box(rock2, (-1.95, .5, -2.1), (1.35, 1.25, 4.2), rot=(.1, .08, .14), bevel=.2)
    b.box(rock3, (2.0, .55, -2.3), (1.25, 1.2, 4.6), rot=(-.08, .08, -.12), bevel=.2)
    b.ico(rock2, (0, .55, -5.2), 2.25, sc=(1.22, 1, .55), sub=1)
    b.ico(rock, (-1.75, .35, -4.35), 1.05, sc=(1, 1.1, 1.1), sub=1)
    b.ico(rock3, (1.82, .3, -4.15), .95, sc=(1, 1.05, 1.2), sub=1)
    # snowy lip and top basin
    b.box(rock3, (0, .65, .12), (5.0, 2.55, .44), bevel=.16)
    b.box(snow, (0, .7, .38), (4.85, 2.3, .2), bevel=.1)
    b.box(snow2, (0, 1.45, .4), (4.2, .9, .58), bevel=.2)
    b.ico(snow, (-1.7, 1.1, .68), .58, sc=(1.2, 1, .55), sub=1); b.ico(snow2, (1.65, .7, .64), .44, sc=(1.3, .9, .5), sub=1)
    b.box(ice2, (0, .2, .52), (3.05, 1.1, .12), bevel=.05)
    # faceted frozen cascade with icicle columns and glassy ridges
    for k in range(9):
        t = k / 8; z = -.15 - t * 4.75; y = -.05 - .3 * t - .45 * t * t; w = 2.95 + t * .4
        b.box(ice if k % 2 == 0 else deep, (0, y, z), (w, .2, .6), rot=(-.12 - .2 * t, 0, 0), bevel=.08)
        b.box(ice2, (-w * .26, y - .12, z + .02), (.55, .07, .5), rot=(-.12 - .2 * t, 0, 0), bevel=.04)
        b.box(white, (w * .22, y - .13, z - .01), (.38, .06, .46), rot=(-.12 - .2 * t, 0, 0), bevel=.04)
        for s, x in [(-1, -w * .42), (1, w * .42)]:
            a = (x, y + .04, z - .28); c = (x + rnd.uniform(-.12, .12), y - .02, z - .95 - rnd.uniform(0, .45))
            b.cyl(ice2 if k % 2 else white, c, (a[0], a[1], a[2] + .35), .025, .13 + rnd.uniform(0, .04), sides=6)
    b.box(ice2, (0, -.5, -.25), (3.2, .3, .3), bevel=.12)
    for s in (-1, 1):
        for j in range(3):
            x = s * (1.5 + j * .25); zt = -.45 - j * .25
            b.cyl(ice2, (x, -.35, zt - 1.1 - rnd.uniform(0, .5)), (x, -.35, zt + .25), .02, .12 + rnd.uniform(0, .05), sides=6)
    # frozen splash pool, snow drifts and ice shards
    b.ico(ice, (0, -1.25, -5.2), 2.0, sc=(1.35, 1.15, .34), sub=1)
    b.ico(ice2, (0, -1.35, -5.05), 1.25, sc=(1.15, 1, .4), sub=1)
    b.ico(snow, (-1.35, -1.75, -4.95), .78, sc=(1.2, .95, .55), sub=1); b.ico(snow2, (1.3, -1.72, -4.9), .7, sc=(1.15, .9, .55), sub=1)
    b.ico(snow, (.4, -1.9, -4.72), .55, sc=(1.15, 1, .55), sub=1)
    for x, y, z, h in [(-2.25, -1.1, -5.0, 1.3), (2.3, -1.25, -5.0, 1.0), (1.7, -2.0, -4.8, .7)]:
        b.cyl(ice, (x, y, z), (x + .1, y, z + h), .19, .14, sides=6); b.pyramid(ice2, (x + .1, y, z + h), .14, .4, sides=6, twist=.2)
    return b.build(coll)

# ---------------------------------------------------------------- FLOATING ICE PEAK MOUNTAIN (origin at snow base centre)
def build_icepeak(coll):
    b = Mesh('icepeak'); rnd = random.Random(73)
    rock, rock2, rock3 = mat('#4f5f7c', .95), mat('#667893', .95), mat('#3c4c69', .95)
    snow, snow2, snow3 = mat(FS, .9), mat(FS2, .9), mat('#c7dbee', .9)
    ice, ice2, deep = mat(FICE, .2, 0, .05, 'glacier'), mat(FICE2, .16, 0, .12, 'glacier'), mat(FDEEP, .24, 0, .04, 'glacier')
    pine, pine2, trunk = mat('#285f48', .86), mat('#388462', .86), mat('#5d4a3f', .95)
    # floating rock base with layered snow shoulder
    b.cyl(rock3, (0, 0, -5.9), (0, 0, -4.2), 1.9, 4.6, sides=12, twist=.15)
    b.cyl(rock, (0, 0, -4.2), (0, 0, -2.2), 4.7, 5.8, sides=12, twist=.25)
    b.cyl(rock2, (0, 0, -2.2), (0, 0, -.8), 5.9, 6.25, sides=12, twist=.1)
    b.cyl(snow2, (0, 0, -.8), (0, 0, -.35), 6.3, 6.35, sides=12, twist=.15)
    b.cyl(snow, (0, 0, -.35), (0, 0, 0), 6.25, 6.0, sides=12, twist=.15)
    for a, r, z0, z1, rad in [(.5, 3.6, -5.4, -3.6, .8), (2.6, 4.0, -4.8, -3.0, .9), (4.4, 3.5, -5.6, -3.8, .75), (5.7, 3.9, -4.6, -2.9, .85), (1.6, 2.7, -6.0, -4.6, .55)]:
        b.cyl(rock3 if rad > .8 else rock2, (r * math.cos(a), r * math.sin(a), z0), (r * math.cos(a), r * math.sin(a), z1), .08, rad, sides=7, twist=a)
    # helpers for snow-capped peaks
    def peak(m1, x, y, z0, R, H, sides=7, twist=.2, cap=.46):
        b.pyramid(m1, (x, y, z0), R, H * cap, sides=sides, twist=twist, jit=.08, rnd=rnd)
        b.pyramid(snow2 if int(R * 10) % 2 else snow3, (x, y, z0 + H * cap * .68), R * .62, H * (1 - cap * .68), sides=sides, twist=twist, jit=.06, rnd=rnd)
        b.pyramid(snow, (x + .1, y, z0 + H * (cap * .68 + (1 - cap * .68) * .72)), R * .3, H * (1 - cap * .68) * .32 + .4, sides=sides, twist=twist + .2)
    # main massif with several jagged ridges
    peak(rock2, -1.2, .3, -.1, 4.5, 11.4, 7, .15, .36)
    peak(rock, 2.7, .7, -.1, 3.2, 8.4, 6, .65, .42)
    peak(rock2, -3.8, -.1, -.1, 2.6, 6.5, 6, 1.1, .44)
    peak(rock, .9, -2.7, -.1, 2.3, 5.0, 6, .4, .4)
    peak(rock2, 2.2, 3.2, -.1, 2.4, 5.6, 6, .9, .44)
    peak(rock, -1.8, -3.2, -.1, 2.2, 4.4, 6, 1.4, .42)
    peak(rock3, -4.3, 2.6, -.1, 1.9, 4.0, 6, .3, .46)
    # glacier tongue carved down the front face
    for k in range(7):
        t = k / 6; z = 3.15 - t * 3.0; y = -.3 - t * 2.3 - .4 * t * t; w = .55 + t * 1.55
        b.box(ice if k % 2 == 0 else deep, (-.45 - t * .55, y, z), (w, .32, .62), rot=(.25 + t * .32, 0, .06), bevel=.1)
        b.box(ice2, (-.55 - t * .55, y - .16, z + .05), (w * .42, .08, .5), rot=(.25 + t * .32, 0, .06), bevel=.04)
        b.box(snow, (-.45 - t * .55 - w * .42, y, z), (.16, .28, .55), rot=(.25 + t * .32, 0, .06), bevel=.04)
    b.ico(ice, (-1.25, -3.15, .15), 1.5, sc=(1.25, 1, .42), sub=1); b.ico(ice2, (-1.2, -3.2, .3), .85, sc=(1.2, 1, .35), sub=1)
    for x, y, z, h in [(-2.8, -2.2, .2, 1.1), (-2.5, -2.5, .2, .65), (3.3, -1.9, .15, .8)]:
        b.cyl(ice, (x, y, z), (x + .08, y, z + h), .17, .12, sides=6); b.pyramid(ice2, (x + .08, y, z + h), .12, .36, sides=6, twist=.2)
    # snow ridges and little snow pines on the lower ledges
    for x, y, sc in [(-4.3, -1.7, 1.05), (-3.5, -2.7, .8), (4.1, 1.9, 1.1), (4.7, .6, .85), (1.8, 3.9, .95), (-.4, 4.5, .8)]:
        b.cyl(trunk, (x, y, .05), (x + .03, y, .85 * sc), .13 * sc, .09 * sc, sides=6)
        for i, (zz, r, h) in enumerate([(.5, .78, .9), (1.0, .6, .82), (1.45, .4, .72)]):
            b.pyramid(pine if i % 2 == 0 else pine2, (x, y, zz * sc), r * sc, h * sc, sides=6, twist=i * .5)
            b.pyramid(snow, (x, y, (zz + h * .42) * sc), r * .58 * sc, h * .62 * sc, sides=6, twist=i * .5)
        b.ico(snow2, (x, y, .08), .52 * sc, sc=(1, 1, .32), sub=1)
    for x, y, rad in [(-2.4, 3.1, .6), (2.4, -3.2, .65), (.1, -4.1, .55), (-4.8, .4, .5), (1.2, 4.3, .5)]:
        b.ico(snow2, (x, y, .22), rad, sc=(1.25, 1.05, .55), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- ALPINE SKI-LOOKOUT TOWER (origin on the ground)
def build_frosttower(coll):
    b = Mesh('frosttower')
    stone, stone2, stone3 = mat('#7a88a1', .95), mat('#95a3ba', .92), mat('#5e6c86', .95)
    wood, wood2, dwood = mat('#b98a63', .9), mat('#a37352', .9), mat('#6b4c3a', .92)
    snow, snow2, ice, ice2 = mat(FS, .9), mat(FS2, .9), mat(FICE, .22), mat(FICE2, .18)
    roof, roof2 = mat('#3d7fd6', .72), mat('#2c5fae', .75)
    glass, gold, lamp = mat('#ffe08a', .3, 0, .85, 'warmwindow'), mat('#ffc928', .45, .35), mat('#ffd66b', .35, 0, 1.2, 'lamp')
    # snowy stone footing
    b.cyl(stone3, (0, 0, 0), (0, 0, .55), 2.25, 2.1, sides=8, twist=.18)
    b.cyl(stone, (0, 0, .55), (0, 0, 1.05), 2.1, 1.98, sides=8, twist=.18)
    for k in range(8):
        a = .18 + k * math.pi / 4
        b.ico(snow, (2.02 * math.cos(a), 2.02 * math.sin(a), 1.02), .44, sc=(1.1, 1.1, .42), sub=1)
        b.ico(snow2, (2.1 * math.cos(a + .3), 2.1 * math.sin(a + .3), .22), .5, sc=(1.25, 1.05, .4), sub=1)
        b.bar(dwood, (1.72 * math.cos(a), 1.72 * math.sin(a), 1.05), (1.35 * math.cos(a), 1.35 * math.sin(a), 4.55), .18, .17)
    # timber tower body
    b.cyl(wood, (0, 0, 1.05), (0, 0, 4.45), 1.68, 1.3, sides=8, twist=.18)
    b.cyl(wood2, (0, 0, 1.7), (0, 0, 2.35), 1.6, 1.54, sides=8, twist=.18, cap=False)
    for z, r in [(2.5, 1.52), (3.55, 1.4), (4.45, 1.33)]: b.cyl(dwood, (0, 0, z), (0, 0, z + .2), r + .06, r + .04, sides=8, twist=.18)
    for k in range(4):
        a = 2 * math.pi * k / 4 + .5; x, y = 1.38 * math.cos(a), 1.38 * math.sin(a); rot = (0, 0, a + math.pi / 2)
        b.box(dwood, (x, y, 3.42), (.82, .18, 1.0), rot=rot, bevel=.04); b.box(glass, (x * 1.04, y * 1.04, 3.42), (.58, .08, .74), rot=rot, bevel=.03)
        b.box(dwood, (x * 1.06, y * 1.06, 3.42), (.09, .14, .78), rot=rot); b.box(dwood, (x * 1.06, y * 1.06, 3.42), (.62, .14, .09), rot=rot)
        b.box(snow, (x * 1.02, y * 1.02, 2.92), (.72, .26, .14), rot=rot, bevel=.05)
    # wraparound balcony with snow drifts and icicles
    b.cyl(dwood, (0, 0, 4.42), (0, 0, 4.65), 2.1, 2.04, sides=8, twist=.18)
    b.cyl(wood, (0, 0, 4.65), (0, 0, 4.88), 2.05, 1.92, sides=8, twist=.18)
    for k in range(8):
        a = .18 + k * math.pi / 4
        x, y = 1.98 * math.cos(a), 1.98 * math.sin(a)
        b.cyl(dwood, (x, y, 4.72), (x, y, 5.58), .065, sides=5)
        if k % 2 == 0: b.ico(snow2, (x * .92, y * .92, 4.83), .36, sc=(1.15, 1.05, .34), sub=1, rot=(0, 0, a))
        if k % 2 == 1: b.cyl(ice2, (x * .98, y * .98, 4.0), (x * .98, y * .98, 4.52), .025, .09, sides=6)
    b.cyl(dwood, (0, 0, 5.52), (0, 0, 5.68), 1.98, 1.95, sides=8, twist=.18, cap=False)
    # steep alpine roof buried in snow
    b.pyramid(roof, (0, 0, 4.86), 2.35, 2.8, sides=8, twist=.18)
    b.pyramid(snow2, (0, 0, 5.95), 1.62, 2.35, sides=8, twist=.18)
    b.pyramid(roof2, (0, 0, 7.62), .86, 1.45, sides=8, twist=.18)
    b.pyramid(snow, (0, 0, 7.95), .62, 1.28, sides=8, twist=.18)
    for k in range(6):
        a = k * math.pi / 3 + .3; r = 1.9
        b.ico(snow, (r * math.cos(a), r * math.sin(a), 5.22 + .1 * (k % 2)), .58, sc=(1.15, 1.05, .42), sub=1, rot=(0, 0, a))
    b.cyl(gold, (0, 0, 9.1), (0, 0, 9.85), .065, .025, sides=5); b.ico(gold, (0, 0, 9.9), .14, sub=1)
    b.box(roof, (.42, 0, 9.55), (.86, .05, .42), bevel=.02)
    # door, lanterns and skis leaning by the entrance
    b.box(dwood, (0, -1.58, 2.2), (.9, .18, 1.42), bevel=.05); b.box(wood2, (0, -1.68, 1.78), (.68, .1, 1.05), bevel=.03)
    b.cyl(gold, (.2, -1.76, 1.78), (.2, -1.82, 1.78), .06, sides=7)
    b.box(lamp, (.95, -1.5, 2.92), (.24, .24, .3), bevel=.02); b.box(dwood, (.95, -1.5, 3.12), (.32, .32, .1), bevel=.02)
    for s, c in [(-1, '#e5322d'), (1, '#3ee0ff')]:
        b.bar(mat(c, .5), (s * 1.42, -1.78, .58), (s * 1.28, -1.52, 3.35), .14, .045)
        b.box(snow, (s * 1.34, -1.62, 1.7), (.18, .09, .1))
    for x, y, rad in [(1.35, -1.05, .62), (-1.3, -1.15, .5), (1.1, 1.35, .56)]:
        b.ico(snow2, (x, y, .24), rad, sc=(1.25, 1.05, .48), sub=1)
    return b.build(coll)

# ================================================================ VOLCANO VALLEY ASSETS
# ---------------------------------------------------------------- CRAGGY VOLCANIC ROCK (origin on the ground)
def build_volcanorock(coll):
    b = Mesh('volcanorock'); rnd = random.Random(79)
    r1, r2, r3, r4 = mat('#3a2f45', .92), mat('#2a2238', .94), mat('#4b3a54', .9), mat('#1f1a2e', .86)
    lava, hot, yel = mat(LAVA, .45, 0, 1.4, 'lava'), mat('#ffb02e', .4, 0, 1.6, 'lavahot'), mat('#ffe36e', .4, 0, 1.5, 'lavayel')
    ash = mat('#5a4862', .92)
    for m, pos, rad, sc, rot in [(r1, (-.5, .1, .5), .7, (1.25, 1, .9), (.2, .3, .2)), (r2, (.55, -.1, .42), .6, (1.15, 1.1, .85), (.1, -.2, .5)),
                                 (r3, (.1, .5, .68), .5, (1.1, .9, .85), (.3, .1, .2)), (r4, (-.2, -.5, .32), .42, (1.2, 1, .7), (0, .3, .4))]:
        b.ico(m, pos, rad, sc=sc, sub=1, rot=rot)
    for x, y, z, w, h, d, rot in [(-.55, -.1, 1.0, .32, .95, .34, (.2, .35, .2)), (.45, .15, .95, .28, .8, .3, (-.15, -.25, .5)), (.05, -.45, .55, .26, .62, .26, (.3, 0, .1)), (.65, -.3, .35, .24, .5, .24, (0, .2, .6))]:
        b.box(r4 if x > 0 else r2, (x, y, z), (w, h, d), rot=rot, bevel=.07); b.box(r1, (x + .04, y, z + .1), (w * .55, h * .7, d * .6), rot=rot, bevel=.04)
    for x, y, z, w, d, rz in [(-.3, -.63, .52, .62, .06, .25), (.35, .28, .74, .08, .58, -.35), (.15, -.52, .82, .4, .05, -.4), (-.62, .25, .32, .05, .5, .2), (.52, .1, .52, .46, .06, .5)]:
        b.box(lava, (x, y, z), (w, .11, d), rot=(0, rz, .1), bevel=.02); b.box(hot, (x, y, z + .02), (w * .55, .08, d * .7), rot=(0, rz, .1), bevel=.015)
    for x, y, z, h in [(-.85, .42, .08, .55), (.88, -.45, .06, .45), (.2, .82, .05, .4)]:
        b.cyl(ash, (x, y, z), (x, y, z + h), .15, .11, sides=5)
        b.pyramid(hot, (x, y, z + h), .11, .26, sides=5, twist=.3)
    b.ico(hot, (.1, .22, 1.16), .09, sub=1); b.ico(lava, (-.34, -.02, 1.15), .07, sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- LAVA FALL (origin at the top lip, lava pours down -Z)
def build_lavafall(coll):
    b = Mesh('lavafall'); rnd = random.Random(83)
    rock, rock2, rock3 = mat('#382c46', .92), mat('#281f36', .94), mat('#4c3857', .9)
    obsid, frame = mat('#1b1629', .5, .3), mat('#6d5a88', .5, .35)
    lava, lava2, hot, yel = mat(LAVA, .45, 0, 1.5, 'lava'), mat('#ff7a24', .45, 0, 1.45, 'lava'), mat('#ffb02e', .4, 0, 1.7, 'lavahot'), mat('#ffe36e', .4, 0, 1.6, 'lavayel')
    smoke, smoke2, glow = mat('#453650', .98), mat('#5e4a68', .98), mat('#ff8a4c', .9, 0, .7, 'under')
    # jagged basalt cliff behind the cascade
    b.box(rock, (0, 1.15, -2.55), (4.7, 1.75, 5.1), bevel=.28)
    b.box(rock2, (-1.95, .5, -2.0), (1.4, 1.3, 4.3), rot=(.12, .1, .15), bevel=.22)
    b.box(rock3, (2.0, .55, -2.3), (1.3, 1.25, 4.7), rot=(-.08, .08, -.12), bevel=.2)
    for x, y, z, h, rot in [(-2.15, .1, -1.2, 1.8, (.1, .25, .1)), (2.2, .2, -1.5, 2.1, (-.1, -.2, .05)), (-1.7, 1.4, .0, 1.6, (.05, .15, .1)), (1.75, 1.4, .05, 1.4, (0, -.15, -.1))]:
        b.box(obsid, (x, y, z), (.55, .6, h), rot=rot, bevel=.12)
    b.ico(rock2, (0, .55, -5.2), 2.25, sc=(1.22, 1, .55), sub=1)
    # glowing top basin and lip
    b.box(rock3, (0, .65, .12), (5.0, 2.55, .44), bevel=.16)
    b.cyl(rock, (0, .4, .34), (0, .4, .52), 2.15, 2.0, sides=9, twist=.2)
    b.cyl(lava, (0, .4, .44), (0, .4, .56), 1.85, 1.75, sides=9, twist=.2)
    b.cyl(hot, (.1, .45, .55), (.1, .45, .62), 1.15, 1.1, sides=8, twist=.4)
    b.cyl(yel, (-.1, .3, .6), (-.1, .3, .65), .52, .48, sides=7, twist=.2)
    for k in range(8):
        a = k * math.pi / 4 + .2; x, y = 2.1 * math.cos(a), .4 + 1.15 * math.sin(a)
        b.ico(obsid if k % 2 else rock3, (x, y, .48), .42 + rnd.uniform(0, .12), sc=(1.1, 1, .86), sub=1, rot=(0, 0, a))
    # falling molten ribbon: layered glowing slabs and bright channels
    for k in range(9):
        t = k / 8; z = -.15 - t * 4.8; y = -.08 - .28 * t - .42 * t * t; w = 2.85 + t * .45
        b.box(lava if k % 2 == 0 else lava2, (0, y, z), (w, .25, .64), rot=(-.12 - .2 * t, 0, 0), bevel=.08)
        b.box(hot, (-w * .2, y - .14, z + .02), (.58, .08, .54), rot=(-.12 - .2 * t, 0, 0), bevel=.05)
        b.box(yel, (w * .18, y - .15, z - .01), (.32, .07, .5), rot=(-.12 - .2 * t, 0, 0), bevel=.04)
        b.box(hot, (w * .2, y - .14, z + .1 + rnd.uniform(-.1, .1)), (.26, .07, .34), rot=(-.12 - .2 * t, 0, 0), bevel=.04)
        for s in (-1, 1):
            w2 = .34 + rnd.uniform(0, .16); x = s * (w * .44 + rnd.uniform(-.08, .08))
            b.box(lava, (x, y, z - .34), (w2, .22, .95 + rnd.uniform(0, .5)), rot=(-.15 - .2 * t, 0, 0), bevel=.08)
    b.box(hot, (0, -.5, -.22), (3.2, .32, .28), bevel=.1)
    # bubbling lava pool and cooled obsidian crust at the bottom
    b.ico(lava, (0, -1.3, -5.15), 2.05, sc=(1.38, 1.15, .35), sub=1)
    b.ico(hot, (0, -1.4, -5.02), 1.3, sc=(1.2, 1, .34), sub=1)
    b.ico(yel, (.2, -1.5, -4.9), .62, sc=(1.2, 1, .36), sub=1)
    for x, y, z, w, d, rz in [(-1.1, -1.7, -4.94, 1.1, .5, .3), (1.0, -1.9, -4.9, .9, .42, -.4), (-.1, -2.15, -4.84, .8, .34, .8), (1.5, -1.25, -4.92, .7, .4, .2)]:
        b.box(obsid, (x, y, z), (w, d, .09), rot=(0, 0, rz), bevel=.03)
    for x, y, rad, sc in [(-1.6, -2.0, .5, (1.2, 1, .5)), (1.7, -2.0, .48, (1.15, 1, .5))]:
        b.ico(smoke, (x, y, rad * .2), rad, sc=sc, sub=1)
    b.ico(glow, (0, -1.4, -5.45), 1.6, sc=(1.3, 1.1, .2), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- FLOATING LAVA RIVER ISLAND (origin at basalt top centre)
def build_lavariver(coll):
    b = Mesh('lavariver'); rnd = random.Random(89)
    rock, rock2, rock3, rock4 = mat('#3a2c48', .93), mat('#2a2139', .94), mat('#1e1830', .9), mat('#51405e', .9)
    lava, hot, yel = mat(LAVA, .45, 0, 1.45, 'lava'), mat('#ffb02e', .4, 0, 1.65, 'lavahot'), mat('#ffe36e', .4, 0, 1.55, 'lavayel')
    obsid, ash, glowable = mat('#181327', .5, .28), mat('#66506f', .94), mat('#ff8a4c', .9, 0, .6, 'under')
    # floating basalt base with glowing underside
    b.cyl(rock3, (0, 0, -5.6), (0, 0, -4.3), 2.4, 4.1, sides=12, twist=.15)
    b.cyl(rock2, (0, 0, -4.3), (0, 0, -2.2), 4.2, 5.35, sides=12, twist=.25)
    b.cyl(rock, (0, 0, -2.2), (0, 0, -.75), 5.45, 5.85, sides=12, twist=.1)
    b.cyl(rock4, (0, 0, -.75), (0, 0, -.25), 5.9, 5.95, sides=12, twist=.15)
    b.cyl(rock, (0, 0, -.25), (0, 0, 0), 5.85, 5.6, sides=12, twist=.15)
    b.ico(glowable, (0, 0, -5.35), 2.2, sc=(1.15, 1.1, .36), sub=1)
    for a in (.4, 2.2, 4.0, 5.3):
        r = 4.2
        b.ico(rock3 if int(a * 10) % 2 else obsid, (r * math.cos(a), r * math.sin(a), -2.0), .95, sc=(1.15, 1, 1.25), sub=1, rot=(0, 0, a))
    # winding river: dark bank, lava channel, hot core and yellow heart
    def rib(y):
        return 1.55 * math.sin(y * .85 + .4) + .35 * math.sin(y * 1.9)
    for k in range(22):
        y = -4.9 + k * .46; x = rib(y)
        b.cyl(rock4, (x, y, .03), (x, y, .09), 1.42, 1.42, sides=9, twist=.2)
        b.cyl(lava, (x, y, .08), (x, y, .16), 1.12, 1.12, sides=9, twist=.2)
    for k in range(22):
        y = -4.9 + k * .46; x = rib(y)
        b.cyl(hot, (x + .08 * math.sin(k * 1.3), y, .15), (x + .08 * math.sin(k * 1.3), y, .21), .62, .62, sides=8, twist=.4)
    for k in range(12):
        y = -4.4 + k * .8; x = rib(y) + .22 * math.sin(k * 1.7)
        b.cyl(yel, (x, y, .2), (x, y, .25), .28 + .06 * math.sin(k), .26, sides=7, twist=.3)
    # crust plates floating on the stream
    for k in range(8):
        y = -4.2 + k * 1.15; x = rib(y) + (rnd.uniform(-.35, .35))
        b.box(obsid, (x, y, .28), (.55 + rnd.random() * .25, .42 + rnd.random() * .2, .09), rot=(0, 0, rnd.uniform(0, 3)), bevel=.04)
    # basalt banks, glowing seams, shards and fire crystals
    for k in range(22):
        y = -5.0 + k * .46; x = rib(y)
        for s in (-1, 1):
            if rnd.random() < .55:
                bx, by = x + s * (1.6 + rnd.random() * .45), y + rnd.uniform(-.2, .2)
                b.ico(rock3 if k % 2 else rock2, (bx, by, .26), .38 + rnd.random() * .24, sc=(1.15, 1.05, .8), sub=1, rot=(0, 0, k * .7))
    for x, y, w, d, rz in [(-2.8, 2.6, 1.7, .16, .5), (-3.1, -.4, 1.3, .14, -.35), (2.9, -2.0, 1.5, .16, .4), (3.2, 2.8, 1.1, .14, -.5), (1.4, 4.3, 1.3, .15, .15), (-1.2, -4.2, 1.4, .15, .25)]:
        b.box(lava, (x, y, .08), (w, .5, d + .05), rot=(0, 0, rz), bevel=.03); b.box(hot, (x, y, .1), (w * .55, .24, d + .08), rot=(0, 0, rz), bevel=.02)
    for x, y, z, h in [(-3.5, .9, .05, 1.3), (-3.25, 1.2, .05, .8), (3.4, -.7, .05, 1.0), (3.15, -1.0, .05, .65), (1.8, 3.6, .05, .9), (-2.1, -3.2, .05, .8)]:
        b.cyl(obsid if h > 1 else rock4, (x, y, z), (x + .06, y, z + h), .16, .11, sides=6); b.pyramid(hot, (x + .06, y, z + h), .1, .26, sides=5, twist=.2)
    for x, y, rad in [(2.3, 3.6, .45), (-2.4, -3.9, .5), (3.8, 2.0, .4), (-3.8, -2.2, .46)]:
        b.ico(ash, (x, y, .15), rad, sc=(1.15, 1, .5), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- COLOSSAL FLOATING VOLCANO (origin at base centre)
def build_volcano(coll):
    b = Mesh('volcano'); rnd = random.Random(97)
    rock, rock2, rock3, rock4 = mat('#392c3f', .94), mat('#2c2334', .94), mat('#463444', .92), mat('#211a2c', .9)
    obsid, ash, ash2 = mat('#1a1428', .52, .28), mat('#4a3a54', .96), mat('#63506d', .96)
    lava, hot, yel = mat(LAVA, .45, 0, 1.5, 'lava'), mat('#ffb02e', .4, 0, 1.7, 'lavahot'), mat('#ffe36e', .4, 0, 1.6, 'lavayel')
    glow = mat('#ff8a4c', .9, 0, .8, 'under')
    # floating base with molten underside
    b.cyl(rock4, (0, 0, -6.2), (0, 0, -4.6), 3.3, 5.4, sides=13, twist=.15)
    b.cyl(rock3, (0, 0, -4.6), (0, 0, -2.2), 5.5, 6.9, sides=13, twist=.25)
    b.cyl(rock2, (0, 0, -2.2), (0, 0, -.75), 7.0, 7.35, sides=13, twist=.1)
    b.cyl(rock, (0, 0, -.75), (0, 0, 0), 7.4, 7.2, sides=13, twist=.15)
    b.ico(glow, (0, 0, -6.0), 2.6, sc=(1.2, 1.15, .3), sub=1)
    for a, r, z, rad in [(.4, 5.2, -3.4, 1.0), (2.1, 5.6, -2.9, .9), (3.7, 5.1, -3.8, 1.1), (5.2, 5.4, -3.1, .95), (1.2, 4.6, -5.2, .75)]:
        b.ico(rock4 if rad > .85 else rock3, (r * math.cos(a), r * math.sin(a), z), rad, sc=(1.15, 1, 1.25), sub=1, rot=(0, 0, a))
    # glowing cracks ringing the base
    for k in range(11):
        a = k * 2 * math.pi / 11 + .15; r1, r2 = 6.2, 4.6
        b.box(lava, ((r1 + r2) / 2 * math.cos(a) - .2, (r1 + r2) / 2 * math.sin(a), .05), (1.6, .2, .09), rot=(0, 0, a + 1.2), bevel=.03)
        b.box(hot, ((r1 + r2) / 2 * math.cos(a) - .1, (r1 + r2) / 2 * math.sin(a) - .08, .07), (.9, .12, .06), rot=(0, 0, a + 1.2), bevel=.02)
    # cone body stacked from faceted layers
    cone = [(0, 0, 0, 5.7, 5.35, rock), (0, 0, 1.85, 5.35, 4.45, rock3), (.1, .05, 4.05, 4.45, 3.55, rock2), (-.08, .1, 5.75, 3.55, 2.85, rock4),
            (.05, -.05, 7.35, 2.85, 2.25, rock3), (-.05, .05, 8.75, 2.25, 1.72, rock2), (0, 0, 9.95, 1.72, 1.35, rock)]
    for i, (x, y, z0, r1, r2, m) in enumerate(cone):
        b.cyl(m, (x, y, z0), (x, y, z0 + (1.85 if i < 5 else 1.25)), r1, r2, sides=9, twist=i * .3)
        for k in range(3):
            a = i * 1.3 + k * 2.1
            rr = (r1 + r2) / 2; zc = z0 + .7
            b.box(rock4 if (i + k) % 2 == 0 else rock3, (x + rr * math.cos(a), y + rr * math.sin(a), zc), (rr * .8, rr * .45, 1.05), rot=(.28, 0, a + math.pi / 2), bevel=.12)
    # jagged shoulder spires
    for a, r, z0, rad, h in [(.35, 5.2, .25, .65, 2.6), (1.7, 5.5, .2, .55, 2.1), (3.1, 5.1, .25, .7, 2.9), (4.4, 5.3, .2, .55, 2.0), (5.5, 5.0, .25, .6, 2.4)]:
        x, y = r * math.cos(a), r * math.sin(a)
        b.box(obsid, (x, y, z0 + h * .45), (rad * 1.5, rad * 1.25, h), rot=(.15 * math.sin(a), .12 * math.cos(a), a), bevel=.14)
        b.box(rock3, (x * 1.02, y * 1.02, z0 + h * .82), (rad, rad * .85, h * .42), rot=(.1 * math.sin(a), .1 * math.cos(a), a + .2), bevel=.1)
    # crater rim and molten lake
    b.cyl(rock4, (0, 0, 10.0), (0, 0, 11.25), 1.72, 1.5, sides=10, twist=.2)
    for k in range(9):
        a = k * 2 * math.pi / 9 + .2
        b.box(obsid if k % 2 else rock2, (1.48 * math.cos(a), 1.48 * math.sin(a), 11.35 + .12 * math.sin(k * 2)), (.72, .62, .62), rot=(0, .15 * math.sin(k), a + .5), bevel=.13)
    b.cyl(lava, (0, 0, 11.3), (0, 0, 11.42), 1.28, 1.2, sides=10, twist=.3)
    b.cyl(hot, (.12, .05, 11.4), (.12, .05, 11.52), .82, .78, sides=9, twist=.5)
    b.cyl(yel, (-.1, .02, 11.5), (-.1, .02, 11.6), .4, .36, sides=8, twist=.2)
    for a, r, y, z, rad in [(.4, .7, 11.62, 0, .26), (2.2, .45, 11.58, 0, .2), (4.1, .55, 11.6, 0, .22)]:
        b.ico(hot if rad > .22 else yel, (r * math.cos(a), r * math.sin(a), z), rad, sc=(1, 1, .6), sub=1)
    # lava streams pouring down the front and sides
    for a0, w0, ln in [(-math.pi / 2 - .62, .85, .93), (-math.pi / 2 + .05, 1.05, 1.0), (-math.pi / 2 + .7, .8, .9), (2.4, .72, .86), (.45, .68, .84)]:
        for k in range(9):
            t = k / 8; r = 1.42 + t * 4.15; z = 11.25 - t * 10.3; x, y = r * math.cos(a0 + .12 * t * math.sin(k * 1.3)), r * math.sin(a0 + .12 * t * math.sin(k * 1.3))
            w = w0 + t * .6; tilt = -.5 - .14 * t
            b.box(lava, (x, y, z), (.26, w, .98), rot=(0, tilt, a0), bevel=.07)
            b.box(hot, (x * 1.035, y * 1.035, z), (.14, w * .52, .86), rot=(0, tilt, a0), bevel=.04)
            if k % 2 == 0: b.box(yel, (x * 1.06, y * 1.06, z + .06), (.08, w * .22, .5), rot=(0, tilt, a0), bevel=.03)
    # molten pool and crust slabs at the front foot
    b.ico(lava, (0, -5.5, .16), 2.25, sc=(1.55, 1.05, .16), sub=1)
    b.ico(hot, (.15, -5.6, .22), 1.35, sc=(1.4, 1, .14), sub=1); b.ico(yel, (.25, -5.75, .26), .66, sc=(1.2, 1, .14), sub=1)
    for x, y, w, d, rz in [(-1.2, -5.4, 1.1, .6, .3), (1.15, -5.8, .9, .5, -.4), (-.1, -6.1, .8, .44, .1), (1.8, -5.0, .65, .42, .5)]:
        b.box(obsid, (x, y, .29), (w, d, .08), rot=(0, 0, rz), bevel=.03)
    # cooling ash chunks rising from the crater
    for x, y, z, rad, sc, m in [(-.35, .1, 13.2, .95, (1.1, 1, .75), ash), (.55, -.1, 14.25, .8, (1.1, 1, .72), ash2), (-.1, .3, 15.35, .62, (1.1, 1, .7), ash), (.25, .05, 16.2, .42, (1.1, 1, .7), ash2)]:
        b.ico(m, (x, y, z), rad, sc=sc, sub=1, rot=(0, 0, z))
    b.ico(glow, (0, .05, 12.45), .9, sc=(1.15, 1, .6), sub=1)
    for k in range(6):
        a = k * 1.1; b.ico(hot if k % 2 else lava, (1.0 * math.cos(a), 1.0 * math.sin(a), 11.9 + (k % 3) * .45), .13 + .03 * (k % 2), sub=1)
    return b.build(coll)

# ---------------------------------------------------------------- OBSIDIAN MAGMA TOWER (origin on the ground)
def build_magmatower(coll):
    b = Mesh('magmatower')
    rock, rock2, rock3, obsid = mat('#352a44', .9), mat('#281f36', .92), mat('#463657', .88), mat('#181327', .5, .3)
    frame, iron, cloth = mat('#6d5a88', .5, .35), mat('#2b2438', .6, .4), mat('#ff5a1f', .78)
    lava, hot, yel = mat(LAVA, .45, 0, 1.45, 'lava'), mat('#ffb02e', .4, 0, 1.65, 'lavahot'), mat('#ffe36e', .4, 0, 1.55, 'lavayel')
    glow = mat('#ff9a58', .4, 0, .9, 'under')
    # stepped plinth
    b.cyl(rock2, (0, 0, 0), (0, 0, .35), 1.6, 1.45, sides=8, twist=.2)
    b.cyl(rock, (0, 0, .35), (0, 0, .7), 1.45, 1.3, sides=8, twist=.2)
    b.cyl(frame, (0, 0, .66), (0, 0, .78), 1.34, 1.3, sides=8, twist=.2, cap=False)
    # tapering obsidian spire built from stacked faceted blocks
    for i, (z, w, h, m) in enumerate([(.75, 2.35, 1.55, rock), (2.15, 1.95, 1.6, rock3), (3.6, 1.55, 1.55, rock), (5.0, 1.15, 1.35, rock2), (6.2, .8, .85, rock3)]):
        b.box(m, (0, 0, z + h * .5), (w, w, h), rot=(0, 0, i * .06), bevel=.15)
        b.box(obsid, (0, 0, z + .12), (w * 1.07, w * 1.07, .2), bevel=.06)
    # four corner buttresses with glowing channels
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.bar(obsid, (sx * 1.18, sy * 1.18, .7), (sx * .5, sy * .5, 5.7), .22, .2)
            b.box(rock3, (sx * 1.18, sy * 1.18, .62), (.42, .42, .4), bevel=.07)
    for s in (-1, 1):
        b.bar(lava, (0, s * .99, 1.0), (0, s * .56, 5.45), .075, .11)
        b.bar(hot, (0, s * 1.0, 1.7), (0, s * .7, 4.65), .035, .06)
    # glowing front rune mask (front = Blender -Y = game +Z)
    b.box(obsid, (0, -.99, 3.45), (1.25, .16, .95), bevel=.1)
    for s in (-1, 1):
        b.box(hot, (s * .3, -1.09, 3.58), (.42, .06, .12), rot=(0, -s * .3, 0), bevel=.02)
        b.box(yel, (s * .3, -1.125, 3.58), (.2, .04, .06), rot=(0, -s * .3, 0))
    b.box(lava, (0, -1.09, 3.2), (.52, .07, .15), bevel=.02); b.box(obsid, (0, -1.14, 3.2), (.2, .05, .16))
    b.box(lava, (0, -.96, 2.05), (.32, .1, .72), rot=(0, math.pi / 4, 0), bevel=.03); b.box(hot, (0, -1.02, 2.05), (.15, .08, .34), rot=(0, math.pi / 4, 0), bevel=.02)
    # floating obsidian shards around the crown
    for k in range(5):
        a = 2 * math.pi * k / 5 + .3; x, y = 1.55 * math.cos(a), 1.55 * math.sin(a)
        b.box(obsid, (x, y, 6.9 + .28 * math.sin(k * 1.7)), (.34, .3, 1.15 + .25 * (k % 2)), rot=(.25 * math.sin(a), .25 * math.cos(a), a), bevel=.1)
        b.box(lava, (x * .96, y * .96, 6.9 + .28 * math.sin(k * 1.7)), (.13, .12, .7), rot=(.25 * math.sin(a), .25 * math.cos(a), a), bevel=.04)
    # crown brazier with layered low-poly flame
    b.cyl(obsid, (0, 0, 6.8), (0, 0, 7.2), .55, .95, sides=8)
    b.cyl(frame, (0, 0, 7.1), (0, 0, 7.3), 1.03, .95, sides=8)
    b.ico(hot, (0, 0, 7.3), .72, sc=(1, 1, .28), sub=1)
    for a in (.3, 2.3, 4.1): b.ico(obsid, (.56 * math.cos(a), .56 * math.sin(a), 7.3), .2, sub=1)
    b.pyramid(lava, (0, 0, 7.25), .82, 1.55, sides=5, twist=.2)
    b.pyramid(hot, (0, 0, 7.25), .62, 1.38, sides=5, twist=.85)
    b.pyramid(yel, (.04, .02, 7.32), .38, 1.0, sides=5, twist=.3)
    for a, r in [(.6, 1.0), (2.8, .8), (4.6, .9)]: b.ico(hot, (r * math.cos(a), r * math.sin(a), 8.9 + .2 * math.sin(a * 3)), .12, sub=1)
    # hanging fire banners and side torches
    for s in (-1, 1):
        b.box(cloth, (s * 1.25, 0, 4.6), (.08, .58, 1.55), rot=(0, .06 * s, 0), bevel=.03)
        b.box(yel, (s * 1.3, 0, 4.82), (.05, .26, .26), rot=(0, 0, math.pi / 4))
        b.bar(iron, (s * 1.05, -.75, 3.6), (s * 1.5, -.9, 4.25), .07, .07)
        b.cyl(iron, (s * 1.5, -.9, 4.1), (s * 1.5, -.9, 4.42), .2, .26, sides=7)
        b.pyramid(hot, (s * 1.5, -.9, 4.4), .22, .46, sides=5, twist=.3)
    # cracked rubble and glowing pool at the base
    b.ico(lava, (0, -1.75, .08), .9, sc=(1.15, .6, .09), sub=1); b.ico(hot, (0, -1.85, .13), .45, sc=(1.2, .6, .08), sub=1)
    for x, y, rad in [(1.35, -1.0, .45), (-1.3, -1.1, .4), (1.1, 1.2, .46), (-1.15, 1.15, .38)]:
        b.ico(rock2 if rad > .42 else obsid, (x, y, .24), rad, sc=(1.2, 1, .75), sub=1, rot=(0, 0, x * 2))
    return b.build(coll)

# ================================================================ FUN DETAILS (Stage 8)
def build_bird(coll):
    b = Mesh('bird')
    white, grey, tip, beak, eye, foot = mat('#f7fbff', .85), mat('#c6d6e8', .85), mat('#2c334a', .7), mat('#ffb02e', .55), mat('#1b1d26', .5), mat('#ff8a1f', .6)
    b.ico(white, (0, .02, 0), .22, sc=(.9, 1.55, .82), sub=1)
    b.ico(grey, (0, .12, -.06), .17, sc=(1.0, 1.2, .7), sub=1)
    b.ico(white, (0, -.3, .12), .145, sub=2)
    b.cyl(beak, (0, -.4, .11), (0, -.64, .085), .065, .012, sides=5)
    for s in (-1, 1):
        b.ico(eye, (s * .09, -.385, .165), .028, sub=1)
        b.box(white, (s * .47, .03, .17), (.78, .38, .065), rot=(0, -s * .34, s * .06), bevel=.03)
        b.box(grey, (s * .34, -.03, .14), (.46, .44, .05), rot=(0, -s * .24, s * .04), bevel=.02)
        b.box(tip, (s * .83, .09, .3), (.3, .3, .055), rot=(0, -s * .48, s * .08), bevel=.025)
        b.box(grey, (s * .62, .06, .23), (.22, .25, .055), rot=(0, -s * .38, s * .05), bevel=.02)
        b.cyl(foot, (s * .07, .02, -.16), (s * .08, -.11, -.23), .02, sides=4)
    b.box(white, (0, .42, .04), (.38, .28, .06), rot=(-.25, 0, 0), bevel=.02)
    b.box(tip, (0, .55, .09), (.28, .12, .05), rot=(-.3, 0, 0), bevel=.015)
    return b.build(coll)

def build_billboard(coll):
    b = Mesh('billboard')
    wood, dwood, cream, red, dark = mat('#a86b3d', .9), mat('#6f4429', .92), mat('#fff1d0', .82), mat('#e5322d', .7), mat('#232a3d', .7)
    yellow, gold, iron, white, beak = mat('#ffd23e', .6), mat('#ffc928', .5, .25), mat('#4a4048', .6, .3), mat('#f7fbff', .85), mat('#ffb02e', .55)
    for s in (-1, 1):
        b.box(dwood, (s * 1.35, 0, 1.15), (.22, .22, 2.3), bevel=.03)
        b.box(iron, (s * 1.35, 0, .12), (.55, .55, .24), bevel=.06)
        b.bar(wood, (s * 1.48, .22, .4), (s * 1.48, .22, 2.0), .12, .12)
    b.box(dwood, (0, 0, 2.5), (3.75, .24, 1.85), bevel=.07)
    b.box(wood, (0, 0, 2.5), (3.9, .18, .16), bevel=.04)
    for z in (1.62, 3.38): b.box(wood, (0, 0, z), (3.9, .26, .22), bevel=.05)
    b.box(cream, (0, -.135, 2.5), (3.36, .07, 1.48), bevel=.04)
    # painted warning triangle with exclamation mark
    b.prism(yellow, [(-.64, -.42), (.64, -.42), (0, .46)], -.24, -.155, axis='y')
    b.box(dark, (0, -.255, 2.42), (.15, .05, .44), bevel=.03)
    b.box(dark, (0, -.255, 2.22), (.17, .05, .13), bevel=.03)
    # little red cart pictogram on the left and a star on the right
    b.box(red, (-1.02, -.2, 2.42), (.44, .06, .26), rot=(0, .12, 0), bevel=.03)
    b.box(dark, (-1.02, -.2, 2.23), (.5, .07, .07), rot=(0, .12, 0), bevel=.02)
    for x in (-1.17, -.9): b.cyl(dark, (x, -.21, 2.09), (x, -.27, 2.09), .085, sides=7)
    b.box(gold, (1.1, -.2, 2.62), (.36, .06, .36), rot=(0, 0, math.pi / 4), bevel=.04)
    b.box(gold, (.98, -.2, 2.85), (.24, .06, .24), rot=(0, 0, math.pi / 4), bevel=.03)
    # a silly seagull perched on top of the board
    b.ico(white, (.9, 0, 3.58), .22, sc=(1.0, 1.2, .9), sub=1); b.ico(white, (.9, -.17, 3.72), .14, sub=1)
    b.cyl(beak, (.9, -.26, 3.72), (.9, -.44, 3.69), .055, .012, sides=5)
    for s in (-1, 1):
        b.ico(dark, (.9 + s * .085, -.25, 3.76), .026, sub=1)
        b.box(mat('#c6d6e8', .85), (.9 + s * .28, .02, 3.55), (.34, .22, .06), rot=(0, -s * .35, 0), bevel=.02)
    b.box(mat('#2c334a', .7), (1.2, .08, 3.62), (.14, .16, .05), rot=(0, -.42, 0))
    # glow lamps above the board corners
    for s in (-1, 1):
        b.cyl(iron, (s * 1.35, 0, 3.5), (s * 1.35, 0, 3.78), .06, sides=5)
        b.box(gold, (s * 1.35, 0, 3.86), (.3, .3, .06), bevel=.02); b.box(mat('#ffd66b', .35, 0, 1.2, 'lamp'), (s * 1.35, 0, 3.72), (.22, .22, .24), bevel=.02)
    return b.build(coll)

def build_duck(coll):
    b = Mesh('duck')
    yellow, yellow2, orange, dark, white = mat('#ffd23e', .62), mat('#f2b400', .66), mat('#ff8a1f', .55), mat('#1b1d26', .5), mat('#fff6d6', .6)
    b.ico(yellow, (0, .04, .38), .36, sc=(1.25, .95, .9), sub=2)
    b.ico(yellow2, (0, .1, .3), .3, sc=(1.2, .95, .7), sub=1)
    b.ico(yellow, (0, .38, .54), .2, sc=(.9, 1.1, .75), sub=1, rot=(.5, 0, 0))
    b.cyl(yellow, (0, -.14, .5), (0, -.27, .72), .17, .15, sides=9)
    b.ico(yellow, (0, -.29, .78), .24, sub=2)
    b.box(orange, (0, -.52, .75), (.19, .2, .08), bevel=.03); b.box(orange, (0, -.53, .7), (.15, .16, .045), bevel=.02)
    for s in (-1, 1):
        b.ico(dark, (s * .11, -.47, .84), .038, sub=1); b.ico(white, (s * .095, -.5, .855), .014, sub=1)
        b.ico(yellow2, (s * .33, .06, .4), .2, sc=(.32, .9, .68), sub=1, rot=(0, 0, s * .15))
    return b.build(coll)

# ---------------------------------------------------------------- orchestration
ASSETS = [('cart', build_cart), ('wheel', build_wheel), ('character', build_character), ('ramp', build_ramp), ('crate', build_crate),
          ('cart_gold', build_cart_gold), ('cart_racing', build_cart_racing), ('cart_wood', build_cart_wood), ('cart_neon', build_cart_neon),
          ('cart_heavy', build_cart_heavy), ('cart_future', build_cart_future), ('hair_spiky', build_hair_spiky), ('hair_long', build_hair_long),
          ('hair_mohawk', build_hair_mohawk), ('hair_bun', build_hair_bun), ('hat_cap', build_hat_cap), ('hat_crown', build_hat_crown),
          ('hat_party', build_hat_party), ('hat_propeller', build_hat_propeller), ('hat_beanie', build_hat_beanie), ('acc_shades', build_acc_shades),
          ('acc_pack', build_acc_pack), ('acc_scarf', build_acc_scarf), ('wheel_sport', build_wheel_sport), ('wheel_chunky', build_wheel_chunky),
          ('wheel_star', build_wheel_star),
          ('barrier', build_barrier), ('barrel', build_barrel), ('coin', build_coin), ('flag', build_flag),
          ('finish', build_finish), ('tree', build_tree), ('island', build_island), ('cloud', build_cloud),
          ('snowman', build_snowman), ('snowball', build_snowball), ('icecube', build_icecube),
          ('pine', build_pine), ('snowisland', build_snowisland),
          ('embercrate', build_embercrate), ('lavaboulder', build_lavaboulder), ('embertree', build_embertree),
          ('magmaisland', build_magmaisland), ('firetotem', build_firetotem), ('smokecloud', build_smokecloud),
          ('bigtree', build_bigtree), ('rock', build_rock), ('grass', build_grass), ('bridgepost', build_bridgepost),
          ('tunnel', build_tunnel), ('boostpad', build_boostpad), ('cone', build_cone), ('sign', build_sign),
          ('tower', build_tower), ('rampwood', build_rampwood),
          ('pinegreen', build_pinegreen), ('castle', build_castle), ('waterfall', build_waterfall),
          ('cactus', build_cactus), ('desertrock', build_desertrock), ('desertisland', build_desertisland), ('mesaruins', build_mesaruins),
          ('sandcloud', build_sandcloud), ('tumbleweed', build_tumbleweed), ('sandcrate', build_sandcrate), ('deserttower', build_deserttower), ('desertarch', build_desertarch),
          ('snowpine', build_snowpine), ('frostrock', build_frostrock), ('frozenwaterfall', build_frozenwaterfall), ('icepeak', build_icepeak), ('frosttower', build_frosttower),
          ('volcanorock', build_volcanorock), ('lavafall', build_lavafall), ('lavariver', build_lavariver), ('volcano', build_volcano), ('magmatower', build_magmatower),
          ('bird', build_bird), ('billboard', build_billboard), ('duck', build_duck)]

def _select_tree(ob):
    ob.select_set(True)
    for c in ob.children: _select_tree(c)

def export_glb(ob, path):
    for o in bpy.context.view_layer.objects: o.select_set(False)
    _select_tree(ob)
    bpy.context.view_layer.objects.active = ob
    kw = dict(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_cameras=False, export_lights=False)
    if ob.animation_data or any(c.animation_data for c in ob.children_recursive):
        kw.update(export_animations=True, export_animation_mode='NLA_TRACKS', export_nla_strips=True, export_force_sampling=True, export_frame_range=False)
    bpy.ops.export_scene.gltf(**kw)

def write_models_js(out_dir, names):
    data = {n: base64.b64encode(open(os.path.join(out_dir, n + '.glb'), 'rb').read()).decode() for n in names}
    with open(os.path.join(out_dir, 'models.js'), 'w') as f:
        f.write('window.CC_MODELS=' + json.dumps(data, separators=(',', ':')) + ';\n')

def clear_old(coll_name='CartChaos_Models'):
    c = bpy.data.collections.get(coll_name)
    if c:
        for o in list(c.objects): bpy.data.objects.remove(o, do_unlink=True)
    else:
        c = bpy.data.collections.new(coll_name)
        bpy.context.scene.collection.children.link(c)
    for m in [m for m in bpy.data.materials if m.name.startswith('cc#')]: bpy.data.materials.remove(m)
    for me in [me for me in bpy.data.meshes if me.users == 0]: bpy.data.meshes.remove(me)
    return c

# showcase positions (x, y, z) so a human can look at everything in the viewport
LAYOUT = {'cart': (0, 0, 0), 'wheel': (3.5, 0, .2), 'character': (0, 0, 0), 'ramp': (9.5, 0, 0), 'crate': (-4, 5, .6), 'barrier': (-6.5, 5, .5),
          'barrel': (-2, 5, .7), 'coin': (1, 5, .6), 'flag': (3.5, 5, 0), 'finish': (0, 15, 0), 'tree': (6, 6, 0),
          'island': (-12, 0, 0), 'cloud': (-12, 8, 4),
          'snowman': (12, 5, 0), 'snowball': (9.5, 5, .8), 'icecube': (7, 5, .6), 'pine': (15, 6, 0), 'snowisland': (-12, 18, 0),
          'embercrate': (7, 9, .6), 'lavaboulder': (9.5, 9, .8), 'firetotem': (12, 9, 0), 'embertree': (15, 9, 0),
          'magmaisland': (-12, 28, 0), 'smokecloud': (-12, 36, 4),
          'bigtree': (18, 12, 0), 'rock': (21, 9, 0), 'grass': (5, 9, 0), 'bridgepost': (8, 12, 0),
          'tunnel': (-4, 24, 0), 'boostpad': (4, 20, 0), 'cone': (6, 15, 0), 'sign': (21, 15, 0),
          'tower': (-22, 12, 0), 'rampwood': (0, 38, 0)}

def build_all(out_dir=None, showcase=False, coll_name='CartChaos_Models', only=None):
    coll = clear_old(coll_name)
    made = {}
    for name, fn in ASSETS:
        if only and name not in only: continue
        ob = fn(coll)
        ob.name = 'CC_' + name
        made[name] = ob
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)
            export_glb(ob, os.path.join(out_dir, name + '.glb'))
    if out_dir: write_models_js(out_dir, list(made))
    if showcase:
        for name, ob in made.items(): ob.location = LAYOUT.get(name, (0, 0, 0))
    return made

if __name__ == '__main__':
    pass
