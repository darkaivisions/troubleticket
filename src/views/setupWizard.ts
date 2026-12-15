// Einrichtungsassistent: neues Team anlegen, bestehendem Team (Cloud-Ordner) beitreten oder Sicherung laden.
import { L } from '../i18n';
import { h, toast } from '../ui';
import { db, type User } from '../db/schema';
import { applyTemplate, getSettings, saveSettings } from '../db/seed';
import { TEMPLATES, type TemplateId } from '../db/templates';
import { createUser, setSession } from '../logic/session';
import { avatar } from '../components/bits';
import { ROLES } from '../logic/permissions';
import { chooseSyncFolder, getSyncStatus, syncNow, syncSupported } from '../io/sync';
import { bytesToText } from '../io/crypto';
import { askPasswordFor, readMaybeEncrypted } from '../io/secureExport';
import { restoreFromText } from '../io/backup';
import { themeGrid } from '../themes';
import { render } from '../router';

/** Freies Gerätekürzel: nicht von anderen Geräten oder vorhandenen Ticketnummern belegt. */
export async function freePrefix(): Promise<string> {
  const taken = new Set((await db.devices.toArray()).map((d) => d.uid));
  await db.tickets.each((t) => void taken.add(t.key.replace(/-\d+$/, '')));
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (const a of ['', ...letters]) for (const b of letters) if (!taken.has(a + b)) return a + b;
  return 'Z' + Date.now().toString(36).slice(-3).toUpperCase();
}

export async function registerDevice(prefix: string): Promise<void> {
  const p = prefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'A';
  await db.meta.put({ key: 'devicePrefix', value: p });
  await db.devices.put({ uid: p, name: getSyncStatus().device || p, lastSeen: new Date().toISOString() });
}

export async function maybeStartSetup(): Promise<void> {
  if (!(await db.users.count())) openSetupWizard(false);
}

type Mode = 'new' | 'join' | 'file';

export function openSetupWizard(again: boolean): void {
  const dlg = h('dialog', { class: 'wizard tt-setup' }) as HTMLDialogElement;
  document.body.append(dlg);
  dlg.addEventListener('cancel', (e) => {
    if (!again) e.preventDefault();
  });
  let mode: Mode = 'new';
  let template: TemplateId = 'it';
  const data = { team: '', name: '', pin: '', prefix: 'A' };
  let joinedUser: User | null = null;
  let withDemo = false;

  const steps: Record<Mode, string[]> = {
    new: ['start', 'team', 'template', 'device', 'cloud', 'design', 'done'],
    join: ['start', 'cloud', 'who', 'device', 'design', 'done'],
    file: ['start', 'file', 'who', 'device', 'design', 'done'],
  };
  let idx = 0;
  const finish = async () => {
    dlg.close();
    dlg.remove();
    await render();
  };

  const show = async () => {
    const step = steps[mode][idx];
    const total = steps[mode].length;
    const nav = (next: () => Promise<boolean | void> | boolean | void, label = L('Weiter', 'Next')) => h('div', { class: 'wiz-actions' },
      idx > 0 ? h('button', { class: 'ghost', onclick: () => {
        idx--;
        void show();
      } }, L('Zurück', 'Back')) : again ? h('button', { class: 'ghost', onclick: () => void finish() }, L('Schließen', 'Close')) : h('span'),
      h('button', { class: 'primary', onclick: async () => {
        if ((await next()) === false) return;
        idx++;
        void show();
      } }, label));
    const head = h('div', { class: 'wiz-steps' }, ...steps[mode].map((_, i) => h('span', { class: i <= idx ? 'on' : '' })));
    let body: (Node | string)[] = [];

    if (step === 'start') {
      const opt = (m: Mode, title: string, desc: string, disabled = false) => h('button', { class: `wiz-choice${mode === m ? ' on' : ''}`, disabled, onclick: () => {
        mode = m;
        idx = 1;
        void show();
      } }, h('strong', {}, title), h('span', { class: 'muted' }, desc));
      body = [
        h('h2', {}, again ? L('Einrichtung', 'Setup') : L('Willkommen bei TroubleTicket', 'Welcome to TroubleTicket')),
        h('p', { class: 'muted' }, L('Ein schlankes Ticketsystem, das komplett im Browser läuft. Die Daten bleiben bei euch – geteilt wird über einen Cloud-Ordner.', 'A lean ticket system that runs entirely in the browser. Your data stays with you – sharing happens through a cloud folder.')),
        h('div', { class: 'wiz-choices' },
          opt('new', L('Neues Team einrichten', 'Set up a new team'), L('Ich bin der erste – mit Vorlage für IT, Service, Haustechnik oder allgemein.', "I'm the first – with a template for IT, service, facilities or generic.")),
          opt('join', L('Bestehendem Team beitreten', 'Join an existing team'), syncSupported() ? L('Den geteilten Cloud-Ordner des Teams wählen.', "Choose the team's shared cloud folder.") : L('Braucht Chrome oder Edge am PC.', 'Requires Chrome or Edge on a PC.'), !syncSupported()),
          opt('file', L('Sicherungsdatei laden', 'Load a backup file'), L('Eine heruntergeladene Kopie übernehmen.', 'Take over a downloaded copy.'))),
      ];
    } else if (step === 'team') {
      const team = h('input', { value: data.team, placeholder: L('z. B. IT-Service Musterfirma', 'e.g. IT service Example Inc.') }) as HTMLInputElement;
      const name = h('input', { value: data.name, placeholder: L('Vor- und Nachname', 'First and last name'), autocomplete: 'name' }) as HTMLInputElement;
      const pin = h('input', { type: 'password', inputmode: 'numeric', value: data.pin, placeholder: L('optional', 'optional') }) as HTMLInputElement;
      body = [h('h2', {}, L('Team und Admin', 'Team and admin')),
        h('label', { class: 'field' }, L('Name des Teams', 'Team name'), team),
        h('label', { class: 'field' }, L('Dein Name (du wirst Admin)', 'Your name (you become admin)'), name),
        h('label', { class: 'field' }, L('PIN für dein Profil', 'PIN for your profile'), pin),
        nav(() => {
          data.team = team.value.trim();
          data.name = name.value.trim();
          data.pin = pin.value.trim();
          if (data.name.length < 2) {
            toast(L('Bitte deinen Namen eingeben', 'Please enter your name'));
            return false;
          }
        })];
      setTimeout(() => (data.team ? name : team).focus(), 30);
    } else if (step === 'template') {
      body = [h('h2', {}, L('Womit startet ihr?', 'What do you start with?')),
        h('p', { class: 'muted' }, L('Die Vorlage legt Ticket-Typen, Felder, Workflows und Beispielregeln an. Alles lässt sich danach ändern.', 'The template creates ticket types, fields, workflows and sample rules. Everything can be changed later.')),
        h('div', { class: 'wiz-choices' }, ...TEMPLATES.map((t) => h('button', { class: `wiz-choice${template === t.id ? ' on' : ''}`, onclick: () => {
          template = t.id;
          void show();
        } }, h('strong', {}, t.name), h('span', { class: 'muted' }, t.desc)))),
        h('label', { class: 'check' }, (() => {
          const c = h('input', { type: 'checkbox' }) as HTMLInputElement;
          c.checked = withDemo;
          c.addEventListener('change', () => (withDemo = c.checked));
          return c;
        })(), h('span', {}, L('Mit Beispieldaten zum Ausprobieren starten (6 Personen, ~30 Tickets)', 'Start with sample data to try things out (6 people, ~30 tickets)'))),
        nav(async () => {
          await applyTemplate(template);
          const st = await getSettings();
          await saveSettings({ ...st, teamName: data.team });
          const u = await createUser({ name: data.name, role: 'admin', pin: data.pin || undefined, groups: (await db.groups.toArray()).map((g) => g.uid) });
          joinedUser = u;
          setSession(u);
          data.prefix = await freePrefix();
          if (withDemo) {
            // Gerätekürzel vorher festlegen, damit die Beispieltickets passende Nummern bekommen
            await registerDevice(data.prefix);
            const { loadDemoData } = await import('../db/demo');
            await loadDemoData(u);
          }
        }, L('Anlegen', 'Create'))];
    } else if (step === 'cloud') {
      const status = h('p', { class: 'muted' }, getSyncStatus().folderName ? L(`Verbunden mit „${getSyncStatus().folderName}“`, `Connected to “${getSyncStatus().folderName}”`) : '');
      body = [h('h2', {}, L('Cloud-Ordner des Teams', "Team's cloud folder")),
        h('p', {}, mode === 'join'
          ? L('Wähle den geteilten Ordner, in dem euer Team die Datei „troubleticket-sync.json“ ablegt.', 'Choose the shared folder where your team keeps “troubleticket-sync.json”.')
          : L('Wähle einen Ordner, den alle im Team über ihr Cloud-Programm (OneDrive, Nextcloud, Dropbox …) sehen. Ohne Ordner arbeitest du allein auf diesem Gerät.', 'Choose a folder everyone in the team sees through their cloud client (OneDrive, Nextcloud, Dropbox …). Without a folder you work alone on this device.')),
        syncSupported() ? h('button', { onclick: async () => {
          try {
            const n = await chooseSyncFolder();
            await syncNow();
            let st = getSyncStatus();
            if (st.state === 'needs-password' && st.envelope) {
              if (await askPasswordFor(st.envelope, L('Passwort der Team-Datei', 'Password of the team file'), true)) await syncNow();
              st = getSyncStatus();
            }
            status.textContent = st.state === 'ok' ? L(`✓ Verbunden mit „${n}“ – ${await db.tickets.count()} Tickets, ${await db.users.count()} Personen`, `✓ Connected to “${n}” – ${await db.tickets.count()} tickets, ${await db.users.count()} people`) : st.error ?? st.state;
          } catch (e) {
            if ((e as DOMException).name !== 'AbortError') status.textContent = (e as Error).message;
          }
        } }, L('Ordner wählen …', 'Choose folder …')) : h('p', { class: 'warn' }, L('Dieser Browser kann keinen Ordner freigeben (Chrome/Edge nötig).', 'This browser cannot share a folder (Chrome/Edge required).')),
        status,
        nav(async () => {
          if (mode === 'join' && !(await db.users.count())) {
            toast(L('Im gewählten Ordner wurden keine Teamdaten gefunden.', 'No team data found in the chosen folder.'));
            return false;
          }
        }, mode === 'join' ? L('Weiter', 'Next') : getSyncStatus().folderName ? L('Weiter', 'Next') : L('Später', 'Later'))];
    } else if (step === 'file') {
      const inp = h('input', { type: 'file', accept: '.json,.enc' }) as HTMLInputElement;
      const status = h('p', { class: 'muted' });
      inp.addEventListener('change', async () => {
        const f = inp.files?.[0];
        if (!f) return;
        try {
          const res = await readMaybeEncrypted(f);
          if (!res) return;
          const n = await restoreFromText(bytesToText(res.bytes));
          status.textContent = L(`✓ ${n} Tickets geladen`, `✓ ${n} tickets loaded`);
        } catch (e) {
          status.textContent = (e as Error).message;
        }
      });
      body = [h('h2', {}, L('Sicherungsdatei laden', 'Load backup file')), inp, status, nav(async () => {
        if (!(await db.users.count())) {
          toast(L('Bitte zuerst eine gültige Datei wählen', 'Please choose a valid file first'));
          return false;
        }
      })];
    } else if (step === 'who') {
      const users = (await db.users.toArray()).filter((u) => u.active).sort((a, b) => a.name.localeCompare(b.name));
      const name = h('input', { placeholder: L('Vor- und Nachname', 'First and last name') }) as HTMLInputElement;
      body = [h('h2', {}, L('Wer bist du?', 'Who are you?')),
        h('div', { class: 'user-picks' }, ...users.map((u) => h('button', { class: `user-pick${joinedUser?.uid === u.uid ? ' on' : ''}`, onclick: () => {
          joinedUser = u;
          void show();
        } }, avatar(u, 'md'), h('span', { class: 'n' }, u.name), h('span', { class: 'muted r' }, ROLES[u.role].name)))),
        h('details', {}, h('summary', {}, L('Ich bin noch nicht dabei', "I'm not listed yet")), h('p', { class: 'muted small' }, L('Neue Personen starten als Melder; ein Admin kann die Rolle ändern.', 'New people start as reporters; an admin can change the role.')), name),
        nav(async () => {
          if (name.value.trim().length >= 2) joinedUser = await createUser({ name: name.value.trim(), role: 'reporter' });
          if (!joinedUser) {
            toast(L('Bitte dich auswählen oder eintragen', 'Please pick or enter yourself'));
            return false;
          }
          if (joinedUser.pin) {
            const { checkPin } = await import('../logic/session');
            const pin = prompt(L(`PIN für ${joinedUser.name}`, `PIN for ${joinedUser.name}`)) ?? '';
            if (!(await checkPin(joinedUser, pin))) {
              toast(L('PIN stimmt nicht', 'Wrong PIN'));
              return false;
            }
          }
          setSession(joinedUser);
          data.prefix = await freePrefix();
        })];
    } else if (step === 'device') {
      const inp = h('input', { value: data.prefix, maxlength: 4, class: 'num prefix-input' }) as HTMLInputElement;
      body = [h('h2', {}, L('Kürzel für dieses Gerät', 'Prefix for this device')),
        h('p', { class: 'muted' }, L('Tickets, die auf diesem Gerät angelegt werden, heißen z. B. ', 'Tickets created on this device are called e.g. '), h('strong', { class: 'num' }, `${data.prefix}-1, ${data.prefix}-2 …`), L('. So entstehen nie doppelte Nummern, auch wenn mehrere Geräte gleichzeitig offline arbeiten.', '. This way numbers never collide, even if several devices work offline at the same time.')),
        h('label', { class: 'field' }, L('Kürzel (1–4 Zeichen)', 'Prefix (1–4 characters)'), inp),
        nav(async () => {
          const mine = (await db.meta.get('devicePrefix'))?.value;
          const taken = new Set((await db.devices.toArray()).map((d) => d.uid).filter((u) => u !== mine));
          const p = inp.value.trim().toUpperCase();
          if (!p) return false;
          if (taken.has(p) && !confirm(L(`Das Kürzel ${p} wird schon von einem anderen Gerät benutzt. Trotzdem verwenden (nur wenn es dieses Gerät ist)?`, `Prefix ${p} is already used by another device. Use anyway (only if it is this device)?`))) return false;
          data.prefix = p;
          await registerDevice(p);
        })];
    } else if (step === 'design') {
      body = [h('h2', {}, L('Wie soll es aussehen?', 'How should it look?')), themeGrid(), nav(() => true)];
    } else {
      body = [h('h2', {}, L('Fertig 🎉', 'Done 🎉')),
        h('ul', { class: 'wiz-summary' },
          h('li', {}, L('Neue Tickets: ', 'New tickets: '), h('a', { href: '#/neu' }, L('„Neues Ticket“ links', '“New ticket” on the left')), ' · ', h('kbd', {}, 'c'), L(' in der Liste', ' in the list')),
          h('li', {}, L('Schnell finden: ', 'Find quickly: '), h('kbd', {}, L('Strg', 'Ctrl')), '+', h('kbd', {}, 'K')),
          joinedUser?.role === 'admin' ? h('li', {}, L('Team, Workflows und Automatisierung: ', 'Team, workflows and automation: '), h('a', { href: '#/admin' }, L('Verwaltung', 'Administration'))) : '',
          h('li', {}, L('Teamarbeit: Einstellungen → Team-Sync', 'Teamwork: Settings → Team sync'))),
        h('div', { class: 'wiz-actions' }, h('span'), h('button', { class: 'primary', onclick: () => void finish() }, L('Los geht’s', "Let's go")))];
    }
    dlg.replaceChildren(head, h('p', { class: 'muted small' }, L(`Schritt ${idx + 1} von ${total}`, `Step ${idx + 1} of ${total}`)), ...body);
  };
  dlg.showModal();
  void show();
}
