// Gruppierte Balken als SVG (z. B. „Eingang vs. erledigt“ je Woche) und horizontale Mengenbalken.
import { L } from '../i18n';
import { h } from '../ui';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag: string, attrs: Record<string, string | number> = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

export interface Series {
  name: string;
  color: string;
}
export interface Group {
  label: string;
  values: number[];
  title?: string;
}

export function groupedBars(groups: Group[], series: Series[], opts: { height?: number } = {}): HTMLElement {
  const W = 640;
  const H = opts.height ?? 200;
  const pad = { l: 28, r: 6, t: 10, b: 24 };
  const max = Math.max(1, ...groups.flatMap((g) => g.values));
  const step = max <= 5 ? 1 : max <= 10 ? 2 : Math.ceil(max / 5);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  const gw = (W - pad.l - pad.r) / Math.max(1, groups.length);
  const bw = Math.min(18, (gw - 8) / series.length);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map((x) => x.name).join(' / ') });
  for (let v = 0; v <= top; v += step) {
    svg.append(s('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'grid-line' }));
    const t = s('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axis' });
    t.textContent = String(v);
    svg.append(t);
  }
  const tip = h('div', { class: 'tooltip', hidden: true });
  groups.forEach((g, gi) => {
    const gx = pad.l + gi * gw + (gw - bw * series.length) / 2;
    const grp = s('g');
    g.values.forEach((v, si) => {
      const r = s('rect', { x: gx + si * bw, y: y(v), width: Math.max(1, bw - 2), height: Math.max(0, y(0) - y(v)), rx: 2, fill: series[si].color, class: 'bar', style: `--i:${gi}` });
      grp.append(r);
    });
    const hit = s('rect', { x: pad.l + gi * gw, y: pad.t, width: gw, height: H - pad.t - pad.b, class: 'hit' });
    hit.addEventListener('mouseenter', () => {
      tip.hidden = false;
      tip.replaceChildren(h('strong', {}, g.title ?? g.label), ...series.map((se, i) => h('div', { class: 'tip-row' }, h('span', {}, h('i', { class: 'dot', style: `background:${se.color}` }), ' ', se.name), h('span', { class: 'num' }, g.values[i]))));
      tip.style.left = `${((pad.l + gi * gw + gw / 2) / W) * 100}%`;
    });
    hit.addEventListener('mouseleave', () => (tip.hidden = true));
    grp.append(hit);
    svg.append(grp);
    const lt = s('text', { x: pad.l + gi * gw + gw / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis' });
    lt.textContent = g.label;
    svg.append(lt);
  });
  const legend = h('div', { class: 'legend' }, ...series.map((se) => h('span', {}, h('i', { class: 'dot', style: `background:${se.color}` }), se.name)));
  return h('div', { class: 'chart' }, svg, tip, legend);
}

/** Horizontale Balken mit Beschriftung und Wert. */
export function hBars(items: { label: Node | string; value: number; color?: string; href?: string }[], empty = L('Keine Daten', 'No data')): HTMLElement {
  if (!items.length) return h('p', { class: 'muted' }, empty);
  const max = Math.max(1, ...items.map((i) => i.value));
  return h('div', { class: 'bars' }, ...items.map((i) => {
    const row = h('div', { class: 'bar-row' },
      h('div', { class: 'bar-label' }, i.label),
      h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: `width:${(i.value / max) * 100}%;${i.color ? `background:${i.color}` : ''}` })),
      h('div', { class: 'bar-val num' }, i.value));
    return i.href ? h('a', { href: i.href, class: 'bar-link' }, row) : row;
  }));
}
