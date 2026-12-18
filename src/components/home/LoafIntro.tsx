import { INTRO_BOOT } from "./intro-boot";

/**
 * The opening: the crew runs in carrying the LOAF letters, hoists them overhead and heads off
 * down the block in a cloud of dust. The room loads independently of playback. The boot script
 * only assigns the mobile film after both the room's device probe and the decoder approve it.
 */
export function LoafIntro() {
    return (
        <>
            <div id="loaf-intro" className="loaf-intro">
                {/* Desktop playback may set src before React hydrates. */}
                <video id="loaf-intro-film" className="loaf-intro__film" playsInline preload="none" disablePictureInPicture aria-hidden suppressHydrationWarning />
                {/* Desktop fallback for browsers that can animate an MP4 image. */}
                {/* eslint-disable-next-line @next/next/no-img-element -- an MP4 source, which next/image can't serve */}
                <img id="loaf-intro-image" className="loaf-intro__film loaf-intro__film--image" alt="" />
                <p className="sr-only">Loaf Records: the crew carrying the LOAF letters down the block</p>
                <button type="button" className="loaf-intro__skip">
                    Skip intro
                </button>
            </div>
            <script dangerouslySetInnerHTML={{ __html: INTRO_BOOT }} />
        </>
    );
}
