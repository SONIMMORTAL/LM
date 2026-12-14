# The cashier's files

Two scripts turn the cashier's working files into what the site serves.

    node scripts/room/cashier/pack.mjs          # his model, his texture, his clips: pack and write
    node scripts/room/cashier/pack.mjs --check  # pack to memory, compare with what is in the repo

    node scripts/room/cashier/probes.mjs --work <folder outside the repo>   # the room's light where he stands: bake and write
    node scripts/room/cashier/probes.mjs --check                            # compare with the room bake, the scene and the script

`pack.mjs` runs offline: no Blender, no Meshy, no network. `probes.mjs` runs Blender headless on a
copy of the room's scene (about 13 seconds); `--check` runs no Blender.

## pack.mjs: what goes in

`local-assets/cashier/model/` (git-ignored: it only exists on the machine that made him)

- `cashier-anims.glb`: the mesh, the skeleton and five clips
- `cashier-walk.glb`: the same mesh and skeleton, the walk
- `cashier-anims2.glb`: the same mesh and skeleton, ten more clips (nine are shipped)
- `cashier_base_color_final.png`: the approved colour texture

The texture inside `cashier-anims.glb` and `cashier-anims2.glb` is the old one (the wrong shoes).
The script drops it and never ships it. The approved texture is only resized and compressed, never
repainted.

## pack.mjs: what comes out

- `public/room/cashier/cashier.<hash>.glb`: mesh, skeleton and six clips, meshopt-packed, no texture inside
- `public/room/cashier/cashier-1024.<hash>.webp`: Mid and High
- `public/room/cashier/cashier-512.<hash>.webp`: Low
- `public/room/cashier/cashier-moves.<hash>.glb`: nine more clips and the 24 joints, nothing else
  (no mesh, no skin, no material, no texture). The room fetches it after he is in, and its clips
  drive the first file's skeleton by joint name
- `src/lib/room/cashier/manifest.generated.ts`: the first three files' names and bytes, the six clip lengths, the walk's stride
- `src/lib/room/cashier/moves.generated.ts`: the second file's name and bytes, the nine clips, and
  what the room places him by (below)

Every name carries the first ten characters of the file's sha256, so `/room/cashier/*` is served
with a one-year immutable cache header (`next.config.ts`). Older hashes in the folder are deleted.
A file that is already there with the same bytes is left alone, so adding or changing the second
file does not touch the first. Commit the outputs together.

## The nine moves (`moves.mjs`, called by `pack.mjs`)

| Room's name | Source clip | Kept (seconds of the source) | Loops |
|---|---|---|---|
| `stroll` | Casual_Walk_inplace | all, the last 0.3 s bent to meet the start | yes |
| `groove` | Hip_Hop_Dance_1 | all, the last 0.3 s bent to meet the start | yes |
| `scratch` | Confused_Scratch | 0 to 6.5 | no |
| `shrug` | Shrug | all | no |
| `dig` | Male_Bend_Over_Pick_Up | 0 to 1 and 2 to 7.167, joined over 0.6 s (the second where he reaches to the floor is cut) | no |
| `sitDown` | Stand_to_Sit_Transition_M | 1 to 4.733 | no |
| `sitIdle` | Chair_Sit_Idle_M | all | yes |
| `sitStretch` | Sit_Hands_on_Head_Lean_Back | 0 to 1 and 3.3 to 4.8, joined over 0.3 s (the recline is cut: on the couch it leans on air) | no |
| `standUp` | Sit_to_Stand_Transition_M | 1 to 4.2 | no |

`Sit_on_Chair_Arms_Crossed` was bought and is not shipped: he crosses his arms and stays so.

The clips are written on plain 30 fps keys, one list of key times a clip. That packs smaller than
reduced keys, where every track carries its own times.

`moves.generated.ts` also holds what the room needs to place him: the stroll's cycle and stride
(measured from the planted foot), the hips joint at each clip's first and last frame (the sitting
clips each put the pelvis somewhere else, so the room holds the pelvis through the fades), the
ankles at each clip's first and last frame, the way his hips face, the hips' height standing and
seated, how far his hands reach in the bend-over (measured on the skinned mesh), and where his seat,
heels and back are when he sits.

## pack.mjs: what it checks before it writes

- the six clips are there under the names the room uses (idle, walk, talk, look, checkout, hip)
- the tracks it drops really are constant, and the same in every clip
- every triangle still has the UVs it had before packing
- the glb is at most 350 KB, the 1024 texture 230 KB, the 512 texture 100 KB
- the walk's stride and cycle, measured from the planted foot (the room moves him by these, so his feet do not slide)
- `cashier-anims2.glb` is the same mesh (every UV corner) and the same 24 joints hung the same way,
  and holds exactly the ten clips expected
- the tracks the second file drops are constant and sit on the first file's rest values
- the second file read back holds nine clips of 23 tracks, the joints, and no mesh, skin, material or
  texture; packing moved no joint by more than 0.05 degrees; it is at most 190 KB
- the stroll has three cycles and a stride of 0.674 m, give or take 0.03, and no root motion
- a looping clip's last key meets its first (within 1.5 degrees; the two closed loops exactly)
- in the bend-over the top of his head never goes under 0.75 m; in the stretch never under 1.10 m
- sitting takes his hips from 0.70 m to 0.445 m

## probes.mjs: the room's light where he stands

He is drawn unlit. So that he still picks up the room's light (dim on the couch, blue by the
television, flickering under the failing tube), the room's light is baked at his chest height on a
grid over the floor: 252 probes, every half metre, 1.0 m up. A probe is a 2 cm white cube that no
ray can see; Cycles bakes onto its six faces the quantity the room's lightmaps store ("what a white
wall facing that way shows"), in the lightmap's four layers: rest (colour), and the failing tube,
the pendant and the wall screen alone (one number each). The runtime adds the layers up with the
room's live gains, as the walls do.

What goes in (git-ignored, this machine only):

- `local-assets/room/blender/room.blend`: the scene the walls were baked from. It is never opened:
  the script clones it into `--work`, bakes the clone, checks that neither was written to, and
  deletes the clone. Nothing is saved in Blender
- `local-assets/room/blender/bake/bake-spec.json` and the room bake's own layer switch
  (`scripts/room/bake/bake_layers.py`), so the probes see the lights exactly as the lightmaps did
- `bake-probes.py`: the Blender side. It refuses to run on the original scene

What comes out:

- `src/lib/room/cashier/probes.generated.ts`: the grid, 9,072 bytes of light as base64 (36 bytes a
  probe; a byte is `round(255 * sqrt(E / 8))`), and the room bake's hash. It is imported by the
  cashier's own lazy code, never fetched, and never by anything the room loads before it is ready
  (`tests/room-cashier-probes.test.mts` walks the imports)
- in `--work`: `probes-raw.json` (the bake as floats), `probes-raw.meta.json`, `blender.log`

Options: `--samples <n>` (1024), `--picture <file.png>` (the probes drawn over the floor plan),
`--reuse` (do not bake again when `--work` already holds a bake of this scene with this script).

What it checks before it writes:

- the scene's light constants are the site's room bake's, and the site's bake is the local one
- no number is missing or infinite
- a probe is either black (inside furniture: all six faces under 0.004) or lit (over 0.02); one in
  between stops the script. A black probe must be inside a piece of furniture, or it is a hole in
  the light over open floor. The black ones are filled from the lit probes beside them, so he does
  not darken as he comes near the counter
- values over what a byte holds (8) only where he cannot stand (three probes hard against the
  television's lamp)
- the probe under each ceiling tube is brighter from above than most of the room, the four corners
  are dimmer than most of the room, and at the stand post the light comes from above

Re-run it after the room is re-baked: a test fails while the probes carry another bake's hash. Two
bakes of the same scene are not bit for bit the same (the GPU's arithmetic): measured, 2 bytes of
9,072 differed by one step. `--check` therefore compares what the bake was made from; give it the
`--work` folder of the bake to compare byte for byte.

## Tools

glTF Transform 4.5.1 at `~/.local/opt/gltf-transform-4.5.1` (or set `GLTF_TRANSFORM_HOME`), the
repo's own `sharp` and `three`, and for the probes Blender 5.2 at
`/Applications/Blender 5.2.app/Contents/MacOS/Blender` (or set `BLENDER`) with a Metal GPU.
