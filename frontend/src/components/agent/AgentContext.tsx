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
import { useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { usePreferences } from '@/components/preferences/PreferencesProvider';
import type {
  ApiAiMessage,
  ApiAssistantAction,
  ApiChatEvent,
  ApiLocale,
  ApiPreferencesCard,
  ApiRefusalItem,
  ApiSummary,
  ApiText,
  ApiThemeMode,
} from '@/lib/api/types';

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
  | { kind: 'navigate'; href: string; title: ApiText; path: string; note?: ApiText }
  | { kind: 'preferences'; card: ApiPreferencesCard }
  | { kind: 'refusal'; items: ApiRefusalItem[] };

/** What the assistant changed about the reader's own console, and how to take it back. */
export interface PreferenceChange {
  locale?: ApiLocale;
  theme?: ApiThemeMode;
  previous: { locale: ApiLocale; theme: ApiThemeMode };
}

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools: UiTool[];
  proposals: UiProposal[];
  cards: UiCard[];
  /** Set on the answer that changed a setting, until it is undone. */
  preferenceChange?: PreferenceChange;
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

/**
 * The live conversation, kept outside React.
 *
 * A language change refreshes the server tree, and the console's client tree
 * comes back remounted with it: the console sits under the `[locale]` segment,
 * whose value is what changed. Module state is not remounted, so the answers
 * — cards, the settings line, a half-written reply — survive the switch.
 */
const live = {
  messages: [] as UiMessage[],
  conversationId: null as string | null,
  /** Whether the stored conversation has already been read. */
  restored: false,
};

const PAGES: Array<{ prefix: string; page: string; key: string }> = [
  { prefix: '/app/inbox', page: 'page.inbox', key: 'inbox' },
  { prefix: '/app/map', page: 'page.map', key: 'map' },
  { prefix: '/app/analytics', page: 'page.analytics', key: 'analytics' },
  { prefix: '/app/history', page: 'page.history', key: 'history' },
  { prefix: '/app/experiments', page: 'page.experiments', key: 'experiments' },
  { prefix: '/app/my-junctions', page: 'page.myJunctions', key: 'dashboard' },
  { prefix: '/app/admin/ai', page: 'page.aiControl', key: 'ai' },
  { prefix: '/app/admin', page: 'page.administration', key: 'dashboard' },
  { prefix: '/app', page: 'page.dashboard', key: 'dashboard' },
];

/** Suggested questions, by page. The same set the approved demo offered. */
const CHIPS: Record<string, string[]> = {
  dashboard: ['chip.needsAttention', 'chip.whyT14Slow', 'chip.summariseLastHour'],
  inbox: ['chip.triageInbox', 'chip.whyT14Slow', 'chip.needsAttention'],
  map: ['chip.congestedRoads', 'chip.whyT14Slow', 'chip.needsAttention'],
  analytics: ['chip.explainTrend', 'chip.worseToday', 'chip.summariseLastHour'],
  history: ['chip.whatHappened', 'chip.whyT14Slow'],
  experiments: ['chip.designExperiment', 'chip.isAiHelping'],
  ai: ['chip.isAiHelping', 'chip.needsAttention'],
};

function pageFor(pathname: string): { page: string; key: string } {
  const match = PAGES.find(
    (page) => pathname === page.prefix || pathname.startsWith(`${page.prefix}/`)
  );
  return match ?? { page: 'page.console', key: 'dashboard' };
}

function toUiMessage(message: ApiAiMessage, t: (key: string) => string): UiMessage {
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
    proposals: message.proposals.map((id) => ({ id, title: t('proposal') })),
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
  const preferences = usePreferences();
  const pathname = usePathname();
  const t = useTranslations('agent');

  // The translator of the moment with a stable identity, so an effect that only
  // reads a label does not re-run when the language changes.
  const translateRef = useRef(t);
  useEffect(() => {
    translateRef.current = t;
  }, [t]);
  const translate = useCallback((key: string) => translateRef.current(key), []);

  const [open, setOpenState] = useState(false);
  const [messages, setMessagesState] = useState<UiMessage[]>(live.messages);
  const [conversationId, setConversationIdState] = useState<string | null>(live.conversationId);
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

  /** Every write goes through the store as well, so a remount reads it back. */
  const setMessages = useCallback((change: (prev: UiMessage[]) => UiMessage[]) => {
    setMessagesState((prev) => {
      const next = change(prev);
      live.messages = next;
      return next;
    });
  }, []);

  const setConversationId = useCallback((next: string | null) => {
    live.conversationId = next;
    setConversationIdState(next);
  }, []);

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
    // Already read in this session: a remount must not replace what is on
    // screen with what the server stored.
    if (live.restored) return;
    let cancelled = false;
    (async () => {
      try {
        const list = await api.getAiConversations(1);
        if (cancelled || live.restored || list.length === 0) return;
        const { messages: stored } = await api.getAiConversation(list[0].id);
        if (cancelled || live.restored) return;
        setConversationId(list[0].id);
        const restored = stored.map((message) => toUiMessage(message, translate));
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
        setMessages(() => restored);
        live.restored = true;
      } catch {
        // No history is not an error worth showing.
      }
    })();
    return () => {
      cancelled = true;
    };
    // Deliberately not keyed on the translator: next-intl hands back a new one
    // for every locale, and re-running here would replace the live answers —
    // cards, the settings line — with the stored ones on each language change.
  }, [api, setConversationId, setMessages, translate]);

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

      // From here the thread is the reader's, not the stored one: a restore
      // still on its way must not land on top of it.
      live.restored = true;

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
        } else if (event.type === 'card' && event.cardType === 'preferences') {
          patch((message) => ({
            ...message,
            cards: [...message.cards, { kind: 'preferences', card: event.payload }],
          }));
        } else if (event.type === 'preferences') {
          // What it was, so the line under the answer can put it back.
          const previous = { locale: preferences.locale, theme: preferences.theme };
          preferences.setPreferences({
            ...(event.locale ? { locale: event.locale } : {}),
            ...(event.theme ? { theme: event.theme } : {}),
          });
          patch((message) => ({
            ...message,
            preferenceChange: {
              ...(event.locale ? { locale: event.locale } : {}),
              ...(event.theme ? { theme: event.theme } : {}),
              previous,
            },
          }));
        } else if (event.type === 'open-settings') {
          preferences.setSettingsOpen(true);
        } else if (event.type === 'navigate') {
          patch((message) => ({
            ...message,
            cards: [
              ...message.cards,
              {
                kind: 'navigate',
                href: event.href,
                title: event.title,
                path: event.path,
                note: event.note,
              },
            ],
          }));
        } else if (event.type === 'refusal') {
          patch((message) => ({
            ...message,
            cards: [...message.cards, { kind: 'refusal', items: event.items }],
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
            context: {
              route,
              ...(junctionCode ? { junctionCode } : {}),
              locale: preferences.locale,
              theme: preferences.theme,
            },
          },
          onEvent,
          controller.signal
        )
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === 'AbortError') return;
          const reason = err instanceof Error ? err.message : t('error.unreachable');
          patch((message) => ({ ...message, text: reason, failed: true }));
        })
        .finally(() => {
          setBusy(false);
          setAnnouncement(t('announce.answered'));
        });
    },
    [
      api,
      busy,
      conversationId,
      junctionCode,
      pathname,
      preferences,
      setConversationId,
      setMessages,
      setOpen,
      t,
    ]
  );

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    setBusy(false);
    setConversationId(null);
    setMessages(() => []);
    // A new thread must not be replaced by the stored one on the next mount.
    live.restored = true;
    setAnnouncement('');
  }, [setConversationId, setMessages]);

  const replaceCard = useCallback(
    (messageId: string, index: number, card: UiCard) => {
      setMessages((prev) =>
        prev.map((message) =>
          message.id === messageId
            ? {
                ...message,
                cards: message.cards.map((current, i) => (i === index ? card : current)),
              }
            : message
        )
      );
    },
    [setMessages]
  );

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
      pageTitle: t(page.page),
      chips: (CHIPS[page.key] ?? CHIPS.dashboard).map((chip) => t(chip)),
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
      t,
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
