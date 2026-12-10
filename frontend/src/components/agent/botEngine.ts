/**
 * The bot's motion, in one place.
 *
 * Every bot on the page — the floating button, the panel header, the hello
 * screen, the AI control hero — is driven by a single requestAnimationFrame
 * loop rather than one loop each. The loop only writes CSS variables, so
 * React never re-renders per frame.
 *
 * The numbers are the approved demo's: eye offset up to 13% of the bot's size
 * across and 10% down, a body turn of up to ±24° about Y and ±18° about X,
 * both scaled by how far the cursor is and capped at 260 px, smoothed at 0.16.
 * After 4.5 s without the pointer moving the bot looks around on its own, at
 * 0.06, picking a new point every 1.2–3 s.
 */

interface Bot {
  el: HTMLElement;
  track: boolean;
  s: { ex: number; ey: number; rx: number; ry: number };
}

const IDLE_AFTER_MS = 4500;
const REACH_PX = 260;
const EYE_X = 0.13;
const EYE_Y = 0.1;
const TURN_Y = 24;
const TURN_X = 18;
const FOLLOW = 0.16;
const WANDER_FOLLOW = 0.06;
const BLINK_MIN_MS = 2200;
const BLINK_SPREAD_MS = 3600;
const BLINK_MS = 130;
const DOUBLE_BLINK_CHANCE = 0.2;

const bots = new Set<Bot>();

let raf = 0;
let blinkTimer: ReturnType<typeof setTimeout> | null = null;
let bound = false;
let mx = 0;
let my = 0;
let moved = 0;
let wander: { x: number; y: number; until: number } | null = null;

function reducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function onPointerMove(event: PointerEvent): void {
  mx = event.clientX;
  my = event.clientY;
  moved = performance.now();
  wander = null;
}

function onPointerLeave(): void {
  moved = 0;
}

function frame(now: number): void {
  // A frame can still arrive after the last bot has gone; there is nothing to
  // drive, so the loop ends here rather than restarting itself.
  if (bots.size === 0) {
    raf = 0;
    return;
  }

  const idle = now - moved > IDLE_AFTER_MS;
  if (idle && (!wander || now > wander.until)) {
    wander = {
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight * 0.8,
      until: now + 1200 + Math.random() * 1800,
    };
  }

  for (const bot of bots) {
    if (!bot.track) continue;
    const rect = bot.el.getBoundingClientRect();
    // A hidden bot has no size, and nothing to aim.
    if (!rect.width) continue;

    const size = rect.width;
    const cx = rect.left + size / 2;
    const cy = rect.top + size / 2;
    const target = wander ?? { x: mx, y: my };
    const dx = target.x - cx;
    const dy = target.y - cy;
    const distance = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, distance / REACH_PX);
    const ux = (dx / distance) * reach;
    const uy = (dy / distance) * reach;
    const follow = idle ? WANDER_FOLLOW : FOLLOW;
    const s = bot.s;

    s.ex += (ux * size * EYE_X - s.ex) * follow;
    s.ey += (uy * size * EYE_Y - s.ey) * follow;
    s.ry += (ux * TURN_Y - s.ry) * follow;
    s.rx += (-uy * TURN_X - s.rx) * follow;

    bot.el.style.setProperty('--ex', `${s.ex.toFixed(2)}px`);
    bot.el.style.setProperty('--ey', `${s.ey.toFixed(2)}px`);
    bot.el.style.setProperty('--ry', `${s.ry.toFixed(2)}deg`);
    bot.el.style.setProperty('--rx', `${s.rx.toFixed(2)}deg`);
  }

  raf = requestAnimationFrame(frame);
}

function blink(): void {
  blinkTimer = setTimeout(
    () => {
      const elements = [...bots].map((bot) => bot.el);
      const twice = Math.random() < DOUBLE_BLINK_CHANCE;
      const close = (after: number) =>
        setTimeout(() => elements.forEach((el) => el.classList.remove('blink')), after);

      elements.forEach((el) => el.classList.add('blink'));
      close(BLINK_MS);
      if (twice) {
        setTimeout(() => {
          elements.forEach((el) => el.classList.add('blink'));
          close(120);
        }, 260);
      }
      blink();
    },
    BLINK_MIN_MS + Math.random() * BLINK_SPREAD_MS
  );
}

function start(): void {
  if (!bound) {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave);
    bound = true;
  }
  // One loop for every bot: a second registration must not start a second one.
  if (!raf && !reducedMotion()) raf = requestAnimationFrame(frame);
  if (!blinkTimer) blink();
}

function stop(): void {
  if (bound) {
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerleave', onPointerLeave);
    bound = false;
  }
  cancelAnimationFrame(raf);
  raf = 0;
  if (blinkTimer) clearTimeout(blinkTimer);
  blinkTimer = null;
}

/**
 * Adds a bot to the shared loop and returns the function that removes it.
 * With `track` false — the mini bots inside buttons — it still blinks, but
 * never follows the pointer.
 */
export function registerBot(el: HTMLElement, track: boolean): () => void {
  const bot: Bot = { el, track: track && !reducedMotion(), s: { ex: 0, ey: 0, rx: 0, ry: 0 } };
  bots.add(bot);
  start();
  return () => {
    bots.delete(bot);
    if (bots.size === 0) stop();
  };
}

/** Whether the operator has asked for less motion. */
export function prefersReducedMotion(): boolean {
  return reducedMotion();
}
