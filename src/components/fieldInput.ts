// Eingabefeld passend zur Felddefinition eines Ticket-Typs.
import { L } from '../i18n';
import { h } from '../ui';
import type { FieldDef, User } from '../db/schema';

export function fieldInput(f: FieldDef, value: unknown, onChange: (v: unknown) => void, users: User[] = [], disabled = false): HTMLElement {
  const dis = disabled ? { disabled: true } : {};
  switch (f.kind) {
    case 'textarea': {
      const el = h('textarea', { rows: 3, ...dis }) as HTMLTextAreaElement;
      el.value = String(value ?? '');
      el.addEventListener('change', () => onChange(el.value));
      return el;
    }
    case 'number': {
      const el = h('input', { type: 'number', value: value === undefined || value === null ? '' : String(value), ...dis }) as HTMLInputElement;
      el.addEventListener('change', () => onChange(el.value === '' ? undefined : Number(el.value)));
      return el;
    }
    case 'date': {
      const el = h('input', { type: 'date', value: String(value ?? ''), ...dis }) as HTMLInputElement;
      el.addEventListener('change', () => onChange(el.value || undefined));
      return el;
    }
    case 'checkbox': {
      const el = h('input', { type: 'checkbox', ...dis }) as HTMLInputElement;
      el.checked = value === true;
      el.addEventListener('change', () => onChange(el.checked));
      return h('label', { class: 'check' }, el, h('span', {}, L('ja', 'yes')));
    }
    case 'select':
    case 'user': {
      const opts: [string, string][] = f.kind === 'user' ? users.filter((u) => u.active).map((u) => [u.uid, u.name]) : (f.options ?? []).map((o) => [o, o]);
      const el = h('select', dis, h('option', { value: '' }, '—'), ...opts.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
      el.value = String(value ?? '');
      el.addEventListener('change', () => onChange(el.value || undefined));
      return el;
    }
    case 'multiselect': {
      const cur = new Set(Array.isArray(value) ? (value as string[]) : []);
      return h('div', { class: 'multi' }, ...(f.options ?? []).map((o) => {
        const cb = h('input', { type: 'checkbox', ...dis }) as HTMLInputElement;
        cb.checked = cur.has(o);
        cb.addEventListener('change', () => {
          if (cb.checked) cur.add(o);
          else cur.delete(o);
          onChange([...cur]);
        });
        return h('label', { class: 'check' }, cb, h('span', {}, o));
      }));
    }
    default: {
      const el = h('input', { value: String(value ?? ''), ...dis }) as HTMLInputElement;
      el.addEventListener('change', () => onChange(el.value || undefined));
      return el;
    }
  }
}

/** Anzeige eines Feldwerts (nur lesen). */
export function fieldText(f: FieldDef, value: unknown, users: User[] = []): string {
  if (value === undefined || value === null || value === '') return '—';
  if (f.kind === 'checkbox') return value ? L('ja', 'yes') : L('nein', 'no');
  if (f.kind === 'user') return users.find((u) => u.uid === value)?.name ?? '?';
  if (Array.isArray(value)) return value.join(', ') || '—';
  if (f.kind === 'date') return new Date(String(value)).toLocaleDateString();
  return String(value);
}
