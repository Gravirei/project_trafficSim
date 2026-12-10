'use client';

import { useEffect, useRef } from 'react';

/**
 * A stepped sparkline: one 2px bar per sample, so it reads as pixel art rather
 * than a smooth curve. Renders nothing until there are at least two points —
 * a single sample has no shape, and inventing history would be a lie.
 */
export function Sparkline({
  data,
  color,
  className,
}: {
  data: number[];
  color: string;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || data.length < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width === 0 || height === 0) return;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, width, height);

    const min = Math.min(...data);
    const max = Math.max(...data);
    const span = max - min || 1;
    const barWidth = width / data.length;
    g.fillStyle = color;
    data.forEach((value, i) => {
      const y = height - 2 - ((value - min) / span) * (height - 4);
      g.fillRect(i * barWidth, y, Math.ceil(barWidth), 2);
    });
  }, [data, color]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
