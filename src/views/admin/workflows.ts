// Workflows: Übersicht und grafischer Editor. Beim Speichern werden Tickets in gelöschten Status
// auf einen Ersatzstatus verschoben (Rückfrage).
import { L } from '../../i18n';
import { h, toast } from '../../ui';
import { db, newUid, type Workflow } from '../../db/schema';
import type { AppState } from '../../state';
import { confirmDialog, select, statusPill } from '../../components/bits';
import { workflowEditor } from '../../components/workflowEditor';
import { CATEGORY_NAMES, validateWorkflow } from '../../logic/workflow';
import { setStatus } from '../../logic/tickets';
import { modal } from '../../io/secureExport';
import { navigate, render } from '../../router';

export async function workflowsSection(root: HTMLElement, params: string[], s: AppState): Promise<void> {
  if (params[0]) return editPage(root, params[0], s);
  const wfs = [...s.workflows.values()].sort((a, b) => a.name.localeCompare(b.name));
  const usedBy = (w: Workflow) => [...s.types.values()].filter((t) => t.workflowUid === w.uid);

  const create = async (base?: Workflow) => {
    const wf: Workflow = base
      ? { ...structuredClone(base), uid: newUid(), name: L(`${base.name} (Kopie)`, `${base.name} (copy)`) }
      : {
        uid: newUid(), name: L('Neuer Workflow', 'New workflow'), initial: 'offen',
        statuses: [{ id: 'offen', name: L('Offen', 'Open'), category: 'new', x: 60, y: 100 }, { id: 'arbeit', name: L('In Arbeit', 'In progress'), category: 'open', x: 300, y: 100 }, { id: 'erledigt', name: L('Erledigt', 'Done'), category: 'done', x: 540, y: 100 }],
        transitions: [
          { id: 'offen-arbeit', from: 'offen', to: 'arbeit', name: L('Starten', 'Start'), roles: [], requiredFields: [], assignSelf: true },
          { id: 'arbeit-erledigt', from: 'arbeit', to: 'erledigt', name: L('Erledigen', 'Complete'), roles: [], requiredFields: [] },
          { id: 'erledigt-offen', from: 'erledigt', to: 'offen', name: L('Wiedereröffnen', 'Reopen'), roles: ['agent', 'admin', 'reporter'], requiredFields: [] },
        ],
      };
    delete wf.updatedAt;
    await db.workflows.put(wf);
    navigate(`#/admin/workflows/${wf.uid}`);
  };

  root.append(
    h('p', { class: 'muted' }, L('Ein Workflow legt fest, welche Status es gibt und wer ein Ticket wohin weiterschieben darf. Jeder Ticket-Typ nutzt einen Workflow.', 'A workflow defines the statuses and who may move a ticket where. Each ticket type uses one workflow.')),
    ...wfs.map((w) => {
      const types = usedBy(w);
      return h('div', { class: 'card wf-card' },
        h('div', { class: 'row' }, h('h2', {}, w.name), h('span', { class: 'spacer' }),
          h('a', { class: 'btn primary small', href: `#/admin/workflows/${w.uid}` }, L('Bearbeiten', 'Edit')),
          h('button', { class: 'small', onclick: () => create(w) }, L('Duplizieren', 'Duplicate')),
          h('button', { class: 'small ghost', disabled: types.length > 0, title: types.length ? L('Wird noch von Typen verwendet', 'Still used by types') : '', onclick: async () => {
            if (!(await confirmDialog(L(`„${w.name}“ löschen?`, `Delete “${w.name}”?`), L('Der Workflow wird von keinem Typ verwendet.', 'No type uses this workflow.'), L('Löschen', 'Delete'), true))) return;
            await db.workflows.delete(w.uid);
            await render();
          } }, L('Löschen', 'Delete'))),
        h('div', { class: 'row wf-flow' }, ...w.statuses.map((st) => statusPill(st))),
        h('p', { class: 'muted small' }, L(`${w.transitions.length} Übergänge · verwendet von: `, `${w.transitions.length} transitions · used by: `), types.map((t) => t.name).join(', ') || '—'));
    }),
    h('button', { class: 'primary', onclick: () => create() }, L('+ Workflow', '+ Workflow')),
  );
}

async function editPage(root: HTMLElement, uid: string, s: AppState): Promise<void> {
  const original = await db.workflows.get(uid);
  if (!original) return void navigate('#/admin/workflows');
  const types = [...s.types.values()].filter((t) => t.workflowUid === uid);
  const fieldOptions: [string, string][] = [['assignee', L('Bearbeiter gesetzt', 'Assignee set')], ['group', L('Gruppe gesetzt', 'Group set')], ['dueAt', L('Fälligkeit gesetzt', 'Due date set')]];
  for (const t of types) for (const f of t.fields) if (!fieldOptions.some(([id]) => id === f.id)) fieldOptions.push([f.id, `${f.label} (${t.name})`]);

  let current = structuredClone(original);
  let dirty = false;
  const saveBtn = h('button', { class: 'primary' }, L('Speichern', 'Save')) as HTMLButtonElement;
  const state = h('span', { class: 'muted small' });
  const refresh = () => {
    const v = validateWorkflow(current);
    saveBtn.disabled = !dirty || v.errors.length > 0;
    state.textContent = dirty ? L('Ungespeicherte Änderungen', 'Unsaved changes') : L('Gespeichert', 'Saved');
  };
  const editor = workflowEditor(original, fieldOptions, (wf) => {
    current = { ...wf, name: current.name };
    dirty = true;
    refresh();
  });
  const name = h('input', { value: original.name, class: 'strong', 'aria-label': L('Name', 'Name') }) as HTMLInputElement;
  name.addEventListener('input', () => {
    current.name = name.value;
    dirty = true;
    refresh();
  });

  saveBtn.addEventListener('click', async () => {
    const wf = { ...editor.get(), name: name.value.trim() || original.name };
    // Tickets in Status, die es nicht mehr gibt?
    const ids = new Set(wf.statuses.map((x) => x.id));
    const typeUids = new Set(types.map((t) => t.uid));
    const orphans = (await db.tickets.toArray()).filter((t) => !t.deleted && typeUids.has(t.typeUid) && !ids.has(t.statusId));
    const lost = [...new Set(orphans.map((t) => t.statusId))];
    const mapping = new Map<string, string>();
    if (lost.length) {
      const ok = await modal((close) => {
        const rows = lost.map((id) => {
          const old = original.statuses.find((x) => x.id === id);
          const sameCat = wf.statuses.find((x) => x.category === old?.category) ?? wf.statuses.find((x) => x.id === wf.initial)!;
          mapping.set(id, sameCat.id);
          return h('label', { class: 'field' }, L(`${orphans.filter((t) => t.statusId === id).length} Tickets in „${old?.name ?? id}“ verschieben nach`, `Move ${orphans.filter((t) => t.statusId === id).length} tickets in “${old?.name ?? id}” to`),
            select<string>(wf.statuses.map((x) => [x.id, `${x.name} (${CATEGORY_NAMES[x.category]})`] as [string, string]), sameCat.id, (v) => mapping.set(id, v)));
        });
        return [h('h2', {}, L('Gelöschte Status werden noch verwendet', 'Deleted statuses are still in use')), ...rows,
          h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(false) }, L('Abbrechen', 'Cancel')), h('button', { class: 'primary', onclick: () => close(true) }, L('Verschieben & speichern', 'Move & save')))];
      });
      if (!ok) return;
    }
    await db.workflows.put(wf);
    for (const t of orphans) await setStatus(t.uid, mapping.get(t.statusId)!, { user: s.user });
    dirty = false;
    toast(lost.length ? L(`Gespeichert · ${orphans.length} Tickets verschoben`, `Saved · ${orphans.length} tickets moved`) : L('Workflow gespeichert', 'Workflow saved'));
    current = wf;
    refresh();
  });

  const leave = (e: HashChangeEvent) => {
    if (dirty && !confirm(L('Ungespeicherte Änderungen am Workflow verwerfen?', 'Discard unsaved workflow changes?'))) {
      history.replaceState(null, '', e.oldURL);
      e.stopImmediatePropagation();
      return;
    }
    window.removeEventListener('hashchange', leave, true);
  };
  window.addEventListener('hashchange', leave, true);

  root.append(
    h('div', { class: 'row wf-head' }, h('a', { href: '#/admin/workflows' }, L('← Workflows', '← Workflows')), name, h('span', { class: 'spacer' }), state, saveBtn),
    types.length ? h('p', { class: 'muted small' }, L('Verwendet von: ', 'Used by: '), types.map((t) => t.name).join(', ')) : h('p', { class: 'muted small' }, L('Noch von keinem Typ verwendet (unter „Typen & Felder“ zuordnen).', 'Not used by any type yet (assign under “Types & fields”).')),
    editor.el,
  );
  refresh();
}
