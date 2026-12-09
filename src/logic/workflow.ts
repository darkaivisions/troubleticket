// Workflow-Logik: erlaubte Übergänge, Pflichtangaben, Prüfung eines Workflows, automatisches Layout.
import { L } from '../i18n';
import type { Ticket, TicketType, User, WfStatus, WfTransition, Workflow } from '../db/schema';
import { isOwn, isStaff } from './permissions';

export const CATEGORY_NAMES: Record<WfStatus['category'], string> = {
  new: L('Neu', 'New'),
  open: L('In Arbeit', 'In progress'),
  waiting: L('Wartend', 'Waiting'),
  done: L('Erledigt', 'Done'),
};

export const statusOf = (wf: Workflow | undefined, id: string): WfStatus | undefined => wf?.statuses.find((s) => s.id === id);

/** Darf dieser Benutzer den Übergang grundsätzlich ausführen (Rolle)? */
export function roleAllows(tr: WfTransition, user: User, ticket?: Ticket): boolean {
  if (!user.active || user.role === 'viewer') return false;
  if (user.role === 'admin') return true;
  if (user.role === 'reporter' && ticket && !isOwn(user, ticket)) return false;
  return tr.roles.length ? tr.roles.includes(user.role) : isStaff(user);
}

/** Übergänge, die vom aktuellen Status des Tickets aus für den Benutzer möglich sind. */
export function allowedTransitions(wf: Workflow, ticket: Ticket, user: User): WfTransition[] {
  return wf.transitions.filter((t) => (t.from === ticket.statusId || t.from === '*') && t.to !== ticket.statusId && !!statusOf(wf, t.to) && roleAllows(t, user, ticket));
}

/** Findet einen Übergang zwischen zwei Status (für Drag & Drop im Board). */
export function transitionBetween(wf: Workflow, ticket: Ticket, to: string, user: User): WfTransition | undefined {
  return allowedTransitions(wf, ticket, user).find((t) => t.to === to);
}

export function fieldFilled(ticket: Ticket, id: string): boolean {
  if (id === 'assignee') return !!ticket.assigneeUid;
  if (id === 'group') return !!ticket.groupUid;
  if (id === 'dueAt') return !!ticket.dueAt;
  const v = ticket.fields?.[id];
  return !(v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length));
}

export function fieldLabel(id: string, type?: TicketType): string {
  if (id === 'assignee') return L('Bearbeiter', 'Assignee');
  if (id === 'group') return L('Gruppe', 'Group');
  if (id === 'dueAt') return L('Fälligkeit', 'Due date');
  return type?.fields.find((f) => f.id === id)?.label ?? id;
}

/** Was fehlt noch für diesen Übergang? (leer = alles da) */
export function missingFor(tr: WfTransition, ticket: Ticket, type: TicketType | undefined, input: { comment?: string } = {}): string[] {
  const out: string[] = [];
  for (const f of tr.requiredFields) {
    if (f === 'assignee' && tr.assignSelf) continue;
    if (!fieldFilled(ticket, f)) out.push(fieldLabel(f, type));
  }
  if (tr.requireComment && !input.comment?.trim()) out.push(L('Kommentar', 'Comment'));
  return out;
}

export interface Validation {
  errors: string[];
  warnings: string[];
}

/** Prüft einen Workflow auf Fehler (verhindern das Speichern) und Hinweise. */
export function validateWorkflow(wf: Workflow): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Set(wf.statuses.map((s) => s.id));
  const name = (id: string) => statusOf(wf, id)?.name ?? id;
  if (!wf.statuses.length) errors.push(L('Der Workflow braucht mindestens einen Status.', 'The workflow needs at least one status.'));
  if (!ids.has(wf.initial)) errors.push(L('Es ist kein gültiger Startstatus gewählt.', 'No valid start status is selected.'));
  if (!wf.statuses.some((s) => s.category === 'done')) errors.push(L('Mindestens ein Status muss die Kategorie „Erledigt“ haben.', 'At least one status must have the category “Done”.'));
  const names = new Set<string>();
  for (const s of wf.statuses) {
    if (!s.name.trim()) errors.push(L('Ein Status hat keinen Namen.', 'A status has no name.'));
    if (names.has(s.name.trim().toLowerCase())) errors.push(L(`Der Statusname „${s.name}“ kommt doppelt vor.`, `The status name “${s.name}” is used twice.`));
    names.add(s.name.trim().toLowerCase());
  }
  for (const t of wf.transitions) {
    if ((t.from !== '*' && !ids.has(t.from)) || !ids.has(t.to)) errors.push(L(`Übergang „${t.name}“ zeigt auf einen gelöschten Status.`, `Transition “${t.name}” points to a deleted status.`));
    if (!t.name.trim()) warnings.push(L(`Ein Übergang nach „${name(t.to)}“ hat keinen Namen.`, `A transition to “${name(t.to)}” has no name.`));
  }
  if (errors.length) return { errors, warnings };
  // Erreichbarkeit ab Start
  const reach = new Set([wf.initial]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of wf.transitions) {
      if ((t.from === '*' || reach.has(t.from)) && !reach.has(t.to)) {
        reach.add(t.to);
        grew = true;
      }
    }
  }
  for (const s of wf.statuses) if (!reach.has(s.id)) warnings.push(L(`„${s.name}“ ist vom Start aus nicht erreichbar.`, `“${s.name}” cannot be reached from the start.`));
  // Sackgassen: Status ohne Ausgang, die nicht erledigt sind
  for (const s of wf.statuses) {
    if (s.category === 'done') continue;
    if (!wf.transitions.some((t) => t.from === s.id || (t.from === '*' && t.to !== s.id))) warnings.push(L(`„${s.name}“ ist eine Sackgasse (kein Übergang hinaus).`, `“${s.name}” is a dead end (no outgoing transition).`));
  }
  if (!wf.statuses.filter((s) => s.category === 'done').some((s) => reach.has(s.id))) warnings.push(L('Kein erledigter Status ist erreichbar – Tickets könnten nie abgeschlossen werden.', 'No done status is reachable – tickets could never be completed.'));
  return { errors, warnings };
}

/** Ordnet die Status in Spalten nach Abstand vom Start an. */
export function autoLayout(wf: Workflow): Workflow {
  const depth = new Map<string, number>([[wf.initial, 0]]);
  const queue = [wf.initial];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const t of wf.transitions) {
      if (t.from !== cur || depth.has(t.to)) continue;
      depth.set(t.to, depth.get(cur)! + 1);
      queue.push(t.to);
    }
  }
  let max = Math.max(0, ...depth.values());
  for (const s of wf.statuses) if (!depth.has(s.id)) depth.set(s.id, ++max);
  const rows = new Map<number, number>();
  const statuses = wf.statuses.map((s) => {
    const d = depth.get(s.id)!;
    const r = rows.get(d) ?? 0;
    rows.set(d, r + 1);
    return { ...s, x: 60 + d * 220, y: 60 + r * 110 };
  });
  return { ...wf, statuses };
}

/** Neue, eindeutige Status-ID aus einem Namen. */
export function slugId(name: string, taken: Iterable<string>): string {
  const base = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'status';
  const set = new Set(taken);
  let id = base;
  for (let i = 2; set.has(id); i++) id = `${base}-${i}`;
  return id;
}
