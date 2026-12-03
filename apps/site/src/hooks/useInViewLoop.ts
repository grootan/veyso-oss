import { useEffect, useRef, useState, type RefObject } from "react";

/** Full period of one animation cycle, including the hold on the end state. */
const CYCLE = 6000;
/** How long the crossfade at the loop boundary lasts. */
const FADE = 260;

export interface LoopState {
  /** Drives the `.is-playing` class the keyframes hang off. */
  playing: boolean;
  /** True during the crossfade, while the animations are being reset unseen. */
  resetting: boolean;
}

/**
 * The behaviour behind every diagram on the page.
 *
 * A cycle is: play, hold the finished state, fade out, reset while invisible,
 * fade back in. The hold and the fade are the parts that matter — a raw loop
 * snaps from "finished" to "start" every few seconds, which reads as a glitch
 * rather than a replay, and without the hold nobody gets long enough to read
 * the result before it resets.
 *
 * It runs only while the element is on screen, so a page with eight of these
 * is not doing eight animations' worth of work at any moment. Anyone who has
 * asked for reduced motion gets the finished state and no loop at all: the CSS
 * lands each animation on its end state, and no interval is ever started.
 */
export function useInViewLoop<T extends HTMLElement>(ref: RefObject<T | null>): LoopState {
  const [playing, setPlaying] = useState(false);
  const [resetting, setResetting] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const replay = () => {
      setResetting(true);
      window.setTimeout(() => {
        setPlaying(false);
        // Let React commit the removal before re-adding it, or the class never
        // changes and the animations do not restart.
        window.requestAnimationFrame(() => {
          setResetting(false);
          setPlaying(true);
        });
      }, FADE);
    };

    const stop = () => {
      if (timer.current !== null) {
        window.clearInterval(timer.current);
        timer.current = null;
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setPlaying(true);
            if (!reduced && timer.current === null) {
              timer.current = window.setInterval(replay, CYCLE);
            }
          } else {
            stop();
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );

    observer.observe(el);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [ref]);

  return { playing, resetting };
}

/**
 * The one-shot cousin, for content that should appear as you reach it and then
 * stay put — never parked at `opacity: 0` waiting on an observer that might not
 * run. Elements already on screen at load are left alone entirely, so the first
 * painted frame is always complete.
 */
export function useRevealOnce<T extends HTMLElement>(ref: RefObject<T | null>): boolean {
  const [shown, setShown] = useState(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.getBoundingClientRect().top <= window.innerHeight * 0.9) return;

    setShown(false);
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return shown;
}
