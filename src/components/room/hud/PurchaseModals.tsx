"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AlbumPurchaseModal } from "@/components/music/AlbumPurchaseModal";
import { ReleasePurchaseModal } from "@/components/music/ReleasePurchaseModal";
import { RELEASES } from "@/lib/releases";
import { useRoomStore } from "../store";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(scope: HTMLElement): HTMLElement[] {
    return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
}

interface FocusScopeProps {
    open: boolean;
    onClose: () => void;
    /** Set when the modal has no dialog role of its own */
    label?: string;
    children: ReactNode;
}

/**
 * The dialog behaviour the shared purchase modals don't all have, for the room: focus moves
 * in when one opens, Tab stays inside, Esc closes it (before the room or the sheet behind it
 * hears the key), and focus goes back to Buy when it closes.
 */
function FocusScope({ open, onClose, label, children }: FocusScopeProps) {
    const scopeRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    /** Where focus last was outside: the phone sheet holding Buy goes inert as the modal opens, which drops its focus first */
    const lastOutsideRef = useRef<HTMLElement | null>(null);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        const onFocusIn = (event: FocusEvent) => {
            if (event.target instanceof HTMLElement && !scopeRef.current?.contains(event.target)) lastOutsideRef.current = event.target;
        };
        document.addEventListener("focusin", onFocusIn);
        return () => document.removeEventListener("focusin", onFocusIn);
    }, []);

    useEffect(() => {
        if (!open) return;
        const scope = scopeRef.current;
        if (!scope) return;
        const active = document.activeElement;
        const previous =
            active instanceof HTMLElement && active !== document.body && !scope.contains(active) ? active : lastOutsideRef.current;
        // After the modal's first frame, so its enter animation has laid the fields out
        const raf = requestAnimationFrame(() => {
            if (scope.contains(document.activeElement)) return;
            const first = focusables(scope).find((el) => el.tagName === "INPUT") ?? focusables(scope)[0];
            (first ?? scope).focus({ preventScroll: true });
        });

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onCloseRef.current();
                return;
            }
            if (event.key !== "Tab") return;
            const items = focusables(scope);
            if (items.length === 0) {
                event.preventDefault();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            if (event.shiftKey && (active === first || active === scope)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
            }
        };
        scope.addEventListener("keydown", onKeyDown);
        return () => {
            cancelAnimationFrame(raf);
            scope.removeEventListener("keydown", onKeyDown);
            if (previous?.isConnected) previous.focus({ preventScroll: true });
        };
    }, [open]);

    return (
        <div
            ref={scopeRef}
            tabIndex={-1}
            className="outline-none"
            role={open && label ? "dialog" : undefined}
            aria-modal={open && label ? true : undefined}
            aria-label={open ? label : undefined}
        >
            {children}
        </div>
    );
}

/**
 * Buy in the room opens the site's own purchase modals (the 3D never handles money), wrapped
 * in a FocusScope. Rendered outside the stage, so the stage's select-none doesn't stop a
 * buyer copying the cashtag or the amount.
 */
export function PurchaseModals() {
    const overlay = useRoomStore((state) => state.overlay);
    const closeOverlay = useRoomStore((state) => state.closeOverlay);
    const release = overlay?.kind === "buy-release" ? RELEASES[overlay.id] : null;
    const album = overlay?.kind === "buy-album" ? overlay.album : null;

    return (
        <>
            <FocusScope open={Boolean(release)} onClose={closeOverlay}>
                <ReleasePurchaseModal release={release} onClose={closeOverlay} />
            </FocusScope>
            <FocusScope open={album !== null} onClose={closeOverlay} label={album ? `Buy ${album.name}` : undefined}>
                {/* Keyed so each opening starts with a fresh form, not the last one's thank-you */}
                <AlbumPurchaseModal key={album?.name ?? "closed"} isOpen={album !== null} album={album} onClose={closeOverlay} />
            </FocusScope>
        </>
    );
}
