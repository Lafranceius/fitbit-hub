// Small SVG charts with no dependencies. Follow the data-viz rules: 2px lines, ≤24px columns with
// 4px rounded data ends and square baselines, hairline solid grid, one axis, a hover layer
// (crosshair + tooltip), and a table view under every chart.

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
};

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
export const fmtTick = (v, max) => (max >= 10000 ? compact.format(v) : full.format(v));

/** Clean tick values covering [min, max]. */
export function niceTicks(min, max, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) { max = max === 0 ? 1 : max * 1.1; min = min === 0 ? 0 : min * 0.9; }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

function makeTooltip(container) {
  let tip = container.querySelector(':scope > .tooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'tooltip hidden';
    tip.setAttribute('role', 'status');
    container.appendChild(tip);
  }
  return {
    show(x, y, html) { tip.innerHTML = html; tip.style.left = `${x}px`; tip.style.top = `${y}px`; tip.classList.remove('hidden'); },
    hide() { tip.classList.add('hidden'); },
  };
}

function tableView(rows, headers) {
  const d = document.createElement('details');
  d.className = 'table';
  const s = document.createElement('summary');
  s.textContent = 'Table';
  d.appendChild(s);
  d.addEventListener('toggle', () => {
    if (!d.open || d.querySelector('table')) return;
    const t = document.createElement('table');
    const head = t.createTHead().insertRow();
    for (const h of headers) { const th = document.createElement('th'); th.textContent = h; head.appendChild(th); }
    const body = t.createTBody();
    for (const r of rows) { const tr = body.insertRow(); for (const c of r) tr.insertCell().textContent = c; }
    d.appendChild(t);
  });
  return d;
}

function observe(container, render) {
  render();
  if (container._ro) container._ro.disconnect();
  let last = container.clientWidth;
  container._ro = new ResizeObserver(() => {
    if (Math.abs(container.clientWidth - last) > 4) { last = container.clientWidth; render(); }
  });
  container._ro.observe(container);
}

/**
 * Columns, one series.
 * @param {HTMLElement} container
 * @param {{ data: {label: string, short?: string, value: number|null}[], format: (v:number)=>string, height?: number, ref?: {value:number,label:string}, name: string }} o
 */
export function columnChart(container, o) {
  const wrap = document.createElement('div');
  wrap.className = 'chart';
  container.replaceChildren(wrap, tableView(o.data.map((d) => [d.label, d.value == null ? '–' : o.format(d.value)]), ['', o.name]));
  const tip = makeTooltip(wrap);

  observe(wrap, () => {
    wrap.querySelector('svg')?.remove();
    const W = Math.max(260, wrap.clientWidth);
    const H = o.height ?? 170;
    const m = { t: o.ref ? 28 : 14, r: 8, b: 22, l: 40 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const vals = o.data.map((d) => d.value ?? 0);
    const max = Math.max(...vals, o.ref?.value ?? 0, 1);
    const ticks = niceTicks(0, max);
    const top = ticks[ticks.length - 1];
    const y = (v) => m.t + ih - (v / top) * ih;
    const band = iw / o.data.length;
    const bw = Math.max(2, Math.min(24, band - 2));

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.name });
    wrap.prepend(svg);
    const g = el('g', { class: 'grid' }, svg);
    const ax = el('g', { class: 'axis' }, svg);
    for (const t of ticks) {
      el('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }, g);
      el('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end' }, ax).textContent = fmtTick(t, top);
    }
    const every = Math.ceil(o.data.length / Math.max(2, Math.floor(iw / 46)));
    o.data.forEach((d, i) => {
      const cx = m.l + band * i + band / 2;
      if ((o.data.length - 1 - i) % every === 0) el('text', { x: cx, y: H - 6, 'text-anchor': 'middle' }, ax).textContent = d.short ?? d.label;
      if (d.value == null || d.value <= 0) return;
      const x0 = cx - bw / 2;
      const y0 = y(d.value);
      const h = m.t + ih - y0;
      const r = Math.min(4, bw / 2, h);
      // rounded data end, square baseline
      el('path', {
        class: 'bar',
        d: `M${x0},${m.t + ih} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + bw - r} Q${x0 + bw},${y0} ${x0 + bw},${y0 + r} V${m.t + ih} Z`,
      }, svg);
    });
    if (o.ref) {
      el('line', { class: 'ref', x1: m.l, x2: W - m.r, y1: y(o.ref.value), y2: y(o.ref.value) }, svg);
      // the label sits above the plot (never on top of the bars), with a short dashed key
      const label = el('text', { class: 'ref-label', x: W - m.r, y: 11, 'text-anchor': 'end' }, svg);
      label.textContent = `${o.ref.label} ${o.format(o.ref.value)}`;
      const lw = label.getComputedTextLength?.() || 120;
      el('line', { class: 'ref', x1: W - m.r - lw - 26, x2: W - m.r - lw - 6, y1: 7, y2: 7 }, svg);
    }
    // hover targets: whole band, full height
    o.data.forEach((d, i) => {
      const hit = el('rect', { class: 'hit', x: m.l + band * i, y: m.t, width: band, height: ih }, svg);
      const show = () => {
        const px = ((m.l + band * i + band / 2) / W) * wrap.clientWidth;
        const py = (y(d.value ?? 0) / H) * wrap.clientHeight;
        tip.show(px, py, `${d.label}<br><b>${d.value == null ? 'No data' : o.format(d.value)}</b>`);
      };
      hit.addEventListener('pointerenter', show);
      hit.addEventListener('pointerdown', show);
      hit.addEventListener('pointerleave', () => tip.hide());
    });
  });
}

/**
 * Line, one series, with area wash, crosshair and end label.
 * @param {HTMLElement} container
 * @param {{ points: [number, number|null][], xFormat: (x:number)=>string, xTicks?: number[], xTickFormat?: (x:number)=>string, format: (v:number)=>string, name: string, height?: number, zeroBased?: boolean, xDomain?: [number, number] }} o
 */
export function lineChart(container, o) {
  const wrap = document.createElement('div');
  wrap.className = 'chart';
  container.replaceChildren(wrap, tableView(o.points.filter((p) => p[1] != null).map(([x, v]) => [o.xFormat(x), o.format(v)]), ['', o.name]));
  const tip = makeTooltip(wrap);
  const pts = o.points.filter((p) => p[1] != null);

  observe(wrap, () => {
    wrap.querySelector('svg')?.remove();
    const W = Math.max(260, wrap.clientWidth);
    const H = o.height ?? 170;
    const m = { t: 14, r: 44, b: 22, l: 40 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': o.name });
    wrap.prepend(svg);
    if (!pts.length) {
      el('text', { class: 'empty', x: W / 2, y: H / 2, 'text-anchor': 'middle' }, svg).textContent = 'No data yet';
      return;
    }
    const xs = o.points.map((p) => p[0]);
    const [x0, x1] = o.xDomain ?? [Math.min(...xs), Math.max(...xs)];
    const vs = pts.map((p) => p[1]);
    let lo = Math.min(...vs);
    let hi = Math.max(...vs);
    const pad = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 1;
    lo = o.zeroBased ? 0 : lo - pad;
    hi += pad;
    const ticks = niceTicks(lo, hi);
    const tLo = ticks[0];
    const tHi = ticks[ticks.length - 1];
    const X = (x) => m.l + (x1 === x0 ? iw / 2 : ((x - x0) / (x1 - x0)) * iw);
    const Y = (v) => m.t + ih - ((v - tLo) / (tHi - tLo)) * ih;

    const g = el('g', { class: 'grid' }, svg);
    const ax = el('g', { class: 'axis' }, svg);
    for (const t of ticks) {
      el('line', { x1: m.l, x2: m.l + iw, y1: Y(t), y2: Y(t) }, g);
      el('text', { x: m.l - 6, y: Y(t) + 4, 'text-anchor': 'end' }, ax).textContent = fmtTick(t, tHi);
    }
    const xt = o.xTicks ?? [x0, x0 + (x1 - x0) / 2, x1];
    for (const t of xt) el('text', { x: X(t), y: H - 6, 'text-anchor': 'middle' }, ax).textContent = (o.xTickFormat ?? o.xFormat)(t);

    // split into runs of consecutive non-null points (gaps stay gaps)
    const segs = [];
    let cur = [];
    for (const p of o.points) {
      if (p[1] == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(p);
    }
    if (cur.length) segs.push(cur);
    for (const s of segs) {
      const d = s.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
      if (s.length > 1) el('path', { class: 'area', d: `${d}L${X(s[s.length - 1][0]).toFixed(1)},${m.t + ih}L${X(s[0][0]).toFixed(1)},${m.t + ih}Z` }, svg);
      el('path', { class: 'line', d: s.length > 1 ? d : `${d}l0.01,0` }, svg);
    }
    const last = pts[pts.length - 1];
    el('circle', { class: 'end-dot', cx: X(last[0]), cy: Y(last[1]), r: 4 }, svg);
    el('text', { class: 'end-label', x: X(last[0]) + 8, y: Y(last[1]) + 4 }, svg).textContent = o.format(last[1]);

    const cross = el('line', { class: 'cross hidden', y1: m.t, y2: m.t + ih }, svg);
    const dot = el('circle', { class: 'hover-dot hidden', r: 4 }, svg);
    const hit = el('rect', { class: 'hit', x: m.l, y: 0, width: iw, height: H }, svg);
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const sx = ((ev.clientX - r.left) / r.width) * W;
      const xv = x0 + ((sx - m.l) / iw) * (x1 - x0);
      let best = pts[0];
      for (const p of pts) if (Math.abs(p[0] - xv) < Math.abs(best[0] - xv)) best = p;
      const cx = X(best[0]);
      const cy = Y(best[1]);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.classList.remove('hidden');
      dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.classList.remove('hidden');
      tip.show((cx / W) * wrap.clientWidth, (cy / H) * wrap.clientHeight, `${o.xFormat(best[0])}<br><b>${o.format(best[1])}</b>`);
    };
    const leave = () => { cross.classList.add('hidden'); dot.classList.add('hidden'); tip.hide(); };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', leave);
  });
}

/** Ink (white / near-black) for text inside a fill, by the fill's luminance. */
export function inkFor(color) {
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = color;
  const hex = c.fillStyle; // normalised to #rrggbb
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return L > 0.25 ? 'dark-ink' : '';
}

/**
 * Tall segmented bar (one whole, split into parts) with legend.
 * @param {{ name: string, value: number, color: string }[]} parts
 */
export function segmentedBar(container, parts, format) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const bar = document.createElement('div');
  bar.className = 'segbar';
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', parts.map((p) => `${p.name} ${format(p.value)} (${Math.round((p.value / total) * 100)}%)`).join(', '));
  const legend = document.createElement('div');
  legend.className = 'legend';
  for (const p of parts) {
    if (p.value <= 0) continue;
    const share = p.value / total;
    const s = document.createElement('span');
    const color = getComputedStyle(document.documentElement).getPropertyValue(p.color.replace(/^var\((.*)\)$/, '$1')).trim() || p.color;
    s.style.flex = `${p.value} 1 0`;
    s.style.background = color;
    s.className = inkFor(color);
    s.title = `${p.name}: ${format(p.value)}`;
    if (share > 0.12) s.textContent = `${Math.round(share * 100)}%`;
    bar.appendChild(s);
    const l = document.createElement('span');
    l.innerHTML = `<i style="background:${color}"></i>${p.name}<b>${format(p.value)}</b>`;
    legend.appendChild(l);
  }
  container.replaceChildren(bar, legend);
}
