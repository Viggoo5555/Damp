# Run: blender --background --python blender/make_models.py
# Builds every game asset from cc_models.py, writes <name>.glb and models.js next to index.html.
import bpy, os, sys
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import cc_models
out = os.path.abspath(os.path.join(here, '..'))
if '--out' in sys.argv: out = sys.argv[sys.argv.index('--out') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
cc_models.build_all(out)
print('CartChaos models written to', out)
