#!/usr/bin/env node
// Export the live 3D room as a Blender-ready GLB (phase 2 of docs/head-and-shoulders-plan.md:
// "Scene from code"), plus a screenshot of the live room from the desktop overview for the
// framing check.
//
// It drives a SCRATCH build of the site that has the export hook applied (export-hook.patch,
// or apply-export-hook.py: PartBuilder's unlit albedo track and part tags, unlit copies of the
// two pictures with painted light, named component groups, window.__roomExport). Never apply
// the hook to the repo itself, and never build in the repo while something else uses its .next.
//
//   # 1. scratch copy (APFS clone), hook, build, serve
//   REPO=$(pwd); S=/path/to/scratch/site
//   mkdir -p $S && for f in $(ls -A $REPO); do case $f in .git|.next|.env.local|local-assets) ;; *) cp -c -R $REPO/$f $S/;; esac; done
//   python3 scripts/room/bake/apply-export-hook.py $S
//   cp $REPO/.env.local $S/   # next build needs the Supabase/Sanity env; delete it afterwards
//   (cd $S && npx next build && npx next start -p 3471 &)
//   # 2. export (headless Chrome on 9471, throwaway profile, muted); tidy-glb.mjs runs at the end
//   node scripts/room/bake/export-room.mjs --url http://127.0.0.1:3471 --port 9471 \
//        --out local-assets/room/blender/export/room-export.glb --shot /tmp/live-overview.png
//   # 3. the spec, then the Blender check and the side by side
//   node scripts/room/bake/write-spec.mts
//   "/Applications/Blender 5.2.app/Contents/MacOS/Blender" -b --factory-startup -P scripts/room/bake/blender_check_export.py -- \
//        --glb local-assets/room/blender/export/room-export.glb --spec local-assets/room/blender/export/room-spec.json \
//        --render /tmp/blender-overview.png --engine ALBEDO
//   NODE_PATH=node_modules node scripts/room/bake/side-by-side.mjs /tmp/live-overview.png /tmp/blender-overview.png /tmp/overview
//   # 4. stop the server, delete $S (and its .env.local)
//
// Output: the GLB, <out>.report.json (every node, what was left out and why, the live camera),
// and the screenshot (canvas only: the HUD is hidden for it).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, newPage, sleep } from "./cdp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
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
const OUT = args.out ?? join(here, "../../../local-assets/room/blender/export/room-export.glb");
const SHOT = args.shot ?? null;
const WIDTH = Number(args.width ?? 1440);
const HEIGHT = Number(args.height ?? 900);
const PROFILE_ROOT = args.profileRoot ?? undefined;

/** Lights.tsx TUBE_FIXTURES, named for the export (the tubes are split per fixture) */
const FIXTURES = [
    { id: "tube-1-over-crate", centre: [3.0, 2.9, 0.6] },
    { id: "tube-2-over-stereo", centre: [0, 2.9, -2.45] },
    { id: "tube-3-over-rack-failing", centre: [-3.0, 2.9, -1.3] },
    { id: "tube-4-over-counter", centre: [-3.15, 2.9, 1.25] },
    { id: "tube-5-inside-shutter", centre: [1.3, 2.9, 2.4] },
];

const browser = await launch({ port: PORT, profileRoot: PROFILE_ROOT });
try {
    const page = await newPage(browser, { width: WIDTH, height: HEIGHT });
    await page.s("Page.addScriptToEvaluateOnNewDocument", { source: "try{sessionStorage.setItem('hasSeenIntro','1')}catch(e){}" });
    await page.s("Page.navigate", { url: `${BASE}/?room=1&quality=high&debug=room` });
    if (!(await page.waitFor("!!(window.__roomExport && window.__roomExport.store.getState().ready)", 120000))) throw new Error("the room never became ready (is the export hook applied?)");
    // Every zone mounted (they load at the first idle moment after the shutter lifts)
    const zonesIn = await page.waitFor(
        `(() => { const s = window.__roomExport.get().scene; const want = new Set(['zone-rack','zone-tv','black-book-root','magazine-root','spray-cans']); s.traverse(o => want.delete(o.name)); return want.size === 0; })()`,
        90000
    );
    if (!zonesIn) throw new Error("the zones never loaded");
    // Pictures in: the poster atlas, the wall screen's still, the garments' atlas layers
    await page.waitFor(
        `(() => { const s = window.__roomExport.get().scene; let posters = false, still = false; s.traverse(o => { const m = o.material; if (!m) return; if (m.transparent && m.map && m.map.image && m.map.image.width >= 1024 && o.parent && o.parent.name === 'shell') posters = true; if (m.name === 'wall-screen' && m.uniforms.uStill.value) still = true; }); return posters && still; })()`,
        60000
    );
    await sleep(Number(args.settle ?? 12000));
    const state = await page.evaluate(`(() => { const s = window.__roomExport.store.getState(); return { station: s.station, tier: s.tier, ready: s.ready, isPhone: s.isPhone }; })()`);
    console.log("room", JSON.stringify(state));

    // The live room from the overview, canvas only
    if (SHOT) {
        await page.evaluate(`(() => { const st = document.createElement('style'); st.id = 'bake-hide-hud'; st.textContent = 'body *:not(canvas) { visibility: hidden !important; } canvas { visibility: visible !important; }'; document.head.appendChild(st); window.__roomExport.get().invalidate(); return true; })()`);
        await sleep(800);
        mkdirSync(dirname(SHOT), { recursive: true });
        await page.shot(SHOT);
        console.log("screenshot", SHOT);
    }

    // The export
    await page.evaluate(readFileSync(join(here, "export-inpage.js"), "utf8"));
    const result = await page.evaluate(`window.__bakeExport(${JSON.stringify({ fixtures: FIXTURES, wallScreen: { picture: { width: 1.4, height: 0.7875 } }, maxTextureSize: 4096 })})`);
    const { report, base64Length } = result;
    const chunks = [];
    const STEP = 4 * 1024 * 1024;
    for (let i = 0; i < base64Length; i += STEP) chunks.push(await page.evaluate(`window.__bakeGlb.slice(${i}, ${i + STEP})`));
    const glb = Buffer.from(chunks.join(""), "base64");
    if (glb.length !== report.glbBytes) throw new Error(`GLB size mismatch ${glb.length} vs ${report.glbBytes}`);
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, glb);
    // Lossless tidy: mesh names, merged duplicates, indexed geometry
    const tidy = spawnSync(process.execPath, [join(here, "tidy-glb.mjs"), OUT], { encoding: "utf8" });
    if (tidy.status !== 0) throw new Error(`tidy-glb failed: ${tidy.stderr}`);
    report.tidy = JSON.parse(tidy.stdout.trim().split("\n").pop());
    console.log("tidy", JSON.stringify(report.tidy));
    report.room = state;
    report.viewport = { width: WIDTH, height: HEIGHT, dpr: 1 };
    report.exportedAt = new Date().toISOString();
    writeFileSync(OUT.replace(/\.glb$/, ".report.json"), JSON.stringify(report, null, 1));
    console.log(`glb ${OUT} ${(report.tidy.bytesAfter / 1048576).toFixed(1)} MB (${(glb.length / 1048576).toFixed(1)} MB before tidy), ${report.nodes.length} nodes, ${report.totalTris} triangles, ${report.excluded.length} left out`);
    if (report.warnings.length) console.log("warnings:\n  " + [...new Set(report.warnings)].join("\n  "));
    const errors = page.logs.filter((l) => /error|exception/i.test(l));
    if (errors.length) console.log("page errors:\n  " + errors.slice(0, 10).join("\n  "));
} finally {
    const gone = await browser.close();
    console.log("chrome closed, profile removed:", gone);
}
