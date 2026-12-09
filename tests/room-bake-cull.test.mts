import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { bakedCuller } from '../src/components/room/bake/cull.ts';

/** An axis-aligned box mesh from min to max (a plane where one side is 0 thick) */
function slab(name: string, min: [number, number, number], max: [number, number, number]): THREE.Mesh {
    const size = max.map((v, i) => Math.max(v - min[i], 0)) as [number, number, number];
    const geometry = new THREE.BoxGeometry(...size);
    geometry.translate(...(min.map((v, i) => v + size[i] / 2) as [number, number, number]));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.name = name;
    return mesh;
}

/** The baked room's shape where it matters: a street slab, a floor, the front wall (facade + inside face) */
function room() {
    const root = new THREE.Group();
    const sidewalk = slab('sidewalk', [-6, -0.006, 3.5], [6, 0, 8]);
    const floor = slab('floor', [-4.5, 0, -3.5], [4.5, 0, 3.5]);
    root.add(sidewalk, floor);
    const wallFront = new THREE.Group();
    const facade = slab('facade', [-6, 0.002, 3.508], [6, 4, 3.75]);
    const upper = slab('inside-upper', [-4.5, 1.2, 3.5], [4.5, 3.2, 3.502]);
    const dado = slab('inside-dado', [-4.5, 0.002, 3.5], [4.5, 1.2, 3.502]);
    wallFront.add(facade, upper, dado);
    const scene = new THREE.Scene();
    scene.add(root, wallFront);
    scene.updateMatrixWorld(true);
    return { scene, root, wallFront, sidewalk, floor, facade, upper, dado };
}

function camera(position: [number, number, number], target: [number, number, number], aspect = 1440 / 900, fov = 54.4356) {
    const c = new THREE.PerspectiveCamera(fov, aspect, 0.05, 60);
    c.position.set(...position);
    c.lookAt(...target);
    c.updateMatrixWorld(true);
    c.updateProjectionMatrix();
    return c;
}

const drawn = (mesh: THREE.Mesh) => mesh.layers.mask !== 0;

describe('baked room culling', () => {
    test('finds the front wall inside face (thin, behind the facade, within it)', () => {
        const r = room();
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        assert.deepEqual(culler.insideFace.map((m) => m.name).sort(), ['inside-dado', 'inside-upper']);
    });

    test('desktop overview: the sidewalk is out of view by its box, the inside face is behind the facade', () => {
        const r = room();
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        culler.update(camera([0, 1.75, 5.4], [0, 1.649, 4.405]));
        assert.equal(drawn(r.sidewalk), false);
        assert.equal(drawn(r.upper), false);
        assert.equal(drawn(r.dado), false);
        assert.equal(drawn(r.floor), true);
        assert.equal(drawn(r.facade), true);
        assert.equal(culler.skipped, 3);
    });

    test('inside, facing the front: the inside face and the street through the opening are drawn', () => {
        const r = room();
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        culler.update(camera([0, 1.5, 0], [0, 1.2, 5]));
        for (const mesh of [r.sidewalk, r.upper, r.dado, r.floor, r.facade]) assert.equal(drawn(mesh), true, mesh.name);
        assert.equal(culler.skipped, 0);
    });

    test('a camera beside the facade (past its end) keeps the inside face', () => {
        const r = room();
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        culler.update(camera([7, 1.5, 4.5], [3, 1.5, 3.5]));
        assert.equal(drawn(r.upper), true);
    });

    test('looking down at the street from outside: the sidewalk is drawn', () => {
        const r = room();
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        culler.update(camera([0, 1.75, 6], [0, 0, 5]));
        assert.equal(drawn(r.sidewalk), true);
    });

    test('leaves visible alone and restore() puts every mask back', () => {
        const r = room();
        r.floor.visible = false;
        r.sidewalk.layers.set(3);
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        culler.update(camera([0, 1.75, 5.4], [0, 1.649, 4.405]));
        assert.equal(r.sidewalk.layers.mask, 0);
        assert.equal(r.floor.visible, false);
        culler.restore();
        assert.equal(r.sidewalk.layers.mask, 1 << 3);
        for (const mesh of [r.upper, r.dado, r.facade, r.floor]) assert.equal(mesh.layers.mask, 1);
        assert.equal(culler.skipped, 0);
    });

    test('follows a mesh that moves (boxes are taken in world space every update)', () => {
        const r = room();
        const culler = bakedCuller([r.root, r.wallFront], r.wallFront);
        const view = camera([0, 1.75, 5.4], [0, 1.649, 4.405]);
        culler.update(view);
        assert.equal(drawn(r.sidewalk), false);
        r.sidewalk.position.set(0, 1.5, -6);
        r.sidewalk.updateMatrixWorld(true);
        culler.update(view);
        assert.equal(drawn(r.sidewalk), true);
    });
});
