'use client';

import { useEffect, useRef, useState } from 'react';

type Lamp = 'red' | 'amber' | 'green';

const CYCLE: Array<{ lamp: Lamp; seconds: number }> = [
  { lamp: 'green', seconds: 6 },
  { lamp: 'amber', seconds: 2 },
  { lamp: 'red', seconds: 5 },
];

const COLOUR: Record<Lamp, string> = {
  red: 'var(--fault)',
  amber: 'var(--warn)',
  green: 'var(--ok)',
};

interface Car {
  x: number;
  speed: number;
  lane: number;
}

/**
 * A small self-contained junction: one signal head cycling in real time, with
 * traffic that stops and goes with it.
 *
 * It runs its own clock rather than talking to the server, because a marketing
 * page must not depend on the control system being reachable.
 */
export function LiveJunction({ className }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [lamp, setLamp] = useState<Lamp>('red');
  const [remaining, setRemaining] = useState(2);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Canvas `fillStyle` does not resolve CSS custom properties, so the tokens
    // are read once from the document and used as literal colours.
    const styles = getComputedStyle(document.documentElement);
    const token = (name: string) => styles.getPropertyValue(name).trim() || '#888';
    const laneColours = [token('--muted'), token('--faint')];
    const lineColour = token('--hair2');

    let index = 0;
    let elapsed = 0;
    let last = performance.now();
    let frame = 0;

    const cars: Car[] = Array.from({ length: 7 }, (_, i) => ({
      x: -40 - i * 70,
      speed: 46 + (i % 3) * 6,
      lane: i % 2,
    }));

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;

      elapsed += dt;
      if (elapsed >= CYCLE[index].seconds) {
        elapsed = 0;
        index = (index + 1) % CYCLE.length;
        setLamp(CYCLE[index].lamp);
      }
      setRemaining(Math.max(0, CYCLE[index].seconds - elapsed));

      const node = canvas.current;
      const ctx = node?.getContext('2d');
      if (node && ctx) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const width = node.clientWidth;
        const height = node.clientHeight;
        if (node.width !== width * dpr || node.height !== height * dpr) {
          node.width = width * dpr;
          node.height = height * dpr;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        // Stop line sits at 62% of the width.
        const stopX = width * 0.62;
        const moving = CYCLE[index].lamp === 'green';

        for (const car of cars) {
          const y = height * (car.lane === 0 ? 0.34 : 0.66);
          // Hold behind the line on red; creep forward on green.
          const blocked = !moving && car.x + 34 > stopX - 8 && car.x < stopX;
          const ahead = cars.find(
            (other) =>
              other !== car && other.lane === car.lane && other.x > car.x && other.x - car.x < 52
          );
          if (!reduced && !blocked && !ahead) car.x += car.speed * dt;
          if (car.x > width + 40) car.x = -60;

          ctx.fillStyle = laneColours[car.lane] ?? laneColours[0];
          ctx.beginPath();
          ctx.roundRect(car.x, y - 7, 34, 14, 4);
          ctx.fill();
        }

        // Stop line.
        ctx.fillStyle = lineColour;
        ctx.fillRect(stopX, height * 0.12, 2, height * 0.76);
      }

      frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className={className}>
      <div className="flex items-center gap-6">
        <svg viewBox="0 0 88 232" className="h-40 w-auto" aria-hidden="true">
          <rect
            x="2"
            y="2"
            width="84"
            height="228"
            rx="20"
            fill="none"
            stroke="var(--hair2)"
            strokeWidth="1.5"
          />
          {(['red', 'amber', 'green'] as Lamp[]).map((candidate, i) => {
            const on = candidate === lamp;
            return (
              <circle
                key={candidate}
                cx="44"
                cy={48 + i * 68}
                r="22"
                fill={on ? COLOUR[candidate] : 'none'}
                stroke={on ? COLOUR[candidate] : 'var(--hair2)'}
                strokeWidth="1.5"
                style={{ transition: 'fill 400ms ease, stroke 400ms ease' }}
              />
            );
          })}
        </svg>

        <div className="min-w-0 flex-1">
          <div className="numeral text-[44px] tabular-nums">{remaining.toFixed(1)}</div>
          <div className="lbl mt-1">{lamp} · traffic holds</div>
          <canvas ref={canvas} className="mt-6 h-20 w-full" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
