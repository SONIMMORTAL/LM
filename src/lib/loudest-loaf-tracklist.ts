/**
 * "Loudest Loaf" by Rah Tha Ruler: its titles, artists and running order. The songs play
 * from the private LOUDESTLOAF bucket (lib/albums), whose file names carry the titles but
 * not who's on each song, so each file is matched to its line here, the way The Commission's
 * are (lib/commission-tracklist).
 *
 * The artists are as the files tag them, everyone billed as an artist: nobody on this album
 * is credited as a feature or a producer.
 *
 * Pure data with no imports, so node's test runner can load it.
 */

export interface LoudestLoafTrackSpec {
    position: number;
    title: string;
    /** As the file tags it: "Rah Tha Ruler, Shadow The Great, Pepito" */
    artist: string;
    /** Its file in the LOUDESTLOAF bucket's root */
    storageFilename: string;
}

export const LOUDEST_LOAF_ALBUM_NAME = "Loudest Loaf";

export const LOUDEST_LOAF_TRACKLIST: readonly LoudestLoafTrackSpec[] = [
    { position: 1, title: "Sincere", artist: "Rah Tha Ruler, Shadow The Great, Pepito", storageFilename: "01. Sincere.mp3" },
    { position: 2, title: "Ninja", artist: "Rah Tha Ruler, Shadow The Great, Pepito", storageFilename: "02. Ninja.mp3" },
    { position: 3, title: "Walk Wit Me", artist: "Rah Tha Ruler, Shadow The Great, Pepito", storageFilename: "03. Walk Wit Me.mp3" },
    { position: 4, title: "Mind", artist: "Rah Tha Ruler, Shadow The Great, Genesis", storageFilename: "04. Mind.mp3" },
    { position: 5, title: "Sak Pase", artist: "Rah Tha Ruler, A2MBreezy, Shadow The Great, King illa", storageFilename: "05. Sak Pase.mp3" },
    { position: 6, title: "7 Mayne", artist: "Ruggz, Rah Tha Ruler, Shadow The Great", storageFilename: "06. 7 Mayne.mp3" },
    { position: 7, title: "Yellow Brick Road", artist: "Rah Tha Ruler, Shadow The Great, Pepito", storageFilename: "07. Yellow Brick Road.mp3" },
    { position: 8, title: "5AM in the Ville", artist: "Rah Tha Ruler, Shadow The Great, Dj Rell", storageFilename: "08. 5AM in the Ville.mp3" },
    { position: 9, title: "Build", artist: "Rah Tha Ruler, Shadow The Great, Doe, King illa", storageFilename: "09. Build.mp3" },
    { position: 10, title: "Vybz Bartel", artist: "Rah Tha Ruler, Shadow The Great, King illa", storageFilename: "10. Vybz Bartel.mp3" },
    { position: 11, title: "BLINDING", artist: "Rah Tha Ruler, Shadow The Great, Ruggz", storageFilename: "11. BLINDING.mp3" },
    { position: 12, title: "Mercy", artist: "Rah Tha Ruler, Shadow The Great, King illa", storageFilename: "12. Mercy.mp3" },
    { position: 13, title: "Get Money", artist: "Shadow The Great, Rah Tha Ruler, King illa", storageFilename: "13. Get Money.mp3" },
    { position: 14, title: "Time Remix", artist: "Rah Tha Ruler, Ruggz", storageFilename: "14. Time Remix.mp3" },
    { position: 15, title: "Esteban's Revenge", artist: "Rah Tha Ruler, Shadow The Great, Pepito", storageFilename: "15. Esteban's Revenge.mp3" },
    { position: 16, title: "Slavoki", artist: "Rah Tha Ruler, Shadow The Great", storageFilename: "16. Slavoki.mp3" },
];

export function isLoudestLoafAlbumName(album: string | null | undefined): boolean {
    return album?.trim().toLowerCase() === LOUDEST_LOAF_ALBUM_NAME.toLowerCase();
}

/** The line a file in the bucket is, by its name */
export function findLoudestLoafTrackSpec(filename: string | null | undefined): LoudestLoafTrackSpec | undefined {
    const name = filename?.split("/").pop()?.trim().toLowerCase();
    if (!name) return undefined;
    return LOUDEST_LOAF_TRACKLIST.find((spec) => spec.storageFilename.toLowerCase() === name);
}
