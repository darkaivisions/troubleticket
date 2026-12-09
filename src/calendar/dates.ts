import { L } from '../i18n';
// Datumshilfen – alle Daten als ISO-Strings "YYYY-MM-DD", gerechnet in UTC (keine Zeitzonenfehler).

export const pad = (n: number) => String(n).padStart(2, '0');

export function iso(y: number, m: number, d: number): string {
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function toUTC(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function fromUTC(d: Date): string {
  return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(isoDate: string, days: number): string {
  const d = toUTC(isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUTC(d);
}

/** 0 = Montag … 6 = Sonntag */
export function weekdayMon0(isoDate: string): number {
  return (toUTC(isoDate).getUTCDay() + 6) % 7;
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthDays(y: number, m: number): string[] {
  return Array.from({ length: daysInMonth(y, m) }, (_, i) => iso(y, m, i + 1));
}

export function todayISO(): string {
  const n = new Date();
  return iso(n.getFullYear(), n.getMonth() + 1, n.getDate());
}

/** ISO-Kalenderwoche (wie ISOWEEKNUM in Excel/Calc) inkl. Wochenjahr */
export function isoWeek(isoDate: string): { year: number; week: number } {
  const d = toUTC(isoDate);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3); // Donnerstag der Woche
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return { year, week };
}

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export const WEEKDAYS = [L('Montag', "Monday"), L('Dienstag', "Tuesday"), L('Mittwoch', "Wednesday"), L('Donnerstag', "Thursday"), L('Freitag', "Friday"), L('Samstag', "Saturday"), L('Sonntag', "Sunday")];
export const WEEKDAYS_SHORT = [L('Mo', "Mon"), L('Di', "Tue"), L('Mi', "Wed"), L('Do', "Thu"), L('Fr', "Fri"), L('Sa', "Sat"), L('So', "Sun")];
export const MONTHS = [L('Januar', "January"), L('Februar', "February"), L('März', "March"), L('April', "April"), L('Mai', "May"), L('Juni', "June"), L('Juli', "July"), L('August', "August"), L('September', "September"), L('Oktober', "October"), L('November', "November"), L('Dezember', "December")];

export function formatDE(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}.${m}.${y}`;
}
