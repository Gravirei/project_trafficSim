'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Suspense } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import type { ApiAiMessage, ApiAssistantAction, ApiChatEvent, ApiSummary } from '@/lib/api/types';

/**
 * The assistant's state, shared by the orb, the panel and any page with an
 * "Ask AI about this" button.
 *
 * It lives above the console pages so an open panel and its conversation
 * survive navigation. Answers stream in as events, so a tool chip appears the
 * moment the model reaches for a tool and the text arrives as it is written.
 */

export interface UiTool {
  name: string;
  args: string;
  done: boolean;
  ok: boolean;
}

export interface UiProposal {
  id: string;
  title: string;
}

/**
 * A card the server built. The panel renders these; it never renders model
 * text as if it were a card.
 */
export type UiCard =
  | { kind: 'action'; action: ApiAssistantAction }
  | { kind: 'summary'; summary: ApiSummary }
  | { kind: 'navigate'; href: string; title: string; path: string }
  | {
      kind: 'refusal';
      topic: string;
      title: string;
      explanation: string;
      tabs: Array<{ label: string; tab: string }>;
    };

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools: UiTool[];
  proposals: UiProposal[];
  cards: UiCard[];
  failed?: boolean;
  /** What kind of provider failure this answer is, when it is one. */
  errorKind?: string | null;
}

export type ModelState = 'loading' | 'ready' | 'no-model';

export interface Nudge {
  id: string;
  title: string;
}

interface AgentValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  messages: UiMessage[];
  busy: boolean;
  listening: boolean;
  setListening: (listening: boolean) => void;
  /** Suggestions waiting for this account. */
  needsYou: number;
  nudge: Nudge | null;
  dismissNudge: () => void;
  modelState: ModelState;
  /** Autonomy is off, so the bot sleeps and the assistant only reads. */
  asleep: boolean;
  isAdmin: boolean;
  /** The saved model is the fake one, so the panel says so. */
  testModel: boolean;
  pageTitle: string;
  chips: string[];
  /** Opens the panel and asks. `itemId` is the inbox item the question is about. */
  ask: (question: string, opts?: { itemId?: string }) => void;
  newConversation: () => void;
  /** Announced to screen readers when an answer finishes. */
  announcement: string;
  /** Whose permissions a change would run with. */
  actingAs: string;
  /** A card changed on screen: a fix, an approval, a new period. */
  replaceCard: (messageId: string, index: number, card: UiCard) => void;
  /** A short message under the panel, for things like "Copied". */
  toast: string | null;
  notify: (message: string) => void;
}

const AgentContext = createContext<AgentValue | null>(null);

const OPEN_KEY = 'greenwave-orb-open';
const NUDGED_KEY = 'greenwave-orb-nudged';
const POLL_MS = 15_000;

const PAGES: Array<{ prefix: string; title: string; key: string }> = [
  { prefix: '/app/inbox', title: 'Agent inbox', key: 'inbox' },
  { prefix: '/app/map', title: 'Network map', key: 'map' },
  { prefix: '/app/analytics', title: 'Analytics', key: 'analytics' },
  { prefix: '/app/history', title: 'History', key: 'history' },
  { prefix: '/app/experiments', title: 'Experiments', key: 'experiments' },
  { prefix: '/app/my-junctions', title: 'My junctions', key: 'dashboard' },
  { prefix: '/app/admin/ai', title: 'AI control', key: 'ai' },
  { prefix: '/app/admin', title: 'Administration', key: 'dashboard' },
  { prefix: '/app', title: 'Dashboard', key: 'dashboard' },
];

/** Suggested questions, by page. The same set the approved demo offered. */
const CHIPS: Record<string, string[]> = {
  dashboard: ['What needs my attention?', 'Why is T14 slow?', 'Summarise the last hour'],
  inbox: ['Triage my inbox', 'Why is T14 slow?', 'What needs my attention?'],
  map: ['Which roads are congested?', 'Why is T14 slow?', 'What needs my attention?'],
  analytics: ['Explain this trend', 'Which junction got worse today?', 'Summarise the last hour'],
  history: ['What happened at 15:04?', 'Why is T14 slow?'],
  experiments: ['Design an experiment for T01 evening peak', 'Is the AI helping?'],
  ai: ['Is the AI helping?', 'What needs my attention?'],
};

function pageFor(pathname: string): { title: string; key: string } {
  const match = PAGES.find(
    (page) => pathname === page.prefix || pathname.startsWith(`${page.prefix}/`)
  );
  return match ?? { title: 'Console', key: 'dashboard' };
}

function toUiMessage(message: ApiAiMessage): UiMessage {
  return {
    id: message.id,
    role: message.role,
    text: message.content,
    tools: message.tool_calls.map((call) => ({
      name: call.name,
      args: Object.entries(call.args)
        .filter(([, value]) => typeof value !== 'object')
        .slice(0, 2)
        .map(([key, value]) => `${key}: ${String(value)}`)
        .join(', '),
      done: true,
      ok: call.ok,
    })),
    proposals: message.proposals.map((id) => ({ id, title: 'Proposal' })),
    cards: [],
  };
}

/**
 * Reports the junction in the URL. It sits inside its own Suspense boundary so
 * the console shell can still be prerendered: `useSearchParams` may only be
 * called below one.
 */
function JunctionWatcher({ onChange }: { onChange: (junction: string | null) => void }) {
  const params = useSearchParams();
  const junction = params.get('junction');

  useEffect(() => {
    onChange(junction);
  }, [junction, onChange]);

  return null;
}

export function AgentProvider({ children }: { children: ReactNode }) {
  const { api, session } = useSession();
  const pathname = usePathname();

  const [open, setOpenState] = useState(false);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [needsYou, setNeedsYou] = useState(0);
  const [nudge, setNudge] = useState<Nudge | null>(null);
  const [autonomy, setAutonomy] = useState<string>('suggest');
  const [orbEnabled, setOrbEnabled] = useState(true);
  const [testModel, setTestModel] = useState(false);
  const [modelState, setModelState] = useState<ModelState>('loading');
  const [announcement, setAnnouncement] = useState('');
  const [junctionParam, setJunctionParam] = useState<string | null>(null);
  const [junctionCode, setJunctionCode] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const isAdmin = session?.user.role === 'ADMIN';

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (typeof window !== 'undefined') window.sessionStorage.setItem(OPEN_KEY, String(next));
  }, []);

  useEffect(() => {
    setOpenState(window.sessionStorage.getItem(OPEN_KEY) === 'true');
  }, []);

  // Is there a model to talk to, and is the bot switched on at all?
  useEffect(() => {
    let cancelled = false;
    api
      .getAiStatus()
      .then((status) => {
        if (cancelled) return;
        setOrbEnabled(status.orb);
        setAutonomy(status.autonomy);
        setTestModel(status.testModel);
        setModelState(status.configured && status.orb ? 'ready' : 'no-model');
      })
      .catch(() => {
        if (!cancelled) setModelState('no-model');
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  // The badge, and the item a nudge links to.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getInboxCounts()
        .then((counts) => {
          if (!cancelled) setNeedsYou(counts.needsYou);
        })
        .catch(() => {
          // A failed poll must not take the bot down.
        });
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api]);

  // The junction the page is showing, as the code the assistant's tools take.
  useEffect(() => {
    if (!junctionParam) {
      setJunctionCode(null);
      return;
    }
    if (/^T\d{2}$/i.test(junctionParam)) {
      setJunctionCode(junctionParam.toUpperCase());
      return;
    }
    let cancelled = false;
    api
      .getJunctions()
      .then((rows) => {
        if (cancelled) return;
        const match = rows.find((row) => row.id === junctionParam);
        setJunctionCode(match?.code ?? null);
      })
      .catch(() => {
        if (!cancelled) setJunctionCode(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, junctionParam]);

  // The last conversation, so a reload does not lose the thread.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await api.getAiConversations(1);
        if (cancelled || list.length === 0) return;
        const { messages: stored } = await api.getAiConversation(list[0].id);
        if (cancelled) return;
        setConversationId(list[0].id);
        const restored = stored.map(toUiMessage);
        // Cards come back from the action rows, with their real status, never
        // from anything the model wrote.
        const actions = await api.listAiActions(list[0].id).catch(() => [] as ApiAssistantAction[]);
        if (cancelled) return;
        for (const action of actions) {
          const at = new Date(action.createdAt).getTime();
          let target = -1;
          for (let i = 0; i < restored.length; i += 1) {
            const message = restored[i];
            if (message.role !== 'assistant') continue;
            if (new Date(stored[i].created_at).getTime() <= at) target = i;
          }
          if (target === -1) {
            target = restored.map((message) => message.role).lastIndexOf('assistant');
          }
          if (target >= 0) {
            restored[target] = {
              ...restored[target],
              cards: [...restored[target].cards, { kind: 'action', action }],
            };
          }
        }
        setMessages(restored);
      } catch {
        // No history is not an error worth showing.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  const page = useMemo(() => pageFor(pathname), [pathname]);

  // One nudge per session, for an item that needs the user, never on the inbox.
  useEffect(() => {
    if (nudge || open || needsYou === 0) return;
    if (page.key === 'inbox') return;
    if (window.sessionStorage.getItem(NUDGED_KEY) === 'true') return;

    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .getInboxCounts()
        .then((counts) => {
          if (cancelled || !counts.next) return;
          window.sessionStorage.setItem(NUDGED_KEY, 'true');
          setNudge(counts.next);
        })
        .catch(() => {
          // Nothing to nudge about.
        });
    }, 2500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, needsYou, nudge, open, page.key]);

  const dismissNudge = useCallback(() => setNudge(null), []);

  const ask = useCallback(
    (question: string, opts?: { itemId?: string }) => {
      const text = question.trim();
      if (!text || busy) return;

      const userId = `u${Date.now()}`;
      const aiId = `a${Date.now()}`;
      setOpen(true);
      setMessages((prev) => [
        ...prev,
        { id: userId, role: 'user', text, tools: [], proposals: [], cards: [] },
        { id: aiId, role: 'assistant', text: '', tools: [], proposals: [], cards: [] },
      ]);
      setBusy(true);
      setAnnouncement('');

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const route = opts?.itemId ? `/app/inbox?item=${opts.itemId}` : pathname;

      const patch = (change: (message: UiMessage) => UiMessage) =>
        setMessages((prev) =>
          prev.map((message) => (message.id === aiId ? change(message) : message))
        );

      const onEvent = (event: ApiChatEvent): void => {
        if (event.type === 'meta') {
          setConversationId(event.conversationId);
        } else if (event.type === 'tool') {
          patch((message) =>
            event.phase === 'start'
              ? {
                  ...message,
                  tools: [
                    ...message.tools,
                    { name: event.name, args: event.args, done: false, ok: true },
                  ],
                }
              : {
                  ...message,
                  tools: message.tools.map((tool) =>
                    !tool.done && tool.name === event.name
                      ? { ...tool, done: true, ok: event.ok }
                      : tool
                  ),
                }
          );
        } else if (event.type === 'text') {
          patch((message) => ({ ...message, text: message.text + event.delta }));
        } else if (event.type === 'proposal') {
          patch((message) => ({
            ...message,
            proposals: [...message.proposals, { id: event.suggestionId, title: event.title }],
          }));
        } else if (event.type === 'action') {
          // The card is whatever the server says the action is now.
          void api
            .getAiAction(event.actionId)
            .then((action) =>
              patch((message) => ({
                ...message,
                cards: [...message.cards, { kind: 'action', action }],
              }))
            )
            .catch(() => {
              // A card that cannot be read is not shown rather than guessed at.
            });
        } else if (event.type === 'card' && event.cardType === 'summary') {
          patch((message) => ({
            ...message,
            cards: [...message.cards, { kind: 'summary', summary: event.payload }],
          }));
        } else if (event.type === 'navigate') {
          patch((message) => ({
            ...message,
            cards: [
              ...message.cards,
              { kind: 'navigate', href: event.href, title: event.title, path: event.path },
            ],
          }));
        } else if (event.type === 'refusal') {
          patch((message) => ({
            ...message,
            cards: [
              ...message.cards,
              {
                kind: 'refusal',
                topic: event.topic,
                title: event.title,
                explanation: event.explanation,
                tabs: event.tabs,
              },
            ],
          }));
        } else if (event.type === 'error') {
          patch((message) => ({ ...message, failed: true, errorKind: event.kind ?? null }));
        }
      };

      void api
        .streamChat(
          {
            conversationId: conversationId ?? undefined,
            message: text,
            context: { route, ...(junctionCode ? { junctionCode } : {}) },
          },
          onEvent,
          controller.signal
        )
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === 'AbortError') return;
          const reason = err instanceof Error ? err.message : 'The assistant could not be reached.';
          patch((message) => ({ ...message, text: reason, failed: true }));
        })
        .finally(() => {
          setBusy(false);
          setAnnouncement('Greenwave AI has answered.');
        });
    },
    [api, busy, conversationId, junctionCode, pathname, setOpen]
  );

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    setBusy(false);
    setConversationId(null);
    setMessages([]);
    setAnnouncement('');
  }, []);

  const replaceCard = useCallback((messageId: string, index: number, card: UiCard) => {
    setMessages((prev) =>
      prev.map((message) =>
        message.id === messageId
          ? { ...message, cards: message.cards.map((current, i) => (i === index ? card : current)) }
          : message
      )
    );
  }, []);

  const [toast, setToast] = useState<string | null>(null);
  const notify = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(timer);
  }, [toast]);

  const value = useMemo<AgentValue>(
    () => ({
      open,
      setOpen,
      messages,
      busy,
      listening,
      setListening,
      needsYou,
      nudge,
      dismissNudge,
      modelState,
      asleep: autonomy === 'off' || modelState !== 'ready' || !orbEnabled,
      isAdmin: Boolean(isAdmin),
      testModel,
      pageTitle: page.title,
      chips: CHIPS[page.key] ?? CHIPS.dashboard,
      ask,
      newConversation,
      announcement,
      actingAs: session?.user.username ?? 'admin',
      replaceCard,
      toast,
      notify,
    }),
    [
      announcement,
      ask,
      notify,
      replaceCard,
      session?.user.username,
      toast,
      autonomy,
      busy,
      dismissNudge,
      isAdmin,
      listening,
      messages,
      modelState,
      needsYou,
      newConversation,
      nudge,
      open,
      orbEnabled,
      page,
      setOpen,
      testModel,
    ]
  );

  return (
    <AgentContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        <JunctionWatcher onChange={setJunctionParam} />
      </Suspense>
    </AgentContext.Provider>
  );
}

export function useAgent(): AgentValue {
  const value = useContext(AgentContext);
  if (!value) throw new Error('useAgent must be used inside AgentProvider');
  return value;
}
