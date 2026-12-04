"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowUp } from "lucide-react";
import { LoafDeck } from "@/components/brand/LoafDeck";
import { socialLinks } from "@/components/layout/socialLinks";
import { CHIP, FOCUS, pillClass } from "@/components/layout/chrome";
import { MORE_NAV, ROOM_HREF, SITE_NAV, navMatch, normalizePath, showsSiteFooter } from "@/components/layout/navItems";

/**
 * The one compact footer, in the header's language: the camo strip, the near-black band,
 * the way back to the room, the same section pills and the socials. It closes every page,
 * the room's included (under its overview copy), and leaves room at the bottom for the
 * floating player.
 */
export function Footer() {
    const pathname = usePathname() ?? "/";
    if (!showsSiteFooter(pathname)) return null;
    const inRoom = normalizePath(pathname) === ROOM_HREF;

    return (
        <footer aria-label="Site footer" className="relative z-10 bg-[#141714] text-zinc-200">
            <div aria-hidden className="tiger-camo-strip h-1.5 w-full" />
            <div className="mx-auto max-w-6xl px-4 pb-32 pt-7 sm:px-6 lg:pb-28">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
                    <Link
                        href={ROOM_HREF}
                        aria-label={inRoom ? "Loaf Records: up to the room" : "Loaf Records: back to the room"}
                        className={`group flex w-fit items-center gap-3 rounded-full ${FOCUS}`}
                    >
                        <LoafDeck size={40} />
                        <span className="flex flex-col leading-none">
                            <span className="font-display text-2xl tracking-[0.08em] text-white">LOAF RECORDS</span>
                            <span className="mt-1 flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.3em] text-zinc-300 group-hover:text-[#9EC294]">
                                {inRoom ? <ArrowUp className="h-2.5 w-2.5" aria-hidden /> : <ArrowLeft className="h-2.5 w-2.5" aria-hidden />}
                                {inRoom ? "Up to the room" : "Back to the room"}
                            </span>
                        </span>
                    </Link>

                    <nav aria-label="Footer">
                        <ul className="flex flex-wrap gap-1.5">
                            {[...SITE_NAV, ...MORE_NAV].map((item) => {
                                const match = navMatch(pathname, item);
                                return (
                                    <li key={item.href}>
                                        <Link
                                            href={item.href}
                                            aria-current={match === "page" ? "page" : match === "section" ? "true" : undefined}
                                            className={`${pillClass(Boolean(match))} ${match ? "" : "border border-white/15!"}`}
                                        >
                                            {item.label}
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    </nav>

                    <ul className="flex items-center gap-1.5" aria-label="Loaf Records socials">
                        {socialLinks.map((link) => (
                            <li key={link.label}>
                                <a
                                    href={link.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`${link.label} (opens in a new tab)`}
                                    className={`${CHIP} w-11 justify-center px-0 md:w-9`}
                                >
                                    <link.icon className="h-4 w-4" aria-hidden />
                                </a>
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="mt-6 flex flex-col gap-1 border-t border-white/10! pt-4 font-mono text-[9px] uppercase tracking-[0.24em] text-zinc-400 sm:flex-row sm:items-center sm:justify-between">
                    <p>© {new Date().getFullYear()} Loaf Records · Brooklyn, NY</p>
                    <Link href="/loaf-films" className={`w-fit text-zinc-300 transition-colors hover:text-[#9EC294] ${FOCUS}`}>
                        Films &amp; bookings
                    </Link>
                </div>
            </div>
        </footer>
    );
}
