'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Socket } from 'socket.io-client';
import { useAppearance } from '@/components/appearance/AppearanceProvider';
import { useSession } from '@/components/auth/SessionProvider';
import { loadToken } from '@/lib/auth/session';
import { createJunctionSocket } from '@/lib/junction/socket';
import type { ApiJunction } from '@/lib/api/types';

// Turbopack does not resolve the worker bundle that ships with the package, so
// it is served from /public and pointed at explicitly.
maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs');

interface JunctionStatus {
  id: string;
  phase: number;
  interval: string;
  queues: number[];
  served: number;
  waitAvg: number;
}

interface NetworkStatus {
  junctions: JunctionStatus[];
  viewers: Record<string, number>;
}

/** Metres of road drawn outward from a junction for the congestion overlay. */
const APPROACH_METRES = 140;

function destination(
  lat: number,
  lng: number,
  bearingDeg: number,
  metres: number
): [number, number] {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (metres / 111_320) * Math.cos(rad);
  const dLng = (metres / (111_320 * Math.cos((lat * Math.PI) / 180))) * Math.sin(rad);
  return [lng + dLng, lat + dLat];
}

function queueColour(depth: number): string {
  if (depth > 12) return '#ef4444';
  if (depth > 6) return '#f59e0b';
  return '#3b82f6';
}

function intervalColour(interval: string): string {
  if (interval === 'G') return '#34d399';
  if (interval === 'Y') return '#f59e0b';
  if (interval === 'WALK') return '#60a5fa';
  return '#ef4444';
}

export function NetworkMap({ junctions }: { junctions: ApiJunction[] }) {
  const t = useTranslations('map');
  const router = useRouter();
  const { mode } = useAppearance();
  const { session, api } = useSession();
  const container = useRef<HTMLDivElement | null>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [status, setStatus] = useState<NetworkStatus>({ junctions: [], viewers: {} });
  const [alerted, setAlerted] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const styleUrl =
    mode === 'dark'
      ? 'https://tiles.openfreemap.org/styles/dark'
      : 'https://tiles.openfreemap.org/styles/positron';

  const centre = useMemo<[number, number]>(() => {
    if (junctions.length === 0) return [139.769, 35.6735];
    const lat = junctions.reduce((a, j) => a + j.map_pos.lat, 0) / junctions.length;
    const lng = junctions.reduce((a, j) => a + j.map_pos.lng, 0) / junctions.length;
    return [lng, lat];
  }, [junctions]);

  useEffect(() => {
    if (!container.current) return;
    const instance = new maplibregl.Map({
      container: container.current,
      style: styleUrl,
      center: centre,
      zoom: 15,
      attributionControl: { compact: true },
    });
    map.current = instance;
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

    instance.on('error', (e: { error?: { message?: string } }) =>
      setError(e.error?.message ?? 'map error')
    );

    // The container can settle after the map is constructed; MapLibre sizes the
    // canvas from it once, so force a re-measure when layout is done.
    const resize = () => instance.resize();
    requestAnimationFrame(resize);
    setTimeout(resize, 250);

    instance.on('load', () => {
      instance.resize();

      // Frame the junction cluster rather than a fixed zoom, so a narrow
      // viewport does not clip it.
      const bounds = new maplibregl.LngLatBounds();
      for (const j of junctions) bounds.extend([j.map_pos.lng, j.map_pos.lat]);
      if (!bounds.isEmpty()) {
        instance.fitBounds(bounds, { padding: 96, maxZoom: 16, duration: 0 });
      }

      instance.addSource('junctions', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      instance.addSource('approaches', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      instance.addLayer({
        id: 'approaches-line',
        type: 'line',
        source: 'approaches',
        layout: { 'line-cap': 'round' },
        paint: { 'line-width': 5, 'line-opacity': 0.75, 'line-color': ['get', 'colour'] },
      });

      instance.addLayer({
        id: 'junctions-halo',
        type: 'circle',
        source: 'junctions',
        paint: {
          'circle-radius': 16,
          'circle-color': ['get', 'colour'],
          'circle-opacity': 0.18,
        },
      });

      instance.addLayer({
        id: 'junctions-dot',
        type: 'circle',
        source: 'junctions',
        paint: {
          'circle-radius': 6,
          'circle-color': ['get', 'colour'],
          'circle-stroke-width': 2,
          'circle-stroke-color': ['get', 'ring'],
        },
      });

      instance.addLayer({
        id: 'junctions-label',
        type: 'symbol',
        source: 'junctions',
        layout: {
          'text-field': ['get', 'code'],
          'text-size': 11,
          'text-offset': [0, 1.6],
          'text-font': ['Noto Sans Regular'],
        },
        paint: { 'text-color': ['get', 'label'] },
      });

      instance.on('click', 'junctions-dot', (event: maplibregl.MapLayerMouseEvent) => {
        const id = event.features?.[0]?.properties?.id as string | undefined;
        if (id) setSelected(id);
      });
      instance.on('mouseenter', 'junctions-dot', () => {
        instance.getCanvas().style.cursor = 'pointer';
      });
      instance.on('mouseleave', 'junctions-dot', () => {
        instance.getCanvas().style.cursor = '';
      });
    });

    return () => {
      instance.remove();
      map.current = null;
    };
  }, [styleUrl, centre, junctions]);

  // One room for the whole network, and only for clients that ask for it.
  useEffect(() => {
    const token = loadToken();
    if (!token) return;
    const socket: Socket = createJunctionSocket(token);
    socket.on('connect', () => socket.emit('network:subscribe'));
    socket.on('network:status', (next: NetworkStatus) => setStatus(next));
    return () => {
      socket.disconnect();
    };
  }, []);

  // Open alerts mark their junction on the map.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getAlerts('open')
        .then((rows) => {
          if (!cancelled) setAlerted(new Set(rows.map((r) => r.junction_id)));
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api]);

  // Push live status into the map sources.
  useEffect(() => {
    const instance = map.current;
    if (!instance || !instance.isStyleLoaded()) return;

    const byId = new Map(status.junctions.map((j) => [j.id, j]));

    const points = junctions.map((j) => {
      const live = byId.get(j.id);
      return {
        type: 'Feature' as const,
        properties: {
          id: j.id,
          code: j.code,
          colour: intervalColour(live?.interval ?? 'R'),
          ring: alerted.has(j.id) ? '#ef4444' : mode === 'dark' ? '#05070b' : '#ffffff',
          label: mode === 'dark' ? '#e9edf3' : '#0b1220',
        },
        geometry: { type: 'Point' as const, coordinates: [j.map_pos.lng, j.map_pos.lat] },
      };
    });

    const lines = junctions.flatMap((j) => {
      const live = byId.get(j.id);
      return j.leg_angles.map((angle, leg) => ({
        type: 'Feature' as const,
        properties: { colour: queueColour(live?.queues[leg] ?? 0) },
        geometry: {
          type: 'LineString' as const,
          coordinates: [
            [j.map_pos.lng, j.map_pos.lat],
            destination(j.map_pos.lat, j.map_pos.lng, angle, APPROACH_METRES),
          ],
        },
      }));
    });

    (instance.getSource('junctions') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: points,
    });
    (instance.getSource('approaches') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: lines,
    });
  }, [status, junctions, mode, alerted]);

  const totalQueue = status.junctions.reduce(
    (sum, j) => sum + j.queues.reduce((a, b) => a + b, 0),
    0
  );
  const serving = status.junctions.filter((j) => j.interval === 'G').length;
  const chosen = junctions.find((j) => j.id === selected);
  const controllable = useMemo(() => {
    if (!selected || !session) return false;
    const ids = session.controllableJunctionIds;
    return ids === null || ids.includes(selected);
  }, [selected, session]);

  return (
    <div className="absolute inset-0 overflow-hidden">
      {/* MapLibre forces position:relative on the element it is given, so the
          positioning lives on this wrapper and the map gets a full-size child. */}
      <div ref={container} className="h-full w-full" />

      <div className="pointer-events-none absolute top-6 left-7">
        <div className="text-[15px] font-light leading-tight">
          Tokyo
          <br />
          Network
        </div>
        <div className="lbl mt-2">{t('junctionCount', { count: junctions.length })}</div>
      </div>

      <div className="pointer-events-none absolute top-6 right-7 text-right">
        <div className="numeral text-[30px]">{serving}</div>
        <div className="lbl mt-1">{t('serving')}</div>
      </div>

      <div className="pointer-events-none absolute bottom-7 left-7">
        <div className="numeral text-[30px]">{totalQueue}</div>
        <div className="lbl mt-1">{t('queued')}</div>
      </div>

      {chosen && (
        <div className="glass absolute top-24 right-7 w-72 p-5">
          <div className="mono text-[11px] text-accent">{chosen.code}</div>
          <div className="mt-1 text-[17px] font-light">{chosen.name}</div>
          <div className="lbl mt-1.5">
            {chosen.shape} · {chosen.legs} {t('approaches')}
          </div>
          <div className="mt-4 border-t border-hair pt-3 text-[12px] text-muted">
            {t('viewers', { count: status.viewers[chosen.id] ?? 0 })}
          </div>
          <button
            type="button"
            onClick={() => router.push(`/app/desk/${chosen.id}`)}
            className="mt-4 h-8 w-full rounded-md bg-accent-solid text-[12.5px] font-medium text-accent-on transition-opacity hover:opacity-90"
          >
            {t('openDesk')}
          </button>
          {!controllable && <div className="lbl mt-3">{t('viewOnly')}</div>}
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="absolute bottom-7 left-1/2 -translate-x-1/2 text-[12px] text-fault"
        >
          {error}
        </p>
      )}
    </div>
  );
}
