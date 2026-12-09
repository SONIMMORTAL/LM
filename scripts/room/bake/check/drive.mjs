// Drives viewer.mjs (port 3491) in headless Chrome (CDP 9491, ANGLE Metal, throwaway profile).
//   node drive.mjs <profileRoot> <shotsDir> [tiers] [all|full|grey|none] [<export>/posters-placements.json]
// Per tier: the first frame at the desktop overview, the upgrade, then every pose of
// poses.json (full; grey for the tier comparison), High graded at the look-dev
// poses, the site-lights on/off proof, and the sticker crops (High, Low). Writes PNGs and results.json.
import { launch, newPage } from "../cdp.mjs";
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const POSES = JSON.parse(fs.readFileSync(path.join(HERE, "poses.json")));
const [profileRoot, shots, tiersArg = "high,mid-desktop,mid-phone,low", planArg = "all", placementsFile] = process.argv.slice(2);
const tiers = tiersArg.split(",");
const LOOK = ["desktop_overview", "phone_overview", "detail_screen_wall"];
const ALL = Object.keys(POSES);
const STICKER_ARTS = ["sticker-hello", "tag-shadow", "tag-oso", "loaf-tag", "loaf-films-tag"];
const results = { tiers: {} };
const PORT = Number(process.env.VIEWER_PORT ?? 3491); // as server.mjs
const browser = await launch({ port: Number(process.env.VIEWER_CDP_PORT ?? 9491), profileRoot });
try {
    for (const tier of tiers) {
        const dir = path.join(shots, tier);
        fs.mkdirSync(dir, { recursive: true });
        const R = (results.tiers[tier] = { shots: 0 });
        const page = await newPage(browser, { width: 1440, height: 900 });
        await page.s("Page.navigate", { url: `http://127.0.0.1:${PORT}/index.html?tier=${tier}` });
        if (!(await page.waitFor("window.pvReady === true", 60000))) throw new Error(`${tier}: viewer did not start: ` + page.logs.join("\n"));
        R.gl = await page.evaluate("window.pv.gl()");
        R.load = await page.evaluate("window.pv.load()");
        const save = (name, url) => {
            fs.writeFileSync(path.join(dir, name), Buffer.from(url.split(",")[1], "base64"));
            R.shots++;
        };
        const shot = async (pose, mode, opts = {}, name = `${pose}-${mode}.png`) => save(name, await page.evaluate(`window.pv.renderMode(${JSON.stringify(POSES[pose])}, "${mode}", ${JSON.stringify(opts)})`));
        await shot("desktop_overview", "full", {}, "desktop_overview-first.png");
        await shot("desktop_overview", "grey", {}, "desktop_overview-first-grey.png");
        R.firstCalls = await page.evaluate("window.pv.info()");
        R.upgrade = await page.evaluate("window.pv.upgrade()");
        if (planArg === "all" || planArg === "full") for (const p of ALL) await shot(p, "full");
        if (planArg === "all" || planArg === "grey") for (const p of ALL) await shot(p, "grey");
        if (planArg === "all") {
            await shot("desktop_overview", "full", { siteLights: false }, "desktop_overview-nositelights.png");
            await shot("desktop_overview", "full", { energy: false }, "desktop_overview-noenergy.png");
            await shot("desktop_overview", "albedo");
            if (tier === "high") for (const p of LOOK) await shot(p, "full", { grade: true }, `${p}-graded.png`);
            await shot("desktop_overview", "full", { g1: 0.38, g2: 0.68, c3: [0.2, 0.35, 2.2] }, "desktop_overview-flicker.png");
            R.calls = await page.evaluate("window.pv.info()");
            if (tier === "high" || tier === "low") {
                const pl = JSON.parse(fs.readFileSync(placementsFile)).placements.filter((p) => STICKER_ARTS.includes(p.art));
                fs.mkdirSync(path.join(dir, "stickers"), { recursive: true });
                for (const p of pl) fs.writeFileSync(path.join(dir, "stickers", `crop-${p.placement}-${p.art}.png`), Buffer.from((await page.evaluate(`window.pv.crop(${JSON.stringify(p)})`)).split(",")[1], "base64"));
                R.stickers = pl.length;
            }
        }
        R.summary = await page.evaluate("window.pv.summary()");
        R.logs = page.logs.slice(0, 40);
        await browser.send("Target.closeTarget", { targetId: page.targetId });
        console.log(tier, "done", R.shots, "shots", JSON.stringify(R.gl));
    }
} finally {
    results.profile_removed = await browser.close();
}
fs.writeFileSync(path.join(shots, "results.json"), JSON.stringify(results, null, 1));
console.log("profile removed:", results.profile_removed);
