/**
 * The cashier's other lines (the mutters) and how one is picked. Imported only by his lazy routine
 * (lib/room/cashier), never by the store or anything else the room loads first, so these strings
 * arrive with his own chunk after the room is ready.
 */

/**
 * What he mutters now and then while he stands, wanders or sits: the owner's seven, word for
 * word. Speech bubble only. Never announced to a screen reader (they are chatter: the counter
 * line is the one a screen-reader visitor hears).
 */
export const CASHIER_MUTTERS = [
    "God is good all the time.", // 0
    "I wonder what time Skinnymayne gon get here...", // 1
    "Dang, I'm hungry...", // 2
    "Somebody turn that TV up.", // 3
    "I been standing here all day.", // 4
    "Don't touch the records with greasy fingers.", // 5
    "Loudest Loaf out now. Just saying.", // 6
] as const;

export type MutterPlace = "stand" | "room" | "walking" | "stereo" | "tv" | "crate" | "couch";

/**
 * Which mutters suit where he is (indices into CASHIER_MUTTERS). "I been standing here all day."
 * only when he stands at the counter; "Somebody turn that TV up." only where he faces the TV (the
 * TV stop, the couch, and his room post, where he already looks at it); "Don't touch the records
 * with greasy fingers." only by records (the stand, the room post beside it, the crate). Every
 * list has at least four, so leaving out the last one said never empties it.
 */
export const MUTTERS_AT: Record<MutterPlace, readonly number[]> = {
    stand: [0, 1, 2, 4, 5, 6],
    room: [0, 1, 2, 3, 4, 5, 6],
    walking: [0, 1, 2, 6],
    stereo: [0, 1, 2, 6],
    tv: [0, 1, 2, 3],
    crate: [0, 2, 5, 6],
    couch: [0, 1, 2, 3, 6],
};

/**
 * The next mutter for where he is: an index into CASHIER_MUTTERS. `roll` is 0…1 from the injected
 * random source. Never returns `last` (the one he said before), so he never says the same thing
 * twice in a row.
 */
export function pickMutter(roll: number, last: number | null, place: MutterPlace): number {
    const candidates = MUTTERS_AT[place].filter((index) => index !== last);
    const at = Math.min(candidates.length - 1, Math.max(0, Math.floor(roll * candidates.length)));
    return candidates[at];
}
