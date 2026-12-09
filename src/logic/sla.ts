// SLA: Reaktions- und Lösungszeit je Priorität, wahlweise in Geschäftszeit (Wochentage, Uhrzeit, Feiertage).
// Wartezeit (Status-Kategorie „Wartend“) hält die Lösungsuhr an.
import { holidaysFor } from '../calendar/holidays';
import type { Settings, Ticket } from '../db/schema';

export type Business = Settings['sla']['business'];
const H = 3600_000;

const holidayCache = new Map<string, Set<string>>();
function isHoliday(d: Date, state?: string): boolean {
  if (!state) return false;
  const key = `${state}|${d.getFullYear()}`;
  let set = holidayCache.get(key);
  if (!set) {
    set = new Set(holidaysFor(d.getFullYear(), state as never).filter((h) => !h.partial).map((h) => h.date));
    holidayCache.set(key, set);
  }
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return set.has(iso);
}
const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
};

/** Geschäftszeit-Fenster [start, ende) eines Kalendertags (lokale Zeit) oder null. */
function windowOf(day: Date, b: NonNullable<Business>): [number, number] | null {
  const wd = (day.getDay() + 6) % 7; // 0 = Montag
  if (!b.days.includes(wd) || isHoliday(day, b.state)) return null;
  const base = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const s = base + minutes(b.start) * 60_000;
  const e = base + minutes(b.end) * 60_000;
  return e > s ? [s, e] : null;
}

/** Zählbare Zeit (ms) zwischen a und b. */
export function businessMs(a: number, b: number, bh: Business): number {
  if (b <= a) return 0;
  if (!bh) return b - a;
  let total = 0;
  const day = new Date(a);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; day.getTime() < b && i < 3700; i++) {
    const w = windowOf(day, bh);
    if (w) total += Math.max(0, Math.min(b, w[1]) - Math.max(a, w[0]));
    day.setDate(day.getDate() + 1);
  }
  return total;
}

/** Zeitpunkt, an dem ab „from“ insgesamt „ms“ zählbare Zeit vergangen ist. */
export function addBusinessMs(from: number, ms: number, bh: Business): number {
  if (!bh) return from + ms;
  if (ms <= 0) return from;
  let left = ms;
  const day = new Date(from);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < 3700; i++) {
    const w = windowOf(day, bh);
    if (w) {
      const s = Math.max(from, w[0]);
      const avail = w[1] - s;
      if (avail > 0) {
        if (avail >= left) return s + left;
        left -= avail;
      }
    }
    day.setDate(day.getDate() + 1);
  }
  return from + ms; // Notfall: keine Geschäftstage konfiguriert
}

export type SlaState = 'ok' | 'warning' | 'breached' | 'met' | 'paused' | 'off';
export interface SlaClock {
  state: SlaState;
  /** Frist (ms seit Epoch) */
  due?: number;
  /** verbrauchter Anteil 0…1+ */
  pct: number;
}
export interface SlaInfo {
  response: SlaClock;
  resolve: SlaClock;
  /** schlechtester Zustand der offenen Uhren */
  worst: SlaState;
}

const rank: Record<SlaState, number> = { off: 0, met: 1, ok: 2, paused: 2, warning: 3, breached: 4 };

export function slaInfo(t: Ticket, sla: Settings['sla'], waiting: boolean, done: boolean, now = Date.now()): SlaInfo {
  const off: SlaClock = { state: 'off', pct: 0 };
  if (!sla.enabled || t.deleted) return { response: off, resolve: off, worst: 'off' };
  const target = sla.targets[t.priority];
  const created = Date.parse(t.createdAt);
  const bh = sla.business;
  const warn = sla.warnPct / 100;

  const clock = (targetH: number, endAt: number | undefined, pausedMs: number, paused: boolean): SlaClock => {
    if (!targetH) return off;
    const limit = targetH * H;
    const due = addBusinessMs(created, limit + pausedMs, bh);
    const used = businessMs(created, endAt ?? now, bh) - pausedMs;
    const pct = used / limit;
    if (endAt !== undefined) return { state: endAt <= due ? 'met' : 'breached', due, pct };
    if (pct >= 1) return { state: 'breached', due, pct };
    if (paused) return { state: 'paused', due, pct };
    return { state: pct >= warn ? 'warning' : 'ok', due, pct };
  };

  const firstResp = t.firstResponseAt ? Date.parse(t.firstResponseAt) : done && t.resolvedAt ? Date.parse(t.resolvedAt) : undefined;
  const response = clock(target.responseH, firstResp, 0, false);
  // laufende Wartezeit mitzählen
  const runningPause = t.slaPausedSince ? businessMs(Date.parse(t.slaPausedSince), now, bh) : 0;
  const resolvedAt = done ? (t.resolvedAt ? Date.parse(t.resolvedAt) : now) : undefined;
  const resolve = clock(target.resolveH, resolvedAt, (t.slaPausedMs ?? 0) + (waiting ? runningPause : 0), waiting);
  const worst = [response, resolve].reduce<SlaState>((w, c) => (c.state !== 'met' && rank[c.state] > rank[w] ? c.state : w), 'off');
  return { response, resolve, worst };
}

/** Restzeit als kurzer Text, z. B. „2 h 15 min“ oder „-35 min“. */
export function fmtDuration(ms: number): string {
  const neg = ms < 0;
  let m = Math.round(Math.abs(ms) / 60_000);
  const d = Math.floor(m / 1440);
  m -= d * 1440;
  const h = Math.floor(m / 60);
  m -= h * 60;
  const parts = d ? [`${d} d`, h ? `${h} h` : ''] : h ? [`${h} h`, m ? `${m} min` : ''] : [`${m} min`];
  return (neg ? '−' : '') + parts.filter(Boolean).join(' ');
}
