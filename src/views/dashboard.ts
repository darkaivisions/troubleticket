// Dashboard: Kennzahlen, Eingang vs. erledigt, Verteilung, älteste offene Tickets. Melder sehen ihre Meldungen.
import { L } from '../i18n';
import { h } from '../ui';
import { db, type Ticket } from '../db/schema';
import { loadState, queryCtx } from '../state';
import { canView, isStaff } from '../logic/permissions';
import { categoryOf, slaOf } from '../logic/query';
import { workflowOf } from '../logic/tickets';
import { statusOf, CATEGORY_NAMES } from '../logic/workflow';
import { avatar, colorVar, emptyState, pageHead, prioBadge, PRIORITIES, statusPill, timeEl, userLabel } from '../components/bits';
import { groupedBars, hBars } from '../components/chart';

const DAY = 86400_000;
const startOfWeek = (d: Date) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};

export async function dashboardView(root: HTMLElement): Promise<void> {
  const s = await loadState();
  const ctx = queryCtx(s);
  const all = (await db.tickets.toArray()).filter((t) => canView(s.user, t));
  const cat = (t: Ticket) => categoryOf(t, ctx);
  const open = all.filter((t) => cat(t) !== 'done');
  const staff = isStaff(s.user);
  const hello = h('p', { class: 'muted' }, L(`Hallo ${s.user.name.split(' ')[0]}`, `Hello ${s.user.name.split(' ')[0]}`), s.settings.teamName ? ` · ${s.settings.teamName}` : '');

  const row = (t: Ticket) => h('a', { class: 'trow', href: `#/ticket/${encodeURIComponent(t.key)}` },
    h('span', { class: 'num muted' }, t.key), prioBadge(t.priority), h('span', { class: 'tt' }, t.title), statusPill(statusOf(workflowOf(s, t), t.statusId)), staff ? avatar(s.userMap.get(t.assigneeUid ?? '')) : '', h('span', { class: 'muted small' }, timeEl(t.lastActivityAt)));

  if (!staff) {
    const mine = all.filter((t) => t.reporterUid === s.user.uid).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    root.append(
      pageHead(L('Meine Meldungen', 'My tickets'), h('a', { class: 'btn primary', href: '#/neu' }, L('+ Problem melden', '+ Report a problem'))),
      hello,
      h('div', { class: 'grid kpis' },
        kpi(L('Offen', 'Open'), mine.filter((t) => cat(t) !== 'done').length, '#/tickets/reported'),
        kpi(L('Warten auf dich', 'Waiting for you'), mine.filter((t) => cat(t) === 'waiting').length, '#/tickets/reported', L('Rückfragen beantworten', 'Answer questions')),
        kpi(L('Erledigt', 'Done'), mine.filter((t) => cat(t) === 'done').length, '#/tickets/done')),
      mine.length ? h('div', { class: 'card' }, h('h2', {}, L('Zuletzt aktiv', 'Recently active')), h('div', { class: 'trows' }, ...mine.slice(0, 12).map(row))) : emptyState(L('Du hast noch nichts gemeldet.', "You haven't reported anything yet."), h('a', { class: 'btn primary', href: '#/neu' }, L('Erstes Ticket anlegen', 'Create first ticket'))),
    );
    return;
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const sla = open.map((t) => slaOf(t, ctx).worst);
  const breached = sla.filter((x) => x === 'breached').length;
  const risk = sla.filter((x) => x === 'warning').length;

  // Eingang vs. erledigt – letzte 8 Wochen
  const w0 = startOfWeek(new Date()).getTime() - 7 * 7 * DAY;
  const weeks = Array.from({ length: 8 }, (_, i) => w0 + i * 7 * DAY);
  const bucket = (iso?: string) => (iso ? Math.floor((Date.parse(iso) - w0) / (7 * DAY)) : -1);
  const created = Array(8).fill(0);
  const solved = Array(8).fill(0);
  for (const t of all) {
    const c = bucket(t.createdAt);
    if (c >= 0 && c < 8) created[c]++;
    const r = cat(t) === 'done' ? bucket(t.resolvedAt) : -1;
    if (r >= 0 && r < 8) solved[r]++;
  }
  const chart = groupedBars(
    weeks.map((w, i) => {
      const d = new Date(w);
      return { label: `${d.getDate()}.${d.getMonth() + 1}.`, title: L(`Woche ab ${d.toLocaleDateString()}`, `Week of ${d.toLocaleDateString()}`), values: [created[i], solved[i]] };
    }),
    [{ name: L('Eingang', 'Created'), color: 'var(--pc0)' }, { name: L('Erledigt', 'Resolved'), color: 'var(--pc2)' }],
  );

  // Last je Bearbeiter
  const load = new Map<string, number>();
  for (const t of open) load.set(t.assigneeUid ?? '', (load.get(t.assigneeUid ?? '') ?? 0) + 1);
  const people = [...load.entries()].sort((a, b) => b[1] - a[1]).map(([uid, n]) => ({ label: uid ? userLabel(s.userMap.get(uid)) : h('span', { class: 'muted' }, L('Nicht zugewiesen', 'Unassigned')), value: n, href: uid ? undefined : '#/tickets/unassigned' }));

  // Verteilung nach Status-Kategorie und Priorität
  const byCat = (['new', 'open', 'waiting'] as const).map((c) => ({ label: CATEGORY_NAMES[c], value: open.filter((t) => cat(t) === c).length, color: `var(--cat-${c})` }));
  const byPrio = ([1, 2, 3, 4] as const).map((p) => ({ label: h('span', { class: 'row' }, prioBadge(p), PRIORITIES[p]), value: open.filter((t) => t.priority === p).length }));
  const byType = [...s.types.values()].map((ty) => ({ label: ty.name, value: open.filter((t) => t.typeUid === ty.uid).length, color: colorVar(ty.color) })).filter((x) => x.value);

  const oldest = [...open].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, 6);
  const mine = open.filter((t) => t.assigneeUid === s.user.uid).sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt)).slice(0, 8);

  root.append(
    pageHead(L('Dashboard', 'Dashboard'), h('a', { class: 'btn primary', href: '#/neu' }, L('+ Neues Ticket', '+ New ticket'))),
    hello,
    h('div', { class: 'grid kpis' },
      kpi(L('Offen', 'Open'), open.length, '#/tickets/open', L(`${open.filter((t) => cat(t) === 'new').length} neu`, `${open.filter((t) => cat(t) === 'new').length} new`)),
      kpi(L('Mir zugewiesen', 'Assigned to me'), open.filter((t) => t.assigneeUid === s.user.uid).length, '#/tickets/mine'),
      kpi(L('Nicht zugewiesen', 'Unassigned'), open.filter((t) => !t.assigneeUid).length, '#/tickets/unassigned'),
      s.settings.sla.enabled ? kpi(L('SLA', 'SLA'), breached + risk, '#/tickets/sla', L(`${breached} verletzt · ${risk} gefährdet`, `${breached} breached · ${risk} at risk`), breached ? 'bad' : risk ? 'warn' : 'good') : '',
      kpi(L('Heute erledigt', 'Resolved today'), all.filter((t) => cat(t) === 'done' && t.resolvedAt && Date.parse(t.resolvedAt) >= today.getTime()).length, '#/tickets/done', L(`${all.filter((t) => t.createdAt >= new Date(today).toISOString()).length} heute neu`, `${all.filter((t) => t.createdAt >= new Date(today).toISOString()).length} new today`))),
    h('div', { class: 'grid two' },
      h('div', { class: 'card' }, h('h2', {}, L('Eingang vs. erledigt (Wochen)', 'Created vs. resolved (weeks)')), chart),
      h('div', { class: 'card' }, h('h2', {}, L('Offene Tickets je Bearbeiter', 'Open tickets per assignee')), hBars(people, L('Keine offenen Tickets 🎉', 'No open tickets 🎉')))),
    h('div', { class: 'grid three' },
      h('div', { class: 'card' }, h('h2', {}, L('Nach Status', 'By status')), hBars(byCat)),
      h('div', { class: 'card' }, h('h2', {}, L('Nach Priorität', 'By priority')), hBars(byPrio)),
      h('div', { class: 'card' }, h('h2', {}, L('Nach Typ', 'By type')), hBars(byType))),
    h('div', { class: 'grid two' },
      h('div', { class: 'card' }, h('h2', {}, L('Meine nächsten Tickets', 'My next tickets')), mine.length ? h('div', { class: 'trows' }, ...mine.map(row)) : h('p', { class: 'muted' }, L('Nichts zugewiesen.', 'Nothing assigned.'))),
      h('div', { class: 'card' }, h('h2', {}, L('Älteste offene Tickets', 'Oldest open tickets')), oldest.length ? h('div', { class: 'trows' }, ...oldest.map((t) => row(t))) : h('p', { class: 'muted' }, '—'))),
  );
}

function kpi(label: string, value: number, href: string, sub?: string, tone?: 'good' | 'warn' | 'bad'): HTMLElement {
  return h('a', { class: `card kpi${tone ? ' ' + tone : ''}`, href }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'sub' }, sub) : '');
}
