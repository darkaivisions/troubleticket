// Board: Spalten = Status eines Workflows. Ziehen auf eine Spalte führt den passenden Übergang aus
// (nur erlaubte Ziele leuchten auf; bei Pflichtangaben öffnet sich der Dialog).
import { L } from '../i18n';
import { h, toast } from '../ui';
import { db, type Ticket } from '../db/schema';
import { loadState, queryCtx } from '../state';
import { canView, isStaff } from '../logic/permissions';
import { runQuery, slaOf, type Query } from '../logic/query';
import { transition, TicketError } from '../logic/tickets';
import { missingFor, transitionBetween } from '../logic/workflow';
import { avatar, colorVar, emptyState, pageHead, prioBadge, select, slaBadge } from '../components/bits';
import { filterBar } from '../components/filterBar';
import { navigate, render } from '../router';
import { transitionDialog } from './ticket';

const QKEY = 'tt-board-q';
const DONE_DAYS = 14;

export async function boardView(root: HTMLElement, params: string[]): Promise<void> {
  const s = await loadState();
  const wfs = [...s.workflows.values()].filter((w) => [...s.types.values()].some((t) => t.workflowUid === w.uid && !t.archived));
  if (!wfs.length) return void root.append(emptyState(L('Kein Workflow in Verwendung.', 'No workflow in use.')));
  // Standard: zuletzt gewählter Workflow, sonst der mit den meisten Tickets
  const counts = new Map<string, number>();
  await db.tickets.each((t) => {
    const w = s.types.get(t.typeUid)?.workflowUid;
    if (w && !t.deleted) counts.set(w, (counts.get(w) ?? 0) + 1);
  });
  const remembered = sessionStorage.getItem('tt-board-wf');
  const wf = wfs.find((w) => w.uid === params[0]) ?? wfs.find((w) => w.uid === remembered) ?? [...wfs].sort((a, b) => (counts.get(b.uid) ?? 0) - (counts.get(a.uid) ?? 0))[0];
  sessionStorage.setItem('tt-board-wf', wf.uid);
  const typeUids = new Set([...s.types.values()].filter((t) => t.workflowUid === wf.uid).map((t) => t.uid));
  let q: Query = {};
  try {
    q = JSON.parse(sessionStorage.getItem(QKEY) ?? '{}');
  } catch {
    /* egal */
  }
  const ctx = queryCtx(s);
  const doneCats = new Set(wf.statuses.filter((x) => x.category === 'done').map((x) => x.id));
  const horizon = new Date(Date.now() - DONE_DAYS * 86400_000).toISOString();
  const all = (await db.tickets.toArray()).filter((t) => typeUids.has(t.typeUid) && canView(s.user, t) && (!doneCats.has(t.statusId) || (t.resolvedAt ?? t.lastActivityAt) > horizon));
  const cols = h('div', { class: 'board' });
  let dragging: Ticket | null = null;

  const draw = () => {
    const list = runQuery(all, { ...q, categories: undefined }, ctx);
    cols.replaceChildren(...wf.statuses.map((st) => {
      const items = list.filter((t) => t.statusId === st.id);
      const col = h('section', { class: `bcol cat-${st.category}`, 'data-status': st.id },
        h('header', {}, h('span', { class: `dot cat-${st.category}` }), h('strong', {}, st.name), h('span', { class: 'cnt' }, items.length)),
        h('div', { class: 'bcards' }, ...items.map(card)),
        st.category === 'done' ? h('footer', { class: 'muted small' }, L(`letzte ${DONE_DAYS} Tage`, `last ${DONE_DAYS} days`)) : '');
      col.addEventListener('dragover', (e) => {
        if (!dragging || !col.classList.contains('can-drop')) return;
        e.preventDefault();
        col.classList.add('over');
      });
      col.addEventListener('dragleave', () => col.classList.remove('over'));
      col.addEventListener('drop', (e) => {
        e.preventDefault();
        col.classList.remove('over');
        if (dragging) void drop(dragging, st.id);
      });
      return col;
    }));
  };

  const card = (t: Ticket) => {
    const type = s.types.get(t.typeUid);
    const c = h('article', { class: 'bcard', draggable: 'true', tabindex: 0, style: `--c:${colorVar(type?.color ?? 0)}` },
      h('div', { class: 'row' }, h('span', { class: 'num muted' }, t.key), h('span', { class: 'spacer' }), prioBadge(t.priority)),
      h('div', { class: 'bt' }, t.title),
      h('div', { class: 'row' }, h('span', { class: 'type-tag', style: `--c:${colorVar(type?.color ?? 0)}` }, type?.name ?? ''), s.settings.sla.enabled && isStaff(s.user) ? slaBadge(slaOf(t, ctx)) ?? '' : '', h('span', { class: 'spacer' }), avatar(s.userMap.get(t.assigneeUid ?? ''))));
    c.addEventListener('click', () => navigate(`#/ticket/${encodeURIComponent(t.key)}`));
    c.addEventListener('keydown', (e) => e.key === 'Enter' && navigate(`#/ticket/${encodeURIComponent(t.key)}`));
    c.addEventListener('dragstart', (e) => {
      dragging = t;
      e.dataTransfer?.setData('text/plain', t.key);
      c.classList.add('dragging');
      cols.querySelectorAll<HTMLElement>('.bcol').forEach((col) => col.classList.toggle('can-drop', !!transitionBetween(wf, t, col.dataset.status!, s.user)));
      cols.classList.add('is-dragging');
    });
    c.addEventListener('dragend', () => {
      dragging = null;
      c.classList.remove('dragging');
      cols.classList.remove('is-dragging');
      cols.querySelectorAll('.bcol').forEach((col) => col.classList.remove('can-drop', 'over'));
    });
    return c;
  };

  const drop = async (t: Ticket, to: string) => {
    const tr = transitionBetween(wf, t, to, s.user);
    if (!tr) return;
    if (tr.requireComment || missingFor(tr, t, s.types.get(t.typeUid), { comment: 'x' }).length) return transitionDialog(tr, t, s);
    try {
      await transition(t.uid, tr.id, {}, { user: s.user });
      toast(`${t.key}: ${tr.name}`);
      await render();
    } catch (e) {
      if (e instanceof TicketError) toast(e.message);
      else throw e;
    }
  };

  const apply = (nq: Query) => {
    q = nq;
    try {
      sessionStorage.setItem(QKEY, JSON.stringify(q));
    } catch {
      /* egal */
    }
    bar.replaceWith((bar = filterBar(q, s, apply, { hideCategory: true })));
    draw();
  };
  let bar = filterBar(q, s, apply, { hideCategory: true });

  root.append(
    pageHead(L('Board', 'Board'),
      wfs.length > 1 ? select<string>(wfs.map((w) => [w.uid, L(`Workflow: ${w.name}`, `Workflow: ${w.name}`)] as [string, string]), wf.uid, (v) => navigate(`#/board/${v}`), { 'aria-label': L('Workflow', 'Workflow') }) : '',
      h('a', { class: 'btn primary', href: '#/neu' }, L('+ Neues Ticket', '+ New ticket'))),
    bar,
    h('div', { class: 'board-wrap' }, cols),
    h('p', { class: 'muted small' }, L('Karten auf eine Spalte ziehen, um den Status zu ändern – erlaubte Ziele werden hervorgehoben.', 'Drag cards onto a column to change status – allowed targets are highlighted.')),
  );
  draw();
}
