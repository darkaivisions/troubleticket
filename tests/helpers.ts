import 'fake-indexeddb/auto';
import { AppDB, type User } from '../src/db/schema';
import { applyTemplate } from '../src/db/seed';
import type { TemplateId } from '../src/db/templates';
import { createUser } from '../src/logic/session';

let n = 0;
/** Frische Datenbank mit Vorlage, zwei Bearbeitern im ersten Team, einem Admin und einer Melderin. */
export async function team(template: TemplateId = 'it', prefix = 'A') {
  const d = new AppDB(`test-${++n}-${Math.random().toString(36).slice(2)}`);
  await applyTemplate(template, d);
  await d.meta.put({ key: 'devicePrefix', value: prefix });
  const group = (await d.groups.toArray())[0];
  const g = group ? [group.uid] : [];
  const admin = await createUser({ name: 'Ada Admin', role: 'admin' }, d);
  const anna = await createUser({ name: 'Anna Agent', role: 'agent', groups: g }, d);
  const bert = await createUser({ name: 'Bert Agent', role: 'agent', groups: g }, d);
  const rita = await createUser({ name: 'Rita Reporter', role: 'reporter' }, d);
  const types = await d.types.orderBy('order').toArray();
  return { d, admin, anna, bert, rita, group, types, as: (user: User) => ({ user }) };
}
export const tick = () => new Promise((r) => setTimeout(r, 3));
