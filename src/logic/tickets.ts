// Einzige Schreibstelle für Tickets. Jede Änderung erzeugt einen Eintrag in der Aktivität (events)
// und stößt die Regel-Engine an.
import { L } from '../i18n';
import { db, newUid, type AppDB, type Change, type Priority, type Rule, type Ticket, type TicketEvent, type TicketType, type User, type Workflow } from '../db/schema';
import { getSettings } from '../db/seed';
import { dispatch, newChain, type Chain } from './rules';
import { businessMs } from './sla';
import { allowedTransitions, missingFor, statusOf } from './workflow';
import { can, isStaff } from './permissions';

/** Wer handelt: ein Benutzer oder eine Regel (dann by = 'system'). */
export interface Actor {
  user?: User;
  rule?: Rule;
}
export const actorUid = (a: Actor) => a.user?.uid ?? 'system';

export class TicketError extends Error {}

export interface Env {
  types: Map<string, TicketType>;
  workflows: Map<string, Workflow>;
  users: User[];
}
export async function loadEnv(d: AppDB = db): Promise<Env> {
  const [types, workflows, users] = await Promise.all([d.types.toArray(), d.workflows.toArray(), d.users.toArray()]);
  return { types: new Map(types.map((t) => [t.uid, t])), workflows: new Map(workflows.map((w) => [w.uid, w])), users };
}
export const workflowOf = (env: Pick<Env, 'types' | 'workflows'>, t: Pick<Ticket, 'typeUid'>) => env.workflows.get(env.types.get(t.typeUid)?.workflowUid ?? '');
export const categoryIn = (env: Pick<Env, 'types' | 'workflows'>, t: Pick<Ticket, 'typeUid' | 'statusId'>) => statusOf(workflowOf(env, t), t.statusId)?.category ?? 'open';

const nowIso = () => new Date().toISOString();

// ---------- Ticketnummern: <Gerätekürzel>-<laufende Nummer> ----------

export async function devicePrefix(d: AppDB = db): Promise<string> {
  return (await d.meta.get('devicePrefix'))?.value || 'T';
}
export async function nextKey(d: AppDB = db): Promise<string> {
  const prefix = await devicePrefix(d);
  const counter = Number((await d.meta.get(`keyCounter:${prefix}`))?.value ?? 0);
  let max = counter;
  await d.tickets.where('key').startsWith(`${prefix}-`).each((t) => {
    const n = Number(t.key.slice(prefix.length + 1));
    if (Number.isFinite(n) && n > max) max = n;
  });
  await d.meta.put({ key: `keyCounter:${prefix}`, value: String(max + 1) });
  return `${prefix}-${max + 1}`;
}

// ---------- Aktivität ----------

async function addEvent(d: AppDB, e: Omit<TicketEvent, 'uid' | 'at'> & { at?: string }, actor: Actor): Promise<TicketEvent> {
  const ev: TicketEvent = { uid: newUid(), at: e.at ?? nowIso(), ...e, ...(actor.rule ? { ruleUid: actor.rule.uid, ruleName: actor.rule.name } : {}) };
  await d.events.put(ev);
  return ev;
}

/** @Erwähnungen: Kürzel, Vorname oder Name ohne Leerzeichen. */
export function findMentions(text: string, users: User[]): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/@([\p{L}\d._-]+)/gu)) {
    const w = m[1].toLowerCase();
    const u = users.find((x) => x.active && (x.initials.toLowerCase() === w || x.name.toLowerCase().replace(/\s+/g, '') === w || x.name.toLowerCase().split(/\s+/)[0] === w));
    if (u) out.add(u.uid);
  }
  return [...out];
}

// ---------- Anlegen ----------

export interface NewTicket {
  typeUid: string;
  title: string;
  description?: string;
  priority?: Priority;
  reporterUid?: string;
  assigneeUid?: string;
  groupUid?: string;
  tags?: string[];
  fields?: Record<string, unknown>;
  dueAt?: string;
}

export async function createTicket(input: NewTicket, actor: Actor, d: AppDB = db, chain: Chain = newChain()): Promise<Ticket> {
  if (actor.user && !can(actor.user, 'ticket.create')) throw new TicketError(L('Keine Berechtigung zum Anlegen.', 'Not allowed to create tickets.'));
  const env = await loadEnv(d);
  const type = env.types.get(input.typeUid);
  const wf = type && env.workflows.get(type.workflowUid);
  if (!type || !wf) throw new TicketError(L('Unbekannter Ticket-Typ.', 'Unknown ticket type.'));
  if (!input.title.trim()) throw new TicketError(L('Bitte einen Titel angeben.', 'Please enter a title.'));
  for (const f of type.fields) {
    const v = input.fields?.[f.id];
    if (f.required && (v === undefined || v === '' || v === null || (Array.isArray(v) && !v.length))) throw new TicketError(L(`Pflichtfeld „${f.label}“ fehlt.`, `Required field “${f.label}” is missing.`));
  }
  const at = nowIso();
  const staffCreates = actor.user && isStaff(actor.user);
  const t: Ticket = {
    uid: newUid(),
    key: await nextKey(d),
    typeUid: type.uid,
    title: input.title.trim(),
    description: input.description?.trim() ?? '',
    statusId: wf.initial,
    priority: input.priority ?? type.defaultPriority,
    reporterUid: input.reporterUid ?? actorUid(actor),
    ...(staffCreates && input.assigneeUid ? { assigneeUid: input.assigneeUid } : {}),
    ...(input.groupUid ?? type.defaultGroupUid ? { groupUid: input.groupUid ?? type.defaultGroupUid } : {}),
    tags: input.tags ?? [],
    fields: input.fields ?? {},
    ...(input.dueAt ? { dueAt: input.dueAt } : {}),
    createdAt: at,
    createdBy: actorUid(actor),
    lastActivityAt: at,
  };
  await d.tickets.put(t);
  const mentions = t.description ? findMentions(t.description, await d.users.toArray()).filter((u) => u !== actor.user?.uid) : [];
  await addEvent(d, { ticketUid: t.uid, by: actorUid(actor), kind: 'created', ...(mentions.length ? { to: mentions } : {}) }, actor);
  await dispatch({ kind: 'ticket.created', ticket: t, actor }, d, chain);
  return (await d.tickets.get(t.uid))!;
}

// ---------- Ändern ----------

export type TicketPatch = Partial<Pick<Ticket, 'title' | 'description' | 'priority' | 'assigneeUid' | 'groupUid' | 'tags' | 'dueAt' | 'typeUid'>> & { fields?: Record<string, unknown> };

const eq = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function diff(before: Ticket, patch: TicketPatch): Change[] {
  const out: Change[] = [];
  const map: [keyof TicketPatch, string][] = [['title', 'title'], ['description', 'description'], ['priority', 'priority'], ['assigneeUid', 'assignee'], ['groupUid', 'group'], ['tags', 'tags'], ['dueAt', 'dueAt'], ['typeUid', 'type']];
  for (const [k, field] of map) if (k in patch && !eq(before[k as keyof Ticket], patch[k])) out.push({ field, from: before[k as keyof Ticket] ?? null, to: patch[k] ?? null });
  if (patch.fields) for (const [id, v] of Object.entries(patch.fields)) if (!eq(before.fields?.[id], v)) out.push({ field: `field.${id}`, from: before.fields?.[id] ?? null, to: v ?? null });
  return out;
}

export async function updateTicket(uid: string, patch: TicketPatch, actor: Actor, d: AppDB = db, chain: Chain = newChain()): Promise<Ticket> {
  const before = await d.tickets.get(uid);
  if (!before || before.deleted) throw new TicketError(L('Ticket nicht gefunden.', 'Ticket not found.'));
  if (actor.user) {
    const onlyAssign = Object.keys(patch).every((k) => k === 'assigneeUid' || k === 'groupUid');
    if (!can(actor.user, onlyAssign ? 'ticket.assign' : 'ticket.edit', before)) throw new TicketError(L('Keine Berechtigung.', 'Not allowed.'));
  }
  const changes = diff(before, patch);
  if (!changes.length) return before;
  const at = nowIso();
  const next: Ticket = { ...before, ...patch, fields: patch.fields ? { ...before.fields, ...patch.fields } : before.fields, lastActivityAt: at };
  for (const k of ['assigneeUid', 'groupUid', 'dueAt'] as const) if (k in patch && !patch[k]) delete next[k];
  // Typwechsel: gibt es den Status im neuen Workflow nicht, beginnt das Ticket dort am Start
  if (patch.typeUid && patch.typeUid !== before.typeUid) {
    const env = await loadEnv(d);
    const wf = workflowOf(env, next);
    if (wf && !statusOf(wf, next.statusId)) {
      changes.push({ field: 'status', from: before.statusId, to: wf.initial });
      next.statusId = wf.initial;
    }
  }
  await d.tickets.put(next);
  await addEvent(d, { ticketUid: uid, by: actorUid(actor), kind: 'change', changes, at }, actor);
  await dispatch({ kind: 'ticket.updated', ticket: next, before, changes, actor }, d, chain);
  if (changes.some((c) => c.field === 'assignee') && next.assigneeUid) {
    await dispatch({ kind: 'ticket.assigned', ticket: (await d.tickets.get(uid))!, before, changes, actor }, d, chain);
  }
  return (await d.tickets.get(uid))!;
}

// ---------- Status ----------

/** Status setzen inkl. SLA-Pause, Lösungszeitpunkt und Erstreaktion. Prüft keine Rechte (das macht transition). */
export async function setStatus(uid: string, to: string, actor: Actor, d: AppDB = db, chain: Chain = newChain(), extra: Partial<Ticket> = {}): Promise<Ticket> {
  const before = await d.tickets.get(uid);
  if (!before || before.deleted) throw new TicketError(L('Ticket nicht gefunden.', 'Ticket not found.'));
  if (before.statusId === to) return before;
  const env = await loadEnv(d);
  const wf = workflowOf(env, before);
  if (!statusOf(wf, to)) throw new TicketError(L('Diesen Status gibt es im Workflow nicht.', 'This status does not exist in the workflow.'));
  const oldCat = categoryIn(env, before);
  const newCat = statusOf(wf, to)!.category;
  const now = Date.now();
  const at = new Date(now).toISOString();
  const settings = await getSettings(d);
  const next: Ticket = { ...before, ...extra, statusId: to, lastActivityAt: at };
  if (oldCat === 'waiting' && newCat !== 'waiting' && before.slaPausedSince) {
    next.slaPausedMs = (before.slaPausedMs ?? 0) + businessMs(Date.parse(before.slaPausedSince), now, settings.sla.business);
    delete next.slaPausedSince;
  }
  if (newCat === 'waiting' && oldCat !== 'waiting') next.slaPausedSince = at;
  if (newCat === 'done' && oldCat !== 'done') next.resolvedAt = at;
  if (newCat !== 'done' && oldCat === 'done') delete next.resolvedAt;
  if (!next.firstResponseAt && actor.user && isStaff(actor.user) && actor.user.uid !== before.reporterUid) next.firstResponseAt = at;
  await d.tickets.put(next);
  const changes: Change[] = [{ field: 'status', from: before.statusId, to }];
  if (extra.assigneeUid && extra.assigneeUid !== before.assigneeUid) changes.push({ field: 'assignee', from: before.assigneeUid ?? null, to: extra.assigneeUid });
  await addEvent(d, { ticketUid: uid, by: actorUid(actor), kind: 'status', changes, at }, actor);
  await dispatch({ kind: 'status.changed', ticket: next, before, from: before.statusId, to, changes, actor }, d, chain);
  return (await d.tickets.get(uid))!;
}

/** Übergang durch einen Benutzer: prüft Rolle und Pflichtangaben, Kommentar wird mitgespeichert. */
export async function transition(uid: string, transitionId: string, input: { comment?: string; internal?: boolean }, actor: Actor & { user: User }, d: AppDB = db): Promise<Ticket> {
  const t = await d.tickets.get(uid);
  if (!t || t.deleted) throw new TicketError(L('Ticket nicht gefunden.', 'Ticket not found.'));
  const env = await loadEnv(d);
  const wf = workflowOf(env, t);
  const tr = wf && allowedTransitions(wf, t, actor.user).find((x) => x.id === transitionId);
  if (!wf || !tr) throw new TicketError(L('Dieser Schritt ist hier nicht erlaubt.', 'This step is not allowed here.'));
  const missing = missingFor(tr, t, env.types.get(t.typeUid), input);
  if (missing.length) throw new TicketError(L(`Noch erforderlich: ${missing.join(', ')}`, `Still required: ${missing.join(', ')}`));
  const chain = newChain();
  const extra: Partial<Ticket> = tr.assignSelf && !t.assigneeUid && isStaff(actor.user) ? { assigneeUid: actor.user.uid } : {};
  if (input.comment?.trim()) await addComment(uid, input.comment, !!input.internal, actor, d, chain, false);
  return setStatus(uid, tr.to, actor, d, chain, extra);
}

// ---------- Kommentare ----------

export async function addComment(uid: string, text: string, internal: boolean, actor: Actor, d: AppDB = db, chain: Chain = newChain(), fire = true): Promise<TicketEvent> {
  const t = await d.tickets.get(uid);
  if (!t || t.deleted) throw new TicketError(L('Ticket nicht gefunden.', 'Ticket not found.'));
  if (!text.trim()) throw new TicketError(L('Der Kommentar ist leer.', 'The comment is empty.'));
  if (actor.user && !can(actor.user, internal ? 'ticket.note' : 'ticket.comment', t)) throw new TicketError(L('Keine Berechtigung zum Kommentieren.', 'Not allowed to comment.'));
  const users = await d.users.toArray();
  const mentions = findMentions(text, users).filter((u) => u !== actor.user?.uid);
  const at = nowIso();
  const ev = await addEvent(d, { ticketUid: uid, by: actorUid(actor), kind: internal ? 'note' : 'comment', text: text.trim(), ...(mentions.length ? { to: mentions } : {}), at }, actor);
  const patch: Partial<Ticket> = { lastActivityAt: at };
  if (!internal && !t.firstResponseAt && actor.user && isStaff(actor.user) && actor.user.uid !== t.reporterUid) patch.firstResponseAt = at;
  await d.tickets.update(uid, patch);
  if (fire) {
    const after = (await d.tickets.get(uid))!;
    const byReporter = actor.user ? actor.user.uid === t.reporterUid || actor.user.role === 'reporter' : false;
    await dispatch({ kind: 'comment.added', ticket: after, actor, comment: { internal, byReporter, text: ev.text! } }, d, chain);
  }
  return ev;
}

/** Benachrichtigung (taucht bei den Empfängern auf, zählt nicht als Aktivität). */
export async function notify(uid: string, to: string[], text: string, actor: Actor, d: AppDB = db): Promise<void> {
  const rcpt = [...new Set(to)].filter(Boolean);
  if (!rcpt.length) return;
  await addEvent(d, { ticketUid: uid, by: actorUid(actor), kind: 'notify', to: rcpt, text }, actor);
}

/** Löschen = als gelöscht markieren (bleibt für den Abgleich im Team erhalten). */
export async function deleteTicket(uid: string, actor: Actor, d: AppDB = db): Promise<void> {
  const t = await d.tickets.get(uid);
  if (!t) return;
  if (actor.user && !can(actor.user, 'ticket.delete', t)) throw new TicketError(L('Keine Berechtigung zum Löschen.', 'Not allowed to delete.'));
  await d.tickets.put({ ...t, deleted: true });
  await addEvent(d, { ticketUid: uid, by: actorUid(actor), kind: 'change', changes: [{ field: 'deleted', from: false, to: true }] }, actor);
}

export async function restoreTicket(uid: string, actor: Actor, d: AppDB = db): Promise<void> {
  const t = await d.tickets.get(uid);
  if (!t) return;
  await d.tickets.put({ ...t, deleted: false });
  await addEvent(d, { ticketUid: uid, by: actorUid(actor), kind: 'change', changes: [{ field: 'deleted', from: true, to: false }] }, actor);
}
