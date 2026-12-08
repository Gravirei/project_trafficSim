'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface RevealProps {
  children: ReactNode;
  /** Seconds to wait before this element animates in. */
  delay?: number;
  /** Direction the element travels from. */
  from?: 'bottom' | 'left' | 'right' | 'none';
  className?: string;
}

const OFFSET: Record<NonNullable<RevealProps['from']>, string> = {
  bottom: 'translate-y-6',
  left: '-translate-x-6',
  right: 'translate-x-6',
  none: '',
};

/**
 * Reveals its children once they scroll into view.
 *
 * Motion is the point, so the animation is opacity and a short travel rather
 * than a scale or a bounce — it reads as considered rather than decorative.
 * Respects `prefers-reduced-motion` by rendering immediately.
 */
export function Reveal({ children, delay = 0, from = 'bottom', className }: RevealProps) {
  const ref = useRef<HTMLDivElement | null>(null);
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
      { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      style={{ transitionDelay: `${delay * 1000}ms` }}
      className={cn(
        'transition-[opacity,transform] duration-700 ease-out will-change-[opacity,transform]',
        shown ? 'translate-x-0 translate-y-0 opacity-100' : `opacity-0 ${OFFSET[from]}`,
        className
      )}
    >
      {children}
    </div>
  );
}
