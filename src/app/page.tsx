import { LoafIntro } from "@/components/home/LoafIntro";
import { RoomGate } from "@/components/room/RoomGate";
import { getTracks } from "@/lib/tracks-server";
import { absoluteUrl } from "@/lib/site";
import { LOAF_MUZIK } from "@/lib/crew";
import { ALBUM_RELEASES } from "@/lib/discography";
import { LOAF_MUZIK_ID, ORGANIZATION_ID, WEBSITE_ID, crewGraph, jsonLd, websiteNode } from "@/lib/structured-data";
import type { Metadata, Viewport } from "next";

export const revalidate = 300;

/**
 * The room only: viewport-fit=cover lets it reach under the notch and the home bar, so
 * env(safe-area-inset-*) is real here, and the room's top bar, station dock, sheets and toast
 * pad themselves with it. The inner pages keep the default viewport (insets 0, Safari keeps them
 * inside the safe area), since their header sides and top padding don't make room for the notch.
 * The viewport doesn't block zoom (no maximum-scale or user-scalable=no), but the room's stage
 * takes every touch for itself (touch-action: none), so a pinch on it doesn't zoom the page.
 */
export const viewport: Viewport = {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
};

const TITLE = "Loaf Records | Home of Loaf Muzik";
const DESCRIPTION =
    "Loaf Records, home of Loaf Muzik: the Brooklyn hip-hop label founded by Shadow The Great and Oso Dope. Stream the albums, shop merch and watch Loaf Films videos.";

export const metadata: Metadata = {
    title: { absolute: TITLE },
    description: DESCRIPTION,
    alternates: { canonical: "/" },
    openGraph: {
        url: "/",
        images: [
            { url: "/og/og-default.jpg", width: 1200, height: 630, alt: "The Loaf Records crew around the decks" },
        ],
        title: TITLE,
        description: DESCRIPTION,
        type: "website",
        siteName: "Loaf Records",
        locale: "en_US",
    },
    twitter: {
        images: [{ url: "/og/og-default.jpg", alt: "The Loaf Records crew around the decks" }],
        card: "summary_large_image",
        title: TITLE,
        description: DESCRIPTION,
    },
};

// The label, the collective and its members, read from the same facts as the bio
const structuredData = jsonLd([
    ...crewGraph(ALBUM_RELEASES.filter((album) => album.artist === LOAF_MUZIK.name)),
    websiteNode(),
    {
        "@type": "WebPage",
        "@id": absoluteUrl("/#webpage"),
        url: absoluteUrl(),
        name: TITLE,
        description: DESCRIPTION,
        inLanguage: "en-US",
        isPartOf: { "@id": WEBSITE_ID },
        about: [{ "@id": ORGANIZATION_ID }, { "@id": LOAF_MUZIK_ID }],
        primaryImageOfPage: { "@type": "ImageObject", url: absoluteUrl("/og/og-default.jpg") },
    },
]);

/**
 * The home page is the 3D room and nothing else, on desktops and phones alike: the intro film,
 * then the room's stage (RoomGate: the room, or its poster where it can't run). Nothing scrolls
 * under it; the crew, the bios and the releases are read in the room (the magazine, the crate,
 * the counter) and on their own pages, which is where search engines find the text.
 */
export default async function Home() {
    const tracks = await getTracks().catch(() => []);

    return (
        <>
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: structuredData }}
            />
            <LoafIntro />
            <RoomGate tracks={tracks} />
        </>
    );
}
