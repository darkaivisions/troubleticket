import { L } from '../../i18n';
import { h, toast } from '../../ui';
import { db } from '../../db/schema';
import type { AppState } from '../../state';
import { fmtDate } from '../../components/bits';
import { restoreTicket } from '../../logic/tickets';
import { render } from '../../router';

export async function trashSection(root: HTMLElement, _p: string[], s: AppState): Promise<void> {
  const deleted = (await db.tickets.filter((t) => !!t.deleted).toArray()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  root.append(h('div', { class: 'card' },
    h('h2', {}, L('Gelöschte Tickets', 'Deleted tickets')),
    h('p', { class: 'muted small' }, L('Gelöschte Tickets bleiben als Markierung erhalten, damit das Löschen auf allen Geräten ankommt.', 'Deleted tickets are kept as a marker so the deletion reaches all devices.')),
    deleted.length
      ? h('table', { class: 'admin-table' }, h('tbody', {}, ...deleted.map((t) => h('tr', {},
        h('td', { class: 'num' }, h('a', { href: `#/ticket/${encodeURIComponent(t.key)}` }, t.key)), h('td', {}, t.title), h('td', { class: 'muted' }, fmtDate(t.createdAt)),
        h('td', { class: 'r' }, h('button', { onclick: async () => {
          await restoreTicket(t.uid, { user: s.user });
          toast(L(`${t.key} wiederhergestellt`, `${t.key} restored`));
          await render();
        } }, L('Wiederherstellen', 'Restore')))))))
      : h('p', { class: 'muted' }, L('Der Papierkorb ist leer.', 'The trash is empty.'))));
}
