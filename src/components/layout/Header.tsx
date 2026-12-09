"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, LogOut, Menu, ShoppingBag, User, X } from "lucide-react";
import { LoafDeck } from "@/components/brand/LoafDeck";
import { useAuth, AuthModal } from "@/components/auth";
import { useCart } from "@/context/CartContext";
import { socialLinks } from "@/components/layout/socialLinks";
import { BAG, CHIP, FOCUS, pillClass } from "@/components/layout/chrome";
import {
    MORE_NAV,
    ROOM_HREF,
    SITE_NAV,
    navMatch,
    pageName,
    showsSiteHeader,
    type SiteNavItem,
} from "@/components/layout/navItems";

/** aria-current for a nav link: "page" on the page itself, "true" anywhere under its section */
function ariaCurrent(pathname: string, item: SiteNavItem) {
    const match = navMatch(pathname, item);
    return match === "page" ? ("page" as const) : match === "section" ? ("true" as const) : undefined;
}

/** The white Bag pill: opens the cart sidebar, with the count in the label for screen readers */
function BagButton() {
    const { cartCount, setIsCartOpen } = useCart();
    return (
        <button
            type="button"
            onClick={() => setIsCartOpen(true)}
            aria-label={`Open bag, ${cartCount} ${cartCount === 1 ? "item" : "items"}`}
            className={BAG}
        >
            <ShoppingBag className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Bag</span>
            <span
                aria-hidden
                className={`flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] ${
                    cartCount > 0 ? "bg-[#365332] text-white" : "bg-[#141714]/10 text-[#141714]"
                }`}
            >
                {cartCount}
            </span>
        </button>
    );
}

/** Log in, or the signed-in name with a small Sign out card (desktop bar) */
function AccountChip({ onLogIn }: { onLogIn: () => void }) {
    const { user, profile, signOut, loading } = useAuth();
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const cardId = useId();

    useEffect(() => {
        if (!open) return;
        const root = rootRef.current;
        const onPointer = (event: PointerEvent) => {
            if (root && !root.contains(event.target as Node)) setOpen(false);
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setOpen(false);
            root?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
        };
        document.addEventListener("pointerdown", onPointer);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("pointerdown", onPointer);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    // Same footprint while the session loads, so the bar doesn't jump
    if (loading) return <span aria-hidden className="h-9 w-[5.5rem] rounded-full border border-white/10!" />;

    if (!user) {
        return (
            <button type="button" onClick={onLogIn} className={CHIP}>
                <User className="h-3.5 w-3.5 text-[#9EC294]" aria-hidden />
                Log in
            </button>
        );
    }

    const name = profile?.display_name || profile?.username || user.email?.split("@")[0] || "Account";
    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
                aria-controls={open ? cardId : undefined}
                className={`${CHIP} max-w-[11rem]`}
            >
                <span
                    aria-hidden
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#9EC294] text-[10px] text-[#141714]"
                >
                    {name.charAt(0)}
                </span>
                <span className="truncate">{name}</span>
            </button>
            {open && (
                <div
                    id={cardId}
                    className="absolute right-0 top-11 w-56 rounded-2xl border-2 border-[#141714]! bg-[#FAF9F6] p-1.5 text-[#141714] shadow-[0_18px_44px_rgba(0,0,0,0.45)]"
                >
                    <p className="truncate px-2.5 pt-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em]">{name}</p>
                    {user.email && <p className="truncate px-2.5 pb-1.5 text-[11px] text-[#61675E]">{user.email}</p>}
                    <button
                        type="button"
                        onClick={() => {
                            setOpen(false);
                            void signOut();
                        }}
                        className={`flex w-full items-center gap-2 rounded-xl border-t border-[#141714]/10! px-2.5 py-2 text-left font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-red-700 transition-colors hover:bg-[#141714]/[0.06] ${FOCUS}`}
                    >
                        <LogOut className="h-3.5 w-3.5" aria-hidden />
                        Sign out
                    </button>
                </div>
            )}
        </div>
    );
}

/**
 * The one header every inner page shares, in the room HUD's language: the camo strip, the
 * near-black bar, the label's deck leading back to the room, the section pills with the
 * current one in cream, the account chip and the white Bag pill. Phones get a compact bar
 * (the way back, where you are, the bag, a small menu button) and a short sheet that drops
 * under it instead of taking over the screen.
 *
 * It draws nothing in the room ("/"), whose HUD is the header there, nor in the admin. On the
 * live site the router can report the room as "/index" (Vercel re-renders "/" under that name
 * when it revalidates); showsSiteHeader reads that as the room too, or phones would get this
 * bar stacked under the HUD's.
 * It is 4rem tall (the strip and the bar), which the pages' top padding clears.
 */
export function Header() {
    const pathname = usePathname() ?? "/";
    // The menu belongs to the page it was opened on, so any navigation closes it
    const [menuPath, setMenuPath] = useState<string | null>(null);
    const menuOpen = menuPath === pathname;
    const [authOpen, setAuthOpen] = useState(false);
    const headerRef = useRef<HTMLElement>(null);
    const menuButtonRef = useRef<HTMLButtonElement>(null);
    const menuId = useId();
    const { user, profile, signOut } = useAuth();

    const closeMenu = (refocus = false) => {
        setMenuPath(null);
        if (refocus) menuButtonRef.current?.focus();
    };

    useEffect(() => {
        if (!menuOpen) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setMenuPath(null);
            menuButtonRef.current?.focus();
        };
        // Tabbing out of the header (past the sheet's last link) closes the sheet behind you
        const header = headerRef.current;
        const onFocusOut = (event: FocusEvent) => {
            const next = event.relatedTarget as Node | null;
            if (next && header && !header.contains(next)) setMenuPath(null);
        };
        document.addEventListener("keydown", onKey);
        header?.addEventListener("focusout", onFocusOut);
        return () => {
            document.removeEventListener("keydown", onKey);
            header?.removeEventListener("focusout", onFocusOut);
        };
    }, [menuOpen]);

    if (!showsSiteHeader(pathname)) return null;

    const where = pageName(pathname);
    const accountName = user ? profile?.display_name || profile?.username || user.email?.split("@")[0] || "Account" : null;

    return (
        <>
            <header
                ref={headerRef}
                data-site-header
                className="fixed inset-x-0 top-0 z-40 bg-[#141714] text-white shadow-[0_8px_28px_rgba(20,23,20,0.22)] safe-top"
            >
                <a
                    href="#main-content"
                    className={`sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:font-mono focus:text-[10px] focus:font-bold focus:uppercase focus:tracking-[0.2em] focus:text-[#141714] ${FOCUS}`}
                >
                    Skip to content
                </a>
                <div aria-hidden className="tiger-camo-strip h-1.5 w-full" />

                <div className="mx-auto flex h-[58px] max-w-[1600px] items-center gap-2 px-3 sm:px-5 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:gap-4">
                    {/* The way back: the label's deck, always to the room */}
                    <Link
                        href={ROOM_HREF}
                        aria-label="Loaf Records: back to the room"
                        className={`group flex shrink-0 items-center gap-2 rounded-full border border-white/20! bg-white/[0.06] py-0.5 pl-0.5 pr-3 transition-colors hover:border-[#9EC294]! sm:gap-2.5 sm:border-transparent! sm:bg-transparent sm:p-0 lg:justify-self-start ${FOCUS}`}
                    >
                        <LoafDeck size={34} priority />
                        <span className="flex flex-col leading-none">
                            <span className="hidden font-display text-xl tracking-[0.08em] text-white sm:block">LOAF RECORDS</span>
                            <span className="flex items-center gap-1 font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-100 sm:mt-0.5 sm:text-[8px] sm:font-normal sm:tracking-[0.3em] sm:text-zinc-300 sm:group-hover:text-[#9EC294]">
                                <ArrowLeft className="h-3 w-3 sm:h-2.5 sm:w-2.5" aria-hidden />
                                <span className="sm:hidden">Room</span>
                                <span className="hidden sm:inline">Back to the room</span>
                            </span>
                        </span>
                    </Link>

                    {/* Where you are, in the phone and tablet bar (the pills say it on desktop) */}
                    <span
                        aria-hidden
                        className="min-w-0 truncate pl-1 font-display text-lg uppercase tracking-[0.06em] text-white/90 sm:border-l sm:border-white/15! sm:pl-3 sm:text-xl lg:hidden"
                    >
                        {where}
                    </span>

                    <nav aria-label="Site sections" className="hidden lg:block lg:justify-self-center">
                        <ul className="flex items-center gap-0.5 rounded-full border border-white/15! bg-white/[0.06] p-0.5">
                            {SITE_NAV.map((item) => {
                                const current = ariaCurrent(pathname, item);
                                return (
                                    <li key={item.href}>
                                        <Link href={item.href} aria-current={current} className={pillClass(Boolean(current))}>
                                            {item.label}
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    </nav>

                    <div className="ml-auto flex shrink-0 items-center gap-1.5 lg:ml-0 lg:justify-self-end">
                        <div className="hidden lg:block">
                            <AccountChip onLogIn={() => setAuthOpen(true)} />
                        </div>
                        <BagButton />
                        <button
                            ref={menuButtonRef}
                            type="button"
                            data-site-menu-button
                            onClick={() => setMenuPath(menuOpen ? null : pathname)}
                            aria-expanded={menuOpen}
                            aria-controls={menuId}
                            aria-label="Menu"
                            className={`${CHIP} w-11 justify-center px-0 md:w-9 lg:hidden ${menuOpen ? "border-[#FAF9F6]! bg-[#FAF9F6] text-[#141714] hover:text-[#141714]" : ""}`}
                        >
                            {menuOpen ? <X className="h-4 w-4" aria-hidden /> : <Menu className="h-4 w-4" aria-hidden />}
                        </button>
                    </div>
                </div>

                {/* Phones and tablets: a short sheet under the bar; the page stays in view below it */}
                <div
                    id={menuId}
                    hidden={!menuOpen}
                    className="max-h-[calc(100dvh-4rem-6.5rem)] overflow-y-auto overscroll-contain rounded-b-3xl border-t border-white/10! bg-[#141714] shadow-[0_24px_48px_rgba(0,0,0,0.35)] lg:hidden"
                >
                    <nav aria-label="Menu" className="mx-auto max-w-xl px-3 pb-4 pt-3 sm:px-5">
                        <Link
                            href={ROOM_HREF}
                            onClick={() => closeMenu()}
                            className={`flex h-12 items-center gap-3 rounded-2xl bg-[#FAF9F6] pl-1.5 pr-4 text-[#141714] transition-colors hover:bg-white ${FOCUS}`}
                        >
                            <LoafDeck size={36} />
                            <ArrowLeft className="h-4 w-4 shrink-0 text-[#365332]" aria-hidden />
                            <span className="font-display text-xl uppercase leading-none tracking-[0.06em]">Back to the room</span>
                        </Link>

                        <ul className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                            {[...SITE_NAV, ...MORE_NAV].map((item) => {
                                const current = ariaCurrent(pathname, item);
                                return (
                                    <li key={item.href}>
                                        <Link
                                            href={item.href}
                                            onClick={() => closeMenu()}
                                            aria-current={current}
                                            className={pillClass(Boolean(current), "sheet")}
                                        >
                                            {item.label}
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>

                        <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10! pt-3">
                            {user ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeMenu(true);
                                        void signOut();
                                    }}
                                    className={`${CHIP} min-w-0`}
                                >
                                    <LogOut className="h-3.5 w-3.5 shrink-0 text-[#9EC294]" aria-hidden />
                                    <span className="truncate">Sign out {accountName}</span>
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeMenu();
                                        setAuthOpen(true);
                                    }}
                                    className={CHIP}
                                >
                                    <User className="h-3.5 w-3.5 text-[#9EC294]" aria-hidden />
                                    Log in
                                </button>
                            )}
                            <ul className="flex shrink-0 items-center gap-1.5" aria-label="Loaf Records socials">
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
                    </nav>
                </div>
            </header>

            {/* A light scrim under the sheet: the page stays visible, a tap on it closes the menu */}
            {menuOpen && (
                <div
                    aria-hidden
                    onClick={() => closeMenu()}
                    className="fixed inset-0 z-30 bg-[#141714]/35 lg:hidden"
                />
            )}

            <AuthModal isOpen={authOpen} onClose={() => setAuthOpen(false)} />
        </>
    );
}
