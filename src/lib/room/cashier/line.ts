/**
 * What the cashier says at the counter and what he is called. On their own, away from his routine
 * (lib/room/cashier), so the store and the room map (the room's first download) carry a few
 * strings and not the state machine. His other lines (the mutters) live in ./mutters, which only
 * his lazy routine imports: they are not part of the room's first download.
 */

/** The owner's counter line, word for word: what he says when the visitor walks up to New releases or taps him. Never among his mutters (./mutters) */
export const CASHIER_LINE = "You buying something, or you just wasting my time?";
/** What the hotspot, the room map and the bubble call him */
export const CASHIER_LABEL = "The cashier";
/** What the live region reads when he says the counter line (his mutters are never read out) */
export const CASHIER_ANNOUNCEMENT = `${CASHIER_LABEL}: "${CASHIER_LINE}"`;
