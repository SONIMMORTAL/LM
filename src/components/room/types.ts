/**
 * Types shared across the room's gate, scene and HUD. Type-only, so the gate (in the main
 * bundle) can import them without pulling the room chunk in.
 */

import type { Matrix4 } from "three";
import type { CrateItem, RoomTrack } from "@/lib/room/catalog";
import type { QualityChoice, QualityTier } from "@/lib/room/tier";

/** Why the room handed over to the poster room (RoomGate) */
export type RoomExitReason =
    /** "2D" in the Quality menu */
    | "quality-2d"
    /** The third WebGL context loss, or a second one at Low */
    | "context-lost"
    /** RoomErrorBoundary caught, or an unhandledrejection matched /webgl context/i */
    | "error"
    /** P0 wasn't on screen within the gate's visible-time budget */
    | "timeout";

/** What RoomGate hands the dynamically loaded RoomExperience */
export interface RoomExperienceProps {
    tracks: RoomTrack[];
    /** Tape tracklists by album name, when the server passed them */
    tapeTracklists?: Record<string, string[]>;
    isPhone: boolean;
    tier: QualityTier;
    /** Why that tier, for the debug overlay */
    tierReason: string;
    /** Where Auto starts this device (lib/room/device-class): what picking Auto in the menu goes back to */
    autoTier: QualityTier;
    quality: QualityChoice;
    renderer: string | null;
    /** The highest canvas DPR this device gets on any tier (lib/room/device-class deviceDprCap: older Androids), null for the tier's own */
    dprCap: number | null;
    debug: boolean;
    /** Draw the baked lighting (false with ?bake=0) */
    bake: boolean;
    /** Leave for the 2D home: the gate shows the poster room (and toasts for failures) */
    onExit: (reason: RoomExitReason) => void;
    /** P0 is on screen: the gate cancels its ready timer and clears the crash flag after 10 s more */
    onReady: () => void;
}

/** What the crate hands the hero mesh it lifts out (JewelCase for cd/book, Cassette for tape) */
export interface HeroItemProps {
    item: CrateItem;
    /**
     * The picked instance's world matrix when it was picked: the hero starts there and arcs
     * to the inspect anchor; null when it should appear at the anchor (deep link, reduced motion)
     */
    from: Matrix4 | null;
    /** True while it flies back into the crate after closeInspect */
    leaving: boolean;
    /** Called once the return flight lands, so the crate can show the instance again */
    onReturned: () => void;
    /**
     * Which way the flight leaves its spot (and comes back into it), world space: by default
     * straight up out of the crate; the counter display sends it out toward the room first,
     * so it clears the shelf above and the lip in front
     */
    arc?: readonly [number, number, number];
}
