import Image from "next/image";
import Link from "next/link";
import {
    buildMagazine,
    type MagazineArticle,
    type MagazineBlock,
    type MagazineLink,
    type MagazineListItem,
    type MagazineMember,
} from "@/lib/room/magazine";
import { getTracks } from "@/lib/tracks-server";

/**
 * Loaf Magazine on the home page: the same issue the room's magazine and its reader show
 * (lib/room/magazine buildMagazine, with the catalogue's credits), printed as an ordinary
 * section of HomeOverview: headings, paragraphs, lists and links anyone can read, and so
 * search engines index the crew the visitors see. Nothing here is hidden and nothing is added:
 * every word comes from the site's own records (lib/crew, lib/discography, lib/video-tapes,
 * lib/loudest-loaf-tracklist), under the credit rules the magazine builder applies.
 *
 * The cover's contents and the crew's cards point to the articles below (#loaf-magazine-<slug>);
 * each member's card links their page too (/artists/<slug>).
 *
 * A server component: it fetches the catalogue itself (getTracks is cached), so the page's
 * own data flow doesn't change.
 */

const KICKER = "font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#365332]";
const LINK = "font-medium text-[#365332] underline underline-offset-4 hover:text-[#141714]";

/** Where an article of the issue is on this page */
const anchor = (slug: string) => `#loaf-magazine-${slug}`;

function Item({ item }: { item: MagazineListItem }) {
    const text = item.article && !item.href ? (
        <a href={anchor(item.article)} className={LINK}>
            {item.text}
        </a>
    ) : item.href ? (
        item.external ? (
            <a href={item.href} target="_blank" rel="noopener noreferrer" className={LINK}>
                {item.text}
            </a>
        ) : (
            <Link href={item.href} className={LINK}>
                {item.text}
            </Link>
        )
    ) : (
        <span className="font-medium text-[#141714]">{item.text}</span>
    );
    return (
        <li className="text-sm leading-6 text-[#3E443B]">
            {text}
            {item.meta && <span> · {item.meta}</span>}
        </li>
    );
}

function Member({ member }: { member: MagazineMember }) {
    return (
        <li className="flex gap-4 border-t border-[#141714]/15 pt-4">
            {member.portrait && (
                <div className="relative aspect-[4/5] w-24 shrink-0 overflow-hidden rounded-xl border-2 border-[#141714] bg-[#141714] sm:w-28">
                    <Image src={member.portrait.src} alt={member.portrait.alt} fill sizes="112px" className="object-cover" />
                </div>
            )}
            <div className="min-w-0">
                <p className={KICKER}>{member.standing}</p>
                <h4 className="mt-1 font-display text-2xl uppercase leading-none tracking-wide text-[#141714]">{member.name}</h4>
                <p className="mt-1 text-xs font-semibold uppercase tracking-[0.12em] text-[#3E443B]">{member.roles.join(" · ")}</p>
                {member.from && <p className="mt-1 text-xs text-[#61675E]">{member.from}</p>}
                <p className="mt-2 text-sm leading-6 text-[#3E443B]">{member.summary}</p>
                <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    <a href={anchor(member.article)} className={LINK}>
                        Read the feature
                    </a>
                    <Link href={member.href} className={LINK}>
                        {member.name}&apos;s page
                    </Link>
                </p>
            </div>
        </li>
    );
}

function Block({ block }: { block: MagazineBlock }) {
    switch (block.type) {
        case "paragraphs":
            return (
                <div className="space-y-3">
                    {block.paragraphs.map((paragraph) => (
                        <p key={paragraph} className="text-sm leading-7 text-[#3E443B]">
                            {paragraph}
                        </p>
                    ))}
                </div>
            );
        case "facts":
            return (
                <dl className="grid grid-cols-[minmax(0,8rem)_1fr] gap-x-4 gap-y-1.5 border-t border-[#141714]/15 pt-3 text-sm">
                    {block.facts.map((fact) => (
                        <div key={fact.label} className="contents">
                            <dt className={KICKER}>{fact.label}</dt>
                            <dd className="leading-6 text-[#141714]">{fact.value}</dd>
                        </div>
                    ))}
                </dl>
            );
        case "list":
            return (
                <div>
                    <h4 className={KICKER}>{block.title}</h4>
                    <ul className="mt-1.5 space-y-1">
                        {block.items.map((item) => (
                            <Item key={`${item.text}|${item.meta ?? ""}`} item={item} />
                        ))}
                    </ul>
                </div>
            );
        case "members":
            return (
                <ul aria-label={block.title ?? "The members"} className="grid gap-5 sm:grid-cols-2">
                    {block.members.map((member) => (
                        <Member key={member.slug} member={member} />
                    ))}
                </ul>
            );
        case "qa":
            return (
                <dl className="space-y-4">
                    {block.items.map((item) => (
                        <div key={item.question}>
                            <dt className="text-sm font-semibold text-[#141714]">{item.question}</dt>
                            <dd className="mt-1 text-sm leading-7 text-[#3E443B]">{item.answer}</dd>
                        </div>
                    ))}
                </dl>
            );
    }
}

function Links({ links }: { links: MagazineLink[] }) {
    if (links.length === 0) return null;
    return (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 border-t border-[#141714]/15 pt-3">
            {links.map((link) => (
                <li key={link.href}>
                    {link.external ? (
                        <a href={link.href} target="_blank" rel="noopener noreferrer" className={`${LINK} text-xs`}>
                            {link.label}
                        </a>
                    ) : (
                        <Link href={link.href} className={`${LINK} text-xs`}>
                            {link.label}
                        </Link>
                    )}
                </li>
            ))}
        </ul>
    );
}

function Article({ article, wide = false }: { article: MagazineArticle; wide?: boolean }) {
    const headingId = anchor(article.slug).slice(1);
    const crewPage = article.kind === "feature" ? article.links.find((link) => link.href.startsWith("/artists/")) : undefined;
    return (
        <article aria-labelledby={headingId} className={`rounded-2xl border-2 border-[#141714]/15 bg-white p-6 ${wide ? "sm:col-span-2" : ""}`}>
            <p className={KICKER}>{article.kicker}</p>
            <h3 id={headingId} className="mt-2 font-display text-3xl uppercase leading-none tracking-wide text-[#141714]">
                {crewPage ? (
                    <Link href={crewPage.href} className="hover:text-[#365332]">
                        {article.headline}
                    </Link>
                ) : (
                    article.headline
                )}
            </h3>
            {article.dek && <p className="mt-3 text-sm font-semibold leading-6 text-[#141714]">{article.dek}</p>}
            <div className={`mt-4 grid gap-5 ${wide ? "sm:grid-cols-2" : ""}`}>
                {article.blocks.map((block, i) =>
                    // The crew's cards take the article's whole width
                    block.type === "members" && wide ? (
                        <div key={i} className="sm:col-span-2">
                            <Block block={block} />
                        </div>
                    ) : (
                        <Block key={i} block={block} />
                    )
                )}
            </div>
            <div className="mt-5">
                <Links links={article.links} />
            </div>
        </article>
    );
}

export async function LoafMagazineSection() {
    const tracks = await getTracks().catch(() => []);
    const issue = buildMagazine({ tracks });
    const cover = issue.articles.find((entry) => entry.kind === "cover");
    const crew = issue.articles.find((entry) => entry.kind === "crew");
    const features = issue.articles.filter((entry) => entry.kind === "feature");
    const story = issue.articles.find((entry) => entry.kind === "story");
    const rest = issue.articles.filter((entry) => !["cover", "crew", "feature", "story"].includes(entry.kind));
    const contents = cover?.blocks.find((block) => block.type === "list");

    return (
        <section aria-labelledby="loaf-magazine" className="mt-12">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b-2 border-[#141714] pb-3">
                <div>
                    <p className={KICKER}>{[issue.title, cover?.kicker].filter(Boolean).join(" · ")}</p>
                    <h2 id="loaf-magazine" className="mt-2 font-display text-4xl uppercase tracking-wide text-[#141714] sm:text-5xl">
                        {issue.title}
                    </h2>
                </div>
                <Link href="/bio" className={`${LINK} text-sm`}>
                    The full bio
                </Link>
            </div>
            {cover && (
                <div className="mt-6 grid gap-6 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
                    {cover.image && (
                        <div className="relative aspect-[4/5] overflow-hidden rounded-2xl border-2 border-[#141714] bg-[#141714]">
                            <Image src={cover.image.src} alt={cover.image.alt} fill sizes="(max-width: 640px) 90vw, (max-width: 1024px) 40vw, 340px" className="object-cover" />
                        </div>
                    )}
                    <div>
                        <p className="font-display text-5xl uppercase leading-none text-[#141714]">{cover.headline}</p>
                        {cover.dek && <p className="mt-3 text-sm leading-7 text-[#3E443B]">{cover.dek}</p>}
                        {contents && (
                            <nav aria-label="In this issue" className="mt-5">
                                <Block block={contents} />
                            </nav>
                        )}
                        {story && (
                            <div className="mt-5 space-y-3">
                                <h3 id={anchor(story.slug).slice(1)} className="font-display text-2xl uppercase tracking-wide text-[#141714]">
                                    {story.headline}
                                </h3>
                                {story.dek && <p className="text-sm font-semibold leading-6 text-[#141714]">{story.dek}</p>}
                                {story.blocks.map((block, i) => (
                                    <Block key={i} block={block} />
                                ))}
                                <Links links={story.links} />
                            </div>
                        )}
                    </div>
                </div>
            )}
            <div className="mt-8 grid gap-6 sm:grid-cols-2">
                {crew && <Article article={crew} wide />}
                {features.map((article) => (
                    <Article key={article.slug} article={article} />
                ))}
                {rest.map((article) => (
                    <Article key={article.slug} article={article} wide={article.kind === "faq" || article.kind === "discography"} />
                ))}
            </div>
        </section>
    );
}
