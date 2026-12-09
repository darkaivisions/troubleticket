import { L } from '../i18n';
// Ein Datenstand: alle eigenen Daten (Tickets, Aktivität, Konfiguration) als JSON-fähiges Objekt.
import { db, SYNCED_TABLES, type AppDB, type Settings, type SyncedTable } from '../db/schema';

export interface DataFile {
  app: 'troubleticket';
  version: 1;
  savedAt?: string;
  settings?: Settings;
  tables: Partial<Record<SyncedTable, unknown[]>>;
}

export const TABLE_NAMES = Object.keys(SYNCED_TABLES) as SyncedTable[];

export async function snapshot(d: AppDB = db): Promise<DataFile> {
  const tables: DataFile['tables'] = {};
  for (const t of TABLE_NAMES) tables[t] = await d.table(t).toArray();
  return { app: 'troubleticket', version: 1, savedAt: new Date().toISOString(), settings: await d.settings.get('main'), tables };
}

export const ticketCount = (data: DataFile) => (data.tables.tickets ?? []).filter((t) => !(t as { deleted?: boolean }).deleted).length;

export function parseDataFile(text: string): DataFile {
  if (!text.trim()) throw new Error(L('Die Datei ist leer.', 'The file is empty.'));
  let data: DataFile;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(L('Die Datei ist kein gültiges JSON.', 'The file is not valid JSON.'));
  }
  if (data?.app !== 'troubleticket' || typeof data.tables !== 'object') throw new Error(L('Das ist keine Datendatei des Ticketsystems.', 'This is not a data file of this ticket system.'));
  return data;
}

/** Ersetzt alle eigenen Daten durch den Inhalt der Datei. */
export async function restore(data: DataFile, d: AppDB = db): Promise<void> {
  await d.transaction('rw', [...TABLE_NAMES.map((t) => d.table(t)), d.settings], async () => {
    for (const t of TABLE_NAMES) {
      await d.table(t).clear();
      await d.table(t).bulkPut(data.tables[t] ?? []);
    }
    if (data.settings) await d.settings.put({ ...data.settings, id: 'main' });
  });
}

/** Aktuellen Stand als JSON-Datei herunterladen (z. B. zum Übertragen auf ein anderes Gerät). */
export async function downloadSnapshot(): Promise<void> {
  const snap = await snapshot();
  const { exportFile } = await import('./secureExport');
  await exportFile(JSON.stringify(snap), `tickets-kopie-${snap.savedAt!.slice(0, 10)}.json`, 'application/json');
}
