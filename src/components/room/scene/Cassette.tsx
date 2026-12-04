"use client";
"use no memo";

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { BoxGeometry, Color, Group, PlaneGeometry, type BufferGeometry, type Material, type MeshBasicMaterial, type Texture } from "three";
import { insertLines } from "@/lib/room/catalog";
import { TIER_BUDGETS, type QualityTier } from "@/lib/room/tier";
import { heroPhysical, heroPlaceholder, heroPrint, heroShaded } from "../materials/heroMaterials";
import { createJewelPlastic, disposeJewelPlastic } from "../materials/jewelPlastic";
import { useRoomStore } from "../store";
import { loadImage } from "../textures/cover-atlas";
import { drawCassetteFace, drawJCard, JCARD_REGIONS, PRINT, whenInsertFontsReady } from "../textures/insert-canvas";
import { optimizedUrl } from "../textures/optimized-url";
import type { HeroItemProps } from "../types";
import {
    CASE_SIZES,
    FACE_SIZES,
    printWidth,
    regionPlane,
    setMap,
    shadeBox,
    stageHeroArt,
    toggleOpenOnClick,
    useHeroMotion,
    useOpenTimeline,
} from "./JewelCase";

/** The shell inside, standing on its end: 63.8 × 100.4 × 12 mm */
const SHELL = { width: PRINT.cassette.height / 1000, height: PRINT.cassette.width / 1000, depth: 0.012 };
const LID_THICKNESS = 0.0016;

interface CassetteParts {
    trayDepth: number;
    tray: BufferGeometry;
    lidPlate: BufferGeometry;
    shell: BufferGeometry;
    shellFace: BufferGeometry;
    front: BufferGeometry;
    inside: BufferGeometry;
    back: BufferGeometry;
    spine: BufferGeometry;
    trayMaterial: Material;
    lidMaterial: Material;
    shellMaterial: Material;
    shellFaceMaterial: Material;
    cardMaterial: Material;
    dispose(): void;
}

function buildCassetteParts(tier: QualityTier, physical: boolean, placeholder: Texture): CassetteParts {
    const size = CASE_SIZES.tape;
    const face = FACE_SIZES.tape;
    // The clear tray closes just in front of the shell; the J-card sits between it and the lid
    const trayDepth = 0.0008 + SHELL.depth + 0.0006;
    const tray = new BoxGeometry(size.width - 0.0008, size.height - 0.0008, trayDepth);
    const lidPlate = new BoxGeometry(size.width, size.height, LID_THICKNESS);
    const shell = shadeBox(new BoxGeometry(SHELL.width, SHELL.height, SHELL.depth), new Color("#232326"));
    // The face texture is landscape; the plane is turned upright in the JSX
    const shellFace = new PlaneGeometry(SHELL.height * 0.995, SHELL.width * 0.995);
    const front = regionPlane(face.width, face.height, JCARD_REGIONS.front);
    const inside = regionPlane(face.width, face.height, JCARD_REGIONS.back);
    const back = regionPlane(size.width - 0.004, size.height - 0.006, JCARD_REGIONS.back);
    const spine = regionPlane(trayDepth * 0.9, size.height * 0.94, JCARD_REGIONS.spine);

    const plasticTier = physical ? tier : "low";
    const trayMaterial = createJewelPlastic(plasticTier);
    const lidMaterial = createJewelPlastic(plasticTier);
    // From materials/heroMaterials, whose keepers hold these programs for the whole visit
    const shellMaterial = heroShaded();
    const shellFaceMaterial = heroPrint(placeholder, "#2a2a2d");
    const cardMaterial = heroPrint(placeholder, "#1a1a1a");

    const geometries = [tray, lidPlate, shell, shellFace, front, inside, back, spine];
    return {
        trayDepth,
        tray,
        lidPlate,
        shell,
        shellFace,
        front,
        inside,
        back,
        spine,
        trayMaterial,
        lidMaterial,
        shellMaterial,
        shellFaceMaterial,
        cardMaterial,
        dispose() {
            geometries.forEach((geometry) => geometry.dispose());
            disposeJewelPlastic(trayMaterial);
            disposeJewelPlastic(lidMaterial);
            shellMaterial.dispose();
            shellFaceMaterial.dispose();
            cardMaterial.dispose();
        },
    };
}

/**
 * The hero cassette for kind "tape": a clear Norelco case (69.5 × 109.5 × 17 mm) with the
 * J-card wrapped round it (front inside the lid, spine on the hinge edge, the tracklist flap
 * on the back) and the shell inside. Same flight, turn and open behaviour as the jewel case:
 * the lid swings 100°, the shell rises, the J-card slides out.
 */
export function Cassette(props: HeroItemProps) {
    const { item } = props;
    const tier = useRoomStore((state) => state.tier);
    const invalidate = useThree((state) => state.invalidate);
    const gl = useThree((state) => state.gl);
    const physical = heroPhysical(tier);
    const placeholder = heroPlaceholder(gl);
    const parts = useMemo(() => buildCassetteParts(tier, physical, placeholder), [tier, physical, placeholder]);
    useEffect(() => () => parts.dispose(), [parts]);

    const root = useRef<Group>(null);
    const spin = useRef<Group>(null);
    const lid = useRef<Group>(null);
    const shell = useRef<Group>(null);
    const jCard = useRef<Group>(null);
    const [openYaw] = useState(() => ({ value: 0 }));

    useHeroMotion({ ...props, root, spin, openYaw });
    useOpenTimeline(
        { lid, inner: shell, booklet: jCard, openYaw, lidAngle: (100 * Math.PI) / 180, innerLift: 0.03, innerTurn: 0.12, bookletSlide: 0.04 },
        parts
    );

    useEffect(() => {
        let cancelled = false;
        let cancelStaging = () => {};
        const owned: Texture[] = [];
        const { tracks, tapeTracklists } = useRoomStore.getState();
        const lines = insertLines(item, tracks, tapeTracklists);
        const width = printWidth(tier);
        const anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
        const own = (texture: Texture) => {
            texture.anisotropy = anisotropy;
            owned.push(texture);
            return texture;
        };
        Promise.all([
            loadImage(optimizedUrl(item.cover, TIER_BUDGETS[tier].heroCoverWidth, 85)).catch(() => null),
            whenInsertFontsReady(),
        ]).then(([cover]) => {
            if (cancelled) return;
            cancelStaging = stageHeroArt(
                gl,
                [
                    {
                        make: () => own(drawJCard(item, lines, width, cover)),
                        apply: (card) => {
                            setMap(parts.cardMaterial, card);
                            (parts.cardMaterial as MeshBasicMaterial).color.set("#ffffff");
                        },
                    },
                    {
                        make: () => own(drawCassetteFace(item, width / 2)),
                        apply: (face) => {
                            setMap(parts.shellFaceMaterial, face);
                            (parts.shellFaceMaterial as MeshBasicMaterial).color.set("#ffffff");
                        },
                    },
                ],
                invalidate
            );
        });
        return () => {
            cancelled = true;
            cancelStaging();
            owned.forEach((texture) => texture.dispose());
        };
    }, [item, parts, tier, gl, invalidate]);

    const size = CASE_SIZES.tape;
    const { trayDepth } = parts;
    const trayZ = -size.depth / 2 + trayDepth / 2;
    const lidZ = size.depth / 2 - LID_THICKNESS / 2;

    return (
        <group ref={root} onClick={toggleOpenOnClick}>
            <group ref={spin}>
                <group name="Tray">
                    <group name="Shell" ref={shell} position={[0, 0, -size.depth / 2 + 0.0008 + SHELL.depth / 2]}>
                        <mesh geometry={parts.shell} material={parts.shellMaterial} />
                        <mesh
                            geometry={parts.shellFace}
                            material={parts.shellFaceMaterial}
                            position={[0, 0, SHELL.depth / 2 + 0.0002]}
                            rotation={[0, 0, Math.PI / 2]}
                        />
                    </group>
                    <mesh geometry={parts.tray} material={parts.trayMaterial} position={[0, 0, trayZ]} renderOrder={1} />
                    <group name="InsertBack">
                        <mesh
                            geometry={parts.back}
                            material={parts.cardMaterial}
                            position={[0, 0, -size.depth / 2 - 0.0003]}
                            rotation={[0, Math.PI, 0]}
                        />
                        <mesh
                            geometry={parts.spine}
                            material={parts.cardMaterial}
                            position={[-size.width / 2 - 0.0003, 0, trayZ]}
                            rotation={[0, -Math.PI / 2, 0]}
                        />
                    </group>
                </group>
                <group name="Lid" ref={lid} position={[-size.width / 2, 0, lidZ]}>
                    <mesh geometry={parts.lidPlate} material={parts.lidMaterial} position={[size.width / 2, 0, 0]} renderOrder={2} />
                    <group name="Booklet" ref={jCard} position={[size.width / 2, 0, -LID_THICKNESS / 2 - 0.0008]}>
                        <mesh name="InsertFront" geometry={parts.front} material={parts.cardMaterial} position={[0, 0, 0.0003]} />
                        <mesh geometry={parts.inside} material={parts.cardMaterial} position={[0, 0, -0.0003]} rotation={[0, Math.PI, 0]} />
                    </group>
                </group>
            </group>
        </group>
    );
}
