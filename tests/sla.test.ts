import { describe, expect, it } from 'vitest';
import { addBusinessMs, businessMs, fmtDuration, slaInfo } from '../src/logic/sla';
import { defaultSettings } from '../src/db/seed';
import type { Ticket } from '../src/db/schema';

const H = 3600_000;
const at = (s: string) => new Date(s).getTime(); // lokale Zeit
const bh = { days: [0, 1, 2, 3, 4], start: '08:00', end: '17:00' };

describe('Geschäftszeit', () => {
  it('zählt nur Mo–Fr 8–17 Uhr', () => {
    // Freitag 16:00 → Montag 10:00 = 1 h + 2 h
    expect(businessMs(at('2026-12-04T16:00'), at('2026-12-07T10:00'), bh)).toBe(3 * H);
    expect(businessMs(at('2026-12-04T16:00'), at('2026-12-07T10:00'), null)).toBe(66 * H);
    expect(new Date(addBusinessMs(at('2026-12-04T16:00'), 3 * H, bh)).getHours()).toBe(10);
  });
  it('überspringt Feiertage des Bundeslands', () => {
    // 24.12.2026 Do (kein Feiertag), 25./26. Feiertag; 25.12. ist Freitag
    const withHol = { ...bh, state: 'BY' as const };
    expect(businessMs(at('2026-12-24T16:00'), at('2026-12-28T09:00'), withHol)).toBe(2 * H);
  });
  it('formatiert Dauern', () => {
    expect(fmtDuration(135 * 60_000)).toBe('2 h 15 min');
    expect(fmtDuration(-35 * 60_000)).toBe('−35 min');
    expect(fmtDuration(26 * H)).toBe('1 d 2 h');
  });
});

describe('SLA eines Tickets', () => {
  const sla = { ...defaultSettings().sla, business: null };
  const t = (extra: Partial<Ticket> = {}): Ticket => ({
    uid: 't', key: 'A-1', typeUid: 'x', title: 'T', description: '', statusId: 's', priority: 2, reporterUid: 'r', tags: [], fields: {},
    createdAt: '2026-12-01T08:00:00Z', createdBy: 'r', lastActivityAt: '2026-12-01T08:00:00Z', ...extra,
  });
  const now = Date.parse('2026-12-01T08:00:00Z');
  it('ok → gefährdet → verletzt; Reaktion erfüllt', () => {
    expect(slaInfo(t(), sla, false, false, now + 1 * H).worst).toBe('ok');
    expect(slaInfo(t(), sla, false, false, now + 3.5 * H).worst).toBe('warning'); // Reaktion 4 h, 75 %
    expect(slaInfo(t(), sla, false, false, now + 5 * H).response.state).toBe('breached');
    const answered = t({ firstResponseAt: '2026-12-01T09:00:00Z' });
    expect(slaInfo(answered, sla, false, false, now + 5 * H).response.state).toBe('met');
    expect(slaInfo(answered, sla, false, false, now + 5 * H).worst).toBe('ok');
  });
  it('Wartezeit hält die Lösungsuhr an', () => {
    const answered = { firstResponseAt: '2026-12-01T09:00:00Z' };
    // 30 h vergangen, davon 10 h gewartet → 20 h von 24 h verbraucht
    const tk = t({ ...answered, slaPausedMs: 10 * H });
    expect(slaInfo(tk, sla, false, false, now + 30 * H).resolve.state).toBe('warning');
    expect(slaInfo(t(answered), sla, false, false, now + 30 * H).resolve.state).toBe('breached');
    const waiting = t({ ...answered, slaPausedSince: '2026-12-01T10:00:00Z' });
    expect(slaInfo(waiting, sla, true, false, now + 30 * H).resolve.state).toBe('paused');
  });
});
