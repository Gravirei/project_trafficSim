'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { buildJunctionGeometry } from '@/lib/sim/junctionGeometry';
import type { JunctionDef } from '@/lib/sim/types';
import { cycleLength, segments, type Segment } from '@/lib/timing/estimate';
import { isPlayable, type TimingValues } from '@/lib/timing/plan';
import { phaseLabel } from '@/lib/junction/phaseLabel';

interface CyclePreviewProps {
  def: JunctionDef;
  /** The plan in force. */
  current: TimingValues;
  /** The draft, while the editor is open; it is played instead when it is whole. */
  draft: TimingValues | null;
  /** Vehicles per hour arriving on each leg. */
  legs: number[];
}

type Lamp = 'r' | 'y' | 'g';

interface SignalState {
  /** The colour of the head on that leg's approach. */
  head: Lamp;
  /** The colour of its right-turn arrow. */
  arrow: Lamp;
}

const CX = 280;
const CY = 210;
const REACH = 215;
const RAD = Math.PI / 180;
/** Straight on, and a right turn that crosses the opposite traffic. */
const ARROW_STRAIGHT = 'M0,-9 L0,7 M-5,2 L0,8 L5,2';
const ARROW_RIGHT = 'M0,-9 L0,1 Q0,5 -4,5 L-9,5 M-5,1 L-10,5 L-5,9';
const LAMP: Record<Lamp, string> = { r: '#ff4f86', y: '#ffc845', g: '#35e0bd' };
const SPEEDS = [1, 4];

function lampOf(segment: Segment): Lamp {
  return segment.kind === 'green' ? 'g' : segment.kind === 'yellow' ? 'y' : 'r';
}

/**
 * The fixed-mode cycle, played on a diagram of the junction.
 *
 * Each leg is drawn in its own frame, pointing up from the centre and turned
 * to its compass bearing; vehicles approach on the x > 0 half, which is the
 * driver's left in Bangladesh. A phase lights the head of every leg it serves,
 * and the right-turn arrow only where that phase takes the leg's right turns.
 */
export function CyclePreview({ def, current, draft, legs }: CyclePreviewProps) {
  const t = useTranslations('timing');
  const tJunction = useTranslations('junction');
  const phaseLabels = useMemo(
    () => def.phases.map((phase) => phaseLabel(phase, def.legNames, tJunction)),
    [def, tJunction]
  );
  const geometry = useMemo(() => buildJunctionGeometry(def.legs, def.hw ?? 34), [def]);
  const served = useMemo(
    () =>
      def.phases.map((phase) => {
        const byLeg = new Map<number, { other: boolean; right: boolean }>();
        for (const [leg, move] of phase.moves) {
          const entry = byLeg.get(leg) ?? { other: false, right: false };
          if (move === 'R') entry.right = true;
          else entry.other = true;
          byLeg.set(leg, entry);
        }
        return byLeg;
      }),
    [def]
  );
  /** A right turn that runs in a phase of its own gets its own arrow and lamp. */
  const turns = def.phases.some((phase) => phase.moves.every(([, move]) => move === 'R'));

  const plan = draft && isPlayable(draft) ? draft : current;
  const isDraft = plan !== current;
  const cycle = Math.max(1, cycleLength(plan));
  const list = segments(plan);

  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(4);

  useEffect(() => {
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now: number) {
      const step = Math.min(0.1, (now - last) / 1000);
      last = now;
      setClock((before) => (playing ? (before + step * speed) % cycle : before));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, cycle]);

  const at = clock % cycle;
  let segment = list[0];
  for (let start = 0, idx = 0; idx < list.length; start += list[idx].seconds, idx += 1) {
    if (at < start + list[idx].seconds) {
      segment = list[idx];
      break;
    }
  }
  const lamp = lampOf(segment);
  const state: SignalState[] = geometry.legs.map((leg) => {
    const entry = served[segment.phase]?.get(leg.i);
    if (!entry || lamp === 'r') return { head: 'r', arrow: 'r' };
    return { head: entry.other ? lamp : 'r', arrow: entry.right ? lamp : 'r' };
  });

  const lanes = geometry.lanes;
  const w = lanes === 2 ? 84 : 58;
  const h = w / 2;
  const radius = w * 0.78;
  const stop = radius + 20;
  const headY = -(stop + 36);
  const laneStraight = turns ? (h * 3) / 4 : h / 2;
  const laneRight = h / 4;
  const stroke = (colour: Lamp) => (colour === 'g' ? LAMP.g : colour === 'y' ? LAMP.y : undefined);
  const zebra: number[] = [];
  for (let x = -h + 5; x <= h - 9; x += 8) zebra.push(x);

  return (
    <div className="tm-preview">
      <div className="tm-preview-head">
        <span className="tm-lbl">{t('preview.title')}</span>
        <span className={`tm-src ${isDraft ? 'draft' : ''}`}>
          {isDraft ? t('preview.draft') : t('preview.current')}
        </span>
      </div>

      <svg className="tm-jx" viewBox="0 0 560 420" role="img" aria-label={t('preview.label')}>
        <defs>
          <pattern id="tm-dots" width={16} height={16} patternUnits="userSpaceOnUse">
            <circle cx={2} cy={2} r={1.1} className="dot" />
          </pattern>
          <radialGradient id="tm-fadeG" cx={CX} cy={CY} r={REACH} gradientUnits="userSpaceOnUse">
            <stop offset=".66" stopColor="#fff" />
            <stop offset="1" stopColor="#fff" stopOpacity={0} />
          </radialGradient>
          <mask id="tm-fade">
            <rect width={560} height={420} fill="url(#tm-fadeG)" />
          </mask>
          <filter id="tm-glow" x="-150%" y="-150%" width="400%" height="400%">
            <feGaussianBlur stdDeviation="3.2" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <rect width={560} height={420} fill="url(#tm-dots)" />

        <g mask="url(#tm-fade)">
          {geometry.legs.map((leg) => (
            <g key={`road-${leg.i}`} transform={`translate(${CX},${CY}) rotate(${leg.bearing})`}>
              <rect x={-h - 3} y={-REACH} width={w + 6} height={REACH} className="kerb" />
              <rect x={-h} y={-REACH} width={w} height={REACH} className="road" />
            </g>
          ))}
          <circle cx={CX} cy={CY} r={radius} className="road" />
          <g>
            {geometry.legs.map((leg) => (
              <g key={`marks-${leg.i}`} transform={`translate(${CX},${CY}) rotate(${leg.bearing})`}>
                {zebra.map((x) => (
                  <rect key={x} x={x} y={-(radius + 15)} width={4} height={13} className="zebra" />
                ))}
                <rect x={1} y={-stop - 3} width={h - 3} height={3} className="mk" />
                {lanes === 2 ? (
                  <>
                    <line x1={-1.6} y1={-stop} x2={-1.6} y2={-REACH} className="mkl" />
                    <line x1={1.6} y1={-stop} x2={1.6} y2={-REACH} className="mkl" />
                    <line x1={h / 2} y1={-stop - 6} x2={h / 2} y2={-REACH} className="mkd" />
                    <line x1={-h / 2} y1={-radius - 18} x2={-h / 2} y2={-REACH} className="mkd" />
                  </>
                ) : (
                  <line x1={0} y1={-stop} x2={0} y2={-REACH} className="mkd" />
                )}
                <g transform={`translate(${laneStraight},${-stop - 30}) scale(1.35)`}>
                  <path
                    d={ARROW_STRAIGHT}
                    className={`arw ${state[leg.i].head !== 'r' ? 'lit' : ''}`}
                    style={{ stroke: stroke(state[leg.i].head) }}
                  />
                </g>
                {turns && (
                  <g transform={`translate(${laneRight + 3},${-stop - 30}) scale(1.35)`}>
                    <path
                      d={ARROW_RIGHT}
                      className={`arw ${state[leg.i].arrow !== 'r' ? 'lit' : ''}`}
                      style={{ stroke: stroke(state[leg.i].arrow) }}
                    />
                  </g>
                )}
              </g>
            ))}
          </g>
        </g>

        {geometry.legs.map((leg) => {
          const count = turns ? 4 : 3;
          const height = count * 19 + 5;
          return (
            <g
              key={`head-${leg.i}`}
              transform={`translate(${CX},${CY}) rotate(${leg.bearing}) translate(${h + 17},${headY})`}
            >
              <rect x={-11} y={-height / 2} width={22} height={height} rx={6} className="head" />
              {(['r', 'y', 'g'] as const).map((colour, idx) => (
                <circle
                  key={colour}
                  cx={0}
                  cy={-height / 2 + 12 + idx * 19}
                  r={6.5}
                  fill={LAMP[colour]}
                  opacity={state[leg.i].head === colour ? 1 : 0.14}
                  filter={state[leg.i].head === colour ? 'url(#tm-glow)' : undefined}
                />
              ))}
              {turns && (
                <g transform={`translate(0,${-height / 2 + 12 + 3 * 19}) scale(.62)`}>
                  <path
                    d={ARROW_RIGHT}
                    className="arw"
                    style={{
                      stroke:
                        state[leg.i].arrow === 'r'
                          ? 'rgba(255,79,134,.35)'
                          : stroke(state[leg.i].arrow),
                      strokeWidth: 3.4,
                    }}
                  />
                </g>
              )}
            </g>
          );
        })}

        {geometry.legs.map((leg) => {
          const dx = Math.sin(leg.bearing * RAD);
          const dy = -Math.cos(leg.bearing * RAD);
          return (
            <g
              key={`tag-${leg.i}`}
              transform={`translate(${CX + dx * (REACH - 44)},${CY + dy * (REACH - 44)})`}
            >
              <rect x={-58} y={-13} width={116} height={26} rx={13} className="tag" />
              <text x={-44} y={5} className="tagk">
                {leg.name}
              </text>
              <text x={-30} y={4.5} className="tagq">
                {t('preview.flow', { flow: legs[leg.i] ?? 0 })}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="tm-cyclebar">
        {list.map((item) => (
          <div
            key={`${item.kind}-${item.phase}`}
            className={item.kind === 'green' ? 'g' : item.kind === 'yellow' ? 'y' : 'r'}
            style={{ width: `${(item.seconds / cycle) * 100}%` }}
            title={
              item.kind === 'green'
                ? t('preview.segmentGreen', {
                    phase: item.phase + 1,
                    name: phaseLabels[item.phase] ?? '',
                    seconds: item.seconds,
                  })
                : item.kind === 'yellow'
                  ? t('preview.segmentYellow', { seconds: item.seconds })
                  : t('preview.segmentAllred', { seconds: item.seconds })
            }
          >
            {item.kind === 'green' && item.seconds >= 6
              ? `${t('phase', { phase: item.phase + 1 })} ${item.seconds}${t('unitSeconds')}`
              : ''}
          </div>
        ))}
        <span className="tm-head" style={{ left: `${(at / cycle) * 100}%` }} />
      </div>
      <div className="tm-cycleaxis">
        <span>0</span>
        <span>{t('preview.cycle', { seconds: Math.round(cycle) })}</span>
      </div>

      <div className="tm-playrow">
        <button type="button" className="btn ghost" onClick={() => setPlaying((on) => !on)}>
          {playing ? t('preview.pause') : t('preview.play')}
        </button>
        <div className="tm-chips" role="group" aria-label={t('preview.speed')}>
          {SPEEDS.map((value) => (
            <button
              key={value}
              type="button"
              className="tm-chip"
              aria-pressed={speed === value}
              onClick={() => setSpeed(value)}
            >
              {value}×
            </button>
          ))}
        </div>
        <span className="tm-hint">
          {t('preview.now', {
            seconds: Math.floor(at),
            phase: segment.phase + 1,
            name: phaseLabels[segment.phase] ?? '',
            interval: t(`preview.interval.${segment.kind}`),
          })}
        </span>
      </div>
      <p className="tm-hint">{t('preview.hint')}</p>
    </div>
  );
}
