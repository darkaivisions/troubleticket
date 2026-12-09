// Ein Ticket: Kopf mit Statusknöpfen (erlaubte Übergänge), Beschreibung, Zeitleiste, Kommentar, Felder rechts.
import { L } from '../i18n';
import { h, keyLabel, toast } from '../ui';
import { db, type Change, type Priority, type Ticket, type TicketEvent, type WfTransition } from '../db/schema';
import { loadState, queryCtx, type AppState } from '../state';
import { can, canView, isStaff } from '../logic/permissions';
import { addComment, deleteTicket, restoreTicket, TicketError, transition, updateTicket, workflowOf, type TicketPatch } from '../logic/tickets';
import { allowedTransitions, fieldFilled, fieldLabel, missingFor, statusOf } from '../logic/workflow';
import { slaOf } from '../logic/query';
import { fmtDuration, type SlaClock } from '../logic/sla';
import { avatar, colorVar, confirmDialog, emptyState, fmtDate, prioBadge, PRIORITIES, richText, select, statusPill, timeEl, userLabel } from '../components/bits';
import { fieldInput, fieldText } from '../components/fieldInput';
import { modal } from '../io/secureExport';
import { navigate, render } from '../router';

async function findTicket(ref: string): Promise<Ticket | undefined> {
  return (await db.tickets.where('key').equals(ref).first()) ?? (await db.tickets.get(ref));
}

const guard = async (fn: () => Promise<unknown>, ok?: string) => {
  try {
    await fn();
    if (ok) toast(ok);
    await render();
  } catch (e) {
    if (e instanceof TicketError) toast(e.message);
    else throw e;
  }
};

export async function ticketView(root: HTMLElement, params: string[]): Promise<void> {
  const s = await loadState();
  const t = await findTicket(params[0] ?? '');
  if (!t || (!canView(s.user, t) && !(t.deleted && s.user.role === 'admin'))) {
    root.append(emptyState(L('Dieses Ticket gibt es nicht oder du darfst es nicht sehen.', "This ticket doesn't exist or you may not see it."), h('a', { class: 'btn', href: '#/tickets' }, L('Zur Liste', 'To the list'))));
    return;
  }
  const type = s.types.get(t.typeUid);
  const wf = workflowOf(s, t);
  const st = statusOf(wf, t.statusId);
  const staff = isStaff(s.user);
  const canEdit = can(s.user, 'ticket.edit', t) && !t.deleted;
  const canAssign = can(s.user, 'ticket.assign', t) && !t.deleted;
  const actor = { user: s.user };
  const events = (await db.events.where('ticketUid').equals(t.uid).sortBy('at')).filter((e) => e.kind !== 'marker' && (staff || (e.kind !== 'note' && e.kind !== 'notify')));

  // ---------- Kopf ----------
  const transitions = wf && !t.deleted ? allowedTransitions(wf, t, s.user) : [];
  const titleEl = h('h1', { class: 'ticket-title' }, t.title);
  if (canEdit) {
    titleEl.title = L('Zum Bearbeiten klicken', 'Click to edit');
    titleEl.classList.add('editable');
    titleEl.addEventListener('click', () => {
      const inp = h('input', { class: 'title-input', value: t.title }) as HTMLInputElement;
      const save = () => void guard(() => updateTicket(t.uid, { title: inp.value }, actor));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') void render();
      });
      inp.addEventListener('blur', save);
      titleEl.replaceWith(inp);
      inp.focus();
      inp.select();
    }, { once: true });
  }
  const head = h('div', { class: 'ticket-head' },
    h('div', { class: 'crumbs' },
      h('a', { href: '#/tickets' }, L('Tickets', 'Tickets')), ' / ',
      h('span', { class: 'num' }, t.key), ' · ',
      h('span', { class: 'type-tag', style: `--c:${colorVar(type?.color ?? 0)}` }, type?.name ?? '?'),
      t.deleted ? h('span', { class: 'pill cat-done' }, L('gelöscht', 'deleted')) : ''),
    titleEl,
    h('div', { class: 'row trans' },
      statusPill(st, t.statusId),
      ...transitions.map((tr) => h('button', { class: tr.to && statusOf(wf, tr.to)?.category === 'done' ? 'primary' : '', onclick: () => void doTransition(tr) }, tr.name)),
      h('span', { class: 'spacer' }),
      t.deleted && s.user.role === 'admin' ? h('button', { onclick: () => void guard(() => restoreTicket(t.uid, actor), L('Wiederhergestellt', 'Restored')) }, L('Wiederherstellen', 'Restore')) : '',
      can(s.user, 'ticket.delete', t) && !t.deleted ? h('button', { class: 'ghost danger-ink', onclick: async () => {
        if (await confirmDialog(L(`${t.key} löschen?`, `Delete ${t.key}?`), L('Das Ticket wird für alle ausgeblendet. Admins können es wiederherstellen.', 'The ticket will be hidden for everyone. Admins can restore it.'), L('Löschen', 'Delete'), true)) {
          await deleteTicket(t.uid, actor);
          toast(L('Gelöscht', 'Deleted'));
          navigate('#/tickets');
        }
      } }, L('Löschen', 'Delete')) : ''),
  );

  async function doTransition(tr: WfTransition) {
    const missing = missingFor(tr, t!, type, { comment: tr.requireComment ? '' : 'x' }).length;
    if (!missing && !tr.requireComment) return guard(() => transition(t!.uid, tr.id, {}, { user: s.user }), L(`→ ${statusOf(wf, tr.to)?.name}`, `→ ${statusOf(wf, tr.to)?.name}`));
    await transitionDialog(tr, t!, s);
  }

  // ---------- Beschreibung ----------
  const desc = h('section', { class: 'card desc' },
    h('div', { class: 'meta-line' }, userLabel(s.userMap.get(t.reporterUid)), h('span', { class: 'muted' }, L('hat gemeldet', 'reported'), ' · ', timeEl(t.createdAt)),
      canEdit ? h('button', { class: 'ghost small', onclick: () => editDescription() }, L('Bearbeiten', 'Edit')) : ''),
    t.description ? richText(t.description) : h('p', { class: 'muted' }, L('Keine Beschreibung.', 'No description.')));
  const editDescription = () => {
    const ta = h('textarea', { rows: 8, class: 'full' }) as HTMLTextAreaElement;
    ta.value = t.description;
    desc.replaceChildren(ta, h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => void guard(() => updateTicket(t.uid, { description: ta.value }, actor)) }, L('Speichern', 'Save')),
      h('button', { class: 'ghost', onclick: () => void render() }, L('Abbrechen', 'Cancel'))));
    ta.focus();
  };

  // ---------- Zeitleiste ----------
  const timeline = h('ol', { class: 'timeline' }, ...events.map((e) => eventItem(e, t, s)));

  // ---------- Kommentar ----------
  const canComment = can(s.user, 'ticket.comment', t) && !t.deleted;
  const canNote = can(s.user, 'ticket.note', t) && !t.deleted;
  let internal = false;
  const ta = h('textarea', { rows: 3, placeholder: L('Antworten … (@Name erwähnt, **fett**, `code`)', 'Reply … (@name mentions, **bold**, `code`)') }) as HTMLTextAreaElement;
  const modeBtn = h('button', { type: 'button', class: 'ghost small mode', onclick: () => setMode(!internal) });
  const composer = h('div', { class: 'composer card' });
  const setMode = (v: boolean) => {
    internal = v;
    composer.classList.toggle('internal', v);
    modeBtn.textContent = v ? L('🔒 Interne Notiz', '🔒 Internal note') : L('💬 Antwort (öffentlich)', '💬 Reply (public)');
    modeBtn.title = v ? L('Nur für Bearbeiter sichtbar – klicken für öffentliche Antwort', 'Visible to agents only – click for public reply') : L('Auch für den Melder sichtbar – klicken für interne Notiz', 'Visible to the reporter – click for internal note');
  };
  const send = () => {
    if (!ta.value.trim()) return;
    void guard(() => addComment(t.uid, ta.value, internal, actor), internal ? L('Notiz gespeichert', 'Note saved') : L('Kommentar gesendet', 'Comment sent'));
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
  });
  if (canComment || canNote) {
    setMode(!canComment);
    composer.append(ta, h('div', { class: 'row' }, canComment && canNote ? modeBtn : h('span', { class: 'muted small' }, internal ? L('Interne Notiz', 'Internal note') : ''), h('span', { class: 'spacer' }), h('span', { class: 'muted small' }, keyLabel('ctrl', 'Enter')), h('button', { class: 'primary', onclick: send }, L('Senden', 'Send'))));
  }

  // ---------- Seitenleiste ----------
  const side = h('aside', { class: 'ticket-side' }, fieldsCard(t, s, canEdit, canAssign), slaCard(t, s), tagsCard(t, s, canEdit));

  root.append(head, h('div', { class: 'ticket-grid' }, h('div', { class: 'ticket-main' }, desc, h('h2', { class: 'section-h' }, L('Verlauf', 'Activity')), timeline, canComment || canNote ? composer : ''), side));
}

// ---------- Übergangs-Dialog (Pflichtangaben + Kommentar) ----------

export async function transitionDialog(tr: WfTransition, t: Ticket, s: AppState): Promise<void> {
  const type = s.types.get(t.typeUid);
  const wf = workflowOf(s, t)!;
  const patch: TicketPatch = { fields: {} };
  const inputs: HTMLElement[] = [];
  for (const f of tr.requiredFields) {
    if (fieldFilled(t, f) || (f === 'assignee' && tr.assignSelf)) continue;
    if (f === 'assignee') inputs.push(h('label', { class: 'field' }, fieldLabel(f), select<string>([['', '—'], ...s.users.filter((u) => u.active && isStaff(u)).map((u) => [u.uid, u.name] as [string, string])], '', (v) => (patch.assigneeUid = v || undefined))));
    else if (f === 'group') inputs.push(h('label', { class: 'field' }, fieldLabel(f), select<string>([['', '—'], ...s.groups.map((g) => [g.uid, g.name] as [string, string])], '', (v) => (patch.groupUid = v || undefined))));
    else {
      const def = type?.fields.find((x) => x.id === f);
      if (def) inputs.push(h('label', { class: 'field' }, def.label, fieldInput(def, undefined, (v) => (patch.fields![f] = v), s.users)));
    }
  }
  const staff = isStaff(s.user);
  const ta = h('textarea', { rows: 4, placeholder: tr.requireComment ? L('Kommentar (erforderlich)', 'Comment (required)') : L('Kommentar (optional)', 'Comment (optional)') }) as HTMLTextAreaElement;
  const internalCb = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const err = h('p', { class: 'warn' });
  await modal((close) => {
    const ok = async () => {
      try {
        if (patch.assigneeUid || patch.groupUid || Object.keys(patch.fields!).length) {
          if (!Object.keys(patch.fields!).length) delete patch.fields;
          await updateTicket(t.uid, patch, { user: s.user });
        }
        await transition(t.uid, tr.id, { comment: ta.value, internal: internalCb.checked }, { user: s.user });
        close(true);
        toast(`→ ${statusOf(wf, tr.to)?.name}`);
        await render();
      } catch (e) {
        if (e instanceof TicketError) err.textContent = e.message;
        else throw e;
      }
    };
    ta.addEventListener('keydown', (e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && void ok());
    return [
      h('div', { class: 'wiz-steps' }, `${statusOf(wf, t.statusId)?.name} → ${statusOf(wf, tr.to)?.name}`),
      h('h2', {}, tr.name),
      ...inputs,
      h('label', { class: 'field' }, L('Kommentar', 'Comment'), ta),
      staff ? h('label', { class: 'check' }, internalCb, h('span', {}, L('nur intern (für den Melder unsichtbar)', 'internal only (hidden from the reporter)'))) : '',
      err,
      h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(false) }, L('Abbrechen', 'Cancel')), h('button', { class: 'primary', onclick: ok }, tr.name)),
    ];
  });
}

// ---------- Zeitleiste ----------

function describeChange(c: Change, t: Ticket, s: AppState): Node {
  const wf = workflowOf(s, t);
  const user = (v: unknown) => s.userMap.get(String(v ?? ''))?.name ?? L('niemand', 'nobody');
  const val = (v: unknown): string => {
    switch (c.field) {
      case 'status': return statusOf(wf, String(v))?.name ?? String(v);
      case 'assignee': return user(v);
      case 'group': return s.groupMap.get(String(v ?? ''))?.name ?? '—';
      case 'priority': return PRIORITIES[v as Priority] ?? String(v);
      case 'type': return s.types.get(String(v))?.name ?? '?';
      case 'tags': return (v as string[] | null)?.map((x) => '#' + x).join(' ') || '—';
      case 'dueAt': return v ? fmtDate(String(v), true) : '—';
    }
    if (c.field.startsWith('field.')) {
      const def = s.types.get(t.typeUid)?.fields.find((f) => f.id === c.field.slice(6));
      return def ? fieldText(def, v, s.users) : String(v ?? '—');
    }
    return v === null || v === undefined || v === '' ? '—' : String(v);
  };
  const names: Record<string, string> = {
    status: L('Status', 'Status'), assignee: L('Bearbeiter', 'Assignee'), group: L('Gruppe', 'Group'), priority: L('Priorität', 'Priority'),
    type: L('Typ', 'Type'), tags: L('Schlagwörter', 'Tags'), dueAt: L('Fälligkeit', 'Due'), title: L('Titel', 'Title'), description: L('Beschreibung', 'Description'), deleted: L('Gelöscht', 'Deleted'),
  };
  const name = names[c.field] ?? (c.field.startsWith('field.') ? fieldLabel(c.field.slice(6), s.types.get(t.typeUid)) : c.field);
  if (c.field === 'description') return h('span', {}, h('b', {}, name), L(' geändert', ' changed'));
  if (c.field === 'deleted') return h('span', {}, c.to ? L('hat das Ticket gelöscht', 'deleted the ticket') : L('hat das Ticket wiederhergestellt', 'restored the ticket'));
  return h('span', {}, h('b', {}, name), ': ', h('s', { class: 'muted' }, val(c.from)), ' → ', val(c.to));
}

function eventItem(e: TicketEvent, t: Ticket, s: AppState): HTMLElement {
  const who = e.by === 'system' ? null : s.userMap.get(e.by);
  const byName = who?.name ?? (e.ruleName ? L(`Regel „${e.ruleName}“`, `Rule “${e.ruleName}”`) : L('System', 'System'));
  const by = h('span', { class: 'who' }, byName);
  const rule = e.ruleName && who === null ? null : e.ruleName ? h('span', { class: 'rule-tag', title: L('durch Regel ausgelöst', 'triggered by a rule') }, '⚡ ', e.ruleName) : null;
  const when = timeEl(e.at);
  if (e.kind === 'comment' || e.kind === 'note') {
    return h('li', { class: `ev comment${e.kind === 'note' ? ' note' : ''}` },
      e.by === 'system' ? h('span', { class: 'avatar sm bot' }, '⚡') : avatar(who ?? undefined),
      h('div', { class: 'bubble' },
        h('div', { class: 'ev-head' }, by, e.kind === 'note' ? h('span', { class: 'pill note-pill' }, L('intern', 'internal')) : '', rule ?? '', h('span', { class: 'muted' }, when)),
        richText(e.text ?? '')));
  }
  let body: Node;
  if (e.kind === 'created') body = h('span', {}, L('hat das Ticket angelegt', 'created the ticket'));
  else if (e.kind === 'notify') body = h('span', {}, '🔔 ', L('Benachrichtigung an ', 'Notified '), (e.to ?? []).map((u) => s.userMap.get(u)?.name ?? '?').join(', '), ': ', h('i', {}, e.text ?? ''));
  else body = h('span', { class: 'changes' }, ...(e.changes ?? []).flatMap((c, i) => [i ? h('span', { class: 'sep' }, ' · ') : '', describeChange(c, t, s)]));
  return h('li', { class: `ev small ${e.kind}` }, h('span', { class: 'ev-dot' }), h('div', {}, by, ' ', body, rule ? h('span', {}, ' ', rule) : '', ' ', h('span', { class: 'muted' }, when)));
}

// ---------- Seitenleiste ----------

function fieldsCard(t: Ticket, s: AppState, canEdit: boolean, canAssign: boolean): HTMLElement {
  const actor = { user: s.user };
  const type = s.types.get(t.typeUid);
  const set = (patch: TicketPatch) => void guard(() => updateTicket(t.uid, patch, actor));
  const rows: [string, Node][] = [];
  const staffUsers = s.users.filter((u) => u.active && isStaff(u));
  rows.push([L('Priorität', 'Priority'), canEdit ? select<string>((Object.entries(PRIORITIES) as [string, string][]), String(t.priority), (v) => set({ priority: Number(v) as Priority })) : h('span', {}, prioBadge(t.priority, true))]);
  rows.push([L('Bearbeiter', 'Assignee'), canAssign
    ? h('div', { class: 'stack' },
      select<string>([['', L('— niemand —', '— nobody —')], ...staffUsers.map((u) => [u.uid, u.name] as [string, string])], t.assigneeUid ?? '', (v) => set({ assigneeUid: v || undefined })),
      t.assigneeUid !== s.user.uid && isStaff(s.user) ? h('button', { class: 'link', onclick: () => set({ assigneeUid: s.user.uid }) }, L('Mir zuweisen', 'Assign to me')) : '')
    : userLabel(s.userMap.get(t.assigneeUid ?? ''))]);
  if (s.groups.length || t.groupUid) rows.push([L('Gruppe', 'Group'), canAssign ? select<string>([['', '—'], ...s.groups.map((g) => [g.uid, g.name] as [string, string])], t.groupUid ?? '', (v) => set({ groupUid: v || undefined })) : h('span', {}, s.groupMap.get(t.groupUid ?? '')?.name ?? '—')]);
  rows.push([L('Typ', 'Type'), canEdit ? select<string>([...s.types.values()].filter((x) => !x.archived || x.uid === t.typeUid).map((x) => [x.uid, x.name] as [string, string]), t.typeUid, async (v) => {
    const nt = s.types.get(v);
    if (nt?.workflowUid !== type?.workflowUid && !(await confirmDialog(L('Typ wechseln?', 'Change type?'), L('Der neue Typ hat einen anderen Workflow. Gibt es den aktuellen Status dort nicht, beginnt das Ticket am Start.', 'The new type uses another workflow. If the current status does not exist there, the ticket restarts at the beginning.')))) return void render();
    set({ typeUid: v });
  }) : h('span', {}, type?.name ?? '?')]);
  rows.push([L('Melder', 'Reporter'), userLabel(s.userMap.get(t.reporterUid))]);
  const due = h('input', { type: 'datetime-local', value: t.dueAt ? toLocalInput(t.dueAt) : '', disabled: !canEdit }) as HTMLInputElement;
  due.addEventListener('change', () => set({ dueAt: due.value ? new Date(due.value).toISOString() : undefined }));
  rows.push([L('Fällig', 'Due'), due]);
  for (const f of type?.fields ?? []) {
    rows.push([f.label + (f.required ? ' *' : ''), canEdit ? fieldInput(f, t.fields?.[f.id], (v) => set({ fields: { [f.id]: v } }), s.users) : h('span', {}, fieldText(f, t.fields?.[f.id], s.users))]);
  }
  rows.push([L('Erstellt', 'Created'), h('span', { class: 'muted' }, fmtDate(t.createdAt, true))]);
  if (t.resolvedAt) rows.push([L('Gelöst', 'Resolved'), h('span', { class: 'muted' }, fmtDate(t.resolvedAt, true))]);
  return h('div', { class: 'card fields' }, h('dl', {}, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
}

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function slaCard(t: Ticket, s: AppState): HTMLElement | string {
  if (!s.settings.sla.enabled || !isStaff(s.user)) return '';
  const info = slaOf(t, queryCtx(s));
  const now = Date.now();
  const clock = (name: string, c: SlaClock) => {
    if (c.state === 'off') return '';
    const pct = Math.min(100, Math.round(c.pct * 100));
    const text = c.state === 'met' ? L('erfüllt', 'met') : c.state === 'breached' ? L(`verletzt (${fmtDuration(now - c.due!)} drüber)`, `breached (${fmtDuration(now - c.due!)} over)`) : c.state === 'paused' ? L('pausiert (wartet)', 'paused (waiting)') : L(`noch ${fmtDuration(c.due! - now)}`, `${fmtDuration(c.due! - now)} left`);
    return h('div', { class: `sla-clock sla-${c.state}` },
      h('div', { class: 'row' }, h('strong', {}, name), h('span', { class: 'spacer' }), h('span', {}, text)),
      h('div', { class: 'meter' }, h('i', { style: `width:${c.state === 'met' ? 100 : pct}%` })),
      c.due ? h('div', { class: 'muted small' }, L('Frist ', 'Due '), fmtDate(new Date(c.due).toISOString(), true)) : '');
  };
  return h('div', { class: 'card sla-card' }, h('h3', {}, 'SLA'), clock(L('Reaktion', 'Response'), info.response), clock(L('Lösung', 'Resolution'), info.resolve));
}

function tagsCard(t: Ticket, s: AppState, canEdit: boolean): HTMLElement {
  const actor = { user: s.user };
  const box = h('div', { class: 'tags-edit' }, ...t.tags.map((x) => h('span', { class: 'tag-chip' }, '#', x, canEdit ? h('button', { class: 'x', 'aria-label': L(`${x} entfernen`, `remove ${x}`), onclick: () => void guard(() => updateTicket(t.uid, { tags: t.tags.filter((y) => y !== x) }, actor)) }, '×') : '')));
  if (canEdit) {
    const inp = h('input', { placeholder: L('+ Schlagwort', '+ tag'), class: 'tag-input', list: 'tag-suggest' }) as HTMLInputElement;
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ',') return;
      e.preventDefault();
      const v = inp.value.trim().replace(/^#/, '').replace(/\s+/g, '-');
      if (v) void guard(() => updateTicket(t.uid, { tags: [...new Set([...t.tags, v])] }, actor));
    });
    box.append(inp);
    void db.tickets.toArray().then((all) => {
      const known = [...new Set(all.flatMap((x) => x.tags))].filter((x) => !t.tags.includes(x)).sort();
      box.append(h('datalist', { id: 'tag-suggest' }, ...known.map((k) => h('option', { value: k }))));
    });
  }
  return h('div', { class: 'card' }, h('h3', {}, L('Schlagwörter', 'Tags')), t.tags.length || canEdit ? box : h('p', { class: 'muted' }, '—'));
}
