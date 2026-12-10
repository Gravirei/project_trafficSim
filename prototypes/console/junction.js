/* GREENWAVE junction view — demo engine (geometry + demo simulator + pixel renderer).
   Fixes shown here, to be ported to the app:
   1. Lanes always inside the road: half-width = lanesPerDir × laneW, lane centres at (k + 0.5) × laneW.
      (The seed sets hw=34 but off1=51, so the outer lane sits 17 px beyond the road edge.)
   2. Leg bearings are COMPASS bearings (0 = north, clockwise). Screen angle = bearing − 90°, so the view is north-up
      like the network map. (The seed names legs as if bearings were screen angles, which rotates names by 90°.)
   3. Left-hand traffic (Bangladesh): inbound lanes on the left of the driver; L = kerb-side short turn, R crosses traffic.
   4. Junction box from road-edge intersections, so skewed and T junctions join cleanly; stop lines sit just outside it.
   Live values are SIMULATED in the browser for the demo. */
(function () {
  const JX = (window.JX = {});
  const SZ = 480,
    C = 240,
    EDGE = 262; // logical canvas, centre, distance to draw roads to
  const LW = 14,
    SW = 11,
    GUT = 2; // lane width, sidewalk width, kerb gutter (scene units; ~4 per metre)
  const RAD = Math.PI / 180;
  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

  function rng(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]],
    sub = (a, b) => [a[0] - b[0], a[1] - b[1]],
    mul = (a, k) => [a[0] * k, a[1] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1],
    cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  const cw = (u) => [-u[1], u[0]],
    ccw = (u) => [u[1], -u[0]]; // screen coords (y down): cw = clockwise normal

  /* ---------------- geometry ---------------- */
  JX.build = function (def) {
    const lanes = def.hw >= 68 ? 2 : 1; // lanes per direction, from the seed's hw
    const w = lanes * LW + GUT; // road half-width
    const legs = def.bearings.map((b, i) => {
      const th = (b - 90) * RAD,
        u = [Math.cos(th), Math.sin(th)];
      return { i, bearing: b, name: COMPASS[Math.round(b / 45) % 8], u, th };
    });
    // de-duplicate names (two legs in the same octant)
    const seen = {};
    legs.forEach((l) => {
      seen[l.name] = (seen[l.name] || 0) + 1;
      if (seen[l.name] > 1) l.name += seen[l.name];
    });
    const order = [...legs].sort((a, b) => a.bearing - b.bearing);
    const cen = [C, C];

    // corner points between each pair of clockwise-adjacent legs
    function corners(hw) {
      const pts = [];
      order.forEach((A, k) => {
        const B = order[(k + 1) % order.length];
        let gap = (B.bearing - A.bearing + 360) % 360;
        if (order.length === 1) gap = 360;
        const pA = add(cen, mul(cw(A.u), hw)),
          pB = add(cen, mul(ccw(B.u), hw));
        if (gap > 150) {
          // wide gap (T-junction side): straight edge, plus the far side of the box
          pts.push({ p: pA, legs: [A.i] });
          if (gap > 210) pts.push({ p: add(cen, mul(add(A.u, B.u), -hw * 0.6)), legs: [] });
          pts.push({ p: pB, legs: [B.i] });
        } else {
          const den = cross(A.u, B.u); // solve pA + t·uA = pB + s·uB
          let t = cross(sub(pB, pA), B.u) / den,
            s = cross(sub(pB, pA), A.u) / den;
          const lim = hw * 5;
          t = Math.max(-hw, Math.min(lim, t));
          s = Math.max(-hw, Math.min(lim, s));
          pts.push({ p: add(pA, mul(A.u, t)), legs: [A.i, B.i], t, s });
        }
      });
      return pts;
    }
    const box = corners(w),
      walk = corners(w + SW);
    // stop distance per leg: beyond the furthest box corner on that leg, plus crosswalk
    legs.forEach((L) => {
      let m = w * 0.5;
      box.forEach((c) => {
        if (c.legs.includes(L.i)) m = Math.max(m, dot(sub(c.p, cen), L.u));
      });
      L.cwS = m + 3;
      L.cwE = L.cwS + 9;
      L.stop = L.cwE + 3; // crosswalk start/end, stop line
    });

    // lane centre point on leg L at distance s; inbound lanes on the cw side (LHT), outbound on the ccw side
    const inPt = (L, s, k) => add(add(cen, mul(L.u, s)), mul(cw(L.u), (k + 0.5) * LW));
    const outPt = (L, s, k) => add(add(cen, mul(L.u, s)), mul(ccw(L.u), (k + 0.5) * LW));

    // movements
    const moves = [];
    legs.forEach((A) =>
      legs.forEach((B) => {
        if (A === B) return;
        const f = mul(A.u, -1),
          g = B.u;
        const delta = Math.atan2(cross(f, g), dot(f, g)) / RAD; // + = clockwise = right turn (screen coords)
        if (Math.abs(delta) > 160) return;
        const mv = Math.abs(delta) <= 40 ? 'T' : delta > 0 ? 'R' : 'L';
        const kIn = lanes === 1 ? [0] : mv === 'L' ? [1] : mv === 'R' ? [0] : [0, 1];
        kIn.forEach((k) => {
          const kOut = lanes === 1 ? 0 : mv === 'L' ? 1 : mv === 'R' ? 0 : k;
          const pts = [];
          for (let s = EDGE; s > A.stop; s -= 12) pts.push(inPt(A, s, k));
          const P0 = inPt(A, A.stop, k),
            P3 = outPt(B, B.cwE + 2, kOut);
          const h = Math.hypot(...sub(P3, P0)) * 0.45,
            P1 = add(P0, mul(A.u, -h)),
            P2 = add(P3, mul(B.u, -h));
          for (let i = 0; i <= 16; i++) {
            const t = i / 16,
              q = 1 - t;
            pts.push([
              q * q * q * P0[0] + 3 * q * q * t * P1[0] + 3 * q * t * t * P2[0] + t * t * t * P3[0],
              q * q * q * P0[1] + 3 * q * q * t * P1[1] + 3 * q * t * t * P2[1] + t * t * t * P3[1],
            ]);
          }
          for (let s = B.cwE + 14; s < EDGE + 30; s += 12) pts.push(outPt(B, s, kOut));
          const cum = [0];
          for (let i = 1; i < pts.length; i++)
            cum.push(cum[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
          moves.push({ a: A.i, b: B.i, mv, k, pts, cum, total: cum.at(-1), stopS: EDGE - A.stop });
        });
      })
    );

    // phases (LHT): pair roughly opposite legs; each group gets THROUGH+LEFT, then a protected RIGHT
    const rem = legs.map((l) => l.i),
      groups = [];
    while (rem.length) {
      const f = rem.shift();
      let best = -1,
        bg = 0;
      rem.forEach((c) => {
        const gap = Math.abs(((legs[c].bearing - legs[f].bearing + 540) % 360) - 180);
        if (gap >= 120 && gap > bg) {
          bg = gap;
          best = c;
        }
      }); // angle between the legs
      groups.push(best >= 0 ? [f, rem.splice(rem.indexOf(best), 1)[0]] : [f]);
    }
    const phases = [];
    groups.forEach((g) => {
      const label = g.map((i) => legs[i].name).join(' · ');
      phases.push({ name: `${label} through + left`, legs: g, mvs: ['T', 'L'] });
      if (moves.some((m) => g.includes(m.a) && m.mv === 'R'))
        phases.push({ name: `${label} right`, legs: g, mvs: ['R'] });
    });

    return { def, lanes, w, legs, box, walk, moves, phases, cen };
  };

  JX.posAt = function (m, s) {
    s = Math.max(0, Math.min(m.total - 0.01, s));
    let lo = 0,
      hi = m.cum.length - 1;
    while (lo < hi) {
      const md = (lo + hi) >> 1;
      if (m.cum[md] < s) lo = md + 1;
      else hi = md;
    }
    const i = Math.max(1, lo),
      a = m.pts[i - 1],
      b = m.pts[i],
      t = (s - m.cum[i - 1]) / (m.cum[i] - m.cum[i - 1] || 1);
    return {
      x: a[0] + (b[0] - a[0]) * t,
      y: a[1] + (b[1] - a[1]) * t,
      ang: Math.atan2(b[1] - a[1], b[0] - a[0]),
    };
  };

  /* ---------------- demo simulator (same controller rules as backend controller.ts) ---------------- */
  const TYPES = [
    { type: 'car', len: 16, w: 7.4, p: 0.46 },
    { type: 'cng', len: 11, w: 6.8, p: 0.3 },
    { type: 'bus', len: 36, w: 9.2, p: 0.1 },
    { type: 'truck', len: 25, w: 8.6, p: 0.08 },
    { type: 'bike', len: 7.5, w: 3, p: 0.06 },
  ];
  const CAR_COLORS = [
    '#e7eaff',
    '#a6f0e6',
    '#e88ac6',
    '#8fa2ff',
    '#f2d06b',
    '#c9cbd6',
    '#5b6cd6',
    '#e2588f',
  ];
  JX.sim = function (G, seed = 7) {
    const r = rng(seed);
    const S = {
      G,
      t: 0,
      vehs: [],
      phase: 0,
      iv: 'G',
      it: 0,
      served: 0,
      waitSum: 0,
      log: [],
      rate: G.legs.map(() => 0.12 + r() * 0.22),
      id: 0,
    };
    const pushLog = (msg) => {
      S.log.unshift({ t: S.t, msg });
      S.log.length = Math.min(S.log.length, 6);
    };
    const moveOK = (m) => {
      const ph = G.phases[S.phase];
      return ph.legs.includes(m.a) && ph.mvs.includes(m.mv);
    };
    const waiting = (pi) =>
      S.vehs.filter(
        (v) =>
          !v.passed &&
          G.phases[pi].legs.includes(v.m.a) &&
          G.phases[pi].mvs.includes(v.m.mv) &&
          v.s > v.m.stopS - 140
      ).length;
    S.queueOf = (leg) =>
      S.vehs.filter((v) => !v.passed && v.m.a === leg && v.s > v.m.stopS - 140).length;
    S.greenFor = (pi) => {
      const tot = G.phases.reduce((a, _, k) => a + waiting(k), 0);
      if (!tot) return 20;
      return Math.max(5, Math.min(60, 20 * (waiting(pi) / (tot / G.phases.length))));
    };
    S.signalFor = (m) => (moveOK(m) ? (S.iv === 'G' ? 'G' : S.iv === 'Y' ? 'Y' : 'R') : 'R');
    S.spawn = (leg, type) => {
      const opts = G.moves.filter((m) => m.a === leg);
      const weights = opts.map((m) => (m.mv === 'T' ? 0.6 : 0.2));
      let x = r() * weights.reduce((a, b) => a + b, 0),
        m = opts[0];
      for (let i = 0; i < opts.length; i++) {
        x -= weights[i];
        if (x <= 0) {
          m = opts[i];
          break;
        }
      }
      let tp = TYPES.find((t) => t.type === type);
      if (!tp) {
        let y = r();
        tp = TYPES.find((t) => (y -= t.p) <= 0) || TYPES[0];
      }
      const lane = S.vehs.filter((v) => v.m.a === m.a && v.m.k === m.k && !v.passed);
      const last = lane.at(-1);
      if (last && last.s < last.len + 7) return null; // entry blocked
      const v = {
        id: ++S.id,
        m,
        s: 0,
        v: 22,
        ...tp,
        color:
          tp.type === 'cng'
            ? '#3fbf6a'
            : tp.type === 'bus'
              ? '#e9b949'
              : tp.type === 'ev'
                ? '#ffffff'
                : CAR_COLORS[Math.floor(r() * CAR_COLORS.length)],
        born: S.t,
        passed: false,
        ev: type === 'ev',
      };
      if (v.ev) {
        v.len = 18;
        v.w = 8;
        v.type = 'ev';
        v.color = '#ffffff';
        pushLog(`EMERGENCY VEHICLE — ${G.legs[leg].name} APPROACH`);
      }
      S.vehs.push(v);
      return v;
    };
    S.step = (dt) => {
      S.t += dt;
      S.it += dt;
      G.legs.forEach((L) => {
        if (r() < S.rate[L.i] * dt) S.spawn(L.i);
      });
      // controller
      const lim = S.greenFor(S.phase);
      if (S.iv === 'G') {
        if (
          S.it >= 5 &&
          waiting(S.phase) === 0 &&
          G.phases.some((_, k) => k !== S.phase && waiting(k) > 0)
        ) {
          pushLog('GAP-OUT — NO FURTHER DEMAND');
          S.iv = 'Y';
          S.it = 0;
        } else if (S.it >= lim) {
          pushLog('MAX-OUT — GREEN LIMIT REACHED');
          S.iv = 'Y';
          S.it = 0;
        }
      } else if (S.iv === 'Y' && S.it >= 3) {
        S.iv = 'R';
        S.it = 0;
      } else if (S.iv === 'R' && S.it >= 2) {
        let best = (S.phase + 1) % G.phases.length,
          bq = 0;
        G.phases.forEach((_, k) => {
          if (k !== S.phase && waiting(k) > bq) {
            bq = waiting(k);
            best = k;
          }
        });
        S.phase = best;
        S.iv = 'G';
        S.it = 0;
        pushLog(`PHASE ${best + 1} — ${G.phases[best].name.toUpperCase()} · GREEN`);
      }
      // vehicles: follow the leader in the same inbound lane, stop at the stop line unless green
      const lanes = {};
      for (const v of S.vehs) if (!v.passed) (lanes[v.m.a + ':' + v.m.k] ||= []).push(v);
      for (const list of Object.values(lanes)) list.sort((a, b) => b.s - a.s);
      for (const v of S.vehs) {
        let limit = Infinity;
        if (!v.passed) {
          const list = lanes[v.m.a + ':' + v.m.k],
            idx = list.indexOf(v);
          if (idx > 0) limit = list[idx - 1].s - list[idx - 1].len / 2 - v.len / 2 - 5;
          const sig = S.signalFor(v.m),
            front = v.s + v.len / 2,
            toStop = v.m.stopS - front;
          if (sig === 'R' || (sig === 'Y' && toStop > 14))
            limit = Math.min(limit, v.m.stopS - v.len / 2 - 1);
          if (v.ev && sig !== 'G') limit = Infinity; // preemption: the demo lets the ambulance through
        }
        const target = Math.min(v.ev ? 34 : 22, Math.max(0, (limit - v.s) * 1.6));
        v.v += Math.max(-40 * dt, Math.min(18 * dt, target - v.v));
        v.s = Math.min(
          v.s + Math.max(0, v.v) * dt,
          limit === Infinity ? Infinity : Math.max(v.s, limit)
        );
        v.brake = v.v < 6 && !v.passed;
        if (!v.passed && v.s > v.m.stopS) {
          v.passed = true;
          S.served++;
          S.waitSum += S.t - v.born - v.m.stopS / 22;
        }
      }
      S.vehs = S.vehs.filter((v) => v.s < v.m.total - 2);
    };
    for (let k = 0; k < 600; k++) S.step(0.1); // warm up
    pushLog(`PHASE ${S.phase + 1} — ${G.phases[S.phase].name.toUpperCase()} · GREEN`);
    return S;
  };

  /* ---------------- renderer (crisp vector, drawn at device resolution) ---------------- */
  // Scene coordinates stay 480×480; `scale` maps them to the real backing-store size, so nothing is upscaled.
  const PAL = {
    dark: {
      ground: '#141b4c',
      park: '#16284f',
      bld: ['#1f2966', '#222d6e', '#1c2560'],
      roofEdge: 'rgba(143,160,230,.18)',
      tree: '#1f6f66',
      treeHi: '#2a8a7d',
      walk: '#2a3786',
      kerb: '#4a5bc0',
      road: '#0a0e2c',
      lane: 'rgba(200,208,245,.55)',
      center: '#e8c45a',
      cross: 'rgba(225,230,255,.85)',
      label: '#e7eaff',
      tag: '#0d1338',
      shadow: 'rgba(0,0,0,.35)',
    },
    light: {
      ground: '#e3e7f7',
      park: '#d5eee6',
      bld: ['#cdd3ee', '#c6cdeb', '#d3d8f0'],
      roofEdge: 'rgba(60,80,182,.18)',
      tree: '#8fd9c6',
      treeHi: '#b2e8da',
      walk: '#f6f7fe',
      kerb: '#aeb7e6',
      road: '#3b4270',
      lane: 'rgba(255,255,255,.75)',
      center: '#f2c94c',
      cross: 'rgba(255,255,255,.9)',
      label: '#1c2462',
      tag: '#ffffff',
      shadow: 'rgba(28,36,98,.18)',
    },
  };
  const SIGC = { G: '#3fcfb6', Y: '#f2c14b', R: '#e2588f' };
  function poly(g, pts) {
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
    g.closePath();
    g.fill();
  }
  function legRect(G, L, hw, from = 0) {
    const n = cw(L.u),
      a = add(G.cen, mul(L.u, from)),
      b = add(G.cen, mul(L.u, EDGE + 40));
    return [add(a, mul(n, hw)), add(b, mul(n, hw)), add(b, mul(n, -hw)), add(a, mul(n, -hw))];
  }
  function rrect(g, x, y, w, h, r) {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
  }

  // Static scene drawn as vectors in scene units through the caller's transform (zoom/pan stay sharp).
  JX.drawStatic = function (g, G, theme) {
    const P = PAL[theme];
    const r = rng(G.def.code.charCodeAt(1) * 97 + G.def.code.charCodeAt(2));
    g.fillStyle = P.ground;
    g.fillRect(0, 0, SZ, SZ);

    // Sparse surroundings: large lots, ~45% built, the rest open ground or a small park; nothing near the road.
    const clearOf = (x, y, pad) => {
      if (Math.hypot(x - C, y - C) < G.w + SW + pad + 24) return false;
      return G.legs.every((L) => {
        const d = sub([x, y], G.cen),
          t = dot(d, L.u);
        return t < 0 || Math.abs(cross(L.u, d)) > G.w + SW + pad;
      });
    };
    const LOT = 60;
    for (let y = 0; y < SZ; y += LOT)
      for (let x = 0; x < SZ; x += LOT) {
        const roll = r();
        const corners = [
          [x + 8, y + 8],
          [x + LOT - 8, y + 8],
          [x + 8, y + LOT - 8],
          [x + LOT - 8, y + LOT - 8],
        ];
        if (!corners.every(([cx, cy]) => clearOf(cx, cy, 10))) {
          // partly blocked lot: maybe a single tree if its centre is clear
          if (roll < 0.35 && clearOf(x + LOT / 2, y + LOT / 2, 12))
            tree(g, P, x + LOT / 2, y + LOT / 2, 5 + r() * 3);
          continue;
        }
        if (roll < 0.45) {
          // one or two buildings, soft-edged
          const n = r() < 0.4 ? 2 : 1;
          for (let k = 0; k < n; k++) {
            const bw = n === 2 ? 20 + r() * 6 : 30 + r() * 14,
              bh = 22 + r() * 18;
            const bx = x + 8 + (n === 2 ? k * 26 : r() * (LOT - 16 - bw)),
              by = y + 8 + r() * (LOT - 16 - bh);
            g.fillStyle = P.shadow;
            rrect(g, bx + 2, by + 2.5, bw, bh, 2);
            g.fill();
            g.fillStyle = P.bld[Math.floor(r() * P.bld.length)];
            rrect(g, bx, by, bw, bh, 2);
            g.fill();
            g.strokeStyle = P.roofEdge;
            g.lineWidth = 1;
            rrect(g, bx + 3, by + 3, bw - 6, bh - 6, 1.5);
            g.stroke();
          }
        } else if (roll < 0.62) {
          // small park with a few trees
          g.fillStyle = P.park;
          rrect(g, x + 8, y + 8, LOT - 16, LOT - 16, 4);
          g.fill();
          for (let k = 0; k < 3; k++)
            tree(g, P, x + 16 + r() * (LOT - 32), y + 16 + r() * (LOT - 32), 4 + r() * 3);
        } else if (roll < 0.75)
          tree(g, P, x + 14 + r() * (LOT - 28), y + 14 + r() * (LOT - 28), 4 + r() * 3);
        // else: open ground
      }

    // Sidewalk, kerb, road (fills), then markings
    g.fillStyle = P.kerb;
    G.legs.forEach((L) => poly(g, legRect(G, L, G.w + SW + 1)));
    poly(
      g,
      G.walk.map((c) => c.p)
    );
    g.fillStyle = P.walk;
    G.legs.forEach((L) => poly(g, legRect(G, L, G.w + SW)));
    poly(
      g,
      G.walk.map((c) => c.p)
    );
    g.fillStyle = P.road;
    G.legs.forEach((L) => poly(g, legRect(G, L, G.w)));
    poly(
      g,
      G.box.map((c) => c.p)
    );
    G.legs.forEach((L) => {
      const n = cw(L.u);
      const line = (off, from, to, color, wd, dash) => {
        g.strokeStyle = color;
        g.lineWidth = wd;
        g.lineCap = 'butt';
        g.setLineDash(dash || []);
        g.beginPath();
        const a = add(add(G.cen, mul(L.u, from)), mul(n, off)),
          b = add(add(G.cen, mul(L.u, to)), mul(n, off));
        g.moveTo(a[0], a[1]);
        g.lineTo(b[0], b[1]);
        g.stroke();
        g.setLineDash([]);
      };
      line(-0.9, L.stop, EDGE + 30, P.center, 0.8);
      line(0.9, L.stop, EDGE + 30, P.center, 0.8); // double centre line
      if (G.lanes > 1) {
        line(LW, L.stop + 4, EDGE + 30, P.lane, 0.9, [6, 6]);
        line(-LW, L.cwE + 4, EDGE + 30, P.lane, 0.9, [6, 6]);
      }
      line(G.w - 1, L.stop, EDGE + 30, P.lane, 0.6);
      line(-(G.w - 1), L.cwE, EDGE + 30, P.lane, 0.6); // edge lines
      g.fillStyle = P.cross; // zebra crossing
      for (let o = -G.w + 2; o < G.w - 1; o += 3.6) {
        const a = add(add(G.cen, mul(L.u, L.cwS)), mul(n, o));
        g.save();
        g.translate(a[0], a[1]);
        g.rotate(L.th);
        g.fillRect(0, 0, L.cwE - L.cwS, 1.8);
        g.restore();
      }
      // lane arrows on inbound lanes, just before the stop line
      for (let k = 0; k < G.lanes; k++) {
        const kinds = [
          ...new Set(G.moves.filter((m) => m.a === L.i && m.k === k).map((m) => m.mv)),
        ];
        const p = add(add(G.cen, mul(L.u, L.stop + 22)), mul(n, (k + 0.5) * LW));
        g.save();
        g.translate(p[0], p[1]);
        g.rotate(L.th + Math.PI);
        arrows(g, kinds, P.lane);
        g.restore();
      }
    });
  };
  function tree(g, P, x, y, rad) {
    g.fillStyle = P.shadow;
    g.beginPath();
    g.arc(x + 1.2, y + 1.5, rad, 0, 7);
    g.fill();
    g.fillStyle = P.tree;
    g.beginPath();
    g.arc(x, y, rad, 0, 7);
    g.fill();
    g.fillStyle = P.treeHi;
    g.beginPath();
    g.arc(x - rad * 0.3, y - rad * 0.3, rad * 0.45, 0, 7);
    g.fill();
  }
  // road arrows in the local frame: +x = direction of travel
  function arrows(g, kinds, color) {
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = 1.1;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const head = (x, y, ang) => {
      g.save();
      g.translate(x, y);
      g.rotate(ang);
      g.beginPath();
      g.moveTo(1.6, 0);
      g.lineTo(-1.4, -1.6);
      g.lineTo(-1.4, 1.6);
      g.closePath();
      g.fill();
      g.restore();
    };
    g.beginPath();
    g.moveTo(-6, 0);
    g.lineTo(0, 0);
    g.stroke();
    if (kinds.includes('T')) {
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(5, 0);
      g.stroke();
      head(5.5, 0, 0);
    }
    if (kinds.includes('L')) {
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(3, 0, 3, -3.5);
      g.stroke();
      head(3, -4, -Math.PI / 2);
    }
    if (kinds.includes('R')) {
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(3, 0, 3, 3.5);
      g.stroke();
      head(3, 4, Math.PI / 2);
    }
  }

  // Vehicles: rounded bodies with glass, roof and lights; readable at any zoom.
  function drawVehicle(g, v, p, P, t) {
    g.save();
    g.translate(p.x, p.y);
    g.rotate(p.ang);
    const L = v.len,
      W = v.w,
      glass = 'rgba(14,20,64,.78)';
    g.fillStyle = P.shadow;
    rrect(g, -L / 2 + 0.8, -W / 2 + 1.2, L, W, Math.min(2, W / 3));
    g.fill();
    if (v.type === 'bike') {
      g.fillStyle = '#20263f';
      rrect(g, -L / 2, -0.7, L, 1.4, 0.7);
      g.fill();
      g.fillStyle = v.color;
      g.beginPath();
      g.arc(-0.5, 0, 1.6, 0, 7);
      g.fill();
      g.restore();
      return;
    }
    g.fillStyle = v.color;
    rrect(g, -L / 2, -W / 2, L, W, v.type === 'cng' ? 2.4 : 1.8);
    g.fill();
    g.strokeStyle = 'rgba(10,14,44,.35)';
    g.lineWidth = 0.5;
    g.stroke();
    if (v.type === 'bus') {
      g.fillStyle = glass;
      rrect(g, L / 2 - 3.2, -W / 2 + 0.9, 2.2, W - 1.8, 0.6);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,.35)';
      g.fillRect(-L / 2 + 2, -W / 2 + 1.8, L - 6.5, W - 3.6);
      g.fillStyle = 'rgba(14,20,64,.25)';
      for (let x = -L / 2 + 4; x < L / 2 - 5; x += 5) g.fillRect(x, -W / 2 + 1.8, 0.5, W - 3.6);
    } else if (v.type === 'truck') {
      g.fillStyle = 'rgba(255,255,255,.28)';
      rrect(g, -L / 2 + 0.8, -W / 2 + 0.8, L - 7, W - 1.6, 0.8);
      g.fill(); // cargo box
      g.fillStyle = glass;
      rrect(g, L / 2 - 3.6, -W / 2 + 1, 2, W - 2, 0.5);
      g.fill();
    } else if (v.type === 'cng') {
      // green auto-rickshaw: dark canopy, open front
      g.fillStyle = '#123d2c';
      rrect(g, -L / 2 + 0.8, -W / 2 + 0.7, L - 3.4, W - 1.4, 1.6);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,.18)';
      rrect(g, -L / 2 + 1.6, -W / 2 + 1.4, L - 5.2, W - 2.8, 1);
      g.fill();
    } else {
      // car / ambulance: windscreen, rear window, roof
      g.fillStyle = glass;
      rrect(g, L * 0.12, -W / 2 + 0.9, L * 0.18, W - 1.8, 0.6);
      g.fill();
      rrect(g, -L * 0.36, -W / 2 + 1.1, L * 0.12, W - 2.2, 0.5);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,.22)';
      rrect(g, -L * 0.22, -W / 2 + 1.2, L * 0.32, W - 2.4, 0.6);
      g.fill();
    }
    if (v.type === 'ev') {
      const on = Math.floor(t * 8) % 2;
      g.fillStyle = '#e2588f';
      g.fillRect(-L * 0.05 - 0.6, -W / 2 + 0.8, 1.2, W - 1.6);
      g.fillRect(-L * 0.05 - 2, -0.6, 4, 1.2);
      g.fillStyle = on ? '#ff3b5c' : '#5b7bff';
      g.fillRect(L * 0.06, -W / 2, 1.4, W / 2);
      g.fillStyle = on ? '#5b7bff' : '#ff3b5c';
      g.fillRect(L * 0.06, 0, 1.4, W / 2);
      g.fillStyle = on ? 'rgba(255,59,92,.18)' : 'rgba(91,123,255,.18)';
      g.beginPath();
      g.arc(0, 0, 13, 0, 7);
      g.fill();
    }
    g.fillStyle = '#fff6d6';
    g.fillRect(L / 2 - 0.6, -W / 2 + 0.6, 0.6, 1.2);
    g.fillRect(L / 2 - 0.6, W / 2 - 1.8, 0.6, 1.2); // headlights
    g.fillStyle = v.brake ? '#ff3b5c' : 'rgba(180,40,60,.55)';
    g.fillRect(-L / 2, -W / 2 + 0.6, 0.8, 1.3);
    g.fillRect(-L / 2, W / 2 - 1.9, 0.8, 1.3);
    g.restore();
  }

  // view = { z, cx, cy }: zoom factor and the scene point shown at the canvas centre
  JX.SZ = SZ;
  JX.draw = function (cv, G, S, opts) {
    // the scene covers the longer side of the canvas (no blank bands); the shorter side is cropped
    const g = cv.getContext('2d'),
      P = PAL[opts.theme],
      base = Math.max(cv.width, cv.height) / SZ;
    const v = opts.view || { z: 1, cx: C, cy: C },
      sc = base * v.z,
      tx = cv.width / 2 - v.cx * sc,
      ty = cv.height / 2 - v.cy * sc;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = P.ground;
    g.fillRect(0, 0, cv.width, cv.height);
    g.setTransform(sc, 0, 0, sc, tx, ty);
    JX.drawStatic(g, G, opts.theme);
    G.legs.forEach((L) => {
      const tl =
        G.moves.find((m) => m.a === L.i && m.mv !== 'R') || G.moves.find((m) => m.a === L.i);
      const rt = G.moves.find((m) => m.a === L.i && m.mv === 'R');
      const sig = tl ? S.signalFor(tl) : 'R',
        n = cw(L.u);
      // stop bar across the inbound lanes, coloured by the through/left signal
      const a = add(add(G.cen, mul(L.u, L.stop)), mul(n, 0.8)),
        b = add(add(G.cen, mul(L.u, L.stop)), mul(n, G.w - 1));
      g.strokeStyle = SIGC[sig];
      g.lineWidth = 2.2;
      g.lineCap = 'butt';
      g.beginPath();
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      g.stroke();
      // signal head on the left kerb (LHT): housing + lamp, extra arrow lamp for the protected right turn
      const h = add(add(G.cen, mul(L.u, L.stop + 2)), mul(n, G.w + SW / 2 + 1));
      g.save();
      g.translate(h[0], h[1]);
      g.rotate(L.th + Math.PI / 2);
      g.fillStyle = '#0b1036';
      rrect(g, -4.5, -3.5, rt ? 14 : 9, 7, 1.5);
      g.fill();
      g.fillStyle = SIGC[sig];
      g.beginPath();
      g.arc(0, 0, 2.3, 0, 7);
      g.fill();
      if (rt) {
        g.fillStyle = SIGC[S.signalFor(rt)];
        g.beginPath();
        g.arc(5.5, 0, 1.8, 0, 7);
        g.fill();
      }
      g.restore();
      if (opts.detectors)
        for (let k = 0; k < G.lanes; k++) {
          const occ = S.vehs.some(
            (v) => !v.passed && v.m.a === L.i && v.m.k === k && v.s > v.m.stopS - 40
          );
          const p0 = add(add(G.cen, mul(L.u, L.stop + 6)), mul(n, (k + 0.5) * LW));
          g.save();
          g.translate(p0[0], p0[1]);
          g.rotate(L.th);
          g.fillStyle = occ ? 'rgba(63,207,182,.16)' : 'transparent';
          g.fillRect(0, -LW / 2 + 1.5, 30, LW - 3);
          g.strokeStyle = occ
            ? '#3fcfb6'
            : opts.theme === 'dark'
              ? 'rgba(143,160,230,.45)'
              : 'rgba(255,255,255,.6)';
          g.setLineDash([2.5, 2]);
          g.lineWidth = 0.8;
          g.strokeRect(0, -LW / 2 + 1.5, 30, LW - 3);
          g.setLineDash([]);
          g.restore();
        }
    });
    if (opts.paths)
      G.moves.forEach((m) => {
        g.strokeStyle = {
          T: 'rgba(63,207,182,.85)',
          L: 'rgba(242,193,75,.85)',
          R: 'rgba(232,138,198,.85)',
        }[m.mv];
        g.lineWidth = 0.8;
        g.beginPath();
        m.pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.stroke();
      });
    for (const v of S.vehs) drawVehicle(g, v, JX.posAt(v.m, v.s), P, S.t);
    g.setTransform(base, 0, 0, base, 0, 0);
    const toScreen = (p) => [(p[0] * sc + tx) / base, (p[1] * sc + ty) / base];
    if (opts.labels)
      G.legs.forEach((L) => {
        const q = S.queueOf(L.i),
          p = toScreen(
            add(
              add(G.cen, mul(L.u, Math.min(EDGE - 26, L.stop + 120 / v.z))),
              mul(ccw(L.u), G.w + SW + 14 / v.z)
            )
          );
        const txt = `${L.name}  ${q}`;
        g.font = '600 9px "JetBrains Mono", monospace';
        const tw = g.measureText(txt).width + 12;
        g.fillStyle = P.shadow;
        rrect(g, p[0] - tw / 2 + 1, p[1] - 6, tw, 13, 2);
        g.fill();
        g.fillStyle = P.tag;
        rrect(g, p[0] - tw / 2, p[1] - 7, tw, 13, 2);
        g.fill();
        g.fillStyle = q > 12 ? '#e2588f' : q > 6 ? '#f2c14b' : '#3fcfb6';
        g.beginPath();
        g.arc(p[0] - tw / 2 + 5, p[1] - 0.5, 2.2, 0, 7);
        g.fill();
        g.fillStyle = P.label;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(txt, p[0] + 3, p[1] - 0.2);
      });
    // compass
    g.fillStyle = P.tag;
    rrect(g, 10, 10, 22, 26, 3);
    g.fill();
    g.fillStyle = '#e2588f';
    g.beginPath();
    g.moveTo(21, 13.5);
    g.lineTo(25, 21);
    g.lineTo(17, 21);
    g.closePath();
    g.fill();
    g.fillStyle = P.label;
    g.font = '700 8px "JetBrains Mono", monospace';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.fillText('N', 21, 32);
  };
})();
