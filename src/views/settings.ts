// Einstellungen dieses Geräts: Profil, Cloud-Sync (Team), Sicherungen, Verschlüsselung, Darstellung, Sprache.
import { L, langPref, setLangPref, type LangPref } from '../i18n';
import { h, toast } from '../ui';
import { db } from '../db/schema';
import { loadState } from '../state';
import { avatar, confirmDialog, fmtDate, relTime, select } from '../components/bits';
import { ROLES } from '../logic/permissions';
import { makePin, refreshSession, setSession } from '../logic/session';
import { devicePrefix } from '../logic/tickets';
import { listBackups, restoreBackup, restoreFromText, RETENTION, runBackup } from '../io/backup';
import { downloadSnapshot } from '../io/snapshot';
import { bytesToText, getVault, removePassword, setPassword } from '../io/crypto';
import { decryptToDownload, modal, passwordFields, readMaybeEncrypted } from '../io/secureExport';
import { chooseSyncFolder, disconnectSync, getSyncStatus, onSyncStatus, setDeviceName, SYNC_FILE, syncNow, syncSupported } from '../io/sync';
import { effectsToggle, themeGrid } from '../themes';
import { render } from '../router';

const section = (title: string, desc: string, ...body: (Node | string | null)[]) =>
  h('section', { class: 'card settings-section' }, h('h2', {}, title), desc ? h('p', { class: 'muted' }, desc) : null, ...body);

export const timeRulesOn = async () => (await db.meta.get('timeRules'))?.value !== 'off';
export const desktopNotifyOn = async () => (await db.meta.get('desktopNotify'))?.value === 'on';

export async function settingsView(root: HTMLElement): Promise<void> {
  const s = await loadState();
  const u = s.user;

  // ---------- Profil ----------
  const name = h('input', { value: u.name }) as HTMLInputElement;
  name.addEventListener('change', async () => {
    if (name.value.trim().length < 2) return;
    await db.users.put({ ...u, name: name.value.trim() });
    await refreshSession();
    toast(L('Name gespeichert', 'Name saved'));
  });
  const email = h('input', { type: 'email', value: u.email ?? '', placeholder: L('optional', 'optional') }) as HTMLInputElement;
  email.addEventListener('change', async () => {
    await db.users.put({ ...u, email: email.value.trim() || undefined });
    await refreshSession();
  });
  const pinBtn = h('button', { onclick: async () => {
    const r = await modal((close) => {
      const p1 = h('input', { type: 'password', inputmode: 'numeric', placeholder: L('neue PIN (leer = keine)', 'new PIN (empty = none)') }) as HTMLInputElement;
      return [h('h2', {}, L('PIN für dieses Profil', 'PIN for this profile')), h('p', { class: 'muted' }, L('Die PIN verhindert, dass jemand am selben Gerät versehentlich unter deinem Namen arbeitet. Sie ist kein Schutz der Daten.', 'The PIN prevents someone at the same device from accidentally working under your name. It does not protect the data.')), h('label', { class: 'field' }, 'PIN', p1),
        h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(null) }, L('Abbrechen', 'Cancel')), h('button', { class: 'primary', onclick: () => close(p1.value) }, L('Speichern', 'Save')))];
    });
    if (typeof r !== 'string') return;
    const next = { ...u };
    if (r.trim()) next.pin = await makePin(r.trim());
    else delete next.pin;
    await db.users.put(next);
    await refreshSession();
    toast(r.trim() ? L('PIN gesetzt', 'PIN set') : L('PIN entfernt', 'PIN removed'));
    await render();
  } }, u.pin ? L('PIN ändern', 'Change PIN') : L('PIN festlegen', 'Set PIN'));

  // ---------- Gerät ----------
  const prefix = await devicePrefix();
  const st = getSyncStatus();
  const dev = h('input', { value: st.device }) as HTMLInputElement;
  dev.addEventListener('change', () => void setDeviceName(dev.value));
  const timeRules = h('input', { type: 'checkbox' }) as HTMLInputElement;
  timeRules.checked = await timeRulesOn();
  timeRules.addEventListener('change', () => void db.meta.put({ key: 'timeRules', value: timeRules.checked ? 'on' : 'off' }));
  const desk = h('input', { type: 'checkbox' }) as HTMLInputElement;
  desk.checked = await desktopNotifyOn();
  desk.addEventListener('change', async () => {
    if (desk.checked && 'Notification' in window && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') {
        desk.checked = false;
        return toast(L('Der Browser hat Benachrichtigungen nicht erlaubt', 'The browser did not allow notifications'));
      }
    }
    await db.meta.put({ key: 'desktopNotify', value: desk.checked ? 'on' : 'off' });
  });

  // ---------- Cloud-Sync ----------
  const syncBox = h('div');
  const drawSync = () => {
    const x = getSyncStatus();
    if (!syncSupported()) {
      syncBox.replaceChildren(h('p', { class: 'warn' }, L('Dieser Browser kann keinen Ordner freigeben. Für die Zusammenarbeit im Team bitte Chrome oder Edge am PC verwenden.', 'This browser cannot share a folder. For teamwork please use Chrome or Edge on a PC.')));
      return;
    }
    if (x.state === 'off') {
      syncBox.replaceChildren(
        h('p', {}, L('Wähle einen Ordner, den euer Cloud-Programm synchronisiert (OneDrive, Nextcloud, Dropbox, Google Drive, Netzlaufwerk …) – auf jedem Gerät im Team denselben geteilten Ordner.', 'Choose a folder that your cloud client syncs (OneDrive, Nextcloud, Dropbox, Google Drive, network share …) – the same shared folder on every device in the team.')),
        h('button', { class: 'primary', onclick: async () => {
          try {
            const n = await chooseSyncFolder();
            toast(L(`Verbunden mit „${n}“`, `Connected to “${n}”`));
          } catch (e) {
            if ((e as DOMException).name !== 'AbortError') toast((e as Error).message);
          }
          drawSync();
        } }, L('Cloud-Ordner wählen …', 'Choose cloud folder …')));
      return;
    }
    syncBox.replaceChildren(
      h('dl', { class: 'kv' },
        h('dt', {}, L('Ordner', 'Folder')), h('dd', {}, x.folderName ?? '?', ' / ', h('code', {}, SYNC_FILE)),
        h('dt', {}, L('Zustand', 'State')), h('dd', {}, x.state === 'ok' ? L(`synchronisiert${x.lastAt ? ' ' + relTime(x.lastAt.toISOString()) : ''}`, `synced${x.lastAt ? ' ' + relTime(x.lastAt.toISOString()) : ''}`) : x.state === 'error' ? h('span', { class: 'warn' }, x.error ?? '') : x.state),
        h('dt', {}, L('Andere Geräte', 'Other devices')), h('dd', {}, x.others?.length ? x.others.map((o) => `${o.device} (${relTime(o.at)})`).join(', ') : '—')),
      x.state === 'confirm' ? h('div', { class: 'danger-box' }, h('strong', {}, L('Bestätigung nötig', 'Confirmation needed')), h('p', {}, L(`Der Abgleich würde ${x.last?.blocked?.deletes} Tickets/Einträge löschen. Nur bestätigen, wenn das gewollt ist.`, `The sync would delete ${x.last?.blocked?.deletes} tickets/entries. Only confirm if intended.`)),
        h('button', { class: 'danger', onclick: async () => {
          await syncNow({ allowMassDelete: true });
          drawSync();
        } }, L('Löschungen übernehmen', 'Apply deletions'))) : '',
      h('div', { class: 'row' },
        h('button', { onclick: async () => {
          await syncNow();
          drawSync();
        } }, L('Jetzt abgleichen', 'Sync now')),
        h('button', { onclick: async () => {
          try {
            await chooseSyncFolder();
          } catch {
            /* abgebrochen */
          }
          drawSync();
        } }, L('Anderen Ordner wählen', 'Choose other folder')),
        h('button', { class: 'ghost', onclick: async () => {
          if (!(await confirmDialog(L('Cloud-Sync trennen?', 'Disconnect cloud sync?'), L('Die Daten bleiben auf diesem Gerät. Änderungen werden nicht mehr mit dem Team abgeglichen.', 'The data stays on this device. Changes will no longer be synced with the team.')))) return;
          await disconnectSync();
          drawSync();
        } }, L('Trennen', 'Disconnect'))));
  };
  drawSync();
  let off: (() => void) | null = null;
  let first = true;
  off = onSyncStatus(() => {
    if (first) return void (first = false); // wird beim Anmelden sofort einmal gerufen
    if (syncBox.isConnected) drawSync();
    else off?.();
  });

  // ---------- Sicherungen ----------
  const backups = await listBackups();
  const restoreFile = h('input', { type: 'file', accept: '.json,.enc', hidden: true }) as HTMLInputElement;
  restoreFile.addEventListener('change', async () => {
    const f = restoreFile.files?.[0];
    if (!f) return;
    const res = await readMaybeEncrypted(f);
    if (!res) return;
    if (!(await confirmDialog(L('Sicherung laden?', 'Load backup?'), L('Alle Daten auf diesem Gerät werden durch die Datei ersetzt (vorher wird automatisch gesichert). Bei aktivem Cloud-Sync gelangt der Stand auch zum Team.', 'All data on this device will be replaced by the file (a backup is taken first). With cloud sync active the state will also reach the team.'), L('Laden', 'Load'), true))) return;
    try {
      const n = await restoreFromText(bytesToText(res.bytes));
      toast(L(`${n} Tickets geladen`, `${n} tickets loaded`));
      location.reload();
    } catch (e) {
      toast((e as Error).message);
    }
  });
  const decFile = h('input', { type: 'file', accept: '.enc', hidden: true }) as HTMLInputElement;
  decFile.addEventListener('change', () => decFile.files?.[0] && void decryptToDownload(decFile.files[0]));

  // ---------- Verschlüsselung ----------
  const vault = await getVault();
  const cryptoBox = h('div', {},
    h('p', {}, vault ? L(`🔒 Aktiv seit ${fmtDate(vault.createdAt)} – Cloud-Datei, Sicherungsdateien und Exporte sind verschlüsselt (AES-256).`, `🔒 Active since ${fmtDate(vault.createdAt)} – cloud file, backup files and exports are encrypted (AES-256).`) : L('Aus – die Cloud-Datei liegt im Klartext beim Cloud-Anbieter.', 'Off – the cloud file is stored in plain text at the cloud provider.')),
    h('div', { class: 'row' },
      h('button', { onclick: async () => {
        const ok = await modal((close) => {
          const f = passwordFields();
          const err = h('p', { class: 'warn' });
          return [h('h2', {}, vault ? L('Passwort ändern', 'Change password') : L('Passwort festlegen', 'Set password')),
            h('p', { class: 'muted' }, L('Alle Geräte im Team brauchen dasselbe Passwort; sie fragen beim nächsten Abgleich danach.', 'All devices in the team need the same password; they will ask for it at the next sync.')),
            ...f.nodes, err,
            h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(false) }, L('Abbrechen', 'Cancel')), h('button', { class: 'primary', onclick: async () => {
              const p = f.check();
              if (p) return void (err.textContent = p);
              await setPassword(f.pw.value);
              close(true);
            } }, L('Festlegen', 'Set')))];
        });
        if (ok) {
          toast(L('Verschlüsselung aktiv', 'Encryption active'));
          await render();
        }
      } }, vault ? L('Passwort ändern', 'Change password') : L('Passwort festlegen', 'Set password')),
      vault ? h('button', { class: 'ghost', onclick: async () => {
        if (!(await confirmDialog(L('Verschlüsselung ausschalten?', 'Turn off encryption?'), L('Die Cloud-Datei wird beim nächsten Abgleich unverschlüsselt geschrieben.', 'The cloud file will be written unencrypted at the next sync.'), L('Ausschalten', 'Turn off'), true))) return;
        await removePassword();
        await render();
      } }, L('Ausschalten', 'Turn off')) : '',
      h('button', { class: 'ghost', onclick: () => decFile.click() }, L('Verschlüsselte Datei öffnen …', 'Open encrypted file …')), decFile));

  const lang = select<LangPref>([['auto', L('Automatisch (Browser)', 'Automatic (browser)')], ['de', 'Deutsch'], ['en', 'English']], langPref(), (v) => setLangPref(v));

  root.append(
    h('div', { class: 'page-head' }, h('h1', {}, L('Einstellungen', 'Settings'))),
    h('div', { class: 'settings-grid' },
      section(L('Mein Profil', 'My profile'), '',
        h('div', { class: 'row' }, avatar(u, 'md'), h('strong', {}, u.name), h('span', { class: 'pill' }, ROLES[u.role].name)),
        h('div', { class: 'form-grid' }, h('label', { class: 'field' }, L('Name', 'Name'), name), h('label', { class: 'field' }, L('E-Mail', 'Email'), email)),
        h('div', { class: 'row' }, pinBtn, h('button', { class: 'ghost', onclick: () => {
          setSession(null);
          void render();
        } }, L('Abmelden / Benutzer wechseln', 'Sign out / switch user')))),
      section(L('Dieses Gerät', 'This device'), '',
        h('div', { class: 'form-grid' }, h('label', { class: 'field' }, L('Gerätename (für den Sync)', 'Device name (for sync)'), dev), h('div', { class: 'field' }, h('span', {}, L('Kürzel für Ticketnummern', 'Prefix for ticket numbers')), h('strong', { class: 'num prefix-show' }, `${prefix}-1, ${prefix}-2 …`))),
        h('label', { class: 'check' }, timeRules, h('span', {}, L('Zeitgesteuerte Regeln (SLA, Stillstand, täglich) auf diesem Gerät ausführen', 'Run time-based rules (SLA, idle, daily) on this device'))),
        h('p', { class: 'muted small' }, L('Tipp: Im Team reicht es, wenn ein Gerät das übernimmt, das tagsüber läuft. Doppelte Ausführung wird über den Sync weitgehend verhindert.', 'Tip: in a team it is enough if one device that runs during the day does this. Duplicate runs are largely prevented through sync.')),
        h('label', { class: 'check' }, desk, h('span', {}, L('Desktop-Benachrichtigungen für neue Hinweise', 'Desktop notifications for new notices')))),
      section(L('Team-Sync (Cloud-Ordner)', 'Team sync (cloud folder)'), L('Kein Server, kein Konto: Die App legt eine Datei in einen geteilten Ordner, euer Cloud-Programm verteilt sie. Änderungen werden Datensatz für Datensatz zusammengeführt.', 'No server, no account: the app puts a file into a shared folder, your cloud client distributes it. Changes are merged record by record.'), syncBox),
      section(L('Sicherungen', 'Backups'), L(`Automatisch nach Änderungen (höchstens alle ${s.settings.backupIntervalMin} min); die erste Sicherung jedes Tages bleibt ${RETENTION.daily} Tage. Bei aktivem Cloud-Sync zusätzlich als Datei im Unterordner „Sicherungen“.`, `Automatic after changes (at most every ${s.settings.backupIntervalMin} min); the first backup of each day is kept ${RETENTION.daily} days. With cloud sync also as a file in the “Sicherungen” subfolder.`),
        h('div', { class: 'row' },
          h('button', { onclick: async () => {
            await runBackup('manual', L('per Klick', 'by click'));
            toast(L('Gesichert', 'Backed up'));
            await render();
          } }, L('Jetzt sichern', 'Back up now')),
          h('button', { onclick: () => void downloadSnapshot() }, L('Kopie herunterladen', 'Download copy')),
          h('button', { class: 'ghost', onclick: () => restoreFile.click() }, L('Sicherungsdatei laden …', 'Load backup file …')), restoreFile),
        backups.length ? h('details', {}, h('summary', {}, L(`Versionsverlauf (${backups.length})`, `Version history (${backups.length})`)),
          h('table', { class: 'admin-table' }, h('tbody', {}, ...backups.slice(0, 40).map((b) => h('tr', {},
            h('td', {}, fmtDate(b.at, true)), h('td', { class: 'muted' }, b.kind, b.note ? ` · ${b.note}` : ''), h('td', { class: 'num' }, L(`${b.days} Tickets`, `${b.days} tickets`)),
            h('td', { class: 'r' }, h('button', { class: 'small ghost', onclick: async () => {
              if (!(await confirmDialog(L('Diesen Stand wiederherstellen?', 'Restore this state?'), L('Der aktuelle Stand wird vorher gesichert.', 'The current state is backed up first.'), L('Wiederherstellen', 'Restore'), true))) return;
              await restoreBackup(b.id!);
              location.reload();
            } }, L('Wiederherstellen', 'Restore')))))))) : ''),
      section(L('Verschlüsselung', 'Encryption'), '', cryptoBox),
      section(L('Darstellung', 'Appearance'), '', themeGrid(), effectsToggle(), h('label', { class: 'field inline' }, L('Sprache / Language', 'Language / Sprache'), lang)),
      s.user.role === 'admin' ? section(L('Einrichtung', 'Setup'), '', h('button', { onclick: async () => {
        const { openSetupWizard } = await import('./setupWizard');
        openSetupWizard(true);
      } }, L('✨ Einrichtungsassistent erneut öffnen', '✨ Open setup wizard again')),
        h('p', { class: 'muted small' }, L('Zum Ausprobieren: sechs Beispielpersonen und rund 30 Tickets mit Verlauf aus den letzten Wochen. Im Team-Sync würden sie mit allen geteilt.', 'To try things out: six sample people and about 30 tickets with history from recent weeks. With team sync they would be shared with everyone.')),
        h('button', { onclick: async (e: Event) => {
          const { hasDemoData, loadDemoData } = await import('../db/demo');
          if (await hasDemoData() && !(await confirmDialog(L('Beispieldaten nochmal laden?', 'Load sample data again?'), L('Sie wurden schon geladen. Es kommen weitere 30 Tickets dazu.', 'It is already loaded. Another 30 tickets will be added.'), L('Dazulegen', 'Add')))) return;
          const b = e.currentTarget as HTMLButtonElement;
          b.disabled = true;
          b.textContent = L('Wird angelegt …', 'Creating …');
          const n = await loadDemoData(s.user);
          toast(L(`${n} Beispieltickets angelegt`, `${n} sample tickets created`));
          location.hash = '#/dashboard';
        } }, L('🧪 Beispieldaten laden', '🧪 Load sample data'))) : ''),
  );
}
