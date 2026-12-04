"use client";
"use no memo";

import { useCallback, useEffect, useMemo } from "react";
import { useThree } from "@react-three/fiber";
import { BackSide, FrontSide, type Material } from "three";
import { MAGAZINE } from "@/lib/room/stations";
import { TIER_BUDGETS } from "@/lib/room/tier";
import { createPaperMaterial } from "../materials/paper";
import { useRoomStore, type RoomState } from "../store";
import { COATED, canvasTexture, drawBlankSpread, pageFormat } from "../textures/book-pages";
import { drawMagazineCover, drawMagazineSpread, loadMagazineImages } from "../textures/magazine-pages";
import { Hotspot } from "./Hotspot";
import { FlipRig } from "./PageFlip";
import { SpreadTextures } from "./PageFlipTextures";
import { PageFlipView, type FlipDims, type FlipInput, type FlipPlacement } from "./PageFlipView";

/**
 * Loaf Magazine on the coffee table, next to the black book: a glossy 21.3 × 27.6 cm issue,
 * 4 mm of coated paper, whose pages are store.magazine (lib/room/magazine buildMagazine: the
 * crew and their story from the site's own data; The Crew is the first spread inside), typeset
 * onto canvases (textures/magazine-pages) so the pages and MagazineReader's selectable text
 * are the same words.
 *
 *  - At the table: hover lifts it; click picks it up (store.openMagazine) and lays it in front
 *    of the couch, cover up. Drag a page's outer edge to turn it (thin paper, so it flops more
 *    than the sketchbook's), click the edge, ←/→, or the panel's buttons (turnMagPage). A click
 *    inside a page, the panel's Read or Enter opens the reader at that article.
 *  - Opened straight at an article (?view=mag&who=shadow|oso|crew, or openMagazine({ article })),
 *    the read pages fold open together, the cover on their outside.
 *  - Pages at 1024 px each (a 2048 px spread) on High, 768 on desktop Mid, 512 on Low and
 *    phones; the cover stays drawn, the rest only while near the open spread.
 * Reads the store; takes no props. Mounted by TableProps.
 */

const { width: W, depth: D, thickness: T, position, yaw, openSpine } = MAGAZINE;

const DIMS: FlipDims = {
    leaf: W,
    hinge: 0,
    depth: D,
    paper: T,
    board: 0,
    corner: 0.0015,
    // A stapled page hinges at the spine and turns as a broad arc (a smaller bend than the
    // book's cartridge: a tight curl read as a poster being rolled up)
    floppy: 0.6,
    gutter: 0.02,
};

const PLACEMENT: FlipPlacement = {
    rest: { position, yaw, width: W, depth: D },
    spine: openSpine,
    arc: 0.05,
    hoverLift: 0.005,
    hoverCrack: 0,
};

const HOTSPOT_ID = "magazine";

function readInput(state: RoomState): FlipInput {
    return { open: state.mag.open, target: state.mag.spread, reduced: state.reducedMotion, hovered: state.hoveredId === HOTSPOT_ID };
}

export function Magazine() {
    const issue = useRoomStore((state) => state.magazine);
    const tier = useRoomStore((state) => state.tier);
    const isPhone = useRoomStore((state) => state.isPhone);
    const station = useRoomStore((state) => state.station);
    const open = useRoomStore((state) => state.mag.open);
    const invalidate = useThree((state) => state.invalidate);
    const gl = useThree((state) => state.gl);

    const budget = TIER_BUDGETS[tier];
    const small = tier === "low" || isPhone;
    // Each page's texture width: 1024 on High, 768 on desktop Mid (its spreads are 14.8 MB a
    // piece at 1024, with three or four held while it's open), 512 on Low and phones
    const pageW = Math.min(small ? 512 : tier === "high" ? 1024 : 768, budget.maxTextureSize / 2);
    const format = useMemo(() => pageFormat(pageW, W / D), [pageW]);
    const anisotropy = Math.min(small ? 4 : 8, gl.capabilities.getMaxAnisotropy());
    const leaves = issue.spreads.length;

    const rig = useMemo(() => new FlipRig({ spreads: leaves, boards: false }), [leaves]);

    const textures = useMemo(
        () =>
            new SpreadTextures({
                // The issue changes once the catalogue's credits arrive: a new prefix draws it afresh
                prefix: `mag:${format.pageW}:${issue.articles.map((entry) => `${entry.slug}${entry.blocks.length}`).join(",")}`,
                anisotropy,
                onReady: () => invalidate(),
                prepare: (spread, texture) => {
                    // The cover canvas is one page wide; the stacks and leaves read the right half of a spread
                    if (spread === 0) {
                        texture.repeat.set(2, 1);
                        texture.offset.set(-1, 0);
                    }
                },
                draw: async (spread) => {
                    const pictures = await loadMagazineImages(issue, spread, small ? 640 : 1080);
                    return spread === 0 ? drawMagazineCover(issue, format, pictures) : drawMagazineSpread(issue, spread, format, pictures);
                },
            }),
        [issue, format, anisotropy, small, invalidate]
    );
    useEffect(() => () => textures.dispose(), [textures]);

    const placeholder = useMemo(() => canvasTexture(drawBlankSpread(pageFormat(128, W / D), COATED)), []);
    useEffect(() => () => placeholder.dispose(), [placeholder]);

    const makeMaterial = useCallback(
        (side: "front" | "back"): Material =>
            createPaperMaterial(tier, { placeholder, gloss: true, side: side === "back" ? BackSide : FrontSide, bounce: 0.2, gutter: { strength: 0.22, width: 0.05, vFrom: format.vFrom } }),
        [tier, placeholder, format.vFrom]
    );

    const stacks = useCallback(
        (leftSpread: number, rightSpread: number) => ({
            left: (T * Math.max(0, leftSpread)) / leaves,
            right: (T * Math.max(0, leaves - rightSpread)) / leaves,
        }),
        [leaves]
    );

    const pageCursor = useCallback(() => "zoom-in", []);

    return (
        <>
            <PageFlipView
                name="magazine"
                rig={rig}
                dims={DIMS}
                placement={PLACEMENT}
                textures={textures}
                vFrom={format.vFrom}
                placeholder={placeholder}
                makeMaterial={makeMaterial}
                stacks={stacks}
                readInput={readInput}
                onTurn={(to) => useRoomStore.getState().setMagSpread(to)}
                onStep={(dir) => useRoomStore.getState().turnMagPage(dir)}
                onPageClick={() => useRoomStore.getState().setMagReader(true)}
                pageCursor={pageCursor}
                underLeftPage={0}
                restSpreads={[0]}
            />
            {station === "table" && !open && (
                <Hotspot
                    id={HOTSPOT_ID}
                    label="Loaf Magazine"
                    position={[position[0], position[1] + 0.008, position[2]]}
                    rotation={[0, yaw, 0]}
                    size={[W + 0.03, 0.022, D + 0.03]}
                    onSelect={() => useRoomStore.getState().openMagazine()}
                />
            )}
        </>
    );
}
