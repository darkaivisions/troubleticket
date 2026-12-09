import { L } from '../i18n';
// Automatische Sicherungen. Grundsatz: Der Browser (IndexedDB) ist der Arbeitsstand und speichert jede
// Eingabe sofort. Sicherungen werden nur GESCHRIEBEN – zurückgeholt wird ausschließlich per Klick.
//  1. Versionsverlauf in der App (alle Browser/Geräte): nach Änderungen höchstens alle X Minuten,
//     erste Sicherung jedes Tages wird 1 Jahr aufbewahrt, vor riskanten Aktionen immer.
//  2. Zusätzlich als Datei im Cloud-Ordner (Unterordner „Sicherungen“), sobald der Cloud-Sync eingerichtet ist.
import Dexie from 'dexie';
import { db, SYNCED_TABLES, type AppDB, type BackupRow } from '../db/schema';

/** Erkennt Änderungen an eigenen Daten in Dexies storagemutated-Ereignis. */
export const SYNC_TABLE_RE = new RegExp(`/(${[...Object.keys(SYNCED_TABLES), 'settings'].join('|')})/`);
import { getSettings } from '../db/seed';
import { parseDataFile, restore, snapshot, ticketCount, type DataFile } from './snapshot';

export const RETENTION = { autoHours: 48, autoMax: 100, daily: 365, safety: 30, manual: 30 };

const sig = (d: DataFile) => JSON.stringify({ ...d, savedAt: undefined, exportedAt: undefined });
const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ---------- Versionsverlauf (rein, testbar) ----------

/**
 * Legt eine Sicherung an, wenn sich die Daten seit der letzten geändert haben (bei "safety"/"manual" immer).
 * Die erste Sicherung eines Kalendertags wird als "daily" markiert.
 */
export async function createBackup(kind: 'auto' | 'safety' | 'manual', note?: string, d: AppDB = db): Promise<BackupRow | null> {
  const data = await snapshot(d);
  const latest = await d.backups.orderBy('at').last();
  if (kind === 'auto' && latest && sig(latest.data) === sig(data)) return null;
  if (kind === 'auto' && !latest && !(data.tables.tickets ?? []).length) return null;
  const at = data.savedAt!;
  const hasDaily = await d.backups.where('kind').equals('daily').filter((b) => localDay(b.at) === localDay(at)).count();
  const row: BackupRow = { at, kind: kind === 'auto' && !hasDaily ? 'daily' : kind, note, days: ticketCount(data), data };
  row.id = await d.backups.add(row);
  await prune(d);
  if (d === db) await mirrorToFolder(row);
  return row;
}

/** Alte Sicherungen nach den Aufbewahrungsregeln entfernen. */
export async function prune(d: AppDB = db, now = Date.now()): Promise<void> {
  const all = await d.backups.orderBy('at').reverse().toArray();
  const keep = (kind: BackupRow['kind'], max: number, maxAgeH = Infinity) =>
    all.filter((b) => b.kind === kind).filter((b, i) => i >= max || now - Date.parse(b.at) > maxAgeH * 3600_000).map((b) => b.id!);
  await d.backups.bulkDelete([
    ...keep('auto', RETENTION.autoMax, RETENTION.autoHours),
    ...keep('daily', RETENTION.daily),
    ...keep('safety', RETENTION.safety),
    ...keep('manual', RETENTION.manual),
  ]);
}

export async function listBackups(d: AppDB = db) {
  return (await d.backups.orderBy('at').reverse().toArray()).map(({ data: _d, ...meta }) => meta);
}

/** Stellt eine Sicherung wieder her – vorher wird der aktuelle Stand gesichert. */
export async function restoreBackup(id: number, d: AppDB = db): Promise<number> {
  const b = await d.backups.get(id);
  if (!b) throw new Error(L('Sicherung nicht gefunden.', "Backup not found."));
  await createBackup('safety', L('vor Wiederherstellung', "before restore"), d);
  await restore(b.data, d);
  return b.days;
}

export async function restoreFromText(text: string, d: AppDB = db): Promise<number> {
  const data = parseDataFile(text);
  await createBackup('safety', L('vor Laden einer Sicherungsdatei', "before loading a backup file"), d);
  await restore(data, d);
  return ticketCount(data);
}

// ---------- Sicherungsdateien im Cloud-Ordner ----------
// Der Cloud-Sync (sync.ts) registriert hier, wohin jede neue Sicherung zusätzlich als Datei geschrieben wird.

/** Tagesdatei (wird im Laufe des Tages aktualisiert) bzw. eigene, nie überschriebene Datei für Sicherheitskopien. */
export function backupFileName(iso: string, kind: BackupRow['kind'] = 'auto'): string {
  if (kind !== 'safety') return `tickets-sicherung-${localDay(iso)}.json`;
  const d = new Date(iso);
  return `tickets-sicherheitskopie-${localDay(iso)}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.json`;
}

type Mirror = (row: BackupRow) => Promise<void>;
let mirror: Mirror | null = null;
export function setBackupMirror(m: Mirror | null): void {
  mirror = m;
}
async function mirrorToFolder(row: BackupRow): Promise<void> {
  try {
    await mirror?.(row);
  } catch {
    /* Ordner gerade nicht erreichbar – die Sicherung in der App bleibt */
  }
}
export const latestBackup = (d: AppDB = db) => d.backups.orderBy('at').last();

// ---------- Steuerung & Status ----------

export interface BackupStatus {
  lastAt?: Date;
  pending: boolean; // Änderungen seit der letzten Sicherung
  persisted?: boolean; // Browser schützt den Speicher vor automatischem Löschen
}

let status: BackupStatus = { pending: false };
const listeners = new Set<(s: BackupStatus) => void>();
function setStatus(p: Partial<BackupStatus>) {
  status = { ...status, ...p };
  listeners.forEach((l) => l(status));
}
export const getBackupStatus = () => status;
export function onBackupStatus(fn: (s: BackupStatus) => void): () => void {
  listeners.add(fn);
  fn(status);
  return () => listeners.delete(fn);
}

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;

/** Sicherung jetzt ausführen (Verlauf + ggf. Ordner). */
export async function runBackup(kind: 'auto' | 'manual' = 'auto', note?: string): Promise<void> {
  if (running) return;
  running = true;
  clearTimeout(timer);
  try {
    const row = await createBackup(kind, note);
    const latest = row ?? (await db.backups.orderBy('at').last());
    if (latest) setStatus({ lastAt: new Date(latest.at), pending: false });
    else setStatus({ pending: false });
  } finally {
    running = false;
  }
}

async function schedule() {
  const s = await getSettings();
  const interval = Math.max(1, s.backupIntervalMin) * 60_000;
  const last = status.lastAt?.getTime() ?? 0;
  const wait = Math.max(5_000, last + interval - Date.now());
  clearTimeout(timer);
  timer = setTimeout(() => void runBackup(), wait);
}

export async function initBackups(): Promise<void> {
  const latest = await db.backups.orderBy('at').last();
  setStatus({ lastAt: latest ? new Date(latest.at) : undefined });

  try {
    setStatus({ persisted: (await navigator.storage?.persist?.()) ?? false });
  } catch {
    setStatus({ persisted: false });
  }

  Dexie.on('storagemutated', (parts: Record<string, unknown>) => {
    if (!Object.keys(parts).some((k) => SYNC_TABLE_RE.test(k))) return;
    if (!status.pending) setStatus({ pending: true });
    void schedule();
  });
  // Beim Schließen/Wechseln der App noch schnell sichern
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && status.pending) void runBackup();
  });

  await db.handles.delete('backupDir'); // alter, separater Sicherungsordner (ersetzt durch den Cloud-Ordner)
  // Tagessicherung beim Start, falls sich seit der letzten etwas geändert hat
  await runBackup();
}
