import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Your PayPal payment",
    robots: { index: false, follow: false },
};

/**
 * Where PayPal sends a buyer back after a direct-pay order (the `return` / `cancel_return` of
 * the PayPal Payments Standard link). It only explains what happens next: the payment itself is
 * checked by Shadow in PayPal, and nothing here marks an order paid.
 */
export default async function PayPalReturnPage({
    searchParams,
}: {
    searchParams: Promise<{ order?: string; status?: string }>;
}) {
    const { order, status } = await searchParams;
    const orderNumber = typeof order === "string" && /^[A-Z0-9-]{4,64}$/i.test(order) ? order.toUpperCase() : null;
    const cancelled = status === "cancelled";

    return (
        // A div, not a <main>: the layout's <main id="main-content"> already holds the page
        <div className="mx-auto flex min-h-[70dvh] w-full max-w-lg flex-col justify-center px-5 pb-16 pt-24 text-[#141714]">
            <div className="overflow-hidden rounded-3xl border-2 border-[#141714] bg-[#FAF9F6] shadow-2xl">
                <div aria-hidden className="tiger-camo-strip h-2 w-full" />
                <div className="space-y-4 p-6">
                    <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#61675E]">Loaf Records · PayPal</p>
                    <h1 className="font-display text-3xl uppercase leading-none tracking-wide">
                        {cancelled ? "No payment made" : "Thanks for paying"}
                    </h1>
                    {cancelled ? (
                        <p className="text-[15px] leading-relaxed text-[#3E443B]">
                            You left PayPal before paying, so nothing was charged.
                            {orderNumber ? (
                                <>
                                    {" "}Your order <strong>{orderNumber}</strong> is saved as awaiting payment: pay it any time with the
                                    PayPal button in your order email, or start a new order.
                                </>
                            ) : (
                                " Start a new order whenever you're ready."
                            )}
                        </p>
                    ) : (
                        <p className="text-[15px] leading-relaxed text-[#3E443B]">
                            If you finished paying on PayPal, you&apos;re all set.
                            {orderNumber ? (
                                <>
                                    {" "}Shadow confirms PayPal payments by hand; once he sees the payment for order{" "}
                                    <strong>{orderNumber}</strong>, he&apos;ll send your order on its way and email you.
                                </>
                            ) : (
                                " Shadow confirms PayPal payments by hand and will email you once he sees yours."
                            )}
                        </p>
                    )}
                    <p className="text-sm text-[#61675E]">
                        Questions? <Link href="/loaf-films#booking" className="font-bold text-[#365332] underline underline-offset-2">Contact us</Link>.
                    </p>
                    <div className="grid gap-2 pt-2 sm:grid-cols-2">
                        <Link
                            href="/"
                            className="flex min-h-[48px] items-center justify-center rounded-xl bg-[#141714] px-4 font-mono text-xs font-bold uppercase tracking-[0.18em] text-white hover:bg-[#365332]"
                        >
                            Back to the room
                        </Link>
                        <Link
                            href="/shop"
                            className="flex min-h-[48px] items-center justify-center rounded-xl border-2 border-[#141714]/15 bg-white px-4 font-mono text-xs font-bold uppercase tracking-[0.18em] hover:border-[#365332]"
                        >
                            Shop
                        </Link>
                    </div>
                </div>
            </div>
        </div>
    );
}
