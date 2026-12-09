import { describe, expect, it } from 'vitest';
import { team } from './helpers';
import { addComment, createTicket, setStatus, TicketError, transition, updateTicket } from '../src/logic/tickets';
import { dryRun, runTimeRules, MAX_DEPTH } from '../src/logic/rules';
import { loadEnv } from '../src/logic/tickets';
import { newUid, type Rule } from '../src/db/schema';

const H = 3600_000;

describe('Tickets anlegen und bearbeiten', () => {
  it('vergibt Ticketnummern je Gerät, legt Aktivität an', async () => {
    const { d, rita, types } = await team('generic', 'B');
    const a = await createTicket({ typeUid: types[0].uid, title: 'Drucker' }, { user: rita }, d);
    const b = await createTicket({ typeUid: types[0].uid, title: 'Monitor' }, { user: rita }, d);
    expect([a.key, b.key]).toEqual(['B-1', 'B-2']);
    expect(a.statusId).toBe('offen');
    expect(a.reporterUid).toBe(rita.uid);
    expect((await d.events.where('ticketUid').equals(a.uid).toArray()).map((e) => e.kind)).toEqual(['created']);
  });

  it('prüft Rechte: Leser darf nichts anlegen, Melder nichts zuweisen', async () => {
    const { d, rita, anna, types } = await team('generic');
    const viewer = { ...anna, uid: 'v', role: 'viewer' as const };
    await expect(createTicket({ typeUid: types[0].uid, title: 'x' }, { user: viewer }, d)).rejects.toBeInstanceOf(TicketError);
    const t = await createTicket({ typeUid: types[0].uid, title: 'x' }, { user: rita }, d);
    await expect(updateTicket(t.uid, { assigneeUid: anna.uid }, { user: rita }, d)).rejects.toThrow(/Berechtigung/);
    expect((await updateTicket(t.uid, { assigneeUid: anna.uid }, { user: anna }, d)).assigneeUid).toBe(anna.uid);
  });

  it('Übergang: Pflichtkommentar, Selbstzuweisung, Erstreaktion, Lösungszeitpunkt', async () => {
    const { d, rita, anna, types } = await team('it');
    await d.rules.clear();
    const t = await createTicket({ typeUid: types[1].uid, title: 'Zugang' }, { user: rita }, d);
    const acc = await transition(t.uid, 'neu-arbeit', {}, { user: anna }, d);
    expect(acc).toMatchObject({ statusId: 'arbeit', assigneeUid: anna.uid });
    expect(acc.firstResponseAt).toBeTruthy();
    await expect(transition(t.uid, 'arbeit-geloest', {}, { user: anna }, d)).rejects.toThrow(/Kommentar/);
    const res = await transition(t.uid, 'arbeit-geloest', { comment: 'Zugang eingerichtet' }, { user: anna }, d);
    expect(res.resolvedAt).toBeTruthy();
    await expect(transition(t.uid, 'geloest-geschlossen', {}, { user: { ...rita, uid: 'fremd' } }, d)).rejects.toThrow(/nicht erlaubt/);
    expect((await transition(t.uid, 'geloest-geschlossen', {}, { user: rita }, d)).statusId).toBe('geschlossen');
  });

  it('Wartezeit wird für die SLA aufsummiert', async () => {
    const { d, anna, types } = await team('it');
    await d.rules.clear();
    const t = await createTicket({ typeUid: types[0].uid, title: 'x' }, { user: anna }, d);
    await setStatus(t.uid, 'arbeit', { user: anna }, d);
    const w = await setStatus(t.uid, 'wartet', { user: anna }, d);
    expect(w.slaPausedSince).toBeTruthy();
    const back = await setStatus(t.uid, 'arbeit', { user: anna }, d);
    expect(back.slaPausedSince).toBeUndefined();
    expect(back.slaPausedMs).toBeGreaterThanOrEqual(0);
  });

  it('@Erwähnungen werden erkannt', async () => {
    const { d, anna, bert, types } = await team('generic');
    const t = await createTicket({ typeUid: types[0].uid, title: 'x' }, { user: anna }, d);
    const ev = await addComment(t.uid, 'Kannst du @Bert bitte prüfen? @BA', true, { user: anna }, d);
    expect(ev.to).toEqual([bert.uid]);
  });
});

describe('Regeln der IT-Vorlage', () => {
  it('verteilt neue Tickets reihum im Team', async () => {
    const { d, rita, anna, bert, types } = await team('it');
    const who = [];
    for (let i = 0; i < 4; i++) {
      const t = await createTicket({ typeUid: types[1].uid, title: `Anfrage ${i}` }, { user: rita }, d);
      who.push(t.assigneeUid);
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(who).toEqual([anna.uid, bert.uid, anna.uid, bert.uid]);
    const ev = (await d.events.toArray()).find((e) => e.ruleName && e.changes?.some((c) => c.field === 'assignee'));
    expect(ev?.ruleName).toMatch(/verteilen/);
  });

  it('blockierte Arbeit → Priorität hoch + Schlagwort; kritisch → Admins benachrichtigt', async () => {
    const { d, rita, admin, types } = await team('it');
    const t = await createTicket({ typeUid: types[0].uid, title: 'Kein Netz', fields: { blockiert: true }, priority: 3 }, { user: rita }, d);
    expect(t.priority).toBe(2);
    expect(t.tags).toContain('blockiert');
    const k = await createTicket({ typeUid: types[0].uid, title: 'Server down', priority: 1 }, { user: rita }, d);
    const n = (await d.events.where('ticketUid').equals(k.uid).toArray()).find((e) => e.kind === 'notify');
    expect(n?.to).toEqual([admin.uid]);
    expect(n?.text).toBe(`Kritisches Ticket ${k.key}: Server down`);
  });

  it('Antwort des Melders setzt „Wartet“ zurück auf „In Arbeit“', async () => {
    const { d, rita, anna, types } = await team('it');
    const t = await createTicket({ typeUid: types[1].uid, title: 'x' }, { user: rita }, d);
    await transition(t.uid, 'neu-arbeit', {}, { user: anna }, d);
    await transition(t.uid, 'arbeit-wartet', { comment: 'Welcher Raum?' }, { user: anna }, d);
    await addComment(t.uid, 'Raum 4.12', false, { user: anna }, d); // Bearbeiter: kein Auslöser
    expect((await d.tickets.get(t.uid))!.statusId).toBe('wartet');
    await addComment(t.uid, 'Raum 4.12', false, { user: rita }, d);
    expect((await d.tickets.get(t.uid))!.statusId).toBe('arbeit');
  });

  it('zeitbasierte Regel feuert genau einmal (Markierung)', async () => {
    const { d, rita, anna, types } = await team('it');
    const t = await createTicket({ typeUid: types[1].uid, title: 'x' }, { user: rita }, d);
    await transition(t.uid, 'neu-arbeit', {}, { user: anna }, d);
    await transition(t.uid, 'arbeit-geloest', { comment: 'ok' }, { user: anna }, d);
    const later = Date.now() + 73 * H;
    expect(await runTimeRules(d, Date.now() + 10 * H)).toBe(0);
    const fired = await runTimeRules(d, later);
    expect(fired).toBeGreaterThanOrEqual(1);
    expect((await d.tickets.get(t.uid))!.statusId).toBe('geschlossen');
    const markers = (await d.events.toArray()).filter((e) => e.kind === 'marker');
    const before = markers.length;
    await runTimeRules(d, later);
    expect((await d.events.toArray()).filter((e) => e.kind === 'marker').length).toBe(before);
  });

  it('SLA-Verletzung eskaliert einmal', async () => {
    const { d, rita, types } = await team('it');
    const s = (await d.settings.get('main'))!;
    await d.settings.put({ ...s, sla: { ...s.sla, business: null } });
    const t = await createTicket({ typeUid: types[1].uid, title: 'x', priority: 1 }, { user: rita }, d);
    await runTimeRules(d, Date.now() + 2 * H);
    await runTimeRules(d, Date.now() + 2 * H + 60_000);
    const tk = (await d.tickets.get(t.uid))!;
    expect(tk.tags).toContain('eskaliert');
    const esc = (await d.events.where('ticketUid').equals(t.uid).toArray()).filter((e) => e.kind === 'notify' && e.ruleName?.startsWith('SLA'));
    expect(esc).toHaveLength(1);
  });
});

describe('Regel-Engine', () => {
  const mk = (name: string, order: number, r: Partial<Rule>): Rule => ({ uid: newUid(), name, order, active: true, match: 'all', trigger: { kind: 'ticket.updated' }, conditions: [], actions: [], ...r });

  it('Schleifen enden: jede Regel feuert pro Kette nur einmal', async () => {
    const { d, anna, types } = await team('generic');
    await d.rules.bulkPut([
      mk('A', 0, { actions: [{ kind: 'tag', op: 'add', tag: 'a' }, { kind: 'tag', op: 'remove', tag: 'b' }] }),
      mk('B', 1, { actions: [{ kind: 'tag', op: 'add', tag: 'b' }, { kind: 'tag', op: 'remove', tag: 'a' }] }),
    ]);
    const t = await createTicket({ typeUid: types[0].uid, title: 'x' }, { user: anna }, d);
    await updateTicket(t.uid, { title: 'y' }, { user: anna }, d);
    const changes = (await d.events.where('ticketUid').equals(t.uid).toArray()).filter((e) => e.kind === 'change');
    expect(changes.length).toBeLessThan(10);
    expect(MAX_DEPTH).toBe(5);
  });

  it('ODER-Bedingungen, Platzhalter, Folgeticket, Stop', async () => {
    const { d, anna, types } = await team('generic');
    await d.rules.bulkPut([
      mk('F', 0, {
        trigger: { kind: 'ticket.created' }, match: 'any', stop: true,
        conditions: [{ field: 'text', op: 'contains', value: 'brand' }, { field: 'priority', op: 'eq', value: '1' }],
        actions: [{ kind: 'followup', title: 'Prüfen: {{ticket.title}}' }, { kind: 'comment', internal: true, text: 'Folgeticket für {{ticket.key}} angelegt' }],
      }),
      mk('nie', 1, { trigger: { kind: 'ticket.created' }, actions: [{ kind: 'tag', op: 'add', tag: 'nie' }] }),
    ]);
    const t = await createTicket({ typeUid: types[0].uid, title: 'Brandmelder piept' }, { user: anna }, d);
    const all = await d.tickets.toArray();
    expect(all).toHaveLength(2);
    expect(all.find((x) => x.uid !== t.uid)!.title).toBe('Prüfen: Brandmelder piept');
    expect((await d.tickets.get(t.uid))!.tags).not.toContain('nie');
    const note = (await d.events.where('ticketUid').equals(t.uid).toArray()).find((e) => e.kind === 'note');
    expect(note?.text).toBe(`Folgeticket für ${t.key} angelegt`);
  });

  it('Testlauf zeigt nicht erfüllte Bedingungen', async () => {
    const { d, anna, types } = await team('generic');
    const t = await createTicket({ typeUid: types[0].uid, title: 'x', priority: 3 }, { user: anna }, d);
    const r = mk('T', 0, { conditions: [{ field: 'priority', op: 'lt', value: '3' }, { field: 'title', op: 'eq', value: 'x' }], actions: [{ kind: 'tag', op: 'add', tag: 'q' }] });
    const res = dryRun(r, t, await loadEnv(d));
    expect(res.matches).toBe(false);
    expect(res.failed).toHaveLength(1);
    expect(dryRun({ ...r, match: 'any' }, t, await loadEnv(d)).matches).toBe(true);
  });
});
