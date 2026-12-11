import { describe, expect, it } from 'vitest';
import { normaliseCode, resolveJunctionParam, withJunctionParam } from './junctionParam';

/**
 * A link may carry the code an operator reads rather than the id the console
 * uses. The page must open that junction, and write the id back into the URL
 * so the address bar, Back and a copied link all name the same junction.
 */

const JUNCTIONS = [
  { id: 'osm-1', code: 'T01' },
  { id: 'osm-14', code: 'T14' },
];

describe('a code in ?junction=', () => {
  it('is resolved to that junction, and asks for the URL to be replaced', () => {
    expect(resolveJunctionParam('T14', JUNCTIONS)).toEqual({ id: 'osm-14', byCode: true });
  });

  it('is matched however it was typed', () => {
    expect(resolveJunctionParam('t14', JUNCTIONS)).toEqual({ id: 'osm-14', byCode: true });
    expect(resolveJunctionParam('T-14', JUNCTIONS)).toEqual({ id: 'osm-14', byCode: true });
    expect(resolveJunctionParam('  T14 ', JUNCTIONS)).toEqual({ id: 'osm-14', byCode: true });
  });

  it('gives way to an id', () => {
    expect(resolveJunctionParam('osm-1', JUNCTIONS)).toEqual({ id: 'osm-1', byCode: false });
  });

  it('leaves a value that names nothing alone, so the desk can report it', () => {
    expect(resolveJunctionParam('osm-9', JUNCTIONS)).toEqual({ id: 'osm-9', byCode: false });
    expect(resolveJunctionParam('T99', JUNCTIONS)).toEqual({ id: 'T99', byCode: false });
  });

  it('opens nothing when the parameter is absent', () => {
    expect(resolveJunctionParam(null, JUNCTIONS)).toEqual({ id: null, byCode: false });
  });

  it('keeps the parameter as it is while the junctions are still loading', () => {
    expect(resolveJunctionParam('T14', [])).toEqual({ id: 'T14', byCode: false });
  });
});

describe('the URL the page replaces', () => {
  it('carries the id and keeps every other parameter', () => {
    const query = withJunctionParam('junction=T14&from=2026-12-09T15%3A00&sev=critical', 'osm-14');
    const next = new URLSearchParams(query);

    expect(next.get('junction')).toBe('osm-14');
    expect(next.get('from')).toBe('2026-12-09T15:00');
    expect(next.get('sev')).toBe('critical');
  });

  it('writes the parameter when the link carried none', () => {
    expect(withJunctionParam('', 'osm-14')).toBe('junction=osm-14');
  });
});

describe('normaliseCode', () => {
  it('ignores case and punctuation', () => {
    expect(normaliseCode('t-14')).toBe('T14');
    expect(normaliseCode(' T 14 ')).toBe('T14');
  });
});
