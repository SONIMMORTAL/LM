"use client";
"use no memo";

import { create } from "zustand";

/**
 * What the table's 3D pages tell the DOM: a print clicked in the black book opens the
 * gallery's lightbox (hud/BookPanel shows it). Kept apart from the room store, which is shared.
 */
interface PageFlipBridge {
    /** The print up in the lightbox, by gallery id */
    lightbox: string | null;
    openLightbox: (printId: string) => void;
    closeLightbox: () => void;
}

export const usePageFlipBridge = create<PageFlipBridge>()((set) => ({
    lightbox: null,
    openLightbox: (printId) => set({ lightbox: printId }),
    closeLightbox: () => set({ lightbox: null }),
}));
