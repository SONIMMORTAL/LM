#!/usr/bin/env node
// Lossless tidy of the room export: name every mesh after its node (Blender names mesh data
// from it), merge identical materials, textures and accessors, and index the geometry (weld:
// only bit-identical vertices merge). Uses the glTF Transform SDK that ships with the CLI.
//
//   node scripts/room/bake/tidy-glb.mjs in.glb [out.glb]   (out defaults to in)
import { createRequire } from "node:module";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SDK = process.env.GLTF_TRANSFORM_HOME ?? join(homedir(), ".local/opt/gltf-transform-4.5.1");
const require = createRequire(join(SDK, "package.json"));
const { NodeIO } = await import(require.resolve("@gltf-transform/core"));
const { ALL_EXTENSIONS } = await import(require.resolve("@gltf-transform/extensions"));
const { dedup, weld, prune } = await import(require.resolve("@gltf-transform/functions"));

const [input, output = input] = process.argv.slice(2);
if (!input) {
    console.error("usage: tidy-glb.mjs in.glb [out.glb]");
    process.exit(1);
}
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const document = await io.read(input);
const before = statSync(input).size;
for (const node of document.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (mesh && !mesh.getName()) mesh.setName(node.getName());
}
await document.transform(dedup(), weld(), prune());
await io.write(output, document);
const root = document.getRoot();
console.log(
    JSON.stringify({
        bytesBefore: before,
        bytesAfter: statSync(output).size,
        meshes: root.listMeshes().length,
        materials: root.listMaterials().length,
        textures: root.listTextures().length,
    })
);
