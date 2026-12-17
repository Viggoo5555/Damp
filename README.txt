Cart Chaos

Play: python -m http.server, then open http://localhost:8000   (models.js must sit next to index.html)
Levels: 1. Sky Run   2. Frosty Peaks   3. Magma Rush (each level unlocks when you finish the one before)
Every level has nine sections: start, downhill, slalom, big jump, narrow bridge, obstacles, speed run, final challenge and finish.

Steering and physics:
- Speed-dependent steering curve: full authority at low speed, about 40% at top speed, smooth nonlinear falloff.
- Progressive steering: the wheel angle builds while A/D is held and returns smoothly to centre on release.
- Yaw-rate tracking assist and roll levelling with a dead zone; violent impacts bypass the assist, so extreme crashes can still flip the cart.
- Four-wheel raycast suspension with stiffer springs and dampers, anti-roll bars, low centre of mass and controlled body lean.
- Garage upgrades: Speed (+8% top speed per level), Handling (+10% steering response per level), Stability (+14% roll assist per level).

Controls: WASD or arrows drive, Space jumps, Shift boosts, R restarts, Esc or P pauses. Gamepad: RT go, LT brake, left stick steer, A jump, X boost, Start pause, Back restart. Menus work with mouse, keyboard or gamepad. Keys can be rebound in Settings.

Interface:
- Main menu with animated 3D cart showcase, logo, Play, Garage, Levels, Settings and coin balance.
- Gameplay HUD: circular speedometer, coin counter with pickup pop, progress bar with checkpoint markers and finish, timer and best time, boost meter, speed overlay, checkpoint toast, pause button and level-complete screen with stars, time, best, coins and Next/Retry/Levels.
- Garage: drag the 3D cart to rotate it (double-click resets), Style tab for cart paint and rider outfits, Upgrades tab with stat bars and next-level preview on hover.
- Level select: visual cards with in-game preview images (img/sky.jpg, img/frost.jpg, img/magma.jpg), difficulty dots, best time, cleared badge, lock state and Play.
- Settings: music and SFX volume, graphics quality (Low/Medium/High: pixel ratio, shadows, weather), camera sensitivity, steering sensitivity, camera shake, camera distance and key bindings. All options and progress save in localStorage.

Test: node test.mjs && node ui.mjs
Autopilot playtest (optional): needs playwright, three@0.160.0 and @dimforge/rapier3d-compat@0.12.0 installed under playtest/node_modules, then:
  node playtest/browser_test.cjs . out playtest/scen_bot.cjs
  The bot drives all three levels through the real physics and reports finish time, coins and deaths.

Models: all 3D models come from Blender. Rebuild them with
  blender --background --python blender/make_models.py
which runs blender/cc_models.py and writes every .glb plus models.js next to index.html.
