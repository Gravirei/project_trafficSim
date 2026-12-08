'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { loadToken } from '@/lib/auth/session';
import { buildPaths } from '@/lib/sim/geometry';
import type { JunctionDef } from '@/lib/sim/types';
import {
  createJunctionSocket,
  type DeskCommand,
  type PresencePayload,
  type WireLog,
  type WireSnapshot,
} from '@/lib/junction/socket';

export interface JunctionFeed {
  def: JunctionDef | null;
  paths: ReturnType<typeof buildPaths> | null;
  snapshot: WireSnapshot | null;
  logs: WireLog['entries'];
  presence: PresencePayload | null;
  error: string | null;
  connected: boolean;
  command: (command: DeskCommand) => void;
  takeControl: () => void;
  releaseControl: () => void;
}

/**
 * Subscribes to one junction's server-side simulation.
 *
 * The socket carries the definition once and then a compact tick at a fixed
 * rate. Nothing is simulated in the browser: this is a viewport onto the
 * authoritative state, so every viewer of a junction sees the same traffic.
 */
export function useJunctionFeed(junctionId: string): JunctionFeed {
  const [def, setDef] = useState<JunctionDef | null>(null);
  const [paths, setPaths] = useState<ReturnType<typeof buildPaths> | null>(null);
  const [snapshot, setSnapshot] = useState<WireSnapshot | null>(null);
  const [logs, setLogs] = useState<WireLog['entries']>([]);
  const [presence, setPresence] = useState<PresencePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    const token = loadToken();
    if (!token) return;

    const socket = createJunctionSocket(token);
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      socket.emit('junction:join', { id: junctionId });
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('junction:def', (payload: { id: string; def: JunctionDef }) => {
      setDef(payload.def);
      setPaths(buildPaths(payload.def));
    });
    socket.on('junction:tick', (next: WireSnapshot) => {
      if (next.id === junctionId) setSnapshot(next);
    });
    socket.on('junction:log', (next: WireLog) => {
      if (next.id === junctionId) setLogs(next.entries);
    });
    socket.on('junction:presence', (next: PresencePayload) => {
      if (next.id === junctionId) setPresence(next);
    });
    socket.on('junction:error', (payload: { id?: string; error: string }) => {
      if (!payload.id || payload.id === junctionId) setError(payload.error);
    });

    return () => {
      socket.emit('junction:leave', { id: junctionId });
      socket.disconnect();
      socketRef.current = null;
    };
  }, [junctionId]);

  const command = useCallback(
    (next: DeskCommand) => {
      socketRef.current?.emit('junction:command', { id: junctionId, command: next });
    },
    [junctionId]
  );

  const takeControl = useCallback(() => {
    socketRef.current?.emit('junction:take-control', { id: junctionId });
  }, [junctionId]);

  const releaseControl = useCallback(() => {
    socketRef.current?.emit('junction:release-control', { id: junctionId });
  }, [junctionId]);

  return {
    def,
    paths,
    snapshot,
    logs,
    presence,
    error,
    connected,
    command,
    takeControl,
    releaseControl,
  };
}
