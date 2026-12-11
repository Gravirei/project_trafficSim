import type { ServerText } from './serverText';

/**
 * An alert row as the API sends it: the English it was written with, and — for
 * every alert raised since the keys existed — the message key and the
 * parameters the console renders instead.
 */
export interface KeyedAlert {
  title?: string;
  title_key?: string | null;
  detail?: string | null;
  detail_key?: string | null;
  params?: Record<string, string | number> | null;
}

/** The title to render: the key with its parameters, or the stored English. */
export function alertTitle(row: KeyedAlert): ServerText | string {
  if (!row.title_key) return row.title ?? '';
  return { key: row.title_key, params: row.params ?? undefined, text: row.title };
}

/** The detail to render, on the same terms. */
export function alertDetail(row: KeyedAlert): ServerText | string {
  if (!row.detail_key) return row.detail ?? '';
  return { key: row.detail_key, params: row.params ?? undefined, text: row.detail };
}
