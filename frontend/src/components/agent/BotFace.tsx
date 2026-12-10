'use client';

import { useEffect, useRef, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { registerBot } from './botEngine';

export type BotExpression = 'neutral' | 'happy' | 'surprised' | 'think' | 'alert' | 'sleep';

interface BotFaceProps {
  /** Edge length in pixels. Everything inside scales from it. */
  size?: number;
  expression?: BotExpression;
  /** Follow the pointer. Off for the small bots inside buttons. */
  track?: boolean;
  className?: string;
}

/**
 * The GREENWAVE bot: a rounded body with two pill eyes that follow the cursor.
 * The motion lives in `botEngine`, which every bot on the page shares.
 */
export function BotFace({
  size = 60,
  expression = 'neutral',
  track = true,
  className,
}: BotFaceProps) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerBot(el, track);
  }, [track]);

  return (
    <span
      ref={ref}
      className={cn('gwbot gw-round', expression !== 'neutral' && expression, className)}
      style={{ '--sz': `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <span className="bd" />
      <span className="fc">
        <i className="ey l" />
        <i className="ey r" />
      </span>
      <span className="dt">
        <i />
        <i />
        <i />
      </span>
    </span>
  );
}
