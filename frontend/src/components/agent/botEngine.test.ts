import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBot } from './botEngine';

/**
 * The bot's motion contract: one loop for every bot, offsets that never leave
 * the approved bounds, and nothing at all when the operator has asked for less
 * motion.
 */

const SIZE = 60;

let frames: Map<number, FrameRequestCallback> = new Map();
let nextId = 1;
let unregister: Array<() => void> = [];

function step(now: number): void {
  const pending = [...frames.values()];
  frames = new Map();
  for (const callback of pending) callback(now);
}

function makeBot(left = 1000, top = 800, size = SIZE): HTMLElement {
  const el = document.createElement('span');
  el.getBoundingClientRect = () =>
    ({
      width: size,
      height: size,
      left,
      top,
      right: left + size,
      bottom: top + size,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

function pointer(x: number, y: number): void {
  // jsdom has no PointerEvent; the engine only reads the coordinates.
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y }));
}

function num(el: HTMLElement, name: string): number {
  return Number(el.style.getPropertyValue(name).replace('px', '').replace('deg', ''));
}

beforeEach(() => {
  frames = new Map();
  nextId = 1;
  unregister = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id);
  });
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: false,
    media: '(prefers-reduced-motion: reduce)',
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaQueryList);
});

afterEach(() => {
  for (const stop of unregister) stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the bot engine', () => {
  it('runs one loop for every bot on the page', () => {
    unregister.push(registerBot(makeBot(), true));
    expect(frames.size).toBe(1);

    unregister.push(registerBot(makeBot(200, 200), true));
    expect(frames.size).toBe(1);

    step(performance.now());
    // One frame in, one frame requested out — still a single loop.
    expect(frames.size).toBe(1);
  });

  it('keeps the eyes and the body inside the approved bounds', () => {
    const el = makeBot();
    unregister.push(registerBot(el, true));

    // Straight to the left of the bot and far past the 260 px reach, so the
    // direction is purely horizontal and the offsets sit on their bounds.
    pointer(0, 830);
    const now = performance.now();
    for (let i = 0; i < 120; i++) step(now + i * 16);

    expect(Math.abs(num(el, '--ex'))).toBeLessThanOrEqual(SIZE * 0.13 + 0.01);
    expect(Math.abs(num(el, '--ey'))).toBeLessThanOrEqual(SIZE * 0.1 + 0.01);
    expect(Math.abs(num(el, '--ry'))).toBeLessThanOrEqual(24.01);
    expect(Math.abs(num(el, '--rx'))).toBeLessThanOrEqual(18.01);
    // At full reach it settles on the bound rather than overshooting it.
    expect(Math.abs(num(el, '--ex'))).toBeGreaterThan(SIZE * 0.13 * 0.9);
    expect(Math.abs(num(el, '--ry'))).toBeGreaterThan(24 * 0.9);
    expect(Math.abs(num(el, '--ey'))).toBeLessThan(0.1);
  });

  it('scales the offset by how far the pointer is', () => {
    const near = makeBot();
    const far = makeBot(2000, 800);
    unregister.push(registerBot(near, true), registerBot(far, true));

    // 100 px away from `near`, and 2000 px away from `far`, both to the left.
    pointer(900, 830);
    const now = performance.now();
    for (let i = 0; i < 120; i++) step(now + i * 16);

    expect(Math.abs(num(far, '--ex'))).toBeGreaterThan(Math.abs(num(near, '--ex')));
    // Inside the reach the offset is a fraction of the bound, not all of it.
    expect(Math.abs(num(near, '--ex'))).toBeLessThan(SIZE * 0.13 * 0.6);
  });

  it('stops tracking when the bot is not one of the tracking ones', () => {
    const el = makeBot();
    unregister.push(registerBot(el, false));

    pointer(0, 0);
    const now = performance.now();
    for (let i = 0; i < 30; i++) step(now + i * 16);

    expect(el.style.getPropertyValue('--ex')).toBe('');
  });

  it('does nothing at all when reduced motion is asked for', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaQueryList);

    const el = makeBot();
    unregister.push(registerBot(el, true));

    pointer(0, 0);
    step(performance.now());

    expect(frames.size).toBe(0);
    expect(el.style.getPropertyValue('--ex')).toBe('');
  });

  it('stops the loop when the last bot goes away', () => {
    const el = makeBot();
    const stop = registerBot(el, true);
    expect(frames.size).toBe(1);
    stop();
    step(performance.now());
    expect(frames.size).toBe(0);
  });
});
