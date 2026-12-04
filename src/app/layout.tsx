import type { Metadata } from "next";
import { SITE_URL } from "@/lib/site";
import { Inter, Geist, Bebas_Neue } from "next/font/google";
import dynamic from "next/dynamic";
import "./globals.css";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";

import { Toaster } from "react-hot-toast";
import { AuthProvider } from "@/components/auth";
import { AnalyticsTracker } from "@/components/analytics";
import { CartProvider } from "@/context/CartContext";

const MusicPlayer = dynamic(() => import("@/components/player/MusicPlayer").then(mod => mod.MusicPlayer));
const CartSidebar = dynamic(() => import("@/components/shop/CartSidebar").then(mod => mod.CartSidebar));
import { cn } from "@/lib/utils";

const geist = Geist({subsets:['latin'],variable:'--font-sans'});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const bebasNeue = Bebas_Neue({
  weight: "400",
  variable: "--font-druk",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Loaf Records | Home of Loaf Muzik",
    template: "%s | Loaf Records",
  },
  description: "The official home of Loaf Records. Brooklyn-born independent record label. Music, merch, and films.",
  keywords: ["Loaf Records", "Shadow The Great", "Hip Hop", "Brooklyn", "Music", "Merch"],
  authors: [{ name: "Loaf Records" }],
  icons: {
    icon: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "Loaf Records | Home of Loaf Muzik",
    description: "The official home of Loaf Records. Brooklyn-born independent record label. Music, merch, and films.",
    url: SITE_URL,
    siteName: "Loaf Records",
    type: "website",
    locale: "en_US",
    // Without this every link pasted into a message, a story or a Discord
    // channel renders as a blank card. Pages that want their own picture
    // override `images` in their own metadata.
    images: [
      {
        url: "/og/og-default.jpg",
        width: 1200,
        height: 630,
        alt: "The Loaf Records crew around the decks",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Loaf Records | Home of Loaf Muzik",
    description: "Brooklyn-born independent record label. Music, merch, and films.",
    images: ["/og/og-default.jpg"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // One look across the site (no light/dark switch). suppressHydrationWarning stays because
    // the intro's boot script and the room add classes to <html> before React hydrates.
    <html lang="en" className={cn("font-sans", geist.variable, bebasNeue.variable)} suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://www.youtube.com" />
        <link rel="preconnect" href="https://img.youtube.com" />
        <link rel="preconnect" href="https://www.youtube-nocookie.com" />
        <link rel="preconnect" href="https://bnjoouzcnxwdxcgcknoe.supabase.co" />
      </head>
      <body className={`${inter.variable} font-body antialiased`}>
        <AuthProvider>
          <CartProvider>
            {/* Analytics Tracker */}
            <AnalyticsTracker />

            {/* Film Grain Overlay */}
            <div className="film-grain" aria-hidden="true" />

            {/* The shared header on every inner page (in the room, "/", its HUD is the header) */}
            <Header />
            <CartSidebar />

            {/* Main Content (the header's skip link lands here) */}
            <main id="main-content" tabIndex={-1} className="relative min-h-screen outline-none">
              {children}
            </main>

            {/* The shared footer */}
            <Footer />

            {/* Persistent Music Player - Dynamic Island */}
            <MusicPlayer />

            {/* Toast Notifications */}
            <Toaster
              position="top-center"
              toastOptions={{
                style: {
                  background: "var(--color-noir-charcoal)",
                  color: "var(--color-foreground)",
                  border: "1px solid var(--color-noir-smoke)",
                },
              }}
            />
          </CartProvider>
        </AuthProvider>
      </body>
    </html>
  );
}

