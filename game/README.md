# Deccan Heat

An original open-world action and driving game set in the real street map of Greater Hyderabad. It runs in the browser (WebGL 2) with no build step. The story, characters, vehicles, art, audio and music are original; nothing is taken from any other game.

## Play

Open `index.html` in a recent browser, or serve the folder (`python3 -m http.server`) and open it from a phone on the same network.

| Key | Action | Key | Action |
|---|---|---|---|
| W A S D / arrows | move, drive | F | enter or leave a vehicle |
| Mouse | look, left fire, right aim | E | start a mission, use a shop |
| Shift | sprint | Space | jump, handbrake |
| 1-5, wheel, Q, Tab | weapons | R | reload; change radio in a car |
| M | city map | T | take passengers (auto, hatch, sedan) |
| H, V | horn, camera | P / Esc, Enter | pause, skip a line |

Touch screens get a stick and buttons.

## What is in it

- 10 story missions, 3 street races, passenger fares, 22 landmark collectibles, 4 homes, weapon shops, respray garages, food stalls
- 10 vehicle types, traffic that keeps left and follows the real road graph, pedestrians, 5 levels of police heat
- Day and night, rain, minimap, turn-by-turn route line, searchable full-city map, autosave

## Graphics

`js/looks.js` holds the look: procedural physically based materials (facades, shopfronts, asphalt, plaster grime), light from the sky, leaf-card trees, ambient occlusion, bloom and film grading. Within about 250 m of the player it also builds real balconies, sunshades, air-conditioners, awnings, water tanks, kerbs, poles and wires. Facades are plausible designs, not photographs or surveys of the real buildings.

Settings > Graphics quality: 0 is plain, 1 adds bloom and near detail, 2 adds ambient occlusion, sharper shadows and a wider detail radius. The game lowers resolution, then quality, if the frame rate stays low.

## The map

`map/` is compiled from the Overture Maps 2026-12-16.0 release (OpenStreetMap, Microsoft and Google Open Buildings data among its sources) for longitude 78.18-78.72, latitude 17.17-17.66, which contains the whole Outer Ring Road.

| | |
|---|---|
| Buildings | 1,591,339 of 1,776,208 source footprints |
| Road pieces | 535,157 |
| Metro stations | 62 |

What is real: road geometry, one-way rules, bridges and levels, building positions, sizes and angles, lakes, parks, metro and rail lines, runways, area and road names, hospital and police station positions.

What is approximate:

- **Building heights.** Only about 0.1% of footprints carry a height or floor count. The rest are estimated from footprint size and district.
- **Footprints** become rectangles of the same area. Those overlapping a road are shrunk (267,376) or dropped (56,055); very small sheds are left out.
- **Terrain is flat**, apart from Golconda hill. Bridge heights come from OSM level tags, not surveys. Road widths come from the road class.
- **Landmarks** are simplified hand-made models at their real coordinates. Shops, signs, homes and story places are fictional.

### Rebuild

```
pip install pyarrow shapely numpy
python tools/fetch_map.py raw        # about 270 MB
python tools/build_map.py raw map    # about 1 minute, 4 cores
```

### Tile format

`t_<x>_<z>.js` calls `DHMAP(name, base64(gzip(bytes)))`. Little endian: 5 u32 counts (edges, vertices, bridge heights, buildings, name bytes), 64 u32 edge counts and 64 u32 building counts per 512 m chunk, then the columns in the order read by `World.tile()` in `js/world.js`. Units are 0.1 m; world origin is Charminar, +x east, +z south.

## Code

`core` helpers, `looks` materials and rendering, `world` streaming and spatial queries, `landmarks`, `actors` vehicles and people, `city` traffic, crowds and police, `game` player, camera and loop, `sound`, `missions`, `ui`.

## Licences

Map data © OpenStreetMap contributors, available under the Open Database License; see https://docs.overturemaps.org/attribution/ for all Overture sources. The compiled files in `map/` are a derivative database under the ODbL. `vendor/three.iife.js` is three.js (MIT).
