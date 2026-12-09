'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useRafLoop } from './hooks';
import { drawSignal, SIGNAL_H, SIGNAL_W, type SignalLamp } from './sim/render';

/** Red 4 s → green 4 s → yellow 1.6 s, the same sequence the old landing hero ran. */
const SEQUENCE: readonly { k: SignalLamp; d: number }[] = [
  { k: 'r', d: 4 },
  { k: 'g', d: 4 },
  { k: 'y', d: 1.6 },
];

/**
 * The big pixel signal head in the opener. It keeps cycling under
 * `prefers-reduced-motion`: the lamp that is lit is the content, not decoration.
 */
export function PixelSignal() {
  const t = useTranslations('marketing.opener');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const countRef = useRef<HTMLDivElement | null>(null);
  const captionRef = useRef<HTMLDivElement | null>(null);
  const state = useRef({ i: 0, t: 0 });

  const captions = {
    r: t('signal.r'),
    g: t('signal.g'),
    y: t('signal.y'),
  };

  const frame = (dt: number) => {
    const s = state.current;
    s.t += dt;
    if (s.t >= SEQUENCE[s.i].d) {
      s.t = 0;
      s.i = (s.i + 1) % SEQUENCE.length;
    }
    const current = SEQUENCE[s.i];

    const g = canvasRef.current?.getContext('2d');
    if (g) drawSignal(g, current.k);

    const count = countRef.current;
    if (count) {
      count.textContent = (current.d - s.t).toFixed(1);
      count.dataset.k = current.k;
    }
    const caption = captionRef.current;
    if (caption && caption.textContent !== captions[current.k]) {
      caption.textContent = captions[current.k];
    }
  };

  const { renderOnce } = useRafLoop({ ref: rootRef, active: true, frame });

  useEffect(() => {
    renderOnce();
  }, [renderOnce]);

  return (
    <div className="signal-wrap" ref={rootRef}>
      <canvas
        ref={canvasRef}
        className="px sig"
        width={SIGNAL_W}
        height={SIGNAL_H}
        role="img"
        aria-label={t('signalLabel')}
      />
      <div className="sig-count" ref={countRef} data-k="r" aria-hidden="true">
        {SEQUENCE[0].d.toFixed(1)}
      </div>
      <div className="sig-cap" ref={captionRef} aria-live="off">
        {captions.r}
      </div>
    </div>
  );
}
