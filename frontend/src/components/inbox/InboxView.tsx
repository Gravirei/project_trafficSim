'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import type {
  ApiInboxCounts,
  ApiInboxFolder,
  ApiInboxItem,
  ApiInboxItemDetail,
  ApiInboxList,
} from '@/lib/api/types';
import {
  AlertPane,
  BriefingPane,
  DecisionPane,
  IncidentPane,
  SuggestionPane,
  useInboxActions,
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

const FOLDERS: Array<{ key: ApiInboxFolder; name: string; colour: string }> = [
  { key: 'need', name: 'Needs you', colour: 'var(--pink-2)' },
  { key: 'all', name: 'All', colour: 'var(--ink-3)' },
  { key: 'suggestion', name: 'Suggestions', colour: 'var(--mint)' },
  { key: 'incident', name: 'Incidents', colour: '#f2c14b' },
  { key: 'alert', name: 'Alerts', colour: 'var(--pink)' },
  { key: 'decision', name: 'AI decisions', colour: '#8a93c9' },
  { key: 'briefing', name: 'Briefings', colour: 'var(--ink-3)' },
  { key: 'done', name: 'Done', colour: 'var(--ink-3)' },
];

const FOLDER_KEYS = FOLDERS.map((folder) => folder.key);

/** The demo's folder list, with its two small headings between the groups. */
const FOLDER_LIST: Array<{ folder: (typeof FOLDERS)[number] } | { heading: string }> = [
  { folder: FOLDERS[0] },
  { folder: FOLDERS[1] },
  { heading: 'By type' },
  { folder: FOLDERS[2] },
  { folder: FOLDERS[3] },
  { folder: FOLDERS[4] },
  { folder: FOLDERS[5] },
  { folder: FOLDERS[6] },
  { heading: 'Closed' },
  { folder: FOLDERS[7] },
];

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function stateTag(item: ApiInboxItem): { label: string; tone: 'need' | 'ok' | 'plain' } | null {
  if (item.kind === 'suggestion') {
    if (item.state === 'needs-approval') return { label: 'NEEDS APPROVAL', tone: 'need' };
    if (item.state === 'applied' || item.state === 'approved')
      return { label: 'APPROVED', tone: 'ok' };
    if (item.state === 'rejected') return { label: 'REJECTED', tone: 'plain' };
    if (item.state === 'undone') return { label: 'UNDONE', tone: 'plain' };
    if (item.state === 'expired') return { label: 'EXPIRED', tone: 'plain' };
    return null;
  }
  if (item.kind === 'incident' && item.state)
    return { label: item.state.toUpperCase(), tone: 'ok' };
  if (item.kind === 'decision' && item.state) {
    return item.state === 'applied'
      ? { label: 'APPLIED', tone: 'ok' }
      : { label: 'NOT APPLIED', tone: 'need' };
  }
  return null;
}

export function InboxView() {
  const { api } = useSession();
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
        setError(err instanceof Error ? err.message : 'That did not work.');
      } finally {
        setBusy(false);
      }
    },
    [api, loadList, selected]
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

  const folderName = useMemo(
    () => FOLDERS.find((entry) => entry.key === folder)?.name ?? 'Inbox',
    [folder]
  );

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
          <div className="crumb">Operations · Rajshahi network</div>
          <h1>Agent inbox</h1>
        </div>
      </div>

      <div className="ibx">
        <nav className="fold" aria-label="Folders">
          {FOLDER_LIST.map((row) =>
            'heading' in row ? (
              <div className="lbl" key={row.heading}>
                {row.heading}
              </div>
            ) : (
              <button
                key={row.folder.key}
                type="button"
                aria-current={folder === row.folder.key}
                onClick={() => setUrl(row.folder.key, null)}
              >
                <i style={{ background: row.folder.colour }} aria-hidden="true" />
                {row.folder.name}
                <span
                  className={`n ${
                    row.folder.key === 'need' && (counts?.total.need ?? 0) > 0 ? 'hot' : ''
                  }`}
                >
                  {counts?.total[row.folder.key] || ''}
                </span>
              </button>
            )
          )}
        </nav>

        <section className="list" aria-label="Messages">
          <div className="lhead">
            <div className="row1">
              <h2>{folderName}</h2>
              <span className="sp" />
              <button type="button" className="linkbtn" onClick={markAllRead}>
                Mark all read
              </button>
            </div>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search the inbox…  (junction, rule, words)"
              aria-label="Search the inbox"
            />
          </div>

          <div className="items" ref={listRef}>
            {loading && list.items.length === 0 ? (
              <div className="empty" style={{ height: 200 }}>
                Loading…
              </div>
            ) : list.items.length === 0 ? (
              <div className="empty" style={{ height: 200 }}>
                Nothing here.
              </div>
            ) : (
              list.items.map((item) => {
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
                    <span className="ttl">{item.title}</span>
                    <span className="tm">{clock(item.time)}</span>
                    <span className="pv">{item.preview}</span>
                    <span className="meta">
                      <span className={`kind k-${item.kind}`}>
                        {item.kind === 'decision' ? 'AI decision' : item.kind}
                      </span>
                      {item.junctions.slice(0, 3).map((code) => (
                        <span className="code" key={code}>
                          {code}
                        </span>
                      ))}
                      {item.junctions.length > 3 && (
                        <span className="code">+{item.junctions.length - 3}</span>
                      )}
                      {tag && (
                        <span className={`state ${tag.tone === 'plain' ? '' : tag.tone}`}>
                          {tag.label}
                        </span>
                      )}
                      {item.muted && <span className="state">MUTED</span>}
                    </span>
                  </div>
                );
              })
            )}

            {list.muted && folder !== 'alert' && (
              <div className="collapsed">
                <b>{list.muted.count.toLocaleString('en-GB')} similar alerts</b> muted by the agent
                {list.muted.incidentTitle ? ` · part of “${list.muted.incidentTitle}”` : ''} ·{' '}
                <button type="button" onClick={() => setUrl('alert', null)}>
                  show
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
            <div className="empty">Select an item</div>
          )}
        </article>
      </div>
    </div>
  );
}
