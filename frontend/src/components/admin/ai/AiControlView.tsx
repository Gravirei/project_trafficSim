'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ApiError } from '@/lib/api/client';
import type {
  ApiAiCatalogue,
  ApiAiConfigChange,
  ApiAiConfigPatch,
  ApiAiConfigResponse,
  ApiAiPerformance,
  ApiAiTestResult,
  ApiInboxCounts,
  ApiJunction,
  ApiJunctionStat,
} from '@/lib/api/types';
import {
  AutonomyPane,
  BudgetPane,
  DataPane,
  JunctionsPane,
  LogPane,
  ModelPane,
  OverviewPane,
  SafetyPane,
  type PaneProps,
} from './panes';
import { TABS, changedSections, draftFrom, type AiDraft, type AiTab } from './types';

/**
 * AI control: eight tabs over one configuration, with a save bar that appears
 * only when something has changed and names what changed. The server validates
 * every save; its errors are shown rather than swallowed.
 */
export function AiControlView() {
  const { api } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const tabParam = params.get('tab');
  const tab: AiTab = TABS.some((entry) => entry.key === tabParam)
    ? (tabParam as AiTab)
    : 'overview';

  const [state, setState] = useState<ApiAiConfigResponse | null>(null);
  const [saved, setSaved] = useState<AiDraft | null>(null);
  const [draft, setDraft] = useState<AiDraft | null>(null);
  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [waits, setWaits] = useState<ApiJunctionStat[]>([]);
  const [counts, setCounts] = useState<ApiInboxCounts | null>(null);
  const [performance, setPerformance] = useState<ApiAiPerformance | null>(null);
  const [history, setHistory] = useState<ApiAiConfigChange[]>([]);
  const [test, setTest] = useState<ApiAiTestResult | null>(null);
  const [catalogue, setCatalogue] = useState<ApiAiCatalogue | null>(null);
  const [catalogueLoading, setCatalogueLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  // Set when the operator switches provider, so the model can be moved to one
  // the new provider actually offers.
  const pendingProvider = useRef<string | null>(null);
  const [stopped, setStopped] = useState<{ at: string; reverted: number } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const go = useCallback(
    (next: string) => {
      const query = new URLSearchParams(params.toString());
      query.set('tab', next);
      router.replace(`${pathname}?${query.toString()}`, { scroll: false });
    },
    [params, pathname, router]
  );

  const applyState = useCallback((next: ApiAiConfigResponse) => {
    setState(next);
    setSaved(draftFrom(next.config));
    setDraft(draftFrom(next.config));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [config, junctionRows, waitRows, inbox, perf, log] = await Promise.all([
          api.getAiConfig(),
          api.getJunctions(),
          api.getAnalyticsJunctions({ window: '24h' }).catch(() => [] as ApiJunctionStat[]),
          api.getInboxCounts().catch(() => null),
          api.getAiPerformance('24h').catch(() => null),
          api.getAiConfigHistory(30).catch(() => [] as ApiAiConfigChange[]),
        ]);
        if (cancelled) return;
        applyState(config);
        setJunctions(junctionRows);
        setWaits(waitRows);
        setCounts(inbox);
        setPerformance(perf);
        setHistory(log);
      } catch (err) {
        if (!cancelled)
          setLoadError(err instanceof Error ? err.message : 'Could not load the AI settings.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, applyState]);

  // The provider's own model list, for whatever the draft currently points at.
  const draftProvider = draft?.provider;
  const draftBaseUrl = draft?.baseUrl;
  useEffect(() => {
    if (!draftProvider || !draftBaseUrl) return;
    let cancelled = false;
    setCatalogueLoading(true);
    api
      .getAiModels({ provider: draftProvider, baseUrl: draftBaseUrl, refresh: refreshKey > 0 })
      .then((next) => {
        if (cancelled) return;
        setCatalogue(next);
        if (pendingProvider.current !== draftProvider || next.models.length === 0) return;
        pendingProvider.current = null;
        setDraft((current) => {
          if (!current || next.models.some((model) => model.id === current.model)) return current;
          // The new provider's cheapest model that can call tools, which is
          // what the picker sorts to the top anyway.
          const offered = [...next.models]
            .filter((model) => model.tools)
            .sort((a, b) => (a.priceInPerM ?? Infinity) - (b.priceInPerM ?? Infinity))[0];
          return offered ? { ...current, model: offered.id } : current;
        });
      })
      .catch(() => {
        if (!cancelled) setCatalogue(null);
      })
      .finally(() => {
        if (!cancelled) setCatalogueLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, draftBaseUrl, draftProvider, refreshKey]);

  const patch = useCallback((change: Partial<AiDraft>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      if (change.provider && change.provider !== prev.provider) {
        pendingProvider.current = change.provider;
      }
      return { ...prev, ...change };
    });
  }, []);

  const dirty = useMemo(
    () => (draft && saved ? changedSections(draft, saved) : []),
    [draft, saved]
  );

  const save = useCallback(async () => {
    if (!draft || !saved) return;
    const patchBody: ApiAiConfigPatch = {};
    for (const key of Object.keys(draft) as Array<keyof AiDraft>) {
      if (key === 'apiKey') {
        if (draft.apiKey.trim() !== '') patchBody.apiKey = draft.apiKey.trim();
        continue;
      }
      if (JSON.stringify(draft[key]) !== JSON.stringify(saved[key])) {
        // The patch is checked against a strict schema on the server, so each
        // key has to be spelled the way the API spells it.
        (patchBody as Record<string, unknown>)[key] = draft[key];
      }
    }

    setBusy(true);
    setErrors([]);
    try {
      const next = await api.updateAiConfig(patchBody);
      applyState(next);
      setTest(null);
      setHistory(await api.getAiConfigHistory(30).catch(() => history));
    } catch (err) {
      if (err instanceof ApiError && err.body && typeof err.body === 'object') {
        const details = (err.body as { details?: Array<{ path: string; message: string }> })
          .details;
        setErrors(
          details && details.length > 0
            ? details.map((detail) => `${detail.path}: ${detail.message}`)
            : [err.message]
        );
      } else {
        setErrors([err instanceof Error ? err.message : 'The settings could not be saved.']);
      }
    } finally {
      setBusy(false);
    }
  }, [api, applyState, draft, history, saved]);

  const discard = useCallback(() => {
    if (!saved) return;
    setDraft({ ...saved, apiKey: '' });
    setErrors([]);
  }, [saved]);

  const runTest = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    try {
      setTest(
        await api.testAiConnection({
          provider: draft.provider,
          baseUrl: draft.baseUrl,
          model: draft.model,
          apiKey: draft.apiKey || undefined,
        })
      );
    } catch (err) {
      setTest({
        connected: false,
        latencyMs: 0,
        model: draft.model,
        json: false,
        tools: false,
        toolsReason: null,
        error: err instanceof Error ? err.message : 'The test failed.',
        kind: null,
      });
    } finally {
      setBusy(false);
    }
  }, [api, draft]);

  const stop = useCallback(async () => {
    if (!window.confirm('Stop the AI now? AI-changed timings return to controller defaults.')) {
      return;
    }
    setBusy(true);
    try {
      const result = await api.stopAi();
      applyState(result.config);
      setStopped({
        at: new Date().toLocaleTimeString('en-GB', {
          timeZone: 'Asia/Dhaka',
          hour: '2-digit',
          minute: '2-digit',
        }),
        reverted: result.reverted,
      });
      setErrors([]);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : 'The emergency stop failed.']);
    } finally {
      setBusy(false);
    }
  }, [api, applyState]);

  if (loadError) {
    return (
      <div className="grid h-full place-items-center">
        <p className="text-[13px] text-fault" role="alert">
          {loadError}
        </p>
      </div>
    );
  }

  if (!state || !draft || !saved) {
    return (
      <div className="grid h-full place-items-center">
        <p className="text-[13px] text-faint">Loading…</p>
      </div>
    );
  }

  const pane: PaneProps = { draft, saved, patch, busy, go };

  return (
    <div className="h-full overflow-y-auto px-8 py-6">
      <nav className="subtabs" role="tablist" aria-label="AI control sections">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            aria-selected={tab === entry.key}
            onClick={() => go(entry.key)}
          >
            {entry.label}
          </button>
        ))}
      </nav>

      <section className="aipane" hidden={tab !== 'overview'}>
        <OverviewPane
          {...pane}
          counts={counts}
          performance={performance}
          spend={state.spend}
          spendBySource={state.spendBySource}
          stopped={stopped}
          onStop={() => void stop()}
        />
      </section>

      <section className="aipane" hidden={tab !== 'autonomy'}>
        <AutonomyPane {...pane} />
      </section>

      <section className="aipane" hidden={tab !== 'model'}>
        <ModelPane
          {...pane}
          keyHint={state.keyHint}
          onTest={() => void runTest()}
          test={test}
          catalogue={catalogue}
          catalogueLoading={catalogueLoading}
          onRefresh={() => setRefreshKey((key) => key + 1)}
        />
      </section>

      <section className="aipane" hidden={tab !== 'budget'}>
        <BudgetPane
          {...pane}
          spend={state.spend}
          spendBySource={state.spendBySource}
          catalogue={catalogue}
        />
      </section>

      <section className="aipane" hidden={tab !== 'safety'}>
        <SafetyPane {...pane} />
      </section>

      <section className="aipane" hidden={tab !== 'junctions'}>
        <JunctionsPane {...pane} junctions={junctions} waits={waits} />
      </section>

      <section className="aipane" hidden={tab !== 'data'}>
        <DataPane {...pane} />
      </section>

      <section className="aipane" hidden={tab !== 'log'}>
        <LogPane history={history} />
      </section>

      <div className="savebar" hidden={dirty.length === 0 && errors.length === 0}>
        <b>{dirty.length > 0 ? 'Unsaved changes' : 'Not saved'}</b>
        <span className="hint">{dirty.join(' · ')}</span>
        {errors.map((message) => (
          <span className="err" key={message} role="alert">
            {message}
          </span>
        ))}
        <button type="button" className="btn ghost" disabled={busy} onClick={discard}>
          Discard
        </button>
        <button type="button" className="btn solid" disabled={busy} onClick={() => void save()}>
          Save
        </button>
      </div>
    </div>
  );
}
