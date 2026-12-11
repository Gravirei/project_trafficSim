/**
 * What `?junction=` names on the map and the dashboard.
 *
 * A link may carry the junction id the console uses (`osm123`) or the code an
 * operator reads (`T14`). An id always wins; a code is matched the way the
 * backend's tools match one — case and punctuation aside — and the page then
 * writes the id back into the URL, so the address bar, Back and a copied link
 * all name the same junction.
 *
 * Pure, so the rule can be tested without a browser.
 */

export interface JunctionRef {
  id: string;
  code: string;
}

/** "T14", "t14" and "T-14" are the same junction. */
export function normaliseCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export interface ResolvedJunction {
  /** The junction to open; null when the parameter is absent. */
  id: string | null;
  /** True when the parameter named a code, so the URL should be rewritten. */
  byCode: boolean;
}

/**
 * The junction a `?junction=` value names.
 *
 * A value that matches neither an id nor a code is kept as it is: the list may
 * still be loading, and the desk reports a junction that really is unknown.
 */
export function resolveJunctionParam<T extends JunctionRef>(
  value: string | null,
  junctions: readonly T[]
): ResolvedJunction {
  if (!value) return { id: null, byCode: false };
  if (junctions.some((junction) => junction.id === value)) return { id: value, byCode: false };

  const wanted = normaliseCode(value);
  const match =
    wanted === ''
      ? undefined
      : junctions.find((junction) => normaliseCode(junction.code) === wanted);
  return match ? { id: match.id, byCode: true } : { id: value, byCode: false };
}

/** The query string with `junction` set to `id`, every other parameter kept. */
export function withJunctionParam(search: string, id: string): string {
  const next = new URLSearchParams(search);
  next.set('junction', id);
  return next.toString();
}
