/**
 * What the HUD says about the art on the walls (PosterLightbox, RoomMap), in one place so the
 * two never disagree: only the label's and the crew's own pieces are called "our art". Art the
 * site owner supplied for the walls (rights `supplied` in art/posters.yaml) is "From our
 * collection", never ours to claim.
 */

export type PosterRights = "own" | "licensed" | "public-domain" | "supplied";

/** The click-to-view box's line under each piece's credit */
export const POSTER_RIGHTS_LABEL: Readonly<Record<PosterRights, string>> = {
    own: "Our own art",
    licensed: "Licensed art",
    "public-domain": "Public domain",
    supplied: "From our collection",
};

/**
 * The room map's line for the walls: "N pieces of our art" only while every piece is our own,
 * otherwise a count that claims nothing ("N pieces on the walls")
 */
export function wallArtSummary(art: ReadonlyArray<{ rights: PosterRights }>): string {
    const allOurs = art.length > 0 && art.every((piece) => piece.rights === "own");
    return `${art.length} pieces ${allOurs ? "of our art" : "on the walls"}, with credits`;
}
