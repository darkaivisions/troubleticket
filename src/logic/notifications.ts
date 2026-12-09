// Benachrichtigungen werden aus der (synchronisierten) Aktivität abgeleitet:
// Regel-Benachrichtigungen, @Erwähnungen, Zuweisungen an mich, Antworten auf meine Tickets.
// „Gelesen“ ist nur auf diesem Gerät gespeichert.
import { L } from '../i18n';
import { db, type AppDB, type Ticket, type TicketEvent, type User } from '../db/schema';

export interface Notice {
  event: TicketEvent;
  ticket: Ticket;
  text: string;
  unread: boolean;
}

const seenKey = (uid: string) => `notifSeen:${uid}`;
export async function seenAt(user: User, d: AppDB = db): Promise<string> {
  return (await d.meta.get(seenKey(user.uid)))?.value ?? user.createdAt;
}
export async function markAllSeen(user: User, d: AppDB = db): Promise<void> {
  await d.meta.put({ key: seenKey(user.uid), value: new Date().toISOString() });
  window.dispatchEvent(new CustomEvent('notices-changed'));
}

/** Betrifft dieses Ereignis den Benutzer (und stammt nicht von ihm selbst)? */
export function concerns(e: TicketEvent, t: Ticket, user: User): string | null {
  if (e.by === user.uid) return null;
  if (e.kind === 'notify' && e.to?.includes(user.uid)) return e.text ?? '';
  if ((e.kind === 'comment' || e.kind === 'note' || e.kind === 'created') && e.to?.includes(user.uid)) return L('hat dich erwähnt', 'mentioned you');
  if (e.changes?.some((c) => c.field === 'assignee' && c.to === user.uid)) return L('dir zugewiesen', 'assigned to you');
  if (e.kind === 'comment' && t.reporterUid === user.uid) return L('neuer Kommentar zu deiner Meldung', 'new comment on your ticket');
  if (e.kind === 'comment' && t.assigneeUid === user.uid && e.by === t.reporterUid) return L('Antwort des Melders', 'reply from reporter');
  if (e.kind === 'status' && t.reporterUid === user.uid) return L('Status deiner Meldung geändert', 'status of your ticket changed');
  return null;
}

export async function noticesFor(user: User, limit = 50, d: AppDB = db): Promise<Notice[]> {
  const since = await seenAt(user, d);
  const horizon = new Date(Date.now() - 30 * 86400_000).toISOString();
  const events = await d.events.where('at').above(horizon).reverse().sortBy('at');
  const tickets = new Map<string, Ticket | undefined>();
  const out: Notice[] = [];
  for (const e of events) {
    if (e.kind === 'marker' || (e.kind === 'created' && !e.to?.includes(user.uid))) continue;
    if (!tickets.has(e.ticketUid)) tickets.set(e.ticketUid, await d.tickets.get(e.ticketUid));
    const t = tickets.get(e.ticketUid);
    if (!t || t.deleted) continue;
    if (e.kind === 'note' && user.role === 'reporter') continue;
    const text = concerns(e, t, user);
    if (text === null) continue;
    out.push({ event: e, ticket: t, text, unread: e.at > since });
    if (out.length >= limit) break;
  }
  return out;
}
