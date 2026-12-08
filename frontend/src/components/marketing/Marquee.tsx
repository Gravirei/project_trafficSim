'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * A slow horizontal ticker. The content is duplicated so the loop is seamless,
 * and it pauses on hover so a reader can actually read it.
 */
export function Marquee({
  children,
  className,
  duration = 40,
}: {
  children: ReactNode;
  className?: string;
  duration?: number;
}) {
  return (
    <div className={cn('group relative flex overflow-hidden', className)}>
      <div
        className="flex shrink-0 animate-[marquee_linear_infinite] items-center gap-12 group-hover:[animation-play-state:paused] motion-reduce:animate-none"
        style={{ animationDuration: `${duration}s` }}
      >
        {children}
        <span aria-hidden="true" className="flex shrink-0 items-center gap-12">
          {children}
        </span>
      </div>
    </div>
  );
}
