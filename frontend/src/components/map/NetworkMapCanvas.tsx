'use client';

import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useAppearance } from '@/components/appearance/AppearanceProvider';
import {
  isOffline,
  junctionBounds,
  roadFeatures,
  totalQueue,
  type LiveJunction,
} from '@/lib/network/map';
import type { ApiJunctionLink } from '@/lib/api/types';

maplibregl.setWorkerUrl('/maplibre-gl-worker.mjs');

const STYLE = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
} as const;

/**
 * MapLibre has no dash offset, so the flow line is animated by stepping
 * through dash patterns that are one step out of phase with each other.
 */
const FLOW_DASHES: number[][] = [
  [0, 4, 3],
  [0.5, 4, 2.5],
  [1, 4, 2],
  [1.5, 4, 1.5],
  [2, 4, 1],
  [2.5, 4, 0.5],
  [3, 4, 0],
  [0, 0.5, 3, 3.5],
  [0, 1, 3, 3],
  [0, 1.5, 3, 2.5],
  [0, 2, 3, 2],
  [0, 2.5, 3, 1.5],
  [0, 3, 3, 1],
  [0, 3.5, 3, 0.5],
];

const FLOW_INTERVAL_MS = 90;

export type MapPadding = number | { top: number; bottom: number; left: number; right: number };

interface NetworkMapCanvasProps {
  junctions: LiveJunction[];
  links: ApiJunctionLink[];
  /** Embedded in the dashboard: the page scrolls, the map zooms with Ctrl/⌘. */
  embedded: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  padding?: MapPadding;
  /** Markers that do not match are dimmed rather than removed. */
  filter?: (junction: LiveJunction) => boolean;
  /** Fly to a junction when it is selected from outside the map. */
  flyToSelected?: boolean;
  /**
   * False while the desk covers the map. The map stays mounted so returning is
   * instant and the view is unchanged; MapLibre is told to re-measure when it
   * becomes visible again.
   */
  visible?: boolean;
}

/**
 * The one map both console screens use. It owns the MapLibre instance, the
 * street layers and the junction markers; the page owns the data and passes it
 * down, so there is a single socket subscription per screen.
 */
export function NetworkMapCanvas({
  junctions,
  links,
  embedded,
  selected,
  onSelect,
  padding = 70,
  filter,
  flyToSelected = false,
  visible = true,
}: NetworkMapCanvasProps) {
  const { mode } = useAppearance();
  const container = useRef<HTMLDivElement | null>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef(new Map<string, { node: HTMLDivElement; lamp: HTMLElement }>());
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const styleReady = useRef(false);

  const junctionKey = junctions.map((j) => j.id).join(',');

  // The map is built once; theme and data are applied by the effects below.
  useEffect(() => {
    if (!container.current) return;
    const instance = new maplibregl.Map({
      container: container.current,
      style: STYLE[mode],
      bounds: junctionBounds(junctions),
      fitBoundsOptions: { padding },
      attributionControl: { compact: true },
      cooperativeGestures: embedded,
      dragRotate: false,
      pitchWithRotate: false,
    });
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    instance.on('click', () => onSelectRef.current(null));
    map.current = instance;
    const owned = markers.current;

    return () => {
      owned.clear();
      styleReady.current = false;
      instance.remove();
      map.current = null;
    };
    // A theme change re-applies the style rather than rebuilding the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded]);

  // Markers exist once per junction; their state is updated in place below so
  // nothing under the pointer is rebuilt on every tick.
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    for (const junction of junctions) {
      if (markers.current.has(junction.id)) continue;
      const node = document.createElement('div');
      node.className = 'jm';
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      const box = document.createElement('span');
      box.className = 'b';
      const lamp = document.createElement('i');
      box.append(lamp);
      const code = document.createElement('span');
      code.className = 'c';
      code.textContent = junction.code;
      node.append(box, code);

      const select = () => onSelectRef.current(junction.id);
      node.addEventListener('click', (event) => {
        event.stopPropagation();
        select();
      });
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      });

      new maplibregl.Marker({ element: node, anchor: 'top', offset: [0, -11] })
        .setLngLat([junction.lng, junction.lat])
        .addTo(instance);
      markers.current.set(junction.id, { node, lamp });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [junctionKey]);

  // Street layers, re-applied after every style change.
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;

    const addLayers = () => {
      if (instance.getSource('roads')) return;
      const dark = mode === 'dark';
      instance.addSource('roads', { type: 'geojson', data: roadFeatures(links, byId()) });
      // A casing keeps the colour legible on both basemaps.
      instance.addLayer({
        id: 'roads-case',
        type: 'line',
        source: 'roads',
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          'line-color': dark ? '#070a24' : '#ffffff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 5, 16, 11, 18, 18],
          'line-opacity': 0.9,
        },
      });
      instance.addLayer({
        id: 'roads',
        type: 'line',
        source: 'roads',
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          'line-color': ['get', 'c'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3, 16, 6, 18, 11],
        },
      });
      // Moving dashes read as traffic flowing; offline approaches are excluded.
      instance.addLayer({
        id: 'roads-flow',
        type: 'line',
        source: 'roads',
        filter: ['==', ['get', 'off'], 0],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': dark ? '#0a0f30' : '#ffffff',
          'line-opacity': 0.55,
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1, 16, 2, 18, 3],
          'line-dasharray': FLOW_DASHES[0],
        },
      });
      styleReady.current = true;
    };

    const byId = () => new Map(junctions.map((j) => [j.id, j]));

    if (instance.isStyleLoaded()) addLayers();
    instance.on('style.load', addLayers);
    return () => {
      instance.off('style.load', addLayers);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, junctionKey]);

  // Theme switch: the style is replaced, and `style.load` re-adds the layers.
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    instance.setStyle(STYLE[mode]);
  }, [mode]);

  // Flow animation.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let step = 0;
    const timer = setInterval(() => {
      const instance = map.current;
      if (!instance || !instance.getLayer('roads-flow')) return;
      step = (step + 1) % FLOW_DASHES.length;
      instance.setPaintProperty('roads-flow', 'line-dasharray', FLOW_DASHES[step]);
    }, FLOW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  // Every tick: refresh the street colours and the marker state in place.
  useEffect(() => {
    const instance = map.current;
    if (!instance || !styleReady.current) return;
    const source = instance.getSource('roads') as maplibregl.GeoJSONSource | undefined;
    source?.setData(roadFeatures(links, new Map(junctions.map((j) => [j.id, j]))));

    for (const junction of junctions) {
      const marker = markers.current.get(junction.id);
      if (!marker) continue;
      const offline = isOffline(junction);
      marker.lamp.className = offline ? 'OFF' : junction.interval;
      marker.node.classList.toggle(
        'alert',
        junction.alerts.some((a) => a.severity === 'critical')
      );
      marker.node.classList.toggle('sel', junction.id === selected);
      marker.node.classList.toggle('dim', filter ? !filter(junction) : false);
      const label = `${junction.code} ${junction.name} · ${
        offline ? 'offline' : `${totalQueue(junction)} queued`
      }`;
      marker.node.title = label;
      marker.node.setAttribute('aria-label', label);
    }
  }, [junctions, links, selected, filter]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !visible) return;
    instance.resize();
  }, [visible]);

  // Selecting from a list flies the map to the junction.
  useEffect(() => {
    const instance = map.current;
    if (!instance || !selected || !flyToSelected) return;
    const junction = junctions.find((j) => j.id === selected);
    if (!junction) return;
    instance.easeTo({
      center: [junction.lng, junction.lat],
      zoom: Math.max(instance.getZoom(), 16),
      duration: 600,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, flyToSelected]);

  return <div ref={container} className="ml" />;
}
