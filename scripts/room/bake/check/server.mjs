// Static server for the bake's viewer check (port 3491). Read-only:
//   node server.mjs <out/site> <export dir>
//   /three/  the repo's node_modules/three      /bake/  scripts/room/bake (lightmap-material.mjs)
//   /site/   the packer's flat folder (out/site) /export/ export_baked.py's folder (posters-placements.json)
//   /        this folder
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, "../../../..");
const [siteDir, exportDir] = process.argv.slice(2);
const PORT = Number(process.env.VIEWER_PORT ?? 3491); // another port when 3491 is taken
const roots = { "/three/": REPO + "/node_modules/three/", "/bake/": path.resolve(HERE, "..") + "/", "/site/": siteDir + "/", "/export/": exportDir + "/", "/": HERE + "/" };
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".ktx2": "image/ktx2", ".json": "application/json", ".png": "image/png" };
http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const prefix = Object.keys(roots).find((p) => url.startsWith(p));
    const file = path.normalize(roots[prefix] + url.slice(prefix.length));
    if (!file.startsWith(path.normalize(roots[prefix])) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end("404 " + url);
        return;
    }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
}).listen(PORT, "127.0.0.1", () => console.log(`viewer on http://127.0.0.1:${PORT}`));
