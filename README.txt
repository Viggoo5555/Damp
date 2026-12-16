Cart Chaos

Play: python -m http.server, then open http://localhost:8000   (models.js must sit next to index.html)
Test: node test.mjs
Models: all 3D models come from Blender. Rebuild them with
  blender --background --python blender/make_models.py
which runs blender/cc_models.py and writes every .glb plus models.js next to index.html.
