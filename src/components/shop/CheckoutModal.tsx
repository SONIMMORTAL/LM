"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
    X,
    ArrowLeft,
    Loader2,
    CheckCircle,
    MapPin,
    User,
    CreditCard,
    DollarSign,
    Truck,
} from "lucide-react";
import { PayPalButtons, PayPalScriptProvider } from "@paypal/react-paypal-js";
import { useCart } from "@/context/CartContext";
import { toast } from "react-hot-toast";
import { cn } from "@/lib/utils";
import {
    countryNeedsRegion,
    normalizeCustomer,
    normalizeShippingAddress,
    postalExample,
    SHIP_COUNTRIES,
    SHIP_REGIONS,
    type NormalizedShippingAddress,
} from "@/lib/shop-address";
import type { MerchShippingRate, ResolvedMerchItem } from "@/lib/shop-checkout";
import { PayPalDirectButton, PayPalDirectPending, usePayPalCheckoutMode, type DirectPayOrder } from "./PayPalDirect";

interface CheckoutModalProps {
    isOpen: boolean;
    onClose: () => void;
}

interface FormData {
    name: string;
    email: string;
    phone: string;
    street: string;
    city: string;
    state: string;
    zip: string;
    country: string;
}

type FieldName = keyof FormData;

interface QuotedRate extends MerchShippingRate {
    displayName: string;
    total: number;
    quoteToken: string;
}

interface ShippingQuote {
    items: ResolvedMerchItem[];
    subtotal: number;
    currency: string;
    address: NormalizedShippingAddress;
    rates: QuotedRate[];
    /** what the quote was computed for; a change to either invalidates it */
    cartKey: string;
    addressKey: string;
}

interface OrderComplete {
    orderNumber: string | null;
    total: number;
    shippingCost: number;
    method: "PayPal" | "Cash App";
    /** paypal_direct: saved, buyer sent to PayPal to pay Shadow directly; not paid yet */
    state: "paid" | "pending" | "cashapp" | "unrecorded" | "paypal_direct";
    reference?: string;
    direct?: { order: DirectPayOrder; openedTab: boolean };
}

const initialFormData: FormData = {
    name: "",
    email: "",
    phone: "",
    street: "",
    city: "",
    state: "",
    zip: "",
    country: "US",
};

const CASHTAG = process.env.NEXT_PUBLIC_CASHAPP_CASHTAG || "$LoafRecords";
const RESET_CODES = new Set(["PRICES_CHANGED", "QUOTE_EXPIRED", "CART_CHANGED"]);
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, iframe, [tabindex]:not([tabindex="-1"])';

function formatUsd(amount: number, currency = "USD") {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
}

function formatDeliveryWindow(min?: string, max?: string): string | null {
    if (!min || !max) return null;
    const parse = (d: string) => new Date(`${d}T12:00:00Z`);
    const a = parse(min);
    const b = parse(max);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
    const month = (d: Date) => d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
    return month(a) === month(b)
        ? `${month(a)} ${a.getUTCDate()}–${b.getUTCDate()}`
        : `${month(a)} ${a.getUTCDate()} – ${month(b)} ${b.getUTCDate()}`;
}

function addressKeyOf(f: FormData): string {
    return [f.street, f.city, f.state, f.zip, f.country].map((v) => v.trim().toUpperCase()).join("|");
}

function cartKeyOf(items: Array<{ productId: number; variantId: number; quantity: number }>): string {
    return items
        .map((i) => `${i.productId}:${i.variantId}x${i.quantity}`)
        .sort()
        .join("|");
}

class CheckoutError extends Error {
    code?: string;
    constructor(message: string, code?: string) {
        super(message);
        this.code = code;
    }
}

export function CheckoutModal({ isOpen, onClose }: CheckoutModalProps) {
    const paypalClientId = process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID;
    const { cart, cartTotal, clearCart, setIsCartOpen } = useCart();
    // Smart Buttons only while the server's PayPal keys work; otherwise pay Shadow on paypal.com.
    const { mode: paypalCheck, payTo } = usePayPalCheckoutMode(isOpen);
    const [smartButtonsFailed, setSmartButtonsFailed] = useState(false);
    const paypalMode =
        paypalCheck === null ? null : paypalCheck === "automatic" && paypalClientId && !smartButtonsFailed ? "automatic" : "direct";
    const dialogRef = useRef<HTMLDivElement>(null);

    const [formData, setFormData] = useState<FormData>(initialFormData);
    const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});

    const [step, setStep] = useState<"address" | "payment">("address");
    const [isQuoting, setIsQuoting] = useState(false);
    const [quote, setQuote] = useState<ShippingQuote | null>(null);
    const [selectedRateId, setSelectedRateId] = useState<string>("");

    const [paymentMethod, setPaymentMethod] = useState<"paypal" | "cashapp">("paypal");
    const [cashappReference, setCashappReference] = useState("");
    const [paymentError, setPaymentError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    /** PayPal order ID -> signed payment token from create-order */
    const paymentTokensRef = useRef(new Map<string, string>());

    const [orderComplete, setOrderComplete] = useState<OrderComplete | null>(null);

    const cartPayload = cart.map((item) => ({
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
    }));
    const currentCartKey = cartKeyOf(cartPayload);
    const currentAddressKey = addressKeyOf(formData);

    // A quote only counts for the bag and address it was calculated for.
    const quoteIsCurrent =
        !!quote && quote.cartKey === currentCartKey && quote.addressKey === currentAddressKey;
    const showPayment = step === "payment" && quoteIsCurrent;
    const quoteWentStale = step === "payment" && !!quote && !quoteIsCurrent;

    // Move focus into the dialog when it opens and give it back when it closes.
    useEffect(() => {
        if (!isOpen) return;
        const previous = document.activeElement as HTMLElement | null;
        const timer = window.setTimeout(() => {
            const dialog = dialogRef.current;
            (dialog?.querySelector<HTMLElement>("form input, form select") ?? dialog?.querySelector<HTMLElement>("button"))?.focus();
        }, 60);
        return () => {
            window.clearTimeout(timer);
            previous?.focus?.();
        };
    }, [isOpen]);

    const focusField = (field: string) => {
        window.setTimeout(() => {
            dialogRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
        }, 0);
    };

    const resetQuote = (message?: string) => {
        setQuote(null);
        setStep("address");
        setSelectedRateId("");
        paymentTokensRef.current.clear();
        if (message) {
            setPaymentError(message);
            toast.error(message);
        }
    };

    const handleClose = () => {
        if (orderComplete) {
            setOrderComplete(null);
            setCashappReference("");
            setFormData(initialFormData);
            setIsCartOpen(false);
        }
        // Never carry a quote over to the next time the checkout opens.
        setQuote(null);
        setStep("address");
        setPaymentError(null);
        paymentTokensRef.current.clear();
        onClose();
    };

    const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Escape") {
            e.stopPropagation();
            handleClose();
            return;
        }
        if (e.key !== "Tab" || !dialogRef.current) return;
        const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
            (el) => el.offsetParent !== null || el.tagName === "IFRAME"
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const { name, value } = e.target;
        setFormData((prev) => ({
            ...prev,
            [name]: value,
            // Switching country clears a state that belonged to the old one.
            ...(name === "country" ? { state: "" } : {}),
        }));
        if (errors[name as FieldName]) {
            setErrors((prev) => ({ ...prev, [name]: undefined }));
        }
    };

    const validateForm = (): boolean => {
        const newErrors: Partial<Record<FieldName, string>> = {};
        const customer = normalizeCustomer(formData);
        if (!customer.ok) newErrors[customer.field as FieldName] = customer.error;
        const address = normalizeShippingAddress(formData);
        if (!address.ok) newErrors[address.field as FieldName] = address.error;
        setErrors(newErrors);
        const order: FieldName[] = ["name", "email", "phone", "street", "city", "state", "zip", "country"];
        const firstBad = order.find((f) => newErrors[f]);
        if (firstBad) focusField(firstBad);
        return !firstBad;
    };

    const handleCalculateShipping = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!validateForm()) return;
        if (cart.length === 0) {
            toast.error("Your bag is empty");
            return;
        }

        setIsQuoting(true);
        setPaymentError(null);
        const cartKeyAtRequest = currentCartKey;
        const addressKeyAtRequest = currentAddressKey;

        try {
            const res = await fetch("/api/shop/shipping-rates", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: formData.name,
                    shipping: {
                        street: formData.street,
                        city: formData.city,
                        state: formData.state,
                        zip: formData.zip,
                        country: formData.country,
                    },
                    items: cartPayload,
                }),
            });

            const data = await res.json();
            if (!res.ok) {
                if (data.field) {
                    setErrors((prev) => ({ ...prev, [data.field]: data.error }));
                    focusField(data.field);
                }
                throw new Error(data.error || "Could not calculate shipping for this address.");
            }

            const rates: QuotedRate[] = data.rates || [];
            setQuote({
                items: data.items,
                subtotal: data.subtotal,
                currency: data.currency || "USD",
                address: data.address,
                rates,
                cartKey: cartKeyAtRequest,
                addressKey: addressKeyAtRequest,
            });
            setSelectedRateId(rates[0]?.id || "");
            paymentTokensRef.current.clear();
            setStep("payment");
        } catch (err) {
            const msg = err instanceof Error ? err.message : "Could not calculate shipping rates.";
            toast.error(msg);
            setPaymentError(msg);
        } finally {
            setIsQuoting(false);
        }
    };

    const activeRate = (showPayment && quote?.rates.find((r) => r.id === selectedRateId)) || null;
    const currency = quote?.currency || "USD";
    const displaySubtotal = quote ? quote.subtotal : cartTotal;
    const displayShipping = activeRate ? activeRate.rate : 0;
    const displayTotal = activeRate ? activeRate.total : displaySubtotal;
    const pricesUpdated = !!quote && Math.round(quote.subtotal * 100) !== Math.round(cartTotal * 100);

    const customerPayload = () => ({ name: formData.name, email: formData.email, phone: formData.phone });

    const handleDirectRecorded = (order: DirectPayOrder, openedTab: boolean) => {
        setOrderComplete({
            orderNumber: order.orderNumber,
            total: order.amount,
            shippingCost: order.shippingCost ?? displayShipping,
            method: "PayPal",
            state: "paypal_direct",
            reference: order.orderNumber,
            direct: { order, openedTab },
        });
        clearCart();
        toast.success("Order saved. Finish paying on PayPal.");
    };

    const handleDirectError = (message: string, code?: string) => {
        if (code && RESET_CODES.has(code)) {
            resetQuote(message);
        } else {
            setPaymentError(message);
            toast.error(message);
        }
    };

    const handleCashAppSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!activeRate) return;
        setPaymentError(null);
        setIsSubmitting(true);

        try {
            const res = await fetch("/api/checkout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    quoteToken: activeRate.quoteToken,
                    customer: customerPayload(),
                    items: cartPayload,
                    paymentMethod: "cashapp",
                    cashappReference,
                }),
            });

            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new CheckoutError(data.error || "Failed to place order", data.code);
            }

            setOrderComplete({
                orderNumber: data.orderNumber,
                total: data.total,
                shippingCost: data.shippingCost,
                method: "Cash App",
                state: "cashapp",
                reference: cashappReference,
            });
            clearCart();
            toast.success("Order submitted! Awaiting Cash App verification.");
        } catch (err) {
            const msg = err instanceof Error ? err.message : "Something went wrong.";
            if (err instanceof CheckoutError && err.code && RESET_CODES.has(err.code)) {
                resetQuote(msg);
            } else {
                setPaymentError(msg);
                toast.error(msg);
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    const inputClasses = (error?: string) =>
        cn(
            "w-full px-3.5 py-3 bg-white border-2 rounded-xl text-base text-[#141714] placeholder:text-[#61675E]/70 focus:outline-none transition-colors",
            error ? "border-red-600 focus:border-red-600" : "border-[#141714]/15 focus:border-[#365332]"
        );
    const labelClasses = "mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#3E443B]";

    const fieldProps = (name: FieldName) => ({
        id: `checkout-${name}`,
        name,
        value: formData[name],
        onChange: handleChange,
        "aria-invalid": errors[name] ? true : undefined,
        "aria-describedby": errors[name] ? `checkout-${name}-error` : undefined,
        className: inputClasses(errors[name]),
    });

    const fieldError = (name: FieldName) =>
        errors[name] ? (
            <p id={`checkout-${name}-error`} className="text-red-700 text-xs mt-1">
                {errors[name]}
            </p>
        ) : null;

    const needsRegion = countryNeedsRegion(formData.country);
    const regions = needsRegion ? SHIP_REGIONS[formData.country as "US" | "CA" | "AU"] : [];
    const regionLabel = formData.country === "CA" ? "Province / Territory" : formData.country === "US" ? "State" : "State / Territory";

    return (
        <AnimatePresence>
            {isOpen && (
                <>
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-[60] bg-[#141714]/65 backdrop-blur-sm"
                        onClick={handleClose}
                        aria-hidden
                    />

                    <motion.div
                        ref={dialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="checkout-title"
                        onKeyDown={handleDialogKeyDown}
                        initial={{ opacity: 0, y: 20, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 20, scale: 0.96 }}
                        transition={{ type: "spring", damping: 28, stiffness: 320 }}
                        className="fixed inset-3 md:inset-auto md:left-1/2 md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2 z-[61] w-auto md:w-full md:max-w-lg bg-[#FAF9F6] text-[#141714] border-2 border-[#141714] rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]"
                    >
                        <div aria-hidden className="tiger-camo-strip h-2 w-full shrink-0" />

                        {/* Header */}
                        <div className="flex items-center justify-between px-5 py-4 border-b-2 border-[#141714]/10 bg-white">
                            <div className="flex items-center gap-3">
                                {!orderComplete && showPayment ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setStep("address");
                                            setPaymentError(null);
                                        }}
                                        aria-label="Edit shipping address"
                                        className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#141714]/15 hover:bg-[#141714] hover:text-white transition-colors"
                                    >
                                        <ArrowLeft className="w-4 h-4" />
                                    </button>
                                ) : null}
                                <div>
                                    <p className="font-mono text-[9px] font-bold uppercase tracking-[0.22em] text-[#61675E]">
                                        Loaf Wear · Merch Checkout
                                    </p>
                                    <h2 id="checkout-title" className="font-display text-2xl uppercase tracking-wide leading-none mt-0.5">
                                        {orderComplete
                                            ? "Order Received"
                                            : showPayment
                                              ? "2. Shipping & Pay"
                                              : "1. Shipping Info"}
                                    </h2>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleClose}
                                aria-label="Close checkout"
                                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#141714]/15 hover:bg-[#141714] hover:text-white transition-colors"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {orderComplete ? (
                            <div className="flex-1 overflow-y-auto p-6 text-center space-y-4" role="status">
                                <CheckCircle className="w-16 h-16 text-[#365332] mx-auto" aria-hidden />
                                <h3 className="font-display text-3xl uppercase tracking-wide">
                                    {orderComplete.state === "paid"
                                        ? "Payment Confirmed!"
                                        : orderComplete.state === "cashapp"
                                          ? "Cash App Order Submitted"
                                          : orderComplete.state === "paypal_direct"
                                            ? "Complete Your PayPal Payment"
                                            : "Payment Received"}
                                </h3>
                                <p className="text-[15px] text-[#3E443B] max-w-sm mx-auto leading-relaxed">
                                    {orderComplete.state === "paid" &&
                                        `Your PayPal payment of ${formatUsd(orderComplete.total)} (including ${formatUsd(orderComplete.shippingCost)} shipping) is confirmed. We'll send tracking to ${formData.email} once Printful ships.`}
                                    {orderComplete.state === "pending" &&
                                        `PayPal is still processing your payment of ${formatUsd(orderComplete.total)}. We'll start on your order as soon as PayPal releases it and email ${formData.email}.`}
                                    {orderComplete.state === "unrecorded" &&
                                        `PayPal took your payment of ${formatUsd(orderComplete.total)}, and we've been notified. We'll email ${formData.email} to confirm your order shortly. Please don't pay again.`}
                                    {orderComplete.state === "cashapp" &&
                                        `Your order of ${formatUsd(orderComplete.total)} (including ${formatUsd(orderComplete.shippingCost)} shipping) is logged. Shadow will verify your Cash App payment (${orderComplete.reference}) and start fulfillment.`}
                                    {orderComplete.state === "paypal_direct" &&
                                        `Total ${formatUsd(orderComplete.total)}, including ${formatUsd(orderComplete.shippingCost)} shipping, to pay on PayPal.`}
                                </p>
                                {orderComplete.state === "paypal_direct" && orderComplete.direct && (
                                    <div className="max-w-sm mx-auto">
                                        <PayPalDirectPending
                                            order={orderComplete.direct.order}
                                            openedTab={orderComplete.direct.openedTab}
                                            afterPayment="your order goes to print and we email you tracking when it ships"
                                            email={formData.email}
                                            announce={false}
                                        />
                                    </div>
                                )}
                                <div className="bg-white border-2 border-[#141714]/15 px-6 py-3 rounded-xl inline-block">
                                    <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#61675E] block">
                                        {orderComplete.orderNumber ? "Order Number" : "PayPal Reference"}
                                    </span>
                                    <p className="font-mono font-bold text-lg text-[#365332]">
                                        {orderComplete.orderNumber || orderComplete.reference}
                                    </p>
                                </div>
                                <div className="pt-2">
                                    <button
                                        type="button"
                                        onClick={handleClose}
                                        className="w-full py-3.5 bg-[#141714] hover:bg-[#365332] text-white font-mono text-xs font-bold uppercase tracking-[0.18em] rounded-xl transition-colors"
                                    >
                                        Continue Shopping
                                    </button>
                                </div>
                            </div>
                        ) : !showPayment ? (
                            <form onSubmit={handleCalculateShipping} noValidate className="flex-1 overflow-y-auto flex flex-col">
                                <div className="p-5 space-y-5 flex-1">
                                    {(paymentError || quoteWentStale) && (
                                        <p role="alert" className="rounded-xl bg-red-600/10 border border-red-600/25 px-3.5 py-2.5 text-sm text-red-700">
                                            {paymentError || "Your bag or address changed. Recalculate shipping to see the new total."}
                                        </p>
                                    )}

                                    <fieldset className="space-y-3">
                                        <legend className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#365332] flex items-center gap-2 mb-3">
                                            <User className="w-3.5 h-3.5" aria-hidden />
                                            Contact Information
                                        </legend>
                                        <div>
                                            <label htmlFor="checkout-name" className={labelClasses}>Full name</label>
                                            <input type="text" autoComplete="name" maxLength={120} {...fieldProps("name")} />
                                            {fieldError("name")}
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <div>
                                                <label htmlFor="checkout-email" className={labelClasses}>Email</label>
                                                <input type="email" autoComplete="email" maxLength={254} {...fieldProps("email")} />
                                                {fieldError("email")}
                                            </div>
                                            <div>
                                                <label htmlFor="checkout-phone" className={labelClasses}>Phone</label>
                                                <input type="tel" autoComplete="tel" maxLength={40} {...fieldProps("phone")} />
                                                {fieldError("phone")}
                                            </div>
                                        </div>
                                    </fieldset>

                                    <fieldset className="space-y-3">
                                        <legend className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#365332] flex items-center gap-2 mb-3">
                                            <MapPin className="w-3.5 h-3.5" aria-hidden />
                                            Shipping Address
                                        </legend>
                                        <div>
                                            <label htmlFor="checkout-country" className={labelClasses}>Country</label>
                                            <select autoComplete="country" {...fieldProps("country")}>
                                                {SHIP_COUNTRIES.map((c) => (
                                                    <option key={c.code} value={c.code}>
                                                        {c.name}
                                                    </option>
                                                ))}
                                            </select>
                                            {fieldError("country")}
                                        </div>
                                        <div>
                                            <label htmlFor="checkout-street" className={labelClasses}>Street address</label>
                                            <input type="text" autoComplete="street-address" maxLength={200} {...fieldProps("street")} />
                                            {fieldError("street")}
                                        </div>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className={needsRegion ? "" : "col-span-2"}>
                                                <label htmlFor="checkout-city" className={labelClasses}>City</label>
                                                <input type="text" autoComplete="address-level2" maxLength={100} {...fieldProps("city")} />
                                                {fieldError("city")}
                                            </div>
                                            {needsRegion && (
                                                <div>
                                                    <label htmlFor="checkout-state" className={labelClasses}>{regionLabel}</label>
                                                    <select autoComplete="address-level1" {...fieldProps("state")}>
                                                        <option value="">Select…</option>
                                                        {regions.map(([code, name]) => (
                                                            <option key={code} value={code}>
                                                                {name}
                                                            </option>
                                                        ))}
                                                    </select>
                                                    {fieldError("state")}
                                                </div>
                                            )}
                                        </div>
                                        <div>
                                            <label htmlFor="checkout-zip" className={labelClasses}>
                                                {formData.country === "US" ? "ZIP code" : "Postal code"}
                                            </label>
                                            <input
                                                type="text"
                                                autoComplete="postal-code"
                                                maxLength={20}
                                                placeholder={`e.g. ${postalExample(formData.country)}`}
                                                {...fieldProps("zip")}
                                            />
                                            {fieldError("zip")}
                                        </div>
                                    </fieldset>

                                    <div className="rounded-xl border-2 border-[#141714]/10 bg-white p-4 space-y-2 text-sm">
                                        <div className="flex justify-between text-[#3E443B]">
                                            <span>Estimated subtotal ({cart.reduce((s, i) => s + i.quantity, 0)} items)</span>
                                            <span className="font-mono font-bold text-[#141714]">{formatUsd(cartTotal)}</span>
                                        </div>
                                        <div className="flex justify-between text-xs text-[#61675E]">
                                            <span>Prices &amp; shipping</span>
                                            <span>Confirmed with Printful on the next step</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="sticky bottom-0 p-4 border-t-2 border-[#141714]/10 bg-white">
                                    <button
                                        type="submit"
                                        disabled={isQuoting}
                                        className="w-full min-h-[48px] py-3.5 bg-[#141714] hover:bg-[#365332] text-white font-mono text-xs font-bold uppercase tracking-[0.18em] rounded-xl transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
                                    >
                                        {isQuoting ? (
                                            <>
                                                <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                                                Calculating Printful Shipping…
                                            </>
                                        ) : (
                                            "Calculate Shipping & Pay →"
                                        )}
                                    </button>
                                </div>
                            </form>
                        ) : (
                            <div className="flex-1 overflow-y-auto p-5 space-y-5">
                                {/* Shipping options from Printful */}
                                <fieldset className="space-y-2">
                                    <legend className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#365332] flex items-center gap-2 mb-2">
                                        <Truck className="w-3.5 h-3.5" aria-hidden />
                                        Shipping Method
                                    </legend>
                                    <div className="space-y-2">
                                        {quote?.rates.map((rate) => {
                                            const selected = activeRate?.id === rate.id;
                                            const deliveryWindow = formatDeliveryWindow(rate.minDeliveryDate, rate.maxDeliveryDate);
                                            return (
                                                <label
                                                    key={rate.id}
                                                    className={cn(
                                                        "w-full flex cursor-pointer items-center justify-between gap-3 rounded-xl border-2 px-3.5 py-3 text-left transition-all has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#365332]",
                                                        selected
                                                            ? "border-[#141714] bg-white shadow-sm"
                                                            : "border-[#141714]/15 bg-white/70 hover:border-[#365332]"
                                                    )}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="shipping-rate"
                                                        value={rate.id}
                                                        checked={selected}
                                                        onChange={() => setSelectedRateId(rate.id)}
                                                        className="sr-only"
                                                    />
                                                    <span className="min-w-0">
                                                        <span className="block text-sm font-bold text-[#141714]">{rate.displayName}</span>
                                                        {deliveryWindow && (
                                                            <span className="block text-xs text-[#61675E] mt-0.5">
                                                                Estimated delivery {deliveryWindow}
                                                            </span>
                                                        )}
                                                    </span>
                                                    <span className="font-mono text-sm font-bold text-[#365332] shrink-0">
                                                        {formatUsd(rate.rate, currency)}
                                                    </span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                </fieldset>

                                {/* Verified Order Summary */}
                                <div className="rounded-xl border-2 border-[#141714]/10 bg-white p-4 space-y-2 text-sm">
                                    {quote?.items.map((item) => (
                                        <div key={item.syncVariantId} className="flex justify-between gap-2 text-[#3E443B]">
                                            <span className="flex min-w-0 gap-1.5">
                                                <span className="shrink-0 font-mono">{item.quantity} ×</span>
                                                <span className="truncate">{item.variantName}</span>
                                            </span>
                                            <span className="font-mono shrink-0">{formatUsd(item.lineTotal, item.currency)}</span>
                                        </div>
                                    ))}
                                    {pricesUpdated && (
                                        <p className="text-xs text-[#61675E]">Prices are Printful&apos;s current prices and may differ from when you added items.</p>
                                    )}
                                    <div className="flex justify-between text-[#3E443B] pt-2 border-t border-[#141714]/10">
                                        <span>Subtotal</span>
                                        <span className="font-mono">{formatUsd(displaySubtotal, currency)}</span>
                                    </div>
                                    <div className="flex justify-between text-[#3E443B]">
                                        <span>Shipping ({activeRate?.displayName || "choose a method"})</span>
                                        <span className="font-mono">{formatUsd(displayShipping, currency)}</span>
                                    </div>
                                    <div className="flex justify-between font-bold text-base pt-2 border-t border-[#141714]/10 text-[#141714]">
                                        <span>Total Due</span>
                                        <span className="font-mono text-[#365332]">{formatUsd(displayTotal, currency)}</span>
                                    </div>
                                    {quote?.address && (
                                        <p className="pt-2 border-t border-[#141714]/10 text-xs text-[#61675E]">
                                            Ships to {quote.address.street}, {quote.address.city}
                                            {quote.address.state ? `, ${quote.address.state}` : ""} {quote.address.zip}, {quote.address.country}
                                        </p>
                                    )}
                                </div>

                                {/* Payment Method Picker */}
                                <div>
                                    <p className="mb-1.5 block font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#61675E]">
                                        Pay With
                                    </p>
                                    <div className="grid grid-cols-2 gap-2">
                                        {(
                                            [
                                                { id: "paypal", text: paypalMode === "automatic" ? "PayPal / Card" : "PayPal", Icon: CreditCard },
                                                { id: "cashapp", text: "Cash App", Icon: DollarSign },
                                            ] as const
                                        ).map(({ id, text, Icon }) => (
                                            <button
                                                key={id}
                                                type="button"
                                                onClick={() => {
                                                    setPaymentMethod(id);
                                                    setPaymentError(null);
                                                }}
                                                aria-pressed={paymentMethod === id}
                                                className={cn(
                                                    "flex min-h-[44px] items-center justify-center gap-2 rounded-xl border-2 py-2.5 text-sm font-bold transition-colors",
                                                    paymentMethod === id
                                                        ? "border-[#141714] bg-[#141714] text-white"
                                                        : "border-[#141714]/15 bg-white hover:border-[#365332]"
                                                )}
                                            >
                                                <Icon className="h-4 w-4" aria-hidden />
                                                {text}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {paymentError && (
                                    <p role="alert" className="rounded-xl bg-red-600/10 border border-red-600/25 px-3.5 py-2.5 text-sm text-red-700">
                                        {paymentError}
                                    </p>
                                )}

                                {paymentMethod === "paypal" ? (
                                    <div className="min-h-[120px]">
                                        {!activeRate ? (
                                            <p className="text-sm text-[#61675E]">Choose a shipping method above.</p>
                                        ) : paypalMode === null ? (
                                            <p role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-[#61675E]">
                                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Getting PayPal ready…
                                            </p>
                                        ) : paypalMode === "direct" ? (
                                            <PayPalDirectButton
                                                amount={displayTotal}
                                                payTo={payTo}
                                                disabled={isSubmitting}
                                                body={() => ({
                                                    product: "merch",
                                                    quoteToken: activeRate.quoteToken,
                                                    items: cartPayload,
                                                    customer: customerPayload(),
                                                })}
                                                onRecorded={handleDirectRecorded}
                                                onError={handleDirectError}
                                            />
                                        ) : (
                                            <>
                                                <p className="mb-2 text-center text-sm text-[#3E443B]">
                                                    PayPal will charge exactly <strong>{formatUsd(displayTotal, currency)}</strong>
                                                </p>
                                                <PayPalScriptProvider
                                                    options={{
                                                        // Only rendered in automatic mode, which requires a client ID
                                                        clientId: paypalClientId ?? "",
                                                        currency,
                                                        intent: "capture",
                                                    }}
                                                >
                                                    <PayPalButtons
                                                        style={{ layout: "vertical", color: "black", shape: "rect", label: "pay" }}
                                                        disabled={isSubmitting}
                                                        forceReRender={[activeRate.quoteToken, formData.name, formData.email, formData.phone]}
                                                        createOrder={async () => {
                                                            setPaymentError(null);
                                                            const res = await fetch("/api/shop/paypal/create-order", {
                                                                method: "POST",
                                                                headers: { "Content-Type": "application/json" },
                                                                body: JSON.stringify({
                                                                    quoteToken: activeRate.quoteToken,
                                                                    customer: customerPayload(),
                                                                }),
                                                            });
                                                            const order = await res.json();
                                                            if (!res.ok || !order.id || !order.paymentToken) {
                                                                const errMsg = order.error || "Couldn't start PayPal checkout. Try Cash App below.";
                                                                if (order.code && RESET_CODES.has(order.code)) resetQuote(errMsg);
                                                                else setPaymentError(errMsg);
                                                                throw new Error(errMsg);
                                                            }
                                                            paymentTokensRef.current.set(order.id, order.paymentToken);
                                                            return order.id;
                                                        }}
                                                        onApprove={async (data, actions) => {
                                                            setIsSubmitting(true);
                                                            setPaymentError(null);
                                                            try {
                                                                const res = await fetch("/api/shop/paypal/capture-order", {
                                                                    method: "POST",
                                                                    headers: { "Content-Type": "application/json" },
                                                                    body: JSON.stringify({
                                                                        orderID: data.orderID,
                                                                        paymentToken: paymentTokensRef.current.get(data.orderID),
                                                                    }),
                                                                });
                                                                const result = await res.json();
                                                                if (result.code === "INSTRUMENT_DECLINED") {
                                                                    toast.error(result.error);
                                                                    return actions.restart();
                                                                }
                                                                if (!res.ok || !result.success) {
                                                                    throw new Error(result.error || "PayPal payment didn't complete.");
                                                                }
                                                                setOrderComplete({
                                                                    orderNumber: result.orderNumber ?? null,
                                                                    total: result.total,
                                                                    shippingCost: result.shippingCost,
                                                                    method: "PayPal",
                                                                    state:
                                                                        result.recorded === false
                                                                            ? "unrecorded"
                                                                            : result.status === "COMPLETED"
                                                                              ? "paid"
                                                                              : "pending",
                                                                    reference: result.paypalReference,
                                                                });
                                                                clearCart();
                                                                toast.success(
                                                                    result.status === "COMPLETED" ? "Payment confirmed! Order placed." : "Payment received."
                                                                );
                                                            } catch (err) {
                                                                const msg = err instanceof Error ? err.message : "Payment failed.";
                                                                setPaymentError(msg);
                                                                toast.error(msg);
                                                            } finally {
                                                                setIsSubmitting(false);
                                                            }
                                                        }}
                                                        onError={() =>
                                                            setPaymentError(
                                                                (prev) => prev || "PayPal couldn't start right now. Try again, pay on PayPal.com below, or use Cash App."
                                                            )
                                                        }
                                                    />
                                                </PayPalScriptProvider>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setSmartButtonsFailed(true);
                                                        setPaymentError(null);
                                                    }}
                                                    className="mt-2 w-full text-center text-xs font-bold text-[#365332] underline underline-offset-2 hover:text-[#141714]"
                                                >
                                                    Trouble with the PayPal button? Pay on PayPal.com instead
                                                </button>
                                                {isSubmitting && (
                                                    <p role="status" className="mt-2 flex items-center justify-center gap-2 text-sm text-[#61675E]">
                                                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Confirming PayPal payment…
                                                    </p>
                                                )}
                                            </>
                                        )}
                                    </div>
                                ) : (
                                    <form onSubmit={handleCashAppSubmit} className="space-y-3">
                                        <div className="rounded-xl border-2 border-[#141714]/15 bg-white p-3.5 text-sm leading-relaxed space-y-1">
                                            <p>
                                                1. Send <strong>{formatUsd(displayTotal, currency)}</strong> to{" "}
                                                <strong className="text-[#00A84F]">{CASHTAG}</strong> in Cash App.
                                            </p>
                                            <p>2. Put your name or &ldquo;Loaf Wear Merch&rdquo; in the Cash App note.</p>
                                            <p>3. Enter your $Cashtag or Cash App payment ID below so Shadow can verify it.</p>
                                        </div>
                                        <label htmlFor="checkout-cashapp-ref" className={labelClasses}>
                                            Your $Cashtag or Cash App payment ID
                                        </label>
                                        <input
                                            id="checkout-cashapp-ref"
                                            type="text"
                                            required
                                            maxLength={80}
                                            value={cashappReference}
                                            onChange={(e) => setCashappReference(e.target.value)}
                                            placeholder="$YourCashtag or payment ID"
                                            className={inputClasses()}
                                        />
                                        <button
                                            type="submit"
                                            disabled={isSubmitting || !activeRate || cashappReference.trim().length < 2}
                                            className="w-full min-h-[48px] py-3.5 bg-[#00A84F] hover:bg-[#008f42] text-white font-mono text-xs font-bold uppercase tracking-[0.18em] rounded-xl transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                                        >
                                            {isSubmitting ? (
                                                <>
                                                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                                                    Submitting Order…
                                                </>
                                            ) : (
                                                `I've Sent ${formatUsd(displayTotal, currency)}: Place Order`
                                            )}
                                        </button>
                                    </form>
                                )}
                            </div>
                        )}
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    );
}
