# The baked room: Blender scripts (plan phase 2)

Scripts that take the live 3D room (Next.js + React Three Fiber) into Blender, rebuild it at
exact size with real materials and light, and render it. The plan is
`docs/head-and-shoulders-plan.md`, section 3.2 ("Realism: the baked room").

Where we are: **phase 2 is in the site, not yet live**. The look-dev was approved (gate D2,
2026-12-08), the lightmaps are baked (bake v5, `local-assets/room/blender/bake/v5/`, step 5), packed
into one flat folder for every tier (`local-assets/room/blender/bake/out/site/`, step 6), checked
in the browser (step 7), and copied into the site by `sync-site.mjs` (`public/room/bake/`, the
runtime in `src/components/room/bake/`). The owner approved the baked room in the site, with the
High colour grade in place of the film look, on 2026-12-09. Going live waits for the owner's push.

Everything is rebuilt by script, with no hand edits in Blender. Delete `room.blend` and run the
steps again to get the same scene back.

## Files

| File | What it does |
|---|---|
| `export-room.mjs`, `export-inpage.js`, `cdp.mjs`, `tidy-glb.mjs`, `apply-export-hook.py`, `export-hook.patch` | export the live room (scratch build only) |
| `write-spec.mts` | the room's numbers, lights and cameras as `room-spec.json` |
| `blender_check_export.py`, `side-by-side.mjs` | the exporter's framing check |
| `build_scene.py` | builds `room.blend` (shell, materials, lights, cameras, render settings) |
| `lookdev_colour.py` | light colours: Kelvin or the site's RGB, relative to the camera white point (used by both Blender scripts) |
| `retouch_screen_still.py` | retouches the carousel chevron out of the wall screen's still (Blender's Python) |
| `render_lookdev.py` | renders the look-dev stills on Cycles + Metal (graded, ungraded, one light channel alone) |
| `lookdev_measure.py` | numbers for a still: crushed blacks, colour by tonal band, each station's mean (Blender's Python) |
| `live-shots.mjs` | screenshots of the live room at the same three poses (scratch build only) |
| `lookdev-compare.mjs` | side-by-sides: live vs Blender (v1/v2 layout) |
| `proof-sheet.mjs` | the owner's one-page proof sheet for D2 (phone-readable JPEG) |
| `bake_lightmaps.py` | the lightmap bake (stage 2): LightUV atlas, Cycles bakes, denoise, tiers, KTX2, `room-static.glb` |
| `bake_layers.py`, `bake_poses.py`, `bake_oidn.py` | the bake's light layers and runtime constants; the site's 87 camera poses and the ray probe; OpenImageDenoise through ctypes |
| `bake_validate.py` | the bake's checks against Cycles (V1 lightmap-only render, V3 channel layers, V4 seams, V5 reference for the viewer) |
| `poster_check.py`, `ocr_check.swift` | the posters gate's proof: close-ups of every name sticker and tag, read back with macOS Vision |
| `export_baked.py` | stage 3: the receivers as one glTF for the site (stable names, TEXCOORD_0 detail + TEXCOORD_1 LightUV, paint-zone materials, the floor at 20 cm, the calibration table) and the detail textures' sources |
| `pack_baked.mjs` | stage 3: one flat content-addressed folder for every tier (`out/site/`): the shared meshopt glb (receivers merged by material) with the first-frame KTX2s, the lightmaps and upgrades, deterministic `manifest.<tier>.json` with sizes, GPU bytes and budgets |
| `lightmap-material.mjs` | the runtime contract for a baked receiver (reference implementation the site ports): lightmap decode + flicker layers, the site's live lights dropped, Cycles' energy conservation, aoMap as a gain, the High grade's GLSL |
| `check/` | the viewer check (step 7): `server.mjs` + `viewer.mjs` + `drive.mjs` (headless Chrome), `analyze.py` / `summarise.py` (against Cycles without reflections), `tier_compare.py`, `lost_texels.py`, `blender_prep.py` / `blender_masks.py` (reference cameras and receiver masks), `poses.json`, `regions.json` |
| `bake-proof.mjs` | the owner's proof sheet for the baked room (phone-readable JPEG) |

## Tools

| Tool | Version | Where | Licence |
|---|---|---|---|
| Blender | 5.2.5 LTS | `/Applications/Blender 5.2.app` (always run headless: `-b --factory-startup`) | GPL |
| Cycles on the Apple GPU (Metal) | bundled | the scripts turn Metal on and refuse to fall back to the CPU silently | Apache-2.0 |
| Node + `sharp` | the site's own `node_modules` | for the side-by-sides | Apache-2.0 |
| Google Chrome (headless) | installed | for the export and the live screenshots | — |
| `@gltf-transform/cli` | 4.5.1 | `~/.local/opt/gltf-transform-4.5.1` (used by `tidy-glb.mjs`) | MIT |

`B="/Applications/Blender 5.2.app/Contents/MacOS/Blender"` below.

## From scratch

### 1. Export the live room (only when the room in code has changed)

See the header of `export-room.mjs`. In short:

1. Clone the repo into a scratch folder (APFS clone, `cp -c -R`, without `.git`, `.next` and
   `local-assets`).
2. Apply the export hook there (`apply-export-hook.py`). Never apply it to the repo.
3. Build and serve the scratch copy on port 3471.
4. Run `export-room.mjs`, then `write-spec.mts`.

The output goes to `local-assets/room/blender/export/`:
- `room-export.glb`: the room as the site draws it, without fake light. Vertex colours are kept
  only where they are real albedo.
- `room-export.report.json`: every node, what was left out and why.
- `room-spec.json`: the room's numbers, lights, cameras, screens, poster zones and reserved
  spots.

### 2. Build the scene

```sh
"$PY" -I scripts/room/bake/retouch_screen_still.py      # once: the clean screen still
"$B" -b --factory-startup -P scripts/room/bake/build_scene.py -- [--tubes plan|code|<K>] [--white-point 4000] [--no-bias-light]
```

`PY="/Applications/Blender 5.2.app/Contents/Resources/5.2/python/bin/python3.13"` (Blender's own
Python, which has numpy and OpenImageIO).

This writes `local-assets/room/blender/room.blend` (about 23 MB, compressed) in about one second,
and no `room.blend1` next to it. The scripts set `sys.dont_write_bytecode` (and this folder's
`.gitignore` covers `__pycache__/`), so no bytecode lands in the repo.

Inputs, each with its own flag:
- `--glb`, `--spec`: the export
- `--layout`: `art/posters-layout.json`, read for each poster's finish
- `--textures`: `local-assets/room/blender/textures`
- `--camo`: `public/brand/tiger-camo-tile.webp`
- `--screen-still`: `local-assets/room/blender/screen/stereo-screen-still-clean.png` (falls back
  to the still packed in the GLB, chevron and all)

What is in the scene:

- **`room_export`**: the GLB as exported (furniture, props, posters, screens, stock, merch), with:
  - the couch's boxes welded and bevelled (2.4 cm on the camo, 1.6 cm on the arms), and 3-6 mm
    bevels on the counter, storage boxes, stereo cabinet and coffee table;
  - the DVD tower's unmarked spines rebuilt (see below);
  - the wall screen's still swapped for the retouched copy;
  - a new-release header LED strip (`newrelease.header-led`, a look-dev addition).
- **`export_replaced`** (excluded, never rendered): the exported walls, floor, ceiling, facade,
  reveals, sidewalk and camo-band planes. They are kept for reference only.
- **`shell_rebuilt`**: the shell, rebuilt from the spec's numbers.
  - Room: 9 × 7 × 3.2 m inside. Walls 0.25 m, floor slab 0.2 m, ceiling slab 0.25 m.
  - Back, left and right walls: plain solids, no bevel (no edge of theirs shows inside the room;
    bevelling a wall's end where it butts the next one only cut a groove into the corner). No
    zero-area faces (cuts only at planes that pass through a wall, degenerate faces dissolved).
  - Front wall and facade: one slab 12 m wide and 4 m tall, standing on the sidewalk, with the
    shutter opening (3.2 × 2.6 m) cut through it to the ground and 8 mm bevels on its reveals. It
    is exactly what the site cuts away when the camera looks in from above the opening.
  - Sidewalk: 1.5 m flags in three rows from the floor slab's edge (y −3.5, under the front wall
    and the shutter) out to y −8, so the ground stays whole when the front wall is hidden.
  - Floor slab: built face by face (not extruded), so the rebuild is identical every time.
  - Two UV sets: `UVMap` in metres, `LightUV` a Smart UV Project of the faces a camera can see
    (hidden faces collapsed). Per object; not packed into one atlas yet (next stage).
  - The floor carries a `wear` attribute along the walking lanes (counter, crate, rack, pegboard
    at y 2.4-2.8, stereo, TV at ~1.2 m in front of the CRT, round the couch).
- **`lights`**: one collection per bake layer (plan 3.2 step 5):
  - `lights.steady`: tubes 1, 2, 4 and 5 (each a down light plus a weaker up light into the joist
    bay), the CRT spill, the pegboard LEDs, the new-release header strip, the rack LED bar, the
    sodium street lamp
  - `lights.ch1-failing-tube`: tube 3 (down and up)
  - `lights.ch2-pendant`: the pendant
  - `lights.ch3-wall-screen`: the bias strip behind the screen (four thin area lights facing the
    wall). The screen's picture (`wallscreen.picture`, tagged `channel = 3`) is the other half.

  Emissive meshes carry the same `channel` tag (`steady` for the CRT, the stereo's display, the
  LED strips and the rack bar).
- **`reserved`**: the arcade cabinet stand-in (0.66 × 0.80 × 1.78 m, turned −12°), **off for
  render**. Baked into the steady layer it would put a cabinet's shadow on the TV corner from phase
  2 until the cabinet ships in phase 6, so the bake renders it as its own occlusion layer that
  stays off until then. The graffiti wall (right wall, y −3.35 to −1.15) is plain painted brick.
- **`cameras`**: three cameras, all with `sensor_fit = VERTICAL` (three.js FOV is vertical), the
  overviews aimed with `look_at(position, target)` from the spec:
  - `CAM_desktop_overview`: (0, −5.4, 1.75), vertical FOV 54.44°, 16:10
  - `CAM_phone_overview`: (0, −4.6, 1.95), vertical FOV 55°, 390:844
  - `CAM_detail_screen_wall`: the back wall (the tag, Malcolm X, the screen, the Black Panther
    Party collage, the camo band and the stereo), vertical FOV 45°

Axes: Blender is Z-up. A three.js point (x, y, z) is (x, −z, y) in Blender. The shutter is at
y = −3.5 and the back wall at y = +3.5.

### 3. Render the look-dev stills

```sh
"$B" -b --factory-startup -P scripts/room/bake/render_lookdev.py -- --version 3 \
    [--cameras desktop_overview,phone_overview,detail_screen_wall] [--samples 384] \
    [--tubes plan|code|<K>] [--white-point <K>|0] [--tag name] [--standin] \
    [--only-channel steady|1|2|3] [--view <transform>] [--percent 50]
```

The stills go to `local-assets/room/blender/lookdev/`:
- `<camera>-v<N>.png`: graded, the High tier (the split-tone over Khronos PBR Neutral)
- `<camera>-v<N>-neutral.png`: the same render without the grade: what Mid, Low and phones get
- `regions-<camera>.json`: each station's box on screen, for `lookdev_measure.py`
- `render-log.jsonl`: one line per render (seconds, samples, device, light colours, view)

`--only-channel 3` renders one bake layer alone (every other light and emitter off, no sky): the
proof that the wall screen's channel has something in it. `--standin` shows the arcade stand-in.

Sizes: desktop 1920 × 1200, phone 1170 × 2532, detail 1600 × 1000.

The first GPU render after a Blender update compiles the Metal kernels, which takes about two
minutes, once.

Measured on an M3 Pro (18-core GPU, Metal), 384 samples, adaptive sampling, OIDN on the GPU (v3):

| Camera | Size | Time |
|---|---|---|
| desktop | 1920 × 1200 | 75 s |
| phone | 1170 × 2532 | 84 s |
| detail | 1600 × 1000 | 57 s |

The v3 set (3 cameras, plus channel 3 alone and the site's tube colour at half size) took about
5 minutes. Look-dev iterations ran at 50% and 96 samples: 5-9 s per camera.

### 4. Compare with the live room and make the proof sheet

```sh
node scripts/room/bake/live-shots.mjs --url http://127.0.0.1:3471 --port 9471 --out <dir>   # scratch build only
"$PY" -I scripts/room/bake/lookdev_measure.py lookdev/desktop_overview-v3.png <dir>/live-desktop_overview.png \
    --regions lookdev/regions-desktop_overview.json
NODE_PATH=node_modules node scripts/room/bake/proof-sheet.mjs --version 3 --live <dir> --out D2-lookdev.jpg
```

`live-shots.mjs` needs the scratch build with the hook, as in step 1. It takes the site's own
desktop and phone overviews, and the detail pose drawn once through the same camera.

### 5. Bake the lightmaps (stage 2)

The spec is `local-assets/room/blender/bake/bake-spec.json` (and `BAKE-SPEC.md`; the JSON wins;
the bake manifest's `deviations_from_spec` lists where the scripts leave it on purpose).

```sh
"$B" -b --factory-startup --python-exit-code 1 -P scripts/room/bake/bake_lightmaps.py -- --scratch <big scratch dir> \
    [--stages uv,bake,post,encode,export] [--version N] [--test] [--keep-bump] [--emax 64]
"$B" -b --factory-startup --python-exit-code 1 -P scripts/room/bake/bake_validate.py -- --work <scratch>/v<N> \
    --out local-assets/room/blender/bake/v<N> [--checks v1,v3,v4,v5ref] [--percent 50] [--samples 1024]
```

Always pass `--python-exit-code 1`: without it Blender exits 0 on a Python traceback and a crashed
step looks like a success.

- **Posters gate.** `build_scene.py` rebuilds `shell.posters` from `art/posters-layout.json`
  and the atlas in `public/room/posters/` (one quad per placement, as `Shell.tsx` places it; the
  exported mesh is only used to check the placement maths, 0.00 mm). It checks the atlas files'
  version against the layout and tags the object with `placements_hash`. The bake refuses to run
  on any other posters mesh. `poster_check.py` renders a close-up of every name sticker and tag;
  `swift ocr_check.swift crop-*.png` reads them back. Lightmaps hold light only, so poster art
  changes need a re-pack, not a re-bake; placement changes need a re-bake.
- **Stages** hand over through `<scratch>/v<N>/`: `uv` (gate, UVMap before LightUV, the ray
  probe, density classes, every island at least 8 px wide, one 4096 page, island ids,
  `bake.blend`), `bake` (AO validity with the posters pushed to 0.5 mm off the wall, rest at 4096
  in two passes, the three channel layers at 2048, half-float EXR), `post` (fill invalid texels
  from their own island, OIDN, re-dilate, luminance layers, coverage-seeded area-average to
  2048/1024, the log curve, PNGs), `encode` (KTX2 UASTC q2 + zstd 18, linear, no mips; decoded
  again to measure), `export` (`room-static.glb`, TEXCOORD_0 = UVMap, TEXCOORD_1 = LightUV, meshopt).
  `post,encode,export` alone re-run from the raw EXRs in a minute (e.g. after an `--emax` change).
- **`--test`**: rest 1024 / layers 512 at 32 spp into `<scratch>/test/` (its own `out/`), about 5
  minutes; `export_baked.py --bake <scratch>/test/out/v<N>` and `pack_baked.mjs --test` take it
  end to end. Outside `--test`, a `--size-rest` / `--size-dyn` below the largest tier is refused.
- **Outputs**: `local-assets/room/blender/bake/v<N>/`: `lm-rest-4096/2048/1024.ktx2`,
  `lm-dyn-1024.ktx2`, `maps/*.png` (the 8-bit encoded maps the KTX2s are made from),
  `preview/*.png` (what a cream wall, albedo 0.72, would show), `room-static.glb`,
  `bake-manifest.json` (curve, constants, sizes, samples, seeds, times, atlas, validation,
  deviations). Two versions are kept, in the output and in the scratch folder (the oldest is pruned
  when a new one is baked). Bakes are reproducible within noise, not bit for bit: two identical
  `--test` bakes on the M3 differ in 0.09% of values (max 23 codes), so every bake gets new file
  names (bake v3 validation).
- **Every receiver is baked against its flat face normal, bump and normal maps off**
  (`--keep-bump` to bake through the materials instead). Baked through (v1), the brick's relief
  showed at 4096 only (5 mm texels), smeared at 2048, was gone at 1024, and would double up with
  the relief the spec puts in the detail albedo (5.1). With the bump simply unlinked (v2), the
  exported meshes' smooth shading normals took over and the rug's top came out about 4x too bright
  and blue (in a bake the Bump node has no ray differentials and had been falling back to the face
  normal).
- **What changed in v4** (fixes from the v3 validation):
  - *Thin parts black on Mid, Low and every first frame.* A LightUV island under about one texel
    wide (pipe facets, the pendant cord, joist edges, crate rims and divider, shelf edges, bevels)
    had no texel centre at 2048/1024, and the re-dilation keyed on that size's own id raster zeroed
    its correctly averaged light. Now every island is stretched across its minor axis to at least
    8 px at 4096 (2,032 islands, +5.2% of the islands' area; density A 196 -> 189 texels/m), and
    the downsample seeds the re-dilation with coverage (any island sub-texel). `check/lost_texels.py`:
    near-black texels at 2048 1.68% -> 0.00%, at 1024 3.36% -> 0.00%.
  - *The wall under every poster was black* (2 cm AO rays escaped under paper hung 6 mm off the
    wall, so those texels passed as valid with ~0 light; bilinear filtering and torn or alpha edges
    showed it). The AO validity pass now sees the posters 0.5 mm off the wall; the wall under them
    is filled from the wall around it (invalid texels 25.9% -> 29.4%). A poster can now be left out
    at export without a re-bake.
  - *Emax 64 is the default* (`--emax`): at the spec's 16 the LED-lit new-release sign and pegboard
    clip (-17% and -30% in the browser).
- **What changed in v5** (the bright block on the snipe-loudest-loaf poster, back wall right,
  posters layer 14):
  - *Islands stacked on each other.* Blender's `pack_islands` packs an object's islands in the
    aspect of its material's active image; crate.box's cardboard picture is 2048 x 1024, and in v4
    three of its islands (the floor and two 5 mm rim strips) landed on each other, on poster 14's
    island (258 texels at 4096) and on a counter island (204). Cycles baked the crate rim's light
    there: 2.08 against the poster's 0.084, 4.6 stops, a sharp block on every tier. (Checked: with
    the image aspect hidden from the packer the same pack has no overlap.) The uv stage now checks
    the packed page (`separate_islands`): no texel centre held by two islands at 4096, no two
    islands within one texel of the smallest tier (4 at 4096). The fewest islands that clear every
    clash move whole, by whole texels, to the first free place with the 8 px gutter; every other
    island stays exactly where the packer put it, and a clash left over stops the stage. v4's page:
    6 clashes, 2 crate islands moved. Recorded in the manifest as `atlas.island_separation`.
    Re-packing without the image aspect would remove the cause too, but moves every island: left
    for the next full re-layout.
  - v5 vs v4 outside the five islands involved (and their gutters): `lm-rest-4096` 99.80% of
    texels identical, 0.003% differ by more than 2 codes (max 17, within the bake's own noise);
    2048 / 1024 / `lm-dyn-1024` the same (max 16 / 14 / 2 codes); the raw EXRs 99.8% identical,
    the AO validity bit for bit.

#### Bake v4 (2026-12-09), measured on the M3 Pro

| | |
|---|---|
| Receivers | 35 objects; one 4096 page, 2,893 islands, 59.8% covered, 8 px gutters, every island at least 8 px wide (0 islands without a texel centre at 4096/2048/1024) |
| Density (scale-to-fit x1.478) | A 189 / B 95 / C 47 / D 12 texels per metre at 4096 (half at 2048, a quarter at 1024) |
| Times | probe 29 s, pack 4 s, AO validity 122 s, rest 678 + 693 s (two 1024-spp passes), L1/L2/L3 120/59/129 s, post 45 s, KTX2 17 s: about 31 minutes |
| Files | `lm-rest-4096` 7.56 MB, `lm-rest-2048` 2.37 MB, `lm-rest-1024` 0.70 MB, `lm-dyn-1024` 0.60 MB, `room-static.glb` 0.47 MB; bake hash `8002be95010f` |
| Encoding | E0 1/64, Emax 64, K 12.000; 0.031% of texels clip; KTX2 vs float on a cream wall p50/p99 0.54/3.27 (4096), 0.57/3.87 (2048), 0.63/4.94 (1024) codes |
| Lost texels (vs 4096) | near-black 0.00% at 2048 and 1024 (v3: 1.68% / 3.36%); more than a stop darker 0.02% / 0.08% |

**Bake v5 (2026-12-09)**: v4's settings and layout plus the island separation above (2 crate.box
islands moved). Full re-bake on the M3 in 31 min 20 s (AO 110 s, rest 683 + 678 s, L1/L2/L3
116/60/128 s); files within 0.05% of v4's sizes (`lm-rest-1024` 703,044 bytes); bake hash
`892810a99b79`. Exported with `export_baked.py --skip-textures` over v4's texture sources (the
shipped detail textures came out byte-identical). The poster's block, 4096 lightmap: 2.09 ->
0.088 (the poster around it 0.085). The viewer check: posters median -0.8% (High) / -0.9% (Low),
per-pose max +3.7% (v4 +11.6%); every other number as v4's.

The v3 table (V1-V6 against Cycles) is in git history; V1-V6 were not re-run on v4 (same bake
settings; the browser check of step 7 covers the result).

- **Runtime decode:** see `lightmap-material.mjs`. The shader patch replaces
  `#include <lights_fragment_maps>` (and `#include <aomap_fragment>`) whole: at `onBeforeCompile`
  the includes are not expanded yet, so a replace on the inner line alone silently does nothing
  (the first viewer run drew the raw codes, 33-76 display codes too dark).

### 6. Export and pack for the site (stage 3)

```sh
"$B" -b --factory-startup --python-exit-code 1 -P scripts/room/bake/export_baked.py -- --work <scratch>/v<N> \
    [--bake local-assets/room/blender/bake/v<N>] [--out <scratch>/v<N>/export] [--exclude-art <id,id>]
NODE_PATH=node_modules node scripts/room/bake/pack_baked.mjs --export <scratch>/v<N>/export \
    --bake local-assets/room/blender/bake/v<N> [--out local-assets/room/blender/bake/out] [--work <scratch>/v<N>/pack-work] [--test] [--no-merge]
```

- **`export_baked.py`** (Blender, read-only on the .blend): the 35 receivers of `<scratch>/v<N>/bake.blend`
  as one glTF, world space (transforms applied), Y-up, metres, no lights or cameras. TEXCOORD_0 =
  `UVMap` (detail: metres, or the piece's own picture's UVs), TEXCOORD_1 = `LightUV`. Node names are
  the live export's dotted names; node extras `room.replaces` lists the live meshes each stands in for
  (export name, live scene path, PartBuilder part). Materials are plain glTF PBR whose
  factor x COLOR_0 x detail texture reproduces the look-dev albedo; the look-dev numbers are read
  from `build_scene.py`'s source (constants and material calls), not copied. Also:
  - the walls are cut at the paint zones (dado / camo band / upper) so each zone is its own
    material; the cut is checked not to move the lightmap (LightUV area equal, max drift 0.0002
    texels at 4096);
  - where look-dev box-projects a tiling map (camo, plywood, metal, carpet, kraft), `UVMap` is
    regenerated in metres;
  - **the floor**: its 10 cm grid is rebuilt at 20 cm from its own even vertices (LightUV and
    UVMap affine-fitted, 0.0003 texels; 12,926 -> 3,476 triangles); `wear` is COLOR_0 =
    1 - 0.165 wear (grime 0.14 + the scuffs' mean); the slow variation's mean (0.99) is in the
    factor; the saw-cut joints are a generated occlusion texture (`floor-joints`, 2 m cell, x offset
    1 m, groove x0.5 within 2.5-5.5 mm);
  - **the camo band** carries the brick relief as its occlusion texture (the walls' own
    `brick-relief`) with a gain of 1.2125 (`aoMapIntensity`, a gain in `lightmap-material.mjs`):
    albedo = camo x relief, as look-dev;
  - faces the bake collapsed as impossible to see (slab bottoms, wall exteriors beyond the room,
    755 of the sidewalk's 1,259) are not shipped: 29,118 -> 17,524 triangles in all;
  - **the calibration table** (`CALIBRATION`, `UPGRADE_CALIBRATION`, `OBJECT_CALIBRATION`,
    `VC_TINT`, measured in step 7): per-material light gains shipped as the manifest's
    `materials[name].lightMapIntensity` (the 2048 poster atlas carries its own with its upgrade),
    per-piece COLOR_0 factors for shared materials, and the rug's sheen as a COLOR_0 tint. The glTF
    keeps the look-dev albedo;
  - the detail textures' sources (`textures/*.png`, `textures.json`): brick relief, concrete
    (stored x6.09, the factor divides it out: glTF caps a factor at 1), concrete normal, plywood,
    metal / carpet relief, a generated kraft mottle, the floor joints, and the receivers' own
    pictures from the live export; a factor above 1 is an error, never clipped;
  - `posters-placements.json` (every poster quad's centre, normal and corners, for the sticker check);
  - `--exclude-art malcolm-x-by-any-means,panther-party-collage` drops those placements' quads (and
    the packer blanks their atlas cells), if the owner says no to the two supplied pieces
    (`local-assets/room/artwork/RIGHTS.md`). Tested: 416 placements left, paste order intact.
  The lightmap is not in the glTF material: glTF has no lightmap slot and the occlusion socket
  would make GLTFLoader treat it as AO; the decode is a shader patch anyway (bake spec 2).
- **`pack_baked.mjs`** (glTF Transform 4.5.1, KTX-Software 4.4.2, sharp): checks every input
  first (the export's bake hash and poster hashes against the bake's, the lightmap sizes present,
  the tier table against the spec and `tier.ts`), writes a temporary folder and renames it into
  place, so a failure leaves the previous output whole. Output `out/site/`, flat and
  content-addressed (deploy it as it is to `public/room/bake/` = `/room/bake/`, served with
  `Cache-Control: public, max-age=31536000, immutable`):
  - `room-baked.<hash>.glb`, **one file for every tier**: dedup, weld, prune; receivers **merged
    by material** (45 -> 26 draw calls) except `shell.wall-front` + `shell.shutter.metal` (the
    front-wall cut-away hides them together) and `shell.posters` (transparent, paste order,
    clickable); each merged node's `extras.room.parts` lists its parts (name, the live meshes they
    replace, world bounds). Attributes a material doesn't read are dropped (TEXCOORD_0 on
    untextured materials); metre UVs are normalised per material and the affine folded into its
    texture transforms, so TEXCOORD_0 quantises too. meshopt: 16-bit positions in one quantisation
    volume, 8-bit normals, 16-bit TEXCOORDs, 12-bit colours. The first-frame textures are embedded
    as KTX2 (`KHR_texture_basisu`, `KHR_texture_transform`). It is all of Low's look.
  - `lm-rest-1024.<hash>.ktx2` (first frame), each tier's lightmaps and bigger textures
    (`upgrades`: material, slot, file, transform, sampler, and the factor / normalScale /
    lightMapIntensity to set). The lightmaps are the bake's KTX2s, checked with `ktx info` and
    copied. Detail textures: ETC1S (BasisLZ q192, mips), the normal map and the pegboard picture
    UASTC + RDO 0.5 + zstd (ETC1S drew 4x4 colour blocks on the pegboard).
  - `manifest.<tier>.json`, deterministic (a re-pack of the same inputs is byte-identical, checked):
    load order, files and bytes, the lightmap binding (`requires`: the big lightmaps and `lm-dyn`
    only with ASTC or BPTC; without them, ETC1 transcoding errs p99 14-25 codes and mixes the
    flicker layers), per-material runtime settings, GPU bytes per device class (three 0.185
    KTX2Loader's transcode targets), the first frame including the Basis transcoder (js + wasm)
    and the loaders' minified code, triangles, draw calls, budgets and flags. Import it into the
    site's bundle at build time (don't fetch it from a fixed URL).
  - Spec deviations are listed in `SPEC_DEVIATIONS` (Low gets 256 plywood and kraft) and `CODEC`.
  - The posters stay unindexed through meshopt and their triangle order (= paste order: the live
    room draws them transparent, no depth writes, `renderOrder 1`) is checked on the written file.

#### Pack of bake v4 (2026-12-09)

| Tier | First frame: files + code (raw / brotli) | Later | GPU steady (peak) MiB | Plan GPU | Flags |
|---|---|---|---|---|---|
| high | 1.73 + 0.72 = 2.44 MB / 1.78 | 13.06 MB | desktop 49.0 (53.6), Apple-ASTC 38.6 (42.4) | ≤ 220 | none |
| mid-desktop | 2.44 / 1.78 | 6.41 MB | desktop 26.0 (30.6), Apple-ASTC 21.1 (24.9) | ≤ 90 | none |
| mid-phone | 2.44 / 1.78 | 4.36 MB | phone 12.6 (14.9), ETC2-only 7.6 (8.8) | ≤ 60 | none |
| low | 2.44 / 1.78 (budget 2.5) | 0 | desktop 5.3, phone 4.4, ETC2-only 3.8 | ~6 | none |

Geometry: 17,524 triangles, 26 draw calls (Low: 26 of 60), 0.61 MiB on the GPU; the glb is
1.02 MB (gzip 0.83, brotli 0.82). Code before the first frame: `basis_transcoder.wasm` 527 KB
(brotli 204), `.js` 58 KB (14), the loaders 132 KB minified (39). Low's raw first frame is 2.44 of
its 2.5 MB: anything added to the first frame needs a trim elsewhere.

### 7. Check it in the browser (`check/`)

Against the approved look minus reflections: Cycles from `room.blend` with every object, light and
the world hidden from glossy rays (a diffuse lightmap can't hold reflections; probes are a later
stage), at 23 poses (the three look-dev cameras, eight stations, two close-ups, ten zooms).

```sh
"$B" -b --factory-startup -P scripts/room/bake/check/blender_prep.py -- <val>      # once per room.blend: refl / norefl / mask scenes (needs <val>/poses.json)
"$B" -b --factory-startup -P scripts/room/bake/render_lookdev.py -- --blend <val>/norefl.blend --out <val>/cycles-norefl --version 1 --cameras <poses>
"$B" -b --factory-startup -P scripts/room/bake/check/blender_masks.py -- <val>     # receiver masks per pose
node scripts/room/bake/check/server.mjs local-assets/room/blender/bake/out/site <export dir> &   # port 3491 (VIEWER_PORT=, and VIEWER_CDP_PORT= for drive.mjs, to move both)
node scripts/room/bake/check/drive.mjs <tmp profile dir> <val>/shots high,mid-desktop,mid-phone,low all <export dir>/posters-placements.json
"$PY" -I scripts/room/bake/check/analyze.py <val> && "$PY" -I scripts/room/bake/check/summarise.py <val> high,mid-desktop,mid-phone,low
"$PY" -I scripts/room/bake/check/tier_compare.py <val>; "$PY" -I scripts/room/bake/check/lost_texels.py local-assets/room/blender/bake/v<N>/maps
NODE_PATH=node_modules node scripts/room/bake/bake-proof.mjs --approved <render_lookdev out> --version <N> --shots <val>/shots --site local-assets/room/blender/bake/out/site --out bake-proof.jpg
```

The viewer loads each tier exactly as the runtime will (manifest, GLTFLoader + KTX2Loader +
meshopt, first frame, then the upgrades), patches every receiver with `lightmap-material.mjs`, and
keeps **the site's own lights in the scene** (Lights.tsx's hemisphere, four point lights,
RoomEnvironment PMREM at 0.32) to prove the receivers ignore them. High is drawn through the grade
(`GRADE_GLSL`, a linear post pass) for the comparison with the graded still. Headless Chrome with
ANGLE Metal on the M3, a throwaway profile.

#### Check of bake v4 (2026-12-09)

- **Receivers vs the target** (median over the poses that see each, luminance > 0.002): High 26 of
  27 within ±3% and all within ±5%; Mid desktop and Mid phone all within ±5%; Low 26 of 27 within
  ±5% (the sidewalk outside, -6%). Floor -4.2% to +2.7% at every pose on High, -4.8% to +1.7% on
  Low (v3: +11% to +34%); cream walls -1.0% (overview), -0.4 to -0.9% (detail); camo band +2.0 /
  -4.3%; screen halo -1.3 to -2.4%; rug +1.0% with Cycles' hue; pegboard -1.9%; posters -0.6%.
  Out of range: the ceiling deck's dim left corner +15.6% (luminance 0.0009) and the overview's
  joists -5.4%.
- **The energy term** was most of the v3 floor and gloss error: Cycles' Principled takes the
  specular layer's albedo from the diffuse, three's lightmap path doesn't; the patch applies
  three's own multiscattering term to the lightmap. The calibration table then took the residuals
  (coats, sheen, relief) to within ±3%.
- **The site's lights:** with them on or off, the High frame differs in 7 pixels by 1 code (Low: 0).
- **Lower tiers vs High** (pixels more than 0.7 stop darker, lightmap only): Mid 0.03% at the
  overview (v3 0.19%), 0.03% at the ceiling zoom (0.90%), 0.22% at the crate (0.75%); Low 0.19%
  (0.90%), 0.34% (2.05%), 1.0% (1.61%: soft contact shadows of the stock the viewer doesn't have).
- **Stickers:** 14 of 14 name-sticker crops on High read SHADOW, OSO DOPE, LOAF, AR IMMORTAL or
  RAH by OCR; Low's 1024 atlas reads the same by eye; no name the crew rules leave off the walls
  (`src/lib/crew.ts`) in any of 38 crops, the Cycles re-renders, 55 viewer shots or the proof
  sheet (macOS Vision).

**Runtime checklist (the site's stage):**
1. Loaders: GLTFLoader + KTX2Loader (`detectSupport`, transcoder self-hosted under a versioned
   path, `init()` early, `setWorkerLimit(1-2)` on phones) + MeshoptDecoder. Add `gltf.scene` whole.
2. Patch every receiver with `patchReceiver` (port `lightmap-material.mjs`): lightmap on `uv1`
   (`NoColorSpace`, linear, no mips), the manifest's `aoMapIntensity` / `lightMapIntensity`, an
   upgrade's `lightMapIntensity` with its texture, `customProgramCacheKey` per variant, and include
   the patched programs in `compileScene`.
3. Lights.tsx: wire `uG1 = failingTube(t)`, `uG2 = pendant(t)`, `uC3 = screenGlow.color /
   luma * level`; delete the fake glows the bake replaces (floor and ceiling pools, tube and bulb
   halos, table pool, the screen's wall halo and floor pool); keep the emitter meshes; add the
   approved new-release header LED (0.42 x 0.016 x 0.012 m at three (-2.597, 1.678, 1.675), facing
   (0.64, 0, 0.77)) and the screen's bias strip as emissive meshes. Low: no `LM_DYN`. The live
   lights stay for the live pieces; they no longer touch receivers.
4. Shell.tsx and the zones: stop drawing what the glb replaces (`extras.room.parts[].replaces`):
   the shell, posters (move pick / hover onto `shell.posters`, `renderOrder 1`), the pegboard,
   shelves frame, rack bay wall, crate box, CRT set, DVD tower body, new-release stand. Move the
   front-wall cut-away onto `shell.wall-front` + `shell.shutter.metal`. Point the crate flaps and
   GarmentBay hardware at the glb's crate-box / bay-whitewash textures (or pay for two copies).
   Remove the contact-shadow quads the bake covers (SprayCans, Stereo); keep PageFlipView's.
5. Upgrades at idle after the zones: each file loaded once, `clone()` per transform (one upload);
   dispose an embedded texture only after every slot using it swapped. Load the big lightmaps and
   `lm-dyn` only with `WEBGL_compressed_texture_astc` or `EXT_texture_compression_bptc`.
6. Budgets: register the baked textures in `textureCache` once per file, pinned; call
   `textureCache.setBudget(textureBudgetBytes(tier, isPhone))` (nothing calls it today); teach
   `gpu-texture-meter.ts` the block-compressed formats (ASTC 4x4 0x93B0/0x93D0 and BPTC
   0x8E8C/0x8E8D at 1 B/texel; ETC1 0x8D64, ETC2 RGB 0x9274/0x9275, DXT1 0x83F0/0x83F1 at 0.5;
   ETC2 RGBA 0x9278/0x9279, DXT5 0x83F3 at 1; block-rounded), or the debug overlay shows 4-8x.
   Add a test of the manifests against `TIER_BUDGETS` (including `firstFrameMB`, which nothing
   reads today) and a dev assertion comparing live part bounds with `extras.room.parts[].bounds`
   (1 mm): Crate, CrtTv, DvdTower, GarmentBay and Stereo changed after the export.
7. High: port `GRADE_GLSL` into `postfx.ts` (linear, before the tone mapping) in place of today's
   film look, or show the owner High with the runtime grade for a new sign-off.
8. Deploy `out/site/` flat to `public/room/bake/` with the immutable header in `next.config.ts`
   (today `/room/:path*` is `max-age=3600`); about 18 MB per bake in git history if committed.
   Check a preview deploy's `Content-Encoding` for `.glb` and `.wasm`.
9. Context loss and the tier ladder: keep `CompressedTexture.mipmaps` (restore re-uploads them);
   on a tier change re-read that tier's manifest (the first frame's files are shared).
10. Still open on the site: the chevron in `public/room/stereo-screen-still.webp`.

## Look decisions (look-dev v3, for D2)

- **What is approved is what ships.** The stills go through the site's own tone mapping (Khronos
  PBR Neutral = three.js `NeutralToneMapping`) at exposure 0 (`toneMappingExposure` 1). There is
  no AgX, no look and no exposure trick. Two stills per camera:
  - **ungraded**: what Mid, Low and phones get (they have no post pass);
  - **graded**: the High tier, with the grade below, which the High film look reproduces.
- **Light colour.** The camera white point sits at the tubes: 4,000 K (the plan's tube), with a
  slight cool-white fluorescent green (`TUBE_TINT` 0.9, 1.0, 0.975), so the tubes read as a plain
  cool white. Every practical reads by its own temperature against them: the 2,700 K pendant
  amber, the 2,000 K sodium lamp orange, the LEDs warm white, the CRT's ~9,300 K phosphor blue, the
  wall screen whatever the video is. The white balance is in the light colours (see
  `lookdev_colour.py`), so the bake stores exactly what is approved.
- **Grade (High only).** A split-tone in scene linear, before the view (`GRADE` in
  `build_scene.py`, also stored as `scene["grade"]`): under a smooth shadow mask (luma 0-0.07) a
  teal tint (0.85, 1.0, 1.12) and a small teal lift (0, 0.0026, 0.005); under a smooth highlight
  mask (luma 0.22-0.9) a warm gain (1.06, 1.0, 0.9). Nothing is applied across all tones. Gate: in
  the graded stills, the shadows' B/R comes out above the mids' B/R (`lookdev_measure.py`).
- **Light levels** are in `LEVELS` at the top of `build_scene.py`, with `LIGHT_GAIN` scaling every
  light together. The tubes are pulled down so the practicals carry the mood:
  - tubes: 17 W down per fixture (spread 120°), plus 45% of that up into the joist bay
    (spread 170°), so each bay has a hot spot that falls off; tube 5 (inside the shutter) at 45%,
    so the floor falls off toward the threshold and the eye goes to the back wall; tube 3 at the
    site's 0.81;
  - the tube and pendant meshes, the LED strips and the wall screen show the camera a lower
    strength than they light the room with (Light Path: camera and glossy rays), so the tubes stay
    two tubes, the bulb reads as frosted glass and the picture shows at the video's own brightness;
  - the wall screen lights the room at emission 15 (a ~300-nit 55-inch panel, about a sixth of a
    fixture), plus a bias strip behind the panel for the halo on the brick;
  - the pendant is a bare ~60 W bulb (7 W in Cycles), a local warm pool;
  - the CRT throws a steady cool spill (12 W) onto its stand, the floor and the TV corner;
  - the pegboard's top LED grazes the board from 2 cm off it; the under-shelf strips are stronger;
  - the sodium lamp is a cut-off street head pointing down (spot, 90°, 15 W), so it lights the
    sidewalk and only a wedge comes in under the shutter (it no longer turns the couch orange).
- **Materials** (all at real-world scale):
  - **Floor:** `concrete_floor_worn_001`, sealed (satin), albedo 0.14, with slow variation, saw-cut
    joints on the site's 2 m grid shifted 1 m off the centre line (the live floor has a joint down
    the middle), and wear only along the walking lanes.
  - **Walls:** `painted_brick` at the site's brick scale (1.65 m per repeat: 7.5 cm courses, ~22.5 cm
    bricks), repainted in the room's colours with the brick's relief, mortar and AO kept: dark
    wainscot `#4f524b` below 1.02 m, the full camo band from 1.02 to 1.2 m (repeating every 0.9 m
    from its own foot, like `Shell.tsx`), cream `#dedad1` above under the 24% camo wash (stretched
    over the site's 1.8 × 1.2 m wall tile); the facade `#7d746c`.
  - **Couch and counter panel:** the brand camo tile exactly as exported (the v2 darken/saturate
    tweak is gone), box-projected at the site's couch scale (0.95 m; the site's top faces were
    stretched 2.4 m deep and streaked), on a woven canvas (fine weave in relief, sheen).
  - **DVD tower:** the unmarked cases' spines rebuilt from the live shader. The exporter tested the
    shader's per-fragment "inside the sleeve" rule per vertex, and a spine face's vertices all sit
    on its edge, so every unmarked spine came out bare plastic. `build_scene.py` reads each case's
    shade from the GLB's float colours, finds its frame from its shape, and paints the same pick,
    tone, title band and mark (69 sleeves, 10 bare black, 31 titled from the atlas).
  - **Wood:** the pallets rough-sawn (duller, greyer, saw texture); the counter top varnished
    plywood in its own colour; the coffee table's walnut picture with its grain in relief and an
    oiled sheen.
  - **Cardboard:** the storage boxes are kraft board (fibre mottling, flutes) instead of flat paint.
  - **Metal:** `rusty_painted_metal`, repainted per piece (pipes a little rust, shutter more,
    rack very little). **Rug:** `dirty_carpet` in the rug's colour.
  - **Posters:** paper whose relief follows the brick (same rule and repeat). Wheat-paste: full
    relief, darker where the paste soaked the edges, small wrinkles. Framed: glazing with a little
    diffusion (coat 0.6, roughness 0.09), so a tube's reflection is a sheen, not a streak.
  - **Albedo floor:** plain and vertex-colour albedos are raised to at least 0.03 linear (hue
    kept); pictures, sold items and emitters are untouched.
  - **Anything sold** (covers, merch, stock pictures) keeps its exported picture untouched. No wear.
- **Wall screen still:** the clip has a white `>` carousel chevron at its right edge in every
  frame, so there was no clean frame to take. `retouch_screen_still.py` fills it in from the
  pixels around it; the copy lives in `local-assets/room/blender/screen/`. The site's own still
  (`public/room/stereo-screen-still.webp`) and the clip still have it: flag for the site.

## Licences

| Asset | Source | Licence |
|---|---|---|
| `concrete_floor_worn_001`, `painted_brick`, `plywood`, `rusty_painted_metal`, `dirty_carpet` (2K) | Poly Haven, see `local-assets/room/blender/SOURCES.md` | CC0 |
| Tiger camo tile, posters, covers, merch pictures, the wall screen still | the site's own art (`public/`, `art/`); the rights notes for supplied posters are in `art/posters-layout.json` | own / supplied |
| Everything else in the GLB | built by the site's code | own |
| `public/room/basis/0.185.1/basis_transcoder.{js,wasm}` | three.js r185 (`three/examples/jsm/libs/basis`), copied unchanged | Basis Universal, Apache-2.0 (three.js itself MIT) |

No other brand's look or logo is added. Wear follows use (walking lanes, the rusty shutter); there
is no random grime. Everything procedural (cardboard, fabric weave, saw texture, the DVD sleeves)
is generated in the shaders; nothing new was downloaded.

**Before the approved still becomes the loading poster or the share image:** two of the posters
are supplied by the owner, not ours: the Malcolm X poster and the Black Panther Party collage
(wall art only; the rights notes are kept locally in `local-assets/room/artwork/RIGHTS.md`). Get
the owner's explicit OK, or render that version with the two pieces masked. The packed images in the GLB are named `Image_0`…`Image_61`, so they can't
be traced to their source from the `.blend` (the exporter should name them; not done yet).

## Open for the next stage (runtime) and later

- **The runtime checklist** is at the end of step 7.
- **Reflections**: the ceiling deck and joists read 24-49% darker than the approved still without
  them (expected); the reflection-probe stage (plan step 7) brings them back. Until then
  `LM_KEEP_IBL_SPECULAR` is off.
- **Supplied wall art**: the Malcolm X poster and the Black Panther Party collage are
  'supplied' by the owner (wall art only). To take them off the baked wall, re-export with
  `--exclude-art` and re-pack (no re-bake).
- **Not done**: the counter's 6 mm bevel spikes 2 mm out of the live counter's bounds; every
  material is `doubleSided` (no back-face culling); denoise blotches on the darkest props (CRT,
  DVD posts; only visible with gain); the spec's wall-grid hidden-texel reclaim; V1-V6 were not
  re-run on v4.
- **Graffiti wall keep-out isn't clear** (on the site and here): the box stack by the crate
  (`Shell.tsx addStorage`, along 1.58-2.08 m, 0-0.78 m high) and a post of the corner wire shelf
  (along 3.0 m, 1.9 m tall) stand in it.
- **The stand-in's occlusion layer**: bake steady with and without the stand-in, ship the
  "without", keep the difference for phase 6.
- **Exporter fixes** (`export-inpage.js`), not done because re-exporting needs a scratch site
  build: evaluate the amaray shader's unmarked-spine rule per fragment (or write the case frame
  and shade out so the importer can), and name packed images after their source path.
- **Drips under the tag** (realism rule) and the Malcolm X "place of honour" light are phase 3.
