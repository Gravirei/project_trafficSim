import { cn } from '@/lib/utils';

type Lamp = 'red' | 'amber' | 'green' | 'off';

const LAMP_FILL: Record<Lamp, string> = {
  red: 'var(--fault)',
  amber: 'var(--warn)',
  green: 'var(--ok)',
  off: 'var(--hair2)',
};

/**
 * Signal head. Lit lamps use the signal palette directly; the housing is a
 * hairline outline so the illustration stays flat like the rest of the page.
 *
 * Decorative: the adjacent heading or caption always states what the signal
 * is showing, so this is hidden from assistive technology rather than given a
 * label that would have to be translated.
 */
export function Signal({ lit, className }: { lit: Lamp; className?: string }) {
  const lamps: Lamp[] = ['red', 'amber', 'green'];
  return (
    <svg viewBox="0 0 88 232" className={cn('w-auto', className)} aria-hidden="true">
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
      {lamps.map((lamp, i) => {
        const active = lamp === lit;
        return (
          <circle
            key={lamp}
            cx="44"
            cy={48 + i * 68}
            r="22"
            fill={active ? LAMP_FILL[lamp] : 'none'}
            stroke={active ? LAMP_FILL[lamp] : 'var(--hair2)'}
            strokeWidth="1.5"
          />
        );
      })}
    </svg>
  );
}
