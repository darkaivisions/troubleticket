// Automatisierung: Regelliste und Regel-Editor „Wenn … und … dann …“ mit Testlauf und Protokoll.
import { L } from '../../i18n';
import { h, toast } from '../../ui';
import { db, newUid, type Action, type CondOp, type Condition, type Rule, type TriggerKind } from '../../db/schema';
import type { AppState } from '../../state';
import { confirmDialog, emptyState, PRIORITIES, relTime, select } from '../../components/bits';
import { COND_FIELDS, describeAction, dryRun, TIME_TRIGGERS, TRIGGERS } from '../../logic/rules';
import { CATEGORY_NAMES } from '../../logic/workflow';
import { ROLES, isStaff } from '../../logic/permissions';
import { navigate, render } from '../../router';

const OPS: Record<CondOp, string> = {
  eq: L('ist', 'is'), neq: L('ist nicht', 'is not'), contains: L('enthält', 'contains'), notcontains: L('enthält nicht', 'does not contain'),
  gt: L('größer als', 'greater than'), lt: L('kleiner als', 'less than'), empty: L('ist leer', 'is empty'), notempty: L('ist nicht leer', 'is not empty'),
};
const ACTIONS: Record<Action['kind'], string> = {
  assign: L('Zuweisen', 'Assign'), status: L('Status setzen', 'Set status'), set: L('Feld setzen', 'Set field'), tag: L('Schlagwort', 'Tag'),
  comment: L('Kommentar / Notiz', 'Comment / note'), notify: L('Benachrichtigen', 'Notify'), followup: L('Folgeticket anlegen', 'Create follow-up'),
};

/** Alle Status aller Workflows (gleiche IDs zusammengefasst). */
function allStatuses(s: AppState): [string, string][] {
  const m = new Map<string, string>();
  for (const w of s.workflows.values()) for (const st of w.statuses) if (!m.has(st.id)) m.set(st.id, st.name);
  return [...m.entries()];
}
function customFields(s: AppState): { id: string; name: string; options?: string[]; kind: string }[] {
  const out = new Map<string, { id: string; name: string; options?: string[]; kind: string }>();
  for (const t of s.types.values()) for (const f of t.fields) if (!out.has(f.id)) out.set(f.id, { id: `field.${f.id}`, name: `${f.label}`, options: f.options, kind: f.kind });
  return [...out.values()];
}

/** Auswahl-Werte für ein Bedingungs-/Aktionsfeld oder null (= freie Eingabe). */
function valueOptions(field: string, s: AppState): [string, string][] | null {
  switch (field) {
    case 'type': return [...s.types.values()].map((t) => [t.uid, t.name]);
    case 'status': return allStatuses(s);
    case 'statusCategory': return Object.entries(CATEGORY_NAMES);
    case 'priority': return Object.entries(PRIORITIES);
    case 'assignee': case 'reporter': return s.users.map((u) => [u.uid, u.name]);
    case 'group': return s.groups.map((g) => [g.uid, g.name]);
    case 'reporterRole': return Object.entries(ROLES).map(([k, v]) => [k, v.name]);
  }
  const cf = customFields(s).find((f) => f.id === field);
  if (cf?.kind === 'checkbox') return [['true', L('ja', 'yes')], ['false', L('nein', 'no')]];
  if (cf?.options?.length) return cf.options.map((o) => [o, o]);
  if (cf?.kind === 'user') return s.users.map((u) => [u.uid, u.name]);
  return null;
}

function valueInput(field: string, value: string | undefined, s: AppState, onChange: (v: string) => void): HTMLElement {
  const opts = valueOptions(field, s);
  if (opts) return select<string>([['', '—'], ...opts], value ?? '', onChange);
  const inp = h('input', { value: value ?? '', placeholder: L('Wert', 'value') }) as HTMLInputElement;
  inp.addEventListener('change', () => onChange(inp.value));
  return inp;
}

export function triggerText(r: Rule, s: AppState): string {
  const t = r.trigger;
  const st = (id?: string) => allStatuses(s).find(([k]) => k === id)?.[1] ?? id;
  let x = TRIGGERS[t.kind];
  if (t.kind === 'ticket.idle') x = L(`${t.hours ?? 24} h ohne Aktivität`, `${t.hours ?? 24} h without activity`);
  if (t.kind === 'schedule') x = L(`täglich um ${t.time ?? '08:00'}`, `daily at ${t.time ?? '08:00'}`);
  if (t.kind === 'status.changed' && (t.from || t.to)) x += ` (${st(t.from) ?? '*'} → ${st(t.to) ?? '*'})`;
  if (t.kind === 'comment.added' && t.commentBy && t.commentBy !== 'any') x += t.commentBy === 'reporter' ? L(' vom Melder', ' by reporter') : L(' vom Bearbeiter', ' by agent');
  return x;
}

export async function rulesSection(root: HTMLElement, params: string[], s: AppState): Promise<void> {
  if (params[0]) return editRule(root, params[0], s);
  const rules = await db.rules.orderBy('order').toArray();
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const fired = new Map<string, { n: number; last: string }>();
  await db.events.where('at').above(since).each((e) => {
    if (!e.ruleUid) return;
    const f = fired.get(e.ruleUid) ?? { n: 0, last: '' };
    if (e.kind === 'marker' || e.kind !== 'notify') f.n++;
    if (e.at > f.last) f.last = e.at;
    fired.set(e.ruleUid, f);
  });

  const add = async () => {
    const r: Rule = { uid: newUid(), name: L('Neue Regel', 'New rule'), active: false, order: (rules.at(-1)?.order ?? -1) + 1, trigger: { kind: 'ticket.created' }, match: 'all', conditions: [], actions: [] };
    await db.rules.put(r);
    navigate(`#/admin/rules/${r.uid}`);
  };
  const move = async (i: number, d: number) => {
    const a = rules[i];
    const b = rules[i + d];
    if (!b) return;
    await db.rules.bulkPut([{ ...a, order: b.order }, { ...b, order: a.order }]);
    await render();
  };

  root.append(
    h('p', { class: 'muted' }, L('Regeln reagieren auf Ereignisse („Wenn“), prüfen Bedingungen („und“) und führen Aktionen aus („dann“). Sie laufen von oben nach unten; jede Regel feuert pro Ereigniskette höchstens einmal.', 'Rules react to events (“when”), check conditions (“and”) and run actions (“then”). They run top to bottom; each rule fires at most once per event chain.')),
    rules.length ? h('div', { class: 'card' }, h('table', { class: 'admin-table rules-table' },
      h('thead', {}, h('tr', {}, h('th', {}, L('Aktiv', 'Active')), h('th', {}, L('Regel', 'Rule')), h('th', {}, L('Wenn', 'When')), h('th', {}, L('Dann', 'Then')), h('th', {}, L('30 Tage', '30 days')), h('th', {}))),
      h('tbody', {}, ...rules.map((r, i) => {
        const cb = h('input', { type: 'checkbox', 'aria-label': L('aktiv', 'active') }) as HTMLInputElement;
        cb.checked = r.active;
        cb.addEventListener('change', async () => {
          await db.rules.put({ ...r, active: cb.checked });
          toast(cb.checked ? L('Regel aktiv', 'Rule active') : L('Regel pausiert', 'Rule paused'));
        });
        const f = fired.get(r.uid);
        return h('tr', { class: r.active ? '' : 'inactive' },
          h('td', { class: 'c' }, h('label', { class: 'switch' }, cb, h('span'))),
          h('td', {}, h('a', { href: `#/admin/rules/${r.uid}` }, r.name), TIME_TRIGGERS.includes(r.trigger.kind) ? h('span', { class: 'muted small' }, ' ⏱') : ''),
          h('td', { class: 'muted' }, triggerText(r, s), r.conditions.length ? L(` + ${r.conditions.length} Bed.`, ` + ${r.conditions.length} cond.`) : ''),
          h('td', { class: 'muted' }, r.actions.map((a) => describeAction(a, s)).join(', ') || '—'),
          h('td', { class: 'muted small' }, f ? L(`${f.n}× · ${relTime(f.last)}`, `${f.n}× · ${relTime(f.last)}`) : '—'),
          h('td', { class: 'r nowrap' }, h('button', { class: 'ghost small', disabled: i === 0, onclick: () => move(i, -1), 'aria-label': L('nach oben', 'up') }, '↑'), h('button', { class: 'ghost small', disabled: i === rules.length - 1, onclick: () => move(i, 1), 'aria-label': L('nach unten', 'down') }, '↓')));
      })))) : emptyState(L('Noch keine Regeln.', 'No rules yet.')),
    h('button', { class: 'primary', onclick: add }, L('+ Regel', '+ Rule')),
    h('p', { class: 'muted small' }, L('⏱ = zeitgesteuert (SLA, Stillstand, täglich): wird minütlich geprüft, solange die App auf einem Gerät mit eingeschalteten Zeitregeln offen ist (Einstellungen).', '⏱ = time-based (SLA, idle, daily): checked every minute while the app is open on a device with time rules enabled (Settings).')),
  );
}

async function editRule(root: HTMLElement, uid: string, s: AppState): Promise<void> {
  const stored = await db.rules.get(uid);
  if (!stored) return void navigate('#/admin/rules');
  const r: Rule = structuredClone(stored);
  const body = h('div', { class: 'rule-builder' });
  const saveBtn = h('button', { class: 'primary' }, L('Speichern', 'Save')) as HTMLButtonElement;
  const condFields: [string, string][] = [...COND_FIELDS().map((f) => [f.id, f.name] as [string, string]), ...customFields(s).map((f) => [f.id, f.name] as [string, string])];

  const draw = () => {
    const name = h('input', { value: r.name, class: 'strong' }) as HTMLInputElement;
    name.addEventListener('input', () => (r.name = name.value));
    const active = h('input', { type: 'checkbox' }) as HTMLInputElement;
    active.checked = r.active;
    active.addEventListener('change', () => (r.active = active.checked));

    // ----- Wenn -----
    const t = r.trigger;
    const tParams: HTMLElement[] = [];
    if (t.kind === 'ticket.updated') tParams.push(select<string>([['', L('beliebiges Feld', 'any field')], ['priority', L('Priorität', 'Priority')], ['assignee', L('Bearbeiter', 'Assignee')], ['group', L('Gruppe', 'Group')], ['tags', L('Schlagwörter', 'Tags')], ['title', L('Titel', 'Title')], ['type', L('Typ', 'Type')], ...customFields(s).map((f) => [f.id, f.name] as [string, string])], t.field ?? '', (v) => (t.field = v || undefined)));
    if (t.kind === 'status.changed') {
      const st: [string, string][] = [['', L('beliebig', 'any')], ...allStatuses(s)];
      tParams.push(h('span', {}, L('von', 'from')), select<string>(st, t.from ?? '', (v) => (t.from = v || undefined)), h('span', {}, L('nach', 'to')), select<string>(st, t.to ?? '', (v) => (t.to = v || undefined)));
    }
    if (t.kind === 'comment.added') {
      tParams.push(
        select<string>([['any', L('von jedem', 'by anyone')], ['reporter', L('vom Melder', 'by reporter')], ['agent', L('vom Bearbeiter', 'by agent')]], t.commentBy ?? 'any', (v) => (t.commentBy = v as never)),
        select<string>([['any', L('öffentlich oder intern', 'public or internal')], ['public', L('öffentlich', 'public')], ['internal', L('intern', 'internal')]], t.visibility ?? 'any', (v) => (t.visibility = v as never)));
    }
    if (t.kind === 'ticket.idle') {
      const inp = h('input', { type: 'number', min: 1, value: t.hours ?? 24, class: 'num-input' }) as HTMLInputElement;
      inp.addEventListener('change', () => (t.hours = Math.max(1, Number(inp.value) || 24)));
      tParams.push(inp, h('span', {}, L('Stunden', 'hours')));
    }
    if (t.kind === 'schedule') {
      const inp = h('input', { type: 'time', value: t.time ?? '08:00' }) as HTMLInputElement;
      inp.addEventListener('change', () => (t.time = inp.value || '08:00'));
      tParams.push(inp, h('span', { class: 'muted small' }, L('für jedes passende Ticket einmal am Tag', 'once a day for each matching ticket')));
    }

    // ----- Bedingungen -----
    const condRow = (c: Condition, i: number) => h('div', { class: 'rb-row' },
      select<string>(condFields, c.field, (v) => {
        c.field = v;
        c.value = undefined;
        draw();
      }),
      select<CondOp>(Object.entries(OPS) as [CondOp, string][], c.op, (v) => {
        c.op = v;
        draw();
      }),
      c.op === 'empty' || c.op === 'notempty' ? '' : valueInput(c.field, c.value, s, (v) => (c.value = v)),
      h('button', { class: 'ghost small', 'aria-label': L('Bedingung entfernen', 'Remove condition'), onclick: () => {
        r.conditions.splice(i, 1);
        draw();
      } }, '✕'));

    // ----- Aktionen -----
    const staff = s.users.filter((u) => u.active && isStaff(u));
    const actionRow = (a: Action, i: number) => {
      const parts: (HTMLElement | string)[] = [];
      const set = (patch: Partial<Action>) => Object.assign(a, patch);
      switch (a.kind) {
        case 'assign':
          parts.push(select<string>([['roundrobin', L('reihum', 'round-robin')], ['leastload', L('geringste Last', 'least load')], ['user', L('an Person', 'to person')], ['none', L('Zuweisung entfernen', 'unassign')]], a.mode, (v) => {
            set({ mode: v as never });
            draw();
          }));
          if (a.mode === 'user') parts.push(select<string>([['', '—'], ...staff.map((u) => [u.uid, u.name] as [string, string])], a.userUid ?? '', (v) => set({ userUid: v || undefined })));
          if (a.mode === 'roundrobin' || a.mode === 'leastload') parts.push(select<string>([['', L('in der Gruppe des Tickets', "in the ticket's group")], ...s.groups.map((g) => [g.uid, L(`in Gruppe ${g.name}`, `in group ${g.name}`)] as [string, string])], a.groupUid ?? '', (v) => set({ groupUid: v || undefined })));
          break;
        case 'status':
          parts.push(select<string>([['', '—'], ...allStatuses(s)], a.statusId, (v) => set({ statusId: v })));
          break;
        case 'set': {
          const fields: [string, string][] = [['priority', L('Priorität', 'Priority')], ['group', L('Gruppe', 'Group')], ['type', L('Typ', 'Type')], ['dueInH', L('Fällig in (Stunden)', 'Due in (hours)')], ...customFields(s).map((f) => [f.id, f.name] as [string, string])];
          parts.push(select<string>(fields, a.field, (v) => {
            set({ field: v, value: '' });
            draw();
          }), h('span', {}, '='), valueInput(a.field, a.value, s, (v) => set({ value: v })));
          break;
        }
        case 'tag': {
          const inp = h('input', { value: a.tag, placeholder: L('schlagwort', 'tag') }) as HTMLInputElement;
          inp.addEventListener('change', () => set({ tag: inp.value.trim().replace(/^#/, '') }));
          parts.push(select<string>([['add', L('hinzufügen', 'add')], ['remove', L('entfernen', 'remove')]], a.op, (v) => set({ op: v as never })), inp);
          break;
        }
        case 'comment': {
          const ta = h('textarea', { rows: 2, placeholder: L('Text – Platzhalter: {{ticket.key}}, {{ticket.title}}, {{reporter.name}} …', 'Text – placeholders: {{ticket.key}}, {{ticket.title}}, {{reporter.name}} …') }) as HTMLTextAreaElement;
          ta.value = a.text;
          ta.addEventListener('change', () => set({ text: ta.value }));
          parts.push(select<string>([['public', L('öffentlich', 'public')], ['internal', L('interne Notiz', 'internal note')]], a.internal ? 'internal' : 'public', (v) => set({ internal: v === 'internal' })), ta);
          break;
        }
        case 'notify': {
          const ta = h('input', { value: a.text, placeholder: L('Nachricht, z. B. {{ticket.key}} braucht Aufmerksamkeit', 'Message, e.g. {{ticket.key}} needs attention') }) as HTMLInputElement;
          ta.addEventListener('change', () => set({ text: ta.value }));
          parts.push(select<string>([['assignee', L('Bearbeiter', 'Assignee')], ['reporter', L('Melder', 'Reporter')], ['group', L('ganze Gruppe', 'whole group')], ['admins', L('alle Admins', 'all admins')], ['user', L('Person …', 'Person …')]], a.target, (v) => {
            set({ target: v as never });
            draw();
          }));
          if (a.target === 'user') parts.push(select<string>([['', '—'], ...s.users.filter((u) => u.active).map((u) => [u.uid, u.name] as [string, string])], a.userUid ?? '', (v) => set({ userUid: v || undefined })));
          parts.push(ta);
          break;
        }
        case 'followup': {
          const inp = h('input', { value: a.title, placeholder: L('Titel, z. B. Nachkontrolle {{ticket.key}}', 'Title, e.g. Follow-up {{ticket.key}}') }) as HTMLInputElement;
          inp.addEventListener('change', () => set({ title: inp.value }));
          parts.push(select<string>([['', L('gleicher Typ', 'same type')], ...[...s.types.values()].map((t) => [t.uid, t.name] as [string, string])], a.typeUid ?? '', (v) => set({ typeUid: v || undefined })), inp);
          break;
        }
      }
      return h('div', { class: 'rb-row' }, h('strong', { class: 'rb-kind' }, ACTIONS[a.kind]), ...parts,
        h('button', { class: 'ghost small', 'aria-label': L('Aktion entfernen', 'Remove action'), onclick: () => {
          r.actions.splice(i, 1);
          draw();
        } }, '✕'));
    };
    const newAction = (k: Action['kind']): Action => {
      switch (k) {
        case 'assign': return { kind: 'assign', mode: 'roundrobin' };
        case 'status': return { kind: 'status', statusId: '' };
        case 'set': return { kind: 'set', field: 'priority', value: '2' };
        case 'tag': return { kind: 'tag', op: 'add', tag: '' };
        case 'comment': return { kind: 'comment', text: '', internal: true };
        case 'notify': return { kind: 'notify', target: 'assignee', text: '{{ticket.key}}: {{ticket.title}}' };
        case 'followup': return { kind: 'followup', title: L('Folgeaufgabe zu {{ticket.key}}', 'Follow-up to {{ticket.key}}') };
      }
    };

    const stop = h('input', { type: 'checkbox' }) as HTMLInputElement;
    stop.checked = !!r.stop;
    stop.addEventListener('change', () => (r.stop = stop.checked || undefined));

    body.replaceChildren(
      h('div', { class: 'row rb-head' }, h('a', { href: '#/admin/rules' }, L('← Regeln', '← Rules')), name, h('label', { class: 'switch-label' }, h('label', { class: 'switch' }, active, h('span')), L('aktiv', 'active')), h('span', { class: 'spacer' }), saveBtn),
      h('section', { class: 'card rb-block when' },
        h('h3', {}, L('Wenn', 'When')),
        h('div', { class: 'rb-row' }, select<TriggerKind>(Object.entries(TRIGGERS) as [TriggerKind, string][], t.kind, (v) => {
          r.trigger = { kind: v };
          draw();
        }), ...tParams)),
      h('section', { class: 'card rb-block and' },
        h('h3', {}, L('und', 'and'), ' ', select<string>([['all', L('alle Bedingungen erfüllt sind', 'all conditions match')], ['any', L('mindestens eine erfüllt ist', 'at least one matches')]], r.match, (v) => (r.match = v as never))),
        ...r.conditions.map(condRow),
        h('button', { class: 'small', onclick: () => {
          r.conditions.push({ field: 'priority', op: 'eq', value: '1' });
          draw();
        } }, L('+ Bedingung', '+ Condition')),
        !r.conditions.length ? h('p', { class: 'muted small' }, L('Ohne Bedingung gilt die Regel für jedes Ticket.', 'Without conditions the rule applies to every ticket.')) : ''),
      h('section', { class: 'card rb-block then' },
        h('h3', {}, L('dann', 'then')),
        ...r.actions.map(actionRow),
        h('div', { class: 'row' }, ...(Object.keys(ACTIONS) as Action['kind'][]).map((k) => h('button', { class: 'small', onclick: () => {
          r.actions.push(newAction(k));
          draw();
        } }, '+ ', ACTIONS[k]))),
        h('label', { class: 'check' }, stop, h('span', {}, L('Danach keine weiteren Regeln für dieses Ereignis', 'Stop processing further rules for this event')))),
      testBlock(r, s),
      logBlock(r, s),
      h('div', { class: 'row' },
        h('button', { onclick: async () => {
          const copy = { ...structuredClone(r), uid: newUid(), name: L(`${r.name} (Kopie)`, `${r.name} (copy)`), active: false, order: r.order + 0.5 };
          delete copy.updatedAt;
          await db.rules.put(copy);
          navigate(`#/admin/rules/${copy.uid}`);
        } }, L('Duplizieren', 'Duplicate')),
        h('button', { class: 'ghost danger-ink', onclick: async () => {
          if (!(await confirmDialog(L(`Regel „${r.name}“ löschen?`, `Delete rule “${r.name}”?`), '', L('Löschen', 'Delete'), true))) return;
          await db.rules.delete(r.uid);
          navigate('#/admin/rules');
        } }, L('Regel löschen', 'Delete rule'))),
    );
  };

  saveBtn.addEventListener('click', async () => {
    const problems: string[] = [];
    if (!r.name.trim()) problems.push(L('Name fehlt', 'Name missing'));
    if (!r.actions.length) problems.push(L('Mindestens eine Aktion', 'At least one action'));
    if (r.actions.some((a) => a.kind === 'status' && !a.statusId)) problems.push(L('Status bei „Status setzen“ wählen', 'Choose a status for “Set status”'));
    if (r.actions.some((a) => a.kind === 'tag' && !a.tag)) problems.push(L('Schlagwort eingeben', 'Enter a tag'));
    if (problems.length) return toast(problems.join(' · '));
    await db.rules.put(r);
    toast(L('Regel gespeichert', 'Rule saved'));
  });
  draw();
  root.append(body);
}

function testBlock(r: Rule, s: AppState): HTMLElement {
  const out = h('div', { class: 'rb-test-out' });
  const inp = h('input', { placeholder: L('Ticketnummer, z. B. A-12', 'Ticket number, e.g. A-12'), list: 'rb-keys' }) as HTMLInputElement;
  const run = async () => {
    const t = (await db.tickets.where('key').equals(inp.value.trim().toUpperCase()).first()) ?? (await db.tickets.where('key').equals(inp.value.trim()).first());
    if (!t) return void out.replaceChildren(h('p', { class: 'warn' }, L('Ticket nicht gefunden', 'Ticket not found')));
    const res = dryRun(r, t, s);
    out.replaceChildren(
      h('p', { class: res.matches ? 'ok-ink' : 'warn' }, res.matches ? L(`✓ Die Bedingungen treffen auf ${t.key} zu.`, `✓ The conditions match ${t.key}.`) : L(`✕ Trifft auf ${t.key} nicht zu.`, `✕ Does not match ${t.key}.`)),
      res.failed.length ? h('ul', { class: 'muted small' }, ...res.failed.map((c) => h('li', {}, L('nicht erfüllt: ', 'not met: '), COND_FIELDS().find((f) => f.id === c.field)?.name ?? c.field, ' ', OPS[c.op], ' ', c.value ?? ''))) : '',
      res.matches ? h('p', { class: 'muted small' }, L('Würde ausführen: ', 'Would run: '), res.actions.join(', ') || '—', L(' (Auslöser wird im Testlauf nicht geprüft)', ' (trigger not checked in dry run)')) : '');
  };
  inp.addEventListener('keydown', (e) => e.key === 'Enter' && void run());
  void db.tickets.orderBy('createdAt').reverse().limit(30).toArray().then((ts) => inp.after(h('datalist', { id: 'rb-keys' }, ...ts.map((t) => h('option', { value: t.key }, t.title)))));
  return h('section', { class: 'card rb-block' }, h('h3', {}, L('Testlauf', 'Dry run')), h('p', { class: 'muted small' }, L('Prüft die Bedingungen gegen ein vorhandenes Ticket – ohne etwas zu ändern. (Speichern nicht vergessen.)', 'Checks the conditions against an existing ticket – without changing anything. (Remember to save.)')), h('div', { class: 'row' }, inp, h('button', { onclick: run }, L('Testen', 'Test'))), out);
}

function logBlock(r: Rule, s: AppState): HTMLElement {
  const box = h('section', { class: 'card rb-block' }, h('h3', {}, L('Protokoll', 'Log')));
  void (async () => {
    const evs = (await db.events.filter((e) => e.ruleUid === r.uid).toArray()).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);
    if (!evs.length) return box.append(h('p', { class: 'muted' }, L('Diese Regel hat noch nichts ausgelöst.', 'This rule has not fired yet.')));
    const keys = new Map((await db.tickets.bulkGet([...new Set(evs.map((e) => e.ticketUid))])).filter(Boolean).map((t) => [t!.uid, t!.key]));
    box.append(h('ul', { class: 'list rb-log' }, ...evs.map((e) => h('li', {},
      h('a', { href: `#/ticket/${encodeURIComponent(keys.get(e.ticketUid) ?? '')}`, class: 'num' }, keys.get(e.ticketUid) ?? '?'),
      h('span', { class: 'muted' }, e.kind === 'marker' ? L('zeitgesteuert ausgelöst', 'time trigger fired') : e.kind === 'notify' ? L('Benachrichtigung', 'notification') : e.kind === 'comment' || e.kind === 'note' ? L('Kommentar', 'comment') : (e.changes ?? []).map((c) => c.field).join(', ')),
      h('span', { class: 'muted small' }, relTime(e.at))))));
    void s;
  })();
  return box;
}
