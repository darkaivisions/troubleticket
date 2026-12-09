// Kopfzeile: Benachrichtigungsglocke und Benutzermenü.
import { L } from '../i18n';
import { h } from '../ui';
import { db } from '../db/schema';
import { markAllSeen, noticesFor } from '../logic/notifications';
import { me, setSession } from '../logic/session';
import { ROLES } from '../logic/permissions';
import { navigate, render } from '../router';
import { avatar, relTime } from './bits';

function popover(anchor: HTMLElement, build: (close: () => void) => Node[]): void {
  document.querySelector('.pop')?.remove();
  const pop = h('div', { class: 'pop', role: 'dialog' });
  const close = () => {
    pop.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc);
    anchor.setAttribute('aria-expanded', 'false');
  };
  const outside = (e: Event) => !pop.contains(e.target as Node) && !anchor.contains(e.target as Node) && close();
  const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
  pop.append(...build(close));
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = `${r.bottom + 6}px`;
  pop.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', esc);
}

let lastUnread = -1;

export async function refreshTopbar(): Promise<void> {
  const u = me();
  const userBtn = document.getElementById('user-btn')!;
  const bell = document.getElementById('bell-btn')!;
  const count = document.getElementById('bell-count')!;
  userBtn.hidden = bell.hidden = !u;
  document.querySelectorAll<HTMLElement>('#nav a[data-route="admin"]').forEach((a) => (a.hidden = u?.role !== 'admin'));
  document.querySelectorAll<HTMLElement>('#nav a[data-route="neu"], #mini-nav a[data-route="neu"]').forEach((a) => (a.hidden = !u || u.role === 'viewer'));
  if (!u) return;
  userBtn.replaceChildren(avatar(u), h('span', { class: 'lbl' }, u.name.split(' ')[0]));
  userBtn.title = `${u.name} · ${ROLES[u.role].name}`;
  const notices = await noticesFor(u, 40);
  const unread = notices.filter((n) => n.unread);
  count.hidden = !unread.length;
  count.textContent = unread.length > 9 ? '9+' : String(unread.length);
  // Desktop-Benachrichtigung bei neuen Hinweisen
  if (lastUnread >= 0 && unread.length > lastUnread && (await db.meta.get('desktopNotify'))?.value === 'on' && 'Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    const n = unread[0];
    const note = new Notification(`${n.ticket.key}: ${n.ticket.title}`, { body: n.text, tag: n.event.uid });
    note.onclick = () => {
      window.focus();
      navigate(`#/ticket/${encodeURIComponent(n.ticket.key)}`);
    };
  }
  lastUnread = unread.length;
}

export function mountTopbar(): void {
  const bell = document.getElementById('bell-btn')!;
  bell.addEventListener('click', async () => {
    const u = me();
    if (!u) return;
    const notices = await noticesFor(u, 40);
    popover(bell, (close) => [
      h('div', { class: 'row pop-head' }, h('strong', {}, L('Benachrichtigungen', 'Notifications')), h('span', { class: 'spacer' }), notices.some((n) => n.unread) ? h('button', { class: 'link', onclick: async () => {
        await markAllSeen(u);
        close();
        await refreshTopbar();
      } }, L('Alle gelesen', 'Mark all read')) : ''),
      notices.length ? h('ul', { class: 'notices' }, ...notices.map((n) => h('li', { class: n.unread ? 'unread' : '' }, h('a', { href: `#/ticket/${encodeURIComponent(n.ticket.key)}`, onclick: () => close() },
        h('div', { class: 'row' }, h('span', { class: 'num muted' }, n.ticket.key), h('span', { class: 'nt' }, n.ticket.title)),
        h('div', { class: 'muted small' }, n.event.ruleName ? '⚡ ' : '', n.text, ' · ', relTime(n.event.at)))))) : h('p', { class: 'muted' }, L('Keine Benachrichtigungen.', 'No notifications.')),
    ]);
  });
  const userBtn = document.getElementById('user-btn')!;
  userBtn.addEventListener('click', () => {
    const u = me();
    if (!u) return;
    popover(userBtn, (close) => [
      h('div', { class: 'row pop-head' }, avatar(u, 'md'), h('div', {}, h('strong', {}, u.name), h('div', { class: 'muted small' }, ROLES[u.role].name))),
      h('div', { class: 'menu' },
        h('a', { href: '#/tickets/mine', onclick: close }, L('Meine Tickets', 'My tickets')),
        h('a', { href: '#/einstellungen', onclick: close }, L('Profil & Einstellungen', 'Profile & settings')),
        h('button', { class: 'link', onclick: () => {
          close();
          setSession(null);
          void render();
        } }, L('Benutzer wechseln / abmelden', 'Switch user / sign out'))),
    ]);
  });
}
