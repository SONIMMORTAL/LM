import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { MagazineArticle as Article, MagazineBlock, MagazineLink, MagazineListItem, MagazineMember } from "@/lib/room/magazine";
import { pullQuote } from "../textures/magazine-text";

/**
 * One Loaf Magazine article as a magazine page in the DOM: the reader's page (MagazineReader).
 * Real, selectable text with real links, set like the printed pages: display headline, serif
 * standfirst and body in columns, a pull quote lifted from the article's own paragraphs (shown
 * large, never attributed; screen readers skip it, the sentence is already in the text), the
 * facts as a credits table, lists with their links. The Crew's members are cards: their solo
 * portrait once it's in, name, standing, roles, summary, a button that turns the reader to
 * their feature and a real link to their page. A pointer to another article in the issue (the
 * contents, a crewmate among the collaborators) is a button that turns to it, with its page.
 */

const LINK = "underline decoration-[#141714]/30 underline-offset-4 hover:decoration-[#a8231c] hover:text-[#a8231c]";
const TURN =
    "cursor-pointer text-left underline decoration-[#141714]/30 underline-offset-4 hover:decoration-[#a8231c] hover:text-[#a8231c] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]";

/** Turning to another article of the issue, and the page it starts on */
export interface IssueNavigation {
    openArticle: (slug: string) => void;
    pageOf: (slug: string) => number | null;
}

function ItemLink({ item, nav }: { item: MagazineListItem; nav?: IssueNavigation }) {
    if (!item.href && item.article && nav)
        return (
            <button type="button" className={TURN} onClick={() => nav.openArticle(item.article as string)}>
                {item.text}
            </button>
        );
    if (!item.href) return <>{item.text}</>;
    if (item.external)
        return (
            <a href={item.href} target="_blank" rel="noopener noreferrer" className={LINK}>
                {item.text}
            </a>
        );
    return (
        <Link href={item.href} className={LINK}>
            {item.text}
        </Link>
    );
}

function LinkRow({ links }: { links: MagazineLink[] }) {
    if (links.length === 0) return null;
    return (
        <ul className="mt-8 flex flex-wrap gap-x-5 gap-y-2 border-t-2 border-[#141714] pt-3">
            {links.map((link) => (
                <li key={link.href}>
                    {link.external ? (
                        <a
                            href={link.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] hover:text-[#a8231c]"
                        >
                            {link.label} <ArrowUpRight className="h-3 w-3" />
                        </a>
                    ) : (
                        <Link
                            href={link.href}
                            className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] hover:text-[#a8231c]"
                        >
                            {link.label} <ArrowUpRight className="h-3 w-3" />
                        </Link>
                    )}
                </li>
            ))}
        </ul>
    );
}

function MemberCard({ member, headingId, nav }: { member: MagazineMember; headingId: string; nav?: IssueNavigation }) {
    const page = nav?.pageOf(member.article) ?? null;
    return (
        <article aria-labelledby={headingId} className="flex h-full gap-4 border-t-2 border-[#141714] pt-4">
            {member.portrait && (
                <Image
                    src={member.portrait.src}
                    alt={member.portrait.alt}
                    width={member.portrait.width}
                    height={member.portrait.height}
                    sizes="(max-width: 768px) 32vw, 160px"
                    className="block aspect-[4/5] w-[32%] max-w-[160px] shrink-0 self-start object-cover"
                />
            )}
            <div className="min-w-0 flex-1">
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#365332]">{member.standing}</p>
                <h3 id={headingId} className="mt-1 font-display text-[clamp(2.2rem,5vw,3.2rem)] uppercase leading-[0.88] text-[#141714]">
                    {member.name}
                </h3>
                <ul aria-label={`${member.name}'s roles`} className="mt-2 flex flex-wrap gap-1.5">
                    {member.roles.map((role) => (
                        <li key={role} className="rounded-sm border border-[#141714]/25 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-[#141714]">
                            {role}
                        </li>
                    ))}
                </ul>
                {member.from && <p className="mt-2 font-serif text-[14px] italic text-[#5e655b]">{member.from}</p>}
                <p className="mt-2 font-serif text-[15.5px] leading-7 text-[#1d1f1c]">{member.summary}</p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                    {nav && (
                        <button
                            type="button"
                            onClick={() => nav.openArticle(member.article)}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[#141714] px-3.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-white hover:bg-[#a8231c] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]"
                        >
                            Read the feature{page ? ` · p. ${page}` : ""}
                        </button>
                    )}
                    <Link
                        href={member.href}
                        className="inline-flex min-h-9 items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#141714] hover:text-[#a8231c]"
                    >
                        {member.name}&apos;s page <ArrowUpRight className="h-3 w-3" />
                    </Link>
                </div>
            </div>
        </article>
    );
}

function Block({ block, first, nav }: { block: MagazineBlock; first: boolean; nav?: IssueNavigation }) {
    switch (block.type) {
        case "paragraphs":
            return (
                <div className="space-y-4 font-serif text-[16px] leading-[1.7] text-[#1d1f1c]">
                    {block.paragraphs.map((paragraph, i) => (
                        <p
                            key={paragraph}
                            className={
                                first && i === 0
                                    ? "first-letter:float-left first-letter:mr-2 first-letter:font-display first-letter:text-[4.2rem] first-letter:leading-[0.8] first-letter:text-[#a8231c]"
                                    : undefined
                            }
                        >
                            {paragraph}
                        </p>
                    ))}
                </div>
            );
        case "facts":
            return (
                <div className="break-inside-avoid">
                    {block.title && <h4 className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#365332]">{block.title}</h4>}
                    <dl className="mt-2 border-t-2 border-[#141714]">
                        {block.facts.map((fact) => (
                            <div key={fact.label} className="grid grid-cols-[7.5rem_1fr] gap-3 border-b border-[#141714]/15 py-2">
                                <dt className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#365332]">{fact.label}</dt>
                                <dd className="font-serif text-[15px] leading-6">{fact.value}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
            );
        case "list":
            return (
                <section className="break-inside-avoid">
                    <h4 className="border-t-2 border-[#141714] pt-2 font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#365332]">{block.title}</h4>
                    <ul className="mt-2 space-y-2">
                        {block.items.map((item) => {
                            const page = item.article ? nav?.pageOf(item.article) : null;
                            const meta = [item.meta, page ? `p. ${page}` : null].filter(Boolean).join(" · ");
                            return (
                                <li key={`${item.text}|${item.meta ?? ""}`} className="font-serif text-[15px] leading-6">
                                    <span className="font-bold">
                                        <ItemLink item={item} nav={nav} />
                                    </span>
                                    {meta && <span className="block font-sans text-[12px] leading-5 text-[#5e655b]">{meta}</span>}
                                </li>
                            );
                        })}
                    </ul>
                </section>
            );
        case "members":
            return (
                <section aria-label={block.title ?? "The members"}>
                    {block.title && <h4 className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#365332]">{block.title}</h4>}
                    <ul className="mt-2 grid gap-7 md:grid-cols-2">
                        {block.members.map((member) => (
                            <li key={member.slug}>
                                <MemberCard member={member} headingId={`mag-member-${member.slug}`} nav={nav} />
                            </li>
                        ))}
                    </ul>
                </section>
            );
        case "qa":
            return (
                <dl className="space-y-5">
                    {block.items.map((item) => (
                        <div key={item.question} className="break-inside-avoid">
                            <dt className="font-serif text-[17px] font-bold leading-6">{item.question}</dt>
                            <dd className="mt-1 font-serif text-[15px] leading-7 text-[#1d1f1c]">{item.answer}</dd>
                        </div>
                    ))}
                </dl>
            );
    }
}

export function MagazineArticle({ article, headingId, nav }: { article: Article; headingId: string; nav?: IssueNavigation }) {
    const quote = article.kind === "feature" || article.kind === "story" ? pullQuote(article) : null;
    const prose = article.blocks.filter((block) => block.type === "paragraphs");
    // The crew's cards run the full width, before the rest
    const members = article.blocks.filter((block) => block.type === "members");
    const rest = article.blocks.filter((block) => block.type !== "paragraphs" && block.type !== "members");
    const portrait = article.image ? article.image.height > article.image.width : false;
    const contentsBeside = article.kind === "cover";

    return (
        <article aria-labelledby={headingId} className="select-text">
            <div className={article.image && portrait ? "grid gap-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]" : ""}>
                {article.image && (
                    <figure className={portrait ? "m-0" : "m-0 mb-6"}>
                        <Image
                            src={article.image.src}
                            alt={article.image.alt}
                            width={article.image.width}
                            height={article.image.height}
                            sizes="(max-width: 768px) 92vw, 420px"
                            className={`block w-full object-cover ${portrait ? "max-h-[min(520px,55vh)]" : article.kind === "crew" ? "max-h-[min(260px,30vh)]" : "max-h-[320px]"}`}
                        />
                    </figure>
                )}
                <header>
                    <p className="font-mono text-[10px] font-bold uppercase tracking-[0.26em] text-[#365332]">{article.kicker}</p>
                    <h2 id={headingId} className="mt-2 font-display text-[clamp(2.8rem,7vw,5.2rem)] uppercase leading-[0.86] text-[#141714]">
                        {article.headline}
                    </h2>
                    {article.dek && <p className="mt-4 font-serif text-[17px] italic leading-7 text-[#2a2d28] sm:text-[19px] sm:leading-8">{article.dek}</p>}
                    {quote && (
                        <p aria-hidden="true" className="mt-6 border-y-2 border-[#a8231c] py-3 font-display text-[1.9rem] uppercase leading-[1] text-[#a8231c]">
                            {quote}
                        </p>
                    )}
                    {/* The cover's contents sit beside the photo, like cover lines */}
                    {contentsBeside &&
                        rest.map((block, i) => (
                            <div key={i} className="mt-6">
                                <Block block={block} first={false} nav={nav} />
                            </div>
                        ))}
                </header>
            </div>
            {prose.length > 0 && (
                <div className="mt-8 gap-10 md:columns-2">
                    {prose.map((block, i) => (
                        <Block key={i} block={block} first={i === 0} nav={nav} />
                    ))}
                </div>
            )}
            {members.map((block, i) => (
                <div key={i} className="mt-8">
                    <Block block={block} first={false} nav={nav} />
                </div>
            ))}
            {rest.length > 0 && !contentsBeside && (
                <div className="mt-8 grid gap-8 md:grid-cols-2">
                    {rest.map((block, i) => (
                        <Block key={i} block={block} first={false} nav={nav} />
                    ))}
                </div>
            )}
            <LinkRow links={article.links} />
        </article>
    );
}
