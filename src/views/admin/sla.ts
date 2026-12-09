// SLA-Ziele je Priorität, Geschäftszeiten (inkl. Feiertage je Bundesland) und Teamname.
import { L } from '../../i18n';
import { h, flash } from '../../ui';
import type { Priority, Settings } from '../../db/schema';
import { saveSettings } from '../../db/seed';
import type { AppState } from '../../state';
import { prioBadge, PRIORITIES, select } from '../../components/bits';
import { STATES, type StateCode } from '../../calendar/states';
import { WEEKDAYS_SHORT } from '../../calendar/dates';
import { render } from '../../router';

export async function slaSection(root: HTMLElement, _p: string[], s: AppState): Promise<void> {
  const st: Settings = structuredClone(s.settings);
  const save = async (el?: Element, redraw = false) => {
    await saveSettings(st);
    if (el) flash(el);
    if (redraw) await render();
  };
  const num = (v: number, set: (n: number) => void, attrs: Record<string, string | number> = {}) => {
    const inp = h('input', { type: 'number', min: 0, step: 0.5, value: v, class: 'num-input', ...attrs }) as HTMLInputElement;
    inp.addEventListener('change', () => {
      set(Math.max(0, Number(inp.value) || 0));
      void save(inp);
    });
    return inp;
  };
  const team = h('input', { value: st.teamName, placeholder: L('z. B. IT-Service Musterfirma', 'e.g. IT service Example Inc.') }) as HTMLInputElement;
  team.addEventListener('change', () => {
    st.teamName = team.value.trim();
    void save(team).then(() => {
      const b = document.getElementById('brand-name');
      if (b) b.textContent = st.teamName || 'TroubleTicket';
    });
  });

  const enabled = h('input', { type: 'checkbox' }) as HTMLInputElement;
  enabled.checked = st.sla.enabled;
  enabled.addEventListener('change', () => {
    st.sla.enabled = enabled.checked;
    void save(undefined, true);
  });
  const biz = st.sla.business;
  const bizOn = h('input', { type: 'checkbox' }) as HTMLInputElement;
  bizOn.checked = !!biz;
  bizOn.addEventListener('change', () => {
    st.sla.business = bizOn.checked ? { days: [0, 1, 2, 3, 4], start: '08:00', end: '17:00' } : null;
    void save(undefined, true);
  });
  const time = (v: string, set: (x: string) => void) => {
    const inp = h('input', { type: 'time', value: v }) as HTMLInputElement;
    inp.addEventListener('change', () => {
      if (inp.value) set(inp.value);
      void save(inp);
    });
    return inp;
  };

  root.append(
    h('div', { class: 'card' },
      h('h2', {}, L('Team', 'Team')),
      h('label', { class: 'field' }, L('Name des Teams (erscheint oben links und bei der Anmeldung)', 'Team name (shown top left and at sign-in)'), team)),
    h('div', { class: 'card' },
      h('h2', {}, L('Service-Level (SLA)', 'Service levels (SLA)')),
      h('label', { class: 'check' }, enabled, h('span', {}, L('Fristen für Reaktion und Lösung überwachen', 'Track response and resolution deadlines'))),
      st.sla.enabled ? h('div', {},
        h('table', { class: 'admin-table sla-table' },
          h('thead', {}, h('tr', {}, h('th', {}, L('Priorität', 'Priority')), h('th', {}, L('Erste Reaktion (h)', 'First response (h)')), h('th', {}, L('Lösung (h)', 'Resolution (h)')))),
          h('tbody', {}, ...([1, 2, 3, 4] as Priority[]).map((p) => h('tr', {},
            h('td', {}, h('span', { class: 'row' }, prioBadge(p), PRIORITIES[p])),
            h('td', {}, num(st.sla.targets[p].responseH, (n) => (st.sla.targets[p].responseH = n))),
            h('td', {}, num(st.sla.targets[p].resolveH, (n) => (st.sla.targets[p].resolveH = n))))))),
        h('p', { class: 'muted small' }, L('0 = keine Frist. Erste Reaktion = erste öffentliche Antwort oder Statusänderung durch einen Bearbeiter. Die Lösungsuhr steht still, solange das Ticket in einem Status der Kategorie „Wartend“ ist.', '0 = no deadline. First response = first public reply or status change by an agent. The resolution clock pauses while the ticket is in a “Waiting” status.')),
        h('label', { class: 'field inline' }, L('Warnen ab (% der Frist verbraucht)', 'Warn at (% of deadline used)'), num(st.sla.warnPct, (n) => (st.sla.warnPct = Math.min(99, n || 75)), { step: 5, max: 99 })),
        h('h3', {}, L('Geschäftszeiten', 'Business hours')),
        h('label', { class: 'check' }, bizOn, h('span', {}, L('Fristen nur in Geschäftszeiten zählen (sonst rund um die Uhr)', 'Count deadlines in business hours only (otherwise 24/7)'))),
        biz ? h('div', { class: 'row biz' },
          h('div', { class: 'chips' }, ...WEEKDAYS_SHORT.map((d, i) => {
            const on = biz.days.includes(i);
            return h('button', { class: `chip${on ? ' set' : ''}`, 'aria-pressed': String(on), onclick: () => {
              biz.days = on ? biz.days.filter((x) => x !== i) : [...biz.days, i].sort();
              void save(undefined, true);
            } }, d);
          })),
          time(biz.start, (v) => (biz.start = v)), '–', time(biz.end, (v) => (biz.end = v)),
          select<string>([['', L('keine Feiertage', 'no public holidays')], ...(Object.entries(STATES) as [string, string][]).map(([k, v]) => [k, L(`Feiertage ${v}`, `Holidays ${v}`)] as [string, string])], biz.state ?? '', (v) => {
            biz.state = (v || undefined) as StateCode | undefined;
            void save();
          })) : '') : ''),
  );
}
