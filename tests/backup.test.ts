import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { AppDB, type Ticket } from '../src/db/schema';
import { createBackup, listBackups, prune, restoreBackup, RETENTION } from '../src/io/backup';

const tk = (uid: string, title: string): Ticket => ({
  uid, key: uid, typeUid: 't', title, description: '', statusId: 'neu', priority: 3, reporterUid: 'u', tags: [], fields: {},
  createdAt: '2026-12-01', createdBy: 'u', lastActivityAt: '2026-12-01',
});

describe('Automatische Sicherungen', () => {
  it('sichert nur bei Änderungen; erste Sicherung des Tages ist Tagessicherung', async () => {
    const d = new AppDB('b1');
    expect(await createBackup('auto', undefined, d)).toBeNull(); // noch keine Daten
    await d.tickets.put(tk('A-1', 'Drucker'));
    expect((await createBackup('auto', undefined, d))?.kind).toBe('daily');
    expect(await createBackup('auto', undefined, d)).toBeNull(); // unverändert
    await d.tickets.put(tk('A-1', 'Drucker kaputt'));
    expect((await createBackup('auto', undefined, d))?.kind).toBe('auto');
  });

  it('Wiederherstellen sichert vorher den aktuellen Stand', async () => {
    const d = new AppDB('b2');
    await d.tickets.put(tk('A-1', 'eins'));
    const first = (await createBackup('manual', undefined, d))!;
    await d.tickets.clear();
    await d.tickets.put(tk('A-2', 'zwei'));
    expect(await restoreBackup(first.id!, d)).toBe(1);
    expect((await d.tickets.toArray()).map((t) => t.uid)).toEqual(['A-1']);
    const safety = (await listBackups(d)).find((b) => b.kind === 'safety')!;
    const back = await d.backups.get(safety.id!);
    expect((back!.data.tables.tickets as Ticket[]).map((t) => t.uid)).toEqual(['A-2']);
  });

  it('räumt alte Sicherungen nach den Regeln auf', async () => {
    const d = new AppDB('b3');
    const base = { days: 0, data: { app: 'troubleticket' as const, version: 1 as const, tables: {} } };
    const now = Date.parse('2026-12-09T12:00:00Z');
    await d.backups.add({ ...base, at: new Date(now - (RETENTION.autoHours + 1) * 3600_000).toISOString(), kind: 'auto' });
    await d.backups.add({ ...base, at: new Date(now - 3600_000).toISOString(), kind: 'auto' });
    await d.backups.add({ ...base, at: new Date(now - 100 * 86400_000).toISOString(), kind: 'daily' });
    await prune(d, now);
    expect((await d.backups.toArray()).map((b) => b.kind).sort()).toEqual(['auto', 'daily']);
  });
});
