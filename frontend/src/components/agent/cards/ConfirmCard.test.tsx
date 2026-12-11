import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmCard } from './ConfirmCard';
import type { ApiAssistantAction } from '@/lib/api/types';

/**
 * A card restored from a conversation is whatever the server says the action
 * is now. An expired one must offer nothing to press.
 *
 * The markup is rendered with the app's own react-dom: the workspace hoists a
 * second copy of React to the root, which a DOM renderer from there cannot
 * share with these components.
 *
 * The card's own labels come from the message files, so the render reads the
 * real English ones. next-intl's provider is not used: it comes from the
 * workspace's second copy of React, which cannot share hooks with this render.
 */

vi.mock('@/components/auth/SessionProvider', () => ({
  useSession: () => ({ api: {} }),
}));

vi.mock('next-intl', async () => {
  const { default: messages } = await import('@/messages/en.json');
  const lookup = (key: string): string => {
    const value = key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], messages);
    return typeof value === 'string' ? value : key;
  };
  return {
    useTranslations: (namespace: string) => (key: string) => lookup(`${namespace}.${key}`),
  };
});

function action(status: ApiAssistantAction['status']): ApiAssistantAction {
  return {
    id: '5',
    conversationId: '29',
    userId: 1,
    kind: 'invite_maintainer',
    level: 1,
    params: { username: 'tanvir.ahmed' },
    preview: {
      title: 'Invite a maintainer',
      verb: 'Create invite',
      rows: [{ label: 'Username', before: '—', after: 'tanvir.ahmed' }],
      checks: [{ level: 'ok', text: 'Username “tanvir.ahmed” is free.' }],
      undoable: false,
      doneNote: 'Invite expires in 48 h. Recorded in the audit log.',
    },
    status,
    createdAt: '2026-12-11T05:24:58.670Z',
    expiresAt: '2026-12-11T05:39:58.670Z',
    decidedBy: null,
    decidedAt: null,
    result: null,
    undo: null,
    undoneAt: null,
  };
}

const render = (status: ApiAssistantAction['status']): string =>
  renderToStaticMarkup(
    <ConfirmCard action={action(status)} onChange={() => {}} onToast={() => {}} />
  );

describe('a restored card', () => {
  it('shows an expired action as expired, with no Approve button', () => {
    const html = render('expired');

    expect(html).toContain('Expired');
    expect(html).toContain('This card was not approved in time. Ask again.');
    expect(html).not.toContain('Create invite');
    expect(html).not.toContain('<button');
  });

  it('still offers the button while the action is pending', () => {
    const html = render('pending');

    expect(html).toContain('<button');
    expect(html).toContain('Create invite');
    expect(html).not.toContain('Expired');
  });
});
