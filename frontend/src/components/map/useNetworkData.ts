'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { useSession } from '@/components/auth/SessionProvider';
import { loadToken } from '@/lib/auth/session';
import { createJunctionSocket } from '@/lib/junction/socket';
import { joinJunctions, type LiveJunction, type NetworkStatus } from '@/lib/network/map';
import type { ApiAlert, ApiDevice, ApiJunction, ApiJunctionLink } from '@/lib/api/types';

const POLL_MS = 15_000;

export interface NetworkData {
  junctions: LiveJunction[];
  links: ApiJunctionLink[];
  alerts: ApiAlert[];
  devices: ApiDevice[];
  viewers: Record<string, number>;
  loading: boolean;
}

/**
 * The one place a screen subscribes to the network. Each consumer gets a
 * single socket room, a single fleet/alerts poll and a single junction join,
 * so the dashboard and the map never run duplicate timers.
 */
export function useNetworkData(): NetworkData {
  const { api, status } = useSession();
  const [definitions, setDefinitions] = useState<ApiJunction[]>([]);
  const [links, setLinks] = useState<ApiJunctionLink[]>([]);
  const [devices, setDevices] = useState<ApiDevice[]>([]);
  const [alerts, setAlerts] = useState<ApiAlert[]>([]);
  const [network, setNetwork] = useState<NetworkStatus>({ junctions: [], viewers: {} });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (status !== 'ready') return;
    let cancelled = false;
    Promise.all([api.getJunctions(), api.getJunctionLinks()])
      .then(([defs, rows]) => {
        if (cancelled) return;
        setDefinitions(defs);
        setLinks(rows);
      })
      .catch(() => {
        // A failed load leaves the previous network on screen rather than
        // blanking it.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, status]);

  useEffect(() => {
    if (status !== 'ready') return;
    let cancelled = false;
    const load = () => {
      Promise.all([api.getFleet(), api.getAlerts('open')])
        .then(([fleet, open]) => {
          if (cancelled) return;
          setDevices(fleet);
          setAlerts(open);
        })
        .catch(() => {
          // A failed poll must not take the screen down.
        });
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, status]);

  // One room for the whole network, and only for clients that ask for it.
  useEffect(() => {
    const token = loadToken();
    if (!token) return;
    const socket: Socket = createJunctionSocket(token);
    socket.on('connect', () => socket.emit('network:subscribe'));
    socket.on('network:status', (next: NetworkStatus) => setNetwork(next));
    return () => {
      socket.disconnect();
    };
  }, []);

  const junctions = useMemo(
    () => joinJunctions(definitions, network, devices, alerts),
    [definitions, network, devices, alerts]
  );

  return { junctions, links, alerts, devices, viewers: network.viewers, loading };
}
