import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { merge3, SYNC_FILE, syncOnce, type SyncStore } from '../src/io/sync';
import { addComment, createTicket, deleteTicket, updateTicket } from '../src/logic/tickets';
import { AppDB } from '../src/db/schema';
import { team, tick } from './helpers';

function cloud() {
  const files = new Map<string, { text: string; modified: number }>();
  let t = 1;
  const store: SyncStore = {
    read: async () => files.get(SYNC_FILE) ?? null,
    write: async (text) => void files.set(SYNC_FILE, { text, modified: ++t }),
    copies: async () => [...files.entries()].filter(([n]) => n !== SYNC_FILE).map(([name, f]) => ({ name, text: f.text })),
    remove: async (name) => void files.delete(name),
  };
  return { files, store };
}
const sync = (store: SyncStore, d: AppDB, name: string, allowMassDelete = false) => syncOnce(store, d, { device: name, backup: false, allowMassDelete });

describe('Drei-Wege-Abgleich', () => {
  it('übernimmt einseitige Änderungen, löst Konflikte nach Zeit, Ändern schlägt Löschen', () => {
    const base = { a: { v: 1 }, b: { v: 1 }, c: { v: 1 }, d: { v: 1 } };
    const local = { a: { v: 2, updatedAt: 5 }, b: { v: 1 }, c: { v: 3, updatedAt: 9 }, e: { v: 1 } };
    const remote = { a: { v: 1 }, b: { v: 7, updatedAt: 4 }, c: { v: 4, updatedAt: 8 } };
    const { merged, conflicts } = merge3(base, local, remote);
    expect(merged).toEqual({ a: { v: 2, updatedAt: 5 }, b: { v: 7, updatedAt: 4 }, c: { v: 3, updatedAt: 9 }, e: { v: 1 } });
    expect(conflicts).toBe(1);
  });

  const t0 = { uid: '1', title: 'Alt', priority: 3, typeUid: 'x', statusId: 'arbeit', assigneeUid: 'anna', tags: ['a', 'b'], fields: { raum: '1', system: 'PC' }, lastActivityAt: '2026-01-01', updatedAt: 1 };
  const both = (l: object, r: object) => {
    const go = (a: object, b: object) => merge3({ 'T:1': t0 }, { 'T:1': { ...t0, ...a } }, { 'T:1': { ...t0, ...b } });
    const res = go(l, r);
    expect(go(r, l).merged['T:1']).toEqual({ ...res.merged['T:1'], tags: expect.arrayContaining(res.merged['T:1'].tags as string[]) }); // Reihenfolge der Geräte egal
    return { t: res.merged['T:1'], conflicts: res.conflicts };
  };

  it('Ticket: verschiedene Felder bleiben auf beiden Seiten erhalten', () => {
    const { t, conflicts } = both(
      { priority: 1, tags: ['a', 'b', 'c'], fields: { raum: '2', system: 'PC' }, lastActivityAt: '2026-01-02', updatedAt: 2 },
      { assigneeUid: undefined, tags: ['b', 'd'], fields: { raum: '1', system: 'Netz' }, lastActivityAt: '2026-01-03', updatedAt: 3 },
    );
    expect(t).toMatchObject({ priority: 1, fields: { raum: '2', system: 'Netz' }, lastActivityAt: '2026-01-03', updatedAt: 3 });
    expect(t.assigneeUid).toBeUndefined();
    expect([...(t.tags as string[])].sort()).toEqual(['b', 'c', 'd']);
    expect(conflicts).toBe(0);
  });

  it('Ticket: dasselbe Feld → neuere Änderung; Status, Typ und SLA-Uhr bleiben zusammen', () => {
    const { t, conflicts } = both(
      { title: 'L', statusId: 'geloest', resolvedAt: '2026-01-02', priority: 1, updatedAt: 2 },
      { title: 'R', statusId: 'wartet', slaPausedSince: '2026-01-03', updatedAt: 3 },
    );
    expect(t).toMatchObject({ title: 'R', statusId: 'wartet', slaPausedSince: '2026-01-03', priority: 1 });
    expect(t.resolvedAt).toBeUndefined();
    expect(conflicts).toBe(1);
  });

  it('Workflows bleiben ganze Datensätze', () => {
    const { merged } = merge3({ 'W:1': { name: 'a', initial: 'x' } }, { 'W:1': { name: 'b', initial: 'x', updatedAt: 2 } }, { 'W:1': { name: 'a', initial: 'y', updatedAt: 3 } });
    expect(merged['W:1']).toEqual({ name: 'a', initial: 'y', updatedAt: 3 });
  });
});

describe('Team-Sync über den Cloud-Ordner', () => {
  it('zweites Gerät tritt bei und bekommt Konfiguration, Benutzer und Tickets', async () => {
    const { store } = cloud();
    const pc = await team('it', 'A');
    await createTicket({ typeUid: pc.types[0].uid, title: 'Drucker' }, { user: pc.rita }, pc.d);
    await sync(store, pc.d, 'PC');
    const laptop = new AppDB(`join-${Math.random()}`);
    await sync(store, laptop, 'Laptop');
    expect(await laptop.users.count()).toBe(4);
    expect(await laptop.types.count()).toBe(3);
    expect((await laptop.tickets.toArray())[0].title).toBe('Drucker');
    expect((await laptop.settings.get('main'))?.sla.enabled).toBe(true);
  });

  it('gleichzeitige Kommentare gehen nie verloren, Feldkonflikt: neuere Änderung gewinnt', async () => {
    const { store } = cloud();
    const pc = await team('generic', 'A');
    const t = await createTicket({ typeUid: pc.types[0].uid, title: 'Alt' }, { user: pc.anna }, pc.d);
    await sync(store, pc.d, 'PC');
    const lap = new AppDB(`l-${Math.random()}`);
    await lap.meta.put({ key: 'devicePrefix', value: 'B' });
    await sync(store, lap, 'Laptop');
    const bert = (await lap.users.get(pc.bert.uid))!;

    await addComment(t.uid, 'Kommentar von Anna', false, { user: pc.anna }, pc.d);
    await updateTicket(t.uid, { title: 'Titel Anna' }, { user: pc.anna }, pc.d);
    await tick();
    await addComment(t.uid, 'Kommentar von Bert', false, { user: bert }, lap);
    await updateTicket(t.uid, { title: 'Titel Bert' }, { user: bert }, lap);
    // gleichzeitig neue Tickets auf beiden Geräten → unterschiedliche Nummern
    await createTicket({ typeUid: pc.types[0].uid, title: 'neu PC' }, { user: pc.anna }, pc.d);
    await createTicket({ typeUid: pc.types[0].uid, title: 'neu Laptop' }, { user: bert }, lap);

    await sync(store, pc.d, 'PC');
    await sync(store, lap, 'Laptop');
    await sync(store, pc.d, 'PC');
    for (const d of [pc.d, lap]) {
      const comments = (await d.events.where('ticketUid').equals(t.uid).toArray()).filter((e) => e.kind === 'comment').map((e) => e.text).sort();
      expect(comments).toEqual(['Kommentar von Anna', 'Kommentar von Bert']);
      expect((await d.tickets.get(t.uid))!.title).toBe('Titel Bert');
      expect((await d.tickets.toArray()).map((x) => x.key).sort()).toEqual(['A-1', 'A-2', 'B-1']);
    }
  });

  it('gleichzeitig Priorität und Bearbeiter geändert: beides kommt auf beiden Geräten an', async () => {
    const { store } = cloud();
    const pc = await team('generic', 'A');
    const t = await createTicket({ typeUid: pc.types[0].uid, title: 'Server' }, { user: pc.anna }, pc.d);
    await sync(store, pc.d, 'PC');
    const lap = new AppDB(`f-${Math.random()}`);
    await sync(store, lap, 'Laptop');
    await updateTicket(t.uid, { priority: 1 }, { user: pc.anna }, pc.d);
    await tick();
    await updateTicket(t.uid, { assigneeUid: pc.bert.uid }, { user: pc.bert }, lap);
    await sync(store, pc.d, 'PC');
    await sync(store, lap, 'Laptop');
    await sync(store, pc.d, 'PC');
    for (const d of [pc.d, lap]) expect(await d.tickets.get(t.uid)).toMatchObject({ priority: 1, assigneeUid: pc.bert.uid });
    expect((await sync(store, lap, 'Laptop')).pushed).toBe(false); // Ruhe nach dem Abgleich
  });

  it('Löschen wird als Markierung übertragen', async () => {
    const { store } = cloud();
    const pc = await team('generic');
    const t = await createTicket({ typeUid: pc.types[0].uid, title: 'weg' }, { user: pc.admin }, pc.d);
    await sync(store, pc.d, 'PC');
    const lap = new AppDB(`x-${Math.random()}`);
    await sync(store, lap, 'Laptop');
    await deleteTicket(t.uid, { user: pc.admin }, pc.d);
    await sync(store, pc.d, 'PC');
    await sync(store, lap, 'Laptop');
    expect((await lap.tickets.get(t.uid))!.deleted).toBe(true);
  });

  it('Löschschutz greift, wenn die Cloud-Datei plötzlich fast leer ist', async () => {
    const { store, files } = cloud();
    const pc = await team('generic');
    for (let i = 0; i < 15; i++) await createTicket({ typeUid: pc.types[0].uid, title: `t${i}` }, { user: pc.anna }, pc.d);
    await sync(store, pc.d, 'PC');
    const f = JSON.parse(files.get(SYNC_FILE)!.text);
    f.records = Object.fromEntries(Object.entries(f.records).filter(([k]) => !k.startsWith('T:') && !k.startsWith('EV:')));
    files.set(SYNC_FILE, { text: JSON.stringify(f), modified: 99 });
    const r = await sync(store, pc.d, 'PC');
    expect(r.blocked?.deletes).toBeGreaterThanOrEqual(20);
    expect(await pc.d.tickets.count()).toBe(15);
  });
});
