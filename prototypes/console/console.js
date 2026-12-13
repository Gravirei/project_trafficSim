/* GREENWAVE console demos: shared shell, demo simulator, and network map builder.
   Live values here are SIMULATED for the prototype; the real app gets them from
   socket `network:status` (phase, interval, queues per leg) + the alerts/fleet API. */
(function () {
  const GW = (window.GW = {});
  const NET = window.GW_NETWORK;
  const STORAGE_KEY = 'greenwave-appearance'; // same key as AppearanceProvider

  /* ---------------- theme ---------------- */
  GW.theme = () => document.documentElement.dataset.theme;
  const themeListeners = [];
  GW.onTheme = (fn) => themeListeners.push(fn);
  GW.toggleTheme = () => {
    const mode = GW.theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = mode;
    try {
      const prev = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...prev, mode }));
    } catch (e) {}
    themeListeners.forEach((f) => f(mode));
  };

  /* ---------------- shell ---------------- */
  const ICONS = {
    dashboard:
      '<rect x="2" y="2" width="5" height="5"/><rect x="9" y="2" width="5" height="5"/><rect x="2" y="9" width="5" height="5"/><rect x="9" y="9" width="5" height="5"/>',
    map: '<path d="M1 3l4-1.5 6 2 4-1.5v11l-4 1.5-6-2-4 1.5z" fill="none"/><path d="M5 1.5v11M11 3.5v11"/>',
    analytics: '<path d="M2 14h12M4 12V8M7 12V4M10 12V7M13 12V2"/>',
    experiments: '<path d="M6 2h4M7 2v5l-4 7h10l-4-7V2"/>',
    history: '<circle cx="8" cy="8" r="6" fill="none"/><path d="M8 4v4l3 2"/>',
    alerts: '<path d="M4 11V7a4 4 0 018 0v4l1.5 2h-11zM6.5 14.5h3"/>',
    maint:
      '<circle cx="6" cy="5" r="2.5" fill="none"/><path d="M1.5 14c0-3 2-5 4.5-5s4.5 2 4.5 5M11 3a2 2 0 010 4M12 9c2 .5 3 2.5 3 5"/>',
    subs: '<circle cx="4" cy="4" r="2" fill="none"/><circle cx="12" cy="4" r="2" fill="none"/><circle cx="4" cy="12" r="2" fill="none"/><path d="M4 6v4M6 4h4"/>',
    ai: '<rect x="3" y="3" width="10" height="10" fill="none"/><rect x="6" y="6" width="4" height="4"/><path d="M6 1v2M10 1v2M6 13v2M10 13v2M1 6h2M1 10h2M13 6h2M13 10h2"/>',
    inbox:
      '<path d="M1.5 9l2-6.5h9l2 6.5v4.5h-13z" fill="none"/><path d="M1.5 9h4l1 2h3l1-2h4" fill="none"/>',
    audit: '<path d="M3 1.5h7l3 3v10H3z" fill="none"/><path d="M5.5 7h5M5.5 10h5"/>',
    timing:
      '<rect x="5" y="1" width="6" height="14" rx="1.5" fill="none"/><circle cx="8" cy="4.5" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="8" cy="11.5" r="1.3"/>',
  };
  const icon = (k) =>
    `<svg viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.4" fill="currentColor" aria-hidden="true">${ICONS[k]}</svg>`;
  GW.shell = function ({ active, title, crumb }) {
    const openAlerts = NET.alerts.length;
    const item = (k, label, href, extra = '') =>
      `<a class="navitem${active === k ? ' on' : ''}" href="${href}" ${active === k ? 'aria-current="page"' : ''}>${icon(k)}${label}${extra}</a>`;
    document.getElementById('side').innerHTML = `
      <div class="brand"><span class="dots"><i></i><i></i><i></i></span>GREENWAVE</div>
      <nav aria-label="Console">
        <div class="navgroup"><span class="lbl">Operations</span>
          ${item('dashboard', 'Dashboard', 'dashboard.html')}
          ${item('inbox', 'Agent inbox', 'inbox.html', '<span class="badge">7</span>')}
          ${item('map', 'Network map', 'network-map.html')}
          ${item('timing', 'Timing plans', 'timing-editor.html')}
          ${item('analytics', 'Analytics', 'analytics.html')}
          ${item('experiments', 'Experiments', 'experiments.html')}
          ${item('history', 'History', 'history.html')}
        </div>
        <div class="navgroup"><span class="lbl">Administration</span>
          ${item('maint', 'Maintainers', '#')}${item('subs', 'Subsystems', '#')}${item('ai', 'AI control', 'ai-control.html')}${item('audit', 'Audit log', '#')}
        </div>
      </nav>
      <div class="me"><span class="av">A</span><div><div style="font-weight:600">Head administrator</div><div class="faint" style="font-size:11px">admin · all junctions</div></div></div>`;
    document.getElementById('statusbar').innerHTML = `
      <div><div class="crumb">${crumb}</div><h1>${title}</h1></div>
      <span class="live"><i></i>Live</span>
      <span class="clock" id="clock" title="Rajshahi time (UTC+6)"></span>
      <span class="demo-tag" title="Live values on this page are simulated for the design demo">Demo data</span>
      <span class="sp"></span>
      <div class="search" role="search"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="5"/><path d="M11 11l4 4"/></svg>Jump to junction…<kbd>/</kbd></div>
      <button class="iconbtn" id="themeBtn" type="button" aria-label="Toggle theme">
        <svg class="sun" viewBox="0 0 16 16" fill="currentColor"><rect x="5" y="5" width="6" height="6"/><rect x="7" y="0" width="2" height="3"/><rect x="7" y="13" width="2" height="3"/><rect x="0" y="7" width="3" height="2"/><rect x="13" y="7" width="3" height="2"/></svg>
        <svg class="moon" viewBox="0 0 16 16" fill="currentColor"><rect x="5" y="1" width="5" height="2"/><rect x="3" y="3" width="4" height="2"/><rect x="2" y="5" width="4" height="6"/><rect x="3" y="11" width="4" height="2"/><rect x="5" y="13" width="7" height="2"/><rect x="7" y="11" width="7" height="2"/></svg>
      </button>`;
    document.getElementById('themeBtn').onclick = GW.toggleTheme;
    // The AI orb floats on every console page (orb.js builds it; see orb.css).
    GW.page = { active, title };
    if (!document.getElementById('orb-css')) {
      const l = document.createElement('link');
      l.id = 'orb-css';
      l.rel = 'stylesheet';
      l.href = 'orb.css';
      document.head.appendChild(l);
    }
    if (!document.getElementById('orb-js')) {
      const sc = document.createElement('script');
      sc.id = 'orb-js';
      sc.src = 'orb.js';
      document.body.appendChild(sc);
    }
    const clock = document.getElementById('clock');
    const tick = () =>
      (clock.textContent =
        new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Dhaka' }) + ' Rajshahi');
    tick();
    setInterval(tick, 1000);
  };

  /* ---------------- demo simulator ---------------- */
  function rng(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const r = rng(20261209);
  const MODES = [
    'adaptive',
    'adaptive',
    'adaptive',
    'ai',
    'adaptive',
    'ai',
    'fixed',
    'adaptive',
    'ai',
    'adaptive',
    'adaptive',
  ];
  const deviceOf = Object.fromEntries(NET.devices.map((d) => [d.code, d]));
  // match the states seen in the live console screenshot (T08 offline, T19 degraded)
  if (deviceOf.T08) deviceOf.T08.comms = 'offline';
  if (deviceOf.T19) deviceOf.T19.comms = 'degraded';
  GW.junctions = NET.junctions.map((j, i) => {
    const phases =
      j.legs === 4
        ? [
            [0, 2],
            [1, 3],
          ]
        : j.legs === 3
          ? [[0], [1], [2]]
          : j.angles.map((_, k) => [k]);
    const heavy = r() < 0.5;
    return {
      ...j,
      mode: j.code === 'T07' ? 'manual' : MODES[i % MODES.length],
      phases,
      phase: Math.floor(r() * phases.length),
      interval: 'G',
      t: r() * 8,
      rate: j.angles.map(() => (heavy ? 0.13 : 0.05) + r() * 0.1), // vehicles per second per approach
      queue: j.angles.map(() => Math.floor(r() * (heavy ? 14 : 7))),
      device: deviceOf[j.code],
      alerts: NET.alerts.filter((a) => a.code === j.code),
    };
  });
  GW.byCode = Object.fromEntries(GW.junctions.map((j) => [j.code, j]));
  GW.offline = (j) => j.device && j.device.comms === 'offline';
  GW.level = (q) => (q > 12 ? 'jam' : q > 6 ? 'busy' : 'free'); // same thresholds as NetworkMap.tsx
  GW.color = (q) => ({ jam: '#e2588f', busy: '#f2c14b', free: '#3fcfb6' })[GW.level(q)];
  GW.total = (j) => j.queue.reduce((a, b) => a + b, 0);
  GW.greenFor = (j) => {
    if (j.mode === 'fixed') return 20;
    const tot = GW.total(j),
      avg = tot / j.phases.length || 1;
    const q = j.phases[j.phase].reduce((a, l) => a + j.queue[l], 0);
    return Math.max(5, Math.min(60, tot ? 20 * (q / avg) : 20));
  };
  GW.history = { queue: [], wait: [] };
  function step(dt) {
    for (const j of GW.junctions) {
      j.t += dt;
      j.queue = j.queue.map((q, l) => Math.min(40, q + (r() < j.rate[l] * dt ? 1 : 0))); // 40 = spillback cap
      if (j.interval === 'G')
        for (const l of j.phases[j.phase]) if (j.queue[l] > 0 && r() < 0.55 * dt) j.queue[l]--;
      if (j.mode === 'manual') continue; // operator holds the current phase
      if (j.interval === 'G') {
        const served = j.phases[j.phase].every((l) => j.queue[l] === 0);
        if (j.t >= GW.greenFor(j) || (j.mode !== 'fixed' && j.t > 5 && served)) {
          j.interval = 'Y';
          j.t = 0;
        }
      } else if (j.interval === 'Y' && j.t >= 3) {
        j.interval = 'R';
        j.t = 0;
      } else if (j.interval === 'R' && j.t >= 2) {
        if (j.mode === 'fixed') j.phase = (j.phase + 1) % j.phases.length;
        else {
          // longest queue next
          let best = (j.phase + 1) % j.phases.length,
            bq = -1;
          j.phases.forEach((p, k) => {
            if (k === j.phase) return;
            const q = p.reduce((a, l) => a + j.queue[l], 0);
            if (q > bq) {
              bq = q;
              best = k;
            }
          });
          j.phase = best;
        }
        j.interval = 'G';
        j.t = 0;
      }
    }
  }
  function sample() {
    const live = GW.junctions.filter((j) => !GW.offline(j));
    const q = live.reduce((a, j) => a + GW.total(j), 0);
    GW.history.queue.push(q);
    GW.history.wait.push(6 + (q / live.length) * 0.9 + r() * 1.2); // demo proxy, not a measurement
    if (GW.history.queue.length > 60) {
      GW.history.queue.shift();
      GW.history.wait.shift();
    }
  }
  for (let k = 0; k < 120; k++) {
    for (let s = 0; s < 10; s++) step(1);
    if (k >= 60) sample();
  }
  const subs = [];
  GW.onTick = (fn) => subs.push(fn);
  setInterval(() => {
    step(1);
    subs.forEach((f) => f());
  }, 1000);
  setInterval(sample, 30000);

  // Replace markup only when it changed, so rows under the pointer are not rebuilt every tick.
  GW.html = (el, str) => {
    if (el.__html !== str) {
      el.innerHTML = str;
      el.__html = str;
    }
  };
  GW.ago = (iso) => {
    const m = Math.max(1, Math.round((Date.now() - new Date(iso)) / 60000));
    return m < 60 ? m + 'm' : Math.round(m / 60) + 'h';
  };
  GW.qbar = (q, n = 10) =>
    `<span class="qbar ${GW.level(q)}">${Array.from({ length: n }, (_, k) => `<i class="${k < Math.min(n, Math.ceil(q / 2)) ? 'f' : ''}"></i>`).join('')}</span>`;
  GW.spark = (canvas, data, color) => {
    const dpr = devicePixelRatio || 1,
      w = canvas.clientWidth,
      h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const min = Math.min(...data),
      max = Math.max(...data),
      span = max - min || 1;
    // stepped (pixel) sparkline
    g.fillStyle = color;
    const bw = w / data.length;
    data.forEach((v, i) => {
      const y = h - 2 - ((v - min) / span) * (h - 4);
      g.fillRect(i * bw, y, Math.ceil(bw), 2);
    });
  };

  /* ---------------- network map ---------------- */
  const STYLE = {
    dark: 'https://tiles.openfreemap.org/styles/dark',
    light: 'https://tiles.openfreemap.org/styles/positron',
  };
  function lenM(a, b) {
    const dy = (a[1] - b[1]) * 111320,
      dx = (a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180);
    return Math.hypot(dx, dy);
  }
  // split a link at its midpoint so each half can show the queue on the approach it feeds
  function halves(pts) {
    const segs = pts.slice(1).map((p, i) => lenM(pts[i], p)),
      total = segs.reduce((a, b) => a + b, 0);
    let acc = 0;
    for (let i = 0; i < segs.length; i++) {
      if (acc + segs[i] >= total / 2) {
        const f = (total / 2 - acc) / segs[i],
          a = pts[i],
          b = pts[i + 1];
        const mid = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        return [
          [...pts.slice(0, i + 1), mid],
          [mid, ...pts.slice(i + 1)],
        ];
      }
      acc += segs[i];
    }
    return [pts, pts];
  }
  function roadFeatures() {
    const f = [];
    const add = (j, leg, coords) => {
      const off = GW.offline(j),
        q = j.queue[leg];
      f.push({
        type: 'Feature',
        properties: { c: off ? '#8a93c9' : GW.color(q), q, code: j.code, off: off ? 1 : 0 },
        geometry: { type: 'LineString', coordinates: coords },
      });
    };
    for (const l of NET.links) {
      const [h1, h2] = halves(l.pts);
      add(GW.byCode[l.a], l.la, h1);
      add(GW.byCode[l.b], l.lb, h2);
    }
    for (const s of NET.stubs) add(GW.byCode[s.a], s.la, s.pts);
    return { type: 'FeatureCollection', features: f };
  }
  GW.bounds = () => {
    const xs = GW.junctions.map((j) => j.lng),
      ys = GW.junctions.map((j) => j.lat);
    return [
      [Math.min(...xs), Math.min(...ys)],
      [Math.max(...xs), Math.max(...ys)],
    ];
  };

  GW.networkMap = function (el, { interactive = true, padding = 70, onSelect } = {}) {
    const m = new maplibregl.Map({
      container: el,
      style: STYLE[GW.theme()],
      bounds: GW.bounds(),
      fitBoundsOptions: { padding },
      attributionControl: { compact: true },
      cooperativeGestures: !interactive,
      dragRotate: false,
      pitchWithRotate: false,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    const api = { map: m, markers: {}, selected: null };
    let dash = 0;
    function addLayers() {
      if (m.getSource('roads')) return;
      m.addSource('roads', { type: 'geojson', data: roadFeatures() });
      const dark = GW.theme() === 'dark';
      // casing keeps the colour legible on both basemaps
      m.addLayer({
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
      m.addLayer({
        id: 'roads',
        type: 'line',
        source: 'roads',
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          'line-color': ['get', 'c'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3, 16, 6, 18, 11],
        },
      });
      // moving dashes = traffic flowing (skipped for offline approaches)
      m.addLayer({
        id: 'roads-flow',
        type: 'line',
        source: 'roads',
        filter: ['==', ['get', 'off'], 0],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': dark ? '#0a0f30' : '#ffffff',
          'line-opacity': 0.55,
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1, 16, 2, 18, 3],
          'line-dasharray': [0, 4, 3],
        },
      });
    }
    m.on('style.load', addLayers);
    // flow animation: step the dash pattern (MapLibre has no dash offset)
    const DASH = [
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
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      setInterval(() => {
        if (m.getLayer('roads-flow')) {
          dash = (dash + 1) % DASH.length;
          m.setPaintProperty('roads-flow', 'line-dasharray', DASH[dash]);
        }
      }, 90);

    for (const j of GW.junctions) {
      const node = document.createElement('div');
      node.className = 'jm';
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      node.innerHTML = `<span class="b"><i></i></span><span class="c">${j.code}</span>`;
      node.addEventListener('click', (e) => {
        e.stopPropagation();
        api.select(j.code);
      });
      node.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') api.select(j.code);
      });
      api.markers[j.code] = {
        node,
        marker: new maplibregl.Marker({ element: node, anchor: 'top', offset: [0, -11] })
          .setLngLat([j.lng, j.lat])
          .addTo(m),
      };
    }
    api.select = (code, fly = false) => {
      api.selected = code;
      Object.entries(api.markers).forEach(([c, x]) => x.node.classList.toggle('sel', c === code));
      if (code && fly) {
        const j = GW.byCode[code];
        m.easeTo({ center: [j.lng, j.lat], zoom: Math.max(m.getZoom(), 16), duration: 600 });
      }
      onSelect && onSelect(code);
    };
    api.filter = (fn) =>
      Object.entries(api.markers).forEach(([c, x]) =>
        x.node.classList.toggle('dim', !fn(GW.byCode[c]))
      );
    api.refresh = () => {
      const src = m.getSource('roads');
      if (src) src.setData(roadFeatures());
      for (const j of GW.junctions) {
        const x = api.markers[j.code],
          lamp = x.node.querySelector('i');
        lamp.className = GW.offline(j) ? 'OFF' : j.interval;
        x.node.classList.toggle(
          'alert',
          j.alerts.some((a) => a.sev === 'critical')
        );
        x.node.title = `${j.code} ${j.name} · ${GW.offline(j) ? 'offline' : GW.total(j) + ' queued'}`;
        x.node.setAttribute('aria-label', x.node.title);
      }
    };
    m.on('click', () => api.select(null));
    GW.onTick(api.refresh);
    GW.onTheme((mode) => m.setStyle(STYLE[mode]));
    m.on('load', api.refresh);
    return api;
  };
})();
