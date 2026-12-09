import { L } from '../../i18n';
import { h, toast } from '../../ui';
import { db, newUid, type Role, type User } from '../../db/schema';
import type { AppState } from '../../state';
import { avatar, colorVar, confirmDialog, promptDialog, select } from '../../components/bits';
import { ROLES } from '../../logic/permissions';
import { createUser, makePin, refreshSession } from '../../logic/session';
import { render } from '../../router';

export async function usersSection(root: HTMLElement, _p: string[], s: AppState): Promise<void> {
  const users = [...s.users].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const admins = users.filter((u) => u.active && u.role === 'admin');
  const save = async (u: User, patch: Partial<User>) => {
    if (u.role === 'admin' && admins.length === 1 && ((patch.role && patch.role !== 'admin') || patch.active === false)) {
      toast(L('Es muss mindestens ein aktiver Admin bleiben.', 'At least one active admin must remain.'));
      return render();
    }
    await db.users.put({ ...u, ...patch });
    await refreshSession();
    await render();
  };

  const rows = users.map((u) => h('tr', { class: u.active ? '' : 'inactive' },
    h('td', {}, avatar(u, 'md')),
    h('td', {}, (() => {
      const inp = h('input', { value: u.name, 'aria-label': L('Name', 'Name') }) as HTMLInputElement;
      inp.addEventListener('change', () => inp.value.trim() && void save(u, { name: inp.value.trim() }));
      return inp;
    })(), h('div', { class: 'muted small' }, '@', u.initials, u.uid === s.user.uid ? L(' · du', ' · you') : '')),
    h('td', {}, select<Role>((Object.keys(ROLES) as Role[]).map((r) => [r, ROLES[r].name]), u.role, (v) => void save(u, { role: v }), { title: ROLES[u.role].desc })),
    h('td', {}, h('div', { class: 'chips' }, ...s.groups.map((g) => {
      const on = u.groups.includes(g.uid);
      return h('button', { class: `chip${on ? ' set' : ''}`, style: `--c:${colorVar(g.color)}`, 'aria-pressed': String(on), onclick: () => void save(u, { groups: on ? u.groups.filter((x) => x !== g.uid) : [...u.groups, g.uid] }) }, g.name);
    }), !s.groups.length ? h('span', { class: 'muted small' }, '—') : '')),
    h('td', {}, h('button', { class: 'ghost small', onclick: async () => {
      const pin = await promptDialog(u.pin ? L('PIN ändern', 'Change PIN') : L('PIN festlegen', 'Set PIN'), L('Neue PIN (leer = keine PIN)', 'New PIN (empty = no PIN)'));
      if (pin === null) return;
      const next = { ...u };
      if (pin.trim()) next.pin = await makePin(pin.trim());
      else delete next.pin;
      await db.users.put(next);
      toast(pin.trim() ? L('PIN gesetzt', 'PIN set') : L('PIN entfernt', 'PIN removed'));
      await render();
    } }, u.pin ? '🔒 PIN' : L('+ PIN', '+ PIN'))),
    h('td', { class: 'r' }, h('button', { class: 'ghost small', onclick: () => void save(u, { active: !u.active }) }, u.active ? L('Deaktivieren', 'Deactivate') : L('Aktivieren', 'Activate')))));

  const name = h('input', { placeholder: L('Name', 'Name') }) as HTMLInputElement;
  let role: Role = 'agent';
  const add = async () => {
    if (name.value.trim().length < 2) return toast(L('Bitte einen Namen eingeben', 'Please enter a name'));
    await createUser({ name: name.value, role });
    toast(L('Benutzer angelegt', 'User created'));
    await render();
  };
  name.addEventListener('keydown', (e) => e.key === 'Enter' && void add());

  // Gruppen
  const groupRows = s.groups.map((g) => {
    const members = s.users.filter((u) => u.active && u.groups.includes(g.uid)).length;
    const inp = h('input', { value: g.name }) as HTMLInputElement;
    inp.addEventListener('change', async () => {
      if (!inp.value.trim()) return;
      await db.groups.put({ ...g, name: inp.value.trim() });
      await render();
    });
    return h('tr', {},
      h('td', {}, h('button', { class: 'swatch', style: `background:${colorVar(g.color)}`, title: L('Farbe wechseln', 'Change color'), onclick: async () => {
        await db.groups.put({ ...g, color: (g.color + 1) % 8 });
        await render();
      } })),
      h('td', {}, inp),
      h('td', { class: 'muted' }, L(`${members} Mitglieder`, `${members} members`)),
      h('td', { class: 'r' }, h('button', { class: 'ghost small', onclick: async () => {
        if (!(await confirmDialog(L(`Gruppe „${g.name}“ löschen?`, `Delete group “${g.name}”?`), L('Tickets behalten ihre Zuordnung nicht; Regeln, die die Gruppe nutzen, bitte prüfen.', 'Tickets lose this group; please check rules that use it.'), L('Löschen', 'Delete'), true))) return;
        await db.groups.delete(g.uid);
        for (const u of s.users.filter((x) => x.groups.includes(g.uid))) await db.users.put({ ...u, groups: u.groups.filter((x) => x !== g.uid) });
        await db.tickets.where('groupUid').equals(g.uid).modify((t) => void delete t.groupUid);
        await render();
      } }, L('Löschen', 'Delete'))));
  });
  const gname = h('input', { placeholder: L('Neue Gruppe', 'New group') }) as HTMLInputElement;
  const addGroup = async () => {
    if (!gname.value.trim()) return;
    await db.groups.put({ uid: newUid(), name: gname.value.trim(), color: s.groups.length % 8 });
    await render();
  };
  gname.addEventListener('keydown', (e) => e.key === 'Enter' && void addGroup());

  root.append(
    h('div', { class: 'card' },
      h('h2', {}, L('Benutzer', 'Users')),
      h('p', { class: 'muted small' }, L('Rollen ordnen die Arbeit im Team. Da alle Daten auf jedem Gerät liegen, sind Rollen und PIN kein Schutz vor Personen mit Zugriff auf den Cloud-Ordner.', 'Roles organise work in the team. Since all data lives on every device, roles and PINs do not protect against people with access to the cloud folder.')),
      h('div', { class: 'table-wrap flat' }, h('table', { class: 'admin-table' },
        h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, L('Name', 'Name')), h('th', {}, L('Rolle', 'Role')), h('th', {}, L('Gruppen', 'Groups')), h('th', {}, 'PIN'), h('th', {}))),
        h('tbody', {}, ...rows))),
      h('div', { class: 'row add-row' }, name, select<Role>((Object.keys(ROLES) as Role[]).map((r) => [r, ROLES[r].name]), role, (v) => (role = v)), h('button', { class: 'primary', onclick: add }, L('+ Benutzer', '+ User'))),
      h('dl', { class: 'role-help' }, ...(Object.keys(ROLES) as Role[]).flatMap((r) => [h('dt', {}, ROLES[r].name), h('dd', { class: 'muted' }, ROLES[r].desc)]))),
    h('div', { class: 'card' },
      h('h2', {}, L('Gruppen / Teams', 'Groups / teams')),
      h('p', { class: 'muted small' }, L('Gruppen sind Warteschlangen: Tickets landen in einer Gruppe und werden unter deren Mitgliedern verteilt.', 'Groups are queues: tickets land in a group and are distributed among its members.')),
      s.groups.length ? h('table', { class: 'admin-table' }, h('tbody', {}, ...groupRows)) : '',
      h('div', { class: 'row add-row' }, gname, h('button', { onclick: addGroup }, L('+ Gruppe', '+ Group')))),
  );
}
