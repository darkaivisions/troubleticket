import { describe, expect, it } from 'vitest';
import { team } from './helpers';
import { loadDemoData } from '../src/db/demo';
import { loadEnv, categoryIn } from '../src/logic/tickets';
import { runTimeRules } from '../src/logic/rules';

describe('Beispieldaten', () => {
  it('legt Personen und Tickets mit Verlauf über Wochen an, in allen Kategorien', async () => {
    const { d, admin } = await team('it');
    const n = await loadDemoData(admin, d);
    expect(n).toBe(30);
    const tickets = await d.tickets.toArray();
    const env = await loadEnv(d);
    const cats = new Set(tickets.map((t) => categoryIn(env, t)));
    expect([...cats].sort()).toEqual(['done', 'new', 'open', 'waiting']);
    const oldest = Math.min(...tickets.map((t) => Date.parse(t.createdAt)));
    expect(Date.now() - oldest).toBeGreaterThan(30 * 86400_000);
    expect(tickets.every((t) => Date.parse(t.lastActivityAt) <= Date.now())).toBe(true);
    expect(await d.events.where('kind').equals('comment').count()).toBeGreaterThan(5);
    expect(tickets.filter((t) => t.assigneeUid).length).toBeGreaterThan(20);
    // Zeitregeln laufen danach ohne Fehler
    await runTimeRules(d);
  });

  it('funktioniert auch mit anderer Vorlage', async () => {
    const { d, admin } = await team('facility');
    expect(await loadDemoData(admin, d)).toBe(30);
  });
});
