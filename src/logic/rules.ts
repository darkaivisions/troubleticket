// Regel-Engine: „Wenn <Ereignis> und <Bedingungen> dann <Aktionen>“.
// Schutz vor Endlosschleifen: Jede Regel feuert pro Ereigniskette höchstens einmal, maximale Tiefe 5.
// Zeitbasierte Regeln (SLA, Stillstand, täglich) hinterlassen eine Markierung mit fester Kennung –
// sie wird mitsynchronisiert, damit dieselbe Regel für dasselbe Ticket nicht mehrfach feuert.
import { L } from '../i18n';
import { clock } from './clock';
import type { Action, AppDB, Change, Condition, Rule, Ticket, Trigger, TriggerKind, User } from '../db/schema';
import { getSettings } from '../db/seed';
import { slaInfo } from './sla';
import { statusOf } from './workflow';
import { isStaff } from './permissions';
import { addComment, categoryIn, createTicket, loadEnv, notify, setStatus, updateTicket, workflowOf, type Actor, type Env } from './tickets';

export const MAX_DEPTH = 5;

export interface RuleEvent {
  kind: TriggerKind;
  ticket: Ticket;
  before?: Ticket;
  changes?: Change[];
  from?: string;
  to?: string;
  comment?: { internal: boolean; byReporter: boolean; text: string };
  actor: Actor;
}

export interface Chain {
  depth: number;
  fired: Set<string>;
  /** Protokoll für Testlauf und Anzeige */
  log: { rule: string; ticket: string; actions: string[] }[];
}
export const newChain = (): Chain => ({ depth: 0, fired: new Set(), log: [] });

/** Globale Abschaltung (z. B. während Import oder in Tests). */
export const rulesSwitch = { off: false };

// ---------- Auslöser ----------

export const TRIGGERS: Record<TriggerKind, string> = {
  'ticket.created': L('Ticket angelegt', 'Ticket created'),
  'ticket.updated': L('Ticket geändert', 'Ticket updated'),
  'status.changed': L('Status geändert', 'Status changed'),
  'comment.added': L('Kommentar hinzugefügt', 'Comment added'),
  'ticket.assigned': L('Ticket zugewiesen', 'Ticket assigned'),
  'sla.warning': L('SLA-Frist gefährdet', 'SLA at risk'),
  'sla.breached': L('SLA-Frist verletzt', 'SLA breached'),
  'ticket.idle': L('Ticket ohne Aktivität seit …', 'Ticket idle for …'),
  'schedule': L('Täglich um …', 'Daily at …'),
};
export const TIME_TRIGGERS: TriggerKind[] = ['sla.warning', 'sla.breached', 'ticket.idle', 'schedule'];

export function triggerMatches(tr: Trigger, ev: RuleEvent): boolean {
  if (tr.kind !== ev.kind) return false;
  if (tr.kind === 'ticket.updated' && tr.field) return !!ev.changes?.some((c) => c.field === tr.field);
  if (tr.kind === 'status.changed') return (!tr.from || tr.from === ev.from) && (!tr.to || tr.to === ev.to);
  if (tr.kind === 'comment.added' && ev.comment) {
    if (tr.visibility === 'public' && ev.comment.internal) return false;
    if (tr.visibility === 'internal' && !ev.comment.internal) return false;
    if (tr.commentBy === 'reporter' && !ev.comment.byReporter) return false;
    if (tr.commentBy === 'agent' && ev.comment.byReporter) return false;
  }
  return true;
}

// ---------- Bedingungen ----------

export const COND_FIELDS = (): { id: string; name: string }[] => [
  { id: 'type', name: L('Typ', 'Type') },
  { id: 'status', name: L('Status', 'Status') },
  { id: 'statusCategory', name: L('Status-Kategorie', 'Status category') },
  { id: 'priority', name: L('Priorität', 'Priority') },
  { id: 'assignee', name: L('Bearbeiter', 'Assignee') },
  { id: 'group', name: L('Gruppe', 'Group') },
  { id: 'reporter', name: L('Melder', 'Reporter') },
  { id: 'reporterRole', name: L('Rolle des Melders', 'Reporter role') },
  { id: 'tags', name: L('Schlagwörter', 'Tags') },
  { id: 'title', name: L('Titel', 'Title') },
  { id: 'text', name: L('Titel oder Beschreibung', 'Title or description') },
  { id: 'hoursOpen', name: L('Stunden seit Anlage', 'Hours since creation') },
];

export function fieldValue(t: Ticket, field: string, env: Env): unknown {
  switch (field) {
    case 'type': return t.typeUid;
    case 'status': return t.statusId;
    case 'statusCategory': return categoryIn(env, t);
    case 'priority': return t.priority;
    case 'assignee': return t.assigneeUid ?? '';
    case 'group': return t.groupUid ?? '';
    case 'reporter': return t.reporterUid;
    case 'reporterRole': return env.users.find((u) => u.uid === t.reporterUid)?.role ?? '';
    case 'tags': return t.tags;
    case 'title': return t.title;
    case 'description': return t.description;
    case 'text': return `${t.title}\n${t.description}`;
    case 'hoursOpen': return (clock.now() - Date.parse(t.createdAt)) / 3600_000;
  }
  if (field.startsWith('field.')) return t.fields?.[field.slice(6)];
  return undefined;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length);
const lc = (v: unknown) => String(v ?? '').toLowerCase();

export function condMatches(c: Condition, t: Ticket, env: Env): boolean {
  const v = fieldValue(t, c.field, env);
  const want = c.value ?? '';
  const equal = () => (Array.isArray(v) ? v.map(lc).includes(lc(want)) : typeof v === 'boolean' ? String(v) === want : typeof v === 'number' ? v === Number(want) : lc(v) === lc(want));
  switch (c.op) {
    case 'eq': return equal();
    case 'neq': return !equal();
    case 'contains': return Array.isArray(v) ? v.map(lc).includes(lc(want)) : lc(v).includes(lc(want));
    case 'notcontains': return !(Array.isArray(v) ? v.map(lc).includes(lc(want)) : lc(v).includes(lc(want)));
    case 'gt': return Number(v) > Number(want);
    case 'lt': return Number(v) < Number(want);
    case 'empty': return isEmpty(v);
    case 'notempty': return !isEmpty(v);
  }
  return false;
}

export function conditionsMatch(rule: Pick<Rule, 'conditions' | 'match'>, t: Ticket, env: Env): boolean {
  if (!rule.conditions.length) return true;
  return rule.match === 'any' ? rule.conditions.some((c) => condMatches(c, t, env)) : rule.conditions.every((c) => condMatches(c, t, env));
}

// ---------- Platzhalter ----------

export function fillTemplate(text: string, t: Ticket, env: Env): string {
  const user = (uid?: string) => env.users.find((u) => u.uid === uid);
  const vars: Record<string, string> = {
    'ticket.key': t.key,
    'ticket.title': t.title,
    'ticket.priority': String(t.priority),
    'ticket.status': statusOf(workflowOf(env, t), t.statusId)?.name ?? t.statusId,
    'ticket.type': env.types.get(t.typeUid)?.name ?? '',
    'reporter.name': user(t.reporterUid)?.name ?? '',
    'assignee.name': user(t.assigneeUid)?.name ?? L('niemand', 'nobody'),
  };
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k: string) => (k in vars ? vars[k] : k.startsWith('field.') ? String(t.fields?.[k.slice(6)] ?? '') : m));
}

// ---------- Zuweisung ----------

/** Wer kommt für eine Gruppe in Frage? (aktive Bearbeiter/Admins; ohne Gruppe: alle) */
export function candidates(env: Env, groupUid?: string): User[] {
  return env.users.filter((u) => u.active && isStaff(u) && (!groupUid || u.groups.includes(groupUid))).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Reihum: wer am längsten kein neues Ticket bekommen hat (berechnet aus den synchronisierten Tickets,
 * daher auf allen Geräten gleich). Geringste Last: wenigste offene Tickets, bei Gleichstand reihum.
 */
export async function pickAssignee(mode: 'roundrobin' | 'leastload', env: Env, d: AppDB, groupUid?: string, exclude?: string): Promise<string | undefined> {
  const people = candidates(env, groupUid);
  if (!people.length) return undefined;
  const tickets = await d.tickets.filter((t) => !t.deleted && !!t.assigneeUid).toArray();
  const lastGot = new Map<string, string>();
  const load = new Map<string, number>();
  for (const t of tickets) {
    if (t.uid === exclude) continue;
    const a = t.assigneeUid!;
    if ((lastGot.get(a) ?? '') < t.createdAt) lastGot.set(a, t.createdAt);
    if (categoryIn(env, t) !== 'done') load.set(a, (load.get(a) ?? 0) + 1);
  }
  const sorted = [...people].sort((a, b) => {
    if (mode === 'leastload') {
      const l = (load.get(a.uid) ?? 0) - (load.get(b.uid) ?? 0);
      if (l) return l;
    }
    return (lastGot.get(a.uid) ?? '').localeCompare(lastGot.get(b.uid) ?? '') || a.name.localeCompare(b.name);
  });
  return sorted[0].uid;
}

// ---------- Aktionen ----------

export function describeAction(a: Action, env: Env): string {
  const user = (uid?: string) => env.users.find((u) => u.uid === uid)?.name ?? '?';
  switch (a.kind) {
    case 'set': return L(`${a.field} = ${a.value}`, `${a.field} = ${a.value}`);
    case 'assign': return a.mode === 'user' ? L(`zuweisen an ${user(a.userUid)}`, `assign to ${user(a.userUid)}`) : a.mode === 'none' ? L('Zuweisung entfernen', 'unassign') : a.mode === 'roundrobin' ? L('reihum zuweisen', 'assign round-robin') : L('nach Last zuweisen', 'assign by load');
    case 'status': return L(`Status → ${a.statusId}`, `status → ${a.statusId}`);
    case 'tag': return (a.op === 'add' ? '+' : '−') + a.tag;
    case 'comment': return a.internal ? L('interne Notiz', 'internal note') : L('Kommentar', 'comment');
    case 'notify': return L('benachrichtigen', 'notify');
    case 'followup': return L('Folgeticket', 'follow-up ticket');
  }
}

async function applyAction(a: Action, uid: string, rule: Rule, env: Env, d: AppDB, chain: Chain): Promise<void> {
  const actor: Actor = { rule };
  const t = await d.tickets.get(uid);
  if (!t || t.deleted) return;
  switch (a.kind) {
    case 'set': {
      if (a.field === 'priority') await updateTicket(uid, { priority: Math.min(4, Math.max(1, Number(a.value) || 3)) as Ticket['priority'] }, actor, d, chain);
      else if (a.field === 'group') await updateTicket(uid, { groupUid: a.value || undefined }, actor, d, chain);
      else if (a.field === 'type' && env.types.has(a.value)) await updateTicket(uid, { typeUid: a.value }, actor, d, chain);
      else if (a.field === 'dueInH') await updateTicket(uid, { dueAt: new Date(clock.now() + Number(a.value) * 3600_000).toISOString() }, actor, d, chain);
      else if (a.field.startsWith('field.')) {
        const def = env.types.get(t.typeUid)?.fields.find((f) => f.id === a.field.slice(6));
        const v = def?.kind === 'checkbox' ? a.value === 'true' : def?.kind === 'number' ? Number(a.value) : a.value;
        await updateTicket(uid, { fields: { [a.field.slice(6)]: v } }, actor, d, chain);
      }
      return;
    }
    case 'assign': {
      if (a.mode === 'none') return void (await updateTicket(uid, { assigneeUid: undefined }, actor, d, chain));
      const who = a.mode === 'user' ? a.userUid : await pickAssignee(a.mode, env, d, a.groupUid ?? t.groupUid, uid);
      const patch: Parameters<typeof updateTicket>[1] = {};
      if (who) patch.assigneeUid = who;
      if (a.groupUid) patch.groupUid = a.groupUid;
      await updateTicket(uid, patch, actor, d, chain);
      return;
    }
    case 'status':
      if (statusOf(workflowOf(env, t), a.statusId) && t.statusId !== a.statusId) await setStatus(uid, a.statusId, actor, d, chain);
      return;
    case 'tag': {
      const tags = a.op === 'add' ? [...new Set([...t.tags, a.tag])] : t.tags.filter((x) => x !== a.tag);
      await updateTicket(uid, { tags }, actor, d, chain);
      return;
    }
    case 'comment':
      await addComment(uid, fillTemplate(a.text, t, env), a.internal, actor, d, chain);
      return;
    case 'notify': {
      const to =
        a.target === 'assignee' ? [t.assigneeUid ?? '']
        : a.target === 'reporter' ? [t.reporterUid]
        : a.target === 'user' ? [a.userUid ?? '']
        : a.target === 'group' ? candidates(env, t.groupUid).map((u) => u.uid)
        : env.users.filter((u) => u.active && u.role === 'admin').map((u) => u.uid);
      await notify(uid, to, fillTemplate(a.text, t, env), actor, d);
      return;
    }
    case 'followup': {
      const typeUid = a.typeUid && env.types.has(a.typeUid) ? a.typeUid : t.typeUid;
      await createTicket(
        { typeUid, title: fillTemplate(a.title, t, env), description: L(`Folgeticket zu ${t.key}: ${t.title}`, `Follow-up to ${t.key}: ${t.title}`), reporterUid: t.reporterUid, groupUid: t.groupUid, tags: [`von:${t.key}`] },
        actor, d, chain,
      );
      return;
    }
  }
}

async function activeRules(d: AppDB): Promise<Rule[]> {
  return (await d.rules.orderBy('order').toArray()).filter((r) => r.active);
}

/** Wendet die Aktionen einer Regel an (Teil einer Ereigniskette). */
async function fire(rule: Rule, ticketUid: string, env: Env, d: AppDB, chain: Chain): Promise<void> {
  chain.fired.add(rule.uid);
  const t = await d.tickets.get(ticketUid);
  chain.log.push({ rule: rule.name, ticket: t?.key ?? ticketUid, actions: rule.actions.map((a) => describeAction(a, env)) });
  chain.depth++;
  try {
    for (const a of rule.actions) await applyAction(a, ticketUid, rule, env, d, chain);
  } finally {
    chain.depth--;
  }
}

/** Ein Ereignis an alle passenden Regeln geben. */
export async function dispatch(ev: RuleEvent, d: AppDB, chain: Chain): Promise<void> {
  if (rulesSwitch.off || chain.depth >= MAX_DEPTH) return;
  const rules = await activeRules(d);
  if (!rules.length) return;
  const env = await loadEnv(d);
  for (const r of rules) {
    if (chain.fired.has(r.uid) || !triggerMatches(r.trigger, ev)) continue;
    const t = await d.tickets.get(ev.ticket.uid);
    if (!t || t.deleted || !conditionsMatch(r, t, env)) continue;
    await fire(r, t.uid, env, d, chain);
    if (r.stop) break;
  }
}

/** Testlauf: Würde die Regel für dieses Ticket greifen? (ohne Änderungen) */
export function dryRun(rule: Rule, t: Ticket, env: Env): { matches: boolean; failed: Condition[]; actions: string[] } {
  const failed = rule.conditions.filter((c) => !condMatches(c, t, env));
  const matches = rule.match === 'any' ? !rule.conditions.length || failed.length < rule.conditions.length : !failed.length;
  return { matches, failed, actions: rule.actions.map((a) => describeAction(a, env)) };
}

// ---------- Zeitgesteuerte Regeln ----------

function hash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619);
    h2 = Math.imul(h2 ^ s.charCodeAt(i), 2246822519);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

/** Zeitfenster-Kennung, für die eine zeitbasierte Regel höchstens einmal feuert – oder null (nicht fällig). */
export function timeSlot(rule: Rule, t: Ticket, env: Env, sla: Awaited<ReturnType<typeof getSettings>>['sla'], now: number): string | null {
  const cat = categoryIn(env, t);
  switch (rule.trigger.kind) {
    case 'sla.warning':
    case 'sla.breached': {
      if (cat === 'done') return null;
      const info = slaInfo(t, sla, cat === 'waiting', false, now);
      const want = rule.trigger.kind === 'sla.warning' ? 'warning' : 'breached';
      for (const [name, c] of [['response', info.response], ['resolve', info.resolve]] as const) {
        if (c.state === want || (want === 'warning' && c.state === 'breached')) return `${name}|${t.priority}|${want}`;
      }
      return null;
    }
    case 'ticket.idle': {
      const h = rule.trigger.hours ?? 24;
      return now - Date.parse(t.lastActivityAt) >= h * 3600_000 ? t.lastActivityAt : null;
    }
    case 'schedule': {
      const [hh, mm] = (rule.trigger.time ?? '08:00').split(':').map(Number);
      const d = new Date(now);
      const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm || 0).getTime();
      return now >= at ? `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` : null;
    }
  }
  return null;
}

/** Prüft alle zeitbasierten Regeln (läuft minütlich). Liefert die Anzahl ausgelöster Regeln. */
export async function runTimeRules(d: AppDB, now = Date.now()): Promise<number> {
  if (rulesSwitch.off) return 0;
  const rules = (await activeRules(d)).filter((r) => TIME_TRIGGERS.includes(r.trigger.kind));
  if (!rules.length) return 0;
  const env = await loadEnv(d);
  const settings = await getSettings(d);
  const tickets = await d.tickets.filter((t) => !t.deleted).toArray();
  let count = 0;
  for (const r of rules) {
    for (const t0 of tickets) {
      const t = await d.tickets.get(t0.uid);
      if (!t || t.deleted) continue;
      const slot = timeSlot(r, t, env, settings.sla, now);
      if (!slot) continue;
      const markerUid = 'm-' + hash(`${r.uid}|${t.uid}|${slot}`);
      if (await d.events.get(markerUid)) continue;
      if (!conditionsMatch(r, t, env)) continue;
      await d.events.put({ uid: markerUid, ticketUid: t.uid, at: new Date(now).toISOString(), by: 'system', kind: 'marker', ruleUid: r.uid, ruleName: r.name, text: slot });
      await fire(r, t.uid, env, d, newChain());
      count++;
    }
  }
  return count;
}
