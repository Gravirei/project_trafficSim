'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { buildJunctionGeometry, SZ } from '@/lib/sim/junctionGeometry';
import {
  drawScene,
  type SceneState,
  type SceneVehicle,
  type SceneView,
} from '@/lib/sim/render-scene';
import {
  advanceClock,
  createBuffer,
  createClock,
  interpolate,
  pushSnapshot,
  type InterpSnapshot,
  type InterpVehicle,
} from '@/lib/sim/interpolate';
import type { JunctionDef } from '@/lib/sim/types';
import type { WireSnapshot } from '@/lib/junction/socket';
import { useAppearance } from '@/components/appearance/AppearanceProvider';

const ZOOM_MIN = 1;
const ZOOM_MAX = 6;

interface DeskCanvasProps {
  def: JunctionDef;
  snapshot: WireSnapshot | null;
  labels: boolean;
  detectors: boolean;
  paths: boolean;
}

/**
 * The junction view. The canvas fills its window at any aspect ratio, the scene
 * covers the longer side and crops the shorter one, and pan limits keep it
 * covered at every zoom so no blank band can appear.
 *
 * Drawing is vector: the backing store is the displayed size times the device
 * pixel ratio and the static scene is redrawn through the zoom transform every
 * frame, so it stays sharp at 600%.
 */
export function DeskCanvas({ def, snapshot, labels, detectors, paths }: DeskCanvasProps) {
  const t = useTranslations('desk');
  const { resolved: mode } = useAppearance();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<SceneView>({ z: 1, cx: SZ / 2, cy: SZ / 2 });
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);

  const geometry = useMemo(
    () => buildJunctionGeometry(def.legs, (def.hw as number) ?? 34),
    [def.legs, def.hw]
  );

  // The snapshots live in a ref, not in React state: the animation loop must
  // not be torn down and rebuilt ten times a second.
  const bufferRef = useRef(createBuffer());
  const clockRef = useRef(createClock());

  useEffect(() => {
    if (!snapshot) return;
    const vehicles: InterpVehicle[] = snapshot.vehicles.map((r) => ({
      id: r[0] as number,
      x: r[1] as number,
      y: r[2] as number,
      ang: r[3] as number,
      v: r[4] as number,
      brk: r[5] as number,
      len: r[6] as number,
      w: r[7] as number,
      type: r[8] as string,
      color: r[9] as string,
      legA: r[10] as number,
      laneId: r[11] as number,
      s: r[12] as number,
    }));
    const next: InterpSnapshot = {
      id: snapshot.id,
      simT: snapshot.simT,
      receivedAt: performance.now(),
      vehicles,
      peds: snapshot.peds.map((r) => ({ leg: r[0], dir: r[1], t: r[2], off: r[3] })),
      source: snapshot,
    };
    pushSnapshot(bufferRef.current, next);
  }, [snapshot]);

  const cssBase = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return 1;
    return Math.max(el.clientWidth, el.clientHeight) / SZ;
  }, []);

  const clampView = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const v = viewRef.current;
    v.z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.z));
    const k = cssBase() * v.z;
    const hx = el.clientWidth / 2 / k;
    const hy = el.clientHeight / 2 / k;
    v.cx = Math.max(hx, Math.min(SZ - hx, v.cx));
    v.cy = Math.max(hy, Math.min(SZ - hy, v.cy));
    setZoom(v.z);
  }, [cssBase]);

  const resetView = useCallback(() => {
    viewRef.current = { z: 1, cx: SZ / 2, cy: SZ / 2 };
    clampView();
  }, [clampView]);

  /** Zoom keeping the scene point under (px, py) fixed. */
  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      const el = canvasRef.current;
      if (!el) return;
      const v = viewRef.current;
      const W = el.clientWidth;
      const H = el.clientHeight;
      const sx = v.cx + (px - W / 2) / (cssBase() * v.z);
      const sy = v.cy + (py - H / 2) / (cssBase() * v.z);
      v.z *= factor;
      clampView();
      v.cx = sx - (px - W / 2) / (cssBase() * v.z);
      v.cy = sy - (py - H / 2) / (cssBase() * v.z);
      clampView();
    },
    [cssBase, clampView]
  );

  const fit = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(240, Math.round(el.clientWidth * dpr));
    const h = Math.max(240, Math.round(el.clientHeight * dpr));
    if (el.width !== w || el.height !== h) {
      el.width = w;
      el.height = h;
      clampView();
    }
  }, [clampView]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  // One long-lived animation loop. It reads the snapshot buffer from a ref, so
  // a new snapshot never restarts it.
  useEffect(() => {
    let id = 0;
    const frame = () => {
      const el = canvasRef.current;
      const buffer = bufferRef.current;
      if (el && buffer.snapshots.length > 0) {
        const renderSimT = advanceClock(clockRef.current, buffer, performance.now());
        const frameData = interpolate(buffer, renderSimT);
        if (frameData) {
          const base = frameData.base.source as WireSnapshot;
          const state: SceneState = {
            vehicles: frameData.vehicles.map((v): SceneVehicle => ({
              x: v.x,
              y: v.y,
              ang: v.ang,
              v: v.v,
              len: v.len,
              w: v.w,
              type: v.type as SceneVehicle['type'],
              color: v.color,
              brk: v.brk === 1,
              legA: v.legA,
              laneId: v.laneId,
              s: v.s,
            })),
            peds: frameData.peds.map((p) => ({
              leg: p.leg,
              dir: (p.dir === -1 ? -1 : 1) as 1 | -1,
              t: p.t,
              off: p.off,
            })),
            phase: base.phase,
            interval: base.interval,
            simT: frameData.simT,
            queues: base.queues,
            pedActive: base.pedActive,
            pedSide: base.pedSide,
            pedPending: base.pedPending,
          };
          drawScene(el, geometry, def, state, {
            theme: mode === 'light' ? 'light' : 'dark',
            view: viewRef.current,
            labels,
            detectors,
            paths,
          });
        }
      }
      id = requestAnimationFrame(frame);
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [geometry, def, mode, labels, detectors, paths]);

  // wheel / trackpad zoom around the pointer
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(Math.exp(-event.deltaY * 0.0018), event.clientX - rect.left, event.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // drag to pan, two-finger pinch to zoom
  const pointers = useRef(new Map<number, [number, number]>());
  const pinch = useRef(0);

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const el = canvasRef.current;
    if (!el) return;
    el.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    setDragging(true);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const el = canvasRef.current;
    if (!el || !pointers.current.has(event.pointerId)) return;
    const previous = pointers.current.get(event.pointerId)!;
    pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    const v = viewRef.current;
    const k = 1 / (cssBase() * v.z);

    if (pointers.current.size === 1) {
      v.cx -= (event.clientX - previous[0]) * k;
      v.cy -= (event.clientY - previous[1]) * k;
      clampView();
      return;
    }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const rect = el.getBoundingClientRect();
      if (pinch.current) {
        zoomAt(
          distance / pinch.current,
          (a[0] + b[0]) / 2 - rect.left,
          (a[1] + b[1]) / 2 - rect.top
        );
      }
      pinch.current = distance;
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(event.pointerId);
    pinch.current = 0;
    if (pointers.current.size === 0) setDragging(false);
  };

  const centre = (): [number, number] => {
    const el = canvasRef.current;
    return el ? [el.clientWidth / 2, el.clientHeight / 2] : [0, 0];
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    if (event.key === '+' || event.key === '=') zoomAt(1.5, ...centre());
    else if (event.key === '-') zoomAt(1 / 1.5, ...centre());
    else if (event.key === '0') resetView();
    else if (event.key.startsWith('Arrow')) {
      const step = 30 / v.z;
      v.cx += event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
      v.cy += event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
      clampView();
    } else return;
    event.preventDefault();
  };

  return (
    <div className="desk-canvaswrap">
      <canvas
        ref={canvasRef}
        className={dragging ? 'dragging' : undefined}
        tabIndex={0}
        role="img"
        aria-label={t('canvasLabel', { code: def.code, name: def.name })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onDoubleClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          zoomAt(2, event.clientX - rect.left, event.clientY - rect.top);
        }}
      />
      <div className="zoomctl" role="group" aria-label={t('zoom')}>
        <button type="button" aria-label={t('zoomIn')} onClick={() => zoomAt(1.5, ...centre())}>
          +
        </button>
        <button
          type="button"
          aria-label={t('zoomOut')}
          onClick={() => zoomAt(1 / 1.5, ...centre())}
        >
          −
        </button>
        <button
          type="button"
          aria-label={t('resetView')}
          title={t('resetView')}
          onClick={resetView}
        >
          ⟲
        </button>
      </div>
      <div className="zoomlvl">{Math.round(zoom * 100)}%</div>
      <div className="zoomhint">{t('zoomHint')}</div>
    </div>
  );
}
