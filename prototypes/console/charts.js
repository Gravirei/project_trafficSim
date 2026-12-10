/* Shared chart helpers for the analytics / history / experiments demos.
   Chart.js 4 (CDN, demo only), themed from the console's Pixel Deck tokens and re-themed on toggle. */
(function () {
  const CH = (window.CH = {});
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  CH.c = () => ({
    ink: css('--ink'),
    ink2: css('--ink-2'),
    ink3: css('--ink-3'),
    rule: css('--rule'),
    rule2: css('--rule-2'),
    surface: css('--surface'),
    surface2: css('--surface-2'),
    mint: '#3fcfb6',
    amber: '#f2c14b',
    pink: '#e2588f',
    blue: '#8fa2ff',
    lav: '#b9b5f0',
    frame: '#5163c9',
    off: '#8a93c9',
  });
  CH.mode = { actuated: '#3fcfb6', ai: '#e88ac6', fixed: '#8a93c9', manual: '#f2c14b' };
  CH.rule = {
    detector_fault: '#e2588f',
    comms_loss: '#c0458f',
    long_wait: '#f2c14b',
    queue_overflow: '#f29a4b',
    battery_power: '#8fa2ff',
    phase_drift: '#b9b5f0',
  };
  CH.alpha = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  };

  const charts = [];
  function applyDefaults() {
    const c = CH.c();
    Chart.defaults.font.family = "'DM Sans', system-ui, sans-serif";
    Chart.defaults.font.size = 11;
    Chart.defaults.color = c.ink2;
    Chart.defaults.borderColor = c.rule2;
    Chart.defaults.plugins.legend.labels.boxWidth = 10;
    Chart.defaults.plugins.legend.labels.boxHeight = 10;
    Chart.defaults.plugins.tooltip.backgroundColor = '#0d1338';
    Chart.defaults.plugins.tooltip.titleFont = {
      family: "'JetBrains Mono', monospace",
      size: 11,
      weight: '700',
    };
    Chart.defaults.plugins.tooltip.bodyFont = { family: "'JetBrains Mono', monospace", size: 11 };
    Chart.defaults.plugins.tooltip.cornerRadius = 0;
    Chart.defaults.plugins.tooltip.padding = 8;
    Chart.defaults.elements.bar.borderRadius = 0;
    Chart.defaults.elements.point.pointStyle = 'rect';
    Chart.defaults.animation.duration = 350;
    Chart.defaults.maintainAspectRatio = false;
  }
  /** Create a chart; `build` returns a Chart.js config and is re-run on theme change. */
  CH.make = (canvas, build) => {
    applyDefaults();
    const entry = { canvas, build, chart: new Chart(canvas, build(CH.c())) };
    charts.push(entry);
    return entry;
  };
  CH.rebuild = (entry) => {
    entry.chart.destroy();
    applyDefaults();
    entry.chart = new Chart(entry.canvas, entry.build(CH.c()));
  };
  if (window.GW) GW.onTheme(() => setTimeout(() => charts.forEach(CH.rebuild), 0));

  /* Vertical annotation lines (deployments, restarts) on a category x-axis. */
  CH.annotations = {
    id: 'gwAnnotations',
    afterDatasetsDraw(chart, _args, opts) {
      if (!opts || !opts.lines) return;
      const {
        ctx,
        chartArea: a,
        scales: { x },
      } = chart;
      for (const l of opts.lines) {
        const px =
          x.getPixelForValue(l.index) +
          (l.frac || 0) * (x.getPixelForValue(1) - x.getPixelForValue(0));
        if (px < a.left || px > a.right) continue;
        ctx.save();
        if (l.tick) {
          // minor event: a short tick on the time axis, no label
          ctx.fillStyle = l.color;
          ctx.fillRect(px - 1, a.bottom - 10, 2, 10);
          ctx.restore();
          continue;
        }
        ctx.strokeStyle = l.color;
        ctx.lineWidth = 2;
        ctx.setLineDash(l.dash || []);
        ctx.beginPath();
        ctx.moveTo(px, a.top);
        ctx.lineTo(px, a.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = "700 10px 'JetBrains Mono', monospace";
        const w = ctx.measureText(l.label).width + 10;
        const left = px + w + 4 > a.right ? px - w - 2 : px + 2;
        ctx.fillStyle = l.color;
        ctx.fillRect(left, a.top + (l.row || 0) * 18, w, 16);
        ctx.fillStyle = '#0b1030';
        ctx.fillText(l.label, left + 5, a.top + (l.row || 0) * 18 + 11.5);
        ctx.restore();
      }
    },
  };

  CH.fmtHour = (iso) =>
    new Date(iso).toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
    });
  CH.fmtDay = (iso) =>
    new Date(iso).toLocaleDateString('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
    });
  CH.fmtTime = (iso) =>
    new Date(iso).toLocaleString('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  CH.num = (n) => Number(n).toLocaleString('en-US');
  CH.pct = (a, b) => (b ? ((a - b) / b) * 100 : 0);
})();
