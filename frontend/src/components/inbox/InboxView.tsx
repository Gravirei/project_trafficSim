'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useSession } from '@/components/auth/SessionProvider';
import { useServerText } from '@/lib/i18n/serverText';
import type {
  ApiInboxCounts,
  ApiInboxFolder,
  ApiInboxItem,
  ApiInboxItemDetail,
  ApiInboxList,
  ApiServerText,
} from '@/lib/api/types';
import {
  AiLanguageNote,
  AlertPane,
  BriefingPane,
  DecisionPane,
  IncidentPane,
  NoticePane,
  SuggestionPane,
  useInboxActions,
  useInboxLabels,
  type InboxActions,
} from './Panes';

/**
 * The Agent inbox: folders, the list, and the reading pane.
 *
 * The folder and the selected item live in the URL, so a link from the bot or a
 * nudge opens the right thing. The list refreshes on a timer without losing
 * the selection, and j/k move through it.
 */

const POLL_MS = 10_000;

/** The clock every row shows: the network's local time, 24-hour. */
const CLOCK = {
  timeZone: 'Asia/Dhaka',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
} as const;

/** What a row carries beside the shared contract. */
type InboxRow = ApiInboxItem & { analysisLanguage?: string | null };

/** The folded-away muted alerts, with the incident's keyed title. */
type MutedRow = NonNullable<ApiInboxList['muted']> & { incidentTitleI18n?: ApiServerText | null };

const FOLDERS: Array<{ key: ApiInboxFolder; nameKey: string; colour: string }> = [
  { key: 'need', nameKey: 'folder.need', colour: 'var(--pink-2)' },
  { key: 'all', nameKey: 'folder.all', colour: 'var(--ink-3)' },
  { key: 'suggestion', nameKey: 'folder.suggestion', colour: 'var(--mint)' },
  { key: 'incident', nameKey: 'folder.incident', colour: '#f2c14b' },
  { key: 'alert', nameKey: 'folder.alert', colour: 'var(--pink)' },
  { key: 'decision', nameKey: 'folder.decision', colour: '#8a93c9' },
  { key: 'briefing', nameKey: 'folder.briefing', colour: 'var(--ink-3)' },
  { key: 'done', nameKey: 'folder.done', colour: 'var(--ink-3)' },
];

const FOLDER_KEYS = FOLDERS.map((folder) => folder.key);

/** The demo's folder list, with its two small headings between the groups. */
const FOLDER_LIST: Array<{ folder: (typeof FOLDERS)[number] } | { headingKey: string }> = [
  { folder: FOLDERS[0] },
  { folder: FOLDERS[1] },
  { headingKey: 'folder.byType' },
  { folder: FOLDERS[2] },
  { folder: FOLDERS[3] },
  { folder: FOLDERS[4] },
  { folder: FOLDERS[5] },
  { folder: FOLDERS[6] },
  { headingKey: 'folder.closed' },
  { folder: FOLDERS[7] },
];

/** The badge a row carries, and the tone that colours it. */
function stateTag(item: ApiInboxItem): { state: string; tone: 'need' | 'ok' | 'plain' } | null {
  if (item.kind === 'suggestion') {
    if (item.state === 'needs-approval') return { state: 'needs-approval', tone: 'need' };
    if (item.state === 'applied' || item.state === 'approved')
      return { state: item.state, tone: 'ok' };
    if (item.state === 'rejected') return { state: 'rejected', tone: 'plain' };
    if (item.state === 'undone') return { state: 'undone', tone: 'plain' };
    if (item.state === 'expired') return { state: 'expired', tone: 'plain' };
    return null;
  }
  if (item.kind === 'incident' && item.state) return { state: item.state, tone: 'ok' };
  if (item.kind === 'decision' && item.state) {
    return { state: item.state, tone: item.state === 'applied' ? 'ok' : 'need' };
  }
  return null;
}

export function InboxView() {
  const { api } = useSession();
  const t = useTranslations('inbox');
  const format = useFormatter();
  const labels = useInboxLabels();
  const serverText = useServerText();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const folderParam = params.get('folder');
  const folder: ApiInboxFolder = FOLDER_KEYS.includes(folderParam as ApiInboxFolder)
    ? (folderParam as ApiInboxFolder)
    : 'need';
  const selected = params.get('item');

  const [query, setQuery] = useState('');
  const [list, setList] = useState<ApiInboxList>({ items: [], nextCursor: null, muted: null });
  const [counts, setCounts] = useState<ApiInboxCounts | null>(null);
  const [detail, setDetail] = useState<ApiInboxItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const actions: InboxActions = useInboxActions({
    approveSuggestion: (id) => api.approveSuggestion(id),
    rejectSuggestion: (id, reason) => api.rejectSuggestion(id, reason),
    snoozeSuggestion: (id) => api.snoozeSuggestion(id),
    undoSuggestion: (id) => api.undoSuggestion(id),
    undoDecision: (id) => api.undoDecision(id),
    closeIncident: (id) => api.closeIncident(id),
    createWorkOrder: (id, input) => api.createWorkOrder(id, input),
    acknowledgeAlert: (id, note) => api.acknowledgeAlert(id, note),
    replayDecision: (junctionId) => api.explainJunction(junctionId),
    regenerateBriefing: () => api.regenerateBriefing(),
  });

  const setUrl = useCallback(
    (nextFolder: ApiInboxFolder, nextItem: string | null) => {
      const next = new URLSearchParams();
      next.set('folder', nextFolder);
      if (nextItem) next.set('item', nextItem);
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [pathname, router]
  );

  const loadList = useCallback(async () => {
    const [nextList, nextCounts] = await Promise.all([
      api.getInbox(folder, { q: query || undefined, limit: 60 }),
      api.getInboxCounts(),
    ]);
    setList(nextList);
    setCounts(nextCounts);
  }, [api, folder, query]);

  // The list and the counts refresh on a timer; the selection is untouched.
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      loadList()
        .catch(() => {
          // A failed poll leaves the last good list on screen.
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };
    run();
    const timer = setInterval(run, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [loadList]);

  // The reading pane follows the selection.
  useEffect(() => {
    if (!selected) {
      setDetail(null);
      return;
    }
    const [kind, id] = selected.split(':');
    if (!kind || !id) return;
    let cancelled = false;
    api
      .getInboxItem(kind as ApiInboxItem['kind'], id)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, selected]);

  // The demo opens the first item of a folder rather than an empty pane, and
  // the same happens when the selection has gone — after an approval moves an
  // item to Done, say. `replace` keeps Back working.
  useEffect(() => {
    if (list.items.length === 0) return;
    if (selected && list.items.some((item) => item.id === selected)) return;
    setUrl(folder, list.items[0].id);
  }, [folder, list.items, selected, setUrl]);

  const select = useCallback(
    (item: ApiInboxItem) => {
      setUrl(folder, item.id);
      // A read receipt that fails is not worth an error state; the dot stays.
      if (item.unread)
        void api
          .markInboxRead(item.id)
          .then(loadList)
          .catch(() => {});
    },
    [api, folder, loadList, setUrl]
  );

  const act = useCallback(
    async (run: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await run();
        await loadList();
        if (selected) {
          const [kind, id] = selected.split(':');
          setDetail(await api.getInboxItem(kind as ApiInboxItem['kind'], id).catch(() => null));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t('list.error'));
      } finally {
        setBusy(false);
      }
    },
    [api, loadList, selected, t]
  );

  // j/k move through the list, Enter opens the highlighted row.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select')) return;
      if (event.key !== 'j' && event.key !== 'k') return;

      const index = list.items.findIndex((item) => item.id === selected);
      const next = list.items[index + (event.key === 'j' ? 1 : -1)];
      if (next) {
        event.preventDefault();
        select(next);
        listRef.current
          ?.querySelector(`[data-id="${next.id}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [list.items, select, selected]);

  const folderName = useMemo(() => {
    const entry = FOLDERS.find((candidate) => candidate.key === folder);
    return entry ? t(entry.nameKey) : t('folder.fallback');
  }, [folder, t]);

  const markAllRead = useCallback(() => {
    const unread = list.items.filter((item) => item.unread).map((item) => item.id);
    if (unread.length === 0) return;
    void api
      .markInboxReadAll(unread)
      .then(loadList)
      .catch(() => {});
  }, [api, list.items, loadList]);

  return (
    <div className="content inbox-page">
      <div className="pagehead">
        <div>
          <div className="crumb">{t('crumb')}</div>
          <h1>{t('title')}</h1>
        </div>
      </div>

      <div className="ibx">
        <nav className="fold" aria-label={t('aria.folders')}>
          {FOLDER_LIST.map((row) =>
            'headingKey' in row ? (
              <div className="lbl" key={row.headingKey}>
                {t(row.headingKey)}
              </div>
            ) : (
              <button
                key={row.folder.key}
                type="button"
                aria-current={folder === row.folder.key}
                onClick={() => setUrl(row.folder.key, null)}
              >
                <i style={{ background: row.folder.colour }} aria-hidden="true" />
                {t(row.folder.nameKey)}
                <span
                  className={`n ${
                    row.folder.key === 'need' && (counts?.total.need ?? 0) > 0 ? 'hot' : ''
                  }`}
                >
                  {counts?.total[row.folder.key] ? format.number(counts.total[row.folder.key]) : ''}
                </span>
              </button>
            )
          )}
        </nav>

        <section className="list" aria-label={t('aria.messages')}>
          <div className="lhead">
            <div className="row1">
              <h2>{folderName}</h2>
              <span className="sp" />
              <button type="button" className="linkbtn" onClick={markAllRead}>
                {t('list.markAllRead')}
              </button>
            </div>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('list.searchPlaceholder')}
              aria-label={t('aria.search')}
            />
          </div>

          <div className="items" ref={listRef}>
            {loading && list.items.length === 0 ? (
              <div className="empty" style={{ height: 200 }}>
                {t('list.loading')}
              </div>
            ) : list.items.length === 0 ? (
              <div className="empty" style={{ height: 200 }}>
                {t('list.empty')}
              </div>
            ) : (
              list.items.map((row) => {
                const item = row as InboxRow;
                const tag = stateTag(item);
                return (
                  <div
                    key={item.id}
                    className={`it${item.unread ? ' unread' : ''}${item.id === selected ? ' sel' : ''}`}
                    data-id={item.id}
                    tabIndex={0}
                    role="button"
                    aria-current={item.id === selected}
                    onClick={() => select(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        select(item);
                      }
                    }}
                  >
                    <span className="dot" aria-hidden="true" />
                    <span className="ttl">{serverText(item.titleI18n ?? item.title)}</span>
                    <span className="tm">{format.dateTime(new Date(item.time), CLOCK)}</span>
                    <span className="pv">{item.preview}</span>
                    <span className="meta">
                      <span className={`kind k-${item.kind}`}>{labels.kind(item.kind)}</span>
                      {item.junctions.slice(0, 3).map((code) => (
                        <span className="code" key={code}>
                          {code}
                        </span>
                      ))}
                      {item.junctions.length > 3 && (
                        <span className="code">+{format.number(item.junctions.length - 3)}</span>
                      )}
                      {tag && (
                        <span className={`state ${tag.tone === 'plain' ? '' : tag.tone}`}>
                          {labels.state(tag.state)}
                        </span>
                      )}
                      {item.muted && <span className="state">{t('state.muted')}</span>}
                      <AiLanguageNote language={item.analysisLanguage} className="state" />
                    </span>
                  </div>
                );
              })
            )}

            {list.muted && folder !== 'alert' && (
              <div className="collapsed">
                {t.rich('list.muted', {
                  count: list.muted.count,
                  b: (chunks) => <b>{chunks}</b>,
                })}
                {(list.muted as MutedRow).incidentTitle
                  ? ` · ${t('list.mutedPartOf', {
                      title: serverText(
                        (list.muted as MutedRow).incidentTitleI18n ??
                          (list.muted as MutedRow).incidentTitle
                      ),
                    })}`
                  : ''}{' '}
                ·{' '}
                <button type="button" onClick={() => setUrl('alert', null)}>
                  {t('list.mutedShow')}
                </button>
              </div>
            )}
          </div>
        </section>

        <article className="read" aria-live="polite">
          {detail ? (
            <div className="wrap">
              {detail.kind === 'suggestion' && (
                <SuggestionPane
                  detail={detail}
                  actions={actions}
                  act={act}
                  busy={busy}
                  error={error}
                  onOpen={(id) => setUrl(folder, id)}
                />
              )}
              {detail.kind === 'incident' && (
                <IncidentPane
                  detail={detail}
                  actions={actions}
                  act={act}
                  busy={busy}
                  error={error}
                  onOpen={(id) => setUrl(folder, id)}
                />
              )}
              {detail.kind === 'alert' && (
                <AlertPane
                  detail={detail}
                  actions={actions}
                  act={act}
                  busy={busy}
                  error={error}
                  onOpen={(id) => setUrl('all', id)}
                />
              )}
              {detail.kind === 'decision' && (
                <DecisionPane
                  detail={detail}
                  actions={actions}
                  act={act}
                  busy={busy}
                  error={error}
                  onOpen={(id) => setUrl(folder, id)}
                />
              )}
              {detail.kind === 'notice' && (
                <NoticePane
                  detail={detail}
                  actions={actions}
                  act={act}
                  busy={busy}
                  error={error}
                  onOpen={(id) => setUrl(folder, id)}
                />
              )}
              {detail.kind === 'briefing' && (
                <BriefingPane
                  detail={detail}
                  actions={actions}
                  act={act}
                  busy={busy}
                  error={error}
                  onOpen={(id) => setUrl(folder, id)}
                />
              )}
            </div>
          ) : (
            <div className="empty">{t('list.selectItem')}</div>
          )}
        </article>
      </div>
    </div>
  );
}
