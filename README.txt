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
- Main menu with animated 3D cart showcase, logo, Play, Garage, Levels, Settings, Challenges, Awards, Stats, Leaderboard, Editor and coin balance.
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

Level editor:
- Open Editor from the main menu. Build tracks in a 3D editing view with a free camera: drag on the scene to orbit, use the mouse wheel to move forward or back, WASD moves sideways and forward/back, Q/E moves down/up and Shift moves faster. A mouse click selects an object.
- Object palette: straight track, curved track, bridge, ramp, platform, checkpoint, finish line, coin, barrel, barrier, crate, cone, moving barrier, boost pad, tree, rock and decoration. Track pieces snap end to end on the placement grid.
- Click to select. Move, rotate and scale with the on-screen controls, nudge keys or the properties panel. Scale and rotation apply in Test Level to tracks, ramps, platforms, boost pads, moving barriers, coins, barriers, crates, cones, rolling barrels, trees and rocks. Checkpoints and the finish gate are fixed-size track markers; their rotation and scale show in the editor view only. A barrel's rotation sets its rolling speed. Duplicate (Ctrl+D), delete (Del), undo and redo (Ctrl+Z / Ctrl+Y), grid snap toggle. These keys are ignored while typing in a field.
- Save custom levels locally with a name, load, rename and delete saved levels. Levels must have a start, a finish and a valid route before saving.
- Test Level launches real CART CHAOS gameplay on the edited track. Pause and choose Back to Editor, or finish and press Back to Editor, to return with the draft intact.
- Level data is versioned plain JSON (id, name, theme, grid, objects with kind, position, rotation and scale) so online sharing can be added later.
- The editor never changes campaign levels, campaign records or campaign ghosts.

Ghost racing:
- Every completed campaign run records pose, rotation and speed samples at 10 Hz against the race timer, interpolated smoothly during playback. Up to 3600 samples (six minutes) are kept per run.
- Saved ghosts: personal best and previous attempt for each campaign world. Custom editor levels do not store ghosts.
- Pick No ghost, Personal best or Previous attempt on the Levels card before starting a race. The choice is saved.
- The ghost is a translucent cyan copy of the cart and rider with no physics body, so it never collides with the player or obstacles. A HUD chip shows AHEAD or BEHIND with the live time gap, and the Levels cards show ghost times.

Cinematic crash replay:
- Gameplay poses are recorded into a short ring buffer at 30 Hz using the real physics body. Replays play that recorded motion, so the replay shows the actual crash and the physics body stays where it was.
- Only meaningful crashes trigger a replay (hazard impacts above the threshold, flips and big falls). Tiny bumps are ignored, and a cool-down stops the same crash from triggering repeatedly.
- Camera picks itself from the crash: side view for barriers and ramps, wide cinematic for barrels and falls, elevated for flips and moving barriers, close-up for crates and cones. Replay speed eases into slow motion around the impact.
- Cinematic letterbox bars, a crash replay badge, camera name, slow-motion tag, progress bar and a clear Skip button. Skip with the button, Space, Esc or Enter. Letterboxed HUD is dimmed while replaying.
- Flips and falls return to the track after the replay (or immediately on skip); other crashes resume from the frozen pose. A short ramp returns the camera smoothly to gameplay, and the race timer and physics pause during playback.

Online leaderboard:
- Uses the existing DampGames.dk Firebase project (damp-2406a), loading the site's own vendor Firebase SDK (/vendor/firebase/firebase-app.js, firebase-auth.js, firebase-firestore.js) with a same-version gstatic 10.14.1 fallback. No second Firebase project and no new auth system.
- Players are identified by the existing Damp account login (Email/Password accounts from the Damp site). The player name comes from the people/{uid} document, then localStorage damp-name, then the email prefix, trimmed to 24 characters. Guests can view every board but cannot post; the finish screen tells them to sign in on DampGames.dk.
- Firestore data: cartchaos_times/{levelId}/scores/{uid} = { name, ms, at }, where levelId is one of sky, desert, frost or magma. Reads are public; each signed-in owner writes only their own row with a server timestamp.
- Leaderboard screen (main menu button): Global tab merges the top times from all four worlds and shows player name, rank, completed world and time. Per-world tabs rank times from that world only. Tabs, refresh button, loading spinner, error and retry states, empty states, and signed-in / guest / offline status are shown.
- Top three rows use gold, silver and bronze styling. The player's own row is highlighted with a YOU badge and pinned under the list when the player is outside the loaded top 40. The side panel shows each world's personal best, previous best, improvement, and whether the best is posted online.
- Finishing a campaign level validates the run, updates your local record (best, previous best, improvement), then posts your best known local time for that world (the new run if it is a new best) when signed in. Only a faster time replaces an existing Firestore row; duplicate and slower submissions are skipped on the client and rejected by the rules. Writes are queued, so background syncing and finish submission cannot overwrite each other. The finish screen shows the posting result.
- Firestore security rules live in firestore.rules (the full DampGames.dk rules with the Cart Chaos block added, existing rules unchanged). The rules allow reads only for the four campaign worlds, require the signed-in owner and matching uid document, validate name (1 to 24 characters), integer milliseconds (10000 to 1800000), only the name/ms/at fields, and request.time as the timestamp. Create is refused if a row already exists, updates must be strictly faster, and deletes are always refused.
- To go live, the DampGames.dk owner must add the Cart Chaos block from firestore.rules to the damp-2406a project (Firebase console or firebase deploy --only firestore:rules). The included firestore.rules is a full snapshot of the DampGames.dk rules as inspected plus the cartChaosLevel / cartChaosScore functions and the cartchaos_times match block. If the live rules have changed since that snapshot, merge only that block into the current live rules rather than replacing them. Until the block is published the game shows real loading and error states and does not fake any data. Campaign times under 10 seconds or over 30 minutes stay local only.
- Security limit: the rules enforce format, range, owner, faster-only updates, server timestamps and no deletes, but DampGames.dk is a static site with no server or Cloud Functions, so a signed-in client can still forge any time inside the allowed range. The rules stop invalid, duplicate and slower results and protect all other data; they cannot prove that a run was actually driven without a server-side replay verifier.

Test: node test.mjs && node ui.mjs

Models: all 3D models come from Blender. Rebuild them with
  blender --background --python blender/make_models.py
which runs blender/cc_models.py and writes every .glb plus models.js next to index.html.
