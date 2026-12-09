"use client";

import Link from "next/link";
import { ArrowLeft, ArrowRight, Box, ShoppingBag } from "lucide-react";
import { useCart } from "@/context/CartContext";
import { LoafDeck } from "@/components/brand/LoafDeck";

/**
 * Why the poster is showing instead of the 3D room:
 *  - chosen: ?room=0, ?quality=2d, the Quality menu's 2D, or the room was left that way this session
 *  - unsupported: no WebGL2, or only software rendering
 *  - data: Save-Data or a 2G/3G connection
 *  - crashed: the crash guard (two loads this session died before the room settled)
 *  - failed: a render error, a lost GPU, too slow to open, or its chunk didn't load
 *  - noscript: JavaScript is off (server-rendered under a <noscript>)
 */
export type PosterReason = "chosen" | "unsupported" | "data" | "crashed" | "failed" | "noscript";

/** Where a second try at the room could work */
const RETRYABLE: ReadonlySet<PosterReason> = new Set(["chosen", "data", "failed"]);

const CAPTION: Record<PosterReason, string> = {
    chosen: "Still view of the room",
    unsupported: "This device can't run the 3D room, so here it is as a still",
    data: "Data saver is on, so here's the room as a still",
    crashed: "The 3D room didn't open here, so here it is as a still",
    failed: "The 3D room didn't open here, so here it is as a still",
    noscript: "Turn on JavaScript to walk around the 3D room",
};

/**
 * The stills, captured from the running room's overview (scripts/room/capture-poster.mjs):
 * High on a 1920×1080 desktop, and a 390×844 phone. Taller-than-wide screens get the phone
 * still; the same media query switches the hotspots, so they always sit on the picture shown.
 */
const PHONE_MEDIA = "(max-aspect-ratio: 9/10)";
const DESKTOP = { width: 1920, height: 1080 } as const;
const PHONE = { width: 390, height: 844 } as const;
const DESKTOP_SRCSET = "/room/poster/room-desktop-1280.webp 1280w, /room/poster/room-desktop-1920.webp 1920w";
const PHONE_SRCSET = "/room/poster/room-phone-780.webp 780w, /room/poster/room-phone-1170.webp 1170w";

const ALT =
    "The Loaf Records trap house: the clothing rack and the counter on the left; on the back wall, the stereo under a flat screen showing the LOAF subway-train piece, between a Malcolm X poster and a Black Panther Party collage; the TV and the DVD tower in the corner, the crate of CDs and tapes on the right, and the coffee table with the black book and Loaf Magazine.";

interface SpotLink {
    label: string;
    href: string;
}

interface Spot {
    id: string;
    /** What the pin says */
    label: string;
    /** The accessible name, which starts with the label */
    name: string;
    /** One page, or (New releases) a short list of them */
    href?: string;
    links?: SpotLink[];
    /** The point on the still, percent of its width and height */
    x: number;
    y: number;
    /**
     * Which way the label runs from the point; "edge-*" pins something out of a phone's frame
     * to that edge, with an arrow toward it
     */
    side: "right" | "left" | "edge-left" | "edge-right";
}

const NEW_RELEASES: SpotLink[] = [
    { label: "Loudest Loaf", href: "/music/loudest-loaf" },
    { label: "God Is Good", href: "/music/god-is-good" },
];

/** Hotspots on the desktop still (the overview at 16:9) */
const DESKTOP_SPOTS: Spot[] = [
    { id: "rack", label: "Clothing rack", name: "Clothing rack: the shop", href: "/shop", x: 16, y: 36, side: "right" },
    { id: "releases", label: "New releases", name: "New releases on the counter", links: NEW_RELEASES, x: 7, y: 66, side: "right" },
    { id: "book", label: "Black book", name: "Black book: the gallery", href: "/gallery", x: 46, y: 60, side: "left" },
    { id: "mag", label: "Magazine", name: "Magazine: the crew and the bio", href: "/bio", x: 54, y: 60, side: "right" },
    { id: "tv", label: "TV & DVDs", name: "TV and DVDs: the videos", href: "/videos", x: 73, y: 46, side: "left" },
    { id: "crate", label: "Crate", name: "Crate: all the music", href: "/music", x: 92.5, y: 57, side: "left" },
];

/**
 * Hotspots on the phone still (the phone's overview through the shutter opening); the rest of
 * the room is off its edges, so those pins sit low, over the couch, where they cover none of
 * the wall art or the screen
 */
const PHONE_SPOTS: Spot[] = [
    { id: "rack", label: "Clothing rack", name: "Clothing rack: the shop", href: "/shop", x: 0, y: 67, side: "edge-left" },
    { id: "releases", label: "New releases", name: "New releases on the counter", links: NEW_RELEASES, x: 0, y: 79, side: "edge-left" },
    { id: "tv", label: "TV & DVDs", name: "TV and DVDs: the videos", href: "/videos", x: 100, y: 67, side: "edge-right" },
    { id: "crate", label: "Crate", name: "Crate: all the music", href: "/music", x: 100, y: 74, side: "edge-right" },
    { id: "book", label: "Black book", name: "Black book: the gallery", href: "/gallery", x: 38, y: 60, side: "left" },
    { id: "mag", label: "Magazine", name: "Magazine: the crew and the bio", href: "/bio", x: 61.5, y: 60, side: "right" },
];

/** The room HUD's chip, less its height and fill */
const chipBase =
    "flex items-center gap-1.5 rounded-full border border-white/25 px-3 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-100 backdrop-blur-md transition-colors hover:border-[#9EC294] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9EC294]";
const chip = `${chipBase} h-9 bg-black/55`;
/** Pins shrink on short screens (a phone on its side), where the still is only a few hundred pixels tall */
const SHORT = "[@media(max-height:480px)]:h-7 [@media(max-height:480px)]:px-2 [@media(max-height:480px)]:text-[8px]";

function Dot() {
    return (
        <span aria-hidden className="relative flex h-3 w-3 shrink-0">
            <span className="absolute inset-0 rounded-full bg-[#9EC294] opacity-60 motion-safe:animate-ping" />
            <span className="relative h-3 w-3 rounded-full border-2 border-[#141714] bg-[#9EC294]" />
        </span>
    );
}

function SpotPin({ spot }: { spot: Spot }) {
    const edge = spot.side === "edge-left" || spot.side === "edge-right";
    const runsLeft = spot.side === "left" || spot.side === "edge-right";
    // The point sits on the dot: the pin hangs right of it, left of it, or against the screen's edge
    const place =
        spot.side === "edge-left"
            ? { left: "0.5rem", top: `${spot.y}%`, transform: "translateY(-50%)" }
            : spot.side === "edge-right"
              ? { right: "0.5rem", top: `${spot.y}%`, transform: "translateY(-50%)" }
              : { left: `${spot.x}%`, top: `${spot.y}%`, transform: runsLeft ? "translate(calc(-100% + 0.375rem), -50%)" : "translate(-0.375rem, -50%)" };
    const marker = edge ? (
        spot.side === "edge-left" ? (
            <ArrowLeft aria-hidden className="h-3.5 w-3.5 shrink-0 text-[#9EC294]" />
        ) : (
            <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-[#9EC294]" />
        )
    ) : (
        <Dot />
    );

    if (spot.links) {
        const headingId = `poster-spot-${spot.id}-${spot.side}`;
        return (
            <li className="absolute" style={place}>
                <div
                    role="group"
                    aria-labelledby={headingId}
                    className={`flex items-start gap-1.5 ${runsLeft ? "flex-row-reverse" : ""}`}
                >
                    <span className="mt-3">{marker}</span>
                    <div className="rounded-2xl border border-white/25 bg-black/60 p-1.5 backdrop-blur-md">
                        <p id={headingId} className="px-2 pb-1 pt-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#9EC294]">
                            <span className="sr-only">{spot.name}: </span>
                            <span aria-hidden>{spot.label}</span>
                        </p>
                        <ul className="flex flex-col gap-1">
                            {spot.links.map((link) => (
                                <li key={link.href}>
                                    <Link href={link.href} className={`${chipBase} h-8 w-full whitespace-nowrap bg-white/10 hover:bg-black/70 ${SHORT}`}>
                                        {link.label}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            </li>
        );
    }

    return (
        <li className="absolute" style={place}>
            <Link
                href={spot.href ?? "/"}
                aria-label={spot.name}
                className={`group flex items-center gap-1.5 ${runsLeft ? "flex-row-reverse" : ""} rounded-full focus-visible:outline-none`}
            >
                {marker}
                <span className={`${chipBase} h-9 whitespace-nowrap bg-black/55 ${SHORT} group-hover:border-[#9EC294] group-hover:bg-black/70 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-[#9EC294]`}>
                    {spot.label}
                </span>
            </Link>
        </li>
    );
}

/** One <picture> for every copy of the still, so the browser fetches one file for all of them */
function Still({ alt, className, sizes }: { alt: string; className: string; sizes: { phone: string; desktop: string } }) {
    return (
        <picture>
            <source media={PHONE_MEDIA} type="image/webp" srcSet={PHONE_SRCSET} sizes={sizes.phone} />
            {/* Art-directed stills, already sized and compressed in public/room/poster */}
            <img
                src="/room/poster/room-desktop-1920.webp"
                srcSet={DESKTOP_SRCSET}
                sizes={sizes.desktop}
                width={DESKTOP.width}
                height={DESKTOP.height}
                alt={alt}
                decoding="async"
                className={className}
            />
        </picture>
    );
}

/** The fitted picture's width, for srcset (vh, which every browser takes in sizes) */
const STAGE_SIZES = {
    phone: `min(100vw, calc(100vh * ${PHONE.width} / ${PHONE.height}))`,
    desktop: `min(100vw, calc(100vh * ${DESKTOP.width} / ${DESKTOP.height}))`,
};

/** The still with its hotspots, fitted whole inside the stage at the picture's own shape */
function Board({ variant, spots }: { variant: "desktop" | "phone"; spots: Spot[] }) {
    const size = variant === "phone" ? PHONE : DESKTOP;
    return (
        <div
            className={`relative ${variant === "phone" ? "hidden [@media(max-aspect-ratio:9/10)]:block" : "block [@media(max-aspect-ratio:9/10)]:hidden"}`}
            style={{ width: `min(100vw, calc(100dvh * ${size.width} / ${size.height}))`, aspectRatio: `${size.width} / ${size.height}` }}
        >
            <Still alt={ALT} sizes={STAGE_SIZES} className="absolute inset-0 h-full w-full select-none object-cover" />
            <nav aria-label="The room">
                <ul>
                    {spots.map((spot) => (
                        <SpotPin key={spot.id} spot={spot} />
                    ))}
                </ul>
            </nav>
        </div>
    );
}

export interface PosterRoomProps {
    reason: PosterReason;
}

/**
 * The room for devices that can't run it (no WebGL2, the crash guard, too slow to open,
 * Save-Data, 2D chosen): a still of the overview in the room's own look, with the HUD's top
 * bar and a hotspot link on each zone to the page that holds it. No three.js, no canvas.
 */
export function PosterRoom({ reason }: PosterRoomProps) {
    const { cartCount, setIsCartOpen } = useCart();
    const live = reason !== "noscript";

    return (
        <section aria-labelledby="poster-room-title" className="relative h-[100dvh] w-full overflow-hidden bg-[#141714]">
            {live ? (
                <h1 id="poster-room-title" className="sr-only">
                    Loaf Records: the trap house
                </h1>
            ) : (
                // No JavaScript: this sits inside the room placeholder, which already has the h1.
                <p id="poster-room-title" className="sr-only">
                    Loaf Records: the trap house
                </p>
            )}

            {/* The room HUD's top bar: first in the tab order, drawn over the still */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-40">
                <div aria-hidden className="tiger-camo-strip h-1.5 w-full" />
                <div aria-hidden className="absolute inset-x-0 top-0 -z-10 h-28 bg-gradient-to-b from-black/70 via-black/30 to-transparent" />
                <header className="pointer-events-auto flex items-center gap-2 px-3 pt-3 sm:px-5 safe-top">
                    <span className="flex items-center gap-2.5">
                        <LoafDeck size={36} />
                        <span className="flex flex-col leading-none">
                            <span className="font-display text-xl tracking-[0.08em] text-white">LOAF RECORDS</span>
                            <span className="text-[8px] uppercase tracking-[0.35em] text-zinc-300/90">The trap house · BK</span>
                        </span>
                    </span>

                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        {live && RETRYABLE.has(reason) && (
                            // A full load on purpose: the gate decides once per visit to "/"
                            // eslint-disable-next-line @next/next/no-html-link-for-pages
                            <a href="/?room=1" className={chip}>
                                <Box aria-hidden className="h-3.5 w-3.5" />
                                <span>
                                    <span className="sr-only sm:not-sr-only">Open the </span>3D room
                                </span>
                            </a>
                        )}
                        {live ? (
                            <button
                                type="button"
                                onClick={() => setIsCartOpen(true)}
                                aria-label={`Open bag, ${cartCount} ${cartCount === 1 ? "item" : "items"}`}
                                className="relative flex h-9 items-center gap-1.5 rounded-full border-2 border-white bg-white px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-[#141714] transition-colors hover:border-[#9EC294] hover:bg-[#365332] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9EC294]"
                            >
                                <ShoppingBag aria-hidden className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Bag</span>
                                <span
                                    className={`flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] ${
                                        cartCount > 0 ? "bg-[#365332] text-white" : "bg-[#141714]/10 text-[#141714]"
                                    }`}
                                >
                                    {cartCount}
                                </span>
                            </button>
                        ) : (
                            <Link href="/shop" className="flex h-9 items-center gap-1.5 rounded-full border-2 border-white bg-white px-3 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-[#141714]">
                                <ShoppingBag aria-hidden className="h-3.5 w-3.5" />
                                Shop
                            </Link>
                        )}
                    </div>
                </header>
                <p className="mt-2 px-3 font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-white/80 [text-shadow:0_1px_3px_rgba(0,0,0,0.85)] sm:px-5">
                    {CAPTION[reason]}
                </p>
            </div>
            {/* The same still, blurred, fills whatever the fitted picture leaves */}
            <div aria-hidden className="absolute inset-0">
                <Still alt="" sizes={STAGE_SIZES} className="h-full w-full scale-110 object-cover opacity-60 blur-2xl" />
                <div className="absolute inset-0 bg-[#141714]/40" />
            </div>

            <div className="absolute inset-0 flex items-center justify-center">
                <Board variant="desktop" spots={DESKTOP_SPOTS} />
                <Board variant="phone" spots={PHONE_SPOTS} />
            </div>

        </section>
    );
}
