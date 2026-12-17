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
- Every cart has its own horn (classic, fanfare, zoom, creak, synth, airhorn, warp). Wheels squeak, the cart rattles, surfaces change the sound, pickups play a coin chime, a boost pad plays an ignition whoosh, and each world has its own music.
- Boost pads give a burst of speed and add extra sparks and a stronger screen effect.
- Harmless random events: a flock of birds, funny billboards, a hidden coin trail, a rubber duck near the finish and a hidden secret speed line on one bend in every world (awards Explorer).
- Crashes show a short camera kick, a crash animation and a smooth restart wipe.

Controls: WASD or arrows drive, Space jumps, H honks the horn, R restarts, Esc or P pauses. Boost pads give a burst of speed. F3 toggles the developer performance overlay. Gamepad: RT go, LT brake, left stick steer, A jump, Y horn, Start pause, Back restart. Menus work with mouse, keyboard or gamepad. Keys can be rebound in Settings.

Interface:
- Main menu with animated 3D cart showcase, logo, Play, Garage, Levels, Settings, Challenges, Awards, Stats and coin balance.
- Gameplay HUD: speedometer, coin counter, progress bar with checkpoints, timer, best time, boost meter, speed effect, toasts and pause.
- Finish screen: stars, time, best time, coins, world progress, rewards (any daily bonus is added into the shown total and listed on its own line so the total matches the coins paid), confetti and Play Again / Next Level / Main Menu buttons. Escape, pause and the horn are ignored while this screen is open.
- Level select cards show preview images (img/sky.jpg, img/desert.jpg, img/frost.jpg, img/magma.jpg), difficulty, best time, earned stars, star times, coin count, cleared badge and lock state.
- Settings: music and SFX volume, graphics presets Low, Medium, High and Ultra, camera sensitivity, steering sensitivity, camera shake, camera distance and key bindings.

Performance and graphics:
- F3 toggles a developer-only performance overlay: FPS, frame time in ms, draw calls, triangles rendered, visible and culled objects, LOD counts, active/total physics bodies, loaded level sections and the current graphics preset.
- Graphics presets control render resolution, shadow quality (off, 1024, 2048 or 4096 shadow map), view distance and fog, LOD distances, particle density, decoration and grass density, and the section look-ahead buffer:
  Low: short view, no shadows, sparse grass, small props and particles.
  Medium: balanced view, 1024 shadows, reduced grass, decorations and particles.
  High: full view, 2048 shadows, full grass, decorations and particles.
  Ultra: farthest view, 4096 shadows, extra particles (a larger preallocated particle buffer), and longer LOD and streaming buffers. Grass and decorations stay at full density, the same as High.
- Frustum culling uses cached group bounding spheres for scenery props plus Three.js mesh culling, and recalculates bounds when models finish loading. Moving obstacles stay full detail and are drawn whenever they are in view; gameplay props use per-group frustum culling with a generous margin.
- Distance culling uses separate limits for grass, small decorations, rocks, trees, background props and large structures, with hysteresis to stop flicker. Moving obstacles have no distance limit. Gameplay objects such as coins, boost pads, barriers, crates, cones, moving barriers, rolling hazards and signs are never distance culled or LOD swapped.
- Level streaming splits each level into 9 sections and keeps the current section, upcoming sections and one recent section loaded. Scenery in far sections is hidden. Dynamic and kinematic rigid bodies in distant sections are disabled and re-enabled when the player approaches; road colliders, coins, checkpoints and progress are always kept.
- Scenery uses three LOD tiers: the full Blender model close up, a single merged mid-distance mesh simplified by vertex clustering (fewer triangles and colors preserved), and a very low-poly far silhouette or billboard-style proxy. The cart, rider and all gameplay obstacles always use full detail.
- Repeated prop kinds (trees, rocks, clouds, islands, coins, bridge posts, flags, signs, barriers and more) render with InstancedMesh, one batch per model primitive per kind, keeping original materials so glowing lamps, boost pads and coins stay bright. Scenery batches compact by section, LOD and frustum; coins and hazards stay rendered in view. Soft scenery such as trees, clouds and islands never casts shadows, including single-instance fallback props.
- Geometry and materials are shared through caches (materials by colour, box geometry by size, one rope cylinder, shared LOD materials). Level-only geometry, materials and the sky texture are disposed when a level is rebuilt; shared model assets stay cached. Trails, weather and ash reuse fixed particle buffers, so no objects are created per frame.
- Physics: decorative scenery has no physics bodies. Obstacles use simple box, cylinder and convex colliders, the road uses trimesh colliders, and static colliders never move or update. Distant dynamic and kinematic bodies and their colliders are disabled while inactive, and kinematic motion updates are skipped for disabled movers and rolling hazards. A full Green Highlands autopilot run finished with all nine sections streamed and no enabled body with a disabled collider.

Test: node test.mjs && node ui.mjs

Models: all 3D models come from Blender. Rebuild them with
  blender --background --python blender/make_models.py
which runs blender/cc_models.py and writes every .glb plus models.js next to index.html.
