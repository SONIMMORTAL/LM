"use client";

import Image from 'next/image';
import { useEffect, useId, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, CreditCard, DollarSign, Loader2, CheckCircle } from 'lucide-react';
import { PayPalScriptProvider, PayPalButtons } from "@paypal/react-paypal-js";
import { PayPalDirectButton, PayPalDirectPending, usePayPalCheckoutMode, type DirectPayOrder } from "@/components/shop/PayPalDirect";

interface Album {
    name: string;
    artist: string;
    cover: string;
    price?: number;
}

interface AlbumPurchaseModalProps {
    isOpen: boolean;
    onClose: () => void;
    album: Album | null;
}

export function AlbumPurchaseModal({ isOpen, onClose, album }: AlbumPurchaseModalProps) {
    const paypalClientId = process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID;
    const [email, setEmail] = useState('');
    const [paymentMethod, setPaymentMethod] = useState<'paypal' | 'cashapp'>('paypal');
    const [transactionId, setTransactionId] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState(false);
    // Smart Buttons only while the server's PayPal keys work; otherwise pay Shadow on paypal.com.
    const { mode: paypalCheck, payTo } = usePayPalCheckoutMode(isOpen);
    const [smartButtonsFailed, setSmartButtonsFailed] = useState(false);
    const [direct, setDirect] = useState<{ order: DirectPayOrder; openedTab: boolean } | null>(null);
    const titleId = useId();

    // Esc closes it, as it does every other dialog on the site
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [isOpen, onClose]);

    if (!isOpen || !album) return null;

    const paypalMode =
        paypalCheck === null ? null : paypalCheck === "automatic" && paypalClientId && !smartButtonsFailed ? "automatic" : "direct";
    const emailLooksValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

    // The album's price from lib/albums (what the server charges); every album is $9.99 today
    const price = album.price ?? 9.99;

    // Cash App Submission
    const handleCashAppSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setIsLoading(true);

        // We'll reuse the logic, but usually this went to the old API.
        // We need to confirm if we should keep the old API for Cash App or migrate logic.
        // For simplicity, let's keep the old API logic on the frontend but simple POST to a new endpoint? 
        // Actually, let's use the new capture logic for consistency if we wanted, but CashApp is manual.
        // Re-implementing manual API call here or assuming old route is gone?
        // Usage plan said we delete old route. So we should likely use a generic "record-cash-payment" route or similar?
        // Or re-use the Paypal capture route? No, unrelated.
        // Let's call the OLD API for now? No, I deleted it in the plan.
        // OPTION: Create a simple 'manual-order' endpoint or just reuse usage of `sendAlbumPurchaseNotification` via server action or API.
        // I will point to `/api/contact` (mis-use?) No.
        // I will assume I need to KEEP `album-checkout` logic for CashApp or move it to `api/cashapp/confirm`?
        // Let's use `/api/album-checkout` which I HAVEN'T deleted yet.
        // Wait, the user plan said DELETE `route.ts`...
        // I'll keep `api/album-checkout` for Cash App ONLY, but refactor it? 
        // For this step, I'll invoke `/api/album-checkout` assuming it still exists (which it does).

        try {
            const response = await fetch('/api/album-checkout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    albumName: album.name,
                    albumPrice: price,
                    customerEmail: email,
                    paymentMethod: 'cashapp',
                    cashappTransactionId: transactionId,
                }),
            });

            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Something went wrong');
            if (data.success) setSuccess(true);

        } catch (err) {
            setError(err instanceof Error ? err.message : "Something went wrong");
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <AnimatePresence>
            {isOpen && (
                <>
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={onClose}
                        className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4"
                    />

                    <motion.div
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        initial={{ scale: 0.95, opacity: 0, y: 20 }}
                        animate={{ scale: 1, opacity: 1, y: 0 }}
                        exit={{ scale: 0.95, opacity: 0, y: 20 }}
                        className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-full max-w-2xl bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden"
                    >
                        <div className="relative h-48 bg-zinc-800 overflow-hidden">
                            <div className="absolute inset-0 bg-gradient-to-b from-transparent to-zinc-900 z-10" />
                            <Image src={album.cover} alt="" fill sizes="672px" quality={70} className="object-cover opacity-50 blur-sm" />
                            <button onClick={onClose} aria-label="Close" className="absolute top-6 right-6 z-20 p-2 bg-black/50 hover:bg-black/70 rounded-full text-white/50 hover:text-white transition-colors">
                                <X size={24} />
                            </button>
                            <div className="absolute bottom-6 left-8 z-20">
                                <h2 id={titleId} className="text-3xl font-bold text-white mb-1">{album.name}</h2>
                                <p className="text-zinc-300 text-lg">Digital Album • ${price}</p>
                            </div>
                        </div>

                        <div className="p-8">
                            {direct ? (
                                <div className="py-4 space-y-4">
                                    <div className="text-center space-y-2">
                                        <h3 className="text-xl font-bold text-white">Complete Your PayPal Payment</h3>
                                        <p className="text-sm text-zinc-400">Order saved. Nothing is delivered until Shadow confirms the payment.</p>
                                    </div>
                                    <PayPalDirectPending
                                        order={direct.order}
                                        openedTab={direct.openedTab}
                                        afterPayment="you'll get your download link by email"
                                        email={email.trim()}
                                        tone="dark"
                                    />
                                    <button onClick={onClose} className="mt-2 w-full py-3 px-4 bg-zinc-800 text-white rounded-xl">Close</button>
                                </div>
                            ) : success ? (
                                <div className="text-center py-8 space-y-4">
                                    <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-green-500/10 text-green-500 mb-2">
                                        <CheckCircle size={32} />
                                    </div>
                                    <h3 className="text-xl font-bold text-white">Purchase Pending!</h3>
                                    <p className="text-base text-zinc-400">
                                        Thank you. We&apos;ll email you the download link shortly.
                                    </p>
                                    <button onClick={onClose} className="mt-6 w-full py-3 px-4 bg-zinc-800 text-white rounded-xl">Close</button>
                                </div>
                            ) : (
                                <div className="space-y-6">
                                    <div className="space-y-2">
                                        <label htmlFor="email" className="block text-sm font-medium text-zinc-400">Email Address</label>
                                        <input
                                            type="email"
                                            id="email"
                                            required
                                            value={email}
                                            onChange={(e) => setEmail(e.target.value)}
                                            placeholder="Where should we send the files?"
                                            className="w-full px-4 py-3 bg-zinc-950 border border-zinc-800 rounded-xl text-white placeholder:text-zinc-600 focus:outline-none focus:border-white/20 transition-all"
                                        />
                                        <p className="text-xs text-zinc-500">Files will be sent to this email.</p>
                                    </div>

                                    <div className="space-y-3">
                                        <label className="block text-sm font-medium text-zinc-400">Payment Method</label>
                                        <div className="grid grid-cols-2 gap-3">
                                            <button
                                                type="button"
                                                onClick={() => setPaymentMethod('paypal')}
                                                className={`flex flex-col items-center justify-center p-4 rounded-xl border transition-all ${paymentMethod === 'paypal' ? 'bg-white/5 border-white/20 text-white' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}
                                            >
                                                <CreditCard className="mb-2" size={24} />
                                                <span className="text-sm font-medium">{paypalMode === 'automatic' ? 'PayPal / Card' : 'PayPal'}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setPaymentMethod('cashapp')}
                                                className={`flex flex-col items-center justify-center p-4 rounded-xl border transition-all ${paymentMethod === 'cashapp' ? 'bg-green-500/10 border-green-500/20 text-green-500' : 'bg-zinc-950 border-zinc-800 text-zinc-500'}`}
                                            >
                                                <DollarSign className="mb-2" size={24} />
                                                <span className="text-sm font-medium">Cash App</span>
                                            </button>
                                        </div>
                                    </div>

                                    {error && <div role="alert" className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-sm text-red-500">{error}</div>}

                                    {paymentMethod === 'paypal' && (
                                        <div className="min-h-[150px]">
                                            {!emailLooksValid ? (
                                                <div className="text-center text-zinc-500 text-sm py-4">Please enter your email first</div>
                                            ) : paypalMode === null ? (
                                                <p role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-zinc-400">
                                                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Getting PayPal ready…
                                                </p>
                                            ) : paypalMode === 'direct' ? (
                                                <PayPalDirectButton
                                                    amount={price}
                                                    payTo={payTo}
                                                    tone="dark"
                                                    body={() => ({ product: 'album', albumName: album.name, customer: { email: email.trim() } })}
                                                    onRecorded={(order, openedTab) => {
                                                        setError(null);
                                                        setDirect({ order, openedTab });
                                                    }}
                                                    onError={(message) => setError(message)}
                                                />
                                            ) : (
                                                <>
                                                <PayPalScriptProvider options={{ clientId: paypalClientId || "sb", currency: "USD" }}>
                                                    <PayPalButtons
                                                        style={{ layout: "vertical", color: "blue", shape: "rect", label: "pay" }}
                                                        createOrder={async () => {
                                                            try {
                                                                const res = await fetch("/api/paypal/create-order", {
                                                                    method: "POST",
                                                                    headers: { "Content-Type": "application/json" },
                                                                    body: JSON.stringify({ albumName: album.name }),
                                                                });
                                                                const order = await res.json();
                                                                return order.id;
                                                            } catch (err) {
                                                                console.error(err);
                                                                setError("Could not initiate PayPal checkout");
                                                                return "";
                                                            }
                                                        }}
                                                        onApprove={async (data) => {
                                                            try {
                                                                const res = await fetch("/api/paypal/capture-order", {
                                                                    method: "POST",
                                                                    headers: { "Content-Type": "application/json" },
                                                                    body: JSON.stringify({
                                                                        orderID: data.orderID,
                                                                        albumName: album.name,
                                                                        customerEmail: email,
                                                                    }),
                                                                });
                                                                const details = await res.json();
                                                                if (details.status === "COMPLETED") {
                                                                    setSuccess(true);
                                                                } else {
                                                                    setError(details.error || "The payment didn't go through. Please try again.");
                                                                }
                                                            } catch {
                                                                setError("Payment failed. Please try again.");
                                                            }
                                                        }}
                                                        onError={() => setError("PayPal couldn't start right now. Try again, pay on PayPal.com below, or use Cash App.")}
                                                    />
                                                </PayPalScriptProvider>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setSmartButtonsFailed(true);
                                                        setError(null);
                                                    }}
                                                    className="mt-2 w-full text-center text-xs font-bold text-zinc-300 underline underline-offset-2 hover:text-white"
                                                >
                                                    Trouble with the PayPal button? Pay on PayPal.com instead
                                                </button>
                                                </>
                                            )}
                                        </div>
                                    )}

                                    {paymentMethod === 'cashapp' && (
                                        <form onSubmit={handleCashAppSubmit} className="space-y-4">
                                            <div className="p-4 bg-zinc-950 rounded-xl border border-zinc-800 space-y-4">
                                                <div className="text-sm text-zinc-400">
                                                    <p className="mb-2">Send <span className="text-white font-bold">${price}</span> to <span className="text-green-500 font-bold">{process.env.NEXT_PUBLIC_CASHAPP_CASHTAG || "$LoafRecords"}</span></p>
                                                    <p className="text-xs opacity-70">Include &quot;{album.name}&quot; in note.</p>
                                                </div>
                                                <input
                                                    type="text"
                                                    required
                                                    value={transactionId}
                                                    onChange={(e) => setTransactionId(e.target.value)}
                                                    placeholder="$YourCashtag or Transaction ID"
                                                    className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-white"
                                                />
                                            </div>
                                            <button type="submit" disabled={isLoading} className="w-full py-4 px-6 bg-green-600 hover:bg-green-500 text-white rounded-xl font-bold">
                                                {isLoading ? <Loader2 className="animate-spin mx-auto" /> : 'Confirm Payment'}
                                            </button>
                                        </form>
                                    )}
                                </div>
                            )}
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    );
}
