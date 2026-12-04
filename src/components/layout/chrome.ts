/**
 * The room HUD's visual language, shared by the inner pages' header and footer so the
 * site reads as one place: mono uppercase chips on the near-black bar, the cream pill for
 * where you are, the white Bag pill and the moss-green focus ring.
 *
 * Border colours here (and in Header/Footer) carry Tailwind's `!`: globals.css sets
 * `* { border-color }` outside any cascade layer, which beats every layered border-colour
 * utility, so without it each border would come out the same beige.
 */

/** Keyboard focus ring, as in the room */
export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9EC294]";

/** A round-ended chip on the dark bar (account, menu, socials) */
export const CHIP = `flex h-9 items-center gap-1.5 rounded-full border border-white/25! bg-white/[0.06] px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-100 transition-colors hover:border-[#9EC294]! hover:text-white ${FOCUS}`;

/** A section pill; `current` lights it up cream like the room's current station tab */
export function pillClass(current: boolean, size: "bar" | "sheet" = "bar"): string {
    const shape =
        size === "bar"
            ? "h-8 px-3.5 text-[10px] tracking-[0.18em]"
            : "h-11 w-full justify-center px-3 text-[10px] tracking-[0.2em]";
    const tone = current
        ? "bg-[#FAF9F6] text-[#141714]"
        : size === "bar"
          ? "text-zinc-200 hover:bg-white/10 hover:text-white"
          : "border border-white/15! bg-white/[0.04] text-zinc-100 hover:border-[#9EC294]! hover:text-white";
    return `flex items-center whitespace-nowrap rounded-full font-mono font-bold uppercase transition-colors ${shape} ${tone} ${FOCUS}`;
}

/** The white Bag pill, the same as the room's */
export const BAG =
    `relative flex h-9 shrink-0 items-center gap-1.5 rounded-full border-2 border-white! bg-white px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-[#141714] transition-colors hover:border-[#9EC294]! hover:bg-[#365332] hover:text-white ${FOCUS}`;
