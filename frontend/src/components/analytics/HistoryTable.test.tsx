import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import type { ApiHistoryResponse, ApiHistoryRow } from '@/lib/api/types';
import { HistoryTable } from './HistoryTable';

/**
 * A window longer than the raw maximum comes back as buckets. The table shows
 * those rows as it shows any other, and says that they are averages rather
 * than single snapshots.
 *
 * The markup is rendered with the app's own react-dom, as the other card tests
 * do: the workspace hoists a second copy of React, which a renderer from there
 * cannot share with these components.
 */

vi.mock('next-intl', async () => {
  const { default: messages } = await import('@/messages/en.json');
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  const parts = nodePath.resolve(process.cwd(), 'src/messages/parts/history-windows.en.json');
  const extra = nodeFs.existsSync(parts) ? JSON.parse(nodeFs.readFileSync(parts, 'utf8')) : {};
  const table: Record<string, unknown> = {
    ...(messages as Record<string, unknown>),
    history: { ...messages.history, ...(extra.history ?? {}) },
  };
  const at = (key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
  const lookup = (key: string): string => {
    const value = at(key);
    return typeof value === 'string' ? value : key;
  };
  return {
    useTranslations: (namespace?: string) => {
      const path = (key: string): string => (namespace ? `${namespace}.${key}` : key);
      const translate = (key: string, params?: Record<string, string | number>): string =>
        lookup(path(key)).replace(/\{(\w+)\}/g, (whole: string, name: string) => {
          const value = params?.[name];
          return value === undefined ? whole : String(value);
        });
      return Object.assign(translate, {
        has: (key: string) => at(path(key)) !== undefined,
        raw: (key: string) => at(path(key)),
      });
    },
    useFormatter: () => ({
      number: (value: number, options?: Intl.NumberFormatOptions) =>
        new Intl.NumberFormat('en', options).format(value),
      dateTime: (value: Date, options?: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat('en', options).format(value),
    }),
  };
});

/** The English message a key names, from the locale file and the parts. */
function english(key: string): string {
  const parts = path.resolve(process.cwd(), 'src/messages/parts/history-windows.en.json');
  const extra = fs.existsSync(parts) ? JSON.parse(fs.readFileSync(parts, 'utf8')) : {};
  const table: Record<string, unknown> = {
    ...(en as Record<string, unknown>),
    history: { ...en.history, ...(extra.history ?? {}) },
  };
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
  return typeof value === 'string' ? value : key;
}

/** A bucket: the average queue per approach, and how many snapshots it holds. */
function row(overrides: Partial<ApiHistoryRow> = {}): ApiHistoryRow {
  return {
    id: 1,
    junction_id: 'osm-14',
    mode: 'actuated',
    recorded_at: '2026-12-11T08:00:00.000Z',
    sim_t: 120,
    phase: 0,
    interval: 'G',
    queues: [3, 1, 0, 2],
    queue_max: 3,
    queue_avg: 1.5,
    wait_avg: 12.4,
    wait_max: 30,
    served: 120,
    served_delta: 4,
    wait_interval: 11.2,
    ped_active: false,
    preempt_active: false,
    samples: 12,
    ...overrides,
  };
}

function meta(overrides: Partial<ApiHistoryResponse['meta']> = {}): ApiHistoryResponse['meta'] {
  return {
    limit: 360,
    page: 1,
    count: 2,
    hasMore: false,
    junctionId: 'osm-14',
    from: '2026-12-11T08:00:00.000Z',
    to: '2026-12-11T12:00:00.000Z',
    ...overrides,
  };
}

const ROWS = [row(), row({ id: 2, phase: 1, recorded_at: '2026-12-11T08:20:00.000Z' })];

const render = (historyMeta: ApiHistoryResponse['meta'] | null): string =>
  renderToStaticMarkup(
    <HistoryTable
      rows={ROWS}
      legs={['N', 'E', 'S', 'W']}
      selectedAt={null}
      onSelect={() => {}}
      meta={historyMeta}
      exportUrl="http://localhost:3001/api/history/export"
    />
  );

const NOTE = english('history.table.downsampled');

describe('a downsampled window', () => {
  it('says so, and still lists the buckets', () => {
    const html = render(meta({ bucketed: true, bucketSeconds: 120 }));

    expect(html).toContain(NOTE);
    expect(html).toContain('P1');
    expect(html).toContain('P2');
  });

  it('says nothing when the window came back raw', () => {
    expect(render(meta())).not.toContain(NOTE);
    expect(render(null)).not.toContain(NOTE);
  });
});
