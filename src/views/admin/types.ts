// Ticket-Typen mit eigenen Feldern, Workflow, Standardpriorität und -gruppe.
import { L } from '../../i18n';
import { h, toast } from '../../ui';
import { db, newUid, type FieldDef, type FieldKind, type Priority, type TicketType } from '../../db/schema';
import type { AppState } from '../../state';
import { colorVar, confirmDialog, PRIORITIES, select } from '../../components/bits';
import { fieldInput } from '../../components/fieldInput';
import { slugId } from '../../logic/workflow';
import { render } from '../../router';

export const FIELD_KINDS: Record<FieldKind, string> = {
  text: L('Text', 'Text'),
  textarea: L('Mehrzeiliger Text', 'Multi-line text'),
  number: L('Zahl', 'Number'),
  select: L('Auswahl', 'Select'),
  multiselect: L('Mehrfachauswahl', 'Multi-select'),
  date: L('Datum', 'Date'),
  checkbox: L('Ja/Nein', 'Yes/no'),
  user: L('Person', 'Person'),
};

export async function typesSection(root: HTMLElement, params: string[], s: AppState): Promise<void> {
  const types = [...s.types.values()].sort((a, b) => a.order - b.order);
  const open = params[0];
  const save = async (t: TicketType, patch: Partial<TicketType>, redraw = true) => {
    await db.types.put({ ...t, ...patch });
    if (redraw) await render();
  };
  const counts = new Map<string, number>();
  await db.tickets.each((t) => void counts.set(t.typeUid, (counts.get(t.typeUid) ?? 0) + 1));

  const card = (t: TicketType, i: number) => {
    const name = h('input', { value: t.name, class: 'strong' }) as HTMLInputElement;
    name.addEventListener('change', () => name.value.trim() && void save(t, { name: name.value.trim() }));
    const move = async (d: number) => {
      const other = types[i + d];
      if (!other) return;
      await db.types.bulkPut([{ ...t, order: other.order }, { ...other, order: t.order }]);
      await render();
    };
    const isOpen = open === t.uid;
    return h('div', { class: `card type-card${t.archived ? ' archived' : ''}` },
      h('div', { class: 'row' },
        h('button', { class: 'swatch', style: `background:${colorVar(t.color)}`, title: L('Farbe wechseln', 'Change color'), onclick: () => void save(t, { color: (t.color + 1) % 8 }) }),
        name,
        h('span', { class: 'muted small' }, L(`${counts.get(t.uid) ?? 0} Tickets`, `${counts.get(t.uid) ?? 0} tickets`)),
        h('span', { class: 'spacer' }),
        h('button', { class: 'ghost small', disabled: i === 0, onclick: () => move(-1), 'aria-label': L('nach oben', 'move up') }, '↑'),
        h('button', { class: 'ghost small', disabled: i === types.length - 1, onclick: () => move(1), 'aria-label': L('nach unten', 'move down') }, '↓'),
        h('a', { class: 'btn small', href: isOpen ? '#/admin/types' : `#/admin/types/${t.uid}` }, isOpen ? L('Schließen', 'Close') : L(`Felder (${t.fields.length})`, `Fields (${t.fields.length})`))),
      h('div', { class: 'form-grid' },
        h('label', { class: 'field' }, L('Workflow', 'Workflow'), select<string>([...s.workflows.values()].map((w) => [w.uid, w.name] as [string, string]), t.workflowUid, async (v) => {
          if (counts.get(t.uid) && !(await confirmDialog(L('Workflow wechseln?', 'Change workflow?'), L('Bestehende Tickets, deren Status es im neuen Workflow nicht gibt, behalten ihren Status, bis sie bearbeitet werden. Besser: Status gleich benennen oder Tickets vorher abschließen.', 'Existing tickets whose status does not exist in the new workflow keep it until edited. Better: use the same status ids or close tickets first.')))) return render();
          await save(t, { workflowUid: v });
        })),
        h('label', { class: 'field' }, L('Standard-Priorität', 'Default priority'), select<string>((Object.entries(PRIORITIES) as [string, string][]), String(t.defaultPriority), (v) => void save(t, { defaultPriority: Number(v) as Priority }))),
        h('label', { class: 'field' }, L('Standard-Gruppe', 'Default group'), select<string>([['', '—'], ...s.groups.map((g) => [g.uid, g.name] as [string, string])], t.defaultGroupUid ?? '', (v) => void save(t, { defaultGroupUid: v || undefined }))),
        h('label', { class: 'field' }, L('Status', 'State'), select<string>([['on', L('aktiv', 'active')], ['off', L('archiviert (nicht mehr wählbar)', 'archived (not selectable)')]], t.archived ? 'off' : 'on', (v) => void save(t, { archived: v === 'off' })))),
      isOpen ? fieldsEditor(t, s, (fields) => save(t, { fields }, false)) : '',
      isOpen && !counts.get(t.uid) && types.length > 1 ? h('button', { class: 'ghost danger-ink small', onclick: async () => {
        if (!(await confirmDialog(L(`Typ „${t.name}“ löschen?`, `Delete type “${t.name}”?`), L('Der Typ wird von keinem Ticket verwendet.', 'No ticket uses this type.'), L('Löschen', 'Delete'), true))) return;
        await db.types.delete(t.uid);
        location.hash = '#/admin/types';
      } }, L('Typ löschen', 'Delete type')) : '');
  };

  const add = async () => {
    const wf = [...s.workflows.values()][0];
    if (!wf) return toast(L('Bitte zuerst einen Workflow anlegen.', 'Please create a workflow first.'));
    const t: TicketType = { uid: newUid(), name: L('Neuer Typ', 'New type'), color: types.length % 8, workflowUid: wf.uid, fields: [], defaultPriority: 3, order: (types.at(-1)?.order ?? -1) + 1 };
    await db.types.put(t);
    location.hash = `#/admin/types/${t.uid}`;
  };

  root.append(
    h('p', { class: 'muted' }, L('Ein Typ legt fest, welche Felder ein Ticket hat und welchem Workflow es folgt.', 'A type defines which fields a ticket has and which workflow it follows.')),
    ...types.map(card),
    h('button', { class: 'primary', onclick: add }, L('+ Ticket-Typ', '+ Ticket type')),
  );
}

function fieldsEditor(t: TicketType, s: AppState, persist: (f: FieldDef[]) => Promise<void>): HTMLElement {
  let fields = t.fields.map((f) => ({ ...f }));
  const box = h('div', { class: 'fields-editor' });
  const commit = async () => {
    await persist(fields);
    draw();
  };
  const draw = () => {
    box.replaceChildren(
      h('h3', {}, L('Eigene Felder', 'Custom fields')),
      fields.length ? h('table', { class: 'admin-table fields-table' },
        h('thead', {}, h('tr', {}, h('th', {}, L('Bezeichnung', 'Label')), h('th', {}, L('Art', 'Kind')), h('th', {}, L('Optionen', 'Options')), h('th', {}, L('Pflicht', 'Required')), h('th', {}, L('Vorschau', 'Preview')), h('th', {}))),
        h('tbody', {}, ...fields.map((f, i) => {
          const label = h('input', { value: f.label }) as HTMLInputElement;
          label.addEventListener('change', () => {
            f.label = label.value.trim() || f.label;
            void commit();
          });
          const opts = h('input', { value: (f.options ?? []).join(', '), placeholder: L('A, B, C', 'A, B, C'), disabled: f.kind !== 'select' && f.kind !== 'multiselect' }) as HTMLInputElement;
          opts.addEventListener('change', () => {
            f.options = opts.value.split(',').map((x) => x.trim()).filter(Boolean);
            void commit();
          });
          const req = h('input', { type: 'checkbox' }) as HTMLInputElement;
          req.checked = !!f.required;
          req.addEventListener('change', () => {
            f.required = req.checked;
            void commit();
          });
          return h('tr', {},
            h('td', {}, label, h('div', { class: 'muted small' }, 'field.', f.id)),
            h('td', {}, select<FieldKind>((Object.keys(FIELD_KINDS) as FieldKind[]).map((k) => [k, FIELD_KINDS[k]]), f.kind, (v) => {
              f.kind = v;
              void commit();
            })),
            h('td', {}, opts),
            h('td', { class: 'c' }, req),
            h('td', { class: 'preview' }, fieldInput(f, undefined, () => {}, s.users)),
            h('td', { class: 'r nowrap' },
              h('button', { class: 'ghost small', disabled: i === 0, onclick: () => {
                [fields[i - 1], fields[i]] = [fields[i], fields[i - 1]];
                void commit();
              } }, '↑'),
              h('button', { class: 'ghost small', onclick: async () => {
                if (!(await confirmDialog(L(`Feld „${f.label}“ entfernen?`, `Remove field “${f.label}”?`), L('Bereits erfasste Werte bleiben in den Tickets gespeichert, werden aber nicht mehr angezeigt.', 'Values already entered stay in the tickets but are no longer shown.'), L('Entfernen', 'Remove'), true))) return;
                fields = fields.filter((x) => x !== f);
                void commit();
              } }, '✕')));
        }))) : h('p', { class: 'muted' }, L('Noch keine eigenen Felder.', 'No custom fields yet.')),
      (() => {
        const label = h('input', { placeholder: L('z. B. Raum, Kundennummer, Seriennummer', 'e.g. room, customer no., serial no.') }) as HTMLInputElement;
        let kind: FieldKind = 'text';
        const addField = () => {
          if (!label.value.trim()) return;
          fields.push({ id: slugId(label.value, fields.map((f) => f.id)), label: label.value.trim(), kind, ...(kind === 'select' || kind === 'multiselect' ? { options: [] } : {}) });
          void commit();
        };
        label.addEventListener('keydown', (e) => e.key === 'Enter' && addField());
        return h('div', { class: 'row add-row' }, label, select<FieldKind>((Object.keys(FIELD_KINDS) as FieldKind[]).map((k) => [k, FIELD_KINDS[k]]), kind, (v) => (kind = v)), h('button', { onclick: addField }, L('+ Feld', '+ Field')));
      })());
  };
  draw();
  return box;
}
