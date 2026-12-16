Cart Chaos, Stage 8

Play: python -m http.server, then open http://localhost:8000   (models.js must sit next to index.html)
Levels: 1. Sky Run   2. Frosty Peaks (unlocks when you finish Sky Run)
Test: node test.mjs && node ui.mjs
Autopilot playtest (optional): needs playwright, three@0.160.0 and @dimforge/rapier3d-compat@0.12.0 installed in a
  folder next to playtest/ (see playtest/browser_test.cjs), then: node browser_test.cjs .. out scen_bot.cjs
  The bot drives both levels through the real physics and reports finish time, coins and deaths.
Models: all 3D models come from Blender. Rebuild them with
  blender --background --python blender/make_models.py
which runs blender/cc_models.py and writes every .glb plus models.js next to index.html.
