import { describe, expect, it } from 'vitest';
import { team } from './helpers';
import { createTicket, addComment } from '../src/logic/tickets';
import { can, canView } from '../src/logic/permissions';
import { runQuery, type QueryCtx } from '../src/logic/query';
import { getSettings } from '../src/db/seed';
import { noticesFor } from '../src/logic/notifications';

describe('Rechte, Abfragen, Benachrichtigungen', () => {
  it('Melder sieht nur eigene Tickets, Bearbeiter alle', async () => {
    const { d, rita, anna, admin, types } = await team('generic');
    await d.rules.clear();
    const own = await createTicket({ typeUid: types[0].uid, title: 'Eigenes' }, { user: rita }, d);
    const other = await createTicket({ typeUid: types[0].uid, title: 'Fremdes' }, { user: admin }, d);
    expect(canView(rita, own)).toBe(true);
    expect(canView(rita, other)).toBe(false);
    expect(canView(anna, other)).toBe(true);
    expect(can(rita, 'ticket.comment', other)).toBe(false);
    expect(can(admin, 'admin')).toBe(true);
    expect(can(anna, 'admin')).toBe(false);
    expect(canView(anna, { ...other, deleted: true })).toBe(false);
  });

  it('filtert nach Kategorie, Bearbeiter (me/none), Priorität und Text', async () => {
    const { d, rita, anna, types } = await team('generic');
    await d.rules.clear();
    const a = await createTicket({ typeUid: types[0].uid, title: 'Drucker streikt', priority: 1 }, { user: rita }, d);
    await createTicket({ typeUid: types[0].uid, title: 'Monitor flackert', priority: 3, assigneeUid: anna.uid }, { user: anna }, d);
    const list = await d.tickets.toArray();
    const ctx: QueryCtx = {
      me: anna.uid,
      types: new Map((await d.types.toArray()).map((t) => [t.uid, t])),
      workflows: new Map((await d.workflows.toArray()).map((w) => [w.uid, w])),
      settings: await getSettings(d),
    };
    expect(runQuery(list, { assignee: ['me'] }, ctx).map((t) => t.title)).toEqual(['Monitor flackert']);
    expect(runQuery(list, { assignee: ['none'] }, ctx).map((t) => t.uid)).toEqual([a.uid]);
    expect(runQuery(list, { priority: [1] }, ctx)).toHaveLength(1);
    expect(runQuery(list, { text: 'druck' }, ctx)).toHaveLength(1);
    expect(runQuery(list, { categories: ['done'] }, ctx)).toHaveLength(0);
    expect(runQuery(list, { sort: 'priority', dir: 'desc' }, ctx)[0].priority).toBe(1); // absteigend = dringend zuerst
  });

  it('@Erwähnung und Kommentar zur eigenen Meldung landen in der Glocke', async () => {
    const { d, rita, anna, types } = await team('generic');
    await d.rules.clear();
    const t = await createTicket({ typeUid: types[0].uid, title: 'Bitte schauen', description: '@Anna kannst du helfen?' }, { user: rita }, d);
    expect((await noticesFor(anna, 10, d)).map((n) => n.text)).toEqual(['hat dich erwähnt']);
    await addComment(t.uid, 'Schaue ich mir an', false, { user: anna }, d);
    const forRita = await noticesFor(rita, 10, d);
    expect(forRita[0]).toMatchObject({ unread: true, text: 'neuer Kommentar zu deiner Meldung' });
  });
});
