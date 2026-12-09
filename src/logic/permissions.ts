// Rechte je Rolle. Die Oberfläche fragt ausschließlich can(...) – so bleibt die Matrix an einer Stelle.
// Hinweis: Das ist Ordnung im Team, keine Zugriffssicherheit (alle Daten liegen auf jedem Gerät).
import { L } from '../i18n';
import type { Role, Ticket, User } from '../db/schema';

export type Perm =
  | 'ticket.viewAll' // alle Tickets sehen (sonst nur eigene)
  | 'ticket.create'
  | 'ticket.edit' // Felder, Titel, Beschreibung, Priorität
  | 'ticket.assign'
  | 'ticket.comment' // öffentlicher Kommentar
  | 'ticket.note' // interne Notiz lesen/schreiben
  | 'ticket.delete'
  | 'ticket.bulk'
  | 'admin';

export const ROLES: Record<Role, { name: string; desc: string }> = {
  admin: { name: L('Admin', 'Admin'), desc: L('Alles, inkl. Benutzer, Workflows, Regeln und Einstellungen', 'Everything, incl. users, workflows, rules and settings') },
  agent: { name: L('Bearbeiter', 'Agent'), desc: L('Bearbeitet alle Tickets, interne Notizen', 'Works on all tickets, internal notes') },
  reporter: { name: L('Melder', 'Reporter'), desc: L('Meldet Tickets, sieht und kommentiert nur eigene', 'Reports tickets, sees and comments only own ones') },
  viewer: { name: L('Leser', 'Viewer'), desc: L('Sieht alle Tickets, ändert nichts', 'Sees all tickets, changes nothing') },
};

const MATRIX: Record<Role, Perm[]> = {
  admin: ['ticket.viewAll', 'ticket.create', 'ticket.edit', 'ticket.assign', 'ticket.comment', 'ticket.note', 'ticket.delete', 'ticket.bulk', 'admin'],
  agent: ['ticket.viewAll', 'ticket.create', 'ticket.edit', 'ticket.assign', 'ticket.comment', 'ticket.note', 'ticket.bulk'],
  reporter: ['ticket.create', 'ticket.comment'],
  viewer: ['ticket.viewAll'],
};

export const isOwn = (user: User, t: Ticket) => t.reporterUid === user.uid || t.createdBy === user.uid;
export const isStaff = (user: User | undefined | null) => !!user && (user.role === 'admin' || user.role === 'agent');

export function can(user: User | null | undefined, perm: Perm, ticket?: Ticket): boolean {
  if (!user || !user.active) return false;
  if (!MATRIX[user.role].includes(perm)) return false;
  // Melder handeln nur an eigenen Tickets (Sichtbarkeit regelt canView)
  if (ticket && user.role === 'reporter' && !isOwn(user, ticket)) return false;
  return true;
}

export function canView(user: User | null | undefined, t: Ticket): boolean {
  if (!user || !user.active || t.deleted) return false;
  return MATRIX[user.role].includes('ticket.viewAll') || isOwn(user, t);
}
