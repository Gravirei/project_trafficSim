import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from './en.json';

/**
 * A key a component asks for must exist. A missing one is not a fallback:
 * next-intl renders the key path itself, which is how the console came to
 * show "dashboard.kpiOnline" instead of a label.
 */

const SRC = path.resolve(process.cwd(), 'src');
const SCAN = ['components', 'app'];

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

function has(source: unknown, key: string): boolean {
  return (
    key.split('.').reduce<unknown>((node, part) => {
      if (typeof node !== 'object' || node === null) return undefined;
      return (node as Record<string, unknown>)[part];
    }, source) !== undefined
  );
}

const missing: string[] = [];

for (const area of SCAN) {
  for (const file of walk(path.join(SRC, area))) {
    const source = fs.readFileSync(file, 'utf8');

    // const t = useTranslations('inbox');  /  const t = await getTranslations('meta');
    // One file can hold several components binding the same name to different
    // namespaces, so a key passes if any of them has it.
    const namespaces = new Map<string, string[]>();
    for (const match of source.matchAll(
      /(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\(\s*(?:'([\w.]+)')?\s*\)/g
    )) {
      const bound = namespaces.get(match[1]) ?? [];
      bound.push(match[2] ?? '');
      namespaces.set(match[1], bound);
    }

    for (const [name, bound] of namespaces) {
      const call = new RegExp(`\\b${name}(?:\\.\\w+)?\\(\\s*'([\\w.]+)'`, 'g');
      for (const match of source.matchAll(call)) {
        const found = bound.some((namespace) =>
          has(en, namespace ? `${namespace}.${match[1]}` : match[1])
        );
        if (!found) missing.push(`${path.relative(SRC, file)}: ${bound.join('|')}.${match[1]}`);
      }
    }
  }
}

describe('the keys the components ask for', () => {
  it('all exist in the English messages', () => {
    expect(missing).toEqual([]);
  });
});
