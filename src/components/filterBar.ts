// Filterleiste für Liste und Board: Suche + kompakte Auswahlfelder. Ändert die Query und meldet sie zurück.
import { L } from '../i18n';
import { h } from '../ui';
import type { Query } from '../logic/query';
import type { AppState } from '../state';
import { PRIORITIES, select } from './bits';
import { CATEGORY_NAMES } from '../logic/workflow';
import { isStaff } from '../logic/permissions';

export function filterBar(q: Query, s: AppState, onChange: (q: Query) => void, opts: { hideCategory?: boolean } = {}): HTMLElement {
  const emit = () => onChange({ ...q });
  const search = h('input', { type: 'search', class: 'f-search', placeholder: L('Suchen … ( / )', 'Search … ( / )'), value: q.text ?? '', 'aria-label': L('Suchen', 'Search') }) as HTMLInputElement;
  let t: ReturnType<typeof setTimeout>;
  search.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      q.text = search.value;
      emit();
    }, 180);
  });
  const one = <T extends string>(label: string, options: [T, string][], cur: string | undefined, set: (v: string) => void) => {
    const sel = select<string>([['', label], ...options], cur ?? '', (v) => {
      set(v);
      emit();
    }, { 'aria-label': label });
    sel.classList.toggle('set', !!cur);
    return sel;
  };
  const staff = isStaff(s.user);
  const catKey = q.categories?.length === 3 && !q.categories.includes('done') ? 'active' : q.categories?.length === 1 ? q.categories[0] : '';
  const parts: (HTMLElement | null)[] = [
    search,
    opts.hideCategory ? null : one(L('Status: alle', 'Status: all'), [['active', L('Offen (nicht erledigt)', 'Open (not done)')], ...(Object.entries(CATEGORY_NAMES) as [string, string][])], catKey, (v) => {
      q.categories = v === 'active' ? ['new', 'open', 'waiting'] : v ? [v as never] : undefined;
      q.status = undefined;
    }),
    one(L('Typ: alle', 'Type: all'), [...s.types.values()].filter((x) => !x.archived).sort((a, b) => a.order - b.order).map((x) => [x.uid, x.name]), q.types?.[0], (v) => (q.types = v ? [v] : undefined)),
    one(L('Priorität: alle', 'Priority: all'), (Object.entries(PRIORITIES) as [string, string][]), q.priority?.[0] ? String(q.priority[0]) : undefined, (v) => (q.priority = v ? [Number(v)] : undefined)),
    staff
      ? one(L('Bearbeiter: alle', 'Assignee: all'), [['me', L('Ich', 'Me')], ['none', L('Niemand', 'Nobody')], ...s.users.filter((u) => u.active && isStaff(u)).map((u) => [u.uid, u.name] as [string, string])], q.assignee?.[0], (v) => (q.assignee = v ? [v] : undefined))
      : null,
    staff && s.groups.length ? one(L('Gruppe: alle', 'Group: all'), [['none', L('Ohne Gruppe', 'No group')], ...s.groups.map((g) => [g.uid, g.name] as [string, string])], q.groups?.[0], (v) => (q.groups = v ? [v] : undefined)) : null,
    staff && s.settings.sla.enabled ? one(L('SLA: alle', 'SLA: all'), [['risk', L('gefährdet oder verletzt', 'at risk or breached')], ['breached', L('verletzt', 'breached')]], q.sla?.length === 2 ? 'risk' : q.sla?.[0], (v) => (q.sla = v === 'risk' ? ['warning', 'breached'] : v ? ['breached'] : undefined)) : null,
    one(L('Sortierung', 'Sort'), [['updated', L('Letzte Aktivität', 'Last activity')], ['created', L('Erstellt', 'Created')], ['priority', L('Priorität', 'Priority')], ['key', L('Nummer', 'Number')], ['sla', L('SLA-Frist', 'SLA due')]], q.sort, (v) => {
      q.sort = (v || undefined) as Query['sort'];
      q.dir = v === 'sla' || v === 'key' ? 'asc' : 'desc';
    }),
  ];
  const active = !!(q.text || q.types || q.priority || q.assignee || q.groups || q.sla || q.tags?.length);
  return h('div', { class: 'filter-bar' }, ...parts.filter(Boolean) as HTMLElement[],
    q.tags?.length ? h('button', { class: 'chip set', title: L('Schlagwort-Filter entfernen', 'Remove tag filter'), onclick: () => { q.tags = undefined; emit(); } }, '#', q.tags.join(' #'), ' ×') : '',
    active ? h('button', { class: 'ghost small', onclick: () => onChange({ categories: q.categories, sort: q.sort, dir: q.dir }) }, L('Filter zurücksetzen', 'Reset filters')) : '');
}
