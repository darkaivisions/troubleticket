// Ticketliste mit Ansichten (vordefiniert + gespeichert), Filterleiste, Tastaturbedienung und Sammelaktionen.
import { L } from '../i18n';
import { h, toast } from '../ui';
import { db, newUid, type Priority, type SavedView, type Ticket } from '../db/schema';
import { loadState, queryCtx, type AppState } from '../state';
import { BUILTIN_VIEWS, runQuery, slaOf, type Query } from '../logic/query';
import { can, canView, isStaff } from '../logic/permissions';
import { deleteTicket, TicketError, updateTicket, workflowOf } from '../logic/tickets';
import { statusOf } from '../logic/workflow';
import { avatar, colorVar, confirmDialog, emptyState, pageHead, prioBadge, PRIORITIES, promptDialog, select, slaBadge, statusPill, timeEl } from '../components/bits';
import { filterBar } from '../components/filterBar';
import { navigate, render } from '../router';

const stateKey = (id: string) => `tt-q:${id}`;
function loadQuery(id: string, base: Query): Query {
  try {
    const v = sessionStorage.getItem(stateKey(id));
    return v ? (JSON.parse(v) as Query) : { ...base };
  } catch {
    return { ...base };
  }
}
function saveQuery(id: string, q: Query) {
  try {
    sessionStorage.setItem(stateKey(id), JSON.stringify(q));
  } catch {
    /* egal */
  }
}

export function availableViews(s: AppState, saved: SavedView[]) {
  const staff = isStaff(s.user);
  const builtins = BUILTIN_VIEWS.filter((v) => staff || !v.staffOnly).filter((v) => staff || v.id !== 'all' || s.user.role === 'viewer');
  const mine = saved.filter((v) => !v.ownerUid || v.ownerUid === s.user.uid).sort((a, b) => a.order - b.order);
  return [...builtins.map((v) => ({ id: v.id, name: v.name, query: v.query, saved: undefined as SavedView | undefined })), ...mine.map((v) => ({ id: v.uid, name: v.name, query: v.query, saved: v }))];
}

export const defaultViewId = (s: AppState) => (isStaff(s.user) ? 'open' : s.user.role === 'viewer' ? 'open' : 'reported');

export async function ticketsView(root: HTMLElement, params: string[]): Promise<void> {
  const s = await loadState();
  const saved = await db.views.toArray();
  const views = availableViews(s, saved);
  const view = views.find((v) => v.id === params[0]) ?? views.find((v) => v.id === defaultViewId(s))!;
  let q = loadQuery(view.id, view.query);
  const ctx = queryCtx(s);
  const all = (await db.tickets.toArray()).filter((t) => canView(s.user, t));
  const staff = isStaff(s.user);
  const bulk = can(s.user, 'ticket.bulk');
  const selected = new Set<string>();

  const tabs = h('div', { class: 'view-tabs', role: 'tablist' }, ...views.map((v) => {
    const count = runQuery(all, v.query, ctx).length;
    return h('a', { href: `#/tickets/${v.id}`, class: v.id === view.id ? 'on' : '', role: 'tab', 'aria-selected': String(v.id === view.id) }, v.name, h('span', { class: 'cnt' }, count));
  }));

  const listBox = h('div');
  const bulkBar = h('div', { class: 'bulk-bar', hidden: true });
  let rows: Ticket[] = [];
  let cursor = -1;

  const draw = () => {
    rows = runQuery(all, q, ctx);
    cursor = Math.min(cursor, rows.length - 1);
    if (!rows.length) {
      listBox.replaceChildren(emptyState(all.length ? L('Keine Tickets für diese Auswahl.', 'No tickets match this selection.') : L('Noch keine Tickets – leg das erste an.', 'No tickets yet – create the first one.'), h('a', { class: 'btn primary', href: '#/neu' }, L('Neues Ticket', 'New ticket'))));
      return;
    }
    const table = h('table', { class: 'tlist' },
      h('thead', {}, h('tr', {},
        bulk ? h('th', { class: 'cb' }, selAll()) : '',
        h('th', {}, L('Nr.', 'No.')), h('th', {}, L('Titel', 'Title')), h('th', {}, L('Status', 'Status')), h('th', { class: 'c' }, L('Prio', 'Prio')),
        staff ? h('th', { class: 'c' }, L('Bearbeiter', 'Assignee')) : '', staff && s.settings.sla.enabled ? h('th', {}, 'SLA') : '', h('th', { class: 'r' }, L('Aktivität', 'Activity')))),
      h('tbody', {}, ...rows.map((t, i) => row(t, i))));
    listBox.replaceChildren(h('div', { class: 'table-wrap' }, table), h('p', { class: 'muted small' }, L(`${rows.length} Tickets · Tastatur: j/k wählen, Enter öffnen, x markieren, c neu`, `${rows.length} tickets · keys: j/k move, Enter open, x select, c new`)));
  };

  const selAll = () => {
    const cb = h('input', { type: 'checkbox', 'aria-label': L('Alle markieren', 'Select all') }) as HTMLInputElement;
    cb.checked = rows.length > 0 && rows.every((r) => selected.has(r.uid));
    cb.addEventListener('change', () => {
      rows.forEach((r) => (cb.checked ? selected.add(r.uid) : selected.delete(r.uid)));
      draw();
      drawBulk();
    });
    return cb;
  };

  const row = (t: Ticket, i: number) => {
    const type = s.types.get(t.typeUid);
    const st = statusOf(workflowOf(s, t), t.statusId);
    const info = slaOf(t, ctx);
    const tr = h('tr', { class: `${i === cursor ? 'cursor ' : ''}${selected.has(t.uid) ? 'sel' : ''}`, 'data-uid': t.uid, onclick: (e: Event) => {
      if ((e.target as Element).closest('input, a, button')) return;
      navigate(`#/ticket/${encodeURIComponent(t.key)}`);
    } },
      bulk ? h('td', { class: 'cb' }, (() => {
        const cb = h('input', { type: 'checkbox', 'aria-label': t.key }) as HTMLInputElement;
        cb.checked = selected.has(t.uid);
        cb.addEventListener('change', () => {
          if (cb.checked) selected.add(t.uid);
          else selected.delete(t.uid);
          tr.classList.toggle('sel', cb.checked);
          drawBulk();
        });
        return cb;
      })()) : '',
      h('td', { class: 'key num' }, t.key),
      h('td', { class: 'title' },
        h('a', { href: `#/ticket/${encodeURIComponent(t.key)}` }, t.title),
        h('div', { class: 'sub' }, h('span', { class: 'type-tag', style: `--c:${colorVar(type?.color ?? 0)}` }, type?.name ?? '?'), ...t.tags.map((x) => h('button', { class: 'tag-chip', onclick: () => {
          q.tags = [...new Set([...(q.tags ?? []), x])];
          apply(q);
        } }, '#', x)))),
      h('td', {}, statusPill(st, t.statusId)),
      h('td', { class: 'c' }, prioBadge(t.priority)),
      staff ? h('td', { class: 'c' }, avatar(s.userMap.get(t.assigneeUid ?? ''))) : '',
      staff && s.settings.sla.enabled ? h('td', {}, slaBadge(info) ?? '') : '',
      h('td', { class: 'r muted' }, timeEl(t.lastActivityAt)));
    return tr;
  };

  const drawBulk = () => {
    bulkBar.hidden = !selected.size;
    if (!selected.size) return;
    const run = async (fn: (uid: string) => Promise<unknown>) => {
      let ok = 0;
      for (const uid of selected) {
        try {
          await fn(uid);
          ok++;
        } catch (e) {
          if (!(e instanceof TicketError)) throw e;
        }
      }
      toast(L(`${ok} von ${selected.size} Tickets geändert`, `${ok} of ${selected.size} tickets changed`));
      selected.clear();
      await render();
    };
    const actor = { user: s.user };
    bulkBar.replaceChildren(
      h('strong', {}, L(`${selected.size} markiert`, `${selected.size} selected`)),
      select<string>([['', L('Zuweisen an …', 'Assign to …')], ['none', L('Niemand', 'Nobody')], ...s.users.filter((u) => u.active && isStaff(u)).map((u) => [u.uid, u.name] as [string, string])], '', (v) => {
        if (v) void run((uid) => updateTicket(uid, { assigneeUid: v === 'none' ? undefined : v }, actor));
      }),
      select<string>([['', L('Priorität …', 'Priority …')], ...(Object.entries(PRIORITIES) as [string, string][])], '', (v) => {
        if (v) void run((uid) => updateTicket(uid, { priority: Number(v) as Priority }, actor));
      }),
      h('button', { onclick: async () => {
        const tag = (await promptDialog(L('Schlagwort hinzufügen', 'Add tag'), L('Schlagwort', 'Tag')))?.trim().replace(/^#/, '');
        if (tag) void run(async (uid) => updateTicket(uid, { tags: [...new Set([...(await db.tickets.get(uid))!.tags, tag])] }, actor));
      } }, L('+ Schlagwort', '+ Tag')),
      can(s.user, 'ticket.delete') ? h('button', { class: 'danger', onclick: async () => {
        if (await confirmDialog(L('Tickets löschen?', 'Delete tickets?'), L(`${selected.size} Tickets werden gelöscht (in der Verwaltung wiederherstellbar).`, `${selected.size} tickets will be deleted (restorable in administration).`), L('Löschen', 'Delete'), true)) void run((uid) => deleteTicket(uid, actor));
      } }, L('Löschen', 'Delete')) : '',
      h('button', { class: 'ghost', onclick: () => {
        selected.clear();
        draw();
        drawBulk();
      } }, L('Auswahl aufheben', 'Clear selection')),
    );
  };

  const apply = (nq: Query) => {
    q = nq;
    saveQuery(view.id, q);
    bar.replaceWith((bar = filterBar(q, s, apply)));
    draw();
  };
  let bar = filterBar(q, s, apply);

  const saveView = async () => {
    const name = (await promptDialog(L('Ansicht speichern', 'Save view'), L('Name der Ansicht', 'View name'), view.saved?.name ?? ''))?.trim();
    if (!name) return;
    const shared = s.user.role === 'admin' && (await confirmDialog(L('Für alle sichtbar?', 'Visible to everyone?'), L('Soll die Ansicht für das ganze Team erscheinen? (Sonst nur für dich.)', 'Should the view appear for the whole team? (Otherwise only for you.)'), L('Für alle', 'For everyone')));
    const v: SavedView = { uid: newUid(), name, query: q, order: saved.length, ...(shared ? {} : { ownerUid: s.user.uid }) };
    await db.views.put(v);
    toast(L('Ansicht gespeichert', 'View saved'));
    navigate(`#/tickets/${v.uid}`);
  };

  const exportCsv = async () => {
    const { exportTicketsCsv } = await import('../io/export');
    await exportTicketsCsv(rows, s);
  };

  root.append(
    pageHead(L('Tickets', 'Tickets'),
      staff ? h('button', { onclick: saveView, title: L('Aktuelle Filter als Ansicht speichern', 'Save current filters as a view') }, L('Ansicht speichern', 'Save view')) : '',
      view.saved && (view.saved.ownerUid === s.user.uid || s.user.role === 'admin') ? h('button', { class: 'ghost', onclick: async () => {
        if (await confirmDialog(L('Ansicht löschen?', 'Delete view?'), view.name, L('Löschen', 'Delete'), true)) {
          await db.views.delete(view.saved!.uid);
          navigate('#/tickets');
        }
      } }, L('Ansicht löschen', 'Delete view')) : '',
      h('button', { onclick: exportCsv, title: L('Gefilterte Liste als CSV (öffnet in Excel)', 'Filtered list as CSV (opens in Excel)') }, 'CSV'),
      can(s.user, 'ticket.create') ? h('a', { class: 'btn primary', href: '#/neu' }, L('+ Neues Ticket', '+ New ticket')) : ''),
    tabs,
    bar,
    bulkBar,
    listBox,
  );
  draw();

  // Tastatur: j/k, Enter, x, c, /
  const onKey = (e: KeyboardEvent) => {
    if (!listBox.isConnected) return document.removeEventListener('keydown', onKey);
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest('input, textarea, select, dialog')) return;
    const move = (d: number) => {
      cursor = Math.max(0, Math.min(rows.length - 1, cursor + d));
      listBox.querySelectorAll('tbody tr').forEach((r, i) => r.classList.toggle('cursor', i === cursor));
      listBox.querySelectorAll('tbody tr')[cursor]?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'j' || e.key === 'ArrowDown') move(1);
    else if (e.key === 'k' || e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Enter' && rows[cursor]) navigate(`#/ticket/${encodeURIComponent(rows[cursor].key)}`);
    else if (e.key === 'x' && rows[cursor] && bulk) {
      const uid = rows[cursor].uid;
      if (selected.has(uid)) selected.delete(uid);
      else selected.add(uid);
      draw();
      drawBulk();
    } else if (e.key === '/') {
      e.preventDefault();
      (bar.querySelector('.f-search') as HTMLInputElement)?.focus();
    } else if (e.key === 'c' && can(s.user, 'ticket.create')) navigate('#/neu');
    else return;
    if (e.key.startsWith('Arrow')) e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', () => document.removeEventListener('keydown', onKey), { once: true });
}
