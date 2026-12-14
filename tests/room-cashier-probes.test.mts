import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BAKE_SHARED } from '../src/lib/room/bake/manifests.generated.ts';
import { CASHIER_PROBES } from '../src/lib/room/cashier/probes.generated.ts';
import { CASHIER } from '../src/lib/room/stations.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');
const P = CASHIER_PROBES;
const N = P.nx * P.nz;
const BYTES = Buffer.from(P.data, 'base64');
const LUMA = [0.2126, 0.7152, 0.0722];
const lum = (c: readonly number[]) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const decode = (byte: number) => (P.emax * byte * byte) / 65025;
/** Face indices, as CASHIER_PROBES.faces orders them */
const UP = 2;
const DOWN = 3;

/** The probe's 36 numbers, decoded: six faces of rest r, g, b, then six of L1, of L2, of L3 */
function probe(index: number): number[] {
    return Array.from(BYTES.subarray(index * P.stride, (index + 1) * P.stride), decode);
}

/** The light at (x, z): the four probes round it, blended (what the runtime does) */
function sample(x: number, z: number): number[] {
    const fx = Math.min(P.nx - 1, Math.max(0, (x - P.origin[0]) / P.step));
    const fz = Math.min(P.nz - 1, Math.max(0, (z - P.origin[1]) / P.step));
    const ix = Math.min(P.nx - 2, Math.floor(fx));
    const iz = Math.min(P.nz - 2, Math.floor(fz));
    const tx = fx - ix;
    const tz = fz - iz;
    const out = new Array<number>(P.stride).fill(0);
    const corners: Array<[number, number, number]> = [[0, 0, (1 - tx) * (1 - tz)], [1, 0, tx * (1 - tz)], [0, 1, (1 - tx) * tz], [1, 1, tx * tz]];
    for (const [dx, dz, weight] of corners) probe((iz + dz) * P.nx + ix + dx).forEach((value, k) => (out[k] += weight * value));
    return out;
}

const restFaces = (values: number[]) => [0, 1, 2, 3, 4, 5].map((face) => lum(values.slice(face * 3, face * 3 + 3)));
const mean = (values: number[]) => restFaces(values).reduce((total, value) => total + value, 0) / 6;

/** Every file reached from `entries` by static imports (a dynamic import() is another chunk: not followed) */
function staticClosure(entries: string[]): Set<string> {
    const seen = new Set<string>();
    const resolve = (from: string, spec: string): string | null => {
        const base = spec.startsWith('@/') ? path.join(SRC, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null;
        if (!base) return null;
        for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        }
        return null;
    };
    const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        if (!/\.tsx?$/.test(file)) return;
        const source = fs.readFileSync(file, 'utf8');
        for (const match of source.matchAll(/^[ \t]*(?:import|export)\s+(type\s+)?(?:[\w*${},\s]+?\s+from\s+)?["']([^"']+)["']/gm)) {
            if (match[1]) continue; // a type-only import is erased
            const next = resolve(file, match[2]);
            if (next) visit(next);
        }
    };
    entries.forEach(visit);
    return seen;
}

describe('the cashier: the room\'s light where he stands (light probes)', () => {
    test('252 probes of 36 bytes on a half-metre grid over the whole floor, at chest height', () => {
        assert.deepEqual([P.nx, P.nz, P.step, P.height, P.stride], [18, 14, 0.5, 1, 36]);
        assert.deepEqual([...P.origin], [-4.25, -3.25]);
        assert.equal(N, 252);
        assert.equal(BYTES.length, N * P.stride);
        assert.equal(BYTES.length, 9072);
        assert.equal(P.data.length, 12096);
        assert.equal(BYTES.toString('base64'), P.data, 'clean base64');
        assert.deepEqual([...P.faces], ['+x', '-x', '+y', '-y', '+z', '-z']);
        // The grid reaches a quarter metre from each wall (the room is 9 by 7)
        assert.equal(P.origin[0] + (P.nx - 1) * P.step, 4.25);
        assert.equal(P.origin[1] + (P.nz - 1) * P.step, 3.25);
        assert.ok(P.samples >= 1024);
        for (const hash of Object.values(P.sources)) assert.match(hash, /^[0-9a-f]{64}$/);
    });

    test('they belong to the room bake the site serves (re-bake the room, re-bake these)', () => {
        assert.equal(P.bakeHash, BAKE_SHARED.bakeHash);
    });

    test('a byte decodes to E by the module\'s own rule, and a step is small where he stands', () => {
        assert.equal(decode(0), 0);
        assert.equal(decode(255), P.emax);
        assert.ok(Math.abs(decode(Math.round(255 * Math.sqrt(0.5 / P.emax))) - 0.5) < 0.01);
        // One step at E 0.5 (a lit wall at half) is under 4 %
        const at = Math.round(255 * Math.sqrt(0.5 / P.emax));
        assert.ok((decode(at + 1) - decode(at)) / 0.5 < 0.04);
        assert.ok(P.emax >= 4 && P.emax <= 16);
    });

    test('no probe is left black: the ones inside furniture are filled from the lit ones beside them', () => {
        for (let index = 0; index < N; index++) assert.ok(mean(probe(index)) > 0.02, `probe ${index} reads ${mean(probe(index))}`);
        assert.ok(P.filled.length > 0 && P.filled.length < 20);
        assert.equal(new Set<number>(P.filled).size, P.filled.length);
        for (const index of P.filled) assert.ok(Number.isInteger(index) && index >= 0 && index < N);
        // A filled probe is the average of its neighbours: never brighter than the brightest of them
        for (const index of P.filled) {
            const ix = index % P.nx;
            const iz = Math.floor(index / P.nx);
            const beside = [[ix - 1, iz], [ix + 1, iz], [ix, iz - 1], [ix, iz + 1]].filter(([x, z]) => x >= 0 && z >= 0 && x < P.nx && z < P.nz).map(([x, z]) => mean(probe(z * P.nx + x)));
            assert.ok(mean(probe(index)) <= Math.max(...beside) + 0.01, `probe ${index}`);
        }
    });

    test('only probes hard against a lamp are clipped, and none of them is one he stands between', () => {
        const full = new Set<number>();
        for (let index = 0; index < N; index++) if (BYTES.subarray(index * P.stride, (index + 1) * P.stride).includes(255)) full.add(index);
        assert.deepEqual([...full].sort((a, b) => a - b), [...P.clipped]);
        assert.ok(P.clipped.length <= 4);
        // The four probes round each of his two posts hold nothing clipped
        for (const [x, z] of [CASHIER.standPost, CASHIER.roomPost, CASHIER.waypoint]) {
            const ix = Math.min(P.nx - 2, Math.floor((x - P.origin[0]) / P.step));
            const iz = Math.min(P.nz - 2, Math.floor((z - P.origin[1]) / P.step));
            for (const index of [iz * P.nx + ix, iz * P.nx + ix + 1, (iz + 1) * P.nx + ix, (iz + 1) * P.nx + ix + 1]) assert.ok(!full.has(index));
        }
    });

    test('it reads like the room: light from above at the counter, the couch dim, the television blue, the failing tube over the rack', () => {
        const stand = sample(...CASHIER.standPost);
        const faces = restFaces(stand);
        assert.equal(faces.indexOf(Math.max(...faces)), UP, 'at the stand post the up face is the brightest of the six');
        assert.equal(faces.indexOf(Math.min(...faces)), DOWN);
        assert.ok(faces[UP] > 2 * Math.max(faces[0], faces[1], faces[4], faces[5]), 'the tubes are overhead');
        const room = sample(...CASHIER.roomPost);
        assert.ok(Math.abs(mean(room) / mean(stand) - 1) < 0.25, 'his two posts are lit alike');
        // The couch end of the room gets under two thirds of the counter's light (measured 0.45)
        const couch = sample(0.55, 1.0);
        assert.ok(mean(couch) / mean(stand) < 0.67 && mean(couch) / mean(stand) > 0.25, `${mean(couch) / mean(stand)}`);
        // In front of the television the light is blue and comes from the set (toward -z and +x)
        const tv = sample(2.3, -1.45);
        const colour = [0, 1, 2].map((channel) => [0, 1, 2, 3, 4, 5].reduce((total, face) => total + tv[face * 3 + channel], 0));
        assert.ok(colour[2] > 1.5 * colour[0], `blue ${colour[2]} against red ${colour[0]}`);
        const tvFaces = restFaces(tv);
        assert.equal(tvFaces.indexOf(Math.max(...tvFaces)), 5, 'the face toward the set (-z) is the brightest');
        // The failing tube (L1) hangs over the rack: half the room post's light, next to none of the couch's
        const share = (values: number[]) => values.slice(18, 24).reduce((total, value) => total + value, 0) / 6 / mean(values);
        assert.ok(share(room) > 0.3 && share(room) < 0.7, `${share(room)}`);
        assert.ok(share(couch) < 0.08);
        assert.ok(share(room) > 3 * share(stand));
        // The corners are the dimmest places
        const all = Array.from({ length: N }, (_, index) => mean(probe(index))).sort((a, b) => a - b);
        const median = all[Math.floor(N / 2)];
        for (const index of [0, P.nx - 1, N - P.nx, N - 1]) assert.ok(mean(probe(index)) < median / 2, `corner ${index}`);
    });

    test('the room\'s first picture never loads them: no static import chain from the page or the room reaches his generated data', () => {
        const entries = ['components/room/RoomGate.tsx', 'components/room/RoomExperience.tsx'].map((file) => path.join(SRC, file));
        const reached = staticClosure(entries);
        const rel = new Set([...reached].map((file) => path.relative(SRC, file)));
        // The walk works: it reaches the scene and the store, and stops at his lazy chunks
        assert.ok(rel.has('components/room/scene/RoomScene.tsx') && rel.has('components/room/store.ts') && rel.has('components/room/scene/Ticker.tsx'));
        assert.ok(!rel.has('components/room/scene/Cashier.tsx') && !rel.has('components/room/hud/CashierBubble.tsx'));
        for (const file of ['lib/room/cashier/probes.generated.ts', 'lib/room/cashier/moves.generated.ts', 'lib/room/cashier/manifest.generated.ts']) {
            assert.ok(!rel.has(file), `${file} is reached by the room's own code: it would be in the bytes before the room is ready`);
        }
        assert.ok(P.data.length < 13_000, 'small enough to live in his chunk, not a request of its own');
    });
});
