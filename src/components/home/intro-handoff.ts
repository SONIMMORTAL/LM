/**
 * How the room tells LoafIntro its first view is up, so the film gives way to it instead of
 * holding a ready room behind it for the rest of its ten seconds. RoomGate announces it when
 * the room reports P0 ready; the intro's boot script (inline in the page's HTML, so it runs
 * before any of the page's JavaScript) listens for it on the document.
 */
export const ROOM_READY_EVENT = "loaf:room-ready";
export const INTRO_ELIGIBILITY_EVENT = "loaf:intro-eligibility";

/** Send the room's existing probe result before starting the room, without waiting for a decoder. */
export function announceIntroEligibility(eligible: boolean): void {
    if (typeof document === "undefined") return;
    document.dispatchEvent(new CustomEvent(INTRO_ELIGIBILITY_EVENT, { detail: eligible }));
}

export function announceRoomReady(): void {
    if (typeof document === "undefined") return;
    document.dispatchEvent(new Event(ROOM_READY_EVENT));
}
