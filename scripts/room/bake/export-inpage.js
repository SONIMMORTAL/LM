// In-page half of export-room.mjs: evaluated in the room's page (a scratch build with the
// export hook, see export-hook.patch), it defines window.__bakeExport(options), which copies the
// live R3F scene into a plain three.js scene that GLTFExporter can write and Blender can read:
//
//  - only real geometry: the fake light (Lights' glow quads, additive sheens and spills) and the
//    fake contact shadows are left out, as are hidden meshes, hotspot proxies and HUD objects;
//  - every material becomes a MeshStandardMaterial (or Physical, for clearcoat) with its own
//    pictures; ShaderMaterials and onBeforeCompile hooks are baked down on the CPU (instanced
//    atlas rects into uvs, per-instance tints into vertex colours, the rack's cloth and hangers
//    shaped by a port of their vertex shaders);
//  - vertex colours are kept only as albedo: PartBuilder's unlit track (userData.albedo) where
//    there is one, the stereo's paint colours, per-instance tints; every colour attribute that
//    carries the room's baked light or occlusion is dropped;
//  - instanced meshes are flattened (hidden, zero-scale instances skipped);
//  - every node gets a dotted name: <component>.<part> (shell.floor, shell.wall-back, ...).
//
// It returns { report, chunks } and keeps the GLB's base64 in window.__bakeGlb for the driver
// to pull in slices.
(() => {
    const X = window.__roomExport;
    if (!X) throw new Error("No export hook: load a scratch build with export-hook.patch applied");
    const { THREE, GLTFExporter, mergeGeometries } = X;
    const { Vector3, Matrix4, Color, BufferGeometry, BufferAttribute, Float32BufferAttribute } = THREE;

    const smoothstep = (e0, e1, x) => {
        const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
        return t * t * (3 - 2 * t);
    };
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    const mix = (a, b, t) => a + (b - a) * t;

    function chainVisible(o) {
        for (let c = o; c; c = c.parent) if (!c.visible) return false;
        return true;
    }
    function pathOf(o, scene) {
        const p = [];
        for (let c = o; c && c !== scene; c = c.parent) p.unshift(c.name || c.type);
        return p.join("/");
    }
    const COMPONENTS = {
        lights: "light",
        shell: "shell",
        crate: "crate",
        "new-release-display": "newrelease",
        stereo: "stereo",
        "wall-screen-glass": "wallscreen",
        rack: "rack",
        "accessory-wall": "accessory",
        "black-book-root": "book",
        "magazine-root": "magazine",
        "spray-cans": "cans",
        "crt-tv": "crt",
        "dvd-tower": "dvd",
        HeroKeepers: "keepers",
    };
    function componentOf(o) {
        let found = null;
        for (let c = o; c; c = c.parent) if (COMPONENTS[c.name]) found = found ?? COMPONENTS[c.name];
        return found ?? "misc";
    }

    // ── Geometry helpers ─────────────────────────────────────────────────────
    function pick(geometry, names) {
        const g = new BufferGeometry();
        for (const name of names) {
            const a = geometry.getAttribute(name);
            if (a) g.setAttribute(name, a.isInterleavedBufferAttribute ? a.clone() : a.clone());
        }
        if (geometry.index) g.setIndex(geometry.index.clone());
        return g;
    }
    function ensureNormals(g) {
        if (!g.getAttribute("normal")) g.computeVertexNormals();
        return g;
    }
    function triCount(g) {
        return (g.index ? g.index.count : g.getAttribute("position").count) / 3;
    }
    const _m = new Matrix4();
    function instanceMatrices(mesh) {
        const list = [];
        for (let i = 0; i < mesh.count; i++) {
            mesh.getMatrixAt(i, _m);
            if (Math.abs(_m.determinant()) < 1e-12) continue;
            list.push({ i, m: _m.clone() });
        }
        return list;
    }
    /** Every live instance's geometry (attributes `names`, then `per` may edit it), merged */
    function flatten(mesh, names, per) {
        const parts = [];
        for (const { i, m } of instanceMatrices(mesh)) {
            const g = pick(mesh.geometry, names);
            if (per) per(g, i);
            g.applyMatrix4(m);
            parts.push(g.index ? g.toNonIndexed() : g);
        }
        if (!parts.length) return null;
        return mergeGeometries(parts);
    }
    function instanceAttr(geometry, name, i) {
        const a = geometry.getAttribute(name);
        if (!a) return null;
        const out = [];
        for (let k = 0; k < a.itemSize; k++) out.push(a.array[i * a.itemSize + k]);
        return out;
    }
    function fillColor(g, rgb) {
        const n = g.getAttribute("position").count;
        const a = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) a.set(rgb, i * 3);
        g.setAttribute("color", new BufferAttribute(a, 3));
    }
    /** Keep only the triangles `keep(a, b, c)` says (non-indexed result) */
    function filterTriangles(geometry, keep) {
        const g = geometry.index ? geometry.toNonIndexed() : geometry;
        const n = g.getAttribute("position").count / 3;
        const kept = [];
        for (let t = 0; t < n; t++) if (keep(t * 3, t * 3 + 1, t * 3 + 2)) kept.push(t);
        const out = new BufferGeometry();
        for (const [name, a] of Object.entries(g.attributes)) {
            const arr = new a.array.constructor(kept.length * 3 * a.itemSize);
            kept.forEach((t, j) => arr.set(a.array.subarray(t * 3 * a.itemSize, (t * 3 + 3) * a.itemSize), j * 3 * a.itemSize));
            out.setAttribute(name, new BufferAttribute(arr, a.itemSize, a.normalized));
        }
        return out;
    }
    /** Copy vertex range [start, start + count) of a non-indexed geometry */
    function slice(geometry, start, count, names) {
        const out = new BufferGeometry();
        for (const name of names) {
            const a = geometry.getAttribute(name);
            if (!a) continue;
            out.setAttribute(name, new BufferAttribute(a.array.slice(start * a.itemSize, (start + count) * a.itemSize), a.itemSize));
        }
        return out;
    }

    // ── Textures ─────────────────────────────────────────────────────────────
    const alphaCache = new WeakMap();
    function imageHasAlpha(image) {
        if (!image) return false;
        if (alphaCache.has(image)) return alphaCache.get(image);
        let result = true;
        try {
            const c = document.createElement("canvas");
            c.width = c.height = 64;
            const ctx = c.getContext("2d");
            ctx.drawImage(image, 0, 0, 64, 64);
            const d = ctx.getImageData(0, 0, 64, 64).data;
            result = false;
            for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { result = true; break; }
        } catch {
            result = true;
        }
        alphaCache.set(image, result);
        return result;
    }
    const exported = new Map();
    /** A texture GLTFExporter can write: JPEG when the picture has no alpha, PNG otherwise */
    function tex(texture, { alpha = null, colorSpace = THREE.SRGBColorSpace } = {}) {
        if (!texture) return null;
        if (exported.has(texture)) return exported.get(texture);
        let t = texture;
        const image = texture.image;
        if (image && typeof HTMLVideoElement !== "undefined" && image instanceof HTMLVideoElement) {
            const c = document.createElement("canvas");
            c.width = image.videoWidth || 320;
            c.height = image.videoHeight || 180;
            c.getContext("2d").drawImage(image, 0, 0, c.width, c.height);
            t = new THREE.CanvasTexture(c);
            t.flipY = texture.flipY;
        } else if (texture.isDataArrayTexture || texture.isData3DTexture) {
            throw new Error("array textures are exported by layer");
        } else if (!image || (image.width ?? 0) <= 1) {
            exported.set(texture, null);
            return null;
        }
        if (t === texture) {
            t = texture.clone();
            t.userData = {};
        }
        t.colorSpace = colorSpace;
        const isData = !!(t.image && t.image.data);
        const hasA = alpha ?? (isData ? true : imageHasAlpha(t.image));
        t.userData.mimeType = hasA ? "image/png" : "image/jpeg";
        exported.set(texture, t);
        return t;
    }
    function canvasTex(canvas, { flipY = true, repeat = false, alpha = null } = {}) {
        const t = new THREE.CanvasTexture(canvas);
        t.flipY = flipY;
        t.colorSpace = THREE.SRGBColorSpace;
        if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.userData.mimeType = (alpha ?? imageHasAlpha(canvas)) ? "image/png" : "image/jpeg";
        return t;
    }
    /** One layer of a premultiplied sRGB DataArrayTexture as a straight-alpha canvas (rows top to bottom) */
    function layerCanvas(array, layer, { tint = null } = {}) {
        const { width: W, height: H, data } = array.image;
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        const ctx = c.getContext("2d");
        const img = ctx.createImageData(W, H);
        const base = layer * W * H * 4;
        for (let i = 0; i < W * H; i++) {
            const a = data[base + i * 4 + 3];
            if (tint) {
                img.data[i * 4] = tint[0];
                img.data[i * 4 + 1] = tint[1];
                img.data[i * 4 + 2] = tint[2];
            } else {
                const k = a > 0 ? 255 / a : 0;
                img.data[i * 4] = Math.min(255, data[base + i * 4] * k);
                img.data[i * 4 + 1] = Math.min(255, data[base + i * 4 + 1] * k);
                img.data[i * 4 + 2] = Math.min(255, data[base + i * 4 + 2] * k);
            }
            img.data[i * 4 + 3] = a;
        }
        ctx.putImageData(img, 0, 0);
        return c;
    }
    /** Bilinear, clamp-to-edge sampling of one layer of a DataArrayTexture (0…1 per channel) */
    function arraySampler(array, level = 0) {
        let { width: W, height: H, data } = array.image;
        const layerBytes = W * H * 4;
        const cache = new Map();
        const levelData = (layer) => {
            if (level === 0) return { d: data, off: layer * layerBytes, w: W, h: H };
            if (cache.has(layer)) return cache.get(layer);
            const f = 1 << level;
            const w = Math.max(1, W >> level);
            const h = Math.max(1, H >> level);
            const d = new Float32Array(w * h * 4);
            for (let y = 0; y < h; y++)
                for (let x = 0; x < w; x++)
                    for (let ch = 0; ch < 4; ch++) {
                        let s = 0;
                        let n = 0;
                        for (let yy = y * f; yy < Math.min(H, (y + 1) * f); yy++)
                            for (let xx = x * f; xx < Math.min(W, (x + 1) * f); xx++) {
                                s += data[layer * layerBytes + (yy * W + xx) * 4 + ch];
                                n++;
                            }
                        d[(y * w + x) * 4 + ch] = n ? s / n : 0;
                    }
            const entry = { d, off: 0, w, h };
            cache.set(layer, entry);
            return entry;
        };
        return (s, t, layer, ch) => {
            const { d, off, w, h } = levelData(layer);
            const x = clamp(s, 0, 1) * w - 0.5;
            const y = clamp(t, 0, 1) * h - 0.5;
            const x0 = Math.floor(x);
            const y0 = Math.floor(y);
            const fx = x - x0;
            const fy = y - y0;
            const at = (xx, yy) => d[off + (clamp(yy, 0, h - 1) * w + clamp(xx, 0, w - 1)) * 4 + ch];
            const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
            const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
            return (top * (1 - fy) + bottom * fy) / 255;
        };
    }

    // ── Materials ────────────────────────────────────────────────────────────
    function std(o) {
        const physical = !!o.clearcoat;
        const m = physical ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
        m.name = o.name;
        m.color = o.color instanceof Color ? o.color.clone() : new Color(o.color ?? 0xffffff);
        m.map = o.map ?? null;
        m.roughness = o.roughness ?? 0.8;
        m.metalness = o.metalness ?? 0;
        if (o.roughnessMap) m.roughnessMap = o.roughnessMap;
        if (o.metalnessMap) m.metalnessMap = o.metalnessMap;
        if (o.normalMap) m.normalMap = o.normalMap;
        if (o.emissive) m.emissive = o.emissive instanceof Color ? o.emissive.clone() : new Color(o.emissive);
        if (o.emissiveMap) m.emissiveMap = o.emissiveMap;
        if (o.emissiveIntensity !== undefined) m.emissiveIntensity = o.emissiveIntensity;
        if (o.transparent) {
            m.transparent = true;
            m.depthWrite = false;
        }
        if (o.alphaTest) m.alphaTest = o.alphaTest;
        if (o.doubleSided) m.side = THREE.DoubleSide;
        if (o.vertexColors) m.vertexColors = true;
        if (physical) {
            m.clearcoat = o.clearcoat;
            m.clearcoatRoughness = o.clearcoatRoughness ?? 0.1;
        }
        return m;
    }
    const sideOf = (m) => m.side === THREE.DoubleSide;

    // ── The export ───────────────────────────────────────────────────────────
    window.__bakeExport = async function bakeExport(options = {}) {
        const { scene, camera, gl } = X.get();
        scene.updateMatrixWorld(true);
        const out = new THREE.Group();
        out.name = "room";
        const groups = new Map();
        const names = new Set();
        const report = { nodes: [], excluded: [], notes: [], warnings: [] };
        const uniqueName = (name) => {
            let n = name;
            for (let k = 2; names.has(n); k++) n = `${name}-${k}`;
            names.add(n);
            return n;
        };
        const groupFor = (component) => {
            if (!groups.has(component)) {
                const g = new THREE.Group();
                g.name = `grp.${component}`;
                out.add(g);
                groups.set(component, g);
            }
            return groups.get(component);
        };
        /** Add a converted mesh: geometry in the space `matrix` (its world transform) places */
        const emit = (component, part, geometry, material, matrix, source, extra = {}) => {
            if (!geometry || !geometry.getAttribute("position") || geometry.getAttribute("position").count === 0) return;
            ensureNormals(geometry);
            // Only the attributes Blender should see
            for (const name of Object.keys(geometry.attributes)) {
                if (!["position", "normal", "uv", "color"].includes(name)) geometry.deleteAttribute(name);
            }
            if (!material.vertexColors && geometry.getAttribute("color")) geometry.deleteAttribute("color");
            const name = uniqueName(`${component}.${part}`);
            geometry.name = name;
            const mesh = new THREE.Mesh(geometry, material);
            mesh.name = name;
            // glTF extras (Blender custom properties): where it came from, what it is
            mesh.userData = { source, ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined && value !== null)) };
            if (matrix) matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
            groupFor(component).add(mesh);
            report.nodes.push({
                name,
                source,
                tris: Math.round(triCount(geometry)),
                material: material.name,
                vertexColors: !!geometry.getAttribute("color"),
                maps: ["map", "emissiveMap", "roughnessMap", "metalnessMap"].filter((k) => material[k]).map((k) => `${k}:${material[k].image?.width}x${material[k].image?.height}`),
                ...extra,
            });
        };
        const exclude = (o, path, reason) => report.excluded.push({ path, reason, tris: o.geometry ? Math.round(triCount(o.geometry) * (o.isInstancedMesh ? o.count : 1)) : 0 });
        const uniformsOf = (material) => gl.properties.get(material)?.uniforms ?? material.uniforms ?? {};

        // A static copy of the CRT's soft static (the overview shows mode 1): 4:3, rounded corners
        const crtStatic = () => {
            const c = document.createElement("canvas");
            c.width = 520;
            c.height = 390;
            const ctx = c.getContext("2d");
            const img = ctx.createImageData(c.width, c.height);
            const hash = (x, y) => {
                const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
                return v - Math.floor(v);
            };
            for (let y = 0; y < c.height; y++)
                for (let x = 0; x < c.width; x++) {
                    const u = x / c.width;
                    const v = 1 - y / c.height;
                    const n = hash(Math.floor(u * 200), Math.floor(v * 150));
                    const n2 = hash(Math.floor(u * 70) + 101, Math.floor(v * 52) + 7);
                    const snow = mix(n, n2, 0.35);
                    const vig = 1 - ((u - 0.5) ** 2 + (v - 0.5) ** 2) * 0.9;
                    const k = (0.12 + 0.42 * snow) * 0.9 * vig;
                    const lin = [0.86 * k, 0.9 * k, 1.0 * k];
                    const i = (y * c.width + x) * 4;
                    for (let ch = 0; ch < 3; ch++) img.data[i + ch] = Math.round(255 * (lin[ch] <= 0.0031308 ? lin[ch] * 12.92 : 1.055 * lin[ch] ** (1 / 2.4) - 0.055));
                    img.data[i + 3] = 255;
                }
            ctx.putImageData(img, 0, 0);
            return c;
        };

        const camPos = camera.position.clone();
        const meshes = [];
        scene.traverse((o) => {
            if (o.isMesh || o.isLine || o.isPoints || o.isSprite) meshes.push(o);
        });

        for (const o of meshes) {
            const path = pathOf(o, scene);
            const component = componentOf(o);
            const material = Array.isArray(o.material) ? o.material[0] : o.material;
            const g = o.geometry;
            const W = o.matrixWorld.clone();
            const has = (name) => !!g.getAttribute(name);

            // ── What is left out ────────────────────────────────────────────
            if (!o.isMesh) {
                exclude(o, path, "not a mesh (outline or helper)");
                continue;
            }
            if (!chainVisible(o) || !material || material.visible === false) {
                exclude(o, path, "hidden (hotspot proxy, hit box, closed state or unused)");
                continue;
            }
            if (component === "keepers") {
                exclude(o, path, "offscreen shader keeper");
                continue;
            }
            if (material.blending === THREE.AdditiveBlending) {
                exclude(o, path, component === "light" ? "fake light: glow pools, halos and wall wash" : "fake light: additive glow/sheen/spill");
                continue;
            }
            if (["table-contact-shadow", "can-shadow", "page-turn-shadow"].includes(material.name)) {
                exclude(o, path, "fake contact shadow");
                continue;
            }
            const U = material.uniforms ?? {};
            if (material.isShaderMaterial && U.uShape && U.uTint) {
                exclude(o, path, "fake contact shadow (rack garments on the bay wall)");
                continue;
            }
            if (material.isMeshBasicMaterial && material.transparent && material.depthWrite === false && material.map && (material.color.r + material.color.g + material.color.b === 0 || (o.isInstancedMesh && material.map.image?.width === 64))) {
                exclude(o, path, "fake contact shadow");
                continue;
            }

            try {
                // ── Lights: the tubes and the bulb ───────────────────────────
                if (component === "light" && has("channel")) {
                    const flat = g.index ? g.toNonIndexed() : g;
                    const ch = flat.getAttribute("channel");
                    const pos = flat.getAttribute("position");
                    const fixtures = options.fixtures ?? [];
                    const buckets = new Map();
                    for (let t = 0; t < pos.count / 3; t++) {
                        const c = ch.getX(t * 3);
                        let key;
                        if (c === 2) key = "bulb";
                        else {
                            let best = 0;
                            let bestD = Infinity;
                            fixtures.forEach((f, k) => {
                                const d = Math.hypot(pos.getX(t * 3) - f.centre[0], pos.getY(t * 3) - f.centre[1], pos.getZ(t * 3) - f.centre[2]);
                                if (d < bestD) {
                                    bestD = d;
                                    best = k;
                                }
                            });
                            key = fixtures[best]?.id ?? `tube-ch${c}`;
                        }
                        if (!buckets.has(key)) buckets.set(key, []);
                        buckets.get(key).push(t);
                    }
                    for (const [key, tris] of buckets) {
                        const set = new Set(tris);
                        const part = filterTriangles(pick(flat, ["position", "normal", "uv"]), (a) => set.has(a / 3));
                        const bulb = key === "bulb";
                        const emissive = bulb ? new Color(1.0, 0.66, 0.36) : new Color(0.82, 0.94, 1.0);
                        emit("light", bulb ? "pendant-bulb" : key, part, std({ name: bulb ? "emit-bulb-2700k" : "emit-tube-4000k", color: emissive, emissive, emissiveIntensity: bulb ? 2.4 : 1.8, roughness: 0.4 }), W, path, { emitter: true, channel: bulb ? 2 : /failing/.test(key) ? 1 : "steady" });
                    }
                    continue;
                }

                // ── The shell: PartBuilder meshes with tags and the unlit albedo ─
                if (component === "shell") {
                    const albedo = g.userData.albedo;
                    const parts = g.userData.parts?.length ? g.userData.parts : [{ name: "posters", start: 0, count: g.getAttribute("position").count }];
                    let kind;
                    let base;
                    const map = material.map;
                    if (material.name === "table-walnut") {
                        kind = "walnut";
                        base = { name: "walnut", map: tex(material.map), roughnessMap: tex(material.roughnessMap, { colorSpace: THREE.NoColorSpace }), roughness: 1 };
                    } else if (material.transparent) {
                        kind = "posters";
                        base = { name: "posters-collage", map: tex(map, { alpha: true }), transparent: true, roughness: 0.85 };
                    } else if (material.isMeshBasicMaterial && map) {
                        const w = map.image?.width;
                        const hint = parts.map((p) => p.name).join(",");
                        if (/floor|ceiling/.test(hint)) {
                            kind = "concrete";
                            base = { name: "concrete", map: tex(map, { alpha: false }), roughness: 0.85 };
                        } else if (/band|couch|counter/.test(hint) && w !== 1024) {
                            kind = "camo";
                            base = { name: "tiger-camo", map: tex(map, { alpha: false }), roughness: 0.85 };
                        } else {
                            kind = "wall";
                            base = { name: "painted-brick", map: tex(map, { alpha: false }), roughness: 0.9 };
                        }
                    } else if (material.metalness > 0.5) {
                        kind = "metal";
                        base = { name: "prop-metal", metalness: 0.72, roughness: 0.36 };
                    } else {
                        kind = "matte";
                        base = { name: "prop-matte", roughness: 0.78 };
                    }
                    const flat = g.index ? g.toNonIndexed() : g;
                    const withAlbedo = pick(flat, ["position", "normal", "uv"]);
                    if (albedo) withAlbedo.setAttribute("color", new BufferAttribute(Float32Array.from(albedo), 3));
                    else report.warnings.push(`${path}: no albedo track`);
                    const architecture = ["concrete", "wall", "posters"].includes(kind);
                    for (const part of parts) {
                        const piece = slice(withAlbedo, part.start, part.count, ["position", "normal", "uv", "color"]);
                        emit("shell", architecture ? part.name : `${part.name}.${kind}`, piece, std({ ...base, vertexColors: !!albedo }), W, path, { albedo: albedo ? "PartBuilder unlit track" : "none" });
                    }
                    continue;
                }

                // ── The wall screen: its still as the emission ───────────────
                if (material.name === "wall-screen") {
                    const still = U.uStill?.value;
                    emit("wallscreen", "glass-border", pick(g, ["position", "normal", "uv"]), std({ name: "screen-glass-black", color: 0x050506, roughness: 0.08 }), W, path);
                    const pic = options.wallScreen?.picture ?? { width: 1.4, height: 0.7875 };
                    const quad = new THREE.PlaneGeometry(pic.width, pic.height);
                    quad.translate(0, 0, 0.0005);
                    emit("wallscreen", "picture", quad, std({ name: "screen-still-emissive", color: 0x000000, emissive: 0xffffff, emissiveMap: tex(still, { alpha: false }), emissiveIntensity: 1, roughness: 0.1 }), W, path, { emitter: true, channel: 3, still: still?.image?.currentSrc ?? still?.image?.src ?? null });
                    continue;
                }

                // ── The CRT's glass: its soft static (overview), emissive ─────
                if (material.name === "crt-screen") {
                    const t = canvasTex(crtStatic(), { alpha: false });
                    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
                    emit("crt", "screen", pick(g, ["position", "normal", "uv"]), std({ name: "crt-static-emissive", color: 0x0a0c0b, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 1, roughness: 0.12 }), W, path, { emitter: true });
                    continue;
                }

                // ── The rack's bay: steel, the LED diffuser, the painted wall ─
                if (material.isShaderMaterial && has("aGlow")) {
                    const flat = g.index ? g.toNonIndexed() : g;
                    const glow = flat.getAttribute("aGlow");
                    const base = pick(flat, ["position", "normal", "uv"]);
                    const wall = U.uWall?.value;
                    const unlit = wall?.userData?.unlit;
                    const kinds = [
                        ["steel", std({ name: "rack-steel", color: U.uColor?.value ?? 0xc9ccd0, metalness: 1, roughness: 0.3 })],
                        ["led-bar-diffuser", std({ name: "emit-led-warm", color: 0xfff3df, emissive: 0xfff3df, emissiveIntensity: 1.35, roughness: 0.5 }), true],
                        ["bay-wall", std({ name: "bay-whitewash", map: unlit ? canvasTex(unlit, { alpha: true }) : tex(wall, { alpha: true }), alphaTest: 0.5, roughness: 0.92 })],
                    ];
                    if (!unlit) report.warnings.push("bay wall: no unlit picture, its painted light is still in the export");
                    kinds.forEach(([part, mat, emitter], k) => {
                        const piece = filterTriangles(base, (a) => Math.round(glow.getX(a)) === k);
                        emit("rack", part, piece, mat, W, path, emitter ? { emitter: true } : {});
                    });
                    continue;
                }

                // ── The rack's hangers: hook, the instance's own bar, the price tag ─
                if (material.isShaderMaterial && has("aVariant") && has("aHanger")) {
                    const hookShift = U.uHookShift?.value ?? 0.0115;
                    const back = U.uBack?.value ?? [0, 0, 1, 1];
                    const str = U.uString?.value ?? [0, 0];
                    const variant = g.getAttribute("aVariant");
                    const metal = g.getAttribute("aMetal");
                    const aPart = g.getAttribute("aPart");
                    const pos = g.getAttribute("position");
                    const nor = g.getAttribute("normal");
                    const uv = g.getAttribute("uv");
                    const index = g.index;
                    const buckets = { wood: [], chrome: [], tag: [] };
                    const wM = new Matrix4();
                    for (const { i, m } of instanceMatrices(o)) {
                        const hanger = instanceAttr(g, "aHanger", i);
                        const tag = instanceAttr(g, "aTag", i);
                        const tagSide = instanceAttr(g, "aTagSide", i);
                        const cell = instanceAttr(g, "aCell", i);
                        wM.multiplyMatrices(o.matrixWorld, m);
                        const frontW = new Vector3(0, 0, 1).transformDirection(wM);
                        const originW = new Vector3().setFromMatrixPosition(wM);
                        const toCam = camPos.clone().sub(originW);
                        const a2 = new THREE.Vector2(frontW.x, frontW.z).normalize();
                        const b2 = new THREE.Vector2(toCam.x, toCam.z).normalize();
                        const sideOn = 1 - Math.abs(a2.dot(b2));
                        const span = hanger[0] * mix(1, 0.72, smoothstep(0.15, 0.6, sideOn));
                        const P = new Float32Array(pos.count * 3);
                        const N = new Float32Array(pos.count * 3);
                        const T = new Float32Array(pos.count * 2);
                        const live = new Uint8Array(pos.count);
                        const kindOf = new Int8Array(pos.count);
                        for (let v = 0; v < pos.count; v++) {
                            const va = variant.getX(v);
                            let lx = pos.getX(v), ly = pos.getY(v), lz = pos.getZ(v);
                            let nx = nor.getX(v), ny = nor.getY(v), nz = nor.getZ(v);
                            let tu = uv.getX(v), tv = uv.getY(v);
                            live[v] = 1;
                            if (va > 0.5 && va < 2.5 && Math.abs(va - hanger[1]) > 0.5) live[v] = 0;
                            let isTag = false;
                            if (va > 0.5 && va < 2.5) {
                                lx = lx * span - hookShift;
                                nx /= Math.max(span, 0.05);
                            } else if (va > 2.5) {
                                if (tagSide[1] < 0.5) live[v] = 0;
                                const ca = Math.cos(tag[3]), sa = Math.sin(tag[3]);
                                const p1 = [lx, ly * ca - lz * sa, ly * sa + lz * ca];
                                const n1 = [nx, ny * ca - nz * sa, ny * sa + nz * ca];
                                const ct = Math.cos(tag[2]), st = Math.sin(tag[2]);
                                lx = p1[0] * ct + p1[2] * st - hookShift + tagSide[0];
                                ly = p1[1] + tag[0];
                                lz = -p1[0] * st + p1[2] * ct + tag[1];
                                nx = n1[0] * ct + n1[2] * st;
                                ny = n1[1];
                                nz = -n1[0] * st + n1[2] * ct;
                                const partId = aPart.getX(v);
                                if (partId > 1.5 && pos.getY(v) > -0.001) {
                                    lx = -hookShift + pos.getX(v);
                                    ly = tag[0] + 0.02;
                                    lz = pos.getZ(v) + 0.0035;
                                }
                                if (partId < 0.5) [tu, tv] = [cell[0] + tu * cell[2], cell[1] + tv * cell[3]];
                                else if (partId < 1.5) [tu, tv] = [back[0] + tu * back[2], back[1] + tv * back[3]];
                                else [tu, tv] = [str[0], str[1]];
                                isTag = true;
                            }
                            const nl = Math.hypot(nx, ny, nz) || 1;
                            P.set([lx, ly, lz], v * 3);
                            N.set([nx / nl, ny / nl, nz / nl], v * 3);
                            T.set([tu, tv], v * 2);
                            kindOf[v] = isTag ? 2 : metal && metal.getX(v) > 0.5 ? 1 : 0;
                        }
                        const one = new BufferGeometry();
                        one.setAttribute("position", new BufferAttribute(P, 3));
                        one.setAttribute("normal", new BufferAttribute(N, 3));
                        one.setAttribute("uv", new BufferAttribute(T, 2));
                        if (index) one.setIndex(index.clone());
                        const flat = one.toNonIndexed();
                        const idx = (k) => (index ? index.getX(k) : k);
                        ["wood", "chrome", "tag"].forEach((bucket, b) => {
                            const piece = filterTriangles(flat, (a) => {
                                const v0 = idx(a), v1 = idx(a + 1), v2 = idx(a + 2);
                                return live[v0] && live[v1] && live[v2] && kindOf[v0] === b;
                            });
                            if (piece.getAttribute("position").count) {
                                piece.applyMatrix4(m);
                                buckets[bucket].push(piece);
                            }
                        });
                    }
                    const grain = U.uGrain?.value;
                    const tagMap = U.uTagMap?.value;
                    if (buckets.wood.length) emit("rack", "hangers-wood", mergeGeometries(buckets.wood), std({ name: "hanger-maple", color: U.uColor?.value ?? 0xd9b68b, map: grain ? tex(grain, { alpha: false }) : null, roughness: 0.55 }), W, path);
                    if (buckets.chrome.length) emit("rack", "hangers-chrome", mergeGeometries(buckets.chrome), std({ name: "chrome", color: new Color(0.84, 0.86, 0.87), metalness: 1, roughness: 0.15 }), W, path);
                    if (buckets.tag.length) emit("rack", "price-tags", mergeGeometries(buckets.tag), std({ name: "kraft-tags", map: tex(tagMap, { alpha: true }), alphaTest: 0.5, doubleSided: true, roughness: 0.9 }), W, path);
                    continue;
                }

                // ── The rail's garments: the inflate vertex shader on the CPU ─
                if (material.isShaderMaterial && has("aFormA")) {
                    const vs = material.vertexShader;
                    const num = (re, fallback) => {
                        const m = vs.match(re);
                        return m ? parseFloat(m[1]) : fallback;
                    };
                    const FRAME_ASPECT = num(/#define FRAME_ASPECT ([\d.]+)/, 800 / 720);
                    const HANGER_Y = num(/#define HANGER_Y (-?[\d.]+)/, -0.083);
                    const HOOK_SHIFT = num(/#define HOOK_SHIFT (-?[\d.]+)/, 0.0115);
                    const uGrid = U.uGrid.value;
                    const shape = U.uShape.value;
                    const atlas = U.uAtlas.value;
                    const sharp = U.uSharp?.value;
                    const shapeAt = arraySampler(shape);
                    const atlasAlpha = arraySampler(atlas);
                    const side = g.getAttribute("side");
                    const uv = g.getAttribute("uv");
                    const grid = uGrid >= 40 ? "near" : "bunch";
                    for (const { i, m } of instanceMatrices(o)) {
                        const gA = instanceAttr(g, "aFormA", i);
                        const gB = instanceAttr(g, "aFormB", i);
                        const gM = instanceAttr(g, "aMotion", i);
                        const aTex = instanceAttr(g, "aTex", i);
                        if (gM[2] < 0.01) continue;
                        const layer = aTex[0];
                        const f = (u, v, ch) => shapeAt(clamp(u, 0, 1), 1 - clamp(v, 0, 1), layer, ch);
                        const clothPoint = (u, v, s) => {
                            const Wd = gA[0];
                            const H = Wd * FRAME_ASPECT;
                            const top = gA[1];
                            const squash = gB[2];
                            const fr = f(u, v, 0);
                            const fg = f(u, v, 1);
                            const d = fr * 0.1 * Wd;
                            const cell = Wd / uGrid;
                            const bandTo = Math.min(cell * 2.4, 0.042);
                            const band = smoothstep(Math.min(cell * 0.8, bandTo * 0.4), bandTo, d);
                            const t = gA[3] * squash * Math.pow(Math.max(fg, 0), 0.72) * band;
                            let x = (u - 0.5) * Wd;
                            let y = top - (1 - v) * H;
                            const ys = top - gA[2] * H;
                            const below = clamp((ys - y) / Math.max(H * (1 - gA[2]), 0.05), 0, 1);
                            const xn = clamp(x / 0.24, -1.7, 1.7);
                            const curve = -0.026 * xn * xn * mix(1, 0.35, below) * squash;
                            x *= 1 + gM[1] * below * below;
                            let z = (s < 0.5 ? t : -t * gB[3]) + curve + gM[0] * below * below;
                            let h = y - ys;
                            const hood = gB[1];
                            const reach = gB[0] * Wd * mix(1.35, 1.12, hood);
                            const across = 1 - smoothstep(reach * 0.8, reach * 1.3, Math.abs(x));
                            const neck = across * smoothstep(ys - 0.022, ys + 0.004, y);
                            z = mix(z, z * 0.4 - 0.016, neck);
                            const span = gM[3];
                            if (span > 0) {
                                const a = Math.abs(x + HOOK_SHIFT) / (0.5 * span);
                                const ease = smoothstep(0.35, 0.85, a);
                                const barY = HANGER_Y - 0.046 * Math.pow(Math.min(a, 1), 1.7);
                                const barZ = -0.009 * a * a;
                                const halfDepth = 0.0055 + 0.0055 * ease + 0.0035;
                                const halfHeight = 0.0085 + 0.0035 * ease;
                                let k = smoothstep(0.3, 0.5, a) * (1 - smoothstep(1.0, 1.16, a));
                                k *= 1 - smoothstep(halfHeight + 0.004, halfHeight + 0.026, Math.abs(y - barY));
                                k *= smoothstep(0.003, 0.016, d);
                                z = s < 0.5 ? mix(z, Math.max(z, barZ + halfDepth), k) : mix(z, Math.min(z, barZ - halfDepth), k);
                            }
                            if (h > 0) {
                                h *= mix(0.45, 1, clamp((squash - 0.25) / 0.6, 0, 1) * hood + (1 - hood));
                                const backFace = gA[3] * gB[3] * squash;
                                const k = 1 / mix(0.05, clamp((backFace - 0.004) * 0.5, 0.016, 0.036), hood);
                                const most = mix(0.55, 3.0, hood) * across;
                                const arc = Math.min(h, most / k);
                                const a = k * arc;
                                const rest = h - arc;
                                const cy = Math.sin(a) / k + rest * Math.cos(a);
                                const cz = -(1 - Math.cos(a)) / k - rest * Math.sin(a);
                                const zp = -0.012;
                                const dz = z - zp;
                                y = ys + cy + dz * Math.sin(a);
                                z = zp + cz + dz * Math.cos(a);
                            }
                            return [x, y, z];
                        };
                        const snap = (u, v) => {
                            const Wd = gA[0];
                            const H = Wd * FRAME_ASPECT;
                            const cell = Wd / uGrid;
                            const d = f(u, v, 0) * 0.1 * Wd;
                            if (d <= 0 || d > cell * 0.8) return [u, v];
                            const ex = 1 / 180, ey = 1 / 200;
                            const gx = ((f(u + ex, v, 0) - f(u - ex, v, 0)) * 0.1 * Wd) / (2 * ex * Wd);
                            const gy = ((f(u, v + ey, 0) - f(u, v - ey, 0)) * 0.1 * Wd) / (2 * ey * H);
                            const gl2 = Math.hypot(gx, gy);
                            if (gl2 < 0.2) return [u, v];
                            return [u + (-gx / gl2) * d / Wd, v + (-gy / gl2) * d / H];
                        };
                        const n = uv.count;
                        const P = new Float32Array(n * 3);
                        const T = new Float32Array(n * 2);
                        const A = new Float32Array(n);
                        for (let v = 0; v < n; v++) {
                            const [su, sv] = snap(uv.getX(v), uv.getY(v));
                            P.set(clothPoint(su, sv, side.getX(v)), v * 3);
                            T.set([su, 1 - sv], v * 2);
                            A[v] = atlasAlpha(su, 1 - sv, aTex[1], 3);
                        }
                        const one = new BufferGeometry();
                        one.setAttribute("position", new BufferAttribute(P, 3));
                        one.setAttribute("uv", new BufferAttribute(T, 2));
                        one.setIndex(g.index.clone());
                        one.computeVertexNormals();
                        const idx = (k) => g.index.getX(k);
                        const flat = one.toNonIndexed();
                        const piece = filterTriangles(flat, (a) => A[idx(a)] > 0.02 || A[idx(a + 1)] > 0.02 || A[idx(a + 2)] > 0.02);
                        piece.applyMatrix4(m);
                        const useSharp = sharp && sharp.image?.depth > 0 && aTex[2] >= 0 && aTex[3] > 0.5 && sharp.image.data;
                        const picture = useSharp ? layerCanvas(sharp, aTex[2]) : layerCanvas(atlas, aTex[1]);
                        emit("rack", `garment-${grid}-${String(i).padStart(2, "0")}`, piece, std({ name: `garment-${grid}-${String(i).padStart(2, "0")}`, map: canvasTex(picture, { flipY: false, alpha: true }), alphaTest: 0.5, doubleSided: true, roughness: 0.9 }), W, path, { picture: `${picture.width}x${picture.height}`, atlasLayer: aTex[1], sold: true, note: "shape from a CPU port of materials/garment-inflate's vertex shader" });
                    }
                    continue;
                }

                // ── The accessory wall's pieces: the puffed card shader on the CPU ─
                if (material.isShaderMaterial && has("aShape") && has("aLayer")) {
                    const atlas = U.uAtlas.value;
                    const lod = Math.round(U.uThickLod?.value ?? 3);
                    const thick = arraySampler(atlas, lod);
                    const alphaAt = arraySampler(atlas, 0);
                    const side = g.getAttribute("side");
                    const uv = g.getAttribute("uv");
                    for (const { i, m } of instanceMatrices(o)) {
                        const gShape = instanceAttr(g, "aShape", i);
                        const gMisc = instanceAttr(g, "aMisc", i);
                        const tint = instanceAttr(g, "aTint", i);
                        const layer = instanceAttr(g, "aLayer", i)[0];
                        const thickAt = (u, v) => thick(clamp(u, 0, 1), 1 - clamp(v, 0, 1), layer, 3);
                        const clothPoint = (u, v, s) => {
                            const L = gShape[0], yTop = gShape[1], pivot = gShape[2], fold = gShape[3];
                            const bulge = gMisc[0], flare = gMisc[1], shaping = 1 - gMisc[2];
                            const t = 1 - v;
                            const puff = smoothstep(0.46, 0.94, thickAt(u, v));
                            const below = clamp((t - pivot) / Math.max(1 - pivot, 0.05), 0, 1);
                            const x = (u - 0.5) * L * (1 + flare * below * below);
                            const facing = s < 0.5 ? 1 : -0.8;
                            const curve = -0.2 * L * (u - 0.5) * (u - 0.5) * shaping;
                            const belly = (0.014 * Math.sin(Math.PI * below) - 0.012 * below * below) * shaping;
                            let z = bulge * puff * facing + curve + belly;
                            let y = yTop - t * L;
                            if (fold > 1.5) report.warnings.push("accessory with a hood fold: not ported, left unrolled");
                            return [x, y, z];
                        };
                        const n = uv.count;
                        const P = new Float32Array(n * 3);
                        const T = new Float32Array(n * 2);
                        const A = new Float32Array(n);
                        for (let v = 0; v < n; v++) {
                            const u0 = uv.getX(v), v0 = uv.getY(v);
                            P.set(clothPoint(u0, v0, side.getX(v)), v * 3);
                            T.set([u0, 1 - v0], v * 2);
                            A[v] = alphaAt(u0, 1 - v0, layer, 3);
                        }
                        const one = new BufferGeometry();
                        one.setAttribute("position", new BufferAttribute(P, 3));
                        one.setAttribute("uv", new BufferAttribute(T, 2));
                        one.setIndex(g.index.clone());
                        one.computeVertexNormals();
                        const flat = one.toNonIndexed();
                        const idx = (k) => g.index.getX(k);
                        const sideOfTri = (a) => side.getX(idx(a));
                        const keep = (a) => A[idx(a)] > 0.02 || A[idx(a + 1)] > 0.02 || A[idx(a + 2)] > 0.02;
                        const front = filterTriangles(flat, (a) => keep(a) && sideOfTri(a) < 0.5);
                        const backSheet = filterTriangles(flat, (a) => keep(a) && sideOfTri(a) >= 0.5);
                        front.applyMatrix4(m);
                        backSheet.applyMatrix4(m);
                        const picture = layerCanvas(atlas, layer);
                        const tintSrgb = new Color(tint[0] * 0.9, tint[1] * 0.9, tint[2] * 0.9).getStyle();
                        const back = layerCanvas(atlas, layer, { tint: (() => { const c = new Color(tint[0] * 0.9, tint[1] * 0.9, tint[2] * 0.9); return [c.r, c.g, c.b].map((x) => Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055))); })() });
                        const tag = String(i).padStart(2, "0");
                        emit("accessory", `piece-${tag}`, front, std({ name: `accessory-${tag}`, map: canvasTex(picture, { flipY: false, alpha: true }), alphaTest: 0.5, doubleSided: true, roughness: 0.85 }), W, path, { picture: `${picture.width}x${picture.height}`, sold: true });
                        emit("accessory", `piece-${tag}-back`, backSheet, std({ name: `accessory-${tag}-back`, map: canvasTex(back, { flipY: false, alpha: true }), alphaTest: 0.5, doubleSided: true, roughness: 0.85 }), W, path, { tint: tintSrgb });
                    }
                    continue;
                }

                // ── The accessory board and its LED strips (one MeshBasic) ─────
                if (component === "accessory" && material.isMeshBasicMaterial && material.map && has("color") && !o.isInstancedMesh) {
                    const flat = g.index ? g.toNonIndexed() : g;
                    const col = flat.getAttribute("color");
                    const base = pick(flat, ["position", "normal", "uv"]);
                    const unlit = material.map.userData?.unlit;
                    if (!unlit) report.warnings.push("accessory board: no unlit picture, its painted light is still in the export");
                    const board = filterTriangles(base, (a) => col.getX(a) < 1.3);
                    const strips = filterTriangles(base, (a) => col.getX(a) >= 1.3);
                    const boardMap = unlit ? canvasTex(unlit, { alpha: false }) : tex(material.map, { alpha: false });
                    if (unlit) boardMap.flipY = material.map.flipY;
                    emit("accessory", "pegboard", board, std({ name: "pegboard-dark", map: boardMap, roughness: 0.85 }), W, path);
                    emit("accessory", "led-strips", strips, std({ name: "emit-led-warm", color: new Color(1, 0.95, 0.84), emissive: new Color(1, 0.95, 0.84), emissiveIntensity: 1.7, roughness: 0.5 }), W, path, { emitter: true });
                    continue;
                }

                // ── DVD cases: the amaray fragment shader's faces as uvs and colours ─
                if (material.name === "amaray-case" && o.isInstancedMesh) {
                    const Uc = uniformsOf(material);
                    const spineMap = Uc.uSpineMap?.value;
                    const coverMap = Uc.uCoverMap?.value;
                    const L = 0.19, Th = 0.014, Wd = 0.135;
                    const buckets = { spine: [], cover: [], plain: [] };
                    for (const { i, m } of instanceMatrices(o)) {
                        const spine = instanceAttr(g, "aSpine", i);
                        const cover = instanceAttr(g, "aCover", i);
                        const state = instanceAttr(g, "aCase", i);
                        const flat = pick(g, ["position", "normal", "uv"]).toNonIndexed();
                        const pos = flat.getAttribute("position");
                        const nor = flat.getAttribute("normal");
                        const n = pos.count;
                        const uvs = new Float32Array(n * 2);
                        const cols = new Float32Array(n * 3);
                        const kind = new Int8Array(n / 3);
                        const dim = mix(1, 0.22, state[0]);
                        for (let t = 0; t < n / 3; t++) {
                            const nn = new Vector3();
                            for (let k = 0; k < 3; k++) nn.add(new Vector3(nor.getX(t * 3 + k), nor.getY(t * 3 + k), nor.getZ(t * 3 + k)));
                            nn.normalize();
                            const plastic = 0.016 * (1 + state[2]);
                            for (let k = 0; k < 3; k++) {
                                const v = t * 3 + k;
                                const px = pos.getX(v), py = pos.getY(v), pz = pos.getZ(v);
                                let c = [plastic, plastic, plastic * 1.125];
                                let mapped = 0;
                                if (nn.z > 0.55) {
                                    if (spine[2] > 0) {
                                        const su = clamp(px / L + 0.5, 0.01, 0.99), sv = clamp(py / Th + 0.5, 0.01, 0.99);
                                        uvs.set([spine[0] + su * spine[2], spine[1] + sv * spine[3]], v * 2);
                                        mapped = 1;
                                    } else {
                                        const pick2 = ((state[2] * 13.7 + 0.5) % 1 + 1) % 1;
                                        if (pick2 > 0.16) {
                                            const tone = pick2 > 0.88 ? [0.42, 0.38, 0.3] : pick2 > 0.76 ? [0.26, 0.05, 0.05] : pick2 > 0.64 ? [0.05, 0.09, 0.2] : pick2 > 0.52 ? [0.17, 0.19, 0.11] : pick2 > 0.4 ? [0.2, 0.2, 0.21] : pick2 > 0.28 ? [0.03, 0.03, 0.035] : [0.36, 0.14, 0.04];
                                            const edge = Math.abs(px) <= L / 2 - 0.004 && Math.abs(py) <= Th / 2 - 0.0015 ? 1 : 0;
                                            c = c.map((x, j) => mix(x, tone[j], edge));
                                        }
                                    }
                                } else if (nn.y > 0.55) {
                                    if (cover[2] > 0) {
                                        const cu = clamp(0.5 - pz / Wd, 0.004, 0.996), cv = clamp(0.5 - px / L, 0.004, 0.996);
                                        uvs.set([cover[0] + cu * cover[2], cover[1] + cv * cover[3]], v * 2);
                                        mapped = 2;
                                    } else if (spine[2] > 0) c = [0.03, 0.03, 0.032];
                                } else if (nn.y < -0.55 && spine[2] > 0) c = [0.026, 0.026, 0.028];
                                else if (Math.abs(nn.x) > 0.55) c = c.map((x) => x * 0.55);
                                cols.set(c.map((x) => x * dim), v * 3);
                                if (k === 0) kind[t] = mapped;
                            }
                        }
                        flat.setAttribute("uv", new BufferAttribute(uvs, 2));
                        flat.setAttribute("color", new BufferAttribute(cols, 3));
                        for (const [b, key] of [[1, "spine"], [2, "cover"], [0, "plain"]]) {
                            const piece = filterTriangles(flat, (a) => kind[a / 3] === b);
                            if (piece.getAttribute("position").count) {
                                piece.applyMatrix4(m);
                                buckets[key].push(piece);
                            }
                        }
                    }
                    if (buckets.spine.length) emit("dvd", "case-spines", mergeGeometries(buckets.spine), std({ name: "dvd-spine-atlas", map: tex(spineMap), roughness: 0.22 }), W, path, { sold: true });
                    if (buckets.cover.length) emit("dvd", "case-sleeves", mergeGeometries(buckets.cover), std({ name: "dvd-sleeve-atlas", map: tex(coverMap), roughness: 0.22 }), W, path, { sold: true });
                    if (buckets.plain.length) emit("dvd", "case-plastic", mergeGeometries(buckets.plain), std({ name: "dvd-case-plastic", vertexColors: true, roughness: 0.62 }), W, path, { albedo: "amaray shader colours" });
                    continue;
                }

                // ── Instanced atlas quads: covers, dividers, the counter display's faces ─
                if (has("coverRect") && o.isInstancedMesh) {
                    const faceSource = g.getAttribute("faceSource");
                    const sources = faceSource ? [0, 1] : [0];
                    for (const source of sources) {
                        // This source's live instances, each quad's 0…1 uv mapped into its rect
                        const keepers = instanceMatrices(o).filter(({ i }) => !faceSource || Math.round(instanceAttr(g, "faceSource", i)[0]) === source);
                        const parts = keepers.map(({ i, m }) => {
                            const one = pick(g, ["position", "normal", "uv"]);
                            const r = instanceAttr(g, "coverRect", i);
                            const uv = one.getAttribute("uv");
                            for (let v = 0; v < uv.count; v++) uv.setXY(v, r[0] + uv.getX(v) * r[2], r[1] + uv.getY(v) * r[3]);
                            one.applyMatrix4(m);
                            return one.index ? one.toNonIndexed() : one;
                        });
                        const geo = parts.length ? mergeGeometries(parts) : null;
                        if (!geo) continue;
                        const map = source === 1 ? uniformsOf(material).printMap?.value : material.map;
                        const isDivider = material.alphaTest > 0 && !faceSource;
                        const part = component === "crate" ? (isDivider ? "dividers" : "covers") : source === 1 ? "new-stickers" : "covers";
                        emit(component, part, geo, std({ name: `${component}-${part}`, map: tex(map, { alpha: material.alphaTest > 0 || source === 1 ? true : null }), alphaTest: material.alphaTest || (source === 1 ? 0.5 : 0), doubleSided: sideOf(material), roughness: 0.45 }), W, path, { sold: part === "covers" });
                    }
                    continue;
                }

                // ── The crate's case bodies: per-instance tint and accent ──────
                if (has("bodyMask") && o.isInstancedMesh) {
                    const mask = g.getAttribute("bodyMask");
                    const geo = flatten(o, ["position", "normal", "uv"], (one, i) => {
                        const tint = instanceAttr(g, "instanceTint", i);
                        const accent = instanceAttr(g, "instanceAccent", i);
                        const n = one.getAttribute("position").count;
                        const c = new Float32Array(n * 3);
                        const idx = one.index;
                        for (let v = 0; v < n; v++) {
                            const k = mask.getX(v);
                            c.set([mix(tint[0], accent[0], k), mix(tint[1], accent[1], k), mix(tint[2], accent[2], k)], v * 3);
                        }
                        one.setAttribute("color", new BufferAttribute(c, 3));
                    });
                    emit("crate", "case-bodies", geo, std({ name: "crate-case-plastic", vertexColors: true, roughness: 0.35 }), W, path, { albedo: "instanceTint/instanceAccent" });
                    continue;
                }

                // ── Spray cans: the label atlas cell per instance ──────────────
                if (has("aCell") && o.isInstancedMesh && material.name?.startsWith("can")) {
                    const cols = parseFloat(material.defines?.CAN_COLS ?? "4");
                    const rows = parseFloat(material.defines?.CAN_ROWS ?? "2");
                    const geo = flatten(o, ["position", "normal", "uv"], (one, i) => {
                        const cell = instanceAttr(g, "aCell", i);
                        const uv = one.getAttribute("uv");
                        for (let v = 0; v < uv.count; v++) uv.setXY(v, (cell[0] + 0.004 + uv.getX(v) * 0.992) / cols, (cell[1] + 0.004 + uv.getY(v) * 0.992) / rows);
                    });
                    emit("cans", "bodies", geo, std({ name: "can-tinplate", map: tex(material.map), roughnessMap: tex(material.roughnessMap, { colorSpace: THREE.NoColorSpace, alpha: false }), metalnessMap: tex(material.metalnessMap, { colorSpace: THREE.NoColorSpace, alpha: false }), roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.12 }), W, path);
                    continue;
                }

                // ── Everything else, by material family ────────────────────────
                const albedoTrack = g.userData?.albedo;
                const names = ["position", "normal", "uv"];
                let geometry;
                let colorNote = "none";
                if (o.isInstancedMesh) {
                    const ic = o.instanceColor;
                    const keepVc = material.isMeshMatcapMaterial && has("color");
                    geometry = flatten(o, keepVc ? [...names, "color"] : names, (one, i) => {
                        if (ic) {
                            const rgb = [ic.array[i * 3], ic.array[i * 3 + 1], ic.array[i * 3 + 2]];
                            if (keepVc) {
                                const c = one.getAttribute("color");
                                for (let v = 0; v < c.count; v++) c.setXYZ(v, c.getX(v) * rgb[0], c.getY(v) * rgb[1], c.getZ(v) * rgb[2]);
                            } else fillColor(one, rgb);
                        }
                    });
                    colorNote = ic ? "instanceColor" : keepVc ? "paint colours" : "none";
                } else {
                    geometry = pick(g, names);
                    if (albedoTrack) {
                        const flat = geometry.index ? geometry.toNonIndexed() : geometry;
                        geometry = flat;
                        geometry.setAttribute("color", new BufferAttribute(Float32Array.from(albedoTrack), 3));
                        colorNote = "PartBuilder unlit track";
                    } else if (material.isMeshMatcapMaterial && has("color")) {
                        geometry.setAttribute("color", g.getAttribute("color").clone());
                        colorNote = "paint colours";
                    }
                }
                if (!geometry) {
                    exclude(o, path, "every instance hidden (zero-scale matrices), e.g. the changer's discs with none loaded");
                    continue;
                }
                const vc = !!geometry.getAttribute("color");
                let mat;
                let part = material.name || "mesh";
                const extra = { albedo: colorNote };
                if (material.isMeshMatcapMaterial) {
                    const chrome = !material.map;
                    part = chrome ? "chrome" : o.isInstancedMesh ? (o.count === 3 ? "satin-trays" : "satin-cones") : "satin";
                    mat = std({ name: `${component}-${part}`, map: material.map ? tex(material.map, { alpha: false }) : null, vertexColors: vc, metalness: chrome ? 1 : 0.55, roughness: chrome ? 0.12 : 0.4, doubleSided: sideOf(material) });
                } else if (material.isMeshBasicMaterial) {
                    const lcd = material.toneMapped === false && !material.transparent && material.map && !material.alphaTest && component === "stereo";
                    if (lcd) {
                        part = "lcd";
                        mat = std({ name: "stereo-vfd-emissive", color: 0x000000, emissive: 0xffffff, emissiveMap: tex(material.map, { alpha: false }), emissiveIntensity: 1, roughness: 0.2 });
                        extra.emitter = true;
                    } else {
                        part = material.alphaTest ? "discs" : material.transparent ? "print" : material.map ? "printed" : "plain";
                        if (component === "crate" && material.map && !o.isInstancedMesh) part = "box";
                        if (component === "crate" && material.map && o.isInstancedMesh) part = "flaps";
                        if (component === "newrelease" && o.isInstancedMesh && !material.map) part = "case-bodies";
                        if ((component === "crt" || component === "dvd") && material.transparent) part = "decals";
                        mat = std({ name: `${component}-${part}`, color: material.color, map: tex(material.map), alphaTest: material.alphaTest, transparent: material.transparent && !material.alphaTest, doubleSided: sideOf(material), vertexColors: vc && colorNote !== "none", roughness: 0.7 });
                        if (!vc && has("color")) extra.albedo = material.vertexColors ? "dropped (baked light)" : "unused by the material";
                    }
                } else {
                    // Standard / Physical / Lambert, with or without onBeforeCompile
                    const physicalCoat = material.isMeshPhysicalMaterial && material.clearcoat > 0;
                    if (!albedoTrack && !o.isInstancedMesh && has("color") && material.vertexColors) extra.albedo = "dropped (not albedo)";
                    if (material.onBeforeCompile && material.onBeforeCompile.toString().length > 30) extra.obc = "dropped";
                    part = material.name || (o.isInstancedMesh ? "instances" : vc ? "body" : "mesh");
                    if (component === "cans" && material.name === "can-plastic") part = g.getAttribute("position").count > 1000 ? "caps" : "actuators";
                    if (component === "book" && material.name === "binding") part = "binding";
                    if (component === "magazine") part = "cover";
                    if (vc && colorNote === "PartBuilder unlit track") part = component === "crt" ? "set-and-stand" : component === "dvd" ? "tower-body" : component === "newrelease" ? "stand" : component === "accessory" ? "shelves-frame" : "body";
                    mat = std({
                        name: `${component}-${material.name || part}`,
                        color: material.color,
                        map: tex(material.map),
                        roughness: material.roughness ?? 0.8,
                        metalness: material.metalness ?? 0,
                        roughnessMap: material.roughnessMap ? tex(material.roughnessMap, { colorSpace: THREE.NoColorSpace, alpha: false }) : null,
                        metalnessMap: material.metalnessMap ? tex(material.metalnessMap, { colorSpace: THREE.NoColorSpace, alpha: false }) : null,
                        transparent: material.transparent && !material.alphaTest,
                        alphaTest: material.alphaTest,
                        doubleSided: sideOf(material),
                        vertexColors: vc,
                        clearcoat: physicalCoat ? material.clearcoat : 0,
                        clearcoatRoughness: material.clearcoatRoughness,
                    });
                    // A small emissive 'lift' (the book's cloth, the paper) is the room's fake fill, not a light: dropped
                    if (material.emissive && material.emissive.getHex() !== 0) extra.emissiveLift = "dropped";
                    if (material.normalMap) {
                        mat.normalMap = tex(material.normalMap, { colorSpace: THREE.NoColorSpace, alpha: false });
                        if (mat.normalMap) mat.normalScale.copy(material.normalScale);
                    }
                }
                emit(component, part, geometry, mat, W, path, extra);
            } catch (error) {
                report.warnings.push(`${path}: ${error.message}`);
                exclude(o, path, `export failed: ${error.message}`);
            }
        }

        report.camera = { position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov, aspect: camera.aspect, near: camera.near, far: camera.far };
        report.totalTris = report.nodes.reduce((s, n) => s + n.tris, 0);
        if (options.dryRun) return { report };

        const exporter = new GLTFExporter();
        const glb = await exporter.parseAsync(out, { binary: true, onlyVisible: true, maxTextureSize: options.maxTextureSize ?? 4096 });
        const bytes = new Uint8Array(glb);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        window.__bakeGlb = btoa(binary);
        report.glbBytes = bytes.length;
        return { report, base64Length: window.__bakeGlb.length };
    };
    return "export function ready";
})();
