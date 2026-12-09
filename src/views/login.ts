// Anmeldung an diesem Gerät: Person wählen (+ PIN) oder sich neu eintragen (als Melder).
import { L } from '../i18n';
import { h, toast } from '../ui';
import { db, type User } from '../db/schema';
import { avatar } from '../components/bits';
import { checkPin, createUser, setSession } from '../logic/session';
import { ROLES } from '../logic/permissions';
import { render } from '../router';
import { getSettings } from '../db/seed';

export async function loginView(root: HTMLElement): Promise<void> {
  const users = (await db.users.toArray()).filter((u) => u.active).sort((a, b) => a.name.localeCompare(b.name));
  const settings = await getSettings();
  const box = h('div', { class: 'login card' });
  const pinRow = h('div', { class: 'pin-row', hidden: true });

  const enter = (u: User) => {
    setSession(u);
    toast(L(`Angemeldet als ${u.name}`, `Signed in as ${u.name}`));
    void render();
  };
  const choose = (u: User) => {
    if (!u.pin) return enter(u);
    const inp = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: 'PIN', 'aria-label': 'PIN' }) as HTMLInputElement;
    const err = h('span', { class: 'warn' });
    const go = async () => {
      if (await checkPin(u, inp.value)) enter(u);
      else {
        err.textContent = L('PIN stimmt nicht', 'Wrong PIN');
        inp.select();
      }
    };
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && void go());
    pinRow.replaceChildren(h('span', {}, L(`PIN für ${u.name}`, `PIN for ${u.name}`)), inp, h('button', { class: 'primary', onclick: go }, L('Anmelden', 'Sign in')), err);
    pinRow.hidden = false;
    inp.focus();
    list.querySelectorAll('.user-pick').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.uid === u.uid));
  };

  const list = h('div', { class: 'user-picks' }, ...users.map((u) =>
    h('button', { class: 'user-pick', 'data-uid': u.uid, onclick: () => choose(u) }, avatar(u, 'md'), h('span', { class: 'n' }, u.name), h('span', { class: 'muted r' }, ROLES[u.role].name, u.pin ? ' · 🔒' : ''))));

  const newName = h('input', { placeholder: L('Vor- und Nachname', 'First and last name'), autocomplete: 'name' }) as HTMLInputElement;
  const join = async () => {
    const name = newName.value.trim();
    if (name.length < 2) return toast(L('Bitte den Namen eingeben', 'Please enter your name'));
    if (users.some((u) => u.name.toLowerCase() === name.toLowerCase())) return toast(L('Diesen Namen gibt es schon – bitte oben auswählen', 'This name already exists – please pick it above'));
    const u = await createUser({ name, role: users.length ? 'reporter' : 'admin' });
    enter(u);
  };
  newName.addEventListener('keydown', (e) => e.key === 'Enter' && void join());

  box.append(
    h('h1', {}, settings.teamName || 'TroubleTicket'),
    h('p', { class: 'muted' }, L('Wer arbeitet an diesem Gerät?', 'Who is working on this device?')),
    list,
    pinRow,
    h('details', { class: 'join' },
      h('summary', {}, L('Ich bin neu im Team', "I'm new to the team")),
      h('p', { class: 'muted' }, L('Du wirst als Melder eingetragen. Ein Admin kann dir danach weitere Rechte geben.', 'You will be added as a reporter. An admin can grant you more rights afterwards.')),
      h('div', { class: 'row' }, newName, h('button', { class: 'primary', onclick: join }, L('Eintragen', 'Join')))),
  );
  root.append(box);
}
