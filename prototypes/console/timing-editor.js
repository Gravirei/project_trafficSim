/* Timing-plan editor demo for the junction desk.
   Per-phase model: every phase has its own fixed-mode green and its own adaptive
   range; yellow and all-red stay per junction. On AI junctions the range is a
   limit set by people and the AI tunes inside it. Limits match the backend's
   TIMING_LIMITS (engine/sim/constants.ts) and the AI bounds (lib/ai/safety.ts). */
(function () {
  GW.shell({ active: 'timing', title: 'Timing plans', crumb: 'Operations · Rajshahi network' });
  const $ = (id) => document.getElementById(id);
  const toast = (m) => {
    document.querySelectorAll('.toast').forEach((x) => x.remove());
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = m;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2800);
  };

  // ---------- limits (one constant, shared with the backend) ----------
  const LIM = {
    thru: [7, 120],
    left: [5, 60],
    yellow: [3, 6],
    allred: [1, 4],
    lo: [5, 60],
    hi: [5, 60],
  };
  const SAT = 0.8; // vehicles per second per lane at saturation (headway ≈ 1.25 s)
  const DEF = { thru: 14, left: 7, yellow: 3, allred: 2, lo: 5, hi: 60 };

  // ---------- junctions (real codes, names, leg angles and phase layouts) ----------
  const mkPlan = (phases) => ({
    g: phases.map((p) => DEF[p.kind]),
    lo: phases.map(() => DEF.lo),
    hi: phases.map(() => DEF.hi),
    yellow: DEF.yellow,
    allred: DEF.allred,
  });
  // the 28 real junctions (codes, names, zones, road angles, phase layouts, per-phase timings from the DB)
  const J = {},
    HIST = {};
  GW_TIMING.junctions.forEach((r) => {
    const turns = r.phases.some((p) => p.dur === 'left');
    J[r.code] = {
      code: r.code,
      name: r.name,
      zone: r.zone,
      mode: r.mode,
      lanes: turns ? 2 : 1,
      legs: r.legs,
      updated: '10 Dec 13:15 · system',
      phases: r.phases.map((p) => ({
        n: p.n,
        kind: p.dur,
        mv: p.dur === 'left' ? 'R' : turns ? 'T' : 'A',
        legs: p.legs,
      })),
      plan: {
        g: r.g.slice(),
        lo: r.lo.slice(),
        hi: r.hi.slice(),
        yellow: r.yellow,
        allred: r.allred,
      },
    };
    HIST[r.code] = [
      ['10 Dec 13:15', 'system', 'Phases rebuilt; every phase starts at its default'],
    ];
  });
  // illustrative state on top of the real plans
  GW_TIMING.aiCodes.forEach((c, k) => {
    const j = J[c];
    j.ai = {
      lo: j.phases.map((_, i) => 5 + ((k + 1 + i) % 4)),
      hi: j.phases.map((_, i) => 24 + (((k + 1) * 7 + i * 5) % 14)),
      at: '14:20',
    };
  });
  J.T02.plan.hi = J.T02.phases.map((_, i) => (i === 1 ? 35 : 45));
  J.T02.ai.lo[1] = 10;
  J.T02.ai.hi[1] = 35;
  J.T02.aiReq = {
    p: 1,
    from: 35,
    to: 45,
    text: 'E all movements reached its longest green (35 s) in 18 of the last 20 cycles between 17:00 and 19:00, and its queue kept growing. Tested in the simulator: average wait at T02 −14% with a 45 s limit.',
  };
  HIST.T02.unshift(['11 Dec 09:02', 'admin', 'Mode adaptive → AI; limit P2 5–60 → 5–35 s']);
  HIST.T14.unshift(['10 Dec 15:04', 'tanvir', 'Mode adaptive → fixed (no note)']);
  {
    const j = J.T16,
      from = structuredClone(j.plan);
    j.plan.g[1] = 18;
    j.prev = from;
    j.changed24 = true;
    j.updated = 'today 13:40 · mahbub';
    HIST.T16.unshift([
      'today 13:40',
      'mahbub',
      'Plan: green P2 14 → 18 s — “School traffic at the gate, 13:00–14:00”',
    ]);
    j.notice = {
      who: 'Mahbub Hasan',
      when: 'today 13:40',
      keys: ['g.1'],
      from,
      to: structuredClone(j.plan),
      why: 'School traffic at the gate, 13:00–14:00',
    };
  }
  J.T05.changed24 = true;
  HIST.T05.unshift([
    'today 09:12',
    'AI',
    'Tuned inside the limits: P1 6–24 → 7–28 s (approved by admin)',
  ]);
  const WHO = { admin: 'admin', eng: 'mahbub', maint: 'nusrat' };
  // demo people: Mahbub holds "Edit timing plans" for North and Central; Nusrat is a technician in North
  const PEOPLE = {
    admin: { who: 'Head administrator', sub: 'admin · all junctions', zones: null },
    eng: {
      who: 'Mahbub Hasan',
      sub: 'senior technician · North, Central',
      zones: ['North', 'Central'],
    },
    maint: { who: 'Nusrat Jahan', sub: 'signal technician · North', zones: ['North'] },
  };
  let code = 'T14',
    role = 'admin',
    draft = null,
    review = false,
    sim = null,
    suggested = false;
  const jx = () => J[code];
  const MODE_NAME = { actuated: 'adaptive', fixed: 'fixed', ai: 'AI', manual: 'manual' };
  const legOf = (j, k) => j.legs.find((l) => l.k === k);
  const hasTurns = (j) => j.phases.some((p) => p.mv === 'R');
  const sees = (j) => PEOPLE[role].zones === null || PEOPLE[role].zones.includes(j.zone);
  const mayEdit = (j) => role !== 'maint' && sees(j);
  const canEdit = () => mayEdit(jx());
  const visible = () =>
    Object.keys(J)
      .sort()
      .map((c) => J[c])
      .filter(sees);
  const isAi = (j) => j.mode === 'ai' && j.ai;

  // ---------- the cycle and its estimates ----------
  function segments(plan, j) {
    const segs = [];
    j.phases.forEach((p, i) =>
      segs.push(
        { k: 'g', d: plan.g[i], p: i, label: `P${i + 1} ${plan.g[i]}s` },
        { k: 'y', d: plan.yellow, p: i },
        { k: 'r', d: plan.allred, p: i }
      )
    );
    return segs;
  }
  const cycle = (plan, j) => segments(plan, j).reduce((a, s) => a + s.d, 0);
  // what one phase carries: through/left is 80% of a leg where right turns run separately
  const moves = (j, p) =>
    p.legs.map((k) => ({
      leg: k,
      q: legOf(j, k).q * (p.mv === 'R' ? 0.2 : p.mv === 'T' && hasTurns(j) ? 0.8 : 1),
      lanes: p.mv === 'R' ? 1 : j.lanes,
    }));
  function estimate(plan, j) {
    const C = cycle(plan, j),
      M = [];
    const P = j.phases.map((p, i) => {
      const lam = plan.g[i] / C;
      const mv = moves(j, p).map((m) => {
        const cap = m.lanes * SAT * 3600 * lam,
          x = m.q / cap;
        const d =
          x >= 1
            ? Infinity
            : (0.5 * C * (1 - lam) ** 2) / (1 - lam * x) + (x * x) / (2 * (m.q / 3600) * (1 - x)); // Webster
        const r = { ...m, cap, x, d };
        M.push(r);
        return r;
      });
      const worst = mv.reduce((a, b) => (b.x > a.x ? b : a));
      return { i, x: worst.x, cap: worst.cap, g: plan.g[i] };
    });
    const Q = M.reduce((a, b) => a + b.q, 0),
      w = M.some((m) => m.x >= 1) ? Infinity : M.reduce((a, b) => a + b.d * b.q, 0) / Q;
    return {
      P,
      C,
      wait: w === Infinity ? w : Math.min(w, CAP_WAIT + 1),
      worst: P.reduce((a, b) => (b.x > a.x ? b : a)),
    };
  }
  const CAP_WAIT = 180; // Webster's estimate explodes near capacity; past 3 min say so instead of a number
  const fmtWait = (w) =>
    w === Infinity ? 'over capacity' : w > CAP_WAIT ? 'near capacity' : w.toFixed(0) + ' s';

  // Webster's optimum cycle, greens split by each phase's busiest flow ratio
  function suggestFromTraffic(plan, j) {
    const y = j.phases.map((p) =>
      Math.max(...moves(j, p).map((m) => m.q / (m.lanes * SAT * 3600)))
    );
    const Y = y.reduce((a, b) => a + b, 0),
      n = j.phases.length,
      L = n * (plan.allred + 2);
    const C0 = Y >= 0.9 ? 120 : Math.min(120, Math.max(40, (1.5 * L + 5) / (1 - Y)));
    const G = C0 - n * (plan.yellow + plan.allred);
    return j.phases.map((p, i) =>
      Math.min(LIM[p.kind][1], Math.max(LIM[p.kind][0], Math.round((G * y[i]) / Y)))
    );
  }

  // ---------- draft fields: 'g.0', 'lo.2', 'yellow' … ----------
  const get = (pl, key) => {
    const [a, b] = key.split('.');
    return b === undefined ? pl[a] : pl[a][+b];
  };
  const set = (pl, key, v) => {
    const [a, b] = key.split('.');
    if (b === undefined) pl[a] = v;
    else pl[a][+b] = v;
  };
  const limOf = (j, key) => {
    const [a, b] = key.split('.');
    return a === 'g' ? LIM[j.phases[+b].kind] : LIM[a];
  };
  const allKeys = (j) => [
    ...j.phases.map((_, i) => 'g.' + i),
    'yellow',
    'allred',
    ...j.phases.flatMap((_, i) => ['lo.' + i, 'hi.' + i]),
  ];
  const label = (j, key) => {
    const [a, b] = key.split('.');
    const pn = b !== undefined ? `P${+b + 1} ${j.phases[+b].n}` : '';
    const lim = isAi(j) ? ' limit' : ' green';
    return a === 'g'
      ? `Green, ${pn}`
      : a === 'lo'
        ? `Shortest${lim}, ${pn}`
        : a === 'hi'
          ? `Longest${lim}, ${pn}`
          : a === 'yellow'
            ? 'Yellow'
            : 'All-red';
  };
  const changedKeys = () => allKeys(jx()).filter((k) => get(draft, k) !== get(jx().plan, k));

  function problems(p, j) {
    const out = {};
    for (const k of allKeys(j)) {
      const v = get(p, k),
        [lo, hi] = limOf(j, k),
        nm = label(j, k).split(',')[0];
      if (!Number.isFinite(v)) out[k] = ['bad', 'Enter a number of seconds.'];
      else if (v < lo)
        out[k] = [
          'bad',
          `${nm} can't be shorter than ${lo} s${k === 'yellow' || k === 'allred' ? ' — that is the safety minimum' : ''}.`,
        ];
      else if (v > hi) out[k] = ['bad', `${nm} can't be longer than ${hi} s.`];
    }
    j.phases.forEach((ph, i) => {
      if (!out['lo.' + i] && !out['hi.' + i] && p.lo[i] >= p.hi[i])
        out['hi.' + i] = ['bad', 'Longest must be more than the shortest.'];
      else if (
        isAi(j) &&
        !out['lo.' + i] &&
        !out['hi.' + i] &&
        (j.ai.lo[i] < p.lo[i] || j.ai.hi[i] > p.hi[i])
      )
        out['ai.' + i] = [
          'warn',
          `The AI now uses ${j.ai.lo[i]}–${j.ai.hi[i]} s here; it will be pulled inside your new limits from the next cycle.`,
        ];
      if (!out['g.' + i] && ph.mv !== 'R' && p.g[i] < 10)
        out['g.' + i] = ['warn', 'Under 10 s is short for pedestrians to cross.'];
    });
    const C = cycle(p, j);
    if (C > 120)
      out.cycle = [
        'warn',
        `A ${C} s cycle is long: a driver who just missed a green waits up to ${C - Math.min(...p.g)} s.`,
      ];
    return out;
  }

  // ---------- junction drawing: real leg angles, left-hand traffic ----------
  // Each leg is drawn in its own frame: the road runs from the centre (y = 0) outward (y < 0);
  // vehicles approach on the x > 0 half, which is the driver's left in Bangladesh.
  const CX = 280,
    CY = 210,
    REACH = 215;
  const ARROW_S = 'M0,-9 L0,7 M-5,2 L0,8 L5,2';
  const ARROW_R = 'M0,-9 L0,1 Q0,5 -4,5 L-9,5 M-5,1 L-10,5 L-5,9'; // right turn crosses the opposite traffic
  const LAMP = { r: '#ff4f86', y: '#ffc845', g: '#35e0bd' };
  let drawnFor = null;
  function buildJunction(j) {
    const w = j.lanes === 2 ? 84 : 58,
      h = w / 2,
      Rc = w * 0.78,
      turns = hasTurns(j);
    const stop = Rc + 20,
      headY = -(stop + 36);
    const dir = (a) => [Math.sin((a * Math.PI) / 180), -Math.cos((a * Math.PI) / 180)];
    let kerbs = '',
      roads = '',
      marks = '',
      heads = '',
      tags = '';
    j.legs.forEach((l) => {
      const T = `translate(${CX},${CY}) rotate(${l.a})`;
      kerbs += `<rect transform="${T}" x="${-h - 3}" y="${-REACH}" width="${w + 6}" height="${REACH}" class="kerb"/>`;
      roads += `<rect transform="${T}" x="${-h}" y="${-REACH}" width="${w}" height="${REACH}" class="road"/>`;
      let m = '';
      for (let x = -h + 5; x <= h - 9; x += 8)
        m += `<rect x="${x}" y="${-(Rc + 15)}" width="4" height="13" class="zebra"/>`;
      m += `<rect x="1" y="${-stop - 3}" width="${h - 3}" height="3" class="mk"/>`;
      if (j.lanes === 2)
        m += `<line x1="-1.6" y1="${-stop}" x2="-1.6" y2="${-REACH}" class="mkl"/><line x1="1.6" y1="${-stop}" x2="1.6" y2="${-REACH}" class="mkl"/><line x1="${h / 2}" y1="${-stop - 6}" x2="${h / 2}" y2="${-REACH}" class="mkd"/><line x1="${-h / 2}" y1="${-Rc - 18}" x2="${-h / 2}" y2="${-REACH}" class="mkd"/>`;
      else m += `<line x1="0" y1="${-stop}" x2="0" y2="${-REACH}" class="mkd"/>`;
      const laneS = turns ? (h * 3) / 4 : h / 2,
        laneR = h / 4;
      m += `<g transform="translate(${laneS},${-stop - 30}) scale(1.35)"><path id="as-${l.k}" d="${ARROW_S}" class="arw"/></g>`;
      if (turns)
        m += `<g transform="translate(${laneR + 3},${-stop - 30}) scale(1.35)"><path id="at-${l.k}" d="${ARROW_R}" class="arw"/></g>`;
      marks += `<g transform="${T}">${m}</g>`;
      // signal head on the kerb, at the stop line, on the approach side
      const n = turns ? 4 : 3,
        H = n * 19 + 5;
      let hd = `<rect x="-11" y="${-H / 2}" width="22" height="${H}" rx="6" class="head"/>`;
      ['r', 'y', 'g'].forEach(
        (c, i) =>
          (hd += `<circle id="l${c}-${l.k}" cx="0" cy="${-H / 2 + 12 + i * 19}" r="6.5" fill="${LAMP[c]}" opacity=".14"/>`)
      );
      if (turns)
        hd += `<g transform="translate(0,${-H / 2 + 12 + 3 * 19}) scale(.62)"><path id="lt-${l.k}" d="${ARROW_R}" class="arw" style="stroke-width:3.4"/></g>`;
      heads += `<g transform="${T} translate(${h + 17},${headY})">${hd}</g>`;
      const [dx, dy] = dir(l.a),
        tx = CX + dx * (REACH - 44),
        ty = CY + dy * (REACH - 44);
      tags += `<g transform="translate(${tx},${ty})"><rect x="-58" y="-13" width="116" height="26" rx="13" class="tag"/><text x="-44" y="5" class="tagk">${l.k}</text><text x="-30" y="4.5" class="tagq">${l.q} veh/h</text></g>`;
    });
    $('jx').innerHTML = `<defs>
        <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" class="dot"/></pattern>
        <radialGradient id="fadeG" cx="${CX}" cy="${CY}" r="${REACH}" gradientUnits="userSpaceOnUse"><stop offset=".66" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
        <mask id="fade"><rect width="560" height="420" fill="url(#fadeG)"/></mask>
        <filter id="glow" x="-150%" y="-150%" width="400%" height="400%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
      </defs>
      <rect width="560" height="420" fill="url(#dots)"/>
      <g mask="url(#fade)">${kerbs}${roads}<circle cx="${CX}" cy="${CY}" r="${Rc}" class="road"/><g>${marks}</g></g>
      ${heads}${tags}`;
    drawnFor = j;
  }
  function paintSignals(j, state) {
    if (drawnFor !== j) buildJunction(j);
    j.legs.forEach((l) => {
      const st = state[l.k];
      ['r', 'y', 'g'].forEach((c) => {
        const el = $(`l${c}-${l.k}`);
        const on = st.c === c;
        el.setAttribute('opacity', on ? 1 : 0.14);
        el.setAttribute('filter', on ? 'url(#glow)' : '');
      });
      const col = (c) => (c === 'g' ? LAMP.g : c === 'y' ? LAMP.y : '');
      const as = $('as-' + l.k);
      as.style.stroke = col(st.c);
      as.classList.toggle('lit', st.c !== 'r');
      const at = $('at-' + l.k);
      if (at) {
        at.style.stroke = col(st.arrow);
        at.classList.toggle('lit', st.arrow !== 'r');
      }
      const lt = $('lt-' + l.k);
      if (lt) lt.style.stroke = st.arrow === 'r' ? 'rgba(255,79,134,.35)' : col(st.arrow);
    });
  }

  // ---------- preview playback ----------
  let t = 0,
    playing = true,
    speed = 4,
    last = performance.now();
  const shownPlan = () => (draft && $('drawer').classList.contains('open') ? draft : jx().plan);
  const playable = (p) =>
    p.g.every((g) => Number.isFinite(g) && g > 0) && p.yellow > 0 && p.allred >= 0;
  function renderCycleBar() {
    let plan = shownPlan();
    const j = jx();
    if (!playable(plan)) plan = j.plan;
    const C = cycle(plan, j),
      bar = $('cyclebar');
    bar.querySelectorAll('div').forEach((d) => d.remove());
    segments(plan, j).forEach((sg) => {
      const d = document.createElement('div');
      d.className = sg.k;
      d.style.width = (sg.d / C) * 100 + '%';
      if (sg.k === 'g') d.textContent = sg.d >= 6 ? sg.label : '';
      d.title =
        sg.k === 'g'
          ? `P${sg.p + 1} ${j.phases[sg.p].n}: green ${sg.d} s`
          : sg.k === 'y'
            ? `yellow ${sg.d} s`
            : `all-red ${sg.d} s`;
      bar.insertBefore(d, $('head'));
    });
    $('cycleLen').textContent = `${C} s cycle`;
    const isDraft = plan !== j.plan;
    $('srcTag').textContent = isDraft ? 'Draft' : 'Current plan';
    $('srcTag').className = 'src' + (isDraft ? ' draft' : '');
  }
  function stateAt(plan, j, tc) {
    let acc = 0;
    const segs = segments(plan, j);
    for (const sg of segs) {
      if (tc < acc + sg.d) return sg;
      acc += sg.d;
    }
    return segs[0];
  }
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (view !== 'desk' || !$('deskView') || $('deskBody').hidden) {
      requestAnimationFrame(frame);
      return;
    }
    let plan = shownPlan();
    const j = jx();
    if (!playable(plan)) plan = j.plan;
    const C = cycle(plan, j);
    if (playing) t = (t + dt * speed) % C;
    const sg = stateAt(plan, j, t),
      ph = j.phases[sg.p],
      st = {};
    j.legs.forEach((l) => (st[l.k] = { c: 'r', arrow: 'r' }));
    if (sg.k !== 'r')
      ph.legs.forEach((l) => {
        if (ph.mv === 'R') st[l].arrow = sg.k;
        else {
          st[l].c = sg.k;
          if (ph.mv === 'A') st[l].arrow = sg.k;
        }
      });
    paintSignals(j, st);
    $('head').style.left = (t / C) * 100 + '%';
    $('nowTxt').textContent =
      `${Math.floor(t)} s · P${sg.p + 1} ${ph.n} · ${{ g: 'green', y: 'yellow', r: 'all-red' }[sg.k]}`;
    manualTick(dt);
    requestAnimationFrame(frame);
  }
  $('play').onclick = () => {
    playing = !playing;
    $('play').textContent = playing ? 'Pause' : 'Play';
  };
  $('speed')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onclick = () => {
          speed = +b.dataset.s;
          $('speed')
            .querySelectorAll('button')
            .forEach((x) => x.setAttribute('aria-pressed', x === b));
        })
    );

  // ---------- control mode + manual timeout ----------
  let idle = 0;
  const WARN = 300,
    REVERT = 600;
  function renderModes() {
    $('modes')
      .querySelectorAll('button')
      .forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.m === jx().mode);
        const no = role === 'maint' && b.dataset.m === 'manual';
        b.classList.toggle('locked', no);
        b.title = no ? 'Needs “Hold and advance phases in manual”' : '';
      });
    $('modeWho').innerHTML =
      role === 'admin'
        ? 'Admin · every junction'
        : role === 'eng'
          ? 'Mahbub Hasan · senior technician · his zones only'
          : 'Nusrat Jahan · signal technician · her zones only: can switch adaptive, fixed and AI, not manual';
    renderManual();
  }
  function renderManual() {
    if (jx().mode !== 'manual') {
      $('manualBox').innerHTML = '';
      return;
    }
    const warn = idle >= WARN,
      left = Math.max(0, REVERT - idle),
      mm = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    $('manualBox').innerHTML =
      `<div class="manual ${warn ? 'warn' : ''}" role="status"><div class="row"><b>${warn ? 'Manual control · nobody has sent a command for ' + mm(idle) : 'Manual control · last command ' + mm(idle) + ' ago'}</b><button class="btn ghost" id="still">I'm still here</button></div>
      <div class="mbar" title="Warning at 5:00, back to adaptive at 10:00"><i style="width:${Math.min(100, (idle / REVERT) * 100)}%"></i><span class="tick" style="left:50%"></span></div>
      <div class="hint">${warn ? `Other approaches are waiting while this phase is held. <b>Back to adaptive in ${mm(left)}</b> (after yellow and all-red). Admins and this zone's maintainers were alerted.` : `The starvation watchdog is off while you hold phases. If nobody sends a command for 10 min, the junction goes back to adaptive; a warning comes at 5 min.`} <button class="linkbtn" id="ff">Demo: +2 min</button></div></div>`;
    $('still').onclick = () => {
      idle = 0;
      renderManual();
      toast('Timer reset. Any command does the same.');
    };
    $('ff').onclick = () => {
      idle += 120;
      renderManual();
    };
  }
  let lastShown = -1;
  function manualTick(dt) {
    if (jx().mode !== 'manual') return;
    idle += dt;
    if (idle >= REVERT) {
      jx().mode = 'actuated';
      idle = 0;
      HIST[code].unshift([
        'now',
        'system',
        'Manual timeout: back to adaptive after 10 min without a command',
      ]);
      renderAll();
      toast(`${code} went back to adaptive: no command for 10 minutes.`);
      return;
    }
    if (Math.floor(idle) !== lastShown) {
      lastShown = Math.floor(idle);
      renderManual();
    }
  }
  $('modes')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onclick = () => {
          if (role === 'maint' && b.dataset.m === 'manual') {
            toast(
              'Switching to manual needs “Hold and advance phases in manual”. Without it you could not operate the junction once it is held.'
            );
            return;
          }
          const before = jx().mode;
          jx().mode = b.dataset.m;
          if (b.dataset.m === 'manual') idle = 0;
          if (before !== jx().mode)
            HIST[code].unshift([
              'now',
              WHO[role],
              `Mode ${MODE_NAME[before]} → ${MODE_NAME[jx().mode]}`,
            ]);
          renderAll();
        })
    );

  // ---------- plan card ----------
  const summary = (j, keys, from, to) =>
    keys
      .map(
        (k) =>
          `${label(j, k).replace(/^(\w)/, (c) => c.toLowerCase())} ${get(from, k)} → ${get(to, k)} s`
      )
      .join('; ');
  function renderPlan() {
    const j = jx(),
      p = j.plan,
      e = estimate(p, j),
      fixed = j.mode === 'fixed',
      ai = isAi(j);
    $('planUpdated').textContent = 'saved ' + j.updated;
    $('planSum').innerHTML =
      `<div class="ptable"><div class="ph"><span></span><span>Phase</span><span>Fixed green</span><span>${ai ? 'Limits · AI now' : 'Adaptive range'}</span><span>Load</span></div>${j.phases
        .map((ph, i) => {
          const x = e.P[i].x;
          return `<div><span class="pn">P${i + 1}</span><span>${ph.n}</span><b class="${fixed ? '' : 'dim'}">${p.g[i]} s</b><span class="rngc"><b class="${fixed ? 'dim' : ''}">${p.lo[i]}–${p.hi[i]} s</b>${ai ? `<small>AI ${j.ai.lo[i]}–${j.ai.hi[i]}</small>` : ''}</span><span class="ld" style="color:${x >= 1 ? 'var(--hot-ink)' : 'var(--ink-2)'}">${Math.round(x * 100)}%</span></div>`;
        })
        .join('')}</div>
      <div class="plan"><div><span>Yellow · all-red</span><b>${p.yellow} · ${p.allred} s</b></div><div><span>Fixed cycle</span><b>${e.C} s</b></div><div><span>Est. wait, fixed mode</span><b style="color:${e.wait > CAP_WAIT ? 'var(--hot-ink)' : 'inherit'}">${fmtWait(e.wait)}</b></div></div>`;
    const m = j.mode;
    $('usesNote').className = 'uses' + (fixed ? '' : ' adapt');
    $('usesNote').innerHTML = fixed
      ? `<b>${code} is in fixed mode</b>, so it runs exactly these greens, every cycle. Load is the share of each phase's capacity its traffic uses.`
      : m === 'manual'
        ? `<b>${code} is in manual mode.</b> You hold the phases; yellow and all-red from this plan still apply when you advance.`
        : ai
          ? `<b>${code} is in AI mode.</b> The limits are set by people; the AI tunes each phase's range inside them (last at ${j.ai.at}), and the controller sizes every green from the queues inside the AI's range. The AI can never go past a limit; it can only ask.`
          : `<b>${code} is in adaptive mode.</b> Each phase's green is sized from its queue, inside that phase's range. The fixed greens are only a starting point before traffic is measured, and what fixed mode runs.`;
    renderNotices();
    $('editRow').innerHTML =
      role === 'admin'
        ? `<button class="btn solid" id="editBtn">Edit timing plan</button><span class="hint">Maintainers with “Edit timing plans” can change it too; admins are notified of every change.</span>`
        : role === 'eng'
          ? `<button class="btn solid" id="editBtn">Edit timing plan</button><span class="hint">You have “Edit timing plans” for this zone. Changes apply straight away; admins are notified and can undo.</span>`
          : `<div class="readonly">Read only. Changing a timing plan needs the “Edit timing plans” permission for this junction's zone, which an admin grants. You can ask the assistant to propose a change.</div>`;
    const b = $('editBtn');
    if (b) b.onclick = () => openEditor();
  }
  function renderNotices() {
    const j = jx();
    let h = '';
    if (role === 'admin' && j.notice) {
      const n = j.notice;
      h += `<div class="notice" role="status"><div class="row"><b>${n.title || n.who + ' changed this plan'}</b><span class="hint">maintainer · ${n.when}</span></div>
        <div class="diff">${n.keys.map((k) => `<div class="drow"><span>${label(j, k)}</span><span class="a">${get(n.from, k)} s</span><span class="arr">→</span><span class="b">${get(n.to, k)} s</span></div>`).join('')}</div>
        ${n.why ? `<div class="hint">“${n.why}”</div>` : ''}<div class="row"><button class="btn ghost" id="nUndo">Undo</button><button class="btn ghost" id="nOk">Mark as seen</button><span class="hint">Also in your Agent inbox</span></div></div>`;
    }
    if (isAi(j) && j.aiReq && canEdit()) {
      const r = j.aiReq,
        ph = j.phases[r.p];
      h += `<div class="aireq" role="status"><div class="row"><b>The AI asks to widen a limit</b><span class="hint">AI request · it cannot do this itself</span></div>
        <div class="drow"><span>Longest green limit, P${r.p + 1} ${ph.n}</span><span class="a">${r.from} s</span><span class="arr">→</span><span class="b">${r.to} s</span></div>
        <div class="hint">${r.text}</div><div class="row"><button class="btn solid" id="rOk">Widen to ${r.to} s</button><button class="btn ghost" id="rNo">Keep ${r.from} s</button></div></div>`;
    }
    $('noticeBox').innerHTML = h;
    const u = $('nUndo');
    if (u)
      u.onclick = () => {
        const n = j.notice;
        j.prev = structuredClone(j.plan);
        j.plan = structuredClone(n.from);
        HIST[code].unshift([
          'now',
          'admin',
          `Undid ${n.who.split(' ')[0]}'s change: ${summary(j, n.keys, n.to, n.from)}`,
        ]);
        j.notice = null;
        j.updated = 'just now by admin';
        renderAll();
        toast(`Restored. ${n.who.split(' ')[0]} is told it was undone.`);
      };
    const ok = $('nOk');
    if (ok)
      ok.onclick = () => {
        j.notice = null;
        renderAll();
      };
    const ro = $('rOk');
    if (ro)
      ro.onclick = () => {
        const r = j.aiReq;
        const from = structuredClone(j.plan);
        j.plan.hi[r.p] = r.to;
        if (role === 'eng')
          j.notice = {
            who: 'Mahbub Hasan',
            title: 'Mahbub Hasan approved an AI request',
            when: 'just now',
            keys: ['hi.' + r.p],
            from,
            to: structuredClone(j.plan),
            why: 'Widened the limit the AI asked for',
          };
        HIST[code].unshift([
          'now',
          WHO[role],
          `Limit widened: longest green P${r.p + 1} ${r.from} → ${r.to} s (AI request, approved)`,
        ]);
        j.aiReq = null;
        j.updated = `just now by ${WHO[role]}`;
        renderAll();
        toast(
          role === 'eng'
            ? 'Limit widened. The admins were notified and can undo.'
            : 'Limit widened. The AI may now tune P2 up to 45 s.'
        );
      };
    const rn = $('rNo');
    if (rn)
      rn.onclick = () => {
        HIST[code].unshift([
          'now',
          WHO[role],
          `Kept limit P${j.aiReq.p + 1} at ${j.aiReq.from} s (AI request declined)`,
        ]);
        j.aiReq = null;
        renderAll();
        toast('Declined. The AI will not ask again for 24 h.');
      };
  }
  function renderHist() {
    $('hist').innerHTML = HIST[code]
      .map(
        ([w, who, what], i) =>
          `<div><span class="t">${w}</span><span>${what} <span class="hint">· ${who}</span></span>${i === 0 && what.startsWith('Plan:') && canEdit() && jx().prev ? `<button class="linkbtn" data-undo="1">Undo</button>` : ''}</div>`
      )
      .join('');
    const u = $('hist').querySelector('[data-undo]');
    if (u)
      u.onclick = () => {
        openEditor(jx().prev);
        toast('The previous plan is loaded in the editor. Review and apply to restore it.');
      };
  }

  // ---------- editor ----------
  function openEditor(from) {
    draft = structuredClone(from || jx().plan);
    review = false;
    sim = null;
    suggested = false;
    $('drawer').classList.add('open');
    $('scrim').classList.add('open');
    $('drawer').setAttribute('aria-hidden', 'false');
    renderEditor();
    renderCycleBar();
    setTimeout(() => {
      const i = $('dbody').querySelector('input');
      if (i) i.focus();
    }, 60);
  }
  function closeEditor(quiet) {
    $('drawer').classList.remove('open');
    $('scrim').classList.remove('open');
    $('drawer').setAttribute('aria-hidden', 'true');
    draft = null;
    renderCycleBar();
    const eb = $('editBtn');
    if (eb && quiet !== true) eb.focus();
  }
  $('dClose').onclick = () => closeEditor();
  $('scrim').onclick = () => closeEditor();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('drawer').classList.contains('open')) closeEditor();
  });

  function renderEditor() {
    const j = jx(),
      base = j.plan,
      P = problems(draft, j),
      bad = Object.values(P).some((x) => x[0] === 'bad'),
      ch = changedKeys(),
      ai = isAi(j);
    $('dTitle').textContent = review ? 'Review and apply' : 'Edit timing plan';
    $('dSub').textContent =
      `${code} · ${j.name} · ${j.phases.length} phases · now in ${MODE_NAME[j.mode]} mode`;
    if (review) return renderReview();
    const e0 = estimate(base, j),
      e1 = playable(draft) ? estimate(draft, j) : e0;
    const msg = (pr) =>
      pr ? `<div class="msg ${pr[0]}">${pr[0] === 'bad' ? '✕ ' : '! '}${pr[1]}</div>` : '';
    const slider = (k, title, desc) => {
      const pr = P[k],
        c = get(draft, k) !== get(base, k),
        [lo, hi] = limOf(j, k),
        v = get(draft, k);
      return `<div class="sl ${pr && pr[0] === 'bad' ? 'bad' : c ? 'changed' : ''}"><div><div class="n">${title}${c ? `<span class="was">${get(base, k)} s</span>` : ''}</div><div class="d">${desc}</div></div>
        <input type="range" min="${lo}" max="${hi}" step="1" value="${Math.min(hi, Math.max(lo, v || lo))}" data-k="${k}" aria-label="${label(j, k)}"/>
        <label class="nb"><input type="number" inputmode="numeric" value="${Number.isFinite(v) ? v : ''}" data-k="${k}" aria-label="${label(j, k)} in seconds"/><span>s</span></label>${msg(pr)}</div>`;
    };
    const num = (k) => {
      const v = get(draft, k),
        c = v !== get(base, k),
        pr = P[k];
      return `<label class="nb sm ${pr && pr[0] === 'bad' ? 'bad' : c ? 'changed' : ''}"><input type="number" inputmode="numeric" value="${Number.isFinite(v) ? v : ''}" data-k="${k}" aria-label="${label(j, k)} in seconds"/><span>s</span></label>`;
    };
    const greens = j.phases
      .map((ph, i) => {
        const x = e1.P[i].x;
        return slider(
          'g.' + i,
          `P${i + 1} · ${ph.n}`,
          `${moves(j, ph)
            .map((m) => `${m.leg} ${Math.round(m.q)}`)
            .join(
              ' · '
            )} veh/h · load <b style="color:${x >= 1 ? 'var(--hot-ink)' : 'inherit'}">${Math.round(x * 100)}%</b>${ph.mv === 'R' ? ' · protected right turn, 5–60 s' : ''}`
        );
      })
      .join('');
    const pct = (s) => ((s - 5) / 55) * 100;
    const ranges = j.phases
      .map((ph, i) => {
        const lo = draft.lo[i],
          hi = draft.hi[i],
          ok = Number.isFinite(lo) && Number.isFinite(hi);
        const viz =
          ai && ok
            ? `<div class="rviz" title="Your limits ${lo}–${hi} s; the AI now uses ${j.ai.lo[i]}–${j.ai.hi[i]} s"><span class="lim" style="left:${pct(lo)}%;width:${Math.max(0, pct(hi) - pct(lo))}%"></span><span class="aib" style="left:${pct(Math.max(lo, j.ai.lo[i]))}%;width:${Math.max(0, pct(Math.min(hi, j.ai.hi[i])) - pct(Math.max(lo, j.ai.lo[i])))}%"></span></div><span class="ainow">AI now ${j.ai.lo[i]}–${j.ai.hi[i]} s</span>`
            : '';
        return `<div class="rg ${ai ? 'ai' : ''}"><span>P${i + 1} · ${ph.n}</span>${num('lo.' + i)}<span class="dash">–</span>${num('hi.' + i)}${viz}${[P['lo.' + i], P['hi.' + i], P['ai.' + i]].map(msg).join('')}</div>`;
      })
      .join('');
    const delta = (a, b) => {
      if (a === b) return '';
      if (b === Infinity || b > CAP_WAIT)
        return a > CAP_WAIT ? '' : '<em class="bad">near capacity</em>';
      if (a === Infinity || a > CAP_WAIT) return '<em class="good">now within capacity</em>';
      const p = ((b - a) / a) * 100;
      return `<em class="${p < 0 ? 'good' : 'bad'}">${p > 0 ? '+' : ''}${p.toFixed(0)}%</em>`;
    };
    const maxQ = Math.max(...e1.P.map((a) => a.x), ...e0.P.map((a) => a.x), 1.05);
    $('dbody').innerHTML = `
      <div class="uses ${j.mode === 'fixed' ? '' : 'adapt'}">${j.mode === 'fixed' ? `Changes take effect at the start of the next cycle, after the current phase finishes its yellow and all-red.` : ai ? `${code} is in <b>AI</b> mode. The fixed greens only matter if it switches to fixed. The <b>limits</b> at the bottom are the box the AI must stay inside.` : `${code} is in <b>${MODE_NAME[j.mode]}</b> mode: the fixed greens only matter if it switches to fixed, or before traffic is measured. The ranges at the bottom are what adaptive mode uses now.`}</div>
      <div class="sec"><div class="secrow"><div class="lbl2">Green per phase · fixed mode</div><button class="btn ghost sm" id="suggest">Suggest from traffic</button></div>
        ${suggested ? `<div class="sugg">Filled from the last 7 days of measured flow (Webster's method: a cycle long enough for the busiest flows, greens split in proportion to them). Nothing is saved until you apply. <button class="linkbtn" id="unsugg">Undo suggestion</button></div>` : ''}
        ${greens}</div>
      <div class="sec"><div class="lbl2">Clearance · whole junction, every mode</div>
        ${slider('yellow', 'Yellow', 'After every green. Safety minimum 3 s.')}${slider('allred', 'All-red', 'Every light red before the next phase starts. Safety minimum 1 s.')}</div>
      <div class="sec"><div class="lbl2">${ai ? 'Limits per phase · the AI tunes inside these' : 'Green range per phase · adaptive mode'}</div>
        <div class="rg head"><span>Phase</span><span>Shortest</span><span></span><span>Longest</span></div>${ranges}
        <div class="hint">${ai ? `Outline: your limits. Filled: what the AI uses now. The AI can move its range anywhere inside your limits, never past them; to go further it has to ask. Safety range 5–60 s.` : `Adaptive mode never gives a phase less than its shortest green, and ends it at its longest when others are waiting. Safety range 5–60 s.`}</div></div>
      <div class="sec"><div class="lbl2">Impact in fixed mode · estimate</div>
        <div class="impact"><div><span>Cycle length</span><b>${e1.C} s</b>${delta(e0.C, e1.C)}</div><div><span>Average wait</span><b>${fmtWait(e1.wait)}</b>${delta(e0.wait, e1.wait)}</div><div><span>Busiest phase load</span><b>${Math.round(e1.worst.x * 100)}%</b>${e0.worst.x !== e1.worst.x ? delta(e0.worst.x, e1.worst.x) : ''}</div></div>
        ${P.cycle ? `<div class="hint" style="color:var(--ink-2)">! ${P.cycle[1]}</div>` : ''}
        <div class="loads">${e1.P.map((a) => {
          const a0 = e0.P[a.i],
            col = a.x >= 1 ? 'var(--pink-2)' : a.x > 0.85 ? '#f2c14b' : 'var(--mint-2)';
          return `<div class="load"><span>P${a.i + 1} · ${a.g}s</span><div class="track" title="busiest movement: ${Math.round(a.x * a.cap)} veh/h arriving, room for ${Math.round(a.cap)} veh/h"><i style="width:${Math.min(100, (a.x / maxQ) * 100)}%;background:${col}"></i><span class="lim" style="left:${(1 / maxQ) * 100}%" title="capacity"></span></div><span class="v" title="before ${Math.round(a0.x * 100)}%">${Math.round(a.x * 100)}%</span></div>`;
        }).join('')}</div>
        <div class="hint">Load = vehicles arriving ÷ vehicles the green can serve, for each phase's busiest movement. The line marks capacity; past it, queues keep growing. Average wait uses Webster's formula.</div></div>
      <div class="sec"><div class="lbl2">Test in the simulator</div>
        ${
          sim === null
            ? `<div><button class="btn" id="simBtn" ${ch.length && !bad ? '' : 'disabled'}>Run 15-minute test · same arrivals</button> <span class="hint">${ch.length ? 'Compares the current plan with your draft.' : 'Change something first.'}</span></div>`
            : sim.p < 100
              ? `<div class="prog"><i style="width:${sim.p}%"></i></div><div class="hint">Running both plans with identical arrivals… ${sim.p}%</div>`
              : `<div class="simres"><div><b>Simulator result</b> <span class="hint">· 15 min · same arrivals</span></div><div class="ab"><span>current</span><i style="width:100%;background:var(--ink-3)"></i><span>${sim.a.toFixed(1)} s</span></div><div class="ab"><span>draft</span><i style="width:${(sim.b / sim.a) * 100}%;background:var(--mint-2)"></i><span>${sim.b.toFixed(1)} s</span></div><div style="font:700 15px var(--mono);color:${sim.b < sim.a ? 'var(--good-ink)' : 'var(--hot-ink)'}">${simPct()} average wait</div><div class="hint">Saved as an experiment · <a href="experiments.html">open it</a></div></div>`
        }
      </div>`;
    $('dfoot').innerHTML =
      `<span class="hint">${ch.length ? ch.length + ' change' + (ch.length > 1 ? 's' : '') : 'No changes yet'}${bad ? ' · fix the red fields' : ''}</span><span class="sp"></span><button class="btn ghost" id="dReset" ${ch.length ? '' : 'disabled'}>Reset</button><button class="btn ghost" id="dDefaults">Defaults</button><button class="btn solid" id="dReview" ${ch.length && !bad ? '' : 'disabled'}>Review changes</button>`;
    $('dbody')
      .querySelectorAll('input[data-k]')
      .forEach(
        (i) =>
          (i.oninput = () => {
            const k = i.dataset.k,
              v = i.value === '' ? NaN : Number(i.value);
            set(draft, k, v);
            sim = null;
            const pos = i.type === 'number' ? i.selectionStart : null,
              scroll = $('dbody').scrollTop;
            renderEditor();
            renderCycleBar();
            $('dbody').scrollTop = scroll;
            const again = $('dbody').querySelector(`input[type=${i.type}][data-k="${k}"]`);
            if (again) {
              again.focus();
              if (pos !== null)
                try {
                  again.setSelectionRange(pos, pos);
                } catch (e) {}
            }
          })
      );
    $('suggest').onclick = () => {
      draft._before = draft.g.slice();
      draft.g = suggestFromTraffic(draft, j);
      suggested = true;
      sim = null;
      renderEditor();
      renderCycleBar();
      toast('Greens filled from measured traffic. Check the impact, then test or review.');
    };
    const us = $('unsugg');
    if (us)
      us.onclick = () => {
        if (draft._before) draft.g = draft._before;
        suggested = false;
        sim = null;
        renderEditor();
        renderCycleBar();
      };
    const sb = $('simBtn');
    if (sb) sb.onclick = runSim;
    $('dReset').onclick = () => {
      draft = structuredClone(jx().plan);
      sim = null;
      suggested = false;
      renderEditor();
      renderCycleBar();
    };
    $('dDefaults').onclick = () => {
      draft = mkPlan(j.phases);
      sim = null;
      suggested = false;
      renderEditor();
      renderCycleBar();
    };
    $('dReview').onclick = () => {
      review = true;
      renderEditor();
    };
  }
  const simPct = () =>
    `${sim.b < sim.a ? '' : '+'}${(((sim.b - sim.a) / sim.a) * 100).toFixed(0)}%`;
  function runSim() {
    sim = { p: 0 };
    renderEditor();
    const j = jx(),
      w0 = estimate(j.plan, j).wait,
      w1 = estimate(draft, j).wait;
    // near capacity the formula explodes; a 15-minute run stays in a realistic range
    const near0 = w0 > 110,
      near1 = w1 > 110;
    const base = near0 ? 52 + Math.random() * 6 : w0 * 1.08;
    const ratio = near0
      ? near1
        ? 0.95
        : 0.62
      : near1
        ? 1.35
        : Math.min(1.4, Math.max(0.5, w1 / w0));
    const iv = setInterval(() => {
      sim.p += 10;
      if (sim.p >= 100) {
        clearInterval(iv);
        sim = { p: 100, a: base, b: base * ratio };
      }
      renderEditor();
    }, 110);
  }
  function renderReview() {
    const j = jx(),
      base = j.plan,
      keys = changedKeys(),
      e0 = estimate(base, j),
      e1 = estimate(draft, j),
      admin = role === 'admin';
    $('dbody').innerHTML = `
      <div class="sec"><div class="lbl2">What changes at ${code}</div><div class="diff">${keys.map((k) => `<div class="drow"><span>${label(j, k)}</span><span class="a">${get(base, k)} s</span><span class="arr">→</span><span class="b">${get(draft, k)} s</span></div>`).join('')}<div class="drow"><span>Fixed cycle</span><span class="a">${e0.C} s</span><span class="arr">→</span><span class="b">${e1.C} s</span></div></div></div>
      <div class="sec"><div class="lbl2">Checks</div>
        <div class="hint" style="color:var(--ink)">✓ Every value is inside the safety limits (yellow 3–6 s, all-red 1–4 s, greens 7–120 s, right turns 5–60 s, ranges 5–60 s).</div>
        <div class="hint" style="color:var(--ink)">${e1.wait === Infinity ? '! A phase stays over capacity in fixed mode; queues there will keep growing.' : '✓ Every phase has room for its traffic in fixed mode (estimate).'}</div>
        ${sim && sim.p === 100 ? `<div class="hint" style="color:var(--ink)">✓ Tested: ${simPct()} average wait in the simulator.</div>` : `<div class="hint">Not tested in the simulator. You can still apply.</div>`}
        <div class="hint" style="color:var(--ink)">✓ Takes effect from the next cycle; the current phase finishes its yellow and all-red first.</div></div>
      ${j.mode !== 'fixed' ? `<label class="check"><input type="checkbox" id="toFixed"/> <span>Also switch ${code} to <b>fixed</b> mode now. Leave unticked to keep ${MODE_NAME[j.mode]} control; the greens are saved for when fixed mode is used.</span></label>` : ''}
      ${admin ? '' : `<div class="uses adapt">Applies straight away. The admins get a notification with what you changed and your reason, and can undo it.</div>`}
      <label class="fld"><span class="lbl2">Reason ${admin ? '(kept in the audit log)' : '(sent to the admins, kept in the audit log)'}</span><textarea id="why" placeholder="e.g. Evening peak: north approach needs more green"></textarea></label>`;
    $('dfoot').innerHTML =
      `<button class="btn ghost" id="dBack">Back</button><span class="sp"></span><button class="btn solid" id="dApply">Apply from next cycle</button>`;
    $('dBack').onclick = () => {
      review = false;
      renderEditor();
    };
    $('dApply').onclick = () => {
      const why = $('why').value.trim(),
        clean = structuredClone(draft),
        tf = $('toFixed') && $('toFixed').checked,
        who = WHO[role];
      delete clean._before;
      const from = structuredClone(j.plan);
      j.prev = from;
      HIST[code].unshift([
        'now',
        who,
        `Plan: ${summary(j, keys, from, clean)}${why ? ` — “${why}”` : ''}`,
      ]);
      j.plan = clean;
      j.updated = `just now by ${who}`;
      if (isAi(j))
        j.phases.forEach((_, i) => {
          j.ai.lo[i] = Math.max(j.ai.lo[i], clean.lo[i]);
          j.ai.hi[i] = Math.min(j.ai.hi[i], clean.hi[i]);
          if (j.ai.lo[i] >= j.ai.hi[i]) {
            j.ai.lo[i] = clean.lo[i];
            j.ai.hi[i] = clean.hi[i];
          }
        });
      if (tf) {
        HIST[code].unshift(['now', who, `Mode ${MODE_NAME[j.mode]} → fixed`]);
        j.mode = 'fixed';
      }
      if (!admin)
        j.notice = {
          who: 'Mahbub Hasan',
          when: 'just now',
          keys,
          from,
          to: structuredClone(clean),
          why,
        };
      closeEditor();
      renderAll();
      toast(
        admin
          ? `Saved. ${code} uses the new plan from the next cycle. Recorded in the audit log.`
          : `Saved. ${code} uses the new plan from the next cycle. The admins were notified.`
      );
    };
  }

  // ---------- one page: #/ = every junction you can see, #/T14 = that junction's timing ----------
  const esc = (s) =>
    String(s).replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]
    );
  const loadCol = (x) => (x >= 1 ? 'var(--pink-2)' : x >= 0.9 ? '#f2c14b' : 'var(--mint-2)');
  let view = 'list',
    fromDesk = false,
    cardsView = 'cards',
    sortBy = 'attention';
  let filter = { q: '', zone: 'all', mode: 'all', need: false };
  const parse = () => {
    const m = /^#\/?([A-Z]\d+)?(?:\?(.*))?$/.exec(location.hash || '');
    const q = new URLSearchParams((m && m[2]) || '');
    return { code: m && m[1] ? m[1] : null, from: q.get('from'), edit: q.get('edit') === '1' };
  };
  function nav(h) {
    if (location.hash === h) route();
    else location.hash = h;
  }
  window.addEventListener('hashchange', route);
  function route() {
    const r = parse();
    if ($('drawer').classList.contains('open')) closeEditor(true);
    if (!r.code) {
      view = 'list';
      renderList();
      show();
      return;
    }
    view = 'desk';
    fromDesk = r.from === 'desk';
    if (!J[r.code] || !sees(J[r.code])) {
      renderBlocked(r.code);
      show();
      return;
    }
    code = r.code;
    t = 0;
    idle = 0;
    drawnFor = null;
    renderDeskHead();
    renderAll();
    show();
    if (r.edit && canEdit()) openEditor();
    // the URL keeps the junction, not the open panel: closing the panel leaves you here
    if (r.edit) history.replaceState(null, '', `#/${code}${fromDesk ? '?from=desk' : ''}`);
  }
  function show() {
    $('listView').hidden = view !== 'list';
    $('deskView').hidden = view !== 'desk';
    document.querySelector('.statusbar h1').textContent =
      view === 'list' ? 'Timing plans' : `Timing plans · ${code}`;
    window.scrollTo(0, 0);
  }
  function paintMe() {
    const me = document.querySelector('.side .me'),
      p = PEOPLE[role];
    if (me)
      me.innerHTML = `<span class="av">${p.who[0]}</span><div><div style="font-weight:600">${p.who}</div><div class="faint" style="font-size:11px">${p.sub}</div></div>`;
  }
  function renderBlocked(c) {
    $('deskHead').innerHTML = `<button class="back" id="backBtn">← All timing plans</button>`;
    $('blocked').hidden = false;
    $('deskBody').hidden = true;
    $('blocked').innerHTML = J[c]
      ? `${c} · ${esc(J[c].name)} is in the ${J[c].zone} zone, which isn't one of yours. Ask an admin if you need it.`
      : `There is no junction “${esc(c)}”.`;
    $('backBtn').onclick = () => nav('#/');
  }
  function renderDeskHead() {
    const j = jx(),
      list = visible(),
      i = list.indexOf(j),
      prev = list[(i - 1 + list.length) % list.length],
      next = list[(i + 1) % list.length];
    $('blocked').hidden = true;
    $('deskBody').hidden = false;
    $('deskHead').innerHTML =
      `<button class="back" id="backBtn">← ${fromDesk ? 'Junction desk' : 'All timing plans'}</button>
      <span class="jt">${code} · ${esc(j.name)}</span><span class="hint">${j.zone} zone · ${j.phases.length} phases</span>
      ${fromDesk ? `<a class="hint" href="#/">All timing plans</a>` : ''}<span class="sp"></span>
      <button class="btn ghost sm" id="prevJ" title="${prev.code} · ${esc(prev.name)}">← ${prev.code}</button><button class="btn ghost sm" id="nextJ" title="${next.code} · ${esc(next.name)}">${next.code} →</button>`;
    $('backBtn').onclick = () => (fromDesk ? (location.href = 'junction.html') : nav('#/'));
    $('prevJ').onclick = () => nav('#/' + prev.code);
    $('nextJ').onclick = () => nav('#/' + next.code);
  }

  // ---------- the list: cards by zone ----------
  function rowInfo(j) {
    const e = estimate(j.plan, j);
    return {
      e,
      hot: e.worst.x >= 0.9,
      ai: !!(j.aiReq && isAi(j)),
      ch: !!(j.changed24 || j.notice),
    };
  }
  const needs = (j, i) => i.hot || i.ai || (role === 'admin' && !!j.notice);
  function glyph(j, e) {
    const loadOf = (k) => Math.max(...j.phases.map((p, i) => (p.legs.includes(k) ? e.P[i].x : 0)));
    const roads = j.legs
      .map((l) => {
        const a = (l.a * Math.PI) / 180,
          x = 40 + Math.sin(a) * 34,
          y = 40 - Math.cos(a) * 34;
        return `<line x1="40" y1="40" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="gr" stroke-width="${j.lanes === 2 ? 11 : 8}"/><line x1="${(40 + Math.sin(a) * 13).toFixed(1)}" y1="${(40 - Math.cos(a) * 13).toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${loadCol(loadOf(l.k))}" stroke-width="3" stroke-linecap="square"/>`;
      })
      .join('');
    return `<svg class="glyph" viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="38" class="gbg"/>${roads}<circle cx="40" cy="40" r="${j.lanes === 2 ? 9 : 7}" class="gr"/></svg>`;
  }
  function strip(j, e) {
    return `<div class="strip" title="Fixed cycle ${e.C} s">${j.phases
      .map((p, i) => {
        const x = e.P[i].x;
        return `<i class="sg" style="flex:${j.plan.g[i]};background:${loadCol(x)}" title="P${i + 1} ${esc(p.n)} · ${j.plan.g[i]} s · load ${Math.round(x * 100)}%"><span>P${i + 1}</span></i><i class="sc" style="flex:${j.plan.yellow + j.plan.allred}"></i>`;
      })
      .join('')}</div>`;
  }
  function renderList() {
    paintMe();
    const vis = visible(),
      info = new Map(vis.map((j) => [j.code, rowInfo(j)]));
    const zones = [...new Set(vis.map((j) => j.zone))].sort();
    const match = (j) => {
      const i = info.get(j.code),
        q = filter.q.trim().toLowerCase();
      return (
        (!q || j.code.toLowerCase().includes(q) || j.name.toLowerCase().includes(q)) &&
        (filter.zone === 'all' || j.zone === filter.zone) &&
        (filter.mode === 'all' || j.mode === filter.mode) &&
        (!filter.need || needs(j, i))
      );
    };
    const rows = vis.filter(match).sort((a, b) => {
      const ia = info.get(a.code),
        ib = info.get(b.code);
      if (sortBy === 'load') return ib.e.worst.x - ia.e.worst.x;
      if (sortBy === 'code') return a.code.localeCompare(b.code);
      return (needs(b, ib) ? 1 : 0) - (needs(a, ia) ? 1 : 0) || ib.e.worst.x - ia.e.worst.x;
    });
    const nNeed = vis.filter((j) => needs(j, info.get(j.code))).length,
      P0 = PEOPLE[role];
    const who =
      P0.zones === null
        ? `All ${vis.length} junctions`
        : `Your ${vis.length} junctions · ${P0.zones.join(' & ')}`;
    const rights =
      P0.zones === null
        ? 'You can edit every plan.'
        : role === 'eng'
          ? 'You can edit these plans; admins are notified of each change.'
          : 'Read only — editing needs “Edit timing plans”.';
    const flagsOf = (j, i) =>
      `${i.hot ? `<span class="flag hot">${i.e.worst.x >= 1 ? 'over' : 'near'} capacity</span>` : ''}${i.ai ? '<span class="flag ai">AI asks</span>' : ''}${j.notice && role === 'admin' ? `<span class="flag ch">changed by ${j.notice.who.split(' ')[0]}</span>` : i.ch ? '<span class="flag ch">changed today</span>' : ''}`;
    const go = (j) => `${mayEdit(j) ? 'Edit' : 'View'} →`;
    const card = (j) => {
      const i = info.get(j.code),
        x = i.e.worst.x;
      return `<article class="jcard ${needs(j, i) ? 'att' : ''}" tabindex="0" role="link" data-c="${j.code}" aria-label="${j.code} ${esc(j.name)}">
        <div class="jc-top"><span class="jc-code">${j.code}</span><span class="mchip ${j.mode}">${MODE_NAME[j.mode]}</span></div>
        <div class="jc-name">${esc(j.name)}</div>
        <div class="jc-mid">${glyph(j, i.e)}<div class="jc-nums"><div><b>${i.e.C}<small>s</small></b><span>cycle</span></div><div><b style="color:${x >= 1 ? 'var(--hot-ink)' : x >= 0.9 ? '#d9a21b' : 'inherit'}">${Math.round(x * 100)}<small>%</small></b><span>busiest · P${i.e.worst.i + 1}</span></div><div><b>${i.e.wait > CAP_WAIT ? '3m+' : Math.round(i.e.wait)}<small>${i.e.wait > CAP_WAIT ? '' : 's'}</small></b><span>est. wait</span></div></div></div>
        ${strip(j, i.e)}
        <div class="jc-foot"><span class="flags">${flagsOf(j, i) || `<span class="hint">${j.phases.length} phases · saved ${j.updated.split(' · ')[0]}</span>`}</span><span class="jc-go">${go(j)}</span></div></article>`;
    };
    const groups = (filter.zone === 'all' ? zones : [filter.zone])
      .map((z) => ({ z, items: rows.filter((j) => j.zone === z) }))
      .filter((g) => g.items.length);
    const body = !rows.length
      ? `<div class="empty">No junction matches. <button class="linkbtn" id="clear">Clear filters</button></div>`
      : cardsView === 'cards'
        ? groups
            .map((g) => {
              const n = g.items.filter((j) => needs(j, info.get(j.code))).length;
              return `<section class="zone"><header class="zh"><span class="zname">${g.z}</span><span class="zmeta">${g.items.length} junction${g.items.length > 1 ? 's' : ''}${n ? ` · <b>${n} need${n > 1 ? '' : 's'} attention</b>` : ''}</span><span class="zline"></span></header><div class="cards">${g.items.map(card).join('')}</div></section>`;
            })
            .join('')
        : `<div class="tbl compact">${rows
            .map((j) => {
              const i = info.get(j.code);
              return `<div class="crow" tabindex="0" role="link" data-c="${j.code}"><span class="code">${j.code}</span><span class="cn">${esc(j.name)} <span class="hint">· ${j.zone}</span></span><span class="mchip ${j.mode}">${MODE_NAME[j.mode]}</span>${strip(j, i.e)}<span class="num">${i.e.C} s</span><span class="flags">${flagsOf(j, i)}</span><span class="jc-go">${go(j)}</span></div>`;
            })
            .join('')}</div>`;
    $('listView').innerHTML = `
      <div class="hello"><div class="who">${who}</div><div class="hint">${rights}</div></div>
      <div class="tfbar">
        <label class="tsearch"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="5"/><path d="M11 11l4 4"/></svg><input id="q" placeholder="Search code or road" value="${esc(filter.q)}" aria-label="Search junctions"/></label>
        <button class="needbtn" id="needBtn" aria-pressed="${filter.need}"><i></i>Needs attention <b>${nNeed}</b></button>
        <div class="seg" id="zonePick" aria-label="Zone"><button data-z="all" aria-pressed="${filter.zone === 'all'}">All</button>${zones.map((z) => `<button data-z="${z}" aria-pressed="${filter.zone === z}">${z}</button>`).join('')}</div>
        <div class="seg" id="modePick" aria-label="Mode">${['all', 'actuated', 'fixed', 'ai'].map((m) => `<button data-m="${m}" aria-pressed="${filter.mode === m}">${m === 'all' ? 'Any mode' : MODE_NAME[m][0].toUpperCase() + MODE_NAME[m].slice(1)}</button>`).join('')}</div>
        <span class="sp"></span>
        <label class="sortsel">Sort <select id="sortSel"><option value="attention" ${sortBy === 'attention' ? 'selected' : ''}>Needs attention first</option><option value="load" ${sortBy === 'load' ? 'selected' : ''}>Busiest first</option><option value="code" ${sortBy === 'code' ? 'selected' : ''}>Code</option></select></label>
        <div class="seg" id="viewPick" aria-label="View"><button data-v="cards" aria-pressed="${cardsView === 'cards'}" title="Cards by zone">▦</button><button data-v="compact" aria-pressed="${cardsView === 'compact'}" title="Compact list">☰</button></div>
      </div>
      <div class="tlegend"><span><i style="background:var(--mint-2)"></i>under 90% load</span><span><i style="background:#f2c14b"></i>90–100%</span><span><i style="background:var(--pink-2)"></i>over capacity</span><span class="hint">Roads and cycle blocks are coloured by the load of the phase that serves them (fixed-mode estimate). Block width = green seconds.</span></div>
      ${body}
      <p class="datanote">Design demo. Junction codes, names, zones, road angles, phase layouts and per-phase timings come from the local database. Modes and traffic volumes are illustrative; loads and waits are Webster estimates for fixed mode.</p>`;
    const q = $('q');
    q.oninput = () => {
      filter.q = q.value;
      const pos = q.selectionStart;
      renderList();
      const n = $('q');
      n.focus();
      n.setSelectionRange(pos, pos);
    };
    $('needBtn').onclick = () => {
      filter.need = !filter.need;
      renderList();
    };
    $('zonePick')
      .querySelectorAll('button')
      .forEach(
        (b) =>
          (b.onclick = () => {
            filter.zone = b.dataset.z;
            renderList();
          })
      );
    $('modePick')
      .querySelectorAll('button')
      .forEach(
        (b) =>
          (b.onclick = () => {
            filter.mode = b.dataset.m;
            renderList();
          })
      );
    $('viewPick')
      .querySelectorAll('button')
      .forEach(
        (b) =>
          (b.onclick = () => {
            cardsView = b.dataset.v;
            renderList();
          })
      );
    $('sortSel').onchange = (e) => {
      sortBy = e.target.value;
      renderList();
    };
    const cl = $('clear');
    if (cl)
      cl.onclick = () => {
        filter = { q: '', zone: 'all', mode: 'all', need: false };
        renderList();
      };
    // opening a junction you may edit opens the editor panel straight away
    $('listView')
      .querySelectorAll('[data-c]')
      .forEach((r) => {
        const open = () => nav(`#/${r.dataset.c}${mayEdit(J[r.dataset.c]) ? '?edit=1' : ''}`);
        r.onclick = open;
        r.onkeydown = (e) => {
          if (e.key === 'Enter') open();
        };
      });
  }

  $('rolePick')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onclick = () => {
          if ($('drawer').classList.contains('open')) closeEditor(true);
          role = b.dataset.r;
          $('rolePick')
            .querySelectorAll('button')
            .forEach((x) => x.setAttribute('aria-pressed', x === b));
          paintMe();
          route();
        })
    );

  function renderAll() {
    paintMe();
    renderModes();
    renderPlan();
    renderHist();
    renderCycleBar();
  }
  route();
  requestAnimationFrame(frame);
})();
