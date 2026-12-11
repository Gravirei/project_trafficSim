'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useServerText } from '@/lib/i18n/serverText';
import type { ApiJunction, ApiJunctionLink, ApiMaintainer, ApiZoneCoverage } from '@/lib/api/types';
import { avatarColour, initials, useMaintainerFormat } from './shared';

/**
 * The Coverage tab: the network drawn from the real junction positions, coloured
 * by zone, and what is wrong with each zone's cover right now.
 */

const W = 800;
const H = 560;

function projection(junctions: ApiJunction[]) {
  const pad = 0.004;
  const lngs = junctions.map((junction) => junction.map_pos.lng);
  const lats = junctions.map((junction) => junction.map_pos.lat);
  const x0 = Math.min(...lngs) - pad;
  const x1 = Math.max(...lngs) + pad;
  const y0 = Math.min(...lats) - pad;
  const y1 = Math.max(...lats) + pad;
  const kx = Math.cos((24.37 * Math.PI) / 180);
  const scale = Math.min(W / ((x1 - x0) * kx), H / (y1 - y0));
  const ox = (W - (x1 - x0) * kx * scale) / 2;
  const oy = (H - (y1 - y0) * scale) / 2;
  return {
    X: (lng: number) => ox + (lng - x0) * kx * scale,
    Y: (lat: number) => H - oy - (lat - y0) * scale,
  };
}

export function CoverageTab({
  coverage,
  junctions,
  links,
  people,
  onAssign,
  busy,
}: {
  coverage: ApiZoneCoverage[];
  junctions: ApiJunction[];
  links: ApiJunctionLink[];
  people: ApiMaintainer[];
  onAssign: (
    zoneId: number,
    assignments: Array<{ userId: number; role: 'primary' | 'backup' | null }>
  ) => Promise<void>;
  busy: boolean;
}) {
  const t = useTranslations('maintainers');
  const serverText = useServerText();
  const { num, statusLabel } = useMaintainerFormat();

  const [highlight, setHighlight] = useState<number | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; code: string } | null>(null);
  const [assigning, setAssigning] = useState<ApiZoneCoverage | null>(null);
  const [draft, setDraft] = useState<Record<number, 'primary' | 'backup' | null>>({});

  const { X, Y } = useMemo(() => projection(junctions), [junctions]);
  const zoneOf = useMemo(() => {
    const map = new Map<string, ApiZoneCoverage>();
    for (const zone of coverage) for (const code of zone.junctions) map.set(code, zone);
    return map;
  }, [coverage]);

  useEffect(() => {
    if (!assigning) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAssigning(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [assigning]);

  const tipZone = tip ? zoneOf.get(tip.code) : null;
  const tipJunction = tip ? junctions.find((junction) => junction.code === tip.code) : null;

  const roleLabel = (role: 'none' | 'primary' | 'backup') => t(`roles.${role}`);

  return (
    <section className="pane" aria-label={t('tabs.coverage')}>
      <div className="cov">
        <div className="mapbox">
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('coverage.mapLabel')}>
            <rect width={W} height={H} fill="var(--surface-2)" opacity="0.35" />
            {links
              .filter((link) => link.coords.length > 1)
              .map((link) => (
                <polyline
                  key={link.id}
                  points={link.coords
                    .map(([lng, lat]) => `${X(lng).toFixed(1)},${Y(lat).toFixed(1)}`)
                    .join(' ')}
                  fill="none"
                  stroke="var(--ink-3)"
                  strokeWidth={3.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.45}
                />
              ))}
            {junctions.map((junction) => {
              const zone = zoneOf.get(junction.code);
              if (!zone) return null;
              const bad = zone.onShiftNow.length === 0;
              const dim = highlight !== null && highlight !== zone.zoneId;
              return (
                <g
                  key={junction.id}
                  style={{ cursor: 'pointer', opacity: dim ? 0.25 : 1 }}
                  onMouseEnter={() =>
                    setTip({
                      x: X(junction.map_pos.lng),
                      y: Y(junction.map_pos.lat),
                      code: junction.code,
                    })
                  }
                  onMouseLeave={() => setTip(null)}
                  onClick={() => setHighlight(highlight === zone.zoneId ? null : zone.zoneId)}
                >
                  <rect
                    x={X(junction.map_pos.lng) - 9}
                    y={Y(junction.map_pos.lat) - 9}
                    width={18}
                    height={18}
                    fill={zone.color ?? 'var(--ink-3)'}
                    stroke={bad ? 'var(--pink-2)' : 'var(--bg)'}
                    strokeWidth={bad ? 3 : 2}
                  />
                  <text
                    x={X(junction.map_pos.lng)}
                    y={Y(junction.map_pos.lat) + 24}
                    textAnchor="middle"
                    style={{
                      font: '700 10px var(--font-mono), ui-monospace, monospace',
                      fill: 'var(--ink-2)',
                    }}
                  >
                    {junction.code}
                  </text>
                </g>
              );
            })}
          </svg>

          <div className="legend">
            {coverage.map((zone) => (
              <span key={zone.zoneId}>
                <i style={{ background: zone.color ?? 'var(--ink-3)' }} aria-hidden="true" />
                {zone.name} · {num(zone.junctions.length)}
              </span>
            ))}
            <span>
              <i
                style={{
                  background: 'none',
                  border: '2.5px solid var(--pink-2)',
                  width: 10,
                  height: 10,
                }}
                aria-hidden="true"
              />
              {t('coverage.nobodyOnShift')}
            </span>
            <span className="hint" style={{ fontSize: 11 }}>
              {t('coverage.clickHint')}
            </span>
          </div>

          {tip && tipZone && tipJunction && (
            <div className="tip" style={{ left: Math.min(tip.x + 14, W - 240), top: tip.y + 14 }}>
              <b>
                {tipJunction.code} · {tipJunction.name}
              </b>
              <div className="hint">{t('coverage.zoneName', { name: tipZone.name })}</div>
              <div style={{ marginTop: 6 }}>
                {t('roles.primary')}:{' '}
                {tipZone.primaries.length > 0
                  ? tipZone.primaries
                      .map((person) => `${person.name} (${statusLabel(person.status)})`)
                      .join(', ')
                  : '—'}
              </div>
              <div>
                {t('roles.backup')}:{' '}
                {tipZone.backups.length > 0
                  ? tipZone.backups
                      .map((person) => `${person.name} (${statusLabel(person.status)})`)
                      .join(', ')
                  : t('coverage.none')}
              </div>
            </div>
          )}
        </div>

        <div className="zones-list">
          {coverage.map((zone) => (
            <div key={zone.zoneId} className={`zone ${highlight === zone.zoneId ? 'hl' : ''}`}>
              <div className="zh">
                <i style={{ background: zone.color ?? 'var(--ink-3)' }} aria-hidden="true" />
                <b>{zone.name}</b>
                <span className="hint">
                  {t('coverage.junctionCount', { count: zone.junctions.length })}
                </span>
                <span className="sp" />
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    const next: Record<number, 'primary' | 'backup' | null> = {};
                    for (const person of people) {
                      const entry = person.zones.find((z) => z.zoneId === zone.zoneId);
                      next[person.id] = entry?.role ?? null;
                    }
                    setDraft(next);
                    setAssigning(zone);
                  }}
                >
                  {t('coverage.assign')}
                </button>
              </div>

              {zone.description && (
                <div className="hint" style={{ marginTop: -4 }}>
                  {zone.description}
                </div>
              )}

              <div className="people">
                {[
                  ...zone.primaries.map((p) => ({ p, role: 'primary' as const })),
                  ...zone.backups.map((p) => ({ p, role: 'backup' as const })),
                ].map(({ p, role }) => (
                  <div className="pr" key={`${role}-${p.id}`}>
                    <span
                      className="av sm"
                      style={{ background: avatarColour(p.id) }}
                      aria-hidden="true"
                    >
                      {initials(p.name)}
                    </span>
                    <span>
                      {p.name} <span className="role">{roleLabel(role)}</span>
                    </span>
                    <span className={`st ${p.status}`}>
                      <i aria-hidden="true" />
                      {statusLabel(p.status)}
                    </span>
                  </div>
                ))}
                {zone.primaries.length === 0 && zone.backups.length === 0 && (
                  <div className="hint">{t('coverage.nobodyAssigned')}</div>
                )}
              </div>

              {zone.warnings.length > 0 ? (
                zone.warnings.map((warning, index) => (
                  <div key={index} className={`warnline ${warning.level === 'bad' ? 'bad' : ''}`}>
                    {serverText(warning.text)}
                  </div>
                ))
              ) : (
                <div className="okline">{t('coverage.ok')}</div>
              )}
            </div>
          ))}
        </div>
      </div>

      {assigning && (
        <div className="scrim" onClick={() => setAssigning(null)}>
          <div
            className="modal"
            role="dialog"
            aria-label={t('coverage.assignTitle', { name: assigning.name })}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mh">
              <h2>{t('coverage.assignTitle', { name: assigning.name })}</h2>
              <button
                type="button"
                className="xbtn"
                aria-label={t('common.close')}
                onClick={() => setAssigning(null)}
              >
                ×
              </button>
            </div>
            <div className="mb">
              <p className="hint">
                {t('coverage.junctionList', {
                  count: assigning.junctions.length,
                  list: assigning.junctions.join(', '),
                })}
              </p>
              {people
                .filter((person) => person.status !== 'suspended')
                .map((person) => (
                  <div className="zrow" key={person.id}>
                    <i style={{ background: avatarColour(person.id) }} aria-hidden="true" />
                    <div>
                      {person.fullName}
                      <div className="zd">@{person.username}</div>
                    </div>
                    <div className="mini-seg" role="radiogroup" aria-label={person.fullName}>
                      {(['none', 'primary', 'backup'] as const).map((role) => (
                        <button
                          key={role}
                          type="button"
                          aria-pressed={
                            (draft[person.id] ?? null) === (role === 'none' ? null : role)
                          }
                          onClick={() =>
                            setDraft((current) => ({
                              ...current,
                              [person.id]: role === 'none' ? null : role,
                            }))
                          }
                        >
                          {roleLabel(role)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
            </div>
            <div className="mf">
              <span className="sp" />
              <button type="button" className="btn ghost" onClick={() => setAssigning(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn solid"
                disabled={busy}
                onClick={async () => {
                  const changes = Object.entries(draft).map(([userId, role]) => ({
                    userId: Number(userId),
                    role,
                  }));
                  await onAssign(assigning.zoneId, changes);
                  setAssigning(null);
                }}
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
