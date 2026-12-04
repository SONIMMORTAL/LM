/**
 * Loaf Magazine: the room's bio, and the home of the crew, as an issue lying on the coffee
 * table. Every word is the site's own record (lib/crew, lib/discography, lib/video-tapes,
 * lib/loudest-loaf-tracklist and the catalogue's credits through the same helpers /bio and
 * /artists/<slug> use), arranged as articles: the cover with the contents, The Crew (who's
 * who, a card per member), a feature on each member, the collective's story, the
 * discography, who they work with, screen credits, the press, accolades and the questions
 * people ask. Everything /bio and /artists/<slug> say about the crew is in here.
 *
 * The same issue feeds the 3D magazine's pages, the DOM reader (real, selectable text) and
 * the visible "Loaf Magazine" section of the home page's overview, so search engines read
 * exactly what visitors can open and read. Nothing is invented here: an article with no data
 * behind it is left out, and the credit rules hold (lib/crew isListedCollaborator: Kidaf is
 * credited on the albums he's on and nowhere in a bio; Shine Sinatra isn't featured at all;
 * and an artist with an album here who isn't on the roster, Rah Tha Ruler, is named only as
 * that album's artist, never as one of the crew's collaborators).
 *
 * Opening it at someone: store.openMagazine({ article: "shadow" | "oso" | "crew", reader: true })
 * or the deep link /?view=mag&who=shadow|oso|crew (articleSpread and resolveWho take the short
 * names in WHO_ALIASES as well as the slugs).
 *
 * Solo portraits: MAGAZINE_PORTRAITS below is the one place they plug in.
 *
 * Pure data and functions with relative imports, so node's test runner can load it.
 */

import {
    CREW,
    LOAF_FAQ,
    LOAF_MUZIK,
    LOAF_RECORDS,
    PRESS,
    crewMemberPath,
    findCrewMember,
    isListedCollaborator,
    listNames,
    type CrewMember,
} from "../crew.ts";
import { isCredited } from "../credits.ts";
import { ALBUM_RELEASES, albumTrackCredits, artistAlbumCredits, artistCollaborators, type CatalogueTrack } from "../discography.ts";
import { LOUDEST_LOAF_ALBUM_NAME, LOUDEST_LOAF_TRACKLIST, isLoudestLoafAlbumName } from "../loudest-loaf-tracklist.ts";
import { VIDEO_TAPES } from "../video-tapes.ts";

/** A verified achievement: an award, a chart, a booking, a nomination */
export interface Accolade {
    title: string;
    year?: number;
    /** Who gave it or reported it */
    source?: string;
    /** Where it can be checked */
    url?: string;
}

/**
 * Accolades for the magazine's Accolades page, empty until the owner adds them. Add only
 * what can be checked, each with its source or a link; the page stays out of the issue
 * while this is empty. (The stages the crew has played are already in LOAF_MUZIK.history.)
 */
export const ACCOLADES: Accolade[] = [];

export interface MagazineLink {
    label: string;
    href: string;
    /** Off the site (opens in a new tab, rel="noopener") */
    external?: boolean;
}

export interface MagazineListItem {
    text: string;
    /** A second line: artist, year, outlet */
    meta?: string;
    href?: string;
    external?: boolean;
    /**
     * An article in this issue it points to (the contents, a crewmate among the collaborators):
     * the reader turns to it, the printed page gives its page number
     */
    article?: string;
}

export interface MagazineImage {
    src: string;
    alt: string;
    width: number;
    height: number;
}

/** A crew member's card on The Crew's spread */
export interface MagazineMember {
    /** lib/crew's slug, which is also their feature's slug */
    slug: string;
    name: string;
    roles: string[];
    /** "Co-founder, Loaf Records · Member, Loaf Muzik" */
    standing: string;
    summary: string;
    from: string | null;
    /** Their solo portrait once it's in (MAGAZINE_PORTRAITS); null until then */
    portrait: MagazineImage | null;
    /** Their feature in this issue */
    article: string;
    /** Their page on the site (/artists/<slug>) */
    href: string;
}

export type MagazineBlock =
    | { type: "paragraphs"; paragraphs: string[] }
    | { type: "facts"; title?: string; facts: Array<{ label: string; value: string }> }
    | { type: "list"; title: string; items: MagazineListItem[] }
    | { type: "members"; title?: string; members: MagazineMember[] }
    | { type: "qa"; title?: string; items: Array<{ question: string; answer: string }> };

export type MagazineArticleKind =
    | "cover"
    | "crew"
    | "feature"
    | "story"
    | "discography"
    | "collaborators"
    | "press"
    | "screen"
    | "accolades"
    | "faq";

export interface MagazineArticle {
    /** Unique in the issue, and the room's ?view=mag&who= */
    slug: string;
    kind: MagazineArticleKind;
    /** The small label over the headline */
    kicker: string;
    headline: string;
    /** The standfirst under the headline */
    dek: string | null;
    image: MagazineImage | null;
    blocks: MagazineBlock[];
    /** Where to read more */
    links: MagazineLink[];
    /** The crew member a feature (or screen page) is about */
    who: string | null;
    /** Spreads the 3D magazine gives it (1 or 2) */
    spreads: number;
}

/** One opening of the 3D magazine. Spread 0 is the closed cover */
export interface MagazineSpread {
    index: number;
    /** The article on it */
    article: string;
    /** Which of the article's spreads (0-based) and how many it has */
    part: number;
    parts: number;
}

export interface MagazineIssue {
    title: string;
    /** The cover's masthead */
    masthead: string;
    articles: MagazineArticle[];
    spreads: MagazineSpread[];
}

/** A crew member's solo portrait (see MAGAZINE_PORTRAITS) */
export interface MagazinePortrait extends MagazineImage {
    /** Switched on once the photo is in public/ at `src` (npm test checks the two agree) */
    ready: boolean;
}

/**
 * THE CREW'S SOLO PORTRAITS: the one place they plug in, by crew slug (lib/crew).
 *
 * To add one (the owner is sending Shadow The Great's and Oso Dope's):
 *   1. Save the photo as public/brand/portraits/shadow-the-great.jpg (or oso-dope.jpg): a
 *      JPEG, portrait shaped (4:5 or 2:3 crops best), at least 1200 px wide.
 *   2. Set its `width` and `height` here to the photo's size in pixels, and `ready` to true.
 * That's all. The member's feature then opens on it (the 3D page and the reader), and The
 * Crew's spread and the home page's Loaf Magazine section put it on their card. Until then
 * the features open on the crew photo the bio uses (FALLBACK_PORTRAIT) and the cards go
 * without. `npm test` (tests/room-magazine) fails if a photo is in the folder but not switched
 * on here, or switched on but not in the folder.
 */
export const MAGAZINE_PORTRAITS: Readonly<Record<string, MagazinePortrait>> = {
    "shadow-the-great": { src: "/brand/portraits/shadow-the-great.jpg", alt: "Portrait of Shadow The Great", width: 1600, height: 2000, ready: false },
    "oso-dope": { src: "/brand/portraits/oso-dope.jpg", alt: "Portrait of Oso Dope", width: 1600, height: 2000, ready: false },
};

export interface MagazineInput {
    /** The catalogue's rows (lib/tracks-server getTracks, or the room's tracks): titles and credits only */
    tracks?: ReadonlyArray<CatalogueTrack>;
    /** Defaults to ACCOLADES */
    accolades?: ReadonlyArray<Accolade>;
    /** Defaults to MAGAZINE_PORTRAITS */
    portraits?: Readonly<Record<string, MagazinePortrait>>;
}

const IMAGES = {
    crew: { src: "/brand/bio-loaf-muzik.jpg", alt: "Two of Loaf Muzik in black tees on a dark club floor", width: 1333, height: 2000 },
    letters: {
        src: "/brand/loaf-crew-16x9.jpg",
        alt: "Illustration of four kids in caps, hoodies and baggy jeans running with giant camo-print LOAF letters on their backs",
        width: 1920,
        height: 1080,
    },
    studio: {
        src: "/brand/dungeon-studio-4k.webp",
        alt: "Illustration of the Loaf Records crew in The Dungeon, their Brooklyn studio: writing in black books, recording on the mic and making beats under a LOAF graffiti piece",
        width: 3840,
        height: 2160,
    },
} satisfies Record<string, MagazineImage>;

/** What a member's feature opens on until their own portrait is in: the crew photo the bio uses */
export const FALLBACK_PORTRAIT: MagazineImage = IMAGES.crew;

/** A member's solo portrait if it's switched on, else null */
export function memberPortrait(slug: string, portraits: Readonly<Record<string, MagazinePortrait>> = MAGAZINE_PORTRAITS): MagazineImage | null {
    const entry = portraits[slug];
    return entry?.ready ? { src: entry.src, alt: entry.alt, width: entry.width, height: entry.height } : null;
}

/**
 * What the bio (/bio) says of the collective beyond lib/crew, as it says it: "Since 2009"
 * and "Studio: The Dungeon" (Shadow's basement studio, in his story)
 */
const COLLECTIVE_FACTS = { since: "2009", studio: "The Dungeon" } as const;

/** The article The Crew is: openMagazine({ article: MAGAZINE_CREW }) or ?view=mag&who=crew */
export const MAGAZINE_CREW = "crew";

/** Names for the profile links the crew lists, by host */
const SERVICES: ReadonlyArray<readonly [RegExp, string]> = [
    [/spotify\.com$/, "Spotify"],
    [/music\.apple\.com$/, "Apple Music"],
    [/deezer\.com$/, "Deezer"],
    [/bandcamp\.com$/, "Bandcamp"],
    [/last\.fm$/, "Last.fm"],
    [/instagram\.com$/, "Instagram"],
    [/youtube\.com$/, "YouTube"],
    [/facebook\.com$/, "Facebook"],
    [/soundcloud\.com$/, "SoundCloud"],
];

function serviceLink(url: string): MagazineLink {
    let label = url;
    try {
        const host = new URL(url).hostname.replace(/^www\./, "");
        label = SERVICES.find(([pattern]) => pattern.test(host))?.[1] ?? host;
    } catch {
        /* keep the url as its own label */
    }
    return { label, href: url, external: true };
}

function year(iso: string | undefined): string | null {
    return iso ? iso.slice(0, 4) : null;
}

/** About how many characters a block runs to */
function blockLength(block: MagazineBlock): number {
    switch (block.type) {
        case "paragraphs":
            return block.paragraphs.join(" ").length;
        case "facts":
            return block.facts.reduce((sum, fact) => sum + fact.label.length + fact.value.length + 8, 0);
        case "list":
            return block.items.reduce((sum, item) => sum + item.text.length + (item.meta?.length ?? 0) + 8, 0);
        case "members":
            return block.members.reduce((sum, member) => sum + member.name.length + member.standing.length + member.summary.length + member.roles.join(" · ").length + 40, 0);
        case "qa":
            return block.items.reduce((sum, item) => sum + item.question.length + item.answer.length, 0);
    }
}

/** About how many 3D spreads an article's words need */
function spreadsFor(blocks: MagazineBlock[], dek: string | null): number {
    const length = blocks.reduce((sum, block) => sum + blockLength(block), dek?.length ?? 0);
    return length > 1500 ? 2 : 1;
}

function article(fields: Omit<MagazineArticle, "spreads">): MagazineArticle {
    // Empty lists and paragraph runs are dropped, so a page never shows a bare heading
    const blocks = fields.blocks.filter((block) => {
        if (block.type === "paragraphs") return block.paragraphs.length > 0;
        if (block.type === "facts") return block.facts.length > 0;
        if (block.type === "members") return block.members.length > 0;
        return block.items.length > 0;
    });
    return { ...fields, blocks, spreads: spreadsFor(blocks, fields.dek) };
}

/** The collective itself is credited as an artist on its albums; it isn't a collaborator */
const COLLECTIVE = new Set([LOAF_MUZIK.name, ...LOAF_MUZIK.alternateNames].map((name) => name.toLowerCase()));

function isCrewOrCollective(name: string): boolean {
    return Boolean(findCrewMember(name)) || COLLECTIVE.has(name.trim().toLowerCase());
}

/**
 * Artists with an album on the site who aren't on the roster (Rah Tha Ruler, Loudest Loaf):
 * the magazine names them as their album's artist and nowhere else, so they're never listed
 * among the crew's collaborators
 */
const OFF_ROSTER_ALBUM_ARTISTS = new Set(
    ALBUM_RELEASES.filter((album) => !isCrewOrCollective(album.artist)).map((album) => album.artist.toLowerCase())
);

/** Whether a name can be listed among the crew's collaborators: the credit rules, less the collective and off-roster album artists */
function isCrewCollaborator(name: string): boolean {
    const key = name.trim().toLowerCase();
    return isListedCollaborator(name) && !COLLECTIVE.has(key) && !OFF_ROSTER_ALBUM_ARTISTS.has(key);
}

/** Who an artist shares songs with (the /artists page's helper), under the magazine's credit rules */
function workedWith(name: string, tracks: CatalogueTrack[]): string[] {
    return artistCollaborators(name, artistAlbumCredits(name, tracks)).filter(isCrewCollaborator).slice(0, 18);
}

/** A collaborator as a list item: a crewmate points to their feature */
function collaboratorItem(name: string): MagazineListItem {
    const crewmate = findCrewMember(name);
    return crewmate ? { text: name, article: crewmate.slug } : { text: name };
}

/**
 * The catalogue's rows, plus the songs the site keeps in its own files for an album the rows
 * don't have yet (Loudest Loaf, whose credits are lib/loudest-loaf-tracklist's), so Shadow's
 * part on it is there before the catalogue arrives
 */
function withRepoTracklists(tracks: ReadonlyArray<CatalogueTrack>): CatalogueTrack[] {
    const rows = [...tracks];
    if (!rows.some((track) => isLoudestLoafAlbumName(track.album))) {
        rows.push(...LOUDEST_LOAF_TRACKLIST.map((spec) => ({ title: spec.title, artist: spec.artist, album: LOUDEST_LOAF_ALBUM_NAME })));
    }
    return rows;
}

/** "on 15 of 16 tracks" */
function onTracks(count: number, total: number): string {
    return total > count ? `on ${count} of ${total} tracks` : `on ${count} ${count === 1 ? "track" : "tracks"}`;
}

/** Up to this many of the songs someone's on are named after the album; past it, the count says it */
const SONGS_NAMED = 8;

function standing(member: CrewMember): string {
    return [member.founder ? `Co-founder, ${LOAF_RECORDS.name}` : null, `Member, ${LOAF_MUZIK.name}`].filter(Boolean).join(" · ");
}

function feature(member: CrewMember, tracks: CatalogueTrack[], portraits: Readonly<Record<string, MagazinePortrait>>): MagazineArticle {
    const albums = artistAlbumCredits(member.name, tracks);
    const own = albums.filter((credit) => credit.lead);
    const guest = albums.filter((credit) => !credit.lead);
    const collaborators = workedWith(member.name, tracks);
    const tapes = VIDEO_TAPES.filter((tape) => tape.artist === member.name);
    const facts = [
        { label: "Roles", value: member.roles.join(" · ") },
        ...(member.homeLocation ? [{ label: "From", value: member.homeLocation }] : []),
        ...(member.founder ? [{ label: "Label", value: `Co-founder, ${LOAF_RECORDS.name}` }] : []),
        { label: "Collective", value: LOAF_MUZIK.name },
    ];
    return article({
        slug: member.slug,
        kind: "feature",
        kicker: "The Crew · Feature",
        headline: member.name,
        dek: member.summary,
        image: memberPortrait(member.slug, portraits) ?? FALLBACK_PORTRAIT,
        blocks: [
            { type: "paragraphs", paragraphs: member.story },
            { type: "facts", facts },
            {
                type: "list",
                title: "Albums",
                items: own.map(({ album, total }) => ({
                    text: album.name,
                    meta: [year(album.released), album.producer ? `Produced by ${album.producer}` : null, total ? `${total} tracks` : null]
                        .filter(Boolean)
                        .join(" · "),
                    href: `/music/${album.slug}`,
                })),
            },
            {
                type: "list",
                title: "Mixtapes",
                items: tapes.map((tape) => ({ text: tape.name, meta: "Full tape on video", href: `/videos?v=${tape.youtubeId}` })),
            },
            {
                type: "list",
                title: "Also on",
                items: guest.map(({ album, songs, total }) => ({
                    text: album.name,
                    meta: [album.artist, onTracks(songs.length, total), songs.length <= SONGS_NAMED ? listNames(songs.map((song) => song.title)) : null]
                        .filter(Boolean)
                        .join(" · "),
                    href: `/music/${album.slug}`,
                })),
            },
            { type: "list", title: "Works with", items: collaborators.map(collaboratorItem) },
        ],
        links: [{ label: `${member.name}'s page`, href: crewMemberPath(member) }, ...member.sameAs.map(serviceLink)],
        who: member.slug,
    });
}

function memberCard(member: CrewMember, portraits: Readonly<Record<string, MagazinePortrait>>): MagazineMember {
    return {
        slug: member.slug,
        name: member.name,
        roles: member.roles,
        standing: standing(member),
        summary: member.summary,
        from: member.homeLocation ?? null,
        portrait: memberPortrait(member.slug, portraits),
        article: member.slug,
        href: crewMemberPath(member),
    };
}

/**
 * The issue, built from the site's own data. `tracks` adds the catalogue's credits (songs and
 * collaborators); without it the features still carry the stories, the albums with their own
 * tracklists (Loudest Loaf's included) and everything else.
 */
export function buildMagazine(input: MagazineInput = {}): MagazineIssue {
    const tracks = withRepoTracklists(input.tracks ?? []);
    const accolades = input.accolades ?? ACCOLADES;
    const portraits = input.portraits ?? MAGAZINE_PORTRAITS;
    const founders = CREW.filter((member) => member.founder);

    const features = CREW.map((member) => feature(member, tracks, portraits));

    const crew: MagazineArticle = {
        ...article({
            slug: MAGAZINE_CREW,
            kind: "crew",
            kicker: "Who's who",
            headline: "The Crew",
            dek: `The members of ${LOAF_MUZIK.name}: ${listNames(CREW.map((member) => member.name))}${
                founders.length === CREW.length ? `, who founded ${LOAF_RECORDS.name}` : ""
            }.`,
            image: IMAGES.studio,
            blocks: [
                { type: "members", members: CREW.map((member) => memberCard(member, portraits)) },
                {
                    type: "facts",
                    title: LOAF_MUZIK.name,
                    facts: [
                        { label: "Based", value: LOAF_MUZIK.location },
                        { label: "Since", value: COLLECTIVE_FACTS.since },
                        { label: "Studio", value: COLLECTIVE_FACTS.studio },
                        { label: "Label", value: LOAF_RECORDS.name },
                    ],
                },
            ],
            // No way out to /bio here: the crew lives in the magazine (each card links its member's own page)
            links: [],
            who: null,
        }),
        // One spread, laid out as a page of cards (textures/magazine-pages)
        spreads: 1,
    };

    const story = article({
        slug: "loaf-muzik",
        kind: "story",
        kicker: "The story",
        headline: `${LOAF_MUZIK.name} and ${LOAF_RECORDS.name}`,
        dek: LOAF_RECORDS.summary,
        image: IMAGES.letters,
        blocks: [
            { type: "paragraphs", paragraphs: LOAF_MUZIK.history },
            {
                type: "facts",
                facts: [
                    { label: "Based", value: LOAF_MUZIK.location },
                    { label: "Founded by", value: listNames(founders.map((member) => member.name)) },
                    { label: "Also written", value: LOAF_MUZIK.alternateNames.join(", ") },
                    { label: "Sound", value: LOAF_MUZIK.genres.join(", ") },
                ],
            },
        ],
        links: [{ label: "The bio", href: "/bio" }, ...LOAF_MUZIK.sameAs.map(serviceLink), ...LOAF_RECORDS.sameAs.map(serviceLink)],
        who: null,
    });

    const discography = article({
        slug: "discography",
        kind: "discography",
        kicker: "Discography",
        headline: "The records",
        dek: null,
        image: null,
        blocks: [
            {
                type: "list",
                title: "Albums",
                items: ALBUM_RELEASES.map((album) => {
                    const credits = albumTrackCredits(album, tracks);
                    const total = credits.length;
                    // On an album by someone off the roster, how much of it is the crew's
                    const crewOn = isCrewOrCollective(album.artist)
                        ? []
                        : CREW.map((member) => ({ member, count: credits.filter((song) => isCredited(song, member.name)).length }))
                              .filter(({ count }) => count > 0)
                              .map(({ member, count }) => `${member.name} on ${count}`);
                    return {
                        text: album.name,
                        meta: [album.artist, year(album.released), album.producer ? `Produced by ${album.producer}` : null, total ? `${total} tracks` : null, ...crewOn]
                            .filter(Boolean)
                            .join(" · "),
                        href: `/music/${album.slug}`,
                    };
                }),
            },
            {
                type: "list",
                title: "Mixtapes",
                items: VIDEO_TAPES.map((tape) => ({ text: tape.name, meta: `${tape.artist} · Full tape on video`, href: `/videos?v=${tape.youtubeId}` })),
            },
        ],
        links: [
            { label: "All the music", href: "/music" },
            { label: "Videos", href: "/videos" },
        ],
        who: null,
    });

    const collaborators = article({
        slug: "collaborators",
        kind: "collaborators",
        kicker: "On the records",
        headline: "Who they work with",
        dek: null,
        image: null,
        blocks: founders.map((member) => ({
            type: "list" as const,
            title: member.name,
            items: workedWith(member.name, tracks).map(collaboratorItem),
        })),
        links: founders.map((member) => ({ label: member.name, href: crewMemberPath(member) })),
        who: null,
    });

    const press = article({
        slug: "press",
        kind: "press",
        kicker: "Press",
        headline: "In the press",
        dek: null,
        image: null,
        blocks: [{ type: "list", title: "Coverage", items: PRESS.map((entry) => ({ text: entry.title, meta: entry.outlet, href: entry.url, external: true })) }],
        links: [],
        who: null,
    });

    const screen = CREW.filter((member) => member.screen?.length).map((member) =>
        article({
            slug: `${member.slug}-on-screen`,
            kind: "screen",
            kicker: "On screen",
            headline: `${member.name} on screen`,
            dek: null,
            image: null,
            blocks: [{ type: "list", title: "Credits", items: (member.screen ?? []).map((credit) => ({ text: credit })) }],
            links: [{ label: `${member.name}'s page`, href: crewMemberPath(member) }],
            who: member.slug,
        })
    );

    const accoladesPage = accolades.length
        ? [
              article({
                  slug: "accolades",
                  kind: "accolades",
                  kicker: "Accolades",
                  headline: "Accolades",
                  dek: null,
                  image: null,
                  blocks: [
                      {
                          type: "list",
                          title: "Achievements",
                          items: accolades.map((entry) => ({
                              text: entry.title,
                              meta: [entry.year ? String(entry.year) : null, entry.source ?? null].filter(Boolean).join(" · ") || undefined,
                              href: entry.url,
                              external: entry.url ? !entry.url.startsWith("/") : undefined,
                          })),
                      },
                  ],
                  links: [],
                  who: null,
              }),
          ]
        : [];

    const faq = article({
        slug: "faq",
        kind: "faq",
        kicker: "Questions",
        headline: "What people ask",
        dek: null,
        image: null,
        blocks: [{ type: "qa", items: LOAF_FAQ.map((entry) => ({ question: entry.question, answer: entry.answer })) }],
        links: [{ label: "The bio", href: "/bio#faq" }],
        who: null,
    });

    const inside = [crew, ...features, story, discography, collaborators, ...screen, press, ...accoladesPage, faq].filter((entry) => entry.blocks.length > 0);

    // The cover carries the contents: every article inside, each pointing to its pages
    const cover = article({
        slug: "cover",
        kind: "cover",
        kicker: LOAF_MUZIK.location,
        headline: LOAF_MUZIK.name,
        dek: LOAF_MUZIK.summary,
        image: IMAGES.crew,
        blocks: [{ type: "list", title: "In this issue", items: inside.map((entry) => ({ text: entry.headline, meta: entry.kicker, article: entry.slug })) }],
        links: [],
        who: null,
    });

    const articles = [cover, ...inside];

    const spreads: MagazineSpread[] = [];
    for (const entry of articles) {
        // The cover is the closed magazine: one spread
        const parts = entry.kind === "cover" ? 1 : entry.spreads;
        for (let part = 0; part < parts; part++) spreads.push({ index: spreads.length, article: entry.slug, part, parts });
    }

    return { title: "Loaf Magazine", masthead: "LOAF", articles, spreads };
}

export function magazineArticle(issue: MagazineIssue, slug: string | null | undefined): MagazineArticle | undefined {
    return slug ? issue.articles.find((entry) => entry.slug === slug) : undefined;
}

/** Short names a deep link or openMagazine({ article }) may use (?view=mag&who=shadow) */
export const WHO_ALIASES: Readonly<Record<string, string>> = {
    shadow: "shadow-the-great",
    oso: "oso-dope",
    loaf: "loaf-muzik",
    "the-crew": MAGAZINE_CREW,
};

function firstSpread(issue: MagazineIssue, slug: string): number {
    return issue.spreads.find((spread) => spread.article === slug)?.index ?? -1;
}

/** The article a slug or short name (WHO_ALIASES) names, if the issue has it; null when there's none */
export function resolveWho(issue: MagazineIssue, who: string | null | undefined): string | null {
    if (!who) return null;
    const key = who.toLowerCase();
    if (firstSpread(issue, key) >= 0) return key;
    const alias = WHO_ALIASES[key];
    return alias && firstSpread(issue, alias) >= 0 ? alias : null;
}

/** The first spread of an article, by its slug or a short name (shadow, oso, crew …), or -1 */
export function articleSpread(issue: MagazineIssue, slug: string | null | undefined): number {
    const resolved = resolveWho(issue, slug);
    return resolved ? firstSpread(issue, resolved) : -1;
}

/** The printed page an article starts on: 1 for the cover, then the left page of its first spread (spread × 2); null if it isn't in the issue */
export function articlePage(issue: MagazineIssue, slug: string | null | undefined): number | null {
    const spread = articleSpread(issue, slug);
    if (spread < 0) return null;
    return spread === 0 ? 1 : spread * 2;
}

/** The article on a spread */
export function articleAtSpread(issue: MagazineIssue, spread: number): MagazineArticle {
    const index = Math.min(issue.spreads.length - 1, Math.max(0, Math.round(spread)));
    return magazineArticle(issue, issue.spreads[index]?.article) ?? issue.articles[0];
}

/** Every piece of text in the issue, for checks: what a reader can read */
export function magazineText(issue: MagazineIssue): string {
    const parts: string[] = [issue.title, issue.masthead];
    for (const entry of issue.articles) {
        parts.push(entry.kicker, entry.headline, entry.dek ?? "", entry.image?.alt ?? "");
        for (const block of entry.blocks) {
            if (block.type === "paragraphs") parts.push(...block.paragraphs);
            else if (block.type === "facts") parts.push(block.title ?? "", ...block.facts.flatMap((fact) => [fact.label, fact.value]));
            else if (block.type === "list") parts.push(block.title, ...block.items.flatMap((item) => [item.text, item.meta ?? ""]));
            else if (block.type === "members")
                parts.push(
                    block.title ?? "",
                    ...block.members.flatMap((member) => [member.name, member.standing, ...member.roles, member.summary, member.from ?? "", member.portrait?.alt ?? ""])
                );
            else parts.push(block.title ?? "", ...block.items.flatMap((item) => [item.question, item.answer]));
        }
        parts.push(...entry.links.map((link) => link.label));
    }
    return parts.filter(Boolean).join("\n");
}
