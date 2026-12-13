import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import { NavCard } from './NavCard';
import type { ApiText } from '@/lib/api/types';

/**
 * The card has to say whether the page it opened actually arrived. Saying
 * "Opening…" for ever, as it used to, tells the operator nothing.
 *
 * The tree is rendered with the app's own react-dom, as the other card tests
 * do: the workspace hoists a second copy of React to the root, which a DOM
 * renderer from there cannot share with these components. Here the effects and
 * the timers matter, so the card is mounted with createRoot and driven with
 * act, and `next/navigation` is mocked so a test can move the page.
 *
 * The card's own labels come from the message files, so the render reads the
 * real English ones. next-intl is mocked for the same reason as the second copy
 * of React: its hooks cannot be shared with this render.
 */

const OPEN_AFTER_MS = 2400;
const ARRIVE_AFTER_MS = 5000;

/** Where the mocked router says the person is. */
const nav = vi.hoisted(() => ({
  pathname: '/app',
  search: '',
  push: vi.fn(),
}));

vi.mock('next/navigation', () => {
  // One router for every render, so an effect that depends on it does not
  // restart on each one.
  const router = { push: nav.push, replace: vi.fn(), back: vi.fn() };
  return {
    usePathname: () => nav.pathname,
    useSearchParams: () => new URLSearchParams(nav.search),
    useRouter: () => router,
  };
});

vi.mock('@/components/auth/SessionProvider', () => {
  const api = { getJunctions: () => Promise.resolve([{ id: 'osm-14', code: 'T14' }]) };
  return { useSession: () => ({ api, status: 'ready' }) };
});

vi.mock('next-intl', async () => {
  const { default: messages } = await import('@/messages/en.json');
  const table: Record<string, unknown> = messages;
  const at = (key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], table);
  const lookup = (key: string): string => {
    const value = at(key);
    return typeof value === 'string' ? value : key;
  };
  return {
    // The namespace is left out for the text the API sends, which is keyed
    // from the root; `has` and `raw` are what `useServerText` reads.
    useLocale: () => 'en',
    useTranslations: (namespace?: string) => {
      const path = (key: string): string => (namespace ? `${namespace}.${key}` : key);
      const translate = (key: string, params?: Record<string, string | number>): string =>
        lookup(path(key)).replace(/\{(\w+)\}/g, (whole: string, name: string) => {
          const value = params?.[name];
          return value === undefined ? whole : String(value);
        });
      return Object.assign(translate, {
        has: (key: string) => at(path(key)) !== undefined,
        raw: (key: string) => at(path(key)),
      });
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A link that carries the code an operator reads, not the id the page writes. */
const HREF = '/app/map?junction=T14';
const NOTE: ApiText = {
  key: 'server.assistant.nav.historyJunction',
  params: { code: 'T14' },
  text: 'History · T14',
};

let container: HTMLDivElement;
let root: Root;

/** Mounts the card, or renders it again with the same state and new props. */
function draw(overrides: Partial<ComponentProps<typeof NavCard>> = {}): void {
  const props: ComponentProps<typeof NavCard> = {
    title: 'Network map',
    path: HREF,
    href: HREF,
    note: NOTE,
    onToast: () => {},
    ...overrides,
  };
  act(() => {
    root.render(<NavCard {...props} />);
  });
}

/** Lets the junction list the card asked for come back. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const status = (): string => container.querySelector('.axc-cf .hint')?.textContent ?? '';
const buttons = (): Array<string | null> =>
  [...container.querySelectorAll('.axc-cf button')].map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  nav.pathname = '/app';
  nav.search = '';
  nav.push.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
});

describe('the card', () => {
  it('still shows the page it names, its path and the note', async () => {
    draw();
    await settle();

    expect(container.querySelector('.axc-cb')?.textContent).toContain('Network map');
    expect(container.querySelector('.axc-path')?.textContent).toBe(HREF);
    expect(container.querySelector('.axc-note')?.textContent).toBe('History · T14');
  });

  it('goes from opening to opened when the page arrives', async () => {
    draw();
    await settle();

    expect(status()).toBe(en.agent.nav.opensSoon);

    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS);
    });

    expect(nav.push).toHaveBeenCalledWith(HREF);
    expect(status()).toBe(en.agent.nav.opening);

    // The map writes the id back into the URL for a link that carried the code.
    nav.pathname = '/app/map';
    nav.search = 'junction=osm-14';
    draw();

    expect(status()).toBe(en.agent.nav.opened);
    expect(container.querySelector('.axc-cf .hint')?.className).toContain('ok');
    expect(container.querySelector('.axc-bar')?.className).toContain('full');
    expect(buttons()).toEqual([en.agent.nav.openAgain]);
    expect(container.querySelector('.axc-cf button')?.className).toBe('btn ghost');
  });

  it('says the page did not open five seconds after the push', async () => {
    draw();
    await settle();

    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS);
    });
    expect(status()).toBe(en.agent.nav.opening);

    act(() => {
      vi.advanceTimersByTime(ARRIVE_AFTER_MS);
    });

    expect(status()).toBe(en.agent.nav.failed);
    expect(buttons()).toContain(en.agent.nav.openNow);
  });

  it('says the person is already on the page, and never pushes', async () => {
    nav.pathname = '/app/map';
    nav.search = 'junction=T14';
    draw();
    await settle();

    expect(status()).toBe(en.agent.nav.alreadyHere);

    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS + ARRIVE_AFTER_MS);
    });

    expect(nav.push).not.toHaveBeenCalled();
    expect(status()).toBe(en.agent.nav.alreadyHere);
  });

  it('stays opened when the person moves on', async () => {
    draw();
    await settle();
    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS);
    });

    nav.pathname = '/app/map';
    nav.search = 'junction=osm-14';
    draw();
    expect(status()).toBe(en.agent.nav.opened);

    nav.pathname = '/app';
    nav.search = '';
    draw();

    expect(status()).toBe(en.agent.nav.opened);
  });

  it('counts a page that consumed the parameter it asked for as arrived', async () => {
    const href = '/app/timing/osm-14?edit=1';
    draw({ path: '/app/timing/osm-14', href });
    await settle();

    // The timing page takes `edit` out of the URL once the editor is open, so
    // the card must not wait for a parameter that is never going to be there.
    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS);
    });
    expect(nav.push).toHaveBeenCalledWith(href);

    nav.pathname = '/app/timing/osm-14';
    nav.search = '';
    draw({ path: '/app/timing/osm-14', href });

    expect(status()).toBe(en.agent.nav.opened);
  });

  it('arrives at a timing page that was asked for without the editor', async () => {
    const href = '/app/timing/osm-14';
    draw({ path: '/app/timing/osm-14', href });
    await settle();

    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS);
    });
    expect(nav.push).toHaveBeenCalledWith(href);

    nav.pathname = '/app/timing/osm-14';
    nav.search = '';
    draw({ path: '/app/timing/osm-14', href });

    expect(status()).toBe(en.agent.nav.opened);
  });

  it('still opens the editor for a person already on that junction', async () => {
    const href = '/app/timing/osm-14?edit=1';
    nav.pathname = '/app/timing/osm-14';
    nav.search = '';
    draw({ path: '/app/timing/osm-14', href });
    await settle();

    expect(status()).toBe(en.agent.nav.opensSoon);

    act(() => {
      vi.advanceTimersByTime(OPEN_AFTER_MS);
    });
    expect(nav.push).toHaveBeenCalledWith(href);
  });

  it('gives each card its own title id', () => {
    act(() => {
      root.render(
        <>
          <NavCard title="Network map" path={HREF} href={HREF} onToast={() => {}} />
          <NavCard title="History" path="/app/history" href="/app/history" onToast={() => {}} />
        </>
      );
    });

    const sections = [...container.querySelectorAll('section[aria-labelledby]')];
    const ids = sections.map((section) => section.getAttribute('aria-labelledby'));

    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    for (const section of sections) {
      const id = section.getAttribute('aria-labelledby');
      const label = [...section.querySelectorAll('b')].find((bold) => bold.id === id);
      expect(label?.textContent).toBe(en.agent.nav.openPage);
    }
  });
});
