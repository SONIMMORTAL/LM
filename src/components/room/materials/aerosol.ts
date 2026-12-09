"use client";
"use no memo";

import {
    BufferGeometry,
    Float32BufferAttribute,
    MeshMatcapMaterial,
    MeshPhysicalMaterial,
    MeshStandardMaterial,
    type Material,
    type Texture,
} from "three";
import type { QualityTier } from "@/lib/room/tier";
import { ATLAS_COLS, ATLAS_ROWS, type CanBands } from "../textures/spray-labels";

/**
 * A 400 ml aerosol can at real size, lathe-turned from a measured profile (metres, radius by
 * height from the middle of the base): the domed base with its rolled chime, a 66 mm body,
 * the shoulder dome, the crimped curl round the 1-inch opening, the valve cup, its pedestal
 * and the stem. The fat-cap actuator and the snap-on cap are their own lathe parts. v runs
 * up the profile by arc length so the label isn't stretched; u runs round from the side seam.
 *
 * Materials: MeshPhysical on Mid and High (map, a clearcoat/roughness/metalness map, the
 * room's environment), a matcap on Low; the body's instances pick their colourway's atlas cell
 * through an instanced attribute, so all the cans are one draw call.
 */

type P = [number, number];

/** The body's profile, base centre → stem tip */
export function canProfile(): P[] {
    const points: P[] = [];
    // Domed base (pushed up inside) out to the chime and the bottom seam bead
    points.push([0, 0.0095], [0.008, 0.0089], [0.015, 0.0071], [0.021, 0.0049], [0.0255, 0.0026], [0.0278, 0.0009], [0.0292, 0]);
    points.push([0.0308, 0.0003], [0.032, 0.0016], [0.0329, 0.0036], [0.0331, 0.0052], [0.0327, 0.0064], [0.033, 0.0078]);
    // The straight body
    for (let y = 0.012; y < 0.126; y += 0.019) points.push([0.033, y]);
    points.push([0.033, 0.126]);
    // Shoulder: a quarter ellipse curving in to the curl
    for (let i = 1; i <= 10; i++) {
        const t = (i / 10) * (Math.PI / 2);
        points.push([0.0165 + 0.0165 * Math.cos(t), 0.126 + 0.0255 * Math.sin(t)]);
    }
    // The curl: rolled outward round a 2.4 mm bead
    const cx = 0.0148;
    const cy = 0.1538;
    for (let i = 0; i <= 9; i++) {
        const angle = (-60 + (285 * i) / 9) * (Math.PI / 180);
        points.push([cx + 0.0024 * Math.cos(angle), cy + 0.0024 * Math.sin(angle)]);
    }
    // Valve cup crimped under the curl, its floor, the pedestal and the stem
    points.push([0.0122, 0.1506], [0.0117, 0.1514], [0.011, 0.1531], [0.0086, 0.1534], [0.0064, 0.1537], [0.0056, 0.156], [0.0049, 0.1584]);
    points.push([0.0032, 0.159], [0.0017, 0.159], [0.0017, 0.1628], [0.0009, 0.163], [0, 0.163]);
    return points;
}

/** Cumulative arc length → v, and where the parts fall */
export function canBands(profile: P[]): { v: number[]; bands: CanBands } {
    const lengths = [0];
    for (let i = 1; i < profile.length; i++) lengths.push(lengths[i - 1] + Math.hypot(profile[i][0] - profile[i - 1][0], profile[i][1] - profile[i - 1][1]));
    const total = lengths[lengths.length - 1];
    const v = lengths.map((length) => length / total);
    const indexAt = (test: (p: P) => boolean) => profile.findIndex(test);
    const body0 = v[indexAt((p) => p[0] >= 0.033 && p[1] >= 0.0078)];
    const body1 = v[indexAt((p) => p[1] >= 0.126)];
    const shoulder1 = v[indexAt((p) => p[1] >= 0.1515 && p[0] < 0.0175)];
    return { v, bands: { body0, body1, shoulder1 } };
}

/**
 * Turns a profile round the y axis. Normals come from the profile's own tangent (smooth, with
 * a crease where the profile turns sharply), uvs from `v` (or arc length) and the angle
 */
export function lathe(profile: P[], segments: number, v?: number[]): BufferGeometry {
    const vs =
        v ??
        (() => {
            const lengths = [0];
            for (let i = 1; i < profile.length; i++) lengths.push(lengths[i - 1] + Math.hypot(profile[i][0] - profile[i - 1][0], profile[i][1] - profile[i - 1][1]));
            return lengths.map((length) => length / lengths[lengths.length - 1]);
        })();
    // Profile normals (outward), averaged at each point
    const normals2: P[] = profile.map((_, i) => {
        const a = profile[Math.max(0, i - 1)];
        const b = profile[Math.min(profile.length - 1, i + 1)];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l = Math.hypot(dx, dy) || 1;
        return [dy / l, -dx / l];
    });
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    for (let j = 0; j <= segments; j++) {
        const phi = (j / segments) * Math.PI * 2;
        const s = Math.sin(phi);
        const c = Math.cos(phi);
        for (let i = 0; i < profile.length; i++) {
            const [r, y] = profile[i];
            const [nr, ny] = normals2[i];
            positions.push(r * s, y, r * c);
            normals.push(nr * s, ny, nr * c);
            uvs.push(j / segments, vs[i]);
        }
    }
    const index: number[] = [];
    const n = profile.length;
    for (let j = 0; j < segments; j++) {
        for (let i = 0; i < n - 1; i++) {
            const a = j * n + i;
            const b = (j + 1) * n + i;
            // Outward-facing as the profile climbs
            index.push(a, b, a + 1, b, b + 1, a + 1);
        }
    }
    const geometry = new BufferGeometry();
    geometry.setIndex(index);
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
    geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
    geometry.computeBoundingSphere();
    return geometry;
}

/** The snap-on cap, a hollow moulding 76 mm tall: rim, wall, rounded top, and its inside */
export function capProfile(): P[] {
    const points: P[] = [];
    // Inside first (from the top centre out and down the inner wall), then round the rim and up the
    // outside: traversed this way the lathe's faces point out of the plastic on both skins
    points.push([0, 0.0735], [0.02, 0.0735], [0.029, 0.072], [0.0322, 0.068], [0.0322, 0.004], [0.0318, 0.0012]);
    // Round the rim and up the outside
    points.push([0.0322, 0], [0.0332, 0.0004], [0.0334, 0.002], [0.0331, 0.004], [0.0334, 0.006]);
    for (let y = 0.012; y < 0.066; y += 0.018) points.push([0.0334, y]);
    for (let i = 0; i <= 6; i++) {
        const t = (i / 6) * (Math.PI / 2);
        points.push([0.0254 + 0.008 * Math.cos(t), 0.068 + 0.008 * Math.sin(t)]);
    }
    points.push([0.012, 0.076], [0.0118, 0.0752], [0.0108, 0.0752], [0.0106, 0.076], [0, 0.076]);
    return points;
}

/** The fat-cap actuator: 19 mm across, 13 mm tall, a chamfered top */
export function actuatorProfile(): P[] {
    return [
        [0, 0],
        [0.0042, 0],
        [0.0088, 0.0006],
        [0.0094, 0.0016],
        [0.0094, 0.0092],
        [0.0088, 0.0118],
        [0.0074, 0.013],
        [0.003, 0.0134],
        [0, 0.0134],
    ];
}

const ATTRIBUTE = "aCell";

/** Make a material read its instance's atlas cell (the `aCell` attribute: column, row) */
function withAtlasCells(material: Material): Material {
    material.defines = { ...(material.defines ?? {}), CAN_COLS: ATLAS_COLS.toFixed(1), CAN_ROWS: ATLAS_ROWS.toFixed(1) };
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>\nattribute vec2 ${ATTRIBUTE};`)
            .replace(
                "#include <uv_vertex>",
                `vec2 canUv = (${ATTRIBUTE} + vec2(0.004) + uv * 0.992) / vec2(CAN_COLS, CAN_ROWS);
#ifdef MAP_UV
#undef MAP_UV
#define MAP_UV canUv
#endif
#ifdef ROUGHNESSMAP_UV
#undef ROUGHNESSMAP_UV
#define ROUGHNESSMAP_UV canUv
#endif
#ifdef METALNESSMAP_UV
#undef METALNESSMAP_UV
#define METALNESSMAP_UV canUv
#endif
#ifdef CLEARCOATMAP_UV
#undef CLEARCOATMAP_UV
#define CLEARCOATMAP_UV canUv
#endif
#include <uv_vertex>`
            );
    };
    material.customProgramCacheKey = () => "loaf-can-atlas";
    return material;
}

export const CAN_CELL_ATTRIBUTE = ATTRIBUTE;

/** The cans' printed tinplate for the tier */
export function createCanMaterial(tier: QualityTier, map: Texture, orm: Texture, matcap: Texture): Material {
    if (tier === "low") {
        const material = new MeshMatcapMaterial({ map, matcap });
        material.name = "can-matcap";
        return withAtlasCells(material);
    }
    const material = new MeshPhysicalMaterial({
        map,
        roughnessMap: orm,
        metalnessMap: orm,
        clearcoatMap: orm,
        roughness: 1,
        metalness: 1,
        clearcoat: 1,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.6,
    });
    material.name = "can-physical";
    return withAtlasCells(material);
}

/** Caps and actuators: moulded plastic in each can's colour (vertex colours: SprayCans merges them into one mesh) */
export function createPlasticMaterial(tier: QualityTier, matcap: Texture): Material {
    if (tier === "low") {
        const material = new MeshMatcapMaterial({ matcap, color: 0xffffff, vertexColors: true });
        material.name = "can-plastic-matcap";
        return material;
    }
    const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0, envMapIntensity: 1.2, vertexColors: true });
    material.name = "can-plastic";
    return material;
}
