/**
 * Sim step orchestrator.
 * Verbatim port of traffic.html `step()` line 1144-1150.
 */

import { stepController } from './controller';
import { arrivalRate, CONTROL } from './constants';
import { trySpawn, updatePeds, updateVehicles } from './vehicles';
import type { SimState } from './types';

/** Upper bound on vehicles drawn at once; more arrivals wait upstream. */
const MAX_VEHICLES = 130;

export function step(S: SimState, dt: number): void {
  S.simT += dt;
  const n = S.J.legs.length;
  const smoothing = Math.min(1, dt / CONTROL.rateWindow);
  for (let k = 0; k < n; k++) {
    // Arrivals are a Poisson process: in each short tick an arrival occurs with
    // probability rate × dt. An arrival is never discarded; if the approach
    // entry is blocked it waits upstream and enters as soon as there is room.
    const arrived = S.rng() < arrivalRate(S.G.demand[k]) * dt ? 1 : 0;
    S.pending[k] += arrived;
    // What an upstream count detector would report, smoothed over the window.
    S.arrRate[k] += (arrived / dt - S.arrRate[k]) * smoothing;
    if (S.pending[k] > 0 && S.vehs.length < MAX_VEHICLES && trySpawn(S, k)) S.pending[k]--;
  }
  stepController(S, dt);
  updateVehicles(S, dt);
  updatePeds(S, dt);
  // Prune exit history beyond 95s window (matches HTML line 1149)
  while (S.exits.length && S.exits[0] < S.simT - 95) S.exits.shift();
}
