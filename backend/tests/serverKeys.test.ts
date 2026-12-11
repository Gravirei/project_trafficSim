import fs from 'node:fs';
import path from 'node:path';
import { SERVER_KEYS } from '../src/lib/i18n/keys';

/**
 * The keys the backend can send have to exist in the console's English
 * messages. The frontend parity test then holds ja, zh and ko to the same key
 * set, so a key that exists in English exists everywhere.
 */

const EN = path.resolve(__dirname, '../../frontend/src/messages/en.json');

function has(source: unknown, key: string): boolean {
  return (
    key.split('.').reduce<unknown>((node, part) => {
      if (typeof node !== 'object' || node === null) return undefined;
      return (node as Record<string, unknown>)[part];
    }, source) !== undefined
  );
}

describe('the keys the backend can emit', () => {
  const english = JSON.parse(fs.readFileSync(EN, 'utf8')) as unknown;

  it('is not empty', () => {
    expect(SERVER_KEYS.length).toBeGreaterThan(0);
  });

  it('all live under the server namespace', () => {
    expect(SERVER_KEYS.filter((key) => !key.startsWith('server.'))).toEqual([]);
  });

  it('all exist in the English messages', () => {
    expect(SERVER_KEYS.filter((key) => !has(english, key))).toEqual([]);
  });

  it('has no duplicates', () => {
    expect(SERVER_KEYS.length).toBe(new Set(SERVER_KEYS).size);
  });
});
