/**
 * YouTube thumbnails the site knows about. Not every upload has the big frames: YouTube answers
 * maxresdefault (1280px) and sddefault (640px) with a 404 for these, while hqdefault (480px) is
 * there for every upload. Checked against img.youtube.com on 2026-12-03.
 *
 * Pure, no imports: the room's video shelf (lib/room/videos) and the site's YouTubeThumb share it.
 */
export const NO_MAXRES_THUMBNAIL: ReadonlySet<string> = new Set(["mWrKmLRaxrc", "X3wiczoP6-8", "DXCZP-RWPC4", "DPoGE-SszVw", "gPBLD0QRjoQ"]);

/** Whether the video is known to have only the small (hqdefault) thumbnail */
export function lacksLargeThumbnail(youtubeId: string): boolean {
    return NO_MAXRES_THUMBNAIL.has(youtubeId);
}
