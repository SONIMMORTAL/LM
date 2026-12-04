"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Loader2, RotateCw, ShoppingBag } from "lucide-react";
import { useCart } from "@/context/CartContext";
import { formatPrice, pickVariant, sizesForColor, variantImage, type RoomMerch, type RoomVariant } from "@/lib/room/rack";
import { selectGarmentPanelOpen, selectPickedMerch, useRoomStore } from "../store";
import { GarmentRailBar } from "./GarmentRailBar";
import { ZonePanel, panelButton, panelChip, panelKicker, panelLink, panelTitle } from "./ZonePanel";

export interface GarmentPanelProps {
    /** Close the card (default: store.back, which puts a close-up garment back to "turned") */
    onClose?: () => void;
}

/** How long "Adding…" shows before the bag opens: long enough to read, short enough not to wait on */
const ADDING_MS = 420;

/**
 * The garment card for the product close up on the rail or the accessory wall (a desktop card
 * bottom-left, a bottom sheet on portrait phones): "Loaf Wear · category", the name, the
 * chosen variant's price (Printful's retail price, never computed), front/back with a turn
 * button (the 3D garment turns; dragging it does the same), round colour swatches (the scene
 * wipes the garment to the new colour; shown only when there's more than one), its place on
 * the rail ("03 / 21"), size pills from sizesForColor with sold-out sizes
 * disabled, and "Add to bag": useCart().addToCart({ productId, variantId: the Printful sync
 * variant id, name, variantName "Colour / Size", price, currency, quantity 1, thumbnail: that
 * colour's front }), "Adding…", then "Added" as the bag opens. "Full specs" is a real link to
 * /shop/product/<id>. Esc steps back a level (keyboard.ts, and the sheet's own Esc).
 *
 * Also mounts GarmentRailBar, the rail's own controls while browsing (this is the rack's one
 * HUD mount point).
 */
export function GarmentPanel({ onClose }: GarmentPanelProps) {
    const open = useRoomStore(selectGarmentPanelOpen);
    const item = useRoomStore(selectPickedMerch);
    const productId = useRoomStore((state) => state.rack.productId);
    const merchStatus = useRoomStore((state) => state.merchStatus);
    const close = onClose ?? (() => useRoomStore.getState().back());

    return (
        <>
            <GarmentRailBar />
            <ZonePanel open={open} title={item ? item.name : "Loaf Wear"} onClose={close} contentKey={productId ?? undefined}>
                {!item ? (
                    <div className="pr-8">
                        <p className={panelKicker}>Loaf Wear</p>
                        <p className="mt-2 text-sm">{merchStatus === "error" ? "The rack couldn't load right now." : "Loading…"}</p>
                        {productId !== null && (
                            <Link href={`/shop/product/${productId}`} className={`${panelLink} mt-3`}>
                                Open in the shop <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                        )}
                    </div>
                ) : (
                    <GarmentCard key={item.id} item={item} />
                )}
            </ZonePanel>
        </>
    );
}

function GarmentCard({ item }: { item: RoomMerch }) {
    const color = useRoomStore((state) => state.rack.color);
    const size = useRoomStore((state) => state.rack.size);
    const side = useRoomStore((state) => state.rack.side);
    const portrait = useRoomStore((state) => state.portrait);
    const rail = useRoomStore((state) => state.rail);
    const accessories = useRoomStore((state) => state.merch?.accessories);
    const { addToCart, setIsCartOpen } = useCart();
    const [status, setStatus] = useState<{ variant: number; state: "adding" | "added" } | null>(null);
    const timer = useRef<number | undefined>(undefined);
    /** An add whose bag hasn't opened yet (the "Adding…" beat) */
    const bagPending = useRef(false);
    const heading = useRef<HTMLHeadingElement>(null);

    // The card closing mid-"Adding…" (Esc, ×, another garment picked): the piece is already in
    // the bag; open the bag anyway so the add is confirmed
    useEffect(
        () => () => {
            window.clearTimeout(timer.current);
            if (bagPending.current) {
                bagPending.current = false;
                setIsCartOpen(true);
            }
        },
        // setIsCartOpen is CartContext's useState setter: stable, so this runs on unmount only
        [setIsCartOpen]
    );

    // Focus lands on the card when it opens from the room itself (not when the map put it elsewhere)
    useEffect(() => {
        const active = document.activeElement;
        if (!active || active === document.body || active.closest("[data-room-stage-layer], canvas") || active.tagName === "DIV") {
            heading.current?.focus({ preventScroll: true });
        }
    }, []);

    const variant = pickVariant(item.variants, color, size);
    const sizes = sizesForColor(item.variants, color);
    const sellable = variant !== null && variant.available && variant.price > 0;
    const garment = item.kind === "garment";
    const colour = item.colours.find((c) => c.name === color);
    const busy = status !== null && status.variant === variant?.id;
    // Where it hangs among its own: "3 / 21" on the rail, or among the wall's pieces
    const list: ReadonlyArray<{ id: number }> = garment ? rail : (accessories ?? []);
    const position = list.findIndex((entry) => entry.id === item.id);
    // Turning round is offered only where there's a real picture of the back in this colour
    const hasBack = garment && Boolean(colour?.back);

    const addToBag = () => {
        if (!variant || !sellable || busy) return;
        const chosen: RoomVariant = variant;
        // Into the bag on the click itself; only the label and the bag opening wait for the beat
        addToCart({
            productId: item.id,
            variantId: chosen.id,
            name: item.name,
            variantName: [chosen.color, chosen.size].filter(Boolean).join(" / ") || item.name,
            price: chosen.price,
            currency: chosen.currency,
            quantity: 1,
            thumbnail: (garment ? colour?.front : null) ?? variantImage(item, chosen)?.src ?? item.thumbnail ?? "",
        });
        useRoomStore.getState().announce(`${item.name}, ${[chosen.color, chosen.size].filter(Boolean).join(", ")}, added to your bag`);
        setStatus({ variant: chosen.id, state: "adding" });
        bagPending.current = true;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
            bagPending.current = false;
            setStatus({ variant: chosen.id, state: "added" });
            setIsCartOpen(true);
            timer.current = window.setTimeout(() => setStatus(null), 2600);
        }, ADDING_MS);
    };

    const label = !sellable ? "Sold out" : busy ? (status.state === "adding" ? "Adding…" : "Added") : "Add to bag";

    return (
        <div className="pr-1">
            <p className={`${panelKicker} flex items-baseline gap-2 pr-10`}>
                <span>Loaf Wear · {item.category}</span>
                {position >= 0 && (
                    <span className="font-mono tabular-nums text-[#61675E]" aria-label={`Piece ${position + 1} of ${list.length}`}>
                        {String(position + 1).padStart(2, "0")} / {String(list.length).padStart(2, "0")}
                    </span>
                )}
            </p>
            <h2 ref={heading} tabIndex={-1} className={`${panelTitle} mt-1 pr-8 text-[1.7rem] outline-none`}>
                {item.name}
            </h2>
            <p className="mt-1.5 flex items-baseline gap-2">
                <span className="font-mono text-lg font-bold">
                    {variant ? formatPrice(variant.price, variant.currency) : item.priceRange}
                </span>
                {variant && item.minPrice !== item.maxPrice && <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#61675E]">{item.priceRange}</span>}
            </p>

            {garment && hasBack && (
                <div className="mt-2 flex items-center gap-2">
                    <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#61675E]">
                        <span className="font-bold text-[#141714]">{side === "front" ? "Front" : "Back"}</span> · {portrait ? "swipe" : "drag"} to turn
                    </p>
                    <button
                        type="button"
                        onClick={() => useRoomStore.getState().setRackSide(side === "front" ? "back" : "front")}
                        aria-label={side === "front" ? "Turn it round: show the back" : "Turn it round: show the front"}
                        className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-full border border-[#141714]/20 bg-white px-2.5 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-[#141714] transition-colors hover:border-[#141714]"
                    >
                        <RotateCw className="h-3.5 w-3.5" /> {side === "front" ? "Back view" : "Front view"}
                    </button>
                </div>
            )}

            {garment && !hasBack && (
                <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.18em] text-[#61675E]">
                    <span className="font-bold text-[#141714]">Front</span> · no picture of the back in this colour
                </p>
            )}

            {item.colours.length > 1 && (
                <fieldset className="mt-3">
                    <legend className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#61675E]">
                        Colour · <span className="text-[#141714]">{color}</span>
                    </legend>
                    <div className="mt-2 flex flex-wrap gap-2.5">
                        {item.colours.map((c) => {
                            const stocked = item.variants.some((v) => v.color === c.name && v.available);
                            return (
                                <button
                                    key={c.name}
                                    type="button"
                                    aria-pressed={c.name === color}
                                    aria-label={stocked ? c.name : `${c.name}, sold out`}
                                    title={c.name}
                                    onClick={() => useRoomStore.getState().setRackColor(c.name)}
                                    className={`relative h-8 w-8 rounded-full border border-[#141714]/25 shadow-[inset_0_-3px_6px_rgba(0,0,0,0.18),inset_0_2px_3px_rgba(255,255,255,0.35)] transition-transform hover:scale-110 aria-pressed:ring-2 aria-pressed:ring-[#141714] aria-pressed:ring-offset-2 ${
                                        stocked ? "" : "opacity-40"
                                    }`}
                                    style={{ background: c.hex }}
                                />
                            );
                        })}
                    </div>
                </fieldset>
            )}

            {sizes.length > 0 && (
                <fieldset className="mt-3">
                    <legend className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#61675E]">{item.kind === "accessory" && item.accessory === "phone-case" ? "Model" : "Size"}</legend>
                    <div className={`mt-1.5 flex gap-1.5 ${sizes.length > 8 ? "max-h-[5.5rem] flex-wrap overflow-y-auto pr-1" : "flex-wrap"}`}>
                        {sizes.map((option) => (
                            <button
                                key={option.size}
                                type="button"
                                aria-pressed={option.size === variant?.size}
                                disabled={!option.available}
                                aria-label={option.available ? `${option.size}, ${formatPrice(option.price, item.currency)}` : `${option.size}, sold out`}
                                onClick={() => useRoomStore.getState().setRackSize(option.size)}
                                className={panelChip}
                            >
                                {option.size}
                            </button>
                        ))}
                    </div>
                </fieldset>
            )}

            {/* Phones: Add to bag stays at the foot of the sheet, in view at its peek and as it scrolls */}
            <div
                className={
                    portrait
                        ? "sticky bottom-0 z-10 -mx-4 -mb-4 mt-3 flex flex-wrap items-center gap-3 border-t border-[#141714]/10 bg-[#FAF9F6]/95 px-4 py-2 backdrop-blur"
                        : "mt-4 flex flex-wrap items-center gap-3"
                }
            >
                <button
                    type="button"
                    data-primary
                    onClick={addToBag}
                    disabled={!sellable}
                    aria-disabled={busy}
                    className={`${panelButton} min-w-[9.5rem]`}
                >
                    {busy && status.state === "adding" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                    ) : busy ? (
                        <Check className="h-3.5 w-3.5" />
                    ) : (
                        <ShoppingBag className="h-3.5 w-3.5" />
                    )}
                    {label}
                </button>
                <Link href={item.productUrl} className={panelLink}>
                    Full specs <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
            </div>
        </div>
    );
}
