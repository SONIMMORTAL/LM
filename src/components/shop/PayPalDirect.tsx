"use client";

import { useEffect, useId, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { directPayPalEmail, type PayPalCheckoutMode } from "@/lib/shop-paypal";

/** NEXT_PUBLIC_ values are inlined only when spelled out like this */
const FALLBACK_PAY_TO = directPayPalEmail({ NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL: process.env.NEXT_PUBLIC_PAYPAL_DIRECT_EMAIL });
const MODE_TTL_MS = 5 * 60 * 1000;

interface ModeInfo {
    mode: PayPalCheckoutMode;
    payTo: string;
}

let modeCache: { at: number; promise: Promise<ModeInfo> } | null = null;

/** One request per page every few minutes, shared by every purchase modal on it */
function loadMode(): Promise<ModeInfo> {
    if (modeCache && Date.now() - modeCache.at < MODE_TTL_MS) return modeCache.promise;
    const promise = fetch("/api/paypal/mode", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
        .then((data: { mode?: unknown; payTo?: unknown }) => ({
            mode: data.mode === "automatic" ? ("automatic" as const) : ("direct" as const),
            payTo: typeof data.payTo === "string" && data.payTo ? data.payTo : FALLBACK_PAY_TO,
        }))
        // If the check itself fails, direct pay still works: it needs no PayPal API keys.
        .catch(() => ({ mode: "direct" as const, payTo: FALLBACK_PAY_TO }));
    modeCache = { at: Date.now(), promise };
    return promise;
}

/**
 * Which PayPal checkout to show: "automatic" (Smart Buttons) when the server's PayPal keys work,
 * "direct" (pay Shadow on paypal.com) otherwise. `mode` is null while it's being checked.
 */
export function usePayPalCheckoutMode(enabled = true): { mode: PayPalCheckoutMode | null; payTo: string } {
    const [info, setInfo] = useState<{ mode: PayPalCheckoutMode | null; payTo: string }>({ mode: null, payTo: FALLBACK_PAY_TO });
    useEffect(() => {
        if (!enabled) return;
        let live = true;
        loadMode().then((next) => {
            if (live) setInfo(next);
        });
        return () => {
            live = false;
        };
    }, [enabled]);
    return info;
}

export interface DirectPayOrder {
    orderNumber: string;
    amount: number;
    payUrl: string;
    payTo: string;
    shippingCost?: number;
    salesTax?: number;
}

type Tone = "light" | "dark";

function formatUsd(amount: number) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}

interface PayPalDirectButtonProps {
    /** The request for /api/paypal/direct-order, or null while the form isn't ready */
    body: () => Record<string, unknown> | null;
    /** What the buyer will pay, for the label (the server decides the real amount) */
    amount: number | null;
    payTo: string;
    disabled?: boolean;
    tone?: Tone;
    onRecorded: (order: DirectPayOrder, openedTab: boolean) => void;
    onError: (message: string, code?: string) => void;
}

/**
 * "Pay with PayPal" for direct pay: saves the order first (awaiting payment), then opens PayPal
 * in a new tab to pay Shadow exactly that order's amount. The tab is opened on the click itself
 * (so popup blockers allow it) and pointed at PayPal once the order is saved; if the browser
 * blocks it anyway, the confirmation screen has a real link to PayPal.
 */
export function PayPalDirectButton({ body, amount, payTo, disabled, tone = "light", onRecorded, onError }: PayPalDirectButtonProps) {
    const [busy, setBusy] = useState(false);
    const hintId = useId();

    const start = async () => {
        const payload = body();
        if (!payload || busy) return;

        let tab: Window | null = null;
        try {
            tab = window.open("", "_blank");
            if (tab) {
                tab.document.title = "Opening PayPal…";
                const note = tab.document.createElement("p");
                note.textContent = "Opening PayPal…";
                note.setAttribute("style", "font: 16px system-ui, sans-serif; padding: 24px; color: #141714");
                tab.document.body.appendChild(note);
            }
        } catch {
            // Some browsers hand back a tab we can't write into; it's still navigable.
        }

        setBusy(true);
        try {
            const res = await fetch("/api/paypal/direct-order", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            const payUrl = typeof data.payUrl === "string" ? data.payUrl : "";
            if (!res.ok || !data.success || !payUrl.startsWith("https://www.paypal.com/")) {
                throw Object.assign(new Error(data.error || "Couldn't save your order. Try again, or use Cash App."), {
                    code: typeof data.code === "string" ? data.code : undefined,
                });
            }

            let opened = false;
            if (tab && !tab.closed) {
                try {
                    tab.opener = null;
                    tab.location.replace(payUrl);
                    opened = true;
                } catch {
                    opened = false;
                }
            }
            onRecorded(
                {
                    orderNumber: String(data.orderNumber),
                    amount: Number(data.amount),
                    payUrl,
                    payTo: typeof data.payTo === "string" ? data.payTo : payTo,
                    shippingCost: typeof data.shippingCost === "number" ? data.shippingCost : undefined,
                    salesTax: typeof data.salesTax === "number" ? data.salesTax : undefined,
                },
                opened
            );
        } catch (error) {
            tab?.close();
            const err = error as Error & { code?: string };
            onError(err.message || "Couldn't save your order. Try again.", err.code);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-2">
            <button
                type="button"
                onClick={start}
                disabled={disabled || busy}
                aria-describedby={hintId}
                aria-busy={busy || undefined}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#FFC439] px-4 py-3.5 text-[15px] font-bold text-[#141714] transition-colors hover:bg-[#f2b72f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141714] disabled:opacity-55"
            >
                {busy ? (
                    <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                        Saving your order…
                    </>
                ) : (
                    <>
                        Pay {amount !== null ? formatUsd(amount) : ""} with PayPal
                        <ExternalLink className="h-4 w-4" aria-hidden />
                        <span className="sr-only">(opens PayPal in a new tab)</span>
                    </>
                )}
            </button>
            <p id={hintId} className={cn("text-center text-xs leading-relaxed", tone === "dark" ? "text-zinc-400" : "text-[#61675E]")}>
                Your order is saved first, then PayPal opens in a new tab. Sign in to your own PayPal (or use a card if PayPal
                offers it) and pay {payTo} directly.
            </p>
        </div>
    );
}

interface PayPalDirectPendingProps {
    order: DirectPayOrder;
    openedTab: boolean;
    /** What happens once Shadow confirms the payment, e.g. "you'll get your download link by email" */
    afterPayment: string;
    email?: string;
    tone?: Tone;
    /** Off when the surrounding screen is already a status region */
    announce?: boolean;
}

/** The confirmation screen: the order is saved and waiting for Shadow to confirm the payment */
export function PayPalDirectPending({ order, openedTab, afterPayment, email, tone = "light", announce = true }: PayPalDirectPendingProps) {
    const dark = tone === "dark";
    return (
        <div className="space-y-3 text-left" role={announce ? "status" : undefined}>
            <p className={cn("text-[15px] leading-relaxed", dark ? "text-zinc-300" : "text-[#3E443B]")}>
                Your order <strong className={dark ? "text-white" : "text-[#141714]"}>{order.orderNumber}</strong> is saved and{" "}
                <strong>waiting for Shadow to confirm your PayPal payment</strong>.{" "}
                {openedTab
                    ? `Finish paying ${formatUsd(order.amount)} in the PayPal tab.`
                    : `Pay ${formatUsd(order.amount)} on PayPal with the button below.`}
            </p>
            <a
                href={order.payUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#FFC439] px-4 py-3.5 text-[15px] font-bold text-[#141714] transition-colors hover:bg-[#f2b72f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141714]"
            >
                {openedTab ? "Open PayPal again" : `Pay ${formatUsd(order.amount)} on PayPal`}
                <ExternalLink className="h-4 w-4" aria-hidden />
                <span className="sr-only">(opens in a new tab)</span>
            </a>
            <ul className={cn("list-disc space-y-1 pl-5 text-sm leading-relaxed", dark ? "text-zinc-400" : "text-[#61675E]")}>
                <li>
                    It pays <strong>{order.payTo}</strong>, with order {order.orderNumber} filled in as the invoice.
                </li>
                <li>Once Shadow sees your payment in PayPal, {afterPayment}.</li>
                {email && <li>We emailed this PayPal link to {email} too, in case you want to pay later.</li>}
            </ul>
        </div>
    );
}
