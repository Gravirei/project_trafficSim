'use client';

import {
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type Ref,
} from 'react';

type RevealChild = ReactElement<{ className?: string; ref?: Ref<HTMLElement> }>;

/**
 * Reveals the element it is given once it scrolls into view: opacity plus an
 * 18 px rise, once.
 *
 * It clones rather than wrapping, because the sections it is used on are flex
 * columns whose children rely on being direct children — a wrapper div would
 * break `margin-top: auto` on the footer caption and `flex: 1` on the grids.
 */
export function Reveal({ children }: { children: RevealChild }) {
  const ref = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { threshold: 0.12 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  if (!isValidElement(children)) return children;

  const existing = children.props.className ?? '';
  return cloneElement(children, {
    ref,
    className: `${existing} rv${shown ? ' in' : ''}`.trim(),
  });
}
