# Hoone analysis (observed 2026-12-04, v1.8.48, headless Chromium, software GL)

Method: opened hoone.net, used the Random tab, pressed Play, drove with W / Space, screenshotted. Mechanics (exact jump height, boost values) were NOT measured; software rendering ran at a few fps. Treat numbers as unknown.

## Maps
- **Procedural, seeded.** Each map has a numeric seed (e.g. `666889972` in the menu, `4036104030` in game), a "New map" button, a difficulty dropdown ("Normal") and a bookmark. Same seed gives the same map for everyone, which is what makes daily maps and leaderboards work.
- **Open world, not a circuit.** The menu minimap is a whole island with a start flag and a route. In game the HUD shows `721 m` and "Drive to start", then a yellow arrow with the distance to the next target ("710 m"). The player can drive anywhere on the terrain.
- **A road ribbon exists but is optional.** A dirt road leads toward the target; grass, hills and slopes are all drivable. The fast line leaves the road.
- **Cliffs and water.** Real cliffs with a lake below. Driving off a cliff edge is a fall, not a wall. Terrain is low-poly flat-shaded with soft haze.
- **Start.** Two checkered flags on poles beside the road and a checkered strip on the road. No overhead banner.
- **Props:** barrels, signs, billboards, a crane/ship in the distance, mushrooms and flowers, low-poly trees. Biomes vary by seed (desert with a plane and cacti, snow, green coast).

## HUD and controls
- Top-left: seed + `M` (map), ghost picker ("No ghost"). Top-centre: "Online" player list (Tab). Big white timer. Pause (Esc) top-right. Bottom-centre: speed number with a segmented meter (boost/charge dots). Bottom-left: chat (needs account).
- Keys: W/A/S/D drive, Space jump, Shift drift, Esc pause, G restart, C camera.
- Menu: Daily / Random / Room tabs, Play, Garage, Boxes (cosmetic loot), per-map Leaderboard, Quests (0/3), Ranks (Stone, Bronze, Silver, Gold, Diamond, Master, Hoon by last-30-days points).

## What to take for our maps
1. Route maps with a **start**, a chain of **gates**, and a **finish**; a visible **waypoint arrow + metres** to the next gate, plus a minimap.
2. **Easy road** (slow, safe, grippy) vs **cut-across line** (grass, hills, ramps, jump gaps) for fast times; gates wide enough that shortcuts are legal.
3. **Cliffs/chasms/water** as hazards with quick respawn at the last gate.
4. **Seeded generation**: a seed fully determines the map, so daily challenge = one seed per day, and ghosts/leaderboards key on the seed.
5. Biome variety from the seed (Golden Hour, Sunny Coast, Snow Peaks, Desert).
6. Match their start line: poles + flags + checker strip, nothing overhead.
