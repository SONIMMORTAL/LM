"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
    Play,
    Pause,
    SkipBack,
    SkipForward,
    Volume2,
    Volume1,
    VolumeX,
    ChevronDown,
    Shuffle,
    List
} from "lucide-react";
import { cn } from "@/lib/utils";
import Image from "next/image";
import { claimAudio, onAudioClaim, setMasterVolume } from "@/lib/audio-bus";
import { onWelcomeRequest, takeWelcomeRequest } from "@/lib/welcome-track";
import {
    GLOBAL_PLAYER_STATE_EVENT,
    PAUSE_GLOBAL_PLAYER_EVENT,
    PLAY_MUSIC_EVENT,
    REQUEST_GLOBAL_PLAYER_STATE_EVENT,
    resolveTrackIndex,
    type GlobalPlayerStateDetail,
    type PlayMusicDetail,
} from "@/lib/player-events";

interface Track {
    id: string;
    title: string;
    artist: string;
    album: string | null;
    audio_url?: string;
    duration?: string;
}

// Album cover mapping — kept in sync with music page. The art is the pre-sized WebP copy under
// /room/img (scripts/room/static-images.mts), never the original: /LC1.jpg is 3456 px and
// 2.3 MB, and it was the 32 px pill's picture on every first visit. 256 px covers the pill, the
// open player and the list at 3x; 640 is the lock screen's artwork.
const getAlbumCover = (albumName: string | null | undefined, width: 256 | 640 = 256): string => {
    let name: string;
    switch (albumName) {
        case "God Is Good": name = "god-is-good-cover"; break;
        case "Loudest Loaf": name = "loudest-loaf-cover"; break;
        case "Lost City": name = "lc1"; break;
        case "More Life": name = "more-life-cover-hd"; break;
        case "Live From The Dungeon": name = "lftd"; break;
        case "The Commission":
        default: name = "the-commission";
    }
    return `/room/img/${name}-${width}.webp`;
};

// ─── localStorage helpers ───────────────────────────────────────────
const STORAGE_KEY = "loaf_player_state";

function savePlayerState(trackIndex: number, time: number, volume: number) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ trackIndex, time, volume }));
    } catch { /* quota errors are fine to swallow */ }
}

function loadPlayerState(): { trackIndex: number; time: number; volume: number } | null {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
}

// ─── Component ──────────────────────────────────────────────────────
export function MusicPlayer() {
    const [isExpanded, setIsExpanded] = useState(false);
    const [showTrackList, setShowTrackList] = useState(false);
    const [tracks, setTracks] = useState<Track[]>([]);
    const [currentTrackIndex, setCurrentTrackIndex] = useState(0);
    const [isPlaying, setIsPlaying] = useState(false);
    const [progress, setProgress] = useState(0);
    const [duration, setDuration] = useState(0);
    /*
     * The elapsed time used to be read straight off audioRef during render, so
     * it only refreshed when some other state happened to re-render the
     * player. The timeupdate handler already has the number — keep it.
     */
    const [currentTime, setCurrentTime] = useState(0);
    const [volume, setVolume] = useState(0.8);
    const [isMuted, setIsMuted] = useState(false);
    const [prevVolume, setPrevVolume] = useState(0.8);

    const audioRef = useRef<HTMLAudioElement | null>(null);
    const playerRef = useRef<HTMLDivElement>(null);
    const saveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    /** Consecutive tracks that failed to load, so we stop rather than loop. */
    const failureCountRef = useRef(0);
    /** The list as the event listeners see it, so they can resolve track ids without re-subscribing */
    const tracksRef = useRef<Track[]>([]);
    /** A playMusic that arrived before the list did, applied once it lands */
    const pendingPlayRef = useRef<PlayMusicDetail | null>(null);
    /** The last state sent, so a late listener can ask for it again */
    const stateRef = useRef<GlobalPlayerStateDetail | null>(null);

    const currentTrack = tracks[currentTrackIndex];

    // ── Stable callbacks (used by effects + MediaSession) ───────────
    const nextTrack = useCallback(() => {
        setCurrentTrackIndex((prev) => (prev + 1) % tracks.length);
        setIsPlaying(true);
    }, [tracks]);

    const prevTrackFn = useCallback(() => {
        // If more than 3 s in, restart; otherwise go to previous track
        if (audioRef.current && audioRef.current.currentTime > 3) {
            audioRef.current.currentTime = 0;
            return;
        }
        setCurrentTrackIndex((prev) => (prev - 1 + tracks.length) % tracks.length);
        setIsPlaying(true);
    }, [tracks]);

    const togglePlay = useCallback(() => {
        if (!audioRef.current) return;
        if (isPlaying) {
            audioRef.current.pause();
            setIsPlaying(false);
        } else {
            if (!audioRef.current.src && currentTrack?.audio_url) {
                audioRef.current.src = currentTrack.audio_url;
            }
            if (audioRef.current.src) {
                audioRef.current.volume = isMuted ? 0 : volume;
                audioRef.current.play().catch(() => {});
            }
            setIsPlaying(true);
        }
    }, [isPlaying, currentTrack, isMuted, volume]);

    const shufflePlay = useCallback(() => {
        if (tracks.length === 0) return;
        setCurrentTrackIndex(Math.floor(Math.random() * tracks.length));
        setIsPlaying(true);
    }, [tracks.length]);

    // ── Click-outside to minimise ───────────────────────────────────
    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (playerRef.current && !playerRef.current.contains(event.target as Node)) {
                if (isExpanded) { setIsExpanded(false); setShowTrackList(false); }
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, [isExpanded]);

    // NOTE: there used to be an "unlock audio on first interaction" effect here
    // that started playback on the first click anywhere on the page. It meant
    // that touching a turntable — or any nav link — silently started the last
    // restored track over the top of whatever else was playing. Audio now only
    // ever starts from a deliberate press of a transport control.

    // ── Publish the level so the decks track this slider ────────────
    useEffect(() => {
        setMasterVolume(isMuted ? 0 : volume);
    }, [volume, isMuted]);

    // ── Yield to the decks / video embeds ───────────────────────────
    useEffect(() => {
        return onAudioClaim("player", () => {
            const audio = audioRef.current;
            if (audio && !audio.paused) audio.pause();
            setIsPlaying(false);
        });
    }, []);

    // ── Sync state → music page via CustomEvent ─────────────────────
    useEffect(() => {
        if (typeof window !== "undefined") {
            const detail: GlobalPlayerStateDetail = {
                isPlaying,
                currentTrackIndex,
                trackId: currentTrack?.id ?? null,
                title: currentTrack?.title ?? null,
                artist: currentTrack?.artist ?? null,
                album: currentTrack?.album ?? null,
            };
            stateRef.current = detail;
            window.dispatchEvent(new CustomEvent(GLOBAL_PLAYER_STATE_EVENT, { detail }));
        }
    }, [isPlaying, currentTrackIndex, currentTrack]);

    // ── Re-send the state to anything that mounted after the last change ──
    useEffect(() => {
        const handler = () => {
            if (stateRef.current) {
                window.dispatchEvent(new CustomEvent(GLOBAL_PLAYER_STATE_EVENT, { detail: stateRef.current }));
            }
        };
        window.addEventListener(REQUEST_GLOBAL_PLAYER_STATE_EVENT, handler);
        return () => window.removeEventListener(REQUEST_GLOBAL_PLAYER_STATE_EVENT, handler);
    }, []);

    // ── Listen for track-select from music page ─────────────────────
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent<PlayMusicDetail | undefined>).detail;
            if (tracksRef.current.length === 0) {
                // The list isn't here yet: play it as soon as it is
                if (detail && (typeof detail.trackId === "string" || typeof detail.trackIndex === "number")) {
                    pendingPlayRef.current = detail;
                }
                return;
            }
            const index = resolveTrackIndex(tracksRef.current, detail);
            if (index !== null) {
                // Just start it in the pill; the player only opens when someone taps it
                setCurrentTrackIndex(index);
                setIsPlaying(true);
            }
        };
        window.addEventListener(PLAY_MUSIC_EVENT, handler);
        return () => window.removeEventListener(PLAY_MUSIC_EVENT, handler);
    }, []);

    // ── Pause audio when a YouTube iframe starts playing ────────────
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            // YouTube iframes post messages with info about player state
            // State 1 = playing
            try {
                if (typeof event.data === "string") {
                    const data = JSON.parse(event.data);
                    if (data?.event === "infoDelivery" && data?.info?.playerState === 1) {
                        // YouTube started playing — pause our audio
                        if (audioRef.current && !audioRef.current.paused) {
                            audioRef.current.pause();
                            setIsPlaying(false);
                        }
                    }
                }
            } catch { /* ignore non-JSON messages */ }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, []);

    // ── Also listen for custom pauseGlobalPlayer event ──────────────
    useEffect(() => {
        const handler = () => {
            if (audioRef.current && !audioRef.current.paused) {
                audioRef.current.pause();
                setIsPlaying(false);
            }
        };
        window.addEventListener(PAUSE_GLOBAL_PLAYER_EVENT, handler);
        return () => window.removeEventListener(PAUSE_GLOBAL_PLAYER_EVENT, handler);
    }, []);

    const toggleMuteFn = useCallback(() => {
        if (isMuted) {
            setVolume(prevVolume); setIsMuted(false);
            if (audioRef.current) audioRef.current.volume = prevVolume;
        } else {
            setPrevVolume(volume); setVolume(0); setIsMuted(true);
            if (audioRef.current) audioRef.current.volume = 0;
        }
    }, [isMuted, prevVolume, volume]);

    // ── Keyboard shortcuts ──────────────────────────────────────────
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            // Something closer to the keys (the 3D room's crate) already used this one
            if (e.defaultPrevented) return;
            // Skip if user is typing in an input
            const tag = (e.target as HTMLElement)?.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

            switch (e.code) {
                case "Space":
                    e.preventDefault();
                    togglePlay();
                    break;
                case "ArrowRight":
                    if (e.shiftKey) { nextTrack(); }
                    else if (audioRef.current) { audioRef.current.currentTime += 10; }
                    break;
                case "ArrowLeft":
                    if (e.shiftKey) { prevTrackFn(); }
                    else if (audioRef.current) { audioRef.current.currentTime -= 10; }
                    break;
                case "KeyM":
                    toggleMuteFn();
                    break;
            }
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [togglePlay, nextTrack, prevTrackFn, toggleMuteFn]);

    // ── Fetch tracks + restore saved position ───────────────────────
    useEffect(() => {
        let isMounted = true;

        async function fetchTracks(isMountedStatus: boolean) {
            try {
                const res = await fetch("/api/music");
                const data = await res.json();
                
                if (!isMountedStatus) return;

                if (data.tracks?.length > 0) {
                    setTracks(data.tracks);
                    tracksRef.current = data.tracks;

                    const pending = resolveTrackIndex(data.tracks, pendingPlayRef.current);
                    pendingPlayRef.current = null;
                    const saved = loadPlayerState();
                    if (pending !== null) {
                        setCurrentTrackIndex(pending);
                        setIsPlaying(true);
                        if (saved) setVolume(saved.volume ?? 0.8);
                    } else if (saved && saved.trackIndex < data.tracks.length) {
                        setCurrentTrackIndex(saved.trackIndex);
                        setVolume(saved.volume ?? 0.8);
                    } else {
                        const idx = data.tracks.findIndex((t: Track) => t.title === "Lost City");
                        if (idx >= 0) setCurrentTrackIndex(idx);
                    }
                }
            } catch (error) {
                console.error("Failed to fetch tracks:", error);
            }
        }
        
        fetchTracks(isMounted);
        return () => { isMounted = false; };
    }, []);

    // ── Periodically persist position to localStorage ───────────────
    useEffect(() => {
        saveTimerRef.current = setInterval(() => {
            if (audioRef.current && !audioRef.current.paused) {
                savePlayerState(currentTrackIndex, audioRef.current.currentTime, volume);
            }
        }, 5000);
        return () => { if (saveTimerRef.current) clearInterval(saveTimerRef.current); };
    }, [currentTrackIndex, volume]);

    // ── Update audio source when track changes ────────────────────────
    useEffect(() => {
        if (tracks.length === 0) return;
        const audio = audioRef.current;
        if (!audio) return;
        
        if (!currentTrack?.audio_url) {
            // If the selected track has no audio (e.g. it's a YouTube-driven track), 
            // ensure any currently playing audio is stopped.
            audio.pause();
            audio.src = "";
            return;
        }

        const currentSrc = audio.src;
        const newSrc = new URL(currentTrack.audio_url, window.location.origin).href;

        if (currentSrc !== newSrc) {
            audio.src = currentTrack.audio_url;
            if (isPlaying) audio.play().catch(() => {});
        } else if (isPlaying && audio.paused) {
            audio.play().catch(() => {});
        }
    }, [currentTrackIndex, tracks, isPlaying, currentTrack]);

    // ── Welcome track — the song that greets a first boot ───────────
    // Mobile browsers refuse unmuted autoplay until the visitor has touched the
    // page, so we try straight away and, if refused, start on their first tap
    // or key press. Unlike the old "unlock on first interaction" hack, this is
    // a one-shot armed only by an explicit request, and it stands down the
    // moment the visitor picks any other track, video or deck.
    const volumeRef = useRef(volume);
    const isMutedRef = useRef(isMuted);
    useEffect(() => {
        volumeRef.current = volume;
        isMutedRef.current = isMuted;
    }, [volume, isMuted]);

    useEffect(() => {
        if (tracks.length === 0) return;
        let disarm: (() => void) | null = null;

        const startWelcome = (title: string): (() => void) => {
            const audio = audioRef.current;
            const idx = (() => {
                const exact = tracks.findIndex((t) => t.title === title && t.audio_url);
                return exact >= 0 ? exact : tracks.findIndex((t) => t.album === title && t.audio_url);
            })();
            // Never talk over something the visitor already has playing.
            if (!audio || idx < 0 || !audio.paused) return () => {};

            const src = tracks[idx].audio_url as string;
            const expectedHref = new URL(src, window.location.origin).href;
            setCurrentTrackIndex(idx);
            audio.src = src;

            let done = false;
            let fadeFrame = 0;
            const gestureEvents = ["click", "touchend", "keydown"] as const;

            const fadeIn = () => {
                const startedAt = performance.now();
                const step = (now: number) => {
                    const t = Math.min(1, Math.max(0, (now - startedAt) / 2500));
                    const target = isMutedRef.current ? 0 : volumeRef.current;
                    audio.volume = target * t;
                    if (t < 1) fadeFrame = requestAnimationFrame(step);
                };
                audio.volume = 0;
                fadeFrame = requestAnimationFrame(step);
            };

            const attempt = () => {
                if (done) return;
                if (audio.src !== expectedHref) return stop(); // visitor moved on
                if (!audio.paused) return stop();
                fadeIn();
                audio.play().then(stop).catch(() => {
                    // Still blocked (e.g. the touch was a scroll, not a tap) — keep waiting.
                    cancelAnimationFrame(fadeFrame);
                    audio.volume = isMutedRef.current ? 0 : volumeRef.current;
                });
            };

            const onGesture = () => attempt();

            const stopListening = () => {
                gestureEvents.forEach((type) =>
                    window.removeEventListener(type, onGesture, true)
                );
                window.removeEventListener("playMusic", cancel);
                stopClaimWatch();
            };

            function stop() {
                if (done) return;
                done = true;
                stopListening();
            }

            // Another source taking over — or a different track picked — stands it down.
            function cancel() {
                cancelAnimationFrame(fadeFrame);
                stop();
            }

            const stopClaimWatch = onAudioClaim("player", cancel);
            window.addEventListener("playMusic", cancel);
            gestureEvents.forEach((type) =>
                window.addEventListener(type, onGesture, { capture: true, passive: true })
            );

            attempt();
            return cancel;
        };

        const tryWelcome = () => {
            const title = takeWelcomeRequest();
            if (!title) return;
            disarm?.();
            disarm = startWelcome(title);
        };

        tryWelcome();
        const unsubscribe = onWelcomeRequest(tryWelcome);
        return () => {
            unsubscribe();
            disarm?.();
        };
    }, [tracks]);

    // ── MediaSession API — lock screen / tab controls ───────────────
    useEffect(() => {
        if (!("mediaSession" in navigator) || !currentTrack) return;

        navigator.mediaSession.metadata = new MediaMetadata({
            title: currentTrack.title,
            artist: currentTrack.artist,
            album: currentTrack.album || "Loaf Records",
            artwork: [
                { src: getAlbumCover(currentTrack.album, 256), sizes: "256x256", type: "image/webp" },
                { src: getAlbumCover(currentTrack.album, 640), sizes: "640x640", type: "image/webp" }
            ]
        });

        navigator.mediaSession.setActionHandler("play", () => { togglePlay(); });
        navigator.mediaSession.setActionHandler("pause", () => { togglePlay(); });
        navigator.mediaSession.setActionHandler("previoustrack", () => { prevTrackFn(); });
        navigator.mediaSession.setActionHandler("nexttrack", () => { nextTrack(); });
    }, [currentTrack, togglePlay, nextTrack, prevTrackFn]);

    // ── Mute helpers ────────────────────────────────────────────────
    const handleVolumeChange = (newVolume: number) => {
        setVolume(newVolume);
        setIsMuted(newVolume === 0);
        if (audioRef.current) audioRef.current.volume = newVolume;
    };

    const selectTrack = (index: number) => {
        setCurrentTrackIndex(index);
        setIsPlaying(true);
        setShowTrackList(false);
    };

    const handleTimeUpdate = () => {
        if (audioRef.current) {
            const current = audioRef.current.currentTime;
            const total = audioRef.current.duration || 0;
            setCurrentTime(current);
            setDuration(total);
            setProgress(total > 0 ? (current / total) * 100 : 0);
        }
    };

    const handleProgressChange = (newProgress: number) => {
        if (audioRef.current && duration > 0) {
            audioRef.current.currentTime = (newProgress / 100) * duration;
            setProgress(newProgress);
        }
    };

    const formatTime = (seconds: number) => {
        if (!seconds || isNaN(seconds)) return "0:00";
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        return `${mins}:${secs.toString().padStart(2, "0")}`;
    };

    const currentTimeDisplay = formatTime(currentTime);
    const totalTimeDisplay = formatTime(duration);

    if (tracks.length === 0) return null;

    return (
        <motion.div
            className="fixed bottom-6 left-1/2 z-50 safe-bottom"
            style={{ x: "-50%" }}
        >
            <audio
                ref={audioRef}
                onTimeUpdate={handleTimeUpdate}
                onEnded={nextTrack}
                onPause={() => setIsPlaying(false)}
                onPlay={() => {
                    // Every path that starts this element converges here, so
                    // this is the honest place to take the room.
                    claimAudio("player");
                    failureCountRef.current = 0;
                    setIsPlaying(true);
                }}
                onError={() => {
                    // A track whose file is missing from storage used to stall
                    // the player on a dead entry. Step over it instead — but
                    // give up once we've been round the whole catalogue, so a
                    // wholesale outage can't spin.
                    if (tracks.length === 0) return;
                    failureCountRef.current += 1;
                    if (failureCountRef.current >= tracks.length) {
                        failureCountRef.current = 0;
                        setIsPlaying(false);
                        return;
                    }
                    setCurrentTrackIndex((prev) => (prev + 1) % tracks.length);
                }}
            />

            <motion.div
                ref={playerRef}
                onClick={() => !isExpanded && setIsExpanded(true)}
                className={cn(
                    "relative overflow-hidden cursor-pointer",
                    "bg-noir-charcoal/95 backdrop-blur-md",
                    "border border-noir-smoke"
                )}
                variants={{
                    // Both states carry the same cap: leaving it off one made Framer animate
                    // max-width from 92vw to 0vw on close, squeezing the pill to a sliver
                    collapsed: {
                        width: "auto",
                        maxWidth: "92vw",
                        height: "48px",
                        borderRadius: "9999px",
                        padding: "6px 6px 6px 8px"
                    },
                    expanded: {
                        width: "384px",
                        maxWidth: "92vw",
                        height: "auto",
                        borderRadius: "16px",
                        padding: "0px"
                    }
                }}
                initial="collapsed"
                animate={isExpanded ? "expanded" : "collapsed"}
                transition={{ type: "spring", stiffness: 400, damping: 30 }}
                style={{
                    boxShadow: isPlaying
                        ? "0 12px 36px rgba(54, 83, 50, 0.28)"
                        : "0 8px 24px rgba(20, 23, 20, 0.14)"
                }}
            >
                <AnimatePresence mode="popLayout">
                    {isExpanded ? (
                        <ExpandedPlayer
                            key="expanded"
                            track={currentTrack}
                            tracks={tracks}
                            currentTrackIndex={currentTrackIndex}
                            isPlaying={isPlaying}
                            progress={progress}
                            currentTime={currentTimeDisplay}
                            totalTime={totalTimeDisplay}
                            onPlayPause={togglePlay}
                            onNext={nextTrack}
                            onPrev={prevTrackFn}
                            onShuffle={shufflePlay}
                            onSelectTrack={selectTrack}
                            onClose={() => setIsExpanded(false)}
                            onProgressChange={handleProgressChange}
                            volume={volume}
                            isMuted={isMuted}
                            onToggleMute={toggleMuteFn}
                            onVolumeChange={handleVolumeChange}
                            showTrackList={showTrackList}
                            setShowTrackList={setShowTrackList}
                        />
                    ) : (
                        <CollapsedPlayer
                            key="collapsed"
                            track={currentTrack}
                            isPlaying={isPlaying}
                            onPlayPause={togglePlay}
                            onNext={nextTrack}
                            onPrev={prevTrackFn}
                        />
                    )}
                </AnimatePresence>
            </motion.div>
        </motion.div>
    );
}

// ─── Collapsed "pill" view ──────────────────────────────────────────
// Back, play/pause and skip live on the pill itself, so the music can be run from
// anywhere on the page without opening the player; tapping the art or title opens it.
function CollapsedPlayer({
    track, isPlaying, onPlayPause, onNext, onPrev,
}: {
    track: Track; isPlaying: boolean;
    onPlayPause: () => void; onNext: () => void; onPrev: () => void;
}) {
    const control = "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-noir-cloud transition-colors hover:text-foreground";
    return (
        <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.18 }}
            className="flex h-full items-center gap-2 whitespace-nowrap"
        >
            <div className="relative w-8 h-8 rounded-md overflow-hidden flex-shrink-0 ring-1 ring-white/10">
                <Image src={getAlbumCover(track?.album)} alt={track?.album || "Album"} fill sizes="32px" className="object-cover" />
            </div>
            <div className="min-w-0 flex flex-col leading-tight">
                <span className="text-[13px] font-medium text-foreground truncate max-w-[clamp(84px,32vw,150px)]">
                    {track?.title || "Select Music"}
                </span>
                <span className="text-[11px] text-noir-cloud truncate max-w-[clamp(84px,32vw,150px)]">
                    {track?.artist || "Loaf Records"}
                </span>
            </div>
            <div className="ml-1 flex items-center">
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onPrev(); }}
                    className={cn(control, "min-h-0")}
                    aria-label="Previous track"
                >
                    <SkipBack className="w-4 h-4" />
                </button>
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onPlayPause(); }}
                    className="flex h-9 w-9 min-h-0 shrink-0 items-center justify-center rounded-full bg-accent-cyan text-noir-void"
                    aria-label={isPlaying ? "Pause" : "Play"}
                >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                </button>
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onNext(); }}
                    className={cn(control, "min-h-0")}
                    aria-label="Next track"
                >
                    <SkipForward className="w-4 h-4" />
                </button>
            </div>
        </motion.div>
    );
}

// ─── Expanded card view ─────────────────────────────────────────────
function ExpandedPlayer({
    track, tracks, currentTrackIndex, isPlaying, progress, currentTime, totalTime,
    onPlayPause, onNext, onPrev, onShuffle, onSelectTrack, onClose, onProgressChange,
    volume, isMuted, onToggleMute, onVolumeChange, showTrackList, setShowTrackList,
}: {
    track: Track; tracks: Track[]; currentTrackIndex: number; isPlaying: boolean;
    progress: number; currentTime: string; totalTime: string;
    onPlayPause: () => void; onNext: () => void; onPrev: () => void;
    onShuffle: () => void; onSelectTrack: (index: number) => void;
    onClose: () => void; onProgressChange: (value: number) => void;
    volume: number; isMuted: boolean; onToggleMute: () => void;
    onVolumeChange: (value: number) => void;
    showTrackList: boolean; setShowTrackList: (show: boolean) => void;
}) {
    const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onProgressChange(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)));
    };

    const handleVolumeClick = (e: React.MouseEvent<HTMLDivElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onVolumeChange(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
    };

    const VolumeIcon = isMuted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

    return (
        <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.18 }}
            className="p-4 w-full sm:w-[384px] max-h-[calc(100vh-8rem)] max-h-[calc(100dvh-8rem)] overflow-y-auto overscroll-contain"
        >
            {/* Close button */}
            <button
                onClick={(e) => { e.stopPropagation(); onClose(); }}
                className={cn(
                    "absolute top-3 right-3 p-1.5 rounded-full",
                    "hover:bg-noir-slate transition-colors",
                    "focus:outline-none focus:ring-2 focus:ring-accent-cyan/50"
                )}
                aria-label="Minimize player"
            >
                <ChevronDown className="w-5 h-5 text-noir-ash" />
            </button>

            {/* Album art + info */}
            <div className="flex gap-4 mb-4">
                <div className="relative w-16 h-16 flex-shrink-0">
                    {/* Subtle vinyl disc peeking out when spinning */}
                    <div
                        aria-hidden
                        className={cn(
                            "absolute top-1 bottom-1 -right-2.5 w-14 rounded-full bg-gradient-to-tr from-black via-zinc-900 to-zinc-800 border border-white/15 shadow-md transition-transform duration-500",
                            isPlaying ? "translate-x-1 vinyl-rotor vinyl-rotor-on" : "translate-x-0 opacity-60"
                        )}
                    >
                        <span className="absolute inset-[38%] rounded-full bg-accent-cyan/40 border border-black/60" />
                    </div>
                    <motion.div className="relative w-16 h-16 rounded-lg overflow-hidden shadow-glow-sm ring-1 ring-white/15">
                        <Image src={getAlbumCover(track?.album)} alt={track?.album || "Album"} fill sizes="64px" className="object-cover" />
                    </motion.div>
                </div>
                <div className="flex flex-col justify-center min-w-0 pr-8 pl-1">
                    <div className="flex items-center gap-2">
                        <h3 className="font-bold text-lg text-foreground truncate tracking-wide uppercase">{track?.title || "No Title"}</h3>
                        {isPlaying && (
                            <div className="flex items-end gap-[2px] h-3 shrink-0" aria-hidden>
                                <span className="w-[2px] h-full bg-accent-cyan rounded-full eq-bar-1" />
                                <span className="w-[2px] h-full bg-accent-cyan rounded-full eq-bar-2" />
                                <span className="w-[2px] h-full bg-accent-cyan rounded-full eq-bar-3" />
                            </div>
                        )}
                    </div>
                    <p className="text-sm text-noir-cloud truncate">{track?.artist || "Unknown Artist"}</p>
                    <p className="text-xs text-accent-cyan truncate">{track?.album || ""}</p>
                </div>
            </div>

            {/* Progress bar */}
            <div className="mb-4">
                <div className="relative h-1.5 bg-noir-slate rounded-full cursor-pointer group" onClick={handleProgressClick}>
                    <div className="absolute top-0 left-0 h-full bg-accent-cyan rounded-full transition-all duration-75" style={{ width: `${progress}%` }} />
                    <motion.div
                        className={cn("absolute top-1/2 -translate-y-1/2 w-3 h-3", "bg-foreground rounded-full shadow-glow-sm", "opacity-0 group-hover:opacity-100 transition-opacity")}
                        style={{ left: `${progress}%`, x: "-50%" }}
                    />
                </div>
                <div className="flex justify-between mt-2 text-xs text-noir-ash font-medium tabular-nums">
                    <span>{currentTime}</span>
                    <span>{totalTime}</span>
                </div>
            </div>

            {/* Playback controls */}
            <div className="flex items-center justify-center gap-4">
                <button onClick={(e) => { e.stopPropagation(); onShuffle(); }} className="p-2 text-noir-cloud hover:text-accent-cyan transition-colors" aria-label="Shuffle">
                    <Shuffle className="w-4 h-4" />
                </button>
                <button onClick={(e) => { e.stopPropagation(); onPrev(); }} className="p-2 text-noir-cloud hover:text-foreground transition-colors" aria-label="Previous track">
                    <SkipBack className="w-5 h-5" />
                </button>
                <motion.button
                    whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}
                    onClick={(e) => { e.stopPropagation(); onPlayPause(); }}
                    className={cn("p-3 bg-accent-cyan rounded-full text-noir-void", "hover:bg-accent-cyanMuted transition-colors", "shadow-glow-md")}
                    aria-label={isPlaying ? "Pause" : "Play"}
                >
                    {isPlaying ? <Pause className="w-6 h-6" /> : <Play className="w-6 h-6 ml-0.5" />}
                </motion.button>
                <button onClick={(e) => { e.stopPropagation(); onNext(); }} className="p-2 text-noir-cloud hover:text-foreground transition-colors" aria-label="Next track">
                    <SkipForward className="w-5 h-5" />
                </button>
                <button
                    onClick={(e) => { e.stopPropagation(); setShowTrackList(!showTrackList); }}
                    className={cn("p-2 transition-colors", showTrackList ? "text-accent-cyan" : "text-noir-cloud hover:text-accent-cyan")}
                    aria-label="Show track list"
                >
                    <List className="w-4 h-4" />
                </button>
            </div>

            {/* Volume Control */}
            <div className="flex items-center gap-3 mt-4 px-2">
                <button onClick={(e) => { e.stopPropagation(); onToggleMute(); }} className="text-noir-ash hover:text-accent-cyan transition-colors" aria-label={isMuted ? "Unmute" : "Mute"}>
                    <VolumeIcon className="w-4 h-4" />
                </button>
                <div
                    className="relative flex-1 h-1 bg-noir-slate rounded-full cursor-pointer group py-2 -my-2 flex items-center"
                    onClick={(e) => { e.stopPropagation(); handleVolumeClick(e); }}
                >
                    <div className="w-full h-1 bg-noir-slate rounded-full overflow-hidden">
                        <div className={cn("h-full bg-noir-cloud group-hover:bg-accent-cyan/80 transition-colors", isMuted && "bg-noir-ash")} style={{ width: `${isMuted ? 0 : volume * 100}%` }} />
                    </div>
                </div>
            </div>

            {/* Track List */}
            <AnimatePresence>
                {showTrackList && (
                    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="mt-4 overflow-hidden">
                        <div className="max-h-48 overflow-y-auto custom-scrollbar border-t border-noir-smoke pt-3">
                            <p className="text-xs text-noir-ash uppercase tracking-wider mb-2">All Tracks ({tracks.length})</p>
                            {tracks.map((t, idx) => (
                                <button
                                    key={t.id}
                                    onClick={(e) => { e.stopPropagation(); onSelectTrack(idx); }}
                                    className={cn(
                                        "w-full flex items-center gap-3 p-2 rounded-lg text-left transition-colors",
                                        idx === currentTrackIndex ? "bg-accent-cyan/20 text-accent-cyan" : "hover:bg-noir-slate/50 text-foreground"
                                    )}
                                >
                                    <div className="relative w-8 h-8 rounded overflow-hidden flex-shrink-0">
                                        <Image src={getAlbumCover(t.album)} alt={t.album || "Album"} fill sizes="32px" className="object-cover" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-medium truncate">{t.title}</p>
                                        <p className="text-xs text-noir-ash truncate">{t.artist}</p>
                                    </div>
                                    {idx === currentTrackIndex && isPlaying && (
                                        <div className="flex items-end gap-[2px] h-3" aria-hidden>
                                            <span className="w-[2px] h-full bg-accent-cyan rounded-full eq-bar-1" />
                                            <span className="w-[2px] h-full bg-accent-cyan rounded-full eq-bar-2" />
                                            <span className="w-[2px] h-full bg-accent-cyan rounded-full eq-bar-3" />
                                        </div>
                                    )}
                                </button>
                            ))}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Custom Scrollbar Styles */}
        </motion.div>
    );
}
