// Filtern, Suchen und Sortieren von Tickets – Grundlage für Liste, Board, gespeicherte Ansichten und Dashboard.
import { L } from '../i18n';
import type { Settings, StatusCategory, Ticket, TicketType, Workflow } from '../db/schema';
import { slaInfo, type SlaState } from './sla';

export interface Query {
  text?: string;
  /** Status-Kategorien (z. B. alle offenen) */
  categories?: StatusCategory[];
  /** konkrete Status-IDs */
  status?: string[];
  /** Benutzer-uids, 'me' oder 'none' */
  assignee?: string[];
  reporter?: string[];
  groups?: string[];
  types?: string[];
  priority?: number[];
  tags?: string[];
  sla?: SlaState[];
  sort?: 'updated' | 'created' | 'priority' | 'key' | 'sla';
  dir?: 'asc' | 'desc';
}

export interface QueryCtx {
  me?: string;
  types: Map<string, TicketType>;
  workflows: Map<string, Workflow>;
  settings: Settings;
  /** Namen für die Volltextsuche (Bearbeiter, Melder) */
  userNames?: Map<string, string>;
  now?: number;
}

export function categoryOf(t: Ticket, ctx: Pick<QueryCtx, 'types' | 'workflows'>): StatusCategory {
  const wf = ctx.workflows.get(ctx.types.get(t.typeUid)?.workflowUid ?? '');
  return wf?.statuses.find((s) => s.id === t.statusId)?.category ?? 'open';
}

export function slaOf(t: Ticket, ctx: QueryCtx) {
  const cat = categoryOf(t, ctx);
  return slaInfo(t, ctx.settings.sla, cat === 'waiting', cat === 'done', ctx.now);
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

function textMatch(t: Ticket, words: string[], ctx: QueryCtx): boolean {
  const hay = norm(
    [t.key, t.title, t.description, t.tags.join(' '), Object.values(t.fields ?? {}).join(' '), ctx.userNames?.get(t.assigneeUid ?? '') ?? '', ctx.userNames?.get(t.reporterUid) ?? ''].join(' '),
  );
  return words.every((w) => hay.includes(w));
}

export function matches(t: Ticket, q: Query, ctx: QueryCtx): boolean {
  if (t.deleted) return false;
  const who = (list: string[] | undefined, uid: string | undefined) =>
    !list?.length || list.some((x) => (x === 'none' ? !uid : x === 'me' ? !!uid && uid === ctx.me : x === uid));
  if (q.categories?.length && !q.categories.includes(categoryOf(t, ctx))) return false;
  if (q.status?.length && !q.status.includes(t.statusId)) return false;
  if (!who(q.assignee, t.assigneeUid)) return false;
  if (!who(q.reporter, t.reporterUid)) return false;
  if (q.groups?.length && !q.groups.some((g) => (g === 'none' ? !t.groupUid : g === t.groupUid))) return false;
  if (q.types?.length && !q.types.includes(t.typeUid)) return false;
  if (q.priority?.length && !q.priority.includes(t.priority)) return false;
  if (q.tags?.length && !q.tags.every((x) => t.tags.includes(x))) return false;
  if (q.sla?.length && !q.sla.includes(slaOf(t, ctx).worst)) return false;
  if (q.text?.trim()) {
    const words = norm(q.text.trim()).split(/\s+/);
    if (!textMatch(t, words, ctx)) return false;
  }
  return true;
}

const keyNum = (k: string) => {
  const m = /^(.*?)-(\d+)$/.exec(k);
  return m ? [m[1], Number(m[2])] as const : ([k, 0] as const);
};

export function sortTickets(list: Ticket[], q: Query, ctx: QueryCtx): Ticket[] {
  const dir = q.dir === 'asc' ? 1 : -1;
  const sort = q.sort ?? 'updated';
  const by: Record<NonNullable<Query['sort']>, (a: Ticket, b: Ticket) => number> = {
    updated: (a, b) => (a.lastActivityAt ?? a.createdAt).localeCompare(b.lastActivityAt ?? b.createdAt),
    created: (a, b) => a.createdAt.localeCompare(b.createdAt),
    // höhere Dringlichkeit = kleinere Zahl → absteigend heißt „dringend zuerst“
    priority: (a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt) * -1,
    key: (a, b) => {
      const [pa, na] = keyNum(a.key);
      const [pb, nb] = keyNum(b.key);
      return pa.localeCompare(pb) || na - nb;
    },
    sla: (a, b) => (slaOf(b, ctx).resolve.due ?? Infinity) - (slaOf(a, ctx).resolve.due ?? Infinity),
  };
  return [...list].sort((a, b) => by[sort](a, b) * dir);
}

export function runQuery(list: Ticket[], q: Query, ctx: QueryCtx): Ticket[] {
  return sortTickets(list.filter((t) => matches(t, q, ctx)), q, ctx);
}

/** Vordefinierte Ansichten (zusätzlich zu den gespeicherten). */
export const BUILTIN_VIEWS: { id: string; name: string; query: Query; staffOnly?: boolean }[] = [
  { id: 'mine', name: L('Mir zugewiesen', 'Assigned to me'), query: { assignee: ['me'], categories: ['new', 'open', 'waiting'] }, staffOnly: true },
  { id: 'open', name: L('Alle offenen', 'All open'), query: { categories: ['new', 'open', 'waiting'] } },
  { id: 'unassigned', name: L('Nicht zugewiesen', 'Unassigned'), query: { assignee: ['none'], categories: ['new', 'open', 'waiting'] }, staffOnly: true },
  { id: 'sla', name: L('SLA gefährdet', 'SLA at risk'), query: { sla: ['warning', 'breached'], categories: ['new', 'open', 'waiting'], sort: 'sla', dir: 'asc' }, staffOnly: true },
  { id: 'reported', name: L('Von mir gemeldet', 'Reported by me'), query: { reporter: ['me'] } },
  { id: 'done', name: L('Erledigt', 'Done'), query: { categories: ['done'] } },
  { id: 'all', name: L('Alle', 'All'), query: {} },
];
