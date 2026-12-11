'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useSession } from '@/components/auth/SessionProvider';
import { ApiError } from '@/lib/api/client';
import type {
  ApiActivityEntry,
  ApiInviteResult,
  ApiJunction,
  ApiJunctionLink,
  ApiMaintainer,
  ApiMaintainerDetail,
  ApiSchedule,
  ApiShiftViolation,
  ApiZoneCoverage,
} from '@/lib/api/types';
import { ActivityTab } from './maintainers/ActivityTab';
import { CoverageTab } from './maintainers/CoverageTab';
import { Drawer } from './maintainers/Drawer';
import { InviteDialog } from './maintainers/InviteDialog';
import { ScheduleTab } from './maintainers/ScheduleTab';
import { TeamTab } from './maintainers/TeamTab';
import { available, mmss } from './maintainers/shared';

/**
 * Maintainers: who looks after which junctions, who is on shift, and what they
 * have done. The page is four tabs over one set of numbers, so the header, the
 * cards and the coverage map cannot disagree.
 */

type Tab = 'team' | 'coverage' | 'schedule' | 'activity';

const TABS: Array<[Tab, string]> = [
  ['team', 'Team'],
  ['coverage', 'Coverage'],
  ['schedule', 'Schedule'],
  ['activity', 'Activity'],
];

export function MaintainersView() {
  const { api } = useSession();
  const params = useSearchParams();

  const [people, setPeople] = useState<ApiMaintainer[]>([]);
  const [coverage, setCoverage] = useState<ApiZoneCoverage[]>([]);
  const [schedule, setSchedule] = useState<ApiSchedule | null>(null);
  const [activity, setActivity] = useState<ApiActivityEntry[]>([]);
  const [junctions, setJunctions] = useState<ApiJunction[]>([]);
  const [links, setLinks] = useState<ApiJunctionLink[]>([]);

  const [tab, setTab] = useState<Tab>('team');
  const [week, setWeek] = useState<string | undefined>(undefined);
  const [activityUser, setActivityUser] = useState<number | null>(null);
  const [violations, setViolations] = useState<ApiShiftViolation[]>([]);

  const [detail, setDetail] = useState<ApiMaintainerDetail | null>(null);
  const [inviting, setInviting] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((message: string) => setToast(message), []);
  const fail = useCallback((err: unknown) => {
    setError(err instanceof Error ? err.message : 'Something went wrong');
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(
    async (forWeek?: string) => {
      try {
        const [nextPeople, nextCoverage, nextSchedule] = await Promise.all([
          api.getMaintainers(),
          api.getCoverage(),
          api.getSchedule(forWeek),
        ]);
        setPeople(nextPeople);
        setCoverage(nextCoverage);
        setSchedule(nextSchedule);
        setError(null);
      } catch (err) {
        fail(err);
      } finally {
        setLoading(false);
      }
    },
    [api, fail]
  );

  useEffect(() => {
    void load();
  }, [load]);

  // The network geometry does not change while the page is open, so it is read
  // once. The activity feed is read when the tab is opened, so it shows what
  // has just happened.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [nextJunctions, nextLinks] = await Promise.all([
          api.getJunctions(),
          api.getJunctionLinks(),
        ]);
        if (cancelled) return;
        setJunctions(nextJunctions);
        setLinks(nextLinks);
      } catch (err) {
        if (!cancelled) fail(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, fail]);

  useEffect(() => {
    if (tab !== 'activity') return;
    let cancelled = false;
    void (async () => {
      try {
        const nextActivity = await api.getMaintainerActivity({});
        if (!cancelled) setActivity(nextActivity);
      } catch (err) {
        if (!cancelled) fail(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, fail, tab]);

  const active = useMemo(() => people.filter(available), [people]);
  const onShift = useMemo(() => people.filter((person) => person.status === 'on'), [people]);
  const weak = coverage.filter((zone) => zone.warnings.length > 0).length;
  const staffed = coverage.filter((zone) => zone.onShiftNow.length > 0).length;
  const gaps = schedule
    ? schedule.onDuty.reduce(
        (sum, day) => sum + (day.M === 0 ? 1 : 0) + (day.E === 0 ? 1 : 0) + (day.N === 0 ? 1 : 0),
        0
      )
    : 0;
  const medianAck = useMemo(() => {
    const values = active
      .map((person) => person.medianAckSeconds)
      .filter((value): value is number => value !== null)
      .sort((a, b) => a - b);
    return values.length > 0 ? values[Math.floor(values.length / 2)] : null;
  }, [active]);
  const acknowledged = active.reduce((sum, person) => sum + person.acks7d, 0);

  /** Runs one mutation, keeping the page's busy flag and error line in step. */
  const run = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true);
      try {
        await work();
        setError(null);
      } catch (err) {
        fail(err);
      } finally {
        setBusy(false);
      }
    },
    [fail]
  );

  const openPerson = useCallback(
    (id: number) => {
      setDetail(null);
      void (async () => {
        try {
          setDetail(await api.getMaintainer(id));
        } catch (err) {
          fail(err);
        }
      })();
    },
    [api, fail]
  );

  const closeDrawer = useCallback(() => setDetail(null), []);

  // The assistant's navigation links carry the tab and the person to open.
  useEffect(() => {
    const wanted = params.get('tab');
    if (wanted && TABS.some(([key]) => key === wanted)) setTab(wanted as Tab);
  }, [params]);

  useEffect(() => {
    const person = params.get('person');
    if (!person || people.length === 0) return;
    const match = people.find(
      (entry) =>
        entry.username.toLowerCase() === person.toLowerCase() || String(entry.id) === person
    );
    if (match && detail?.id !== match.id) openPerson(match.id);
  }, [detail?.id, openPerson, params, people]);

  const reloadDetail = useCallback(
    async (id: number) => {
      setDetail(await api.getMaintainer(id));
    },
    [api]
  );

  const saveShifts = async (
    changes: Array<{ userId: number; day: string; kind: 'M' | 'E' | 'N' | null }>
  ): Promise<boolean> => {
    setBusy(true);
    try {
      await api.saveShifts(changes);
      setViolations([]);
      await load(week);
      notify(
        `Saved ${changes.length} shift${changes.length === 1 ? '' : 's'} · recorded in the audit log`
      );
      return true;
    } catch (err) {
      const body =
        err instanceof ApiError ? (err.body as { violations?: ApiShiftViolation[] }) : null;
      if (body?.violations) setViolations(body.violations);
      else fail(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const assignZone = async (
    zoneId: number,
    assignments: Array<{ userId: number; role: 'primary' | 'backup' | null }>
  ) => {
    await run(async () => {
      for (const { userId, role } of assignments) {
        const person = people.find((candidate) => candidate.id === userId);
        if (!person) continue;
        if ((person.zones.find((zone) => zone.zoneId === zoneId)?.role ?? null) === role) continue;
        const zones = person.zones
          .filter((zone) => zone.zoneId !== zoneId)
          .map((zone) => ({ zoneId: zone.zoneId, role: zone.role }));
        if (role) zones.push({ zoneId, role });
        await api.updateMaintainer(userId, { zones });
      }
      await load(week);
      notify('Zones updated · recorded in the audit log');
    });
  };

  return (
    <div className="content mnt">
      <div className="pagehead">
        <div>
          <div className="crumb">Administration · Rajshahi network</div>
          <h1>Maintainers</h1>
        </div>
      </div>

      <div className="head">
        <div>
          <p>
            Who looks after which junctions, who is on shift, and what they&apos;ve done.
            Maintainers can only see and act on the junctions in their zones.
          </p>
        </div>
        <span className="sp" />
        <button type="button" className="btn solid" onClick={() => setInviting(true)}>
          + Invite maintainer
        </button>
      </div>

      {error && (
        <div className="warnline bad" role="alert">
          {error}
        </div>
      )}

      <div className="stats">
        <div className="stat">
          <span className="lbl">Team</span>
          <span className="v">{people.length}</span>
          <span className="s">
            {active.length} active · {people.filter((p) => p.status === 'leave').length} on leave ·{' '}
            {people.filter((p) => p.status === 'invited').length} invited ·{' '}
            {people.filter((p) => p.status === 'suspended').length} suspended
          </span>
        </div>
        <div className="stat">
          <span className="lbl">On shift now</span>
          <span className="v">{onShift.length}</span>
          <span className="s">
            {onShift.map((person) => person.fullName.split(' ')[0]).join(', ')}
          </span>
        </div>
        <div className={`stat ${weak > 0 ? 'warn' : ''}`}>
          <span className="lbl">Zone coverage</span>
          <span className="v">
            {staffed}/{coverage.length}
          </span>
          <span className="s">
            zones staffed now · <b>{weak} need attention</b>
          </span>
        </div>
        <div className="stat">
          <span className="lbl">Median acknowledge time</span>
          <span className="v">{mmss(medianAck)}</span>
          <span className="s">last 7 days · {acknowledged} alerts acknowledged</span>
        </div>
      </div>

      <nav className="subtabs" role="tablist" aria-label="Maintainer views">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
            {key === 'coverage' && weak > 0 && <span className="cnt">{weak}</span>}
            {key === 'schedule' && gaps > 0 && <span className="cnt">{gaps}</span>}
          </button>
        ))}
      </nav>

      {loading ? (
        <div className="hint">Loading…</div>
      ) : (
        <>
          {tab === 'team' && (
            <TeamTab
              people={people}
              zones={coverage.map((zone) => ({ id: zone.zoneId, name: zone.name }))}
              onOpen={openPerson}
            />
          )}
          {tab === 'coverage' && (
            <CoverageTab
              coverage={coverage}
              junctions={junctions}
              links={links}
              people={people}
              onAssign={assignZone}
              busy={busy}
            />
          )}
          {tab === 'schedule' && (
            <ScheduleTab
              schedule={schedule}
              roster={people}
              onLoad={async (nextWeek) => {
                setWeek(nextWeek);
                setViolations([]);
                await load(nextWeek);
              }}
              onSave={saveShifts}
              onDiscard={() => setViolations([])}
              violations={violations}
              busy={busy}
            />
          )}
          {tab === 'activity' && (
            <ActivityTab
              entries={activity}
              people={people}
              userId={activityUser}
              onUser={setActivityUser}
              onToast={notify}
            />
          )}
        </>
      )}

      {detail && (
        <Drawer
          person={detail}
          zones={coverage}
          totalJunctions={junctions.length}
          busy={busy}
          onClose={closeDrawer}
          onSave={async (patch) => {
            await run(async () => {
              setDetail(await api.updateMaintainer(detail.id, patch));
              await load(week);
              notify('Saved · recorded in the audit log');
            });
          }}
          onSuspend={async () => {
            await run(async () => {
              setDetail(await api.suspendMaintainer(detail.id));
              await load(week);
              notify(`${detail.fullName} suspended · signed out at once`);
            });
          }}
          onReactivate={async () => {
            await run(async () => {
              setDetail(await api.reactivateMaintainer(detail.id));
              await load(week);
              notify(`${detail.fullName} reactivated`);
            });
          }}
          onSignOut={async () => {
            await run(async () => {
              const { socketsDropped } = await api.signOutMaintainer(detail.id);
              notify(
                `${detail.fullName} signed out everywhere${
                  socketsDropped > 0 ? ` · ${socketsDropped} live connection(s) dropped` : ''
                }`
              );
            });
          }}
          onResetPassword={async () => {
            setBusy(true);
            try {
              const { temporaryPassword } = await api.resetMaintainerPassword(detail.id);
              await reloadDetail(detail.id);
              return temporaryPassword;
            } catch (err) {
              fail(err);
              return null;
            } finally {
              setBusy(false);
            }
          }}
          onResendInvite={async () => {
            setBusy(true);
            try {
              const { inviteUrl } = await api.resendInvite(detail.id);
              await reloadDetail(detail.id);
              return inviteUrl;
            } catch (err) {
              fail(err);
              return null;
            } finally {
              setBusy(false);
            }
          }}
          onDelete={async (confirm) => {
            await run(async () => {
              const name = detail.fullName;
              await api.deleteMaintainer(detail.id, confirm);
              setDetail(null);
              await load(week);
              notify(`${name} deleted · recorded in the audit log`);
            });
          }}
          onAddLeave={async (input) => {
            await run(async () => {
              await api.addLeave({ userId: detail.id, ...input });
              await reloadDetail(detail.id);
              await load(week);
              notify('Leave added');
            });
          }}
          onRemoveLeave={async (id) => {
            await run(async () => {
              await api.removeLeave(id);
              await reloadDetail(detail.id);
              await load(week);
              notify('Leave removed');
            });
          }}
          onSeeAllActivity={() => {
            setActivityUser(detail.id);
            setDetail(null);
            setTab('activity');
          }}
          onToast={notify}
        />
      )}

      {inviting && (
        <InviteDialog
          zones={coverage}
          busy={busy}
          onClose={() => setInviting(false)}
          onToast={notify}
          onCreate={async (input): Promise<ApiInviteResult> => {
            setBusy(true);
            try {
              const result = await api.inviteMaintainer(input);
              await load(week);
              return result;
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
