"use client";
"use no memo";

/**
 * A few-line keyframe timeline for the hero's open/close, driven from useFrame. It does the
 * one thing the room used GSAP for (numeric tweens on three objects, played forward or
 * reversed at a speed) without shipping GSAP in the room chunk.
 */

export type Ease = (t: number) => number;

/** GSAP's power2.out (cubic out) */
export const power2Out: Ease = (t) => 1 - (1 - t) ** 3;
/** GSAP's power3.inOut (quartic in-out) */
export const power3InOut: Ease = (t) => (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2);

interface Track {
    target: Record<string, number>;
    key: string;
    from: number;
    to: number;
    start: number;
    duration: number;
    ease: Ease;
}

export class Timeline {
    private tracks: Track[] = [];
    private time = 0;
    private speed = 0;
    private lastStep = 0;
    /** Seconds from the first tween's start to the last one's end */
    duration = 0;

    /**
     * Tween `values` on `target` from what it holds now, starting `start` s into the
     * timeline. The start values are read here, so build it while the parts are at rest
     */
    to<T extends object>(target: T, values: Partial<Record<keyof T & string, number>>, start: number, duration: number, ease: Ease): this {
        const record = target as unknown as Record<string, number>;
        for (const [key, to] of Object.entries(values) as Array<[string, number]>) {
            this.tracks.push({ target: record, key, from: record[key], to, start, duration, ease });
        }
        this.duration = Math.max(this.duration, start + duration);
        return this;
    }

    /** 0 at rest, 1 fully played */
    get progress(): number {
        return this.duration > 0 ? this.time / this.duration : 0;
    }

    /** Run forward (speed > 0) or back (speed < 0) from where it is */
    play(speed: number): void {
        this.speed = speed;
        this.lastStep = performance.now();
    }

    /** Jump to a point (0 at rest, 1 fully played) and stop */
    jump(progress: number): void {
        this.speed = 0;
        this.seek(Math.min(1, Math.max(0, progress)) * this.duration);
    }

    /** Advance by wall-clock time since the last step; true while it's still moving */
    step(now: number): boolean {
        if (this.speed === 0) return false;
        const dt = Math.max(0, (now - this.lastStep) / 1000);
        this.lastStep = now;
        const time = Math.min(this.duration, Math.max(0, this.time + dt * this.speed));
        this.seek(time);
        if (time === 0 || time === this.duration) this.speed = 0;
        return true;
    }

    private seek(time: number): void {
        this.time = time;
        for (const track of this.tracks) {
            const local = Math.min(1, Math.max(0, (time - track.start) / track.duration));
            track.target[track.key] = track.from + (track.to - track.from) * track.ease(local);
        }
    }
}
