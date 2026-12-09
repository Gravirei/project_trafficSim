'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** Tracks the user's motion preference, including changes made while the page is open. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/** True while the element is anywhere inside the viewport. */
export function useOnScreen<T extends Element>(ref: RefObject<T | null>): boolean {
  const [onScreen, setOnScreen] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setOnScreen(entry.isIntersecting);
      },
      { threshold: 0 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);

  return onScreen;
}

/**
 * Drives `frame` from requestAnimationFrame while `active` and on screen, so a
 * canvas that has scrolled away costs nothing. The frame delta is clamped:
 * a background tab or a slow first frame must not advance the model by a huge
 * step, and a negative delta would index the demand pattern backwards.
 *
 * `renderOnce` draws a single frame with no time advance, which is what
 * reduced-motion mode and button presses use.
 */
export function useRafLoop<T extends Element>({
  ref,
  active,
  frame,
}: {
  ref: RefObject<T | null>;
  active: boolean;
  frame: (dt: number, now: number) => void;
}) {
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const onScreen = useOnScreen(ref);

  useEffect(() => {
    if (!active || !onScreen) return;
    let last = performance.now();
    let id = 0;
    const tick = (now: number) => {
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      frameRef.current(dt, now);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [active, onScreen]);

  const renderOnce = useCallback(() => {
    frameRef.current(0, performance.now());
  }, []);

  return { renderOnce };
}
