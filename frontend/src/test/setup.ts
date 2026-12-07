import '@testing-library/jest-dom';

/**
 * Node 22+ defines a global `localStorage` whose value is `undefined` unless
 * `--localstorage-file` is passed. Vitest skips copying any key that already
 * exists on `global`, so jsdom's real implementation never reaches the tests
 * and `window.localStorage` reads as undefined.
 *
 * Restore it from the jsdom instance vitest exposes on `globalThis`.
 */
declare global {
  var jsdom: { window: Window & typeof globalThis } | undefined;
}

for (const key of ['localStorage', 'sessionStorage'] as const) {
  if (globalThis[key] || !globalThis.jsdom) continue;
  Object.defineProperty(globalThis, key, {
    value: globalThis.jsdom.window[key],
    configurable: true,
    writable: true,
  });
}
