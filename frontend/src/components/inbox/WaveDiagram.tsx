'use client';

import { useFormatter, useTranslations } from 'next-intl';

interface WaveJunction {
  code: string;
  phaseName: string;
  offsetS: number;
  greenS: number;
  distanceM: number;
}

interface WavePlan {
  road: string;
  speedKmh: number;
  cycleS: number;
  junctions: WaveJunction[];
}

/**
 * The time-space diagram for a green-wave suggestion.
 *
 * Time runs along the bottom and distance up the side, so a vehicle is a
 * diagonal line and each junction is a row: red where its corridor phase is
 * red, green where it is green. The band is that vehicle at the progression
 * speed — if the plan is right, the band crosses every row inside its green
 * bar.
 */
export function WaveDiagram({ plan }: { plan: WavePlan }) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const width = 720;
  const height = 90 + plan.junctions.length * 74;
  const left = 74;
  const right = 16;
  const top = 20;
  const bottom = 34;
  const span = plan.cycleS * 2;

  const x = (seconds: number) => left + ((width - left - right) * seconds) / span;
  const total = plan.junctions[plan.junctions.length - 1]?.distanceM || 1;
  const y = (metres: number) => top + ((height - top - bottom) * (total - metres)) / total;

  // The band is the trajectory through the junctions, as wide in time as a
  // green: anywhere inside it the vehicle reaches that junction on green. It
  // stops at the last junction, because past it there is no corridor left.
  const band = plan.junctions.map((junction) => ({
    up: `${x(junction.offsetS)},${y(junction.distanceM)}`,
    down: `${x(junction.offsetS + junction.greenS)},${y(junction.distanceM)}`,
  }));
  const bandPath = [
    `M ${band[0].up}`,
    ...band.slice(1).map((point) => `L ${point.up}`),
    ...band
      .slice()
      .reverse()
      .map((point) => `L ${point.down}`),
    'Z',
  ].join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      role="img"
      aria-label={t('wave.ariaLabel', { road: plan.road })}
      style={{ maxWidth: width }}
    >
      {/* the vehicle's path, as a band as wide as a green */}
      <path d={bandPath} fill="var(--mint)" opacity="0.16" />

      {plan.junctions.map((junction) => {
        const row = y(junction.distanceM);
        const greens = [0, 1].map((cycle) => ({
          from: junction.offsetS + cycle * plan.cycleS,
          to: junction.offsetS + cycle * plan.cycleS + junction.greenS,
        }));
        return (
          <g key={junction.code}>
            <line
              x1={left}
              x2={width - right}
              y1={row}
              y2={row}
              stroke="var(--jam)"
              strokeWidth={3}
            />
            {greens.map((green, index) => (
              <line
                key={index}
                x1={x(green.from)}
                x2={x(Math.min(span, green.to))}
                y1={row}
                y2={row}
                stroke="var(--free)"
                strokeWidth={9}
              />
            ))}
            <text x={8} y={row - 6} fontSize="11" fill="var(--ink)" fontFamily="var(--font-mono)">
              {junction.code}
            </text>
            <text x={8} y={row + 10} fontSize="10" fill="var(--ink-3)">
              {t('wave.offset', { seconds: format.number(junction.offsetS) })}
            </text>
          </g>
        );
      })}

      {/* the cycle boundary, so the repetition is readable */}
      <line
        x1={x(plan.cycleS)}
        x2={x(plan.cycleS)}
        y1={top - 6}
        y2={height - bottom + 6}
        stroke="var(--rule)"
        strokeDasharray="4 4"
      />

      {[0, 0.5, 1, 1.5, 2].map((multiple) => (
        <text
          key={multiple}
          x={x(plan.cycleS * multiple)}
          y={height - 12}
          fontSize="10"
          fill="var(--ink-3)"
          textAnchor="middle"
          fontFamily="var(--font-mono)"
        >
          {t('unit.seconds', { value: format.number(Math.round(plan.cycleS * multiple)) })}
        </text>
      ))}
    </svg>
  );
}
