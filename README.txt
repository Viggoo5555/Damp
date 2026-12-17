Cart Chaos

Play: python -m http.server, then open http://localhost:8000   (models.js must sit next to index.html)

Worlds (each unlocks when you finish the one before):
1. Green Highlands  2. Desert Rush  3. Snowy Summit  4. Volcano Valley
Four worlds, 36 sections total. Every level has start, downhill, slalom, big jump, narrow bridge, obstacles, speed run, final challenge and finish.
Star times: Green Highlands 3 stars 0:50, 2 stars 1:02 | Desert Rush 0:56, 1:10 | Snowy Summit 0:58, 1:12 | Volcano Valley 1:02, 1:18.

Progression and records:
- Coins are collected in levels and paid for finishing, quick times, first clears, clean runs and daily challenges. The balance saves between sessions.
- Three stars per level from your finish time. Required times are shown on every level card and in the start banner.
- Achievements page with twelve awards (First Finish, Speed Demon, Coin Collector, Perfect Run, Explorer and more).
- Three rotating daily challenges, a stats page with best time, most coins, top speed, distance and crashes, and a full save in localStorage (coins, owned cosmetics, look, times, stars, achievements, daily progress, settings).

Garage:
- Eight cart designs (Classic, Blue, Gold, Racing, Wooden, Neon, Industrial, Futuristic), outfits, trousers, shoes, hair styles and colours, funny hats, accessories, wheel colours, wheel designs, wheel materials and six cosmetic trails.
- Cosmetics and trails are visual only. Three coin upgrades (Speed, Handling, Stability) are the only gameplay purchases.
- Hover a card to preview it on the 3D cart, drag to rotate, double-click to reset. Purchases save automatically.

Worlds and details:
- Green Highlands: pines, floating islands, waterfall gardens, distant castles and wooden bridges.
- Desert Rush: cacti, desert rocks, mesas and ruins, a desert arch, sand dust, tumbleweeds and sunset towers.
- Snowy Summit: snow pines, ice peaks, frozen waterfalls, snow weather and icy bridges.
- Volcano Valley: dark volcanic rocks, lava falls and rivers, glowing cracks, ash and volcanoes.
- The rider is a rigged Blender character with idle, air, crash and finish animations; hair, hats and accessories follow the head and torso.
- Every cart has its own horn (classic, fanfare, zoom, creak, synth, airhorn, warp). Wheels squeak, the cart rattles, surfaces change the sound, pickups play a coin chime, boosting has an ignition whoosh, and each world has its own music.
- Boost adds extra sparks and a stronger screen effect.
- Harmless random events: a flock of birds, funny billboards, a hidden coin trail, a rubber duck near the finish and a hidden secret speed line on one bend in every world (awards Explorer).
- Crashes show a short camera kick, a crash animation and a smooth restart wipe.

Controls: WASD or arrows drive, Space jumps, Shift boosts, H honks the horn, R restarts, Esc or P pauses. Gamepad: RT go, LT brake, left stick steer, A jump, X boost, Y horn, Start pause, Back restart. Menus work with mouse, keyboard or gamepad. Keys can be rebound in Settings.

Interface:
- Main menu with animated 3D cart showcase, logo, Play, Garage, Levels, Settings, Challenges, Awards, Stats and coin balance.
- Gameplay HUD: speedometer, coin counter, progress bar with checkpoints, timer, best time, boost meter, speed effect, toasts and pause.
- Finish screen: stars, time, best time, coins, world progress, rewards (including any daily bonus), confetti and Play Again / Next Level / Main Menu buttons.
- Level select cards show preview images (img/sky.jpg, img/desert.jpg, img/frost.jpg, img/magma.jpg), difficulty, best time, earned stars, star times, coin count, cleared badge and lock state.
- Settings: music and SFX volume, graphics quality, camera sensitivity, steering sensitivity, camera shake, camera distance and key bindings.

Test: node test.mjs && node ui.mjs

Models: all 3D models come from Blender. Rebuild them with
  blender --background --python blender/make_models.py
which runs blender/cc_models.py and writes every .glb plus models.js next to index.html.
