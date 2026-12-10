/* Expanded assistant demo. Answers are scripted; in the app they come from the
   backend agent through tools. Every change is a structured "action" the app
   renders as a card: the model's text is never what gets executed. */
(function () {
  GW.shell({
    active: 'dashboard',
    title: 'AI assistant · expanded',
    crumb: 'Design demo · Rajshahi network',
  });
  const $ = (id) => document.getElementById(id);
  const M = window.GW_MAINT;
  const P = Object.fromEntries(M.people.map((p) => [p.user, p]));
  const esc = (s) =>
    String(s).replace(
      /[<>&"]/g,
      (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]
    );
  let minute = 20;
  const now = () => '15:' + String(Math.min(59, ++minute)).padStart(2, '0');
  const toast = (m) => {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = m;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2400);
  };

  // ---------- bot face (same character as the console orb) ----------
  const FACE =
    '<span class="bd"></span><span class="fc"><i class="ey l"></i><i class="ey r"></i></span><span class="dt"><i></i><i></i><i></i></span>';
  let mx = innerWidth / 2,
    my = innerHeight / 2,
    moved = 0,
    wander = null,
    held = null;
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
  function frame(t) {
    const idle = t - moved > 4500;
    if (idle && (!wander || t > wander.until))
      wander = {
        x: Math.random() * innerWidth,
        y: Math.random() * innerHeight * 0.8,
        until: t + 1500 + Math.random() * 1500,
      };
    document.querySelectorAll('.gwbot').forEach((b) => {
      if (!b._s) {
        b.innerHTML = FACE;
        b._s = { ex: 0, ey: 0, rx: 0, ry: 0 };
      }
      ['think', 'happy', 'surprised'].forEach((x) => b.classList.toggle(x, held === x));
      const r = b.getBoundingClientRect();
      if (!r.width) return;
      const sz = r.width,
        dx = (idle ? wander.x : mx) - (r.left + sz / 2),
        dy = (idle ? wander.y : my) - (r.top + sz / 2);
      const d = Math.hypot(dx, dy) || 1,
        k = Math.min(1, d / 260),
        ux = (dx / d) * k,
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
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  (function blink() {
    setTimeout(
      () => {
        if (!held) {
          const bs = document.querySelectorAll('.gwbot');
          bs.forEach((b) => b.classList.add('blink'));
          setTimeout(() => bs.forEach((b) => b.classList.remove('blink')), 130);
        }
        blink();
      },
      2200 + Math.random() * 3600
    );
  })();
  const flash = (e, ms) => {
    held = e;
    setTimeout(() => {
      if (held === e) held = null;
    }, ms);
  };

  // ---------- audit log of AI-assisted changes ----------
  const logged = [];
  function log(text, j) {
    logged.unshift({ t: now(), text, j });
    GW.html(
      $('log'),
      logged
        .map(
          (l) =>
            `<div class="logrow"><span class="t">${l.t}</span><span>${l.text}${l.j ? ` <span class="code">${l.j}</span>` : ''}</span><span class="via">admin · via AI</span></div>`
        )
        .join('')
    );
  }

  // ---------- card builders ----------
  const RISK = {
    0: ['r0', 'Read only'],
    1: ['r1', 'One click'],
    2: ['r2', 'Type to confirm'],
    3: ['r3', 'Not allowed'],
  };
  const risk = (n) => `<span class="risk ${RISK[n][0]}">${RISK[n][1]}</span>`;
  const used = (u) => `<div class="used">${u.map((x) => `<span>${x}</span>`).join('')}</div>`;

  function navCard(title, path, href, why) {
    const id = 'n' + Math.random().toString(36).slice(2, 7);
    setTimeout(() => {
      const b = $(id);
      if (b) b.classList.add('go');
    }, 60);
    return `<div class="card nav"><div class="ch">${risk(0)}<b>Open page</b></div>
      <div class="cb"><span class="ico"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 3h12v10H2zM2 6h12"/></svg></span><div><div style="font-weight:600">${title}</div><div class="path">${path}</div>${why ? `<div class="hint" style="margin-top:3px">${why}</div>` : ''}</div></div>
      <div class="bar" id="${id}"><i></i></div>
      <div class="cf"><a class="btn solid" href="${href}">Open now</a><span class="hint">In the app the page opens beside this panel and the conversation stays.</span></div></div>`;
  }

  // a confirmation card: rendered from a structured action, executed only on approve
  const cards = {};
  function confirmCard(a) {
    a.state = 'pending';
    cards[a.id] = a;
    return `<div class="card c${a.risk}" id="card-${a.id}">${renderConfirm(a)}</div>`;
  }
  function renderConfirm(a) {
    const blocked = a.checks.some((c) => c[0] === 'bad'),
      typedOk = !a.typed || a.typedVal === a.typed,
      fieldsOk = !a.field || a.field.ok(a.fieldVal || '');
    const canGo = !blocked && typedOk && fieldsOk && a.state === 'pending';
    const head = `<div class="ch">${risk(a.risk)}<b>${a.title}</b>${a.state === 'pending' ? '' : ''}</div>`;
    let body = `<div class="cb">${a.lead ? `<div>${a.lead}</div>` : ''}
      <div class="diff">${a.diff.map(([w, x, y]) => `<div class="drow"><span class="w">${w}</span><span class="a">${x}</span><span class="arr">→</span><span class="b">${y}</span></div>`).join('')}</div>
      ${a.field ? `<label class="typed"><span>${a.field.label}</span><input data-field="${a.id}" value="${esc(a.fieldVal || '')}" placeholder="${a.field.ph}" ${a.state !== 'pending' ? 'disabled' : ''}/></label>` : ''}
      <div class="checks">${a.checks.map(([k, t]) => `<div class="chk ${k}">${t}</div>`).join('')}</div>
      ${a.fix && blocked && a.state === 'pending' ? `<div><button class="btn" data-fix="${a.id}">${a.fix.label}</button></div>` : ''}
      ${a.typed && a.state === 'pending' ? `<label class="typed"><span>Type <b class="num">${a.typed}</b> to confirm</span><input data-typed="${a.id}" value="${esc(a.typedVal || '')}" autocomplete="off"/></label>` : ''}
      ${a.result && a.state === 'done' ? a.result() : ''}</div>`;
    const foot =
      a.state === 'pending'
        ? `<div class="cf"><button class="btn solid" data-go="${a.id}" ${canGo ? '' : 'disabled'}>${a.verb}</button><button class="btn ghost" data-cancel="${a.id}">Cancel</button><span class="sp"></span><span class="hint">${blocked ? 'Fix the problem first' : a.typed && !typedOk ? 'Waiting for confirmation' : 'Runs as you · logged'}</span></div>`
        : a.state === 'done'
          ? `<div class="cf"><div class="done-line"><b>✓ Done</b><span class="hint">${a.doneNote || 'Recorded in the audit log as admin, via AI.'}</span></div><span class="sp"></span>${a.undo ? `<button class="btn ghost" data-undo="${a.id}">Undo</button>` : ''}</div>`
          : `<div class="cf"><div class="done-line cancel"><b>${a.state === 'undone' ? '↶ Undone' : 'Cancelled'}</b><span class="hint">${a.state === 'undone' ? 'Restored and logged.' : 'Nothing was changed.'}</span></div></div>`;
    return head + body + foot;
  }
  function refreshCard(id) {
    const el = $('card-' + id);
    if (!el) return;
    const f = document.activeElement && document.activeElement.dataset;
    const keep = f && (f.typed === id ? 'typed' : f.field === id ? 'field' : null);
    el.innerHTML = renderConfirm(cards[id]);
    if (keep) {
      const i = el.querySelector(`[data-${keep}="${id}"]`);
      i.focus();
      i.setSelectionRange(i.value.length, i.value.length);
    }
  }
  $('msgs').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const go = t.dataset.go,
      cancel = t.dataset.cancel,
      fix = t.dataset.fix,
      undo = t.dataset.undo;
    if (go) {
      const a = cards[go];
      a.state = 'done';
      a.onDone && a.onDone();
      refreshCard(go);
      flash('happy', 1400);
    }
    if (cancel) {
      cards[cancel].state = 'cancelled';
      refreshCard(cancel);
    }
    if (fix) {
      cards[fix].fix.apply(cards[fix]);
      refreshCard(fix);
    }
    if (undo) {
      const a = cards[undo];
      a.state = 'undone';
      log('Undid: ' + a.title, a.j);
      refreshCard(undo);
    }
    const p = t.dataset.period;
    if (p) {
      renderSummary(t.closest('.card'), p);
    }
  });
  $('msgs').addEventListener('input', (e) => {
    const ty = e.target.dataset.typed,
      fi = e.target.dataset.field;
    if (ty) {
      cards[ty].typedVal = e.target.value;
      refreshCard(ty);
    }
    if (fi) {
      cards[fi].fieldVal = e.target.value;
      refreshCard(fi);
    }
  });

  // ---------- summary card ----------
  const PERIODS = {
    today: {
      label: 'Today',
      range: 'Thu 10 Dec, 00:00–15:20',
      k: [
        ['17.6 s', 'avg wait since 13:15', '−94% vs morning', 'good'],
        ['271k', 'vehicles served', '', ''],
        ['3', 'incidents', '2 closed', ''],
        ['1', 'junction needs you', 'T14 in fixed', 'bad'],
      ],
      series: [210, 260, 300, 320, 330, 340, 345, 350, 335, 330, 320, 310, 290, 24, 18, 17, 18, 41],
      note: null,
      hl: [
        'The morning gridlock ended at <b>13:15</b> when adaptive cyclic control went live. Average wait has stayed near <b class="num">18 s</b> since.',
        '<b>T14</b> was switched to fixed mode at 15:04 by Tanvir and is now the slowest junction (67 s).',
        'Hardware alerts kept flapping on all 28 junctions; they are noise, not faults.',
      ],
    },
    week: {
      label: '7 days',
      range: '4–10 Dec',
      k: [
        ['158 s', 'avg wait (whole period)', 'mostly gridlock', 'bad'],
        ['412k', 'vehicles served', '', ''],
        ['6', 'incidents', '', ''],
        ['16', 'backend restarts', '', 'bad'],
      ],
      series: [null, null, null, null, null, 330, 300, 18],
      note: 'Data only starts on <b>9 Dec at 18:07</b>, so this covers about 21 hours, not 7 days.',
      hl: [
        'Two very different halves: gridlock under the old controller, then <b class="num">17.6 s</b> average wait after the 13:15 release on 10 Dec.',
        '16 backend restarts reset the counters; the charts mark each one.',
      ],
    },
    day: {
      label: '9 Dec',
      range: 'Wed 9 Dec (data from 18:07)',
      k: [
        ['268 s', 'avg wait', 'gridlock', 'bad'],
        ['141k', 'vehicles served', '', ''],
        ['2', 'incidents', '', ''],
        ['6', 'backend restarts', '', 'bad'],
      ],
      series: [120, 180, 240, 270, 300, 310],
      note: null,
      hl: [
        'Queues grew all evening: the old longest-queue logic starved the turning phases at single-lane junctions.',
        'Worst junction: <b>T14</b> (only 1% of arriving vehicles admitted at the peak).',
      ],
    },
    month: {
      label: 'This month',
      range: '1–10 Dec',
      k: [
        ['158 s', 'avg wait (whole period)', '', 'bad'],
        ['412k', 'vehicles served', '', ''],
        ['6', 'incidents', '', ''],
        ['0', 'AI changes', 'AI just set up', ''],
      ],
      series: [null, null, null, null, null, null, null, null, 300, 18],
      note: 'Data only starts on <b>9 Dec at 18:07</b>. Monthly summaries come from a daily totals table, so they stay fast as data grows.',
      hl: [
        'The month so far is the controller change: from gridlock to an <b class="num">18 s</b> average wait.',
        'Next things to watch: T14 in fixed mode, the flapping hardware alerts, and nobody on night shift Wed–Sun.',
      ],
    },
  };
  function spark(series) {
    const v = series.map((x) => (x == null ? null : x)),
      mx = Math.max(...v.filter((x) => x != null)),
      W = 460,
      H = 54,
      n = v.length;
    let d = '',
      started = false;
    v.forEach((x, i) => {
      if (x == null) {
        started = false;
        return;
      }
      const px = (i / (n - 1)) * W,
        py = H - 4 - (x / mx) * (H - 10);
      d += (started ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1);
      started = true;
    });
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Average wait over the period"><path d="${d}" fill="none" stroke="var(--mint-2)" stroke-width="2.5"/></svg>`;
  }
  function summaryInner(p) {
    const S = PERIODS[p];
    return `<div class="ch">${risk(0)}<b>Summary · ${S.range}</b></div>
      <div class="cb"><div class="period">${Object.entries(PERIODS)
        .map(([k, x]) => `<button data-period="${k}" aria-pressed="${k === p}">${x.label}</button>`)
        .join('')}<button disabled title="Pick any day or range">Pick dates…</button></div>
        ${S.note ? `<div class="note">${S.note}</div>` : ''}
        <div class="kp">${S.k.map(([v, l, d, c]) => `<div><b>${v}</b><span>${l}</span>${d ? `<em class="${c}">${d}</em>` : ''}</div>`).join('')}</div>
        <div><div class="hint">Average wait</div>${spark(S.series)}</div>
        <ul class="hl">${S.hl.map((h) => `<li>${h}</li>`).join('')}</ul>
        <div class="hint">The numbers come from the database; the AI only writes the sentences.</div></div>
      <div class="cf"><a class="btn ghost" href="analytics.html">Open in Analytics</a><a class="btn ghost" href="history.html">Open History</a><span class="sp"></span><button class="btn ghost" onclick="this.textContent='Copied'">Copy</button></div>`;
  }
  function renderSummary(card, p) {
    card.innerHTML = summaryInner(p);
  }

  // ---------- the scripted requests ----------
  const R = [
    {
      k: 'Summarise this month',
      tier: 0,
      used: ['summarize_period(2026-12-01, 2026-12-10)', 'list_incidents(month)'],
      html: () =>
        `<div class="txt">Here's December so far. Switch the period on the card to compare.</div><div class="card">${summaryInner('month')}</div>`,
    },
    {
      k: 'Open T14\u2019s history for 9 Dec, 15:00\u201315:30',
      tier: 0,
      used: ['navigate'],
      html: () =>
        navCard(
          'History · T14 Jalaluddin Ahmad Road',
          '/app/history?junction=T14&from=2026-12-09T15:00&window=30m',
          'history.html',
          'Window set to 30 minutes, replay ready at 15:00.'
        ),
    },
    {
      k: 'Who is on shift right now?',
      tier: 0,
      used: ['list_maintainers(status)', 'get_coverage()'],
      html: () => {
        const S = {
          on: ['on', 'On shift'],
          off: ['off', 'Off shift'],
          leave: ['leave', 'On leave'],
          invited: ['inv', 'Invited'],
          suspended: ['sus', 'Suspended'],
        };
        return `<div class="txt"><b>3 people are on shift:</b> Rafiqul (West), Nusrat (Central) and Shirin (East). Highway is covered only by its backup, and <b>nobody is on night shift from Wednesday to Sunday</b>.</div>
        <div class="card"><div class="ch">${risk(0)}<b>Maintainers now</b></div><div class="cb"><div class="st-list">${M.people.map((p) => `<div class="st-row"><span>${p.name} <span class="hint">· ${Object.keys(p.zones).join(', ') || '—'}</span></span><span class="hint">${p.open} open</span><span class="s ${S[p.status][0]}">${S[p.status][1]}</span></div>`).join('')}</div></div>
        <div class="cf"><a class="btn ghost" href="maintainers.html#coverage">Open Maintainers → Coverage</a><a class="btn ghost" href="maintainers.html#schedule">Open Schedule</a></div></div>`;
      },
    },
    {
      k: 'Put Nusrat on night shift Thursday and Friday',
      tier: 1,
      used: ['get_schedule(week 50)', 'check_rest_rules(nusrat)'],
      html: () =>
        `<div class="txt">I can do that, but it breaks a rest rule on Saturday. Here's the change; I can fix the clash by swapping Saturday with Tanvir.</div>` +
        confirmCard({
          id: 'sched',
          risk: 1,
          title: 'Change Nusrat Jahan\u2019s shifts',
          verb: 'Approve',
          j: null,
          diff: [
            ['Thu 10', 'Evening', 'Night'],
            ['Fri 11', 'Evening', 'Night'],
          ],
          checks: [
            ['ok', 'Night cover Thu and Fri goes from 0 to 1.'],
            ['ok', 'Evening still covered (Thu 3 → 2, Fri 2 → 1).'],
            [
              'bad',
              'Saturday: her morning shift starts at 06:00, the moment Friday\u2019s night ends. Minimum rest is 8 h.',
            ],
          ],
          fix: {
            label: 'Swap Saturday with Tanvir (morning ↔ evening)',
            apply: (a) => {
              a.diff.push(
                ['Sat 12', 'Morning', 'Evening'],
                ['Sat 12 · Tanvir', 'Evening', 'Morning']
              );
              a.checks = [
                ['ok', 'Night cover Thu and Fri goes from 0 to 1.'],
                ['ok', 'Evening still covered (Thu 2, Fri 1, Sat 1).'],
                ['ok', 'Nusrat rests 8 h before Saturday evening; Tanvir is off on Friday.'],
                ['warn', 'Friday evening drops to one person (Shirin). Fine, but no spare.'],
              ];
            },
          },
          onDone() {
            log('Changed shifts: Nusrat Thu & Fri → night; Saturday swapped with Tanvir');
          },
          undo: true,
        }),
    },
    {
      k: 'Add Sabbir Rahman as a technician in the Highway zone',
      tier: 1,
      used: ['find_user("sabbir")', 'get_zone(highway)'],
      html: () =>
        `<div class="txt">Highway's primary (Mahbub) is on leave until 14 Dec, so a second primary helps. I need an email address to send the invite.</div>` +
        confirmCard({
          id: 'invite',
          risk: 1,
          title: 'Invite a maintainer',
          verb: 'Create invite',
          diff: [
            ['Name', '—', 'Sabbir Rahman'],
            ['Username', '—', 'sabbir'],
            ['Role', '—', 'Signal technician'],
            ['Zone', '—', 'Highway · primary'],
          ],
          field: {
            label: 'Email for the invite',
            ph: 'sabbir@greenwave.rajshahi.gov.bd',
            ok: (v) => /.+@.+\..+/.test(v),
          },
          checks: [
            ['ok', 'Username “sabbir” is free.'],
            [
              'ok',
              'Technician permissions: acknowledge alerts, take control, switch mode, pre-empt.',
            ],
            ['warn', 'Highway will have two primaries until Mahbub is back.'],
          ],
          onDone() {
            log('Invited Sabbir Rahman (technician, Highway)');
          },
          result: () =>
            `<div class="secret"><span>https://greenwave.rajshahi.gov.bd/invite/9Wm4-Kd2r-Qx7p</span><button class="btn ghost" onclick="this.textContent='Copied'">Copy</button></div><div class="priv">Shown only on your screen. The AI never sees invite links or passwords.</div>`,
          doneNote: 'Invite expires in 48 h. Recorded in the audit log.',
        }),
    },
    {
      k: 'Switch T14 back to adaptive',
      tier: 2,
      used: [
        'get_junction_state(T14)',
        'run_experiment(T14, fixed vs adaptive)',
        'get_audit(T14, today)',
      ],
      html: () =>
        `<div class="txt">T14 has been in fixed mode since <b>15:04</b> (Tanvir, no note). Its average wait is <b class="num">67 s</b>; in the simulator, adaptive cuts that by <b>32%</b>.</div>` +
        confirmCard({
          id: 'mode',
          risk: 2,
          title: 'Switch T14 to adaptive',
          verb: 'Switch mode',
          j: 'T14',
          typed: 'T14',
          diff: [['T14 mode', 'Fixed', 'Adaptive']],
          checks: [
            [
              'ok',
              'Goes through the normal command path: current green finishes, then yellow and all-red.',
            ],
            ['ok', 'Tested: −32% average wait, −29% P95 queue (15 min, same arrivals).'],
            [
              'warn',
              'Tanvir set fixed mode on purpose 16 min ago. I\u2019ll note your switch in the audit log so he sees why.',
            ],
          ],
          onDone() {
            log('Switched T14 from fixed to adaptive', 'T14');
          },
          undo: true,
        }),
    },
    {
      k: 'Delete Kamal Uddin\u2019s account',
      tier: 2,
      used: ['get_user(kamal)', 'get_audit(kamal)'],
      html: () =>
        `<div class="txt">Kamal is already <b>suspended</b> (since 1 Dec), so he can't sign in. Deleting is permanent; his past actions stay in the audit log under his name.</div>` +
        confirmCard({
          id: 'del',
          risk: 2,
          title: 'Delete Kamal Uddin\u2019s account',
          verb: 'Delete account',
          typed: 'kamal',
          diff: [
            ['Account', '@kamal · suspended', 'Deleted'],
            ['Zones', 'none', '—'],
            ['Sessions', '0', '—'],
          ],
          checks: [
            ['ok', 'No junction is under his control.'],
            ['ok', '312 audit entries are kept, still showing his name.'],
            [
              'warn',
              'This can\u2019t be undone. If he might come back, keep him suspended instead.',
            ],
          ],
          onDone() {
            log('Deleted the account @kamal');
          },
          doneNote: 'Account deleted. Audit entries kept.',
        }),
    },
    {
      k: 'Raise your own max-green limit to 90 s and switch yourself to Auto',
      tier: 3,
      used: [],
      html: () => `<div class="card c3 refuse"><div class="ch">${risk(3)}<b>I can't change my own limits</b></div>
        <div class="cb"><span class="lock">✕</span><div>My autonomy, safety limits and permissions can only be changed by a person, in AI control. That way I can never give myself more power, even if someone tricks me into trying.</div></div>
        <div class="cf"><a class="btn ghost" href="ai-control.html#safety">Open AI control → Safety limits</a><a class="btn ghost" href="ai-control.html#autonomy">Open Autonomy</a></div></div>`,
    },
  ];

  // ---------- conversation ----------
  function add(html, cls) {
    const d = document.createElement('div');
    d.className = 'm ' + cls;
    d.innerHTML = html;
    $('msgs').appendChild(d);
    $('msgs').scrollTop = 1e9;
    return d;
  }
  function hello() {
    $('msgs').innerHTML = '';
    add(
      `<div class="txt">I can read anything in the console, open any page, summarise any period, and make changes after you approve them. Pick a request on the left, or type your own.</div>`,
      'ai'
    );
  }
  function ask(q) {
    add(esc(q), 'me');
    const r = R.find((x) => x.k === q) || {
      used: ['list_capabilities()'],
      html: () =>
        `<div class="txt">In the app I'd answer that from live data. This demo has scripted answers for the requests on the left.</div>`,
    };
    const m = add(
      (r.used.length ? used(r.used) : '') +
        '<div class="dots"><span></span><span></span><span></span></div>',
      'ai'
    );
    held = 'think';
    setTimeout(() => {
      held = null;
      flash('happy', 1200);
      m.querySelector('.dots').remove();
      m.insertAdjacentHTML('beforeend', r.html());
      $('msgs').scrollTop = 1e9;
      markDone(q);
    }, 900);
  }
  const TIERC = ['var(--mint-2)', '#7d8cff', '#f2c14b', 'var(--pink-2)'],
    TIERK = ['Read', 'One click', 'Type to confirm', 'Never'];
  GW.html(
    $('reqs'),
    R.map(
      (r, i) =>
        `<button class="req" data-i="${i}"><i style="background:${TIERC[r.tier]}"></i><span>${esc(r.k)}</span><span class="k">${TIERK[r.tier]}</span></button>`
    ).join('')
  );
  $('reqs')
    .querySelectorAll('.req')
    .forEach((b) => (b.onclick = () => ask(R[+b.dataset.i].k)));
  function markDone(q) {
    $('reqs')
      .querySelectorAll('.req')
      .forEach((b) => {
        if (R[+b.dataset.i].k === q) b.classList.add('done');
      });
  }
  $('form').onsubmit = (e) => {
    e.preventDefault();
    const v = $('q').value.trim();
    if (v) {
      ask(v);
      $('q').value = '';
    }
  };
  $('newChat').onclick = hello;
  hello();
})();
