// Kleine Anzeige-Bausteine: Status, Priorität, Avatar, SLA, relative Zeiten, Dialoge.
import { L, LOCALE } from '../i18n';
import { h } from '../ui';
import type { Priority, StatusCategory, User, WfStatus } from '../db/schema';
import { fmtDuration, type SlaInfo } from '../logic/sla';
import { modal } from '../io/secureExport';

export const PRIORITIES: Record<Priority, string> = {
  1: L('Kritisch', 'Critical'),
  2: L('Hoch', 'High'),
  3: L('Normal', 'Normal'),
  4: L('Niedrig', 'Low'),
};

export function statusPill(s: WfStatus | undefined, fallback = '?'): HTMLElement {
  return h('span', { class: `pill cat-${s?.category ?? 'open'}` }, s?.name ?? fallback);
}
export function categoryDot(c: StatusCategory): HTMLElement {
  return h('span', { class: `dot cat-${c}` });
}

export function prioBadge(p: Priority, withText = false): HTMLElement {
  return h('span', { class: `prio p${p}`, title: PRIORITIES[p] }, h('i', {}, h('b'), h('b'), h('b')), withText ? PRIORITIES[p] : '');
}

/** Farben für Typen und Gruppen (Index in der Palette --pc0 … --pc7) */
export const colorVar = (i: number) => `var(--pc${((i % 8) + 8) % 8})`;

export function avatar(u: User | undefined, size: 'sm' | 'md' = 'sm'): HTMLElement {
  if (!u) return h('span', { class: `avatar ${size} none`, title: L('Niemand', 'Nobody') }, '–');
  const hue = [...u.uid].reduce((a, c) => a + c.charCodeAt(0), 0) % 8;
  return h('span', { class: `avatar ${size}`, style: `--av:${colorVar(hue)}`, title: u.name }, u.initials);
}
export function userLabel(u: User | undefined): HTMLElement {
  return h('span', { class: 'user-label' }, avatar(u), h('span', {}, u?.name ?? L('Niemand', 'Nobody')));
}

export function slaBadge(info: SlaInfo, now = Date.now()): HTMLElement | null {
  const open = [info.response, info.resolve].filter((c) => c.state !== 'met' && c.state !== 'off' && c.due);
  if (!open.length) return null;
  const c = open.sort((a, b) => a.due! - b.due!)[0];
  const left = c.due! - now;
  const text = c.state === 'paused' ? L('pausiert', 'paused') : left < 0 ? L(`${fmtDuration(-left)} drüber`, `${fmtDuration(-left)} over`) : fmtDuration(left);
  const which = c === info.response ? L('Reaktion', 'Response') : L('Lösung', 'Resolution');
  return h('span', { class: `sla sla-${c.state}`, title: L(`${which} fällig ${fmtDate(new Date(c.due!).toISOString(), true)}`, `${which} due ${fmtDate(new Date(c.due!).toISOString(), true)}`) }, text);
}

export function fmtDate(iso: string | undefined, time = false): string {
  if (!iso) return '';
  const d = new Date(iso);
  return time ? d.toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });
}

const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' });
export function relTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = (Date.parse(iso) - now) / 1000;
  const a = Math.abs(s);
  if (a < 45) return L('gerade eben', 'just now');
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 7 * 86400) return rtf.format(Math.round(s / 86400), 'day');
  return fmtDate(iso);
}
export function timeEl(iso: string | undefined): HTMLElement {
  return h('time', { datetime: iso ?? '', title: fmtDate(iso, true) }, relTime(iso));
}

export function pageHead(title: string, ...right: (Node | string | null | false)[]): HTMLElement {
  return h('div', { class: 'page-head' }, h('h1', {}, title), h('div', { class: 'row' }, ...right));
}

export function emptyState(text: string, action?: Node): HTMLElement {
  return h('div', { class: 'empty-state card' }, h('p', {}, text), action ?? '');
}

/** Rückfrage mit Ja/Nein. */
export async function confirmDialog(title: string, text: string, okLabel = L('OK', 'OK'), danger = false): Promise<boolean> {
  const r = await modal((close) => [
    h('h2', {}, title),
    h('p', { class: 'muted' }, text),
    h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(false) }, L('Abbrechen', 'Cancel')), h('button', { class: danger ? 'danger' : 'primary', onclick: () => close(true) }, okLabel)),
  ]);
  return r === true;
}

/** Eingabe eines kurzen Texts. */
export async function promptDialog(title: string, label: string, value = '', okLabel = L('OK', 'OK')): Promise<string | null> {
  const r = await modal((close) => {
    const inp = h('input', { value }) as HTMLInputElement;
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && close(inp.value));
    return [h('h2', {}, title), h('label', { class: 'field' }, label, inp), h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(null) }, L('Abbrechen', 'Cancel')), h('button', { class: 'primary', onclick: () => close(inp.value) }, okLabel))];
  });
  return typeof r === 'string' ? r : null;
}

export function select<T extends string>(options: [T, string][], value: T | undefined, onChange?: (v: T) => void, attrs: Record<string, string> = {}): HTMLSelectElement {
  const s = h('select', attrs, ...options.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  if (value !== undefined) s.value = value;
  if (onChange) s.addEventListener('change', () => onChange(s.value as T));
  return s;
}

/** Einfaches Markdown-Light: Absätze, Zeilenumbrüche, **fett**, `code`, Links, @Erwähnungen – sicher (nur Textknoten). */
export function richText(text: string): HTMLElement {
  const box = h('div', { class: 'rich' });
  for (const para of text.split(/\n{2,}/)) {
    const p = h('p');
    para.split('\n').forEach((line, i) => {
      if (i) p.append(h('br'));
      const re = /(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s<>()]+|@[\p{L}\d._-]+)/gu;
      let last = 0;
      for (const m of line.matchAll(re)) {
        if (m.index! > last) p.append(line.slice(last, m.index));
        const t = m[0];
        if (t.startsWith('**')) p.append(h('strong', {}, t.slice(2, -2)));
        else if (t.startsWith('`')) p.append(h('code', {}, t.slice(1, -1)));
        else if (t.startsWith('@')) p.append(h('span', { class: 'mention' }, t));
        else p.append(h('a', { href: t, target: '_blank', rel: 'noopener noreferrer' }, t));
        last = m.index! + t.length;
      }
      if (last < line.length) p.append(line.slice(last));
    });
    box.append(p);
  }
  return box;
}
