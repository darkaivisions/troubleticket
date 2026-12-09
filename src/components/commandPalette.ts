// Befehlspalette (Strg+K): Tickets per Nummer/Titel öffnen, Seiten und Aktionen.
import { L } from '../i18n';
import { h, isApple } from '../ui';
import { db } from '../db/schema';
import { canView, can } from '../logic/permissions';
import { me, setSession } from '../logic/session';
import { navigate, render } from '../router';
import { prioBadge } from './bits';

interface Item {
  label: string;
  hint?: string;
  icon?: Node | string;
  run: () => void;
}

let open = false;

export async function openPalette(): Promise<void> {
  const user = me();
  if (open || !user) return;
  open = true;
  const tickets = (await db.tickets.toArray()).filter((t) => canView(user, t)).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  const pages: Item[] = [
    { label: L('Dashboard', 'Dashboard'), icon: '▦', run: () => navigate('#/dashboard') },
    { label: L('Tickets', 'Tickets'), icon: '☰', run: () => navigate('#/tickets') },
    { label: L('Board', 'Board'), icon: '▥', run: () => navigate('#/board') },
    ...(can(user, 'ticket.create') ? [{ label: L('Neues Ticket', 'New ticket'), hint: 'c', icon: '+', run: () => navigate('#/neu') }] : []),
    ...(user.role === 'admin' ? [
      { label: L('Verwaltung: Benutzer', 'Admin: users'), icon: '⚙', run: () => navigate('#/admin/users') },
      { label: L('Verwaltung: Workflows', 'Admin: workflows'), icon: '⚙', run: () => navigate('#/admin/workflows') },
      { label: L('Verwaltung: Automatisierung', 'Admin: automation'), icon: '⚡', run: () => navigate('#/admin/rules') },
    ] : []),
    { label: L('Einstellungen', 'Settings'), icon: '⚙', run: () => navigate('#/einstellungen') },
    { label: L('Benutzer wechseln', 'Switch user'), icon: '⇄', run: () => {
      setSession(null);
      void render();
    } },
  ];
  const dlg = h('dialog', { class: 'palette' }) as HTMLDialogElement;
  const inp = h('input', { placeholder: L('Ticket-Nr., Titel oder Befehl …', 'Ticket no., title or command …'), 'aria-label': L('Suchen', 'Search') }) as HTMLInputElement;
  const list = h('ul', { role: 'listbox' });
  let items: Item[] = [];
  let cur = 0;
  const close = () => {
    dlg.close();
    dlg.remove();
    open = false;
  };
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const draw = () => {
    const q = norm(inp.value.trim());
    const words = q.split(/\s+/).filter(Boolean);
    const tItems: Item[] = tickets
      .filter((t) => !words.length || words.every((w) => norm(`${t.key} ${t.title} ${t.tags.join(' ')}`).includes(w)))
      .sort((a, b) => Number(norm(b.key) === q) - Number(norm(a.key) === q))
      .slice(0, words.length ? 12 : 6)
      .map((t) => ({ label: t.title, hint: t.key, icon: prioBadge(t.priority), run: () => navigate(`#/ticket/${encodeURIComponent(t.key)}`) }));
    const pItems = pages.filter((p) => !words.length || words.every((w) => norm(p.label).includes(w)));
    items = [...tItems, ...pItems];
    cur = Math.min(cur, Math.max(0, items.length - 1));
    list.replaceChildren(...items.map((it, i) => {
      const li = h('li', { role: 'option', class: i === cur ? 'on' : '', 'aria-selected': String(i === cur) }, h('span', { class: 'ic' }, it.icon ?? ''), h('span', { class: 'lb' }, it.label), it.hint ? h('span', { class: 'muted num' }, it.hint) : '');
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        close();
        it.run();
      });
      return li;
    }));
    if (!items.length) list.append(h('li', { class: 'muted' }, L('Nichts gefunden', 'Nothing found')));
  };
  inp.addEventListener('input', () => {
    cur = 0;
    draw();
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') cur = Math.min(items.length - 1, cur + 1);
    else if (e.key === 'ArrowUp') cur = Math.max(0, cur - 1);
    else if (e.key === 'Enter' && items[cur]) {
      close();
      items[cur].run();
      return;
    } else return;
    e.preventDefault();
    draw();
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  });
  dlg.addEventListener('close', () => {
    dlg.remove();
    open = false;
  });
  dlg.addEventListener('click', (e) => e.target === dlg && close());
  dlg.append(inp, list, h('div', { class: 'palette-foot muted small' }, L('↑↓ wählen · Enter öffnen · Esc schließen', '↑↓ select · Enter open · Esc close')));
  document.body.append(dlg);
  dlg.showModal();
  draw();
  inp.focus();
}

export function mountPalette(): void {
  document.getElementById('search-btn')!.addEventListener('click', () => void openPalette());
  const kbd = document.getElementById('search-kbd');
  if (kbd) kbd.textContent = isApple() ? '⌘K' : L('Strg K', 'Ctrl K');
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      void openPalette();
    }
  });
}
