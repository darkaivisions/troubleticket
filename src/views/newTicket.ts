// Neues Ticket: Typ wählen, dann dynamisches Formular mit den Feldern des Typs.
import { L } from '../i18n';
import { h, toast } from '../ui';
import type { NewTicket } from '../logic/tickets';
import { createTicket, TicketError } from '../logic/tickets';
import { loadState } from '../state';
import { can, isStaff } from '../logic/permissions';
import { colorVar, emptyState, pageHead, PRIORITIES, select } from '../components/bits';
import { fieldInput } from '../components/fieldInput';
import { navigate } from '../router';
import type { Priority } from '../db/schema';

const DRAFT = 'tt-draft';

export async function newTicketView(root: HTMLElement, params: string[]): Promise<void> {
  const s = await loadState();
  if (!can(s.user, 'ticket.create')) {
    root.append(emptyState(L('Mit deiner Rolle kannst du keine Tickets anlegen.', 'Your role cannot create tickets.')));
    return;
  }
  const types = [...s.types.values()].filter((t) => !t.archived).sort((a, b) => a.order - b.order);
  if (!types.length) {
    root.append(emptyState(L('Es gibt noch keine Ticket-Typen.', 'There are no ticket types yet.'), s.user.role === 'admin' ? h('a', { class: 'btn primary', href: '#/admin/types' }, L('Typen anlegen', 'Create types')) : undefined));
    return;
  }
  const type = types.find((t) => t.uid === params[0]) ?? types[0];
  const staff = isStaff(s.user);
  let draft: Partial<NewTicket> = {};
  try {
    draft = JSON.parse(sessionStorage.getItem(DRAFT) ?? '{}');
  } catch {
    /* egal */
  }
  const input: NewTicket = { typeUid: type.uid, title: draft.title ?? '', description: draft.description ?? '', priority: type.defaultPriority, fields: {}, groupUid: type.defaultGroupUid };
  const keep = () => {
    try {
      sessionStorage.setItem(DRAFT, JSON.stringify({ title: input.title, description: input.description }));
    } catch {
      /* egal */
    }
  };

  const typePick = h('div', { class: 'type-pick', role: 'radiogroup', 'aria-label': L('Typ', 'Type') }, ...types.map((t) =>
    h('a', { href: `#/neu/${t.uid}`, class: t.uid === type.uid ? 'on' : '', role: 'radio', 'aria-checked': String(t.uid === type.uid), style: `--c:${colorVar(t.color)}` }, h('span', { class: 'dot', style: `background:${colorVar(t.color)}` }), t.name)));

  const title = h('input', { class: 'big-input', placeholder: L('Kurz und konkret: Was ist das Problem?', 'Short and specific: what is the problem?'), value: input.title, maxlength: 200 }) as HTMLInputElement;
  title.addEventListener('input', () => {
    input.title = title.value;
    keep();
  });
  const desc = h('textarea', { rows: 6, placeholder: L('Beschreibung: Was ist passiert, seit wann, was wurde schon versucht?', 'Description: what happened, since when, what was tried?') }) as HTMLTextAreaElement;
  desc.value = input.description ?? '';
  desc.addEventListener('input', () => {
    input.description = desc.value;
    keep();
  });

  const fields = type.fields.map((f) => h('label', { class: 'field' }, f.label + (f.required ? ' *' : ''), fieldInput(f, undefined, (v) => (input.fields![f.id] = v), s.users)));
  const err = h('p', { class: 'warn' });
  const submit = async () => {
    try {
      const t = await createTicket({ ...input, title: title.value, description: desc.value }, { user: s.user });
      sessionStorage.removeItem(DRAFT);
      toast(L(`${t.key} angelegt`, `${t.key} created`));
      navigate(`#/ticket/${encodeURIComponent(t.key)}`);
    } catch (e) {
      if (e instanceof TicketError) err.textContent = e.message;
      else throw e;
    }
  };
  for (const el of [title]) el.addEventListener('keydown', (e) => e.key === 'Enter' && void submit());
  desc.addEventListener('keydown', (e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && void submit());

  const meta = h('div', { class: 'form-grid' },
    h('label', { class: 'field' }, L('Priorität', 'Priority'), select<string>((Object.entries(PRIORITIES) as [string, string][]), String(input.priority), (v) => (input.priority = Number(v) as Priority))),
    staff ? h('label', { class: 'field' }, L('Bearbeiter', 'Assignee'), select<string>([['', L('— automatisch / niemand —', '— automatic / nobody —')], ...s.users.filter((u) => u.active && isStaff(u)).map((u) => [u.uid, u.name] as [string, string])], '', (v) => (input.assigneeUid = v || undefined))) : '',
    staff && s.groups.length ? h('label', { class: 'field' }, L('Gruppe', 'Group'), select<string>([['', '—'], ...s.groups.map((g) => [g.uid, g.name] as [string, string])], input.groupUid ?? '', (v) => (input.groupUid = v || undefined))) : '',
    staff ? h('label', { class: 'field' }, L('Im Auftrag von (Melder)', 'On behalf of (reporter)'), select<string>([['', L('mir selbst', 'myself')], ...s.users.filter((u) => u.active && u.uid !== s.user.uid).map((u) => [u.uid, u.name] as [string, string])], '', (v) => (input.reporterUid = v || undefined))) : '',
    ...fields);

  root.append(
    pageHead(L('Neues Ticket', 'New ticket')),
    h('div', { class: 'card new-ticket' },
      typePick,
      h('label', { class: 'field' }, L('Titel', 'Title'), title),
      h('label', { class: 'field' }, L('Beschreibung', 'Description'), desc),
      meta,
      err,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: submit }, L('Ticket anlegen', 'Create ticket')), h('span', { class: 'muted small' }, L('Strg+Enter in der Beschreibung', 'Ctrl+Enter in the description')))),
  );
  setTimeout(() => title.focus(), 50);
}
