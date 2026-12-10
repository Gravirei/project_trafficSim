/* GREENWAVE AI orb: a floating assistant on every console page.
   Demo only: answers are scripted. In the app they come from the backend agent,
   which reads live data through read-only tools and sends any change it wants to
   make to the Agent inbox for approval. */
(function () {
  const page = (window.GW && GW.page) || { active: 'dashboard', title: 'Console' };
  const KEY = 'gw-orb';
  const st = JSON.parse(sessionStorage.getItem(KEY) || '{"open":false,"msgs":[],"nudged":false}');
  const save = () => sessionStorage.setItem(KEY, JSON.stringify(st));

  // ---------- what it can say (scripted for the demo) ----------
  const A = {
    'What needs my attention?': {
      used: ['inbox.pending()', 'alerts.open()', 'junctions.worst(5)'],
      html: `Three things, most urgent first:<ul>
        <li><b>T14 Jalaluddin Ahmad Road</b> is in fixed mode and waits are <span class="num">67 s</span> (adaptive: <span class="num">18 s</span>). I've proposed switching it back.</li>
        <li><b>Hardware alerts are flapping</b> on all 28 junctions — not real faults. A rule change is waiting for you.</li>
        <li><b>T01 Greater Road</b> has the longest queues (P95 <span class="num">26</span>).</li></ul>`,
      acts: [
        ['Open inbox', 'inbox.html'],
        ['Show T14', 'junction.html'],
      ],
    },
    'Why is T14 slow?': {
      used: ['junction.state(T14)', 'history(T14, 30 min)', 'alerts(T14)'],
      html: `T14 was switched to <b>fixed-time</b> at <span class="num">15:04</span>. Fixed splits give every approach the same green, so the E approach (<span class="num">12</span> queued) waits while empty approaches get green. I tested switching back in the simulator: <b>−32% average wait</b>.`,
      acts: [
        ['Review the proposal', 'inbox.html#s1'],
        ['See history', 'history.html'],
      ],
    },
    'Summarise the last hour': {
      used: ['analytics(1h)', 'alerts(1h)'],
      html: `Quiet hour. Network average wait <span class="num">17.6 s</span>, <span class="num">24,858</span> veh/h served, no queue overflow. <span class="num">412</span> alerts, of which <span class="num">398</span> were flapping hardware alerts that cleared on their own.`,
      acts: [['Open analytics', 'analytics.html']],
    },
    'Which roads are congested?': {
      used: ['network.links()', 'junctions.queues()'],
      html: `Only two stretches are amber right now: <b>Greater Road</b> between T01 and T15, and <b>Natore Road</b> into T18. Everything else is flowing.`,
      acts: [['Plan a green wave on Greater Road', 'inbox.html#s3']],
    },
    'Explain this trend': {
      used: ['analytics.series(24h)', 'events(24h)'],
      html: `The big hump from <span class="num">02:00</span> to <span class="num">13:15</span> is the old controller's gridlock: longest-queue-first starved the turning phases. It ends exactly at the release of adaptive cyclic control, and wait has stayed near <span class="num">18 s</span> since. The small ticks are backend restarts.`,
    },
    'Which junction got worse today?': {
      used: ['analytics.byJunction(24h vs 24h)'],
      html: `Only <b>T14</b>, and only since 15:04 when it went to fixed mode. Every other junction improved after the controller release.`,
      acts: [['Show T14', 'junction.html']],
    },
    'What happened at 15:04?': {
      used: ['audit(15:00–15:10)', 'history(T14)'],
      html: `At <span class="num">15:04</span> someone switched <b>T14</b> to fixed mode from the junction desk. Long-wait alerts started 5 minutes later. The audit log has the user; there is no note explaining why.`,
      acts: [['Open audit log', '#']],
    },
    'Design an experiment for T01 evening peak': {
      used: ['analytics.demand(T01, 17–20h)', 'experiments.list()'],
      html: `Draft: <b>T01, 30 min, seed 7201</b>, demand E <span class="num">45</span> · S <span class="num">15</span> · W <span class="num">40</span> · N <span class="num">12</span> (the observed evening peak), modes fixed vs actuated. Expected load <span class="num">86%</span> of capacity — near the limit, so the difference between modes should be clear.`,
      acts: [['Open in Experiments', 'experiments.html']],
    },
    'Is the AI helping?': {
      used: ['ai.performance(7d)'],
      html: `Slightly. AI-mode junctions have a median wait <span class="num">16.1 s</span> vs <span class="num">19.3 s</span> for matched adaptive ones (−17%), at <span class="num">$1.37</span> today. 96 of its proposals were rejected by the safety limits, all at T01.`,
      acts: [['AI control', 'ai-control.html']],
    },
    'Triage my inbox': {
      used: ['inbox.list()'],
      html: `7 items need you. I'd do them in this order:<ul><li>Approve: <b>T14 back to adaptive</b> (tested, low risk).</li><li>Approve: <b>debounce hardware alerts</b> (removes ~96% of noise).</li><li>Review carefully: <b>Greater Road green wave</b> (touches 3 junctions).</li></ul>I can't approve anything myself.`,
      acts: [['Open inbox', 'inbox.html']],
    },
  };
  const CHIPS = {
    dashboard: ['What needs my attention?', 'Why is T14 slow?', 'Summarise the last hour'],
    inbox: ['Triage my inbox', 'Why is T14 slow?', 'What needs my attention?'],
    map: ['Which roads are congested?', 'Why is T14 slow?', 'What needs my attention?'],
    analytics: ['Explain this trend', 'Which junction got worse today?', 'Summarise the last hour'],
    history: ['What happened at 15:04?', 'Why is T14 slow?'],
    experiments: ['Design an experiment for T01 evening peak', 'Is the AI helping?'],
    ai: ['Is the AI helping?', 'What needs my attention?'],
  };
  const chips = CHIPS[page.active] || CHIPS.dashboard;

  // ---------- bot engine ----------
  // Every .gwbot on the page (the floating button, the panel header, the hello
  // screen, the AI control hero) is filled with the same face and animated by
  // one requestAnimationFrame loop: eyes follow the cursor, the body turns
  // toward it, it blinks, and it looks around on its own when the mouse rests.
  const FACE =
    '<span class="bd"></span><span class="fc"><i class="ey l"></i><i class="ey r"></i></span><span class="dt"><i></i><i></i><i></i></span>';
  const EXPR = ['happy', 'surprised', 'think', 'alert'];
  const BOT = (window.GWBot = (function () {
    let mx = innerWidth / 2,
      my = innerHeight / 2,
      moved = 0,
      wander = null,
      held = null,
      flashT = 0,
      flashE = null;
    addEventListener(
      'pointermove',
      (e) => {
        mx = e.clientX;
        my = e.clientY;
        moved = performance.now();
        wander = null;
      },
      { passive: true }
    );
    document.addEventListener('pointerleave', () => (moved = 0));
    const apply = () => {
      const e = held || (performance.now() < flashT ? flashE : null);
      document
        .querySelectorAll('.gwbot')
        .forEach((b) => EXPR.forEach((x) => b.classList.toggle(x, x === e)));
    };
    function frame(now) {
      const idle = now - moved > 4500;
      if (idle && (!wander || now > wander.until))
        wander = {
          x: Math.random() * innerWidth,
          y: Math.random() * innerHeight * 0.8,
          until: now + 1200 + Math.random() * 1800,
        };
      document.querySelectorAll('.gwbot').forEach((b) => {
        if (!b._s) {
          b.innerHTML = FACE;
          b._s = { ex: 0, ey: 0, rx: 0, ry: 0 };
          apply();
        }
        const r = b.getBoundingClientRect();
        if (!r.width) return;
        const sz = r.width,
          cx = r.left + sz / 2,
          cy = r.top + sz / 2;
        const tx = idle ? wander.x : mx,
          ty = idle ? wander.y : my;
        const dx = tx - cx,
          dy = ty - cy,
          d = Math.hypot(dx, dy) || 1,
          k = Math.min(1, d / 260);
        const ux = (dx / d) * k,
          uy = (dy / d) * k,
          s = b._s,
          f = idle ? 0.06 : 0.16;
        s.ex += (ux * sz * 0.13 - s.ex) * f;
        s.ey += (uy * sz * 0.1 - s.ey) * f;
        s.ry += (ux * 24 - s.ry) * f;
        s.rx += (-uy * 18 - s.rx) * f;
        b.style.setProperty('--ex', s.ex.toFixed(2) + 'px');
        b.style.setProperty('--ey', s.ey.toFixed(2) + 'px');
        b.style.setProperty('--ry', s.ry.toFixed(2) + 'deg');
        b.style.setProperty('--rx', s.rx.toFixed(2) + 'deg');
      });
      if (flashE && now > flashT) {
        flashE = null;
        apply();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    (function blink() {
      setTimeout(
        () => {
          if (!held) {
            const bs = document.querySelectorAll('.gwbot'),
              twice = Math.random() < 0.2;
            bs.forEach((b) => b.classList.add('blink'));
            setTimeout(() => bs.forEach((b) => b.classList.remove('blink')), 130);
            if (twice)
              setTimeout(() => {
                bs.forEach((b) => b.classList.add('blink'));
                setTimeout(() => bs.forEach((b) => b.classList.remove('blink')), 120);
              }, 260);
          }
          blink();
        },
        2200 + Math.random() * 3600
      );
    })();
    return {
      hold(e) {
        held = e;
        apply();
      },
      flash(e, ms) {
        if (held) return;
        flashE = e;
        flashT = performance.now() + ms;
        apply();
      },
      sleep(on) {
        document.querySelectorAll('.gwbot').forEach((b) => b.classList.toggle('sleep', on));
      },
    };
  })());

  // ---------- DOM ----------
  const orb = document.createElement('button');
  orb.className = 'orb';
  orb.type = 'button';
  orb.setAttribute('aria-label', 'Open GREENWAVE AI (Ctrl+J)');
  orb.title = 'GREENWAVE AI  ·  Ctrl+J';
  orb.innerHTML = '<span class="gwbot"></span><span class="orb-badge" id="orbBadge">3</span>';
  const panel = document.createElement('section');
  panel.className = 'orb-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'GREENWAVE AI');
  panel.innerHTML = `
    <div class="orb-head"><span class="gwbot" id="orbMini" style="--sz:26px"></span><span class="t">Greenwave AI</span><span class="ctx">on: ${page.title}</span><span class="sp"></span>
      <button type="button" id="orbNew" title="New conversation" aria-label="New conversation"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3v10M3 8h10"/></svg></button>
      <button type="button" id="orbWide" title="Expand" aria-label="Expand"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 2h4v4M6 14H2v-4M14 2l-5 5M2 14l5-5"/></svg></button>
      <button type="button" id="orbClose" title="Close (Esc)" aria-label="Close"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3l10 10M13 3L3 13"/></svg></button></div>
    <div class="orb-msgs" id="orbMsgs"></div>
    <div class="orb-foot">
      <div class="orb-chips" id="orbChips">${chips.map((c) => `<button type="button">${c}</button>`).join('')}</div>
      <form class="orb-in" id="orbForm"><input id="orbQ" placeholder="Ask, or tell me what to look into…" autocomplete="off" aria-label="Message" />
        <button type="button" id="orbMic" title="Speak" aria-label="Speak"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5.5" y="1.5" width="5" height="8" rx="2.5"/><path d="M3 8a5 5 0 0010 0M8 13v2"/></svg></button>
        <button class="send" title="Send" aria-label="Send"><svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor"><path d="M2 2l12 6-12 6 2-6z"/></svg></button></form>
      <div class="orb-hint"><span>Proposes changes to the inbox · never applies them</span><span><kbd>Ctrl</kbd> <kbd>J</kbd></span></div>
    </div>`;
  document.body.append(panel, orb);
  const $ = (id) => document.getElementById(id),
    msgs = $('orbMsgs');

  function hello() {
    return `<div class="orb-hello"><span class="gwbot" style="--sz:74px"></span><h3>Good afternoon.</h3><p>I watch all 28 junctions, their alerts and experiments. Ask me anything about the system, or pick a question below.</p></div>`;
  }
  function render() {
    msgs.innerHTML = st.msgs.length ? st.msgs.join('') : hello();
    msgs.scrollTop = 1e9;
  }
  function setOpen(v) {
    st.open = v;
    panel.hidden = !v;
    orb.classList.toggle('open', v);
    save();
    if (v) {
      render();
      setTimeout(() => $('orbQ').focus(), 50);
      hideNudge();
      $('orbBadge').hidden = true;
    }
  }
  function ask(q) {
    const safe = q.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
    st.msgs.push(`<div class="om me">${safe}</div>`);
    render();
    const r = A[q] || {
      used: ['network.summary()'],
      html: `In the real system I'd answer this from live data. In this demo I have scripted answers for the suggested questions.`,
    };
    const think = document.createElement('div');
    think.className = 'om ai';
    think.innerHTML = `<div class="used">${r.used.map((u) => `<span>${u}</span>`).join('')}</div><div class="dots"><span></span><span></span><span></span></div>`;
    msgs.appendChild(think);
    msgs.scrollTop = 1e9;
    BOT.hold('think');
    setTimeout(() => {
      BOT.hold(null);
      BOT.flash('happy', 1400);
      st.msgs.push(
        `<div class="om ai"><div class="used">${r.used.map((u) => `<span>${u}</span>`).join('')}</div><div class="txt">${r.html}</div>${r.acts ? `<div class="acts">${r.acts.map(([l, h], i) => `<a href="${h}" class="${i ? 'ghost' : ''}">${l}</a>`).join('')}</div>` : ''}</div>`
      );
      save();
      render();
    }, 1100);
  }

  orb.onclick = () => {
    orb.classList.remove('hop');
    void orb.offsetWidth;
    orb.classList.add('hop');
    setOpen(panel.hidden);
  };
  orb.addEventListener(
    'animationend',
    (e) => e.animationName === 'gwbot-jump' && orb.classList.remove('hop')
  );
  orb.onmouseenter = () => BOT.flash('happy', 900);
  $('orbClose').onclick = () => setOpen(false);
  $('orbWide').onclick = () => panel.classList.toggle('wide');
  $('orbNew').onclick = () => {
    st.msgs = [];
    save();
    render();
  };
  $('orbChips')
    .querySelectorAll('button')
    .forEach((b) => (b.onclick = () => ask(b.textContent)));
  $('orbForm').onsubmit = (e) => {
    e.preventDefault();
    const v = $('orbQ').value.trim();
    if (v) {
      ask(v);
      $('orbQ').value = '';
    }
  };
  $('orbMic').onclick = () => {
    const m = $('orbMic');
    if (m.classList.contains('rec')) return;
    m.classList.add('rec');
    BOT.hold('surprised');
    $('orbQ').placeholder = 'Listening…';
    setTimeout(() => {
      m.classList.remove('rec');
      BOT.hold(null);
      $('orbQ').placeholder = 'Ask, or tell me what to look into…';
      ask(chips[0]);
    }, 1700);
  };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      setOpen(panel.hidden);
    } else if (e.key === 'Escape' && !panel.hidden) setOpen(false);
  });

  // proactive nudge, once per session, not on the inbox itself
  let nudge;
  function hideNudge() {
    if (nudge) {
      nudge.remove();
      nudge = null;
    }
    st.nudged = true;
    save();
  }
  if (!st.nudged && !st.open && page.active !== 'inbox') {
    setTimeout(() => {
      if (!panel.hidden || st.nudged) return;
      nudge = document.createElement('div');
      nudge.className = 'orb-nudge';
      nudge.setAttribute('role', 'status');
      nudge.innerHTML = `<span><b>T14 needs a decision.</b> It's in fixed mode and waits have tripled.</span><button class="x" aria-label="Dismiss">×</button><a href="inbox.html#s1">Review in inbox →</a>`;
      document.body.appendChild(nudge);
      BOT.flash('alert', 2600);
      orb.classList.add('hop');
      nudge.querySelector('.x').onclick = hideNudge;
    }, 2500);
  }
  if (st.open) setOpen(true);
  // other pages can hand the orb a question, e.g. "Ask AI about this" in the inbox
  window.GWOrb = {
    ask: (q) => {
      setOpen(true);
      ask(q);
    },
  };
})();
