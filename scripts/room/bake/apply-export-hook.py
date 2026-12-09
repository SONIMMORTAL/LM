"""Scratch-only export hook: apply to a CLONE of the repo, never to the repo itself.

    python3 scripts/room/bake/apply-export-hook.py /path/to/scratch/site
    (or: cd /path/to/scratch/site && patch -p1 < scripts/room/bake/export-hook.patch)

Each step finds its anchor text and stops with a message if the source has moved on.

1. PartBuilder (scene/Shell.tsx) keeps an unlit albedo track next to its baked vertex colours
   (geometry.userData.albedo) and named vertex ranges (geometry.userData.parts, via tag()).
2. The shell's builders tag what they add (floor, sidewalk, ceiling, walls, couch, counter, ...).
3. RoomScene wraps each component in a named group and exposes the R3F state, three,
   GLTFExporter and the store on window.__roomExport.
4. The lazy zones wrap their components in named groups.
"""
import re, sys, pathlib

root = pathlib.Path(sys.argv[1])
scene = root / "src/components/room/scene"

def sub(path, old, new, count=1):
    text = path.read_text()
    if old not in text:
        raise SystemExit(f"anchor not found in {path}: {old[:80]!r}")
    text = text.replace(old, new, count)
    path.write_text(text)

shell = scene / "Shell.tsx"
# ── 1. PartBuilder: albedo track and tags ─────────────────────────────────────
sub(shell, """    private colors: number[] = [];
    private readonly color = new Color();
""", """    private colors: number[] = [];
    /** EXPORT HOOK: the same colours with no light multiplied in */
    private albedo: number[] = [];
    /** EXPORT HOOK: named vertex ranges, in order */
    private tags: Array<{ name: string; start: number }> = [];
    private readonly color = new Color();

    /** EXPORT HOOK: what is added from here on belongs to `name` */
    tag(name: string): this {
        this.tags.push({ name, start: this.positions.length / 3 });
        return this;
    }
""")
sub(shell, """        const vertexColor = source.getAttribute("color");
        this.color.set(color);
        for (let i = 0; i < position.count; i++) {""", """        const vertexColor = source.getAttribute("color");
        this.color.set(color);
        // EXPORT HOOK: a built geometry brings its own albedo track and tags
        const sourceAlbedo = (geometry.userData?.albedo ?? null) as Float32Array | null;
        const sourceParts = (geometry.userData?.parts ?? null) as Array<{ name: string; start: number }> | null;
        const base = this.positions.length / 3;
        if (sourceParts) for (const part of sourceParts) this.tags.push({ name: part.name, start: base + part.start });
        for (let i = 0; i < position.count; i++) {
            if (sourceAlbedo) this.albedo.push(this.color.r * sourceAlbedo[i * 3], this.color.g * sourceAlbedo[i * 3 + 1], this.color.b * sourceAlbedo[i * 3 + 2]);
            else if (vertexColor) this.albedo.push(this.color.r * vertexColor.getX(i), this.color.g * vertexColor.getY(i), this.color.b * vertexColor.getZ(i));
            else this.albedo.push(this.color.r, this.color.g, this.color.b);""")
sub(shell, """                    this.colors.push(this.color.r, this.color.g, this.color.b);
                }
            }
        }
        return this;""", """                    this.colors.push(this.color.r, this.color.g, this.color.b);
                    this.albedo.push(this.color.r, this.color.g, this.color.b);
                }
            }
        }
        return this;""")
sub(shell, """        geometry.computeBoundingSphere();
        geometry.computeBoundingBox();
        return geometry;
    }
}""", """        geometry.computeBoundingSphere();
        geometry.computeBoundingBox();
        // EXPORT HOOK
        geometry.userData.albedo = Float32Array.from(this.albedo);
        const total = this.positions.length / 3;
        geometry.userData.parts = this.tags
            .map((tag, i) => ({ name: tag.name, start: tag.start, count: (i + 1 < this.tags.length ? this.tags[i + 1].start : total) - tag.start }))
            .filter((part) => part.count > 0);
        return geometry;
    }
}""")

# ── 2. Tags in the shell ──────────────────────────────────────────────────────
sub(shell, """    floor.grid(new Vector3(x0, 0, z1), X, negZ, x1 - x0, z1 - z0, 0.2, "#e4e0d8", floorUv);
    floor.grid(new Vector3(-6, 0, 8), X, negZ, 12, 8 - z1, 0.4, "#9c9890", floorUv);
    const ceiling = new PartBuilder();
    ceiling.grid(""", """    floor.tag("floor");
    floor.grid(new Vector3(x0, 0, z1), X, negZ, x1 - x0, z1 - z0, 0.2, "#e4e0d8", floorUv);
    floor.tag("sidewalk");
    floor.grid(new Vector3(-6, 0, 8), X, negZ, 12, 8 - z1, 0.4, "#9c9890", floorUv);
    const ceiling = new PartBuilder();
    ceiling.tag("ceiling");
    ceiling.grid(""")
sub(shell, """    insideWall(new Vector3(x0, 0, z0), X, x1 - x0, (p) => p.x); // back, facing +z
    insideWall(new Vector3(x0, 0, z1), negZ, z1 - z0, (p) => -p.z); // left, facing +x
    insideWall(new Vector3(x1, 0, z0), Z, z1 - z0, (p) => p.z); // right, facing −x
""", """    walls.tag("wall-back");
    band.tag("band-back");
    insideWall(new Vector3(x0, 0, z0), X, x1 - x0, (p) => p.x); // back, facing +z
    walls.tag("wall-left");
    band.tag("band-left");
    insideWall(new Vector3(x0, 0, z1), negZ, z1 - z0, (p) => -p.z); // left, facing +x
    walls.tag("wall-right");
    band.tag("band-right");
    insideWall(new Vector3(x1, 0, z0), Z, z1 - z0, (p) => p.z); // right, facing −x
    front.tag("wall-front-inside");
""")
sub(shell, """    const facade = "#7d746c";""", """    front.tag("facade");
    const facade = "#7d746c";""")
sub(shell, """    const revealUv = wallUv((p) => p.z);""", """    front.tag("opening-reveals");
    const revealUv = wallUv((p) => p.z);""")
sub(shell, """    addPalletTable(matte);
    addCouch(matte, camo, metal);
    addTable(matte, metal, tableTop);
    addCounter(matte, camo, metal);
    addCabinet(matte, metal);
    addStorage(matte, metal);
    addCeiling(matte, metal);
    addWallScreen(matte, metal);
    const frontMetal = new PartBuilder();
    addShutter(frontMetal);""", """    const tagAll = (name: string) => [matte, metal, camo, tableTop].forEach((b) => b.tag(name));
    tagAll("pallet-table");
    addPalletTable(matte);
    tagAll("couch");
    addCouch(matte, camo, metal);
    tagAll("coffee-table");
    addTable(matte, metal, tableTop);
    tagAll("counter");
    addCounter(matte, camo, metal);
    tagAll("stereo-cabinet");
    addCabinet(matte, metal);
    tagAll("storage");
    addStorage(matte, metal);
    tagAll("ceiling-joists-pipes-fixtures");
    addCeiling(matte, metal);
    tagAll("wall-screen-body");
    addWallScreen(matte, metal);
    const frontMetal = new PartBuilder();
    frontMetal.tag("shutter");
    addShutter(frontMetal);""")
# The rug sits inside addTable; split it out so the Blender side can find it
sub(shell, """    // The rug under the table and the couch's front legs
    matte.span(""", """    // The rug under the table and the couch's front legs
    matte.tag("rug");
    matte.span(""")

# ── 3. RoomScene: named groups and the hook ───────────────────────────────────
rs = scene / "RoomScene.tsx"
sub(rs, """import { useThree } from "@react-three/fiber";""", """import { useThree } from "@react-three/fiber";
import * as THREE_NS from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";""")
sub(rs, """/** The lifted item's shader programs""", """/** EXPORT HOOK (scratch copy only): the R3F state, three and the exporter for scripts/room/bake/export-room.mjs */
function ExportHook() {
    const get = useThree((state) => state.get);
    useEffect(() => {
        (window as unknown as Record<string, unknown>).__roomExport = { get, THREE: THREE_NS, GLTFExporter, mergeGeometries, store: useRoomStore };
    }, [get]);
    return null;
}

/** The lifted item's shader programs""")
sub(rs, """            <CameraRig />
            <Ticker />
            <Lights />
            <Shell />
            <Crate />
            <NewReleaseDisplay />
            <Stereo />
            <StereoScreen />""", """            <ExportHook />
            <CameraRig />
            <Ticker />
            <group name="lights"><Lights /></group>
            <Shell />
            <group name="crate"><Crate /></group>
            <group name="new-release-display"><NewReleaseDisplay /></group>
            <group name="stereo"><Stereo /></group>
            <group name="wall-screen-glass"><StereoScreen /></group>""")
sub(rs, """                        <RackZone />""", """                        <group name="zone-rack"><RackZone /></group>""")
sub(rs, """            <TableProps load={zones} />""", """            <group name="table-props"><TableProps load={zones} /></group>""")
sub(rs, """                        <TvZone />""", """                        <group name="zone-tv"><TvZone /></group>""")

# ── 4. Zones ──────────────────────────────────────────────────────────────────
z = scene / "zones"
sub(z / "RackZone.tsx", """            <Rack />
            <AccessoryWall />""", """            <group name="rack"><Rack /></group>
            <group name="accessory-wall"><AccessoryWall /></group>""")
sub(z / "TableZone.tsx", """            <BlackBook />
            <Magazine />
            <SprayCans />""", """            <group name="black-book-root"><BlackBook /></group>
            <group name="magazine-root"><Magazine /></group>
            <group name="spray-cans"><SprayCans /></group>""")
sub(z / "TvZone.tsx", """            <CrtTv />
            <DvdTower />""", """            <group name="crt-tv"><CrtTv /></group>
            <group name="dvd-tower"><DvdTower /></group>""")
print("hook applied")

# ── 5. Unlit copies of the two pictures that carry painted light ─────────────
# GarmentBay paintBay: the bay wall's picture multiplies a fall-off and adds the LED bar's wash.
gb = scene / "GarmentBay.tsx"
sub(gb, "function paintBay(canvas: HTMLCanvasElement): void {", "function paintBay(canvas: HTMLCanvasElement, lit = true): void {")
sub(gb, """    // The light: multiply a fall-off over the paint, then the bar's wash on top
    ctx.globalCompositeOperation = "multiply";""", """    // The light: multiply a fall-off over the paint, then the bar's wash on top
    if (lit) {
    ctx.globalCompositeOperation = "multiply";""")
sub(gb, """    ctx.fillRect(0, height - 0.18 * py, width, 0.18 * py);

    // The roller's edge""", """    ctx.fillRect(0, height - 0.18 * py, width, 0.18 * py);
    } // EXPORT HOOK: end of the painted light

    // The roller's edge""")
sub(gb, """        paintBay(canvas);
        const texture = new CanvasTexture(canvas);""", """        paintBay(canvas);
        const texture = new CanvasTexture(canvas);
        // EXPORT HOOK: the same paint with no light in it
        const unlit = document.createElement("canvas");
        unlit.width = width;
        unlit.height = height;
        paintBay(unlit, false);
        texture.userData.unlit = unlit;""")
# AccessoryWall boardTexture: the LED bar's wash and a pool of light behind each piece.
aw = scene / "AccessoryWall.tsx"
sub(aw, "function boardTexture(slots: ReadonlyArray<{ x: number; y: number }>): CanvasTexture {", "function boardTexture(slots: ReadonlyArray<{ x: number; y: number }>, lit = true): CanvasTexture {")
sub(aw, """    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, width, height);
    // A pool of light behind each piece""", """    ctx.fillStyle = wash;
    if (lit) ctx.fillRect(0, 0, width, height);
    // A pool of light behind each piece""")
sub(aw, """        ctx.fillStyle = pool;
        ctx.fillRect(0, 0, width, height);
    }""", """        ctx.fillStyle = pool;
        if (lit) ctx.fillRect(0, 0, width, height);
    }""")
sub(aw, """        const boardMap = boardTexture(slotPoints);""", """        const boardMap = boardTexture(slotPoints);
        // EXPORT HOOK: the board with no painted light
        boardMap.userData.unlit = boardTexture(slotPoints, false).image;""")
print("unlit pictures patched")
