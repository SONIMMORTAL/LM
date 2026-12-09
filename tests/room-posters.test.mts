import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { POSTER_ART, POSTER_ATLAS, POSTER_CELLS, POSTER_PLACEMENTS } from '../src/components/room/textures/poster-layout.ts';
import { KEEP_OUTS, ZONES } from '../scripts/room/posters-layout.mts';
import { paintProblems, paintReport } from '../scripts/room/posters-art.mts';
import { ROOM_EXCLUDED_PRINTS } from '../src/lib/room/blackbook.ts';
import { POSTER_RIGHTS_LABEL, wallArtSummary } from '../src/components/room/hud/posterCopy.ts';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

/** A placement's quad as a box on its wall: along range and height range (tilt included) */
function quadBounds(p: (typeof POSTER_PLACEMENTS)[number]) {
    const t = (Math.abs(p.tilt) * Math.PI) / 180;
    const w = p.w * Math.cos(t) + p.h * Math.sin(t);
    const h = p.w * Math.sin(t) + p.h * Math.cos(t);
    return { along: [p.along - w / 2, p.along + w / 2], v: [p.y - h / 2, p.y + h / 2] };
}

describe('poster walls (scripts/room/posters.mts output)', () => {
    test('every piece on the walls has a rights entry with proof', () => {
        assert.ok(POSTER_ART.length > 0);
        const layout = JSON.parse(fs.readFileSync(path.join(ROOT, 'art/posters-layout.json'), 'utf8'));
        for (const art of POSTER_ART) {
            assert.ok(['own', 'licensed', 'public-domain', 'supplied'].includes(art.rights), `${art.id}: rights ${art.rights}`);
            assert.ok(art.title && art.credit, `${art.id}: title and credit`);
            const entry = layout.art.find((a: { id: string }) => a.id === art.id);
            assert.ok(entry && typeof entry.proof === 'string' && entry.proof.trim().length >= 10, `${art.id}: proof`);
        }
    });

    test('no Kidaf or Shine sticker, tag or credit anywhere on the walls (the owner, 2026-12-08)', () => {
        // The "Hello, my name is" stickers and slap tags are drawn from the names in art/posters.yaml.
        // lib/crew: Shine Sinatra is NOT_FEATURED anywhere; Kidaf is ALBUM_CREDIT_ONLY (named in album
        // credits, nowhere else). The poster build refuses both; this checks what it shipped.
        for (const file of ['art/posters.yaml', 'art/posters-layout.json']) {
            const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
            assert.doesNotMatch(text, /kid\s*-?\s*af/i, `${file} names Kidaf`);
            assert.doesNotMatch(text, /\bshine\b/i, `${file} names Shine`);
        }
        for (const art of POSTER_ART) assert.doesNotMatch(`${art.title} ${art.credit}`, /kid\s*-?\s*af|\bshine\b/i, art.id);
    });

    test('--check refuses wall art that names Shine or Kidaf', () => {
        const { spawnSync } = require('node:child_process');
        const os = require('node:os');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posters-names-'));
        const manifest = path.join(dir, 'posters.yaml');
        for (const name of ['SHINE', 'Kidaf', 'Shine Sinatra']) {
            fs.writeFileSync(manifest, [
                'version: 1',
                'pieces:',
                '  - id: sticker-test',
                `    design: { kind: slap-tag, names: ["LOAF", "${name}"] }`,
                '    title: Hello, my name is',
                '    credit: Loaf Records, made for the room',
                '    rights: { type: own, proof: "Drawn in code by the build" }',
                '    finish: sticker',
                '    size_cm: [9, 6.5]',
                '    wall: back',
                '    place: { back-tv: 1 }',
                '',
            ].join('\n'));
            const result = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/room/posters.mts', '--check'], { cwd: ROOT, env: { ...process.env, POSTER_MANIFEST: manifest }, encoding: 'utf8' });
            assert.equal(result.status, 1, `${name}: ${result.stdout}${result.stderr}`);
            assert.match(result.stderr, /names someone the site doesn't put on the walls/, name);
        }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('the layout with the rights proofs stays out of the web root', () => {
        assert.ok(!fs.existsSync(path.join(ROOT, 'public/room/posters/layout.json')), 'public/room/posters/layout.json is not served');
    });

    test('the walls and the black book leave out the same archive prints', () => {
        const { parse } = require('yaml');
        const doc = parse(fs.readFileSync(path.join(ROOT, 'art/posters.yaml'), 'utf8'));
        const gallery = (doc.excluded ?? [])
            .map((entry: { file: string }) => entry.file)
            .filter((file: string) => file.startsWith('public/gallery/'))
            .map((file: string) => path.basename(file, path.extname(file)));
        assert.deepEqual(new Set(gallery), new Set(ROOM_EXCLUDED_PRINTS));
        for (const art of POSTER_ART) assert.ok(!ROOM_EXCLUDED_PRINTS.has(art.id), `${art.id} is excluded`);
    });

    test('every click-to-view image is there', () => {
        for (const art of POSTER_ART) {
            assert.ok(!art.full.startsWith('/'), `${art.id}: full is site-relative`);
            assert.ok(fs.existsSync(path.join(ROOT, 'public', decodeURI(art.full.split('?')[0]))), `${art.id}: ${art.full}`);
        }
    });

    test('the manifest refuses nothing it ships: every piece in art/posters.yaml has rights', () => {
        const { parse } = require('yaml');
        const doc = parse(fs.readFileSync(path.join(ROOT, 'art/posters.yaml'), 'utf8'));
        for (const piece of doc.pieces) {
            assert.ok(piece.rights && ['own', 'licensed', 'public-domain', 'supplied'].includes(piece.rights.type), `${piece.id}: rights.type`);
            // Supplied art is the owner's to hand over, recorded in RIGHTS.md, never ours to claim
            if (piece.rights.type === 'supplied') {
                assert.ok(String(piece.file).startsWith('local-assets/room/artwork/'), `${piece.id}: supplied art comes from local-assets/room/artwork/`);
                assert.match(piece.rights.proof, /local-assets\/room\/artwork\/RIGHTS\.md/, `${piece.id}: proof points at RIGHTS.md`);
            }
            assert.ok(typeof piece.rights.proof === 'string' && piece.rights.proof.length >= 10, `${piece.id}: rights.proof`);
        }
        // Nothing excluded slipped back in
        const used = new Set(doc.pieces.flatMap((piece: { file?: string; design?: { art?: string } }) => [piece.file, piece.design?.art]).filter(Boolean));
        for (const excluded of doc.excluded ?? []) assert.ok(!used.has(excluded.file), `${excluded.file} is excluded`);
    });

    test('a dense collage: 80 or more pieces up, in one atlas of the room\'s poster size', () => {
        const pieces = POSTER_PLACEMENTS.filter((p) => !p.scrap);
        assert.ok(pieces.length >= 80, `${pieces.length} pieces`);
        assert.equal(POSTER_ATLAS.size, 2048);
        for (const url of [POSTER_ATLAS.url2048, POSTER_ATLAS.url1024]) {
            const file = path.join(ROOT, 'public', url.split('?')[0]);
            assert.ok(fs.existsSync(file), `${url} exists`);
        }
    });

    test('atlas cells are inside the atlas and never overlap', () => {
        for (const [x, y, w, h] of POSTER_CELLS) {
            assert.ok(x >= 0 && y >= 0 && x + w <= 2048 && y + h <= 2048, `cell ${x},${y} ${w}x${h}`);
        }
        for (let i = 0; i < POSTER_CELLS.length; i++) {
            for (let j = i + 1; j < POSTER_CELLS.length; j++) {
                const [ax, ay, aw, ah] = POSTER_CELLS[i];
                const [bx, by, bw, bh] = POSTER_CELLS[j];
                const overlap = ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
                assert.ok(!overlap, `cells ${i} and ${j} overlap`);
            }
        }
    });

    test('placements point at real art and cells', () => {
        for (const p of POSTER_PLACEMENTS) {
            assert.ok(POSTER_ART[p.art], `art ${p.art}`);
            assert.ok(POSTER_CELLS[p.cell], `cell ${p.cell}`);
            assert.ok(p.w > 0 && p.h > 0 && p.w < 2.5 && p.h < 1.5);
        }
    });

    test('nothing is pasted over the furniture, the arcade spot or the graffiti wall', () => {
        // The quads include tape, glue runs and overspray past the paper, so allow a little
        const tolerance = 0.08;
        for (const p of POSTER_PLACEMENTS) {
            const box = quadBounds(p);
            for (const keep of KEEP_OUTS) {
                if (keep.wall !== p.wall) continue;
                const across = Math.min(box.along[1], keep.along[1]) - Math.max(box.along[0], keep.along[0]);
                const up = Math.min(box.v[1], keep.v[1]) - Math.max(box.v[0], keep.v[0]);
                assert.ok(!(across > tolerance && up > tolerance), `${POSTER_ART[p.art].id} at ${p.wall} ${p.along},${p.y} crosses ${keep.id}`);
            }
        }
    });

    test('the graffiti wall stays plain brick and the arcade spot stays clear', () => {
        const graffiti = KEEP_OUTS.find((keep) => keep.id === 'graffiti-wall');
        const arcade = KEEP_OUTS.find((keep) => keep.id === 'arcade-cabinet');
        assert.ok(graffiti && graffiti.kind === 'reserved' && graffiti.wall === 'right');
        assert.ok(arcade && arcade.kind === 'reserved' && arcade.wall === 'back');
        for (const zone of ZONES) {
            for (const keep of [graffiti, arcade]) {
                if (zone.wall !== keep.wall) continue;
                const across = Math.min(zone.along[1], keep.along[1]) - Math.max(zone.along[0], keep.along[0]);
                const up = Math.min(zone.v[1], keep.v[1]) - Math.max(zone.v[0], keep.v[0]);
                assert.ok(!(across > 0 && up > 0), `zone ${zone.id} overlaps ${keep.id}`);
            }
        }
    });
});

describe("the owner's art on the walls (supplied 2026-12-05)", () => {
    const layout = JSON.parse(fs.readFileSync(path.join(ROOT, 'art/posters-layout.json'), 'utf8'));
    const artIndex = (id: string) => POSTER_ART.findIndex((art) => art.id === id);
    const placementsOf = (id: string) => POSTER_PLACEMENTS.map((p, layer) => ({ p, layer })).filter(({ p }) => p.art === artIndex(id));

    test('Malcolm X, the Black Panther Party collage and the crew\'s LOAF tag are up, titled and credited honestly', () => {
        const expected = [
            ['malcolm-x-by-any-means', 'Malcolm X, By Any Means Necessary'],
            ['panther-party-collage', 'Black Panther Party'],
            ['loaf-tag', 'LOAF'],
        ] as const;
        for (const [id, title] of expected) {
            const art = POSTER_ART[artIndex(id)];
            assert.ok(art, `${id} is on the walls`);
            assert.equal(art.title, title);
            assert.ok(placementsOf(id).length >= 1, `${id} has a placement`);
            const proof = layout.art.find((a: { id: string }) => a.id === id)?.proof as string;
            assert.match(proof, /2026-12-05/, `${id}: proof records when the owner supplied it`);
            assert.match(proof, /local-assets\/room\/artwork\/RIGHTS\.md/, `${id}: proof points at RIGHTS.md`);
        }
        // Nobody is named as the artist we can't name
        assert.match(POSTER_ART[artIndex('malcolm-x-by-any-means')].credit, /supplied by Loaf Records.*not named/i);
        // Wall art only, never on anything we sell (the full rights notes stay in the local RIGHTS.md)
        const proofOf = (id: string) => layout.art.find((a: { id: string }) => a.id === id)?.proof as string;
        assert.match(proofOf('malcolm-x-by-any-means'), /Wall art only, never on anything we sell/);
        assert.match(proofOf('panther-party-collage'), /Wall art only, never on anything we sell/);
        assert.match(POSTER_ART[artIndex('panther-party-collage')].credit, /supplied by Loaf Records.*not named/i);
        assert.match(POSTER_ART[artIndex('loaf-tag')].credit, /crew/i);
        assert.equal(POSTER_ART[artIndex('loaf-tag')].finish, 'stencil');
        // The posters aren't ours to call our own art (the box says "From our collection"); the tag is the crew's
        assert.equal(POSTER_ART[artIndex('malcolm-x-by-any-means')].rights, 'supplied');
        assert.equal(POSTER_ART[artIndex('panther-party-collage')].rights, 'supplied');
        assert.equal(POSTER_ART[artIndex('loaf-tag')].rights, 'own');
    });

    test('the HUD calls only our own pieces "our art": the supplied posters are "From our collection"', () => {
        assert.equal(POSTER_RIGHTS_LABEL.supplied, 'From our collection');
        assert.equal(POSTER_RIGHTS_LABEL.own, 'Our own art');
        // The room map's line for the walls counts every piece without claiming the supplied ones
        assert.ok(POSTER_ART.some((art) => art.rights === 'supplied'));
        const line = wallArtSummary(POSTER_ART);
        assert.ok(line.startsWith(`${POSTER_ART.length} pieces `), line);
        assert.doesNotMatch(line, /our art/i);
        assert.equal(wallArtSummary([{ rights: 'own' }, { rights: 'own' }]), '2 pieces of our art, with credits');
        assert.doesNotMatch(wallArtSummary([{ rights: 'own' }, { rights: 'licensed' }]), /our art/i);
    });

    test('the real tag replaces the drawn throw-up over the accessory board', () => {
        assert.equal(artIndex('throwup-loaf'), -1, 'the code-drawn LOAF throw-up is gone');
        const tag = layout.placements.filter((p: { art: number }) => p.art === artIndex('loaf-tag'));
        assert.ok(tag.some((p: { zone: string }) => p.zone === 'back-acc-top'), 'a LOAF tag over the accessory board');
        // One print in the atlas for both spots (the second is the same cell, scaled)
        assert.equal(new Set(tag.map((p: { cell: number }) => p.cell)).size, 1);
    });

    test('the two posters flank the wall screen, big, inside the desktop and phone overviews, with nothing pasted over them', () => {
        const screen = KEEP_OUTS.find((keep) => keep.id === 'neon-panel');
        assert.ok(screen, 'the screen\'s kept-clear panel is still there');
        for (const [id, side] of [['malcolm-x-by-any-means', -1], ['panther-party-collage', 1]] as const) {
            const hero = placementsOf(id).find(({ p }) => p.wall === 'back' && Math.sign(p.along) === side);
            assert.ok(hero, `${id} hangs on the ${side < 0 ? 'left' : 'right'} of the screen`);
            const box = quadBounds(hero.p);
            // Beside the screen's panel, and within the phone overview's width (about ±1.72 m at that height)
            assert.ok(side < 0 ? box.along[1] <= screen.along[0] + 0.01 : box.along[0] >= screen.along[1] - 0.01, `${id} is clear of the screen`);
            assert.ok(Math.max(Math.abs(box.along[0]), Math.abs(box.along[1])) <= 1.72, `${id} is inside the phone overview (${box.along.join('..')})`);
            // Big: the biggest prints on the back wall bar the crew murals
            assert.ok(hero.p.w >= 0.6 && hero.p.h >= 0.6, `${id} is big (${hero.p.w} x ${hero.p.h} m)`);
            // Level with the screen (its kept-clear panel's middle, about 2.37 m)
            assert.ok(Math.abs(hero.p.y - (screen.v[0] + screen.v[1]) / 2) < 0.15, `${id} is level with the screen (${hero.p.y})`);
            // Nothing later in paint order lands on it
            for (const [layer, other] of POSTER_PLACEMENTS.entries()) {
                if (layer <= hero.layer || other.wall !== 'back') continue;
                const o = quadBounds(other);
                const across = Math.min(box.along[1], o.along[1]) - Math.max(box.along[0], o.along[0]);
                const up = Math.min(box.v[1], o.v[1]) - Math.max(box.v[0], o.v[0]);
                assert.ok(!(across > 0.03 && up > 0.03), `${POSTER_ART[other.art].id} is pasted over ${id}`);
            }
        }
    });

    test('kept paint stays two-tone and cut out: black haze and white outline, no box round it', async () => {
        const sharp = require('sharp');
        const tag = placementsOf('loaf-tag')[0].p;
        const [x, y, w, h] = POSTER_CELLS[tag.cell];
        const { data } = await sharp(path.join(ROOT, 'public', POSTER_ATLAS.url2048.split('?')[0])).extract({ left: x, top: y, width: w, height: h }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        let dark = 0;
        let light = 0;
        let edge = 0;
        let edgeCount = 0;
        for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
                const i = (py * w + px) * 4;
                const a = data[i + 3] / 255;
                const l = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255;
                if (a > 0.8 && l < 0.15) dark++;
                if (a > 0.8 && l > 0.75) light++;
                if (px < 3 || py < 3 || px >= w - 3 || py >= h - 3) {
                    edge += a;
                    edgeCount++;
                }
            }
        }
        assert.ok(dark / (w * h) > 0.15, `black paint (${((dark / (w * h)) * 100).toFixed(1)}% of the cell)`);
        assert.ok(light / (w * h) > 0.03, `white outline (${((light / (w * h)) * 100).toFixed(1)}% of the cell)`);
        assert.ok(edge / edgeCount < 0.05, `the cell's edge is bare wall, not a box (${(edge / edgeCount).toFixed(3)})`);
    });
});

describe('poster manifest checks: paint: keep', () => {
    const run = (manifest: string) => {
        const { spawnSync } = require('node:child_process');
        const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'posters-'));
        const file = path.join(dir, 'posters.yaml');
        fs.writeFileSync(file, manifest);
        try {
            // --check reads and checks only: it never builds or writes, whatever the manifest says
            return spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/room/posters.mts', '--check'], { cwd: ROOT, env: { ...process.env, POSTER_MANIFEST: file }, encoding: 'utf8' });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };
    const piece = (extra: string) => `version: 1
pieces:
  - id: test-piece
    file: public/LFTD.jpg
    title: Test
    credit: Test
    rights: { type: own, proof: "A test manifest for the paint check" }
    size_cm: [40, 40]
    wall: back
${extra}
`;

    test('refuses paint on anything but a stencil, an unknown paint, and kept paint on a picture with no transparency', () => {
        const cases: Array<[string, RegExp]> = [
            ['    finish: taped\n    paint: keep', /paint is for stencils/],
            ['    finish: stencil\n    paint: two-tone', /paint must be keep/],
            ['    finish: stencil\n    paint: keep', /no transparency/],
        ];
        for (const [extra, message] of cases) {
            const result = run(piece(extra));
            assert.equal(result.status, 1, `refused: ${extra.trim()}`);
            assert.match(result.stderr, message);
        }
        // The same piece cut to one colour is fine
        assert.equal(run(piece('    finish: stencil')).status, 0);
    });

    const supplied = (file: string, proof: string) =>
        run(`version: 1
pieces:
  - id: test-piece
    file: ${file}
    title: Test
    credit: Test
    rights: { type: supplied, proof: "${proof}" }
    finish: wheat-paste
    size_cm: [40, 40]
    wall: back
`);

    test('refuses supplied art that isn\'t from the owner\'s folder or doesn\'t point at its record', () => {
        const outside = supplied('public/LFTD.jpg', 'Supplied by the owner, see local-assets/room/artwork/RIGHTS.md');
        assert.equal(outside.status, 1);
        assert.match(outside.stderr, /supplied art comes from local-assets\/room\/artwork/);
        const noRecord = supplied('local-assets/room/artwork/malcolm-x-by-any-means.webp', 'Supplied by the owner in chat');
        assert.equal(noRecord.status, 1);
        assert.match(noRecord.stderr, /must point at local-assets\/room\/artwork\/RIGHTS\.md/);
    });

    test('refuses a path that is spelled inside public/ or the owner\'s folder but resolves outside it', () => {
        // The rules judge the file the build would open, not how its path starts
        const climbs = supplied('local-assets/room/artwork/../../../public/LFTD.jpg', 'Supplied by the owner, see local-assets/room/artwork/RIGHTS.md');
        assert.equal(climbs.status, 1);
        assert.match(climbs.stderr, /supplied art comes from local-assets\/room\/artwork/);
        for (const file of ['public/../package.json', 'public/room/../../package.json', path.join(ROOT, 'public/LFTD.jpg')]) {
            const result = run(piece('    finish: wheat-paste').replace('file: public/LFTD.jpg', `file: "${file}"`));
            assert.equal(result.status, 1, `refused: ${file}`);
            assert.match(result.stderr, /files come from public\/ or local-assets\/room\/artwork\/ \(a plain path inside one of them, no `\.\.`\)/);
        }
        const design = run(`version: 1
pieces:
  - id: test-piece
    design: { kind: flyer, art: public/../package.json, top: "A", head: ["B"], foot: ["C"] }
    title: Test
    credit: Test
    rights: { type: own, proof: "A test manifest for the path check" }
    finish: wheat-paste
    size_cm: [40, 40]
    wall: back
`);
        assert.equal(design.status, 1);
        assert.match(design.stderr, /design art comes from public\//);
    });

    test('refuses kept paint with no paint in it, and passes the crew\'s tag', async () => {
        const sharp = require('sharp');
        const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'posters-paint-'));
        try {
            // A fully transparent sheet would be an invisible piece with a clickable spot
            const empty = path.join(dir, 'empty.png');
            await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(empty);
            assert.match(paintProblems(await paintReport(empty), 'empty.png', [40, 20]).join('\n'), /has no paint in it/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        const { parse } = require('yaml');
        const tag = parse(fs.readFileSync(path.join(ROOT, 'art/posters.yaml'), 'utf8')).pieces.find((entry: { id: string }) => entry.id === 'loaf-tag');
        assert.deepEqual(paintProblems(await paintReport(path.join(ROOT, tag.file)), tag.file, tag.size_cm), []);
    });

    test('refuses a fixed spot outside its walls or at a silly scale', () => {
        const result = run(piece('    finish: wheat-paste\n    at: [{ zone: right-main, u: 0.5, v: 1 }, { zone: back-tv, u: 0.5, v: 0.5, scale: 9 }]'));
        assert.equal(result.status, 1);
        assert.match(result.stderr, /right-main" is on the right wall/);
        assert.match(result.stderr, /at\.scale must be/);
    });
});
