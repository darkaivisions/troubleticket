// Datenmodell des Ticketsystems (IndexedDB über Dexie).
// Alle Datensätze, die im Team synchronisiert werden, haben eine geräteunabhängige Kennung (uid)
// und einen Änderungszeitpunkt (updatedAt) – Grundlage für den Drei-Wege-Abgleich im Cloud-Ordner.
import Dexie, { type Table } from 'dexie';
import type { StateCode } from '../calendar/states';

export type Role = 'admin' | 'agent' | 'reporter' | 'viewer';
export type Priority = 1 | 2 | 3 | 4; // 1 = kritisch … 4 = niedrig

export interface Synced {
  uid: string;
  updatedAt?: number;
}

export interface User extends Synced {
  name: string;
  initials: string;
  email?: string;
  role: Role;
  groups: string[];
  /** optionale PIN (PBKDF2) – Ordnung im Team, keine echte Zugriffssicherheit */
  pin?: { salt: string; hash: string };
  active: boolean;
  createdAt: string;
}

export interface Group extends Synced {
  name: string;
  color: number;
}

export type FieldKind = 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'date' | 'checkbox' | 'user';
export interface FieldDef {
  id: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  options?: string[];
}

export interface TicketType extends Synced {
  name: string;
  color: number;
  workflowUid: string;
  fields: FieldDef[];
  defaultPriority: Priority;
  defaultGroupUid?: string;
  order: number;
  archived?: boolean;
}

export type StatusCategory = 'new' | 'open' | 'waiting' | 'done';
export interface WfStatus {
  id: string;
  name: string;
  category: StatusCategory;
  /** Position im grafischen Editor */
  x: number;
  y: number;
}
export interface WfTransition {
  id: string;
  /** '*' = von jedem Status */
  from: string;
  to: string;
  name: string;
  /** leer = Bearbeiter und Admins */
  roles: Role[];
  /** Feld-IDs (eigene Felder oder 'assignee', 'group'), die vor dem Übergang gefüllt sein müssen */
  requiredFields: string[];
  requireComment?: boolean;
  /** beim Übergang den ausführenden Benutzer zuweisen, falls noch niemand zugewiesen ist */
  assignSelf?: boolean;
}
export interface Workflow extends Synced {
  name: string;
  statuses: WfStatus[];
  transitions: WfTransition[];
  initial: string;
}

export interface Ticket extends Synced {
  key: string;
  typeUid: string;
  title: string;
  description: string;
  statusId: string;
  priority: Priority;
  reporterUid: string;
  assigneeUid?: string;
  groupUid?: string;
  tags: string[];
  fields: Record<string, unknown>;
  dueAt?: string;
  createdAt: string;
  createdBy: string;
  lastActivityAt: string;
  firstResponseAt?: string;
  resolvedAt?: string;
  /** SLA: aufsummierte Wartezeit (ms Geschäftszeit) und Beginn der laufenden Wartezeit */
  slaPausedMs?: number;
  slaPausedSince?: string;
  deleted?: boolean;
}

export type EventKind = 'created' | 'comment' | 'note' | 'change' | 'status' | 'notify' | 'marker';
export interface Change {
  field: string;
  from: unknown;
  to: unknown;
}
export interface TicketEvent extends Synced {
  ticketUid: string;
  at: string;
  /** Benutzer-uid oder 'system' */
  by: string;
  kind: EventKind;
  text?: string;
  changes?: Change[];
  /** ausgelöst durch eine Regel */
  ruleUid?: string;
  ruleName?: string;
  /** Empfänger (Benachrichtigung, @Erwähnung) */
  to?: string[];
}

// ---------- Regeln ----------
export type TriggerKind =
  | 'ticket.created' | 'ticket.updated' | 'status.changed' | 'comment.added' | 'ticket.assigned'
  | 'sla.warning' | 'sla.breached' | 'ticket.idle' | 'schedule';
export interface Trigger {
  kind: TriggerKind;
  /** ticket.updated: nur bei Änderung dieses Felds */
  field?: string;
  /** status.changed */
  from?: string;
  to?: string;
  /** comment.added */
  commentBy?: 'any' | 'reporter' | 'agent';
  visibility?: 'any' | 'public' | 'internal';
  /** ticket.idle: Stunden ohne Aktivität */
  hours?: number;
  /** schedule: täglich um HH:MM */
  time?: string;
}
export type CondOp = 'eq' | 'neq' | 'contains' | 'notcontains' | 'gt' | 'lt' | 'empty' | 'notempty';
export interface Condition {
  field: string;
  op: CondOp;
  value?: string;
}
export type Action =
  | { kind: 'set'; field: string; value: string }
  | { kind: 'assign'; mode: 'user' | 'roundrobin' | 'leastload' | 'none'; userUid?: string; groupUid?: string }
  | { kind: 'status'; statusId: string }
  | { kind: 'tag'; op: 'add' | 'remove'; tag: string }
  | { kind: 'comment'; text: string; internal: boolean }
  | { kind: 'notify'; target: 'assignee' | 'reporter' | 'group' | 'user' | 'admins'; userUid?: string; text: string }
  | { kind: 'followup'; title: string; typeUid?: string };
export interface Rule extends Synced {
  name: string;
  active: boolean;
  order: number;
  trigger: Trigger;
  match: 'all' | 'any';
  conditions: Condition[];
  actions: Action[];
  /** nach dieser Regel keine weiteren für dasselbe Ereignis */
  stop?: boolean;
}

export interface SavedView extends Synced {
  name: string;
  /** fehlt = für alle sichtbar */
  ownerUid?: string;
  query: import('../logic/query').Query;
  order: number;
}

/** Ein Gerät mit seinem Kürzel für Ticketnummern (A-17, B-3 …) */
export interface Device extends Synced {
  name: string;
  lastSeen: string;
}

export interface SlaTarget {
  responseH: number;
  resolveH: number;
}
export interface Settings {
  id: 'main';
  teamName: string;
  sla: {
    enabled: boolean;
    targets: Record<Priority, SlaTarget>;
    warnPct: number;
    /** null = rund um die Uhr */
    business: { days: number[]; start: string; end: string; state?: StateCode } | null;
  };
  backupIntervalMin: number;
  updatedAt?: number;
}

export interface BackupRow {
  id?: number;
  at: string;
  kind: 'auto' | 'daily' | 'safety' | 'manual';
  note?: string;
  /** Anzahl Tickets */
  days: number;
  data: import('../io/snapshot').DataFile;
}

export interface Meta {
  key: string;
  value: string;
}

/** Tabellen, die im Team synchronisiert werden (Präfix im Sync-Schlüssel). */
export const SYNCED_TABLES = {
  tickets: 'T',
  events: 'EV',
  users: 'U',
  groups: 'G',
  types: 'TY',
  workflows: 'W',
  rules: 'R',
  views: 'V',
  devices: 'D',
} as const;
export type SyncedTable = keyof typeof SYNCED_TABLES;

export class AppDB extends Dexie {
  tickets!: Table<Ticket, string>;
  events!: Table<TicketEvent, string>;
  users!: Table<User, string>;
  groups!: Table<Group, string>;
  types!: Table<TicketType, string>;
  workflows!: Table<Workflow, string>;
  rules!: Table<Rule, string>;
  views!: Table<SavedView, string>;
  devices!: Table<Device, string>;
  settings!: Table<Settings, string>;
  meta!: Table<Meta, string>;
  handles!: Table<{ key: string; handle: FileSystemHandle }, string>;
  backups!: Table<BackupRow, number>;
  secrets!: Table<{ key: string } & Record<string, unknown>, string>;

  constructor(name = 'troubleticket') {
    super(name);
    this.version(1).stores({
      tickets: 'uid, key, statusId, assigneeUid, typeUid, groupUid, reporterUid, createdAt, updatedAt',
      events: 'uid, ticketUid, at, kind, [ticketUid+at]',
      users: 'uid, name',
      groups: 'uid',
      types: 'uid, order',
      workflows: 'uid',
      rules: 'uid, order',
      views: 'uid, order',
      devices: 'uid',
      settings: 'id',
      meta: 'key',
      handles: 'key',
      backups: '++id, at, kind',
      secrets: 'key',
    });
    // Änderungszeitpunkt automatisch an allen eigenen Daten vermerken (Grundlage für das Zusammenführen beim Sync)
    for (const name of [...Object.keys(SYNCED_TABLES), 'settings']) {
      const table = this.table(name) as Table<{ updatedAt?: number }, unknown>;
      table.hook('creating', (_key, obj) => {
        if (!stamping.off) obj.updatedAt = Date.now();
      });
      table.hook('updating', () => (stamping.off ? undefined : { updatedAt: Date.now() }));
    }
  }
}

/** Während der Cloud-Sync fremde Änderungen einspielt, bleiben deren Zeitstempel erhalten. */
export const stamping = { off: false };

export function newUid(): string {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 18);
}

export const db = new AppDB();
