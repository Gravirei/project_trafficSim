/** The list's own filters, carried to a junction and back again. */
const LIST_PARAMS = ['q', 'zone', 'mode', 'need', 'sort', 'view'];

function carried(search: string): URLSearchParams {
  const current = new URLSearchParams(search);
  const query = new URLSearchParams();
  for (const key of LIST_PARAMS) {
    const value = current.get(key);
    if (value) query.set(key, value);
  }
  return query;
}

function withQuery(path: string, query: URLSearchParams): string {
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

/** The list as the reader left it. */
export function listHref(search: string): string {
  return withQuery('/app/timing', carried(search));
}

/** One junction's page, with the filters the reader had. */
export function junctionHref(code: string, search: string): string {
  return withQuery(`/app/timing/${code}`, carried(search));
}
