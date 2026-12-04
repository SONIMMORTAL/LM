import Image from "next/image";
import Link from "next/link";
import { albumBySlug } from "@/lib/discography";
import { VIDEO_TAPES } from "@/lib/video-tapes";
import { LoafMagazineSection } from "./LoafMagazineSection";

const KICKER = "font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[#365332]";
const LINK = "font-medium text-[#365332] underline underline-offset-4 hover:text-[#141714]";

interface Release {
    title: string;
    meta: string;
    cover: string;
    href: string;
}

/**
 * What the counter's new-release display holds, newest first: the two new albums, then the
 * mixtapes, which play as full tapes on /videos
 */
function newReleases(): Release[] {
    const albums = ["loudest-loaf", "god-is-good"].flatMap((slug) => {
        const album = albumBySlug(slug);
        if (!album) return [];
        return [{ title: album.name, meta: [album.artist, album.released?.slice(0, 4) ?? "New album"].join(" · "), cover: album.cover, href: `/music/${album.slug}` }];
    });
    const tapes = ["munchies", "darkside", "lord-knows"].flatMap((slug) => {
        const tape = VIDEO_TAPES.find((entry) => entry.slug === slug);
        if (!tape) return [];
        return [{ title: tape.name, meta: `${tape.artist} · Mixtape`, cover: tape.cover, href: `/videos?v=${tape.youtubeId}` }];
    });
    return [...albums, ...tapes];
}

const EXPLORE: ReadonlyArray<readonly [href: string, label: string]> = [
    ["/music", "Music"],
    ["/shop", "Shop"],
    ["/videos", "Videos"],
    ["/loaf-films", "Loaf Films"],
    ["/gallery", "Black book"],
    ["/bio", "Bio"],
];

/**
 * The home page under the room's stage: the same words for everyone, on every screen, so
 * visitors who scroll and search engines read the same thing. The label in a paragraph, the
 * new releases on the counter, the pages, and Loaf Magazine (the crew lives there). Nothing
 * here is hidden.
 */
export function HomeOverview() {
    const releases = newReleases();
    return (
        <section aria-labelledby="label-overview" className="relative z-10 tiger-camo-surface text-[#141714]">
            <div aria-hidden className="tiger-camo-strip h-1.5 w-full" />
            <div className="mx-auto max-w-5xl px-5 pb-32 pt-12">
                <p className={KICKER}>Independent · Brooklyn, NY</p>
                <h2 id="label-overview" className="mt-2 font-display text-4xl uppercase leading-none tracking-wide sm:text-5xl">
                    About Loaf Records
                </h2>
                <p className="mt-4 max-w-3xl text-sm leading-7 text-[#3E443B]">
                    Loaf Records is an independent hip-hop label from Brooklyn, home of Loaf Muzik, founded by Shadow The
                    Great and Oso Dope. In the room above, the crate holds the albums and tapes, the clothing rack the
                    merch, the TV the videos, the counter the new releases, and the table the black book and Loaf Magazine.
                </p>

                <nav aria-label="Explore Loaf Records" className="mt-6">
                    <ul className="flex flex-wrap gap-2">
                        {EXPLORE.map(([href, label]) => (
                            <li key={href}>
                                <Link
                                    href={href}
                                    className="flex h-11 items-center rounded-full border-2 border-[#141714] bg-white px-4 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#141714] transition-colors hover:bg-[#141714] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#365332]"
                                >
                                    {label}
                                </Link>
                            </li>
                        ))}
                    </ul>
                </nav>

                <section aria-labelledby="new-releases" className="mt-12">
                    <div className="flex flex-wrap items-end justify-between gap-4 border-b-2 border-[#141714] pb-3">
                        <div>
                            <p className={KICKER}>On the counter</p>
                            <h2 id="new-releases" className="mt-2 font-display text-3xl uppercase tracking-wide sm:text-4xl">
                                New releases
                            </h2>
                        </div>
                        <Link href="/music" className={`${LINK} text-sm`}>
                            All the music
                        </Link>
                    </div>
                    <ul className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                        {releases.map((release) => (
                            <li key={release.href}>
                                <Link href={release.href} className="group block rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#365332]">
                                    <span className="relative block aspect-square overflow-hidden rounded-xl border-2 border-[#141714] bg-[#141714] shadow-[0_10px_24px_rgba(20,23,20,0.18)]">
                                        <Image
                                            src={release.cover}
                                            alt=""
                                            fill
                                            sizes="(max-width: 640px) 45vw, (max-width: 1024px) 30vw, 190px"
                                            className="object-cover transition-transform duration-300 group-hover:scale-105"
                                        />
                                    </span>
                                    <span className="mt-2 block font-display text-xl uppercase leading-none tracking-wide group-hover:text-[#365332]">
                                        {release.title}
                                    </span>
                                    <span className="mt-1 block text-xs text-[#3E443B]">{release.meta}</span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                </section>

                <LoafMagazineSection />
            </div>
        </section>
    );
}
