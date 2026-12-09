#!/usr/bin/env node
// Screenshots of the LIVE room at the look-dev cameras, for side-by-sides with the Blender stills
// (plan phase 2, look-dev). Drives a SCRATCH build with the export hook applied (see
// export-room.mjs for how to make one; never the repo itself), in its own headless Chrome on a
// fixed debugging port with a throwaway profile, muted.
//
//   node scripts/room/bake/live-shots.mjs --url http://127.0.0.1:3471 --port 9471 --out /tmp/live
//
// Writes, canvas only (the HUD hidden):
//   live-desktop_overview.png      1440 x 900, the site's own desktop overview (High, film look on)
//   live-phone_overview.png        390 x 844 at 3x (1170 x 2532), mobile + touch emulation: the
//                                  site's own phone overview (its own tier, no film look on phones)
//   live-detail_screen_wall.png    1600 x 1000: the room frozen and drawn once through a camera at
//                                  CAM_detail_screen_wall's pose (vertical FOV 45), straight to the
//                                  canvas and read back at once, so without the film look's passes
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, newPage, sleep } from "./cdp.mjs";

const args = Object.fromEntries(
    process.argv
        .slice(2)
        .join(" ")
        .split("--")
        .filter(Boolean)
        .map((kv) => {
            const [k, ...v] = kv.trim().split(" ");
            return [k, v.join(" ") || true];
        })
);
const BASE = args.url ?? "http://127.0.0.1:3471";
const PORT = Number(args.port ?? 9471);
const OUT = args.out ?? "/tmp/live";
const SETTLE = Number(args.settle ?? 12000);
mkdirSync(OUT, { recursive: true });

/** CAM_detail_screen_wall (build_scene.py), Blender Z-up -> three.js Y-up: (x, y, z) -> (x, z, -y) */
const DETAIL = { position: [-0.62, 1.66, 0.3], target: [-0.66, 1.98, -3.5], fov: 45 };

const HIDE_HUD = `(() => { const st = document.createElement('style'); st.id = 'bake-hide-hud'; st.textContent = 'body *:not(canvas) { visibility: hidden !important; } canvas { visibility: visible !important; }'; document.head.appendChild(st); return true; })()`;

async function openRoom(browser, viewport, quality) {
    const page = await newPage(browser, viewport);
    await page.s("Page.addScriptToEvaluateOnNewDocument", { source: "try{sessionStorage.setItem('hasSeenIntro','1')}catch(e){}" });
    const q = quality ? `&quality=${quality}` : "";
    await page.s("Page.navigate", { url: `${BASE}/?room=1${q}&debug=room` });
    if (!(await page.waitFor("!!(window.__roomExport && window.__roomExport.store.getState().ready)", 120000))) throw new Error("the room never became ready (is the export hook applied?)");
    await page.waitFor(
        `(() => { const s = window.__roomExport.get().scene; const want = new Set(['zone-rack','zone-tv','spray-cans']); s.traverse(o => want.delete(o.name)); return want.size === 0; })()`,
        90000
    );
    await sleep(SETTLE);
    const state = await page.evaluate(`(() => { const s = window.__roomExport.store.getState(); const c = window.__roomExport.get().camera; return { station: s.station, tier: s.tier, isPhone: s.isPhone, camera: { position: c.position.toArray(), fov: c.fov, aspect: c.aspect } }; })()`);
    return { page, state };
}

const browser = await launch({ port: PORT });
try {
    // Desktop overview, as the site shows it
    {
        const { page, state } = await openRoom(browser, { width: 1440, height: 900 }, "high");
        await page.evaluate(HIDE_HUD);
        await sleep(800);
        await page.shot(join(OUT, "live-desktop_overview.png"));
        console.log("desktop", JSON.stringify(state));
    }
    // Phone overview, as a phone gets it
    {
        const { page, state } = await openRoom(browser, { width: 390, height: 844, dpr: 3, mobile: true, touch: true }, null);
        await page.evaluate(HIDE_HUD);
        await sleep(800);
        await page.shot(join(OUT, "live-phone_overview.png"));
        console.log("phone", JSON.stringify(state));
    }
    // The detail camera: freeze the room and draw it once through our own camera
    {
        const { page, state } = await openRoom(browser, { width: 1600, height: 1000 }, "high");
        await page.evaluate(HIDE_HUD);
        const drawn = await page.evaluate(`(() => {
            const { THREE } = window.__roomExport;
            const st = window.__roomExport.get();
            st.setFrameloop('never');
            const cam = new THREE.PerspectiveCamera(${DETAIL.fov}, st.size.width / st.size.height, 0.05, 40);
            cam.position.set(${DETAIL.position.join(",")});
            cam.up.set(0, 1, 0);
            cam.lookAt(${DETAIL.target.join(",")});
            cam.updateMatrixWorld();
            cam.updateProjectionMatrix();
            st.gl.setRenderTarget(null);
            st.gl.render(st.scene, cam);
            // read back in the same task, before the browser presents (and clears) the buffer
            return { w: st.gl.domElement.width, h: st.gl.domElement.height, png: st.gl.domElement.toDataURL('image/png') };
        })()`);
        writeFileSync(join(OUT, "live-detail_screen_wall.png"), Buffer.from(drawn.png.split(",")[1], "base64"));
        console.log("detail", JSON.stringify({ state, w: drawn.w, h: drawn.h }));
    }
} finally {
    const gone = await browser.close();
    console.log("chrome closed, profile removed:", gone);
}
