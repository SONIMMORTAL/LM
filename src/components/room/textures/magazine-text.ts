/**
 * Small text helpers the magazine's three faces share (the 3D pages, the DOM reader and the
 * home page's Loaf Magazine section): what a pull quote is, and which album a link is to.
 * Pure: no DOM, no three, no "use client", so the server-rendered section can import it.
 *
 * A pull quote is a sentence lifted from the article's own text, set large, the way magazines
 * do. It is never put in anyone's mouth: callers show it without quotation marks or a name.
 */

import type { MagazineArticle } from "@/lib/room/magazine";

/** Sentences in a paragraph (on ". ", "! ", "? " before a capital or a quote) */
export function sentences(text: string): string[] {
    return text
        .split(/(?<=[.!?])\s+(?=[A-Z"“‘'])/)
        .map((sentence) => sentence.trim())
        .filter(Boolean);
}

/** A sentence from the article's paragraphs to set large: 40–160 characters, from later in the piece when there's a choice */
export function pullQuote(article: MagazineArticle): string | null {
    const paragraphs = article.blocks.flatMap((block) => (block.type === "paragraphs" ? block.paragraphs : []));
    if (paragraphs.length === 0) return null;
    const candidates = paragraphs.flatMap((paragraph, index) => sentences(paragraph).map((sentence) => ({ sentence, index })));
    const fitting = candidates.filter(({ sentence }) => sentence.length >= 40 && sentence.length <= 160);
    if (fitting.length === 0) return null;
    // Prefer the second paragraph onward (the lede is already read), then the shortest
    const later = fitting.filter(({ index }) => index > 0);
    const pool = later.length ? later : fitting;
    return [...pool].sort((a, b) => a.sentence.length - b.sentence.length)[0].sentence;
}

/** "/music/god-is-good" → "god-is-good" */
export function albumSlugFromHref(href: string | undefined): string | null {
    const match = href?.match(/^\/music\/([a-z0-9-]+)$/);
    return match ? match[1] : null;
}
