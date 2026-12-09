// Verwaltung (nur Admins): Unterseiten als Reiter.
import { L } from '../../i18n';
import { h } from '../../ui';
import { loadState } from '../../state';
import { emptyState } from '../../components/bits';
import { usersSection } from './users';
import { typesSection } from './types';
import { workflowsSection } from './workflows';
import { rulesSection } from './rules';
import { slaSection } from './sla';
import { trashSection } from './trash';

const SECTIONS = [
  { id: 'users', name: L('Benutzer & Gruppen', 'Users & groups'), view: usersSection },
  { id: 'types', name: L('Typen & Felder', 'Types & fields'), view: typesSection },
  { id: 'workflows', name: L('Workflows', 'Workflows'), view: workflowsSection },
  { id: 'rules', name: L('Automatisierung', 'Automation'), view: rulesSection },
  { id: 'sla', name: L('SLA & Team', 'SLA & team'), view: slaSection },
  { id: 'trash', name: L('Papierkorb', 'Trash'), view: trashSection },
];

export async function adminView(root: HTMLElement, params: string[]): Promise<void> {
  const s = await loadState();
  if (s.user.role !== 'admin') {
    root.append(emptyState(L('Die Verwaltung ist nur für Admins.', 'Administration is for admins only.')));
    return;
  }
  const sec = SECTIONS.find((x) => x.id === params[0]) ?? SECTIONS[0];
  root.append(
    h('div', { class: 'page-head' }, h('h1', {}, L('Verwaltung', 'Administration'))),
    h('nav', { class: 'view-tabs admin-tabs' }, ...SECTIONS.map((x) => h('a', { href: `#/admin/${x.id}`, class: x === sec ? 'on' : '' }, x.name))),
  );
  const body = h('div', { class: 'admin-body' });
  root.append(body);
  await sec.view(body, params.slice(1), s);
}
