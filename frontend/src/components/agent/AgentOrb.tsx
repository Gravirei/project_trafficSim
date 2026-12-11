'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { usePreferences } from '@/components/preferences/PreferencesProvider';
import { BotFace, type BotExpression } from './BotFace';
import { useAgent, type UiMessage } from './AgentContext';
import { renderMarkdown } from './markdown';
import { ConfirmCard } from './cards/ConfirmCard';
import { NavCard } from './cards/NavCard';
import { PreferencesCard } from './cards/PreferencesCard';
import { RefusalCard } from './cards/RefusalCard';
import { SummaryCard } from './cards/SummaryCard';
import './cards/cards.css';

/**
 * The floating bot and its chat panel, mounted once in the console shell so it
 * is on every page. The bot only ever reads and proposes: a proposal is a card
 * that links to the Agent inbox, where a person decides.
 */

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** Failures the operator can fix in AI control. */
const FIXABLE = new Set(['auth', 'credits', 'model']);

const WIDE_KEY = 'greenwave-orb-wide';

function Answer({ message, onNavigate }: { message: UiMessage; onNavigate: () => void }) {
  const { replaceCard, notify } = useAgent();
  const { setPreferences } = usePreferences();
  const t = useTranslations('agent');
  const tTheme = useTranslations('theme');
  const tLocale = useTranslations('locale');
  const [undone, setUndone] = useState(false);

  const change = message.preferenceChange && !undone ? message.preferenceChange : null;
  const what = change
    ? [change.locale ? tLocale(change.locale) : null, change.theme ? tTheme(change.theme) : null]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div className={cn('om ai', message.failed && 'failed')}>
      {message.tools.length > 0 && (
        <div className="used">
          {message.tools.map((tool, index) => (
            <span
              key={`${tool.name}-${index}`}
              className={cn(!tool.done && 'running', tool.done && !tool.ok && 'refused')}
            >
              {tool.name}
              {tool.args ? `(${tool.args})` : '()'}
            </span>
          ))}
        </div>
      )}
      {message.text ? (
        <div className="txt">{renderMarkdown(message.text)}</div>
      ) : (
        <div className="dots" aria-label={t('panel.thinking')}>
          <span />
          <span />
          <span />
        </div>
      )}
      {message.failed && FIXABLE.has(message.errorKind ?? '') && (
        <div className="acts">
          <Link href="/app/admin/ai?tab=model" onClick={onNavigate}>
            {t('panel.openAiControl')}
          </Link>
        </div>
      )}
      {message.proposals.length > 0 && (
        <div className="acts">
          {message.proposals.map((proposal) => (
            <Link key={proposal.id} href={`/app/inbox?folder=need&item=s:${proposal.id}`}>
              {t('panel.reviewInbox')}
            </Link>
          ))}
        </div>
      )}
      {change && (
        <div className="axc-prefline">
          <span>{t('preferences.changed', { what })}</span>
          <button
            type="button"
            onClick={() => {
              setPreferences(change.previous);
              setUndone(true);
            }}
          >
            {t('preferences.undo')}
          </button>
        </div>
      )}
      {message.cards.length > 0 && (
        <div className="axc">
          {message.cards.map((card, index) => {
            if (card.kind === 'action') {
              return (
                <ConfirmCard
                  key={`action-${card.action.id}`}
                  action={card.action}
                  onChange={(next) =>
                    replaceCard(message.id, index, { kind: 'action', action: next })
                  }
                  onToast={notify}
                />
              );
            }
            if (card.kind === 'summary') {
              return (
                <SummaryCard
                  key={`summary-${index}`}
                  summary={card.summary}
                  onSummary={(next) =>
                    replaceCard(message.id, index, { kind: 'summary', summary: next })
                  }
                  onToast={notify}
                />
              );
            }
            if (card.kind === 'preferences') {
              return <PreferencesCard key={`preferences-${index}`} card={card.card} />;
            }
            if (card.kind === 'navigate') {
              return (
                <NavCard
                  key={`nav-${index}`}
                  title={card.title}
                  path={card.path}
                  href={card.href}
                  note={card.note}
                  onToast={notify}
                />
              );
            }
            return <RefusalCard key={`refusal-${index}`} items={card.items} />;
          })}
        </div>
      )}
    </div>
  );
}

export function AgentOrb() {
  const {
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
    asleep,
    isAdmin,
    testModel,
    pageTitle,
    chips,
    ask,
    newConversation,
    announcement,
    actingAs,
    toast,
  } = useAgent();
  const t = useTranslations('agent');

  const [hovered, setHovered] = useState(false);
  const [afterAnswer, setAfterAnswer] = useState(false);
  const [alerted, setAlerted] = useState(false);
  const [hopping, setHopping] = useState(false);
  const [wide, setWideState] = useState(false);

  // The panel's width is kept beside its open state, so a language change —
  // which remounts the console's client tree — does not snap it back.
  useEffect(() => {
    setWideState(window.sessionStorage.getItem(WIDE_KEY) === 'true');
  }, []);

  const setWide = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setWideState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      window.sessionStorage.setItem(WIDE_KEY, String(value));
      return value;
    });
  }, []);
  const [input, setInput] = useState('');
  const [canSpeak, setCanSpeak] = useState(false);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasBusy = useRef(false);
  const wasOpen = useRef(false);

  const usable = modelState === 'ready';

  const expression: BotExpression = listening
    ? 'surprised'
    : busy
      ? 'think'
      : afterAnswer
        ? 'happy'
        : hovered
          ? 'happy'
          : alerted
            ? 'alert'
            : asleep
              ? 'sleep'
              : 'neutral';

  const hop = useCallback(() => {
    setHopping(true);
    if (hopTimer.current) clearTimeout(hopTimer.current);
    hopTimer.current = setTimeout(() => setHopping(false), 520);
  }, []);

  useEffect(
    () => () => {
      if (hopTimer.current) clearTimeout(hopTimer.current);
    },
    []
  );

  // A moment of happiness once an answer has landed.
  useEffect(() => {
    if (wasBusy.current && !busy) {
      setAfterAnswer(true);
      const timer = setTimeout(() => setAfterAnswer(false), 1400);
      wasBusy.current = busy;
      return () => clearTimeout(timer);
    }
    if (busy) setAfterAnswer(false);
    wasBusy.current = busy;
  }, [busy]);

  // The bot hops and looks alarmed for a moment when it has something to say.
  useEffect(() => {
    if (!nudge) return;
    hop();
    setAlerted(true);
    const timer = setTimeout(() => setAlerted(false), 2600);
    return () => clearTimeout(timer);
  }, [hop, nudge]);

  // Focus follows the panel: into the input on open, back to the bot on close.
  useEffect(() => {
    if (open && !wasOpen.current) {
      const timer = setTimeout(() => inputRef.current?.focus(), 60);
      wasOpen.current = open;
      return () => clearTimeout(timer);
    }
    if (!open && wasOpen.current) buttonRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // Keep the newest message in view.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const speech = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    setCanSpeak(Boolean(speech.SpeechRecognition || speech.webkitSpeechRecognition));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        setOpen(!open);
      } else if (event.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const speak = useCallback(() => {
    const speech = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
    if (!Ctor || listening) return;

    const recognition = new Ctor();
    recognition.lang = document.documentElement.lang || 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript;
      if (text) ask(text);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    setListening(true);
    recognition.start();
  }, [ask, listening, setListening]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = input.trim();
    if (!text || !usable) return;
    setInput('');
    ask(text);
  };

  return (
    <>
      <p className="sr-only" role="status">
        {announcement}
      </p>

      {nudge && !open && (
        <div className="orb-nudge" role="status">
          <span>
            {t.rich('nudge.needsDecision', {
              title: nudge.title,
              b: (chunks) => <b>{chunks}</b>,
            })}
          </span>
          <button
            type="button"
            className="x"
            aria-label={t('nudge.dismiss')}
            onClick={dismissNudge}
          >
            ×
          </button>
          <Link href={`/app/inbox?folder=need&item=s:${nudge.id}`} onClick={dismissNudge}>
            {t('panel.reviewInbox')} →
          </Link>
        </div>
      )}

      <section
        className={cn('orb-panel', wide && 'wide')}
        hidden={!open}
        aria-label={t('panel.title')}
      >
        <div className="orb-head">
          <BotFace size={26} expression={expression} />
          <span className="t">{t('panel.title')}</span>
          {testModel && (
            <span className="ctx testmodel" title={t('panel.testModelHint')}>
              {t('panel.testModel')}
            </span>
          )}
          <span className="ctx">{t('panel.onPage', { page: pageTitle })}</span>
          <span className="sp" />
          <span className="ctx who" title={t('panel.actingAsHint')}>
            {t.rich('panel.actingAs', {
              name: actingAs,
              b: (chunks) => <b>{chunks}</b>,
            })}
          </span>
          <button
            type="button"
            onClick={newConversation}
            title={t('panel.newConversation')}
            aria-label={t('panel.newConversation')}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setWide((prev) => !prev)}
            title={wide ? t('panel.collapse') : t('panel.expand')}
            aria-label={wide ? t('panel.collapse') : t('panel.expand')}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="M10 2h4v4M6 14H2v-4M14 2l-5 5M2 14l5-5" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            title={t('panel.closeWithEsc')}
            aria-label={t('panel.close')}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M3 3l10 10M13 3L3 13" />
            </svg>
          </button>
        </div>

        <div className="orb-msgs" ref={listRef}>
          {!usable && (
            <div className="orb-hello">
              <BotFace size={74} expression={expression} />
              {isAdmin ? (
                <>
                  <h3>{t('hello.connectTitle')}</h3>
                  <p>{t('hello.connectBody')}</p>
                  <Link href="/app/admin/ai?tab=model" onClick={() => setOpen(false)}>
                    {t('panel.openAiControl')} →
                  </Link>
                </>
              ) : (
                <>
                  <h3>{t('hello.unavailableTitle')}</h3>
                  <p>{t('hello.unavailableBody')}</p>
                </>
              )}
            </div>
          )}
          {usable && messages.length === 0 && (
            <div className="orb-hello">
              <BotFace size={74} expression={expression} />
              <h3>{t('hello.greeting')}</h3>
              <p>{t('hello.body')}</p>
            </div>
          )}
          {messages.map((message) =>
            message.role === 'user' ? (
              <div className="om me" key={message.id}>
                {message.text}
              </div>
            ) : (
              <Answer key={message.id} message={message} onNavigate={() => setOpen(false)} />
            )
          )}
        </div>

        <div className="orb-foot">
          <div className="orb-chips">
            {chips.map((chip) => (
              <button type="button" key={chip} disabled={!usable || busy} onClick={() => ask(chip)}>
                {chip}
              </button>
            ))}
          </div>
          <form className="orb-in gw-round" onSubmit={submit}>
            <input
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder={usable ? t('panel.placeholder') : t('panel.placeholderNoModel')}
              autoComplete="off"
              aria-label={t('panel.messageLabel')}
              disabled={!usable}
            />
            {canSpeak && (
              <button
                type="button"
                className={cn(listening && 'rec')}
                onClick={speak}
                disabled={!usable}
                title={t('panel.speak')}
                aria-label={t('panel.speak')}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <rect x="5.5" y="1.5" width="5" height="8" rx="2.5" />
                  <path d="M3 8a5 5 0 0010 0M8 13v2" />
                </svg>
              </button>
            )}
            <button
              className="send"
              type="submit"
              disabled={!usable || !input.trim()}
              title={t('panel.send')}
              aria-label={t('panel.send')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
                <path d="M2 2l12 6-12 6 2-6z" />
              </svg>
            </button>
          </form>
          <div className="orb-hint">
            <span>{t('panel.footerHint')}</span>
            <span>
              <kbd>Ctrl</kbd> <kbd>J</kbd>
            </span>
          </div>
        </div>
      </section>

      {toast && (
        <div className="orb-toast" role="status">
          {toast}
        </div>
      )}

      <button
        ref={buttonRef}
        type="button"
        className={cn('orb', open && 'open', hopping && 'hop')}
        aria-label={t('orb.open')}
        aria-expanded={open}
        title={t('orb.title')}
        onClick={() => {
          hop();
          setOpen(!open);
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <BotFace size={60} expression={expression} />
        <span className="orb-badge gw-round" hidden={open || needsYou === 0}>
          {needsYou}
        </span>
      </button>
    </>
  );
}
