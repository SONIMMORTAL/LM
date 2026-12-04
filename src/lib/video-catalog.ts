/**
 * The videos written into the site by hand: the classic music videos and the Loaf TV / live
 * list on /videos, and the reel on /loaf-films. Pure data, so the videos page, the films page
 * and the 3D room's DVD tower (through /api/room/videos) all read the same lists. The
 * channel's newest uploads come from lib/youtube-feed, the admin's additions from the
 * `videos` table, and the full tapes from lib/video-tapes.
 *
 * Relative imports only, no React: node's test runner loads this.
 */

/** A video row as the videos page has always shaped it (both id spellings kept for its lookups) */
export interface CatalogVideo {
    id: string;
    title: string;
    description: string;
    youtube_id: string;
    youtubeId?: string;
}

/** The classic music videos, after the channel's uploads and the admin's additions on /videos */
export const STATIC_VIDEOS: CatalogVideo[] = [
    {
        id: "classic-1",
        title: "Shadow The Great - Lost City | prod by Ruggz feat. Grandpadre",
        description: "Directed by Sage Wolf. Screenplay by Bryan Oso Reynoso.",
        youtube_id: "OOx9QAeRo8E",
        youtubeId: "OOx9QAeRo8E",
    },
    {
        id: "classic-2",
        title: "Abel - Rah Tha Ruler & Shadow The Great | Prod by Gradis Nice",
        description: "Directed & edited by Loaf Films.",
        youtube_id: "41Zx0etfnkM",
        youtubeId: "41Zx0etfnkM",
    },
    {
        id: "classic-3",
        title: "Shadow The Great - Soul | Prod by Seyes Finest",
        description: "Official music video. Directed by Loaf Films.",
        youtube_id: "jHGAyWqaZ88",
        youtubeId: "jHGAyWqaZ88",
    },
    {
        id: "classic-4",
        title: "Shadow The Great - Jeeps | prod by Ruggz",
        description: "Directed & Colored by Loaf Films. VFX by AR immortal.",
        youtube_id: "ONVI4qys5A4",
        youtubeId: "ONVI4qys5A4",
    },
    {
        id: "classic-5",
        title: "Ruggz + Shadow The Great Freestyle",
        description: "Raw freestyle session. Brooklyn streets.",
        youtube_id: "vkoR3SklWo8",
        youtubeId: "vkoR3SklWo8",
    },
    {
        id: "classic-8",
        title: "LOAF MUZIK - ROLLIN (Prod By KidzinBrooklyn)",
        description: "Directed & Edited by Loaf Films.",
        youtube_id: "328OKzVaoTQ",
        youtubeId: "328OKzVaoTQ",
    },
    {
        id: "classic-9",
        title: "LOAF MUZIK - Thank You",
        description: "Official Video. Loaf Records.",
        youtube_id: "w1Qkdp37rmw",
        youtubeId: "w1Qkdp37rmw",
    },
    {
        id: "classic-10",
        title: "Shadow The Great - Desperado | Prod by Ruggz",
        description: "Official Video. Loaf Records.",
        youtube_id: "YQLPMoA-fRM",
        youtubeId: "YQLPMoA-fRM",
    },
    {
        id: "classic-11",
        title: "Coyote beatz - BK feat. Shadow The Great",
        description: "Official Video.",
        youtube_id: "ZcmDVkF9Rk4",
        youtubeId: "ZcmDVkF9Rk4",
    },
    {
        id: "classic-12",
        title: "LOAF MUZIK - SHOGUN ARMY | Prod. By Gradis Nice",
        description: "Official Video. Loaf Records.",
        youtube_id: "eAdCJga8xis",
        youtubeId: "eAdCJga8xis",
    },
    {
        id: "classic-13",
        title: "Shadow The Great - Shinobi Warz",
        description: "Official Video. Loaf Records.",
        youtube_id: "bZB1NS4JnsY",
        youtubeId: "bZB1NS4JnsY",
    },
];

/** "Live With LOAF!": Loaf TV's episodes and the live sets */
export const LIVE_VIDEOS: CatalogVideo[] = [
    {
        id: "live-1",
        title: "50 Years of Hip Hop Live Mix feat. Shadow , OSO , Grandpadre , Ruggz @Soul Purpose",
        description: "Live performance celebrating 50 years of Hip Hop.",
        youtube_id: "mWrKmLRaxrc",
        youtubeId: "mWrKmLRaxrc",
    },
    {
        id: "live-2",
        title: "LOAF T.V FINALE",
        description: "The final episode.",
        youtube_id: "ZXjpK2VFtN8",
        youtubeId: "ZXjpK2VFtN8",
    },
    {
        id: "live-3",
        title: "LOAF T.v ep 6",
        description: "New episode of Loaf Tv. Knowledge Born.",
        youtube_id: "X3wiczoP6-8",
        youtubeId: "X3wiczoP6-8",
    },
    {
        id: "live-4",
        title: "Loaf TV ep 5",
        description: "Episode 5 of Loaf Tv.",
        youtube_id: "U1q6eMQyvpI",
        youtubeId: "U1q6eMQyvpI",
    },
    {
        id: "live-5",
        title: "Loaf tv ep4",
        description: "Episode 4 of Loaf Tv.",
        youtube_id: "DXCZP-RWPC4",
        youtubeId: "DXCZP-RWPC4",
    },
    {
        id: "live-6",
        title: "LOAF TV EP 3",
        description: "Episode 3 of Loaf Tv.",
        youtube_id: "DPoGE-SszVw",
        youtubeId: "DPoGE-SszVw",
    },
    {
        id: "live-7",
        title: "LOAF TV ep2",
        description: "Episode 2 of Loaf Tv.",
        youtube_id: "gPBLD0QRjoQ",
        youtubeId: "gPBLD0QRjoQ",
    },
    {
        id: "live-8",
        title: "Loaf Records Live Session",
        description: "Official Live Performance.",
        youtube_id: "oSNfXYz6a14",
        youtubeId: "oSNfXYz6a14",
    },
];

/** A frame on the Loaf Films reel */
export interface FilmReelEntry {
    youtubeId: string;
    title: string;
    credit?: string;
}

/** The frames on the /loaf-films reel, in order */
export const LOAF_FILMS_REEL: FilmReelEntry[] = [
    {
        youtubeId: "OOx9QAeRo8E",
        title: "Shadow The Great — Lost City",
        credit: "Directed by Sage Wolf",
    },
    {
        youtubeId: "41Zx0etfnkM",
        title: "Abel — Rah Tha Ruler & Shadow The Great",
        credit: "Directed by Loaf Films",
    },
    {
        youtubeId: "jHGAyWqaZ88",
        title: "Shadow The Great — Soul",
        credit: "Prod. by Seyer",
    },
    {
        youtubeId: "ONVI4qys5A4",
        title: "Shadow The Great — Jeeps",
        credit: "Prod. by Ruggz",
    },
];
