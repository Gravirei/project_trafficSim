import { Fragment } from 'react';
import { getTranslations } from 'next-intl/server';

type Line = readonly [number, number, number, number];

const SHAPES: readonly { key: string; lines: readonly Line[]; ring?: boolean }[] = [
  {
    key: 'cross',
    lines: [
      [0, 50, 100, 50],
      [50, 0, 50, 100],
    ],
  },
  {
    key: 'roundabout',
    lines: [
      [50, 0, 50, 30],
      [50, 70, 50, 100],
      [0, 50, 30, 50],
      [70, 50, 100, 50],
    ],
    ring: true,
  },
  {
    key: 'y',
    lines: [
      [50, 50, 50, 100],
      [50, 50, 12, 14],
      [50, 50, 88, 14],
    ],
  },
  {
    key: 't',
    lines: [
      [0, 40, 100, 40],
      [50, 40, 50, 100],
    ],
  },
  {
    key: 'penta',
    lines: [
      [50, 50, 50, 0],
      [50, 50, 100, 38],
      [50, 50, 82, 100],
      [50, 50, 18, 100],
      [50, 50, 0, 38],
    ],
  },
];

/** Five junction geometries as pixel line icons. Static, so it renders on the server. */
export async function JunctionShapes() {
  const t = await getTranslations('marketing.shapes');

  return (
    <div className="shapes">
      {SHAPES.map(({ key, lines, ring }) => (
        <div className="shape" key={key}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            {lines.map(([x1, y1, x2, y2], i) => (
              <Fragment key={i}>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="#5163c9"
                  strokeWidth="16"
                  strokeLinecap="square"
                />
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="#a6f0e6"
                  strokeWidth="2"
                  strokeDasharray="5 5"
                />
              </Fragment>
            ))}
            {ring ? (
              <>
                <circle cx="50" cy="50" r="22" fill="none" stroke="#5163c9" strokeWidth="14" />
                <circle cx="50" cy="50" r="12" fill="#e88ac6" />
              </>
            ) : (
              <rect x="44" y="44" width="12" height="12" fill="#e88ac6" />
            )}
          </svg>
          <b>{t(`items.${key}.name`)}</b>
          <span>{t(`items.${key}.body`)}</span>
        </div>
      ))}
    </div>
  );
}
