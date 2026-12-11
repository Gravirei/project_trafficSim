/**
 * Text the API sends to the console: a message key with its parameters, never
 * a sentence on its own. The English sentence travels with it, because the
 * audit log, the CSV and the model all still read English, and so does a row
 * written before the keys existed.
 */

export interface I18nText {
  key: string;
  params?: Record<string, string | number>;
  /** The English sentence this replaces. */
  text?: string;
}

/** Builds the wire shape, leaving `params` out when there are none. */
export function text(
  key: string,
  english: string,
  params?: Record<string, string | number>
): I18nText {
  return {
    key,
    ...(params && Object.keys(params).length > 0 ? { params } : {}),
    text: english,
  };
}

/** Every key in a nested key map, for the test that checks the message files. */
export function flattenKeys(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (typeof node !== 'object' || node === null) return [];
  return Object.values(node).flatMap(flattenKeys);
}
