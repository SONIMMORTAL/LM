/**
 * The room's keys, on a window capture-phase listener so they run before MusicPlayer's
 * document listener (which skips events that are defaultPrevented). Active only once the
 * intro is over (store.introDone: html.intro-done, or no intro this visit) and while focus
 * is on the stage (not in a dialog, menu or input).
 *
 * In focus "crate", ←/→ flip and Enter lifts the front item out; in "shelf" (the new-release
 * display on the counter), ←/→ move along its releases and Enter lifts the one picked out; in
 * "inspect", ←/→ turn the held item front ↔ back (the keyboard's drag-rotate, so the back
 * insert's tracklist is reachable) and Enter opens or closes the case. M2 zones:
 *  - "rack": ←/→ move along the rail (stepRack), Enter turns the garment in focus toward you,
 *    then brings it close (the garment card)
 *  - "garment": ←/→ turn it front ↔ back (setRackSide) where that colour has a back picture
 *  - "tower" and "tv": ←/→ turn the DVD tower a face (turnTower; at the TV until a video
 *    plays), Enter plays the case pulled out
 *  - "book" / "mag": ←/→ turn a page; Enter in the magazine opens the reader
 * Esc goes one level up anywhere; [ and ] step a station back or on round the ring (the
 * phone dock's order, lib/room/stations RING_ORDER), from anywhere in the room, putting down
 * whatever is lifted or open on the way. Other items are a Tab away in the RoomMap. Every key it
 * uses is preventDefault'ed, so the player doesn't also seek. Space, Shift+←/→ and M stay
 * with the player, except that Space on a focused room button presses the button. With focus
 * on <body> (or on a container round the stage, like the <main> a click focuses), the keys are
 * the room's only while the stage is on screen.
 */

import { turnHero } from "./scene/JewelCase";
import { selectNewReleases, selectPickedMerch, useRoomStore } from "./store";

export interface RoomKeyboardOptions {
    /** The stage div; keys count only while focus is inside it (or on <body>, or on something round it) */
    stage: HTMLElement;
    /** Esc: one level up (RoomExperience decides between history.back and store.back) */
    onBack: () => void;
}

/** Focus inside these keeps its own keys */
const OWN_KEYS =
    'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-room-keys="off"]';

/** Enter on these activates them, so the room leaves Enter alone */
const ACTIVATES = 'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemradio"], [role="tab"], [role="option"]';

/** Returns the detach function */
export function attachRoomKeyboard({ stage, onBack }: RoomKeyboardOptions): () => void {
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (!stage.isConnected) return;
        const target = event.target instanceof Element ? event.target : null;

        // Space presses a focused room button (its default action, left alone); stopping the
        // keydown here keeps MusicPlayer's document shortcut from cancelling it to toggle play
        if (event.key === " " && target && stage.contains(target) && target.closest(ACTIVATES)) {
            event.stopPropagation();
            return;
        }

        const active = document.activeElement;
        // Focus nowhere in particular: <body>, or a container round the stage (a click on the
        // canvas focuses the layout's <main tabindex=-1>, the skip link's target)
        const unfocused = !active || active === document.body || active.contains(stage);
        if (!unfocused && !stage.contains(active)) return;
        if (target?.closest(OWN_KEYS)) return;

        const state = useRoomStore.getState();
        // Scrolled down to the rest of the page with focus nowhere in particular, the arrows seek the player
        if (unfocused && state.pauses.offscreen) return;
        // The intro's skip keys, a purchase modal or the cart have the keyboard; the shutter hasn't lifted yet
        if (!state.introDone || state.overlay || state.cartOpen || state.station === "entrance") return;

        const take = () => {
            event.preventDefault();
            event.stopPropagation();
        };

        switch (event.key) {
            case "[":
            case "]": {
                // Walk the ring a stop back or on (the zones keep ← and → for themselves)
                take();
                state.stepStation(event.key === "[" ? -1 : 1);
                return;
            }
            case "Escape": {
                if (!state.inspectSlug && state.station === "overview") return;
                take();
                onBack();
                return;
            }
            case "ArrowLeft":
            case "ArrowRight": {
                // Shift+arrows change the player's track
                if (event.shiftKey) return;
                const delta = event.key === "ArrowLeft" ? -1 : 1;
                switch (state.focus) {
                    case "crate":
                        take();
                        state.stepCrate(delta);
                        return;
                    case "shelf":
                        take();
                        state.stepShelf(delta);
                        return;
                    case "inspect":
                        take();
                        // Nothing to turn while it's still on its way up
                        turnHero(delta);
                        return;
                    case "rack":
                        take();
                        state.stepRack(delta);
                        return;
                    case "garment": {
                        // Kept from the player either way; it turns only where there's a back to show
                        take();
                        const colour = selectPickedMerch(state)?.colours.find((c) => c.name === state.rack.color);
                        if (state.station === "rack" && colour?.back) state.setRackSide(state.rack.side === "front" ? "back" : "front");
                        return;
                    }
                    case "tower":
                        take();
                        state.turnTower(-delta);
                        return;
                    case "tv":
                        // The tower stands beside the TV: the arrows turn it until a video plays
                        if (state.tv.playing) return;
                        take();
                        state.turnTower(-delta);
                        return;
                    case "book":
                        take();
                        state.turnBookPage(delta);
                        return;
                    case "mag":
                        if (state.mag.readerOpen) return;
                        take();
                        state.turnMagPage(delta);
                        return;
                    default:
                        return;
                }
            }
            case "Enter": {
                if (target?.closest(ACTIVATES)) return;
                switch (state.focus) {
                    case "crate": {
                        const item = state.items[state.crateIndex];
                        if (!item) return;
                        take();
                        state.inspect(item.slug);
                        return;
                    }
                    case "shelf": {
                        const entry = selectNewReleases(state)[state.shelfIndex];
                        if (!entry) return;
                        take();
                        state.inspect(entry.item.slug, "shelf");
                        return;
                    }
                    case "inspect":
                        take();
                        state.setInspectPhase(state.inspectPhase === "open" ? "held" : "open");
                        return;
                    case "rack": {
                        const garment = state.rail[state.rack.browseIndex];
                        if (!garment) return;
                        take();
                        if (state.rack.productId === garment.id && state.rack.phase === "turned") state.setRackPhase("closeup");
                        else state.pickProduct(garment.id);
                        return;
                    }
                    case "tv":
                    case "tower":
                        if (!state.tv.videoId || state.tv.playing) return;
                        take();
                        state.playVideo();
                        return;
                    case "mag":
                        if (state.mag.readerOpen) return;
                        take();
                        state.setMagReader(true);
                        return;
                    default:
                        return;
                }
            }
            default:
                return;
        }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
}
