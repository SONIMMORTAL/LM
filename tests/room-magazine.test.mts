import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ALBUM_CREDIT_ONLY, CREW, LOAF_FAQ, LOAF_MUZIK, LOAF_RECORDS, NOT_FEATURED, OSO_DOPE, PRESS, SHADOW_THE_GREAT, crewMemberPath } from '../src/lib/crew.ts';
import { ALBUM_RELEASES } from '../src/lib/discography.ts';
import { LOUDEST_LOAF_TRACKLIST } from '../src/lib/loudest-loaf-tracklist.ts';
import { VIDEO_TAPES } from '../src/lib/video-tapes.ts';
import {
    ACCOLADES,
    FALLBACK_PORTRAIT,
    MAGAZINE_CREW,
    MAGAZINE_PORTRAITS,
    WHO_ALIASES,
    articleAtSpread,
    articlePage,
    articleSpread,
    buildMagazine,
    magazineArticle,
    magazineText,
    memberPortrait,
    resolveWho,
    type MagazineIssue,
    type MagazineListItem,
    type MagazineMember,
} from '../src/lib/room/magazine.ts';

// Catalogue rows shaped like getTracks(), including every name the credit rules cover
const TRACKS = [
    { album: 'The Commission', title: 'Chess (feat. King illa)', artist: 'Shadow The Great' },
    { album: 'The Commission', title: 'Abel (feat. Rah Tha Ruler & Gradis Nice)', artist: 'Shadow The Great' },
    { album: 'Lost City', title: 'Killa', artist: 'Shadow The Great feat. Grandpadre , Paydro' },
    { album: 'Lost City', title: 'Jamie', artist: 'Shadow The Great feat. Shine Sinatra' },
    { album: 'Live From The Dungeon', title: 'The Dungeon (feat. Shadow The Great, Kidaf, Shine Sinatra & Oso Dope)', artist: 'Shadow The Great' },
    { album: 'Live From The Dungeon', title: 'Nitty Gritty (feat. Kidaf & Laron)', artist: 'Shadow The Great' },
    { album: 'More Life', title: '- Proceed', artist: 'Shadow The Great' },
];

const issue = buildMagazine({ tracks: TRACKS });

function listBlock(target: MagazineIssue, slug: string, title: string) {
    const entry = magazineArticle(target, slug);
    const block = entry?.blocks.find((b) => b.type === 'list' && b.title === title);
    return block && block.type === 'list' ? block : undefined;
}

function listItems(target: MagazineIssue, slug: string, title: string): string[] {
    return listBlock(target, slug, title)?.items.map((item) => item.text) ?? [];
}

function allItems(target: MagazineIssue): MagazineListItem[] {
    return target.articles.flatMap((entry) => entry.blocks.flatMap((block) => (block.type === 'list' ? block.items : [])));
}

function members(target: MagazineIssue): MagazineMember[] {
    const crew = magazineArticle(target, MAGAZINE_CREW);
    return crew?.blocks.flatMap((block) => (block.type === 'members' ? block.members : [])) ?? [];
}

describe('Loaf Magazine', () => {
    test('the issue in order: cover, the crew, the members, the story, the records, who they work with, screen, press, questions', () => {
        assert.equal(issue.title, 'Loaf Magazine');
        assert.deepEqual(
            issue.articles.map((entry) => entry.slug),
            ['cover', 'crew', 'shadow-the-great', 'oso-dope', 'loaf-muzik', 'discography', 'collaborators', 'oso-dope-on-screen', 'press', 'faq']
        );
        assert.equal(new Set(issue.articles.map((entry) => entry.slug)).size, issue.articles.length);
    });

    test('Kidaf and Shine Sinatra appear nowhere in it', () => {
        for (const target of [issue, buildMagazine()]) {
            const text = magazineText(target);
            for (const name of [...ALBUM_CREDIT_ONLY, ...NOT_FEATURED]) {
                assert.ok(!text.toLowerCase().includes(name.toLowerCase()), name);
                assert.ok(!JSON.stringify(target).toLowerCase().includes(name.toLowerCase()), `${name} (in any field)`);
            }
        }
        // …while the people they share songs with are still credited
        assert.ok(listItems(issue, 'shadow-the-great', 'Works with').includes('Oso Dope'));
        assert.ok(listItems(issue, 'shadow-the-great', 'Works with').includes('King illa'));
        assert.ok(listItems(issue, 'oso-dope', 'Works with').includes('Shadow The Great'));
    });

    test('Rah Tha Ruler is off the roster: named only as the artist of Loudest Loaf', () => {
        for (const target of [issue, buildMagazine()]) {
            const mentions = allItems(target).filter((item) => `${item.text} ${item.meta ?? ''}`.includes('Rah Tha Ruler'));
            assert.ok(mentions.length > 0);
            for (const item of mentions) assert.equal(item.text, 'Loudest Loaf', JSON.stringify(item));
            assert.ok(!members(target).some((member) => member.name === 'Rah Tha Ruler'));
            for (const entry of target.articles) {
                assert.ok(!entry.headline.includes('Rah Tha Ruler'), entry.slug);
                for (const block of entry.blocks) if (block.type === 'paragraphs') assert.ok(!block.paragraphs.join(' ').includes('Rah Tha Ruler'), entry.slug);
            }
            assert.ok(!listItems(target, 'shadow-the-great', 'Works with').includes('Rah Tha Ruler'));
            const collaborators = magazineArticle(target, 'collaborators');
            for (const block of collaborators?.blocks ?? []) if (block.type === 'list') assert.ok(!block.items.some((item) => item.text === 'Rah Tha Ruler'));
        }
    });

    test('Loudest Loaf is in Shadow\'s feature and the discography, from the repo\'s tracklist or the catalogue', () => {
        const billed = LOUDEST_LOAF_TRACKLIST.filter((spec) => spec.artist.includes('Shadow The Great')).length;
        const catalogue = buildMagazine({ tracks: [...TRACKS, ...LOUDEST_LOAF_TRACKLIST.map((spec) => ({ title: spec.title, artist: spec.artist, album: 'Loudest Loaf' }))] });
        for (const target of [issue, buildMagazine(), catalogue]) {
            const alsoOn = listBlock(target, 'shadow-the-great', 'Also on')?.items.find((item) => item.text === 'Loudest Loaf');
            assert.ok(alsoOn, 'Loudest Loaf under Also on');
            assert.equal(alsoOn.meta, `Rah Tha Ruler · on ${billed} of ${LOUDEST_LOAF_TRACKLIST.length} tracks`);
            assert.equal(alsoOn.href, '/music/loudest-loaf');
            const record = listBlock(target, 'discography', 'Albums')?.items.find((item) => item.text === 'Loudest Loaf');
            assert.equal(record?.meta, `Rah Tha Ruler · 2026 · ${LOUDEST_LOAF_TRACKLIST.length} tracks · Shadow The Great on ${billed}`);
        }
        // Oso isn't billed on it
        assert.ok(!listItems(issue, 'oso-dope', 'Also on').includes('Loudest Loaf'));
    });

    test('The Crew: a card per member, from lib/crew, each pointing to their feature and their page', () => {
        const crew = magazineArticle(issue, MAGAZINE_CREW);
        assert.ok(crew);
        assert.equal(crew.kind, 'crew');
        assert.equal(crew.headline, 'The Crew');
        assert.equal(crew.spreads, 1);
        assert.equal(articleSpread(issue, MAGAZINE_CREW), 1, 'the first spread inside');
        const cards = members(issue);
        assert.deepEqual(cards.map((member) => member.name), CREW.map((member) => member.name));
        for (const member of CREW) {
            const card = cards.find((entry) => entry.slug === member.slug);
            assert.ok(card);
            assert.deepEqual(card.roles, member.roles);
            assert.equal(card.summary, member.summary);
            assert.equal(card.from, member.homeLocation ?? null);
            assert.equal(card.href, crewMemberPath(member));
            assert.equal(magazineArticle(issue, card.article)?.kind, 'feature');
            assert.match(card.standing, member.founder ? /Co-founder, Loaf Records/ : /Member, Loaf Muzik/);
        }
        // The collective's facts as the bio gives them
        const facts = crew.blocks.find((block) => block.type === 'facts');
        assert.ok(facts && facts.type === 'facts');
        assert.deepEqual(
            facts.facts.map((fact) => [fact.label, fact.value]),
            [
                ['Based', LOAF_MUZIK.location],
                ['Since', '2009'],
                ['Studio', 'The Dungeon'],
                ['Label', LOAF_RECORDS.name],
            ]
        );
    });

    test('the cover carries the contents: every article inside, in order', () => {
        const contents = listBlock(issue, 'cover', 'In this issue');
        assert.ok(contents);
        assert.deepEqual(
            contents.items.map((item) => item.article),
            issue.articles.filter((entry) => entry.kind !== 'cover').map((entry) => entry.slug)
        );
        assert.equal(contents.items[0].text, 'The Crew');
        assert.ok(contents.items.every((item) => !item.href));
    });

    test('everything the bio and the artist pages say about the crew is in it', () => {
        const text = magazineText(issue);
        for (const member of CREW) {
            for (const line of [member.name, member.summary, ...member.story, ...member.roles, ...(member.screen ?? [])]) assert.ok(text.includes(line), line);
            if (member.homeLocation) assert.ok(text.includes(member.homeLocation));
            const links = magazineArticle(issue, member.slug)?.links.map((link) => link.href) ?? [];
            for (const url of member.sameAs) assert.ok(links.includes(url), url);
        }
        for (const line of [LOAF_MUZIK.summary, LOAF_RECORDS.summary, ...LOAF_MUZIK.history, ...LOAF_MUZIK.genres, ...LOAF_MUZIK.alternateNames]) assert.ok(text.includes(line), line);
        for (const entry of PRESS) assert.ok(text.includes(entry.title) && text.includes(entry.outlet), entry.title);
        for (const entry of LOAF_FAQ) assert.ok(text.includes(entry.question) && text.includes(entry.answer), entry.question);
        for (const tape of VIDEO_TAPES) assert.ok(listItems(issue, 'shadow-the-great', 'Mixtapes').includes(tape.name), tape.name);
        for (const album of ALBUM_RELEASES) assert.ok(listItems(issue, 'discography', 'Albums').includes(album.name), album.name);
    });

    test('the features are the crew\'s own words', () => {
        for (const member of [SHADOW_THE_GREAT, OSO_DOPE]) {
            const entry = magazineArticle(issue, member.slug);
            assert.ok(entry);
            assert.equal(entry.headline, member.name);
            assert.equal(entry.dek, member.summary);
            const paragraphs = entry.blocks.find((b) => b.type === 'paragraphs');
            assert.deepEqual(paragraphs && paragraphs.type === 'paragraphs' ? paragraphs.paragraphs : [], member.story);
            assert.ok(entry.links.some((link) => link.href === `/artists/${member.slug}`));
        }
        assert.deepEqual(listItems(issue, 'shadow-the-great', 'Albums'), ['God Is Good', 'Lost City', 'The Commission', 'More Life']);
        // A crewmate among the collaborators points to their feature
        const oso = listBlock(issue, 'shadow-the-great', 'Works with')?.items.find((item) => item.text === 'Oso Dope');
        assert.equal(oso?.article, 'oso-dope');
    });

    test('portraits: one table, switched on only when the photo is in public/, the crew photo until then', () => {
        assert.deepEqual(Object.keys(MAGAZINE_PORTRAITS).sort(), CREW.map((member) => member.slug).sort());
        for (const [slug, portrait] of Object.entries(MAGAZINE_PORTRAITS)) {
            const member = CREW.find((entry) => entry.slug === slug);
            assert.ok(member);
            assert.equal(portrait.src, `/brand/portraits/${slug}.jpg`);
            assert.ok(portrait.alt.includes(member.name));
            const file = join(process.cwd(), 'public', portrait.src);
            if (portrait.ready) assert.ok(existsSync(file), `MAGAZINE_PORTRAITS["${slug}"] is switched on but public${portrait.src} isn't there`);
            else assert.ok(!existsSync(file), `public${portrait.src} is in: set its width, height and ready: true in MAGAZINE_PORTRAITS (lib/room/magazine)`);
            const feature = magazineArticle(issue, slug);
            const card = members(issue).find((entry) => entry.slug === slug);
            if (portrait.ready) {
                assert.equal(feature?.image?.src, portrait.src);
                assert.equal(card?.portrait?.src, portrait.src);
            } else {
                assert.deepEqual(feature?.image, FALLBACK_PORTRAIT);
                assert.equal(card?.portrait, null);
            }
        }
        // Switched on, a portrait opens the feature and goes on the crew card
        const portraits = { ...MAGAZINE_PORTRAITS, 'oso-dope': { ...MAGAZINE_PORTRAITS['oso-dope'], ready: true } };
        const withPhoto = buildMagazine({ tracks: TRACKS, portraits });
        assert.equal(magazineArticle(withPhoto, 'oso-dope')?.image?.src, '/brand/portraits/oso-dope.jpg');
        assert.equal(members(withPhoto).find((entry) => entry.slug === 'oso-dope')?.portrait?.src, '/brand/portraits/oso-dope.jpg');
        assert.equal(memberPortrait('oso-dope', portraits)?.alt, 'Portrait of Oso Dope');
        assert.equal(memberPortrait('nobody', portraits), null);
    });

    test('Oso\'s screen credits are the ones his story names', () => {
        const credits = listItems(issue, 'oso-dope-on-screen', 'Credits');
        assert.deepEqual(credits, OSO_DOPE.screen);
        const story = OSO_DOPE.story.join(' ');
        for (const credit of credits) assert.ok(story.includes(credit.replace(/ \(.*\)$/, '')), credit);
    });

    test('the discography, the press and the questions come straight from the site\'s data', () => {
        assert.deepEqual(listItems(issue, 'discography', 'Albums'), ALBUM_RELEASES.map((album) => album.name));
        assert.deepEqual(listItems(issue, 'discography', 'Mixtapes'), VIDEO_TAPES.map((tape) => tape.name));
        const press = magazineArticle(issue, 'press');
        const list = press?.blocks[0];
        assert.ok(list && list.type === 'list');
        assert.deepEqual(list.items.map((item) => item.href), PRESS.map((entry) => entry.url));
        assert.ok(list.items.every((item) => item.external));
        const faq = magazineArticle(issue, 'faq')?.blocks[0];
        assert.ok(faq && faq.type === 'qa');
        assert.deepEqual(faq.items, LOAF_FAQ);
    });

    test('no accolades until the owner adds verified ones; then a page lists them', () => {
        assert.deepEqual(ACCOLADES, []);
        assert.equal(magazineArticle(issue, 'accolades'), undefined);
        const withOne = buildMagazine({ tracks: TRACKS, accolades: [{ title: 'Example award', year: 2020, source: 'Example source', url: 'https://example.test/award' }] });
        const page = magazineArticle(withOne, 'accolades');
        assert.ok(page);
        const block = page.blocks[0];
        assert.ok(block.type === 'list');
        assert.deepEqual(block.items[0], { text: 'Example award', meta: '2020 · Example source', href: 'https://example.test/award', external: true });
    });

    test('without the catalogue it still has every article with data behind it', () => {
        const bare = buildMagazine();
        assert.ok(magazineArticle(bare, 'shadow-the-great'));
        assert.ok(magazineArticle(bare, MAGAZINE_CREW));
        // God Is Good, Knowledge Born and Loudest Loaf carry their own tracklists, so their guests still count
        assert.ok(listItems(bare, 'shadow-the-great', 'Works with').length > 0);
        assert.ok(!magazineText(bare).includes('Kidaf'));
    });

    test('links are real: site pages or the outlets and profiles in the data; pointers name articles in the issue', () => {
        const known = new Set([...PRESS.map((entry) => entry.url), ...CREW.flatMap((member) => member.sameAs)]);
        for (const entry of issue.articles) {
            for (const link of entry.links) {
                if (link.external) assert.ok(link.href.startsWith('https://'), link.href);
                else assert.match(link.href, /^\/(bio|music|videos|artists\/[\w-]+)(#[\w-]+)?$/);
            }
            for (const block of entry.blocks) {
                if (block.type === 'members') {
                    for (const member of block.members) {
                        assert.match(member.href, /^\/artists\/[\w-]+$/);
                        assert.ok(magazineArticle(issue, member.article));
                    }
                }
                if (block.type !== 'list') continue;
                for (const item of block.items) {
                    if (item.article) assert.ok(magazineArticle(issue, item.article), item.article);
                    if (!item.href) continue;
                    if (item.external) assert.ok(known.has(item.href), item.href);
                    else assert.match(item.href, /^\/(music\/[\w-]+|videos\?v=[\w-]+)$/);
                }
            }
        }
    });

    test('spreads: the cover, then each article from its first spread, with its page', () => {
        assert.equal(issue.spreads[0].article, 'cover');
        assert.equal(articleSpread(issue, 'cover'), 0);
        assert.equal(articlePage(issue, 'cover'), 1);
        for (const entry of issue.articles) {
            const first = articleSpread(issue, entry.slug);
            assert.ok(first >= 0);
            assert.equal(articleAtSpread(issue, first).slug, entry.slug);
            assert.ok(entry.spreads === 1 || entry.spreads === 2);
            if (first > 0) assert.equal(articlePage(issue, entry.slug), first * 2);
        }
        assert.equal(articleSpread(issue, 'nope'), -1);
        assert.equal(articlePage(issue, 'nope'), null);
        assert.equal(articleAtSpread(issue, 999).slug, issue.spreads[issue.spreads.length - 1].article);
        issue.spreads.forEach((spread, i) => assert.equal(spread.index, i));
    });

    test('?who= and openMagazine({ article }) take a slug or a short name, and nothing else', () => {
        assert.equal(resolveWho(issue, 'shadow-the-great'), 'shadow-the-great');
        assert.equal(resolveWho(issue, 'shadow'), 'shadow-the-great');
        assert.equal(resolveWho(issue, 'OSO'), 'oso-dope');
        assert.equal(resolveWho(issue, 'loaf'), 'loaf-muzik');
        assert.equal(resolveWho(issue, 'crew'), MAGAZINE_CREW);
        assert.equal(resolveWho(issue, 'the-crew'), MAGAZINE_CREW);
        assert.equal(resolveWho(issue, 'press'), 'press');
        assert.equal(resolveWho(issue, 'nobody'), null);
        assert.equal(resolveWho(issue, null), null);
        // The store's openMagazine({ article }) goes through articleSpread, which takes the short names too
        for (const [alias, slug] of Object.entries(WHO_ALIASES)) assert.equal(articleSpread(issue, alias), articleSpread(issue, slug), alias);
        assert.ok(articleSpread(issue, 'oso') > articleSpread(issue, 'shadow'));
        assert.ok(articleSpread(issue, 'shadow') > articleSpread(issue, 'crew'));
    });
});
