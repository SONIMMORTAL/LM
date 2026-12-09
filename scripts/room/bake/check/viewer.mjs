// The packed room as the runtime will load it (manifest.<tier>.json from the flat folder), with
// the receivers patched by scripts/room/bake/lightmap-material.mjs, and the SITE'S OWN LIGHTS in
// the scene (Lights.tsx: hemisphere 1.15, four point lights, RoomEnvironment PMREM at 0.32) so the
// check proves the receivers ignore them. High's grade (build_scene GRADE) as a post pass.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { bakedUniforms, patchReceiver, lightmapTexture, GRADE_GLSL } from "/bake/lightmap-material.mjs";

const q = new URLSearchParams(location.search);
const tier = q.get("tier") ?? "low";
const canvas = document.createElement("canvas");
document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: false });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1;
renderer.setClearColor(0x000000, 1);
const ktx2 = new KTX2Loader().setTranscoderPath("/three/examples/jsm/libs/basis/").detectSupport(renderer);
const gltfLoader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
const man = await (await fetch(`/site/manifest.${tier}.json`)).json();
const L = man.lightmap;
const uniforms = bakedUniforms(L);
const glx = renderer.getContext();
const bigLm = !!(glx.getExtension("WEBGL_compressed_texture_astc") || glx.getExtension("EXT_texture_compression_bptc"));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1.6, 0.05, 40);
// the site's lights (Lights.tsx), Mid/High variant: they must not change a baked receiver
const siteLights = new THREE.Group();
siteLights.add(new THREE.HemisphereLight("#d6e2ef", "#4a3a2c", 1.15));
for (const [p, c, i, d] of [[[3.0, 2.75, 0.6], "#e8f0ff", 7, 6], [[0, 2.75, -2.45], "#e8f0ff", 7, 6], [[0.0, 2.2, 0.2], "#ffb46b", 3.5, 4.5], [[-0.66, 1.98, -3.3], "#8aa0ff", 1.2, 4]]) {
    const l = new THREE.PointLight(c, i, d, 2);
    l.position.set(...p);
    siteLights.add(l);
}
scene.add(siteLights);
const pmrem = new THREE.PMREMGenerator(renderer);
const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = envTex;
scene.environmentIntensity = 0.32;

const materials = new Map(); // name -> [materials]
const meshes = [];
let rest = null;
let dyn = null;
const loadLog = [];
const timed = async (label, p) => {
    const t = performance.now();
    const r = await p;
    loadLog.push({ label, ms: Math.round(performance.now() - t) });
    return r;
};
const gltfName = (o) => o.userData?.name ?? o.name;
const isPosters = (o) => gltfName(o) === "shell.posters" || (o.parent && gltfName(o.parent) === "shell.posters");
const aoGain = (m) => man.materials[m.name]?.aoMapIntensity ?? null;
const upgradeGain = new Map(); // material -> light gain that came with an upgrade texture
const lightGain = (m) => upgradeGain.get(m.name) ?? man.materials[m.name]?.lightMapIntensity ?? 1;
function repatch(opts = {}) {
    for (const list of materials.values()) for (const m of list) patchReceiver(m, uniforms, { rest, dyn, encoding: L.encoding, aoGain: aoGain(m), lightGain: lightGain(m), energy: opts.energy ?? state.energy });
}
const state = { energy: true };
function texInfo(t) {
    if (!t) return null;
    const fmt = Object.entries(THREE).find(([k, v]) => typeof v === "number" && v === t.format && /Format$/.test(k) && /(ASTC|BPTC|S3TC|ETC|RGBA|PVRTC)/.test(k));
    return { name: t.name || null, w: t.image?.width, h: t.image?.height, format: fmt ? fmt[0] : t.format, mips: t.mipmaps?.length ?? 0, colorSpace: t.colorSpace, channel: t.channel };
}
function summary() {
    const mats = {};
    for (const [name, list] of materials) {
        const m = list[0];
        mats[name] = { map: texInfo(m.map), aoMap: texInfo(m.aoMap), aoMapIntensity: m.aoMapIntensity, normalMap: texInfo(m.normalMap), color: m.color.toArray().map((x) => +x.toFixed(4)), vertexColors: m.vertexColors, clones: list.length };
    }
    return { tier, bigLm, meshes: meshes.length, uv1: meshes.filter((m) => m.geometry.getAttribute("uv1")).length, rest: texInfo(rest), dyn: texInfo(dyn), materials: mats, loadLog, triangles: meshes.reduce((a, m) => a + (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute("position").count) / 3, 0), calls: renderer.info.render.calls };
}
async function load() {
    const [gltf, r] = await Promise.all([timed("glb", gltfLoader.loadAsync("/site/" + man.glb.file)), timed("lm first", ktx2.loadAsync("/site/" + L.first_frame))]);
    rest = lightmapTexture(r);
    scene.add(gltf.scene);
    gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        if (isPosters(o)) o.renderOrder = 1; // as Shell.tsx
        meshes.push(o);
        const list = materials.get(o.material.name) ?? [];
        if (!list.includes(o.material)) list.push(o.material);
        materials.set(o.material.name, list);
    });
    repatch();
    return summary();
}
const texCache = new Map();
async function upgrade() {
    const jobs = [];
    if (bigLm && L.rest !== L.first_frame) jobs.push(timed("lm rest", ktx2.loadAsync("/site/" + L.rest)).then((t) => ["rest", lightmapTexture(t)]));
    if (bigLm && L.dyn) jobs.push(timed("lm dyn", ktx2.loadAsync("/site/" + L.dyn)).then((t) => ["dyn", lightmapTexture(t)]));
    for (const u of man.upgrades) if (!texCache.has(u.file)) texCache.set(u.file, timed(u.file, ktx2.loadAsync("/site/" + u.file)));
    const lm = Object.fromEntries(await Promise.all(jobs));
    const replaced = new Set();
    for (const u of man.upgrades) {
        const src = await texCache.get(u.file);
        const t = src.clone(); // shared Source: one upload
        if (u.transform) {
            t.repeat.fromArray(u.transform.scale);
            t.offset.fromArray(u.transform.offset);
        }
        t.channel = u.texCoord;
        t.colorSpace = THREE[u.colorSpace];
        t.wrapS = THREE[u.sampler.wrapS];
        t.wrapT = THREE[u.sampler.wrapT];
        t.minFilter = THREE[u.sampler.minFilter];
        t.magFilter = THREE[u.sampler.magFilter];
        t.flipY = u.sampler.flipY;
        t.anisotropy = 4;
        t.needsUpdate = true;
        const slot = { baseColorTexture: "map", metallicRoughnessTexture: "roughnessMap", normalTexture: "normalMap", occlusionTexture: "aoMap" }[u.slot];
        for (const m of materials.get(u.material) ?? []) {
            if (m[slot]) replaced.add(m[slot]);
            m[slot] = t;
            if (slot === "roughnessMap") m.metalnessMap = t;
            if (u.baseColorFactor) m.color.setRGB(...u.baseColorFactor, THREE.LinearSRGBColorSpace);
            if (u.normalScale) m.normalScale.set(...u.normalScale);
            if (u.lightMapIntensity != null) upgradeGain.set(m.name, u.lightMapIntensity);
            m.needsUpdate = true;
        }
    }
    const oldRest = rest;
    if (lm.rest) rest = lm.rest;
    if (lm.dyn) {
        dyn = lm.dyn;
        uniforms.uLmDyn.value = dyn;
    }
    repatch();
    if (lm.rest) oldRest.dispose();
    const inUse = new Set();
    for (const list of materials.values()) for (const m of list) for (const k of ["map", "roughnessMap", "normalMap", "aoMap"]) if (m[k]) inUse.add(m[k].source);
    let disposed = 0;
    for (const t of replaced) if (!inUse.has(t.source)) { t.dispose(); disposed++; }
    const s = summary();
    s.disposedFirstFrameTextures = disposed;
    return s;
}
const v3 = (p) => new THREE.Vector3(...p);
function setPose(p) {
    renderer.setSize(p.width, p.height, false);
    camera.fov = p.fov;
    camera.aspect = p.width / p.height;
    camera.near = p.near ?? 0.05;
    camera.far = p.far ?? 40;
    camera.updateProjectionMatrix();
    camera.position.copy(v3(p.position));
    camera.up.set(0, 1, 0);
    camera.lookAt(v3(p.target));
}
// High's grade: the frame in linear HDR, then roomGrade, then the tone mapping and sRGB
let rt = null;
const post = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { tFrame: { value: null } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `uniform sampler2D tFrame; varying vec2 vUv;\n${GRADE_GLSL}\nvoid main() { gl_FragColor = vec4(roomGrade(texture2D(tFrame, vUv).rgb), 1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}`,
    toneMapped: true,
    depthTest: false,
    depthWrite: false,
}));
const postScene = new THREE.Scene();
postScene.add(post);
const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
function draw(cam, grade) {
    if (!grade) {
        renderer.setRenderTarget(null);
        renderer.render(scene, cam);
        return;
    }
    const size = renderer.getSize(new THREE.Vector2());
    if (!rt || rt.width !== size.x || rt.height !== size.y) {
        rt?.dispose();
        rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4, colorSpace: THREE.LinearSRGBColorSpace });
    }
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    renderer.setRenderTarget(null);
    post.material.uniforms.tFrame.value = rt.texture;
    renderer.render(postScene, postCam);
}
// modes: full (as shipped), grey (every receiver a 0.4 grey card with the same lightmap, no
// energy term, posters hidden: the lightmap alone), albedo (E = 1: the textures alone)
const greyCards = new Map();
function greyFor(m) {
    if (!greyCards.has(m)) greyCards.set(m, new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.4, 0.4, 0.4, THREE.LinearSRGBColorSpace), roughness: 1, metalness: 0, name: "grey" }));
    const g = greyCards.get(m);
    patchReceiver(g, uniforms, { rest, dyn, encoding: L.encoding, energy: false });
    return g;
}
function renderMode(p, mode = "full", o = {}) {
    setPose(p);
    const saved = [];
    if (mode === "grey") {
        for (const m of meshes) {
            saved.push([m, m.material, m.visible]);
            if (isPosters(m)) m.visible = false;
            else m.material = greyFor(m.material);
        }
    }
    siteLights.visible = o.siteLights ?? true;
    scene.environment = (o.siteLights ?? true) ? envTex : null;
    if ((o.energy ?? true) !== state.energy) {
        state.energy = o.energy ?? true;
        repatch();
    }
    uniforms.uG1.value = o.g1 ?? 1;
    uniforms.uG2.value = o.g2 ?? 1;
    uniforms.uC3.value.set(...(o.c3 ?? L.constants.c3rest));
    uniforms.uLmFlat.value = mode === "albedo" ? 1 : 0;
    draw(camera, !!o.grade);
    for (const [m, mat, v] of saved) {
        m.material = mat;
        m.visible = v;
    }
    return canvas.toDataURL("image/png");
}
// an orthographic close-up square to the wall, seeing only the last 5 cm (poster_check.py's camera)
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.3, 0.45);
function crop(pl, px = 480) {
    const side = Math.max(pl.w, pl.h) * 1.5;
    const aspect = Math.max(0.5, Math.min(1.0, (pl.h / pl.w) * 1.15));
    renderer.setSize(px, Math.round(px * aspect), false);
    ortho.left = -side / 2;
    ortho.right = side / 2;
    ortho.top = (side * aspect) / 2;
    ortho.bottom = -(side * aspect) / 2;
    ortho.updateProjectionMatrix();
    const n = v3(pl.normal).normalize();
    ortho.position.copy(v3(pl.centre).addScaledVector(n, 0.35));
    ortho.up.set(0, 1, 0);
    ortho.lookAt(v3(pl.centre));
    uniforms.uLmFlat.value = 0;
    draw(ortho, false);
    return canvas.toDataURL("image/png");
}
function gl() {
    const g = renderer.getContext();
    const d = g.getExtension("WEBGL_debug_renderer_info");
    return { renderer: d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER), astc: !!g.getExtension("WEBGL_compressed_texture_astc"), bptc: !!g.getExtension("EXT_texture_compression_bptc"), etc: !!g.getExtension("WEBGL_compressed_texture_etc"), s3tc: !!g.getExtension("WEBGL_compressed_texture_s3tc"), programs: renderer.info.programs?.length, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries };
}
window.pv = { man, load, upgrade, renderMode, crop, gl, summary, info: () => ({ ...renderer.info.render }) };
window.pvReady = true;
