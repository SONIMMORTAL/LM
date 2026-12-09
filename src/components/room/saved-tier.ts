import { SAVED_TIER_KEY, serializeSavedTier, type QualityTier, type SavedDpr } from "@/lib/room/tier";

/**
 * Remember a tier for this GPU in localStorage (loaf_room_tier), which lib/room/tier decideTier
 * reads back on Auto: so the next visit or reload starts there. Written when the runtime monitor
 * steps down (scene/RoomCanvas, with its DPR ceilings), when the visitor picks a tier in the
 * Quality menu, when a lost context steps the room down (RoomExperience) and when the crash
 * guard drops a load to Low (RoomGate). Light on purpose: the gate loads it before three.
 */
export function saveTier(renderer: string | null, tier: QualityTier, dpr?: SavedDpr): void {
    try {
        localStorage.setItem(SAVED_TIER_KEY, serializeSavedTier(renderer, tier, dpr));
    } catch {
        /* private mode: nothing remembered */
    }
}

/**
 * Forget the saved tier: picking Auto in the Quality menu hands the choice back to the device,
 * so a tier the visitor picked earlier mustn't keep starting later visits there. The runtime
 * monitor saves again if this GPU has to step down; the crash guard keeps its own count.
 */
export function clearSavedTier(): void {
    try {
        localStorage.removeItem(SAVED_TIER_KEY);
    } catch {
        /* private mode: nothing to forget */
    }
}
