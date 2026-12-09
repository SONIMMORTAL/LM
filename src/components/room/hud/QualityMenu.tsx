"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Film, Gauge, SlidersHorizontal, Smartphone, Volume2, VolumeX } from "lucide-react";
import { QUALITY_CHOICES, type QualityChoice } from "@/lib/room/tier";
import { hapticTick, hapticsSupported } from "../haptics";
import { useFilmLook } from "../materials/postfxSettings";
import { clearCrashFloor } from "../crash-guard";
import { clearSavedTier, saveTier } from "../saved-tier";
import { selectBaked, useRoomStore } from "../store";
import type { RoomExitReason } from "../types";

export interface QualityMenuProps {
    onExit: (reason: RoomExitReason) => void;
}

const LABELS: Record<QualityChoice, string> = { auto: "Auto", low: "Low", mid: "Mid", high: "High", "2d": "2D" };
const HINTS: Record<QualityChoice, string> = {
    auto: "Adjusts to your device",
    low: "Smoothest on older machines",
    mid: "Balanced",
    high: "Full detail",
    "2d": "Leave the 3D room",
};

const ITEMS = '[role="menuitemradio"], [role="menuitemcheckbox"]';

/**
 * The menu's shared workings: open state, closing on a click outside, the choices (Auto, Low,
 * Mid, High and 2D on every device), picking one (a tier sets the store's quality and tier,
 * RoomExperience remounts the canvas for it, and it's saved for this renderer, saved tier v2,
 * so later visits start there; Auto goes back to the device's own start (desktops and high-end
 * phones High, other phones Mid), forgets the pick and hands the tier back to the runtime
 * monitor; 2D leaves the room for the poster room) and the arrow keys, Home/End, Esc and Tab
 * inside it
 */
function useQualityMenu(onExit: (reason: RoomExitReason) => void, focusFirst: string) {
    const quality = useRoomStore((state) => state.quality);
    const tier = useRoomStore((state) => state.tier);
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const menuId = useId();

    const choices = QUALITY_CHOICES;

    useEffect(() => {
        if (!open) return;
        const root = rootRef.current;
        root?.querySelector<HTMLElement>(focusFirst)?.focus();
        const onClick = (event: MouseEvent) => {
            if (root && !root.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener("click", onClick);
        return () => document.removeEventListener("click", onClick);
    }, [open, focusFirst]);

    const focusButton = () => rootRef.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();

    const choose = (choice: QualityChoice) => {
        setOpen(false);
        const store = useRoomStore.getState();
        if (choice === "2d") {
            onExit("quality-2d");
            return;
        }
        // The chosen item is about to unmount with the menu: keep focus on the menu's button
        focusButton();
        store.setQuality(choice);
        // The visitor's own choice replaces a crash fallback's hold on this tab
        clearCrashFloor();
        if (choice !== "auto") {
            store.setTier(choice, `menu: ${choice}`);
            // Kept for this renderer, so the next visit or a reload starts there too
            saveTier(store.renderer, choice);
        } else {
            // Auto goes back to the device's own start, now and on the next visit
            // (the reason changes even when the tier doesn't, so the overlay stops saying "menu")
            store.setTier(store.autoTier, "auto: from the menu");
            clearSavedTier();
        }
        store.announce(`Quality: ${LABELS[choice]}`);
    };

    const onMenuKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ITEMS));
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (event.key === "Escape" || event.key === "Tab") {
            if (event.key === "Escape") event.preventDefault();
            setOpen(false);
            focusButton();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
        } else if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            items[event.key === "Home" ? 0 : items.length - 1]?.focus();
        }
    };

    const current = quality === "auto" ? `Auto · ${LABELS[tier]}` : LABELS[quality];

    return { open, setOpen, rootRef, menuId, choices, choose, onMenuKeyDown, quality, current };
}

function QualityItems({ choices, quality, choose, roomy }: { choices: ReadonlyArray<QualityChoice>; quality: QualityChoice; choose: (choice: QualityChoice) => void; roomy?: boolean }) {
    return (
        <>
            {choices.map((choice) => {
                const checked = quality === choice;
                return (
                    <li key={choice} role="none">
                        <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={checked}
                            tabIndex={-1}
                            onClick={() => choose(choice)}
                            className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 text-left outline-none transition-colors hover:bg-[#141714]/[0.06] focus-visible:bg-[#9EC294]/30 ${
                                roomy ? "py-1.5" : "py-2"
                            } ${choice === "2d" ? "mt-1 border-t border-[#141714]/10" : ""}`}
                        >
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                                {checked && <Check className="h-3.5 w-3.5 text-[#365332]" />}
                            </span>
                            <span className="flex flex-col">
                                <span className={`font-mono font-bold uppercase tracking-[0.2em] ${roomy ? "text-[11px]" : "text-[10px]"}`}>{LABELS[choice]}</span>
                                <span className={`text-[#61675E] ${roomy ? "text-[13px]" : "text-[11px]"}`}>{HINTS[choice]}</span>
                            </span>
                        </button>
                    </li>
                );
            })}
        </>
    );
}

/** A switch in the menu (menuitemcheckbox): an icon, a name, a hint and the toggle drawn on the right */
function SwitchItem({ on, onToggle, icon, name, hint }: { on: boolean; onToggle: () => void; icon: ReactNode; name: string; hint: string }) {
    return (
        <li role="none">
            <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                tabIndex={-1}
                onClick={onToggle}
                className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-[#141714]/[0.06] focus-visible:bg-[#9EC294]/30"
            >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[#365332]">{icon}</span>
                <span className="flex flex-1 flex-col">
                    <span className="font-mono text-[11px] font-bold uppercase tracking-[0.2em]">{name}</span>
                    <span className="text-[13px] text-[#61675E]">{hint}</span>
                </span>
                <span aria-hidden className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? "bg-[#365332]" : "bg-[#141714]/15"}`}>
                    <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-4" : ""}`} />
                </span>
            </button>
        </li>
    );
}

/**
 * Android's vibration under the thumb (haptics.ts): only where the browser can vibrate, so
 * never on an iPhone or iPad. Turning it on gives one tick to feel
 */
function HapticsItem() {
    const haptics = useRoomStore((state) => state.haptics);
    const setHaptics = useRoomStore((state) => state.setHaptics);
    if (!hapticsSupported()) return null;
    return (
        <SwitchItem
            on={haptics}
            onToggle={() => {
                setHaptics(!haptics);
                if (!haptics) hapticTick();
            }}
            icon={<Smartphone className="h-4 w-4" aria-hidden />}
            name="Vibration"
            hint="A tick as you move between stations"
        />
    );
}

/**
 * The film look (scene/PostFX: glow on the lights, the grade, vignette, grain): desktops on Mid
 * or High; with the baked lighting it is the approved colour grade, on High only, phones
 * included (postfxPolicy filmLookAvailable). Auto has it on for High; switching saves an explicit
 * on or off and rebuilds the canvas (as a quality change does), so focus goes back to the
 * menu's button first
 */
function FilmItem({ onSwitch }: { onSwitch: () => void }) {
    const film = useFilmLook();
    // With the baked lighting (High only) the pass is the approved colour grade: no glow, no grain
    const baked = useRoomStore(selectBaked);
    if (!film.available) return null;
    const name = baked ? "Colour grade" : "Film look";
    return (
        <>
            <SwitchItem
                on={film.on}
                onToggle={() => {
                    onSwitch();
                    film.toggle();
                    useRoomStore.getState().announce(`${name} ${film.on ? "off" : "on"}`);
                }}
                icon={<Film className="h-4 w-4" aria-hidden />}
                name={name}
                hint={baked ? "The room's finished colour" : "Glow, colour grade and grain"}
            />
            <li role="separator" className="mx-2 my-1 border-t border-[#141714]/10" />
        </>
    );
}

function MenuCard({ id, label, onKeyDown, className, children }: { id: string; label: string; onKeyDown: (event: KeyboardEvent<HTMLUListElement>) => void; className: string; children: ReactNode }) {
    return (
        <ul
            id={id}
            role="menu"
            aria-label={label}
            onKeyDown={onKeyDown}
            className={`absolute right-0 z-10 overflow-hidden rounded-2xl border-2 border-[#141714] bg-[#FAF9F6] p-1.5 text-[#141714] shadow-[0_18px_44px_rgba(0,0,0,0.5)] ${className}`}
        >
            {children}
        </ul>
    );
}

/** The desktop bar's quality chip: Auto / Low / Mid / High / 2D */
export function QualityMenu({ onExit }: QualityMenuProps) {
    const { open, setOpen, rootRef, menuId, choices, choose, onMenuKeyDown, quality, current } = useQualityMenu(
        onExit,
        '[role="menuitemradio"][aria-checked="true"]'
    );
    const isPhone = useRoomStore((state) => state.isPhone);
    const switchFilm = () => {
        setOpen(false);
        rootRef.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    };

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={open ? menuId : undefined}
                onClick={() => setOpen((value) => !value)}
                className="flex h-9 items-center gap-1.5 rounded-full border border-white/25 bg-black/45 px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-100 backdrop-blur-md transition-colors hover:border-[#9EC294] hover:text-white"
            >
                <Gauge className="h-3.5 w-3.5 text-[#9EC294]" />
                <span className="hidden sm:inline">{current}</span>
                <span className="sr-only sm:hidden">Quality: {current}</span>
                <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
            {open && (
                <MenuCard id={menuId} label="Quality" onKeyDown={onMenuKeyDown} className="top-11 w-56">
                    {/* A touch tablet swipes between stations too: its vibration switch is here */}
                    {isPhone && hapticsSupported() && (
                        <>
                            <HapticsItem />
                            <li role="separator" className="mx-2 my-1 border-t border-[#141714]/10" />
                        </>
                    )}
                    <FilmItem onSwitch={switchFilm} />
                    <QualityItems choices={choices} quality={quality} choose={choose} />
                </MenuCard>
            )}
        </div>
    );
}

/**
 * The phone bar's one settings button (a small round icon): the room's sounds on or off, the
 * vibration on or off (Android only), then the quality choices, in one short menu under the bar. Same keys as the desktop chip: arrows
 * move, Home/End jump, Esc or Tab closes and hands focus back to the button.
 */
export function RoomSettingsMenu({ onExit }: QualityMenuProps) {
    const { open, setOpen, rootRef, menuId, choices, choose, onMenuKeyDown, quality, current } = useQualityMenu(onExit, ITEMS);
    const switchFilm = () => {
        setOpen(false);
        rootRef.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    };
    const sfxMuted = useRoomStore((state) => state.sfxMuted);
    const toggleSfx = useRoomStore((state) => state.toggleSfx);

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={open ? menuId : undefined}
                aria-label={`Room settings: sound ${sfxMuted ? "off" : "on"}, quality ${current}`}
                onClick={() => setOpen((value) => !value)}
                className="group flex h-11 w-11 items-center justify-center rounded-full outline-none"
            >
                <span
                    className={`flex h-9 w-9 items-center justify-center rounded-full border backdrop-blur-md transition-colors group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[#9EC294] ${
                        open ? "border-[#FAF9F6] bg-[#FAF9F6] text-[#141714]" : "border-white/25 bg-black/50 text-zinc-100"
                    }`}
                >
                    <SlidersHorizontal className="h-4 w-4" aria-hidden />
                </span>
            </button>
            {open && (
                <MenuCard id={menuId} label="Room settings" onKeyDown={onMenuKeyDown} className="top-12 max-h-[calc(100dvh-3.75rem)] w-[min(17rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain">
                    <SwitchItem
                        on={!sfxMuted}
                        onToggle={toggleSfx}
                        icon={sfxMuted ? <VolumeX className="h-4 w-4" aria-hidden /> : <Volume2 className="h-4 w-4" aria-hidden />}
                        name="Room sounds"
                        hint="Crate flips, the tape deck, the needle"
                    />
                    <HapticsItem />
                    <li role="separator" className="mx-2 my-1 border-t border-[#141714]/10" />
                    <FilmItem onSwitch={switchFilm} />
                    <li aria-hidden className="px-2.5 pb-0.5 pt-1 font-mono text-[9px] font-bold uppercase tracking-[0.24em] text-[#365332]">
                        Quality · {current}
                    </li>
                    <QualityItems choices={choices} quality={quality} choose={choose} roomy />
                </MenuCard>
            )}
        </div>
    );
}
