import { describe, expect, it } from 'vitest';
import { buildTemplate, TEMPLATES } from '../src/db/templates';
import { allowedTransitions, autoLayout, missingFor, validateWorkflow } from '../src/logic/workflow';
import type { Ticket, User, Workflow } from '../src/db/schema';

const user = (role: User['role'], uid: string = role): User => ({ uid, name: role, initials: role.slice(0, 2), role, groups: [], active: true, createdAt: '2026-01-01' });
const ticket = (statusId: string, extra: Partial<Ticket> = {}): Ticket => ({
  uid: 't', key: 'A-1', typeUid: 'x', title: 'T', description: '', statusId, priority: 3, reporterUid: 'reporter', tags: [], fields: {},
  createdAt: '2026-01-01T00:00:00Z', createdBy: 'reporter', lastActivityAt: '2026-01-01T00:00:00Z', ...extra,
});

describe('Workflows', () => {
  it('alle Vorlagen sind fehlerfrei und ohne Hinweise', () => {
    for (const t of TEMPLATES) for (const wf of buildTemplate(t.id).workflows) expect(validateWorkflow(wf)).toEqual({ errors: [], warnings: [] });
  });

  it('erlaubte Übergänge hängen von Status und Rolle ab', () => {
    const wf = buildTemplate('it').workflows[0];
    const ids = (u: User, t: Ticket) => allowedTransitions(wf, t, u).map((x) => x.id);
    expect(ids(user('agent'), ticket('neu'))).toEqual(['neu-arbeit', 'neu-geschlossen']);
    expect(ids(user('reporter'), ticket('neu'))).toEqual([]);
    // Melder darf eigenes gelöstes Ticket schließen oder wiedereröffnen, fremdes nicht
    expect(ids(user('reporter'), ticket('geloest'))).toEqual(['geloest-geschlossen', 'geloest-arbeit']);
    expect(ids(user('reporter', 'other'), ticket('geloest'))).toEqual([]);
    expect(ids(user('viewer'), ticket('geloest'))).toEqual([]);
  });

  it('meldet fehlende Pflichtangaben', () => {
    const wf = buildTemplate('it').workflows[0];
    const resolve = wf.transitions.find((t) => t.id === 'arbeit-geloest')!;
    expect(missingFor(resolve, ticket('arbeit'), undefined, {})).toEqual(['Bearbeiter', 'Kommentar']);
    expect(missingFor(resolve, ticket('arbeit', { assigneeUid: 'a' }), undefined, { comment: 'erledigt' })).toEqual([]);
  });

  it('erkennt Fehler und Sackgassen', () => {
    const wf: Workflow = {
      uid: 'w', name: 'W', initial: 'a',
      statuses: [{ id: 'a', name: 'A', category: 'new', x: 0, y: 0 }, { id: 'b', name: 'B', category: 'open', x: 0, y: 0 }, { id: 'c', name: 'C', category: 'open', x: 0, y: 0 }],
      transitions: [{ id: 'ab', from: 'a', to: 'b', name: 'go', roles: [], requiredFields: [] }],
    };
    expect(validateWorkflow(wf).errors).toHaveLength(1); // kein Erledigt-Status
    wf.statuses[2].category = 'done';
    const v = validateWorkflow(wf);
    expect(v.errors).toEqual([]);
    expect(v.warnings.join(' ')).toMatch(/„C“ ist vom Start aus nicht erreichbar/);
    expect(v.warnings.join(' ')).toMatch(/„B“ ist eine Sackgasse/);
    expect(validateWorkflow({ ...wf, transitions: [...wf.transitions, { id: 'x', from: 'b', to: 'zz', name: 'x', roles: [], requiredFields: [] }] }).errors[0]).toMatch(/gelöschten Status/);
  });

  it('Auto-Layout ordnet nach Abstand vom Start', () => {
    const wf = autoLayout(buildTemplate('generic').workflows[0]);
    const x = Object.fromEntries(wf.statuses.map((s) => [s.id, s.x]));
    expect(x.offen).toBeLessThan(x.bearbeitung);
    expect(x.offen).toBeLessThan(x.erledigt);
  });
});
