import { addDays, iso } from './dates';
import { easterSunday } from './easter';
import { STATE_CODES, type StateCode } from './states';

export interface Holiday {
  state: StateCode;
  date: string;
  name: string;
  /** gilt nur in Teilen des Landes (z. B. Mariä Himmelfahrt in Bayern) */
  partial?: boolean;
}

type Rule = {
  name: string;
  date: (y: number, easter: string) => string | null;
  states: StateCode[] | 'all';
  from?: number;
  to?: number;
  partial?: StateCode[];
  /** abweichende Länderliste für bestimmte Jahre */
  statesFor?: (y: number) => StateCode[] | 'all';
};

const fixed = (m: number, d: number) => (y: number) => iso(y, m, d);
const easterOffset = (n: number) => (_y: number, e: string) => addDays(e, n);

/** Buß- und Bettag: Mittwoch vor dem 23. November */
function bussUndBettag(y: number): string {
  const nov22 = new Date(Date.UTC(y, 10, 22));
  const back = (nov22.getUTCDay() - 3 + 7) % 7;
  return iso(y, 11, 22 - back);
}

const RULES: Rule[] = [
  { name: 'Neujahr', date: fixed(1, 1), states: 'all' },
  { name: 'Heilige Drei Könige', date: fixed(1, 6), states: ['BW', 'BY', 'ST'] },
  { name: 'Internationaler Frauentag', date: fixed(3, 8), states: ['BE'], from: 2019 },
  { name: 'Internationaler Frauentag', date: fixed(3, 8), states: ['MV'], from: 2023 },
  { name: 'Karfreitag', date: easterOffset(-2), states: 'all' },
  { name: 'Ostersonntag', date: easterOffset(0), states: ['BB'] },
  { name: 'Ostermontag', date: easterOffset(1), states: 'all' },
  { name: 'Tag der Arbeit', date: fixed(5, 1), states: 'all' },
  { name: '75. Jahrestag der Befreiung', date: (y) => (y === 2020 ? iso(2020, 5, 8) : null), states: ['BE'] },
  { name: '80. Jahrestag der Befreiung', date: (y) => (y === 2025 ? iso(2025, 5, 8) : null), states: ['BE'] },
  { name: 'Christi Himmelfahrt', date: easterOffset(39), states: 'all' },
  { name: 'Pfingstsonntag', date: easterOffset(49), states: ['BB'] },
  { name: 'Pfingstmontag', date: easterOffset(50), states: 'all' },
  { name: 'Fronleichnam', date: easterOffset(60), states: ['BW', 'BY', 'HE', 'NW', 'RP', 'SL'] },
  { name: 'Mariä Himmelfahrt', date: fixed(8, 15), states: ['BY', 'SL'], partial: ['BY'] },
  { name: 'Weltkindertag', date: fixed(9, 20), states: ['TH'], from: 2019 },
  { name: 'Tag der Deutschen Einheit', date: fixed(10, 3), states: 'all' },
  {
    name: 'Reformationstag',
    date: fixed(10, 31),
    states: [],
    statesFor: (y) =>
      y === 2017
        ? 'all'
        : y >= 2018
          ? ['BB', 'MV', 'SN', 'ST', 'TH', 'HB', 'HH', 'NI', 'SH']
          : ['BB', 'MV', 'SN', 'ST', 'TH'],
  },
  { name: 'Allerheiligen', date: fixed(11, 1), states: ['BW', 'BY', 'NW', 'RP', 'SL'] },
  { name: 'Buß- und Bettag', date: bussUndBettag, states: ['SN'] },
  { name: '1. Weihnachtsfeiertag', date: fixed(12, 25), states: 'all' },
  { name: '2. Weihnachtsfeiertag', date: fixed(12, 26), states: 'all' },
];

/** Alle gesetzlichen Feiertage eines Jahres für ein Bundesland. */
export function holidaysFor(year: number, state: StateCode): Holiday[] {
  const easter = easterSunday(year);
  const out: Holiday[] = [];
  for (const r of RULES) {
    if (r.from && year < r.from) continue;
    if (r.to && year > r.to) continue;
    const states = r.statesFor ? r.statesFor(year) : r.states;
    if (states !== 'all' && !states.includes(state)) continue;
    const date = r.date(year, easter);
    if (!date) continue;
    out.push({ state, date, name: r.name, ...(r.partial?.includes(state) ? { partial: true } : {}) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Alle Feiertage für alle Länder in einem Jahresbereich (für den DB-Seed). */
export function generateHolidays(fromYear: number, toYear: number): Holiday[] {
  const out: Holiday[] = [];
  for (let y = fromYear; y <= toYear; y++) for (const s of STATE_CODES) out.push(...holidaysFor(y, s));
  return out;
}
