#!/usr/bin/env node
// Side by side (and a 50/50 overlay with the edges of both) of the live room and a Blender
// render from the same camera, for the framing check.
//
//   NODE_PATH=$PWD/node_modules node scripts/room/bake/side-by-side.mjs live.png blender.png out-prefix
//
// Writes <out-prefix>-side-by-side.png (labelled), <out-prefix>-overlay.png and prints the
// mean edge offset: where the live picture has an edge, how far (px) the nearest Blender edge is.
import sharp from "sharp";

const [live, blender, prefix] = process.argv.slice(2);
if (!prefix) {
    console.error("usage: side-by-side.mjs live.png blender.png out-prefix");
    process.exit(1);
}
const W = 1440;
const H = 900;
const load = (path) => sharp(path).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();
const [a, b] = await Promise.all([load(live), load(blender)]);

const label = (text) =>
    Buffer.from(`<svg width="${W}" height="56"><rect width="100%" height="100%" fill="#111"/><text x="20" y="38" font-family="Helvetica" font-size="28" fill="#fff">${text}</text></svg>`);
await sharp({ create: { width: W * 2 + 16, height: H + 56, channels: 3, background: "#111" } })
    .composite([
        { input: label("LIVE ROOM (site, High, 1440x900)"), left: 0, top: 0 },
        { input: label("BLENDER (room-export.glb, camera from room-spec.json)"), left: W + 16, top: 0 },
        { input: await sharp(a, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer(), left: 0, top: 56 },
        { input: await sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer(), left: W + 16, top: 56 },
    ])
    .png()
    .toFile(`${prefix}-side-by-side.png`);

// Edges (Sobel on luma), thresholded
function edges(buf) {
    const luma = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) luma[i] = 0.299 * buf[i * 3] + 0.587 * buf[i * 3 + 1] + 0.114 * buf[i * 3 + 2];
    const out = new Uint8Array(W * H);
    for (let y = 1; y < H - 1; y++)
        for (let x = 1; x < W - 1; x++) {
            const p = (dx, dy) => luma[(y + dy) * W + x + dx];
            const gx = p(1, -1) + 2 * p(1, 0) + p(1, 1) - p(-1, -1) - 2 * p(-1, 0) - p(-1, 1);
            const gy = p(-1, 1) + 2 * p(0, 1) + p(1, 1) - p(-1, -1) - 2 * p(0, -1) - p(1, -1);
            out[y * W + x] = Math.hypot(gx, gy) > 120 ? 1 : 0;
        }
    return out;
}
const ea = edges(a);
const eb = edges(b);
// Overlay: the live picture dimmed, live edges red, Blender edges cyan, both white
const overlay = Buffer.alloc(W * H * 3);
for (let i = 0; i < W * H; i++) {
    const g = Math.round((0.299 * a[i * 3] + 0.587 * a[i * 3 + 1] + 0.114 * a[i * 3 + 2]) * 0.35);
    let rgb = [g, g, g];
    if (ea[i] && eb[i]) rgb = [255, 255, 255];
    else if (ea[i]) rgb = [255, 60, 60];
    else if (eb[i]) rgb = [60, 230, 255];
    overlay.set(rgb, i * 3);
}
await sharp(overlay, { raw: { width: W, height: H, channels: 3 } }).png().toFile(`${prefix}-overlay.png`);

// Distance from each live edge pixel to the nearest Blender edge (capped search radius)
const R = 12;
let sum = 0;
let n = 0;
let within2 = 0;
for (let y = R; y < H - R; y += 2)
    for (let x = R; x < W - R; x += 2) {
        if (!ea[y * W + x]) continue;
        let best = R + 1;
        for (let dy = -R; dy <= R && best > 0; dy++)
            for (let dx = -R; dx <= R; dx++) {
                if (eb[(y + dy) * W + x + dx]) {
                    const d = Math.hypot(dx, dy);
                    if (d < best) best = d;
                }
            }
        sum += best;
        n++;
        if (best <= 2) within2++;
    }
console.log(JSON.stringify({ liveEdgePixelsSampled: n, meanDistancePx: +(sum / n).toFixed(2), shareWithin2px: +(within2 / n).toFixed(3), searchRadiusPx: R }));
