"use client";
"use no memo";

import { albumBySlug } from "@/lib/discography";
import { articlePage, magazineArticle, type MagazineArticle, type MagazineBlock, type MagazineIssue, type MagazineMember } from "@/lib/room/magazine";
import { loadImage } from "./cover-atlas";
import { COATED, drawEdgeStrip, drawGutter, makeCanvas, paperSheet, type Ctx, type PageFormat } from "./book-pages";
import { bodyFamily, displayFamily, whenInsertFontsReady } from "./insert-canvas";
import { albumSlugFromHref, pullQuote } from "./magazine-text";
import { optimizedUrl, type OptimizedWidth } from "./optimized-url";

/**
 * Loaf Magazine's pages, typeset on canvases from the same issue the DOM reader shows
 * (lib/room/magazine buildMagazine), so the 3D pages and the selectable text can't disagree:
 *  - the cover (a page of its own): the crew photo full bleed, the LOAF masthead, the issue's
 *    real article titles as cover lines;
 *  - The Crew: the Dungeon art across the top of both pages with the headline over it, a card
 *    per member below (their solo portrait once it's in, name, standing, roles, summary and the
 *    page their feature starts on) and the collective's facts along the foot;
 *  - a spread per article: a feature opens on its photo (the member's portrait, or the crew
 *    photo until it's in) with the headline over it and runs its text in columns on the facing
 *    page with a pull quote from its own paragraphs; the story runs its picture across the top
 *    of both pages; the discography shows the album covers; the rest are type only. A pointer
 *    to another article (the crew among the collaborators) gives its page. Text that won't fit
 *    shrinks a step at a time.
 * Display type in the site's Bebas Neue, body in a serif, labels in Inter. Coated white
 * stock, a page-edge strip under the pages as the book's.
 */

const INK = "#0f100f";
const GREY = "#4a5148";
const GREEN = "#365332";
const RED = "#a8231c";
const PAPER = "#f6f4ef";
const SERIF = `Georgia, "Times New Roman", "Noto Serif", serif`;

export interface MagazineImages {
    get(src: string): HTMLImageElement | undefined;
}

function images(src: Iterable<string>, width: OptimizedWidth): Promise<Map<string, HTMLImageElement>> {
    const out = new Map<string, HTMLImageElement>();
    return Promise.all(
        [...new Set(src)].map(async (path) => {
            try {
                out.set(path, await loadImage(optimizedUrl(path, width, 80)));
            } catch {
                /* the frame stays empty */
            }
        })
    ).then(() => out);
}

function albumCover(href: string | undefined): string | null {
    const slug = albumSlugFromHref(href);
    return slug ? (albumBySlug(slug)?.cover ?? null) : null;
}

/** Fetch what a spread (or the cover, spread 0) shows */
export async function loadMagazineImages(issue: MagazineIssue, spread: number, photoWidth: OptimizedWidth): Promise<Map<string, HTMLImageElement>> {
    const article = articleFor(issue, spread);
    const photos: string[] = [];
    if (article?.image) photos.push(article.image.src);
    for (const block of article?.blocks ?? []) if (block.type === "members") for (const member of block.members) if (member.portrait) photos.push(member.portrait.src);
    const covers: string[] = [];
    if (article?.kind === "discography") {
        for (const block of article.blocks) if (block.type === "list") for (const item of block.items) {
            const cover = albumCover(item.href);
            if (cover) covers.push(cover);
        }
    }
    const [big, small] = await Promise.all([images(photos, photoWidth), images(covers, 384)]);
    for (const [key, value] of small) big.set(key, value);
    await whenInsertFontsReady();
    return big;
}

function articleFor(issue: MagazineIssue, spread: number): MagazineArticle | undefined {
    const entry = issue.spreads[spread];
    return entry ? magazineArticle(issue, entry.article) : undefined;
}

// ── Drawing helpers ────────────────────────────────────────────────────────────

function font(ctx: Ctx, size: number, family: string, weight: number | string = 400, style = "normal"): void {
    ctx.font = `${style} ${weight} ${Math.max(1, size)}px ${family}`;
}

function spacing(ctx: Ctx, px: number): void {
    (ctx as Ctx & { letterSpacing?: string }).letterSpacing = `${px}px`;
}

/** Fill the box with the image, cropped to fit, `focusY` 0 top … 1 bottom */
function drawFill(ctx: Ctx, image: HTMLImageElement, x: number, y: number, w: number, h: number, focusY = 0.35): void {
    const scale = Math.max(w / image.width, h / image.height);
    const sw = w / scale;
    const sh = h / scale;
    const sx = (image.width - sw) / 2;
    const sy = (image.height - sh) * focusY;
    ctx.drawImage(image, sx, sy, sw, sh, x, y, w, h);
}

/** Wrap text to lines of at most `width` px in the current font */
function wrap(ctx: Ctx, text: string, width: number): string[] {
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width <= width || !line) line = next;
        else {
            lines.push(line);
            line = word;
        }
    }
    if (line) lines.push(line);
    return lines;
}

/** The biggest size ≤ `size` at which `text` fits `width` */
function fit(ctx: Ctx, text: string, width: number, size: number, family: string, weight: number | string = 400): number {
    let s = size;
    for (let i = 0; i < 20; i++) {
        font(ctx, s, family, weight);
        if (ctx.measureText(text).width <= width) return s;
        s *= 0.94;
    }
    return s;
}

// ── Text flow ──────────────────────────────────────────────────────────────────

interface Style {
    family: string;
    size: number;
    weight: number | string;
    italic?: boolean;
    color: string;
    lineHeight: number;
    upper?: boolean;
    tracking?: number;
}

interface Para {
    text: string;
    style: Style;
    /** Space above, px at scale 1 */
    before: number;
    /** Keep with the next paragraph (headings) */
    keep?: boolean;
    /** A rule above it */
    rule?: string;
    indent?: number;
}

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

function styles(k: number, unit: number) {
    const u = unit * k;
    const body = bodyFamily();
    return {
        body: { family: SERIF, size: 25 * u, weight: 400, color: INK, lineHeight: 34 * u } satisfies Style,
        dek: { family: SERIF, size: 32 * u, weight: 400, italic: true, color: INK, lineHeight: 41 * u } satisfies Style,
        label: { family: body, size: 16 * u, weight: 700, color: GREEN, lineHeight: 25 * u, upper: true, tracking: 2.4 * u } satisfies Style,
        item: { family: SERIF, size: 25 * u, weight: 700, color: INK, lineHeight: 32 * u } satisfies Style,
        meta: { family: body, size: 18 * u, weight: 500, color: GREY, lineHeight: 25 * u } satisfies Style,
        factLabel: { family: body, size: 14 * u, weight: 700, color: GREEN, lineHeight: 21 * u, upper: true, tracking: 2 * u } satisfies Style,
        factValue: { family: SERIF, size: 23 * u, weight: 400, color: INK, lineHeight: 30 * u } satisfies Style,
        question: { family: SERIF, size: 25 * u, weight: 700, color: INK, lineHeight: 32 * u } satisfies Style,
        answer: { family: SERIF, size: 22 * u, weight: 400, color: INK, lineHeight: 31 * u } satisfies Style,
        quote: { family: displayFamily(), size: Math.min(54 * u, 60 * unit), weight: 400, color: RED, lineHeight: Math.min(54 * u, 60 * unit), upper: true } satisfies Style,
        big: { family: displayFamily(), size: Math.min(52 * u, 64 * unit), weight: 400, color: INK, lineHeight: Math.min(54 * u, 66 * unit), upper: true } satisfies Style,
    };
}

type Styles = ReturnType<typeof styles>;

interface SetOptions {
    quote: boolean;
    names: "list" | "big";
    /** The page an article in the issue starts on, for pointers to it */
    pageOf: (slug: string) => number | null;
    maxScale?: number;
}

/** "page 6" for a pointer to another article, or null */
function pointer(options: SetOptions, slug: string | undefined): string | null {
    const page = slug ? options.pageOf(slug) : null;
    return page ? `page ${page}` : null;
}

/** An article's blocks as paragraphs to flow, with the pull quote after the opening text */
function paragraphsOf(article: MagazineArticle, s: Styles, u: number, options: SetOptions): Para[] {
    const out: Para[] = [];
    const quote = options.quote ? pullQuote(article) : null;
    let quoted = false;
    const addQuote = () => {
        if (!quote || quoted) return;
        quoted = true;
        out.push({ text: quote, style: s.quote, before: 22 * u, rule: RED });
    };
    article.blocks.forEach((block: MagazineBlock) => {
        switch (block.type) {
            case "paragraphs":
                block.paragraphs.forEach((text, i) => out.push({ text, style: s.body, before: i === 0 ? 0 : 6 * u, indent: i === 0 ? 0 : 22 * u }));
                addQuote();
                return;
            case "facts":
                if (block.title) out.push({ text: block.title, style: s.label, before: 22 * u, keep: true });
                block.facts.forEach((fact, i) => {
                    out.push({ text: fact.label, style: s.factLabel, before: i === 0 ? 20 * u : 10 * u, keep: true, rule: i === 0 ? INK : undefined });
                    out.push({ text: fact.value, style: s.factValue, before: 0 });
                });
                return;
            case "list":
                out.push({ text: block.title, style: s.label, before: 22 * u, keep: true, rule: INK });
                block.items.forEach((item) => {
                    const meta = [item.meta, pointer(options, item.article)].filter(Boolean).join(" · ");
                    const big = options.names === "big" && !item.meta;
                    out.push({ text: item.text, style: big ? s.big : s.item, before: big ? 2 * u : 8 * u, keep: Boolean(meta) });
                    if (meta) out.push({ text: meta, style: s.meta, before: 0 });
                });
                return;
            case "members":
                if (block.title) out.push({ text: block.title, style: s.label, before: 22 * u, keep: true, rule: INK });
                block.members.forEach((member, i) => {
                    out.push({ text: member.standing, style: s.factLabel, before: i === 0 ? 8 * u : 22 * u, keep: true });
                    out.push({ text: member.name, style: s.big, before: 2 * u, keep: true });
                    out.push({ text: member.roles.join(" · "), style: s.meta, before: 0, keep: true });
                    out.push({ text: member.summary, style: s.body, before: 4 * u });
                    const page = pointer(options, member.article);
                    if (page) out.push({ text: `Feature · ${page}`, style: s.label, before: 2 * u });
                });
                return;
            case "qa":
                if (block.title) out.push({ text: block.title, style: s.label, before: 22 * u, keep: true });
                block.items.forEach((item, i) => {
                    out.push({ text: item.question, style: s.question, before: i === 0 ? 4 * u : 16 * u, keep: true });
                    out.push({ text: item.answer, style: s.answer, before: 2 * u });
                });
                return;
        }
    });
    if (article.links.length) {
        out.push({ text: "More", style: s.label, before: 22 * u, keep: true, rule: INK });
        out.push({ text: article.links.map((link) => link.label).join(" · "), style: s.meta, before: 2 * u });
    }
    return out;
}

interface Line {
    text: string;
    style: Style;
    x: number;
    y: number;
    rule?: { x: number; y: number; w: number; color: string };
}

/** Lay paragraphs into the columns; null if they don't all fit */
function flow(ctx: Ctx, paras: Para[], columns: Rect[]): Line[] | null {
    const lines: Line[] = [];
    let column = 0;
    let y = columns[0]?.y ?? 0;
    const setFont = (style: Style) => {
        font(ctx, style.size, style.family, style.weight, style.italic ? "italic" : "normal");
        spacing(ctx, style.tracking ?? 0);
    };
    for (let p = 0; p < paras.length; p++) {
        const para = paras[p];
        const rect = () => columns[column];
        if (!rect()) return null;
        setFont(para.style);
        const text = para.style.upper ? para.text.toUpperCase() : para.text;
        const wrapped = wrap(ctx, text, rect().w - (para.indent ?? 0));
        const ruleGap = para.rule ? para.style.lineHeight * 0.35 : 0;
        let before = y === rect().y ? 0 : para.before + ruleGap;
        // Keep a heading with the first line of what follows
        const needed = before + para.style.lineHeight * (para.keep ? 1 : 0) + (para.keep ? (paras[p + 1]?.style.lineHeight ?? 0) : para.style.lineHeight);
        if (y + needed > rect().y + rect().h && y !== rect().y) {
            column++;
            if (!columns[column]) return null;
            y = columns[column].y;
            before = 0;
        }
        y += before;
        if (para.rule) lines.push({ text: "", style: para.style, x: rect().x, y, rule: { x: rect().x, y: y - ruleGap * 0.6, w: rect().w, color: para.rule } });
        for (let i = 0; i < wrapped.length; i++) {
            if (y + para.style.lineHeight > rect().y + rect().h) {
                column++;
                if (!columns[column]) return null;
                y = columns[column].y;
            }
            lines.push({ text: wrapped[i], style: para.style, x: rect().x + (i === 0 ? (para.indent ?? 0) : 0), y });
            y += para.style.lineHeight;
        }
    }
    return lines;
}

function drawLines(ctx: Ctx, lines: Line[]): void {
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    for (const line of lines) {
        if (line.rule) {
            ctx.fillStyle = line.rule.color;
            ctx.fillRect(line.rule.x, line.rule.y, line.rule.w, Math.max(1, line.style.size * 0.08));
            continue;
        }
        font(ctx, line.style.size, line.style.family, line.style.weight, line.style.italic ? "italic" : "normal");
        spacing(ctx, line.style.tracking ?? 0);
        ctx.fillStyle = line.style.color;
        ctx.fillText(line.text, line.x, line.y + line.style.size * 0.95);
    }
    spacing(ctx, 0);
}

/**
 * Flow paragraphs into columns at the largest type size that fits (short pieces set bigger,
 * long ones shrink a step at a time), then even the columns out so the text fills the spread
 * in balanced columns instead of running down one side
 */
function setText(ctx: Ctx, article: MagazineArticle, columns: Rect[], unit: number, options: SetOptions): void {
    const scales = [1.8, 1.6, 1.4, 1.25, 1.12, 1, 0.9, 0.81, 0.73, 0.66, 0.59].filter((k) => k <= (options.maxScale ?? 1.4));
    for (const k of scales) {
        const paras = paragraphsOf(article, styles(k, unit), unit * k, options);
        if (!flow(ctx, paras, columns)) continue;
        let lo = 0;
        let hi = Math.max(...columns.map((column) => column.h));
        for (let i = 0; i < 10; i++) {
            const mid = (lo + hi) / 2;
            if (flow(ctx, paras, columns.map((column) => ({ ...column, h: Math.min(column.h, mid) })))) hi = mid;
            else lo = mid;
        }
        const lines = flow(ctx, paras, columns.map((column) => ({ ...column, h: Math.min(column.h, hi + 1) })));
        drawLines(ctx, lines ?? (flow(ctx, paras, columns) as Line[]));
        return;
    }
    // Still too long: set what fits
    const k = scales[scales.length - 1];
    const paras = paragraphsOf(article, styles(k, unit), unit * k, options);
    for (let n = paras.length - 1; n > 0; n--) {
        const lines = flow(ctx, paras.slice(0, n), columns);
        if (lines) {
            drawLines(ctx, lines);
            return;
        }
    }
}

/** The share of an article's blocks a spread carries when it runs over several (the words split about evenly; links go last) */
function articlePart(article: MagazineArticle, part: number, parts: number): MagazineArticle {
    const weight = (block: MagazineBlock): number => {
        if (block.type === "paragraphs") return block.paragraphs.join(" ").length;
        if (block.type === "facts") return block.facts.reduce((sum, fact) => sum + fact.label.length + fact.value.length + 30, 0);
        if (block.type === "list") return block.items.reduce((sum, item) => sum + item.text.length + (item.meta?.length ?? 0) + 30, 40);
        if (block.type === "members") return block.members.reduce((sum, member) => sum + member.name.length + member.standing.length + member.summary.length + 80, 40);
        return block.items.reduce((sum, item) => sum + item.question.length + item.answer.length + 30, 0);
    };
    const total = article.blocks.reduce((sum, block) => sum + weight(block), 0);
    const groups: MagazineBlock[][] = Array.from({ length: parts }, () => []);
    let running = 0;
    for (const block of article.blocks) {
        // A block goes on the spread where its middle falls
        const middle = running + weight(block) / 2;
        const index = Math.min(parts - 1, Math.floor((middle / Math.max(1, total)) * parts));
        groups[index].push(block);
        running += weight(block);
    }
    return { ...article, blocks: groups[part] ?? [], links: part === parts - 1 ? article.links : [] };
}

// ── Page furniture ─────────────────────────────────────────────────────────────

function folio(ctx: Ctx, fmt: PageFormat, pageNumber: number, left: boolean, section: string): void {
    const u = fmt.pageW / 1024;
    const y = fmt.pageH - 46 * u;
    font(ctx, 13 * u, bodyFamily(), 700);
    spacing(ctx, 2 * u);
    ctx.fillStyle = GREY;
    ctx.textBaseline = "alphabetic";
    if (left) {
        ctx.textAlign = "left";
        ctx.fillText(`${pageNumber}   LOAF MAGAZINE · ${section.toUpperCase()}`, 70 * u, y);
    } else {
        ctx.textAlign = "right";
        ctx.fillText(`LOAF MAGAZINE · ${section.toUpperCase()}   ${pageNumber}`, fmt.pageW * 2 - 70 * u, y);
    }
    ctx.textAlign = "left";
    spacing(ctx, 0);
}

function kickerHeadline(ctx: Ctx, article: MagazineArticle, x: number, y: number, w: number, unit: number, color = INK, size = 150): number {
    font(ctx, 15 * unit, bodyFamily(), 700);
    spacing(ctx, 3 * unit);
    ctx.fillStyle = color === INK ? GREEN : "#d9e4d2";
    ctx.textAlign = "left";
    ctx.fillText(article.kicker.toUpperCase(), x, y);
    spacing(ctx, 0);
    const family = displayFamily();
    const words = article.headline.toUpperCase();
    // One line if it fits large enough, else two
    let s = fit(ctx, words, w, size * unit, family);
    let lines = [words];
    if (s < size * unit * 0.62) {
        font(ctx, size * unit * 0.75, family);
        lines = wrap(ctx, words, w);
        s = Math.min(...lines.map((line) => fit(ctx, line, w, size * unit * 0.75, family)));
    }
    font(ctx, s, family);
    ctx.fillStyle = color;
    let cy = y + 12 * unit;
    for (const line of lines) {
        cy += s * 0.92;
        ctx.fillText(line, x - s * 0.02, cy);
    }
    return cy;
}

function dek(ctx: Ctx, text: string | null, x: number, y: number, w: number, unit: number, color = INK): number {
    if (!text) return y;
    font(ctx, 30 * unit, SERIF, 400, "italic");
    ctx.fillStyle = color;
    let cy = y;
    for (const line of wrap(ctx, text, w)) {
        cy += 39 * unit;
        ctx.fillText(line, x, cy);
    }
    return cy;
}

// ── Pages ──────────────────────────────────────────────────────────────────────

function basePaper(ctx: Ctx, fmt: PageFormat, pages: 1 | 2): void {
    const sheet = paperSheet(fmt.pageW, fmt.pageH, COATED);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, fmt.pageW * pages, fmt.pageH);
    ctx.drawImage(sheet, 0, 0);
    if (pages === 2) ctx.drawImage(sheet, fmt.pageW, 0);
}

/** The cover, on a canvas one page wide (the stack reads it as the right half of a spread) */
export function drawMagazineCover(issue: MagazineIssue, fmt: PageFormat, pictures: MagazineImages): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(fmt.pageW, fmt.height);
    const { pageW, pageH } = fmt;
    const u = pageW / 1024;
    basePaper(ctx, fmt, 1);
    const cover = issue.articles.find((entry) => entry.kind === "cover");
    const photo = cover?.image ? pictures.get(cover.image.src) : undefined;
    ctx.fillStyle = "#1b1d1b";
    ctx.fillRect(0, 0, pageW, pageH);
    if (photo) drawFill(ctx, photo, 0, 0, pageW, pageH, 0.3);
    // Shade for the type: the masthead at the top, the cover lines at the bottom
    const topShade = ctx.createLinearGradient(0, 0, 0, pageH * 0.32);
    topShade.addColorStop(0, "rgba(0,0,0,0.55)");
    topShade.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, pageW, pageH * 0.32);
    const bottomShade = ctx.createLinearGradient(0, pageH * 0.5, 0, pageH);
    bottomShade.addColorStop(0, "rgba(0,0,0,0)");
    bottomShade.addColorStop(1, "rgba(0,0,0,0.78)");
    ctx.fillStyle = bottomShade;
    ctx.fillRect(0, pageH * 0.5, pageW, pageH * 0.5);

    // Masthead
    const family = displayFamily();
    const size = fit(ctx, issue.masthead, pageW * 0.86, 520 * u, family);
    font(ctx, size, family);
    ctx.textAlign = "center";
    ctx.fillStyle = "#faf9f6";
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 18 * u;
    ctx.fillText(issue.masthead, pageW / 2, 70 * u + size * 0.82);
    ctx.shadowColor = "transparent";
    // Issue line
    font(ctx, 17 * u, bodyFamily(), 700);
    spacing(ctx, 4 * u);
    ctx.fillStyle = "#faf9f6";
    const line = [issue.title, cover?.kicker].filter(Boolean).join("  ·  ").toUpperCase();
    ctx.fillText(line, pageW / 2, 70 * u + size * 0.82 + 40 * u);
    spacing(ctx, 0);
    // A red band with the collective's name
    ctx.textAlign = "left";
    const x = 64 * u;
    let y = pageH * 0.66;
    if (cover) {
        font(ctx, 15 * u, bodyFamily(), 700);
        spacing(ctx, 3 * u);
        const tag = "THE CREW ISSUE";
        const tw = ctx.measureText(tag).width;
        ctx.fillStyle = RED;
        ctx.fillRect(x - 10 * u, y - 24 * u, tw + 20 * u, 34 * u);
        ctx.fillStyle = "#faf9f6";
        ctx.fillText(tag, x, y);
        spacing(ctx, 0);
        y += 20 * u;
        const hs = fit(ctx, cover.headline.toUpperCase(), pageW * 0.84, 150 * u, family);
        font(ctx, hs, family);
        ctx.fillText(cover.headline.toUpperCase(), x - 4 * u, y + hs * 0.88);
        y += hs * 0.95;
    }
    // Cover lines: the issue's own articles
    const lines = issue.articles.filter((entry) => entry.kind !== "cover" && entry.kind !== "faq").slice(0, 5);
    for (const entry of lines) {
        font(ctx, 38 * u, family);
        ctx.fillStyle = "#faf9f6";
        ctx.fillText(entry.headline.toUpperCase(), x, y + 40 * u);
        const w = ctx.measureText(entry.headline.toUpperCase()).width;
        font(ctx, 14 * u, bodyFamily(), 700);
        spacing(ctx, 2 * u);
        ctx.fillStyle = "#c9d6c2";
        const page = articlePage(issue, entry.slug);
        ctx.fillText(page ? `PAGE ${page}` : entry.kicker.toUpperCase(), x + w + 14 * u, y + 38 * u);
        spacing(ctx, 0);
        y += 46 * u;
    }
    // The cover's edge: a fine white trim the photo stops short of at the spine
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillRect(0, 0, 3 * u, pageH);
    drawEdgeStrip(ctx, { ...fmt, width: pageW }, COATED, 9);
    return canvas;
}

/** Wrapped text at the largest size ≤ `size` (down to 60% of it) whose lines fit `maxLines`; returns where it ends */
function block(ctx: Ctx, text: string, x: number, y: number, w: number, maxH: number, size: number, family: string, color: string, weight: number | string = 400, style = "normal"): number {
    let s = size;
    let lines: string[] = [];
    for (let i = 0; i < 8; i++) {
        font(ctx, s, family, weight, style);
        lines = wrap(ctx, text, w);
        if (lines.length * s * 1.36 <= maxH) break;
        s *= 0.93;
    }
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    let cy = y;
    for (const line of lines) {
        if (cy + s * 1.36 > y + maxH + 1) break;
        ctx.fillText(line, x, cy + s * 1.02);
        cy += s * 1.36;
    }
    return cy;
}

/** A label in the body family, upper case and tracked */
function label(ctx: Ctx, text: string, x: number, y: number, w: number, size: number, color: string): number {
    font(ctx, size, bodyFamily(), 700);
    spacing(ctx, size * 0.18);
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.fillText(text.toUpperCase(), x, y + size, w);
    spacing(ctx, 0);
    return y + size * 1.6;
}

/** One member's card: the portrait (once it's in) beside the type */
function drawMember(ctx: Ctx, member: MagazineMember, box: Rect, unit: number, pictures: MagazineImages, page: number | null): void {
    const u = unit;
    let tx = box.x;
    let tw = box.w;
    const portrait = member.portrait ? pictures.get(member.portrait.src) : undefined;
    if (member.portrait) {
        const pw = Math.min(box.w * 0.38, box.h * 0.8);
        const ph = pw * 1.25;
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.22)";
        ctx.shadowBlur = 14 * u;
        ctx.shadowOffsetY = 5 * u;
        ctx.fillStyle = "#1b1d1b";
        ctx.fillRect(box.x, box.y, pw, ph);
        ctx.restore();
        if (portrait) drawFill(ctx, portrait, box.x, box.y, pw, ph, 0.25);
        tx = box.x + pw + 34 * u;
        tw = box.w - pw - 34 * u;
    }
    let y = label(ctx, member.standing, tx, box.y, tw, 15 * u, GREEN);
    const family = displayFamily();
    const size = fit(ctx, member.name.toUpperCase(), tw, 112 * u, family);
    font(ctx, size, family);
    ctx.fillStyle = INK;
    ctx.textAlign = "left";
    ctx.fillText(member.name.toUpperCase(), tx - size * 0.02, y + size * 0.86);
    y += size * 0.98;
    y = label(ctx, member.roles.join(" · "), tx, y + 4 * u, tw, 15 * u, GREY);
    if (member.from) {
        font(ctx, 20 * u, SERIF, 400, "italic");
        ctx.fillStyle = GREY;
        ctx.fillText(member.from, tx, y + 18 * u, tw);
        y += 34 * u;
    }
    ctx.fillStyle = INK;
    ctx.fillRect(tx, y + 8 * u, Math.min(tw, 120 * u), 3 * u);
    const pointerH = page ? 44 * u : 0;
    y = block(ctx, member.summary, tx, y + 26 * u, tw, box.y + box.h - y - 26 * u - pointerH, 30 * u, SERIF, INK);
    if (page) label(ctx, `Read the feature · page ${page}  →`, tx, y + 12 * u, tw, 15 * u, RED);
}

/**
 * The Crew: the Dungeon art across the top of both pages with the headline and standfirst
 * over it, a card per member below (one a page for two, stacked for more) and the collective's
 * facts along the foot of the spread
 */
function drawCrew(ctx: Ctx, article: MagazineArticle, fmt: PageFormat, pictures: MagazineImages, pageOf: (slug: string) => number | null): void {
    const { pageW, pageH } = fmt;
    const u = pageW / 1024;
    const margin = 70 * u;
    const band = pageH * 0.44;
    // The picture, shaded at its foot for the type
    ctx.fillStyle = "#1b1d1b";
    ctx.fillRect(0, 0, pageW * 2, band);
    const photo = article.image ? pictures.get(article.image.src) : undefined;
    if (photo) drawFill(ctx, photo, 0, 0, pageW * 2, band, 0.42);
    const shade = ctx.createLinearGradient(0, band * 0.4, 0, band);
    shade.addColorStop(0, "rgba(0,0,0,0)");
    shade.addColorStop(1, "rgba(0,0,0,0.8)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, band * 0.4, pageW * 2, band * 0.6);
    kickerHeadline(ctx, article, margin, band - 230 * u, pageW - margin * 2, u, "#faf9f6", 180);
    if (article.dek) {
        font(ctx, 30 * u, SERIF, 400, "italic");
        const lines = wrap(ctx, article.dek, pageW - margin * 2);
        ctx.fillStyle = "#faf9f6";
        ctx.textAlign = "left";
        lines.forEach((line, i) => ctx.fillText(line, pageW + margin, band - 48 * u - (lines.length - 1 - i) * 40 * u));
    }

    // The facts along the foot: label over value, spread across both pages
    const facts = article.blocks.flatMap((entry) => (entry.type === "facts" ? entry.facts : []));
    const footH = facts.length ? 118 * u : 0;
    const footY = pageH - 90 * u - footH;
    if (facts.length) {
        const perPage = Math.ceil(facts.length / 2);
        facts.forEach((fact, i) => {
            const pageX = i < perPage ? 0 : pageW;
            const slot = (pageW - margin * 2) / perPage;
            const x = pageX + margin + (i % perPage) * slot;
            ctx.fillStyle = INK;
            ctx.fillRect(x, footY, slot - 24 * u, 3 * u);
            label(ctx, fact.label, x, footY + 16 * u, slot - 24 * u, 14 * u, GREEN);
            font(ctx, 46 * u, displayFamily());
            ctx.fillStyle = INK;
            ctx.textAlign = "left";
            ctx.fillText(fact.value.toUpperCase(), x, footY + 16 * u + 22 * u + 44 * u, slot - 24 * u);
        });
    }

    // The members, a card each
    const members = article.blocks.flatMap((entry) => (entry.type === "members" ? entry.members : []));
    if (members.length === 0) return;
    const perPage = Math.ceil(members.length / 2);
    const y0 = band + 64 * u;
    const y1 = footY - 48 * u;
    const cardH = (y1 - y0 - (perPage - 1) * 40 * u) / perPage;
    members.forEach((member, i) => {
        const pageX = i < perPage ? 0 : pageW;
        const row = i % perPage;
        drawMember(ctx, member, { x: pageX + margin, y: y0 + row * (cardH + 40 * u), w: pageW - margin * 2, h: cardH }, u, pictures, pageOf(member.article));
    });
}

/** One article's spread (two pages) */
export function drawMagazineSpread(issue: MagazineIssue, spread: number, fmt: PageFormat, pictures: MagazineImages): HTMLCanvasElement | null {
    const whole = articleFor(issue, spread);
    if (!whole) return null;
    const { part, parts } = issue.spreads[spread];
    const article = parts > 1 ? articlePart(whole, part, parts) : whole;
    const [canvas, ctx] = makeCanvas(fmt.width, fmt.height);
    const { pageW, pageH } = fmt;
    const u = pageW / 1024;
    basePaper(ctx, fmt, 2);
    const margin = 70 * u;
    const gap = 36 * u;
    const top = 90 * u;
    const bottom = pageH - 90 * u;
    const colW = (pageW - margin * 2 - gap) / 2;
    const columnsOf = (pageX: number, y0: number, y1: number): Rect[] => [
        { x: pageX + margin, y: y0, w: colW, h: y1 - y0 },
        { x: pageX + margin + colW + gap, y: y0, w: colW, h: y1 - y0 },
    ];
    const photo = article.image ? pictures.get(article.image.src) : undefined;
    const landscape = article.image ? article.image.width / article.image.height > 1.2 : false;
    const section = article.kicker;
    const pageOf = (slug: string) => articlePage(issue, slug);

    if (part > 0) {
        // A long article runs on: a running head, then four columns across the spread
        font(ctx, 15 * u, bodyFamily(), 700);
        spacing(ctx, 3 * u);
        ctx.fillStyle = GREEN;
        ctx.textAlign = "left";
        ctx.fillText(`${whole.kicker.toUpperCase()} · CONTINUED`, margin, top);
        spacing(ctx, 0);
        const size = fit(ctx, whole.headline.toUpperCase(), pageW - margin * 2, 64 * u, displayFamily());
        font(ctx, size, displayFamily());
        ctx.fillStyle = INK;
        ctx.fillText(whole.headline.toUpperCase(), margin, top + 14 * u + size * 0.9);
        const y = top + 40 * u + size;
        setText(ctx, article, [...columnsOf(0, y, bottom), ...columnsOf(pageW, top, bottom)], u, { quote: false, names: "list", maxScale: 1.8, pageOf });
        folio(ctx, fmt, spread * 2, true, section);
        folio(ctx, fmt, spread * 2 + 1, false, section);
    } else if (article.kind === "crew") {
        drawCrew(ctx, article, fmt, pictures, pageOf);
        folio(ctx, fmt, spread * 2, true, section);
        folio(ctx, fmt, spread * 2 + 1, false, section);
    } else if (article.image && !landscape) {
        // Opener: the photo full bleed on the left page, the headline over it
        ctx.fillStyle = "#1b1d1b";
        ctx.fillRect(0, 0, pageW, pageH);
        if (photo) drawFill(ctx, photo, 0, 0, pageW, pageH, 0.3);
        const shade = ctx.createLinearGradient(0, pageH * 0.45, 0, pageH);
        shade.addColorStop(0, "rgba(0,0,0,0)");
        shade.addColorStop(1, "rgba(0,0,0,0.82)");
        ctx.fillStyle = shade;
        ctx.fillRect(0, pageH * 0.45, pageW, pageH * 0.55);
        kickerHeadline(ctx, article, margin, pageH * 0.74, pageW - margin * 2, u, "#faf9f6", 170);
        // Facing page: the standfirst across, then two columns
        const y = dek(ctx, article.dek, pageW + margin, top, pageW - margin * 2, u);
        ctx.fillStyle = INK;
        ctx.fillRect(pageW + margin, y + 22 * u, pageW - margin * 2, 2 * u);
        setText(ctx, article, columnsOf(pageW, y + 46 * u, bottom), u, { quote: true, names: "list", maxScale: 1.25, pageOf });
        folio(ctx, fmt, spread * 2 + 1, false, section);
    } else if (article.image && landscape) {
        // The picture across the top of both pages, the headline and text below
        const h = pageH * 0.5;
        ctx.fillStyle = "#1b1d1b";
        ctx.fillRect(0, 0, pageW * 2, h);
        if (photo) drawFill(ctx, photo, 0, 0, pageW * 2, h, 0.45);
        const end = kickerHeadline(ctx, article, margin, h + 70 * u, pageW - margin * 2, u, INK, 120);
        dek(ctx, article.dek, margin, end + 10 * u, pageW - margin * 2, u);
        setText(ctx, article, columnsOf(pageW, h + 50 * u, bottom), u, { quote: false, names: "list", pageOf });
        folio(ctx, fmt, spread * 2, true, section);
        folio(ctx, fmt, spread * 2 + 1, false, section);
    } else if (article.kind === "discography") {
        // The covers on the left page, the lists on the right
        const end = kickerHeadline(ctx, article, margin, top, pageW - margin * 2, u, INK, 150);
        const covers = article.blocks.flatMap((block) => (block.type === "list" ? block.items : [])).filter((item) => albumCover(item.href));
        const cols = 3;
        const cell = (pageW - margin * 2 - gap * (cols - 1)) / cols;
        covers.slice(0, 9).forEach((item, i) => {
            const cx = margin + (i % cols) * (cell + gap);
            const cy = end + 50 * u + Math.floor(i / cols) * (cell + 74 * u);
            const src = albumCover(item.href) as string;
            const image = pictures.get(src);
            ctx.save();
            ctx.shadowColor = "rgba(0,0,0,0.25)";
            ctx.shadowBlur = 12 * u;
            ctx.shadowOffsetY = 4 * u;
            ctx.fillStyle = "#222";
            ctx.fillRect(cx, cy, cell, cell);
            ctx.restore();
            if (image) drawFill(ctx, image, cx, cy, cell, cell, 0.5);
            font(ctx, 26 * u, displayFamily());
            ctx.fillStyle = INK;
            ctx.fillText(item.text.toUpperCase(), cx, cy + cell + 30 * u, cell);
            font(ctx, 12.5 * u, bodyFamily(), 400);
            ctx.fillStyle = GREY;
            ctx.fillText((item.meta ?? "").split(" · ").slice(0, 2).join(" · "), cx, cy + cell + 52 * u, cell);
        });
        setText(ctx, article, columnsOf(pageW, top, bottom), u, { quote: false, names: "list", pageOf });
        folio(ctx, fmt, spread * 2, true, section);
        folio(ctx, fmt, spread * 2 + 1, false, section);
    } else {
        // Type only: the headline at the top of the left page, the text from below it across both pages
        const end = kickerHeadline(ctx, article, margin, top, pageW - margin * 2, u, INK, 170);
        const y = dek(ctx, article.dek, margin, end + 10 * u, pageW - margin * 2, u);
        const names = article.kind === "collaborators" || article.kind === "screen" ? "big" : "list";
        setText(ctx, article, [...columnsOf(0, y + 50 * u, bottom), ...columnsOf(pageW, top, bottom)], u, { quote: false, names, maxScale: 1.8, pageOf });
        folio(ctx, fmt, spread * 2, true, section);
        folio(ctx, fmt, spread * 2 + 1, false, section);
    }

    drawGutter(ctx, fmt, 0.75);
    drawEdgeStrip(ctx, fmt, COATED, 9);
    return canvas;
}
