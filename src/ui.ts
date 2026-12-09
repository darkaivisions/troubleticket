import { L, LOCALE } from './i18n';
import type { BackupStatus } from './io/backup';
// Kleine DOM-Helfer ohne Framework.
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value' && 'value' in el) (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export function toast(msg: string) {
  const t = document.getElementById('toast')!;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout((t as unknown as { _t: number })._t);
  (t as unknown as { _t: number })._t = window.setTimeout(() => t.classList.remove('show'), 2600);
}

/** Anzeige oben rechts: Stand der automatischen Sicherung. */
export function renderBackupStatus(s: BackupStatus) {
  const b = document.getElementById('save-status') as HTMLButtonElement;
  const time = (d: Date) =>
    d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit' });
  const set = (cls: string, text: string, title: string, onclick?: () => void) => {
    b.className = `badge save ${cls}`;
    b.textContent = text;
    b.title = title;
    b.onclick = onclick ?? (() => (location.hash = '#/einstellungen'));
  };
  if (!s.lastAt) return set('', L('Gespeichert', "Saved"), L('Alle Eingaben sind im Browser gespeichert. Die erste Sicherung folgt nach der ersten Änderung.', "All entries are saved in the browser. The first backup follows after the first change."));
  return set('ok', L(`Gesichert ${time(s.lastAt)}`, `Backed up ${time(s.lastAt)}`), L(`Eingaben werden sofort gespeichert. Letzte Sicherung: ${s.lastAt.toLocaleString('de-DE')}${s.pending ? ' – neue Änderungen werden in Kürze gesichert' : ''}`, `Entries are saved instantly. Last backup: ${s.lastAt.toLocaleString(LOCALE)}${s.pending ? ' – new changes will be backed up shortly' : ''}`));
}

/** Kurzes Aufleuchten als Rückmeldung „gespeichert“. */
export function flash(el: Element) {
  el.classList.remove('fx-flash');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('fx-flash');
  setTimeout(() => el.classList.remove('fx-flash'), 1000);
}

const CLOUD_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 0 0 4.3 12.6 3.5 3.5 0 0 0 6.5 19Z"/></svg>';

export function renderSyncStatus(s: import('./io/sync').SyncStatus) {
  const b = document.getElementById('sync-status') as HTMLButtonElement | null;
  if (!b) return;
  b.hidden = s.state === 'off';
  if (b.hidden) return;
  const time = (d: Date) => d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  const set = (cls: string, text: string, title: string, onclick?: () => void) => {
    b.className = `badge sync ${cls}`;
    b.innerHTML = CLOUD_SVG;
    b.append(document.createTextNode(text));
    b.title = title;
    b.onclick = onclick ?? (() => (location.hash = '#/einstellungen/cloud'));
  };
  if (s.state === 'needs-permission')
    return set('warn', L('Cloud-Sync freigeben', "Allow cloud sync"), L(`Nach einem Browser-Neustart muss der Zugriff auf den Cloud-Ordner „${s.folderName}“ einmal bestätigt werden`, `After a browser restart, access to the cloud folder “${s.folderName}” has to be confirmed once`), async () => {
      const { grantSync } = await import('./io/sync');
      if (await grantSync()) toast(L('Cloud-Sync wieder aktiv', "Cloud sync active again"));
    });
  if (s.state === 'needs-password')
    return set('warn', L('Cloud-Passwort eingeben', "Enter cloud password"), L('Die Cloud-Datei wurde auf einem anderen Gerät mit einem Passwort verschlüsselt', "The cloud file was encrypted with a password on another device"), async () => {
      if (!s.envelope) return;
      const { askPasswordFor } = await import('./io/secureExport');
      const { syncNow } = await import('./io/sync');
      if (await askPasswordFor(s.envelope, L('Passwort der Cloud-Datei', "Password of the cloud file"), true)) {
        toast(L('Passwort übernommen – gilt jetzt auch für Exporte auf diesem Gerät', "Password adopted – now also applies to exports on this device"));
        await syncNow();
      }
    });
  if (s.state === 'syncing') return set('busy', L('Synchronisiere …', "Syncing …"), L(`Abgleich mit „${s.folderName}“ läuft`, `Syncing with “${s.folderName}”`));
  if (s.state === 'error') return set('err', L('Sync-Fehler', "Sync error"), s.error ?? '');
  if (s.state === 'confirm') return set('warn', L('Sync: Bestätigung nötig', "Sync: confirmation needed"), L(`Die Cloud-Datei würde ${s.last?.blocked?.deletes} Einträge löschen – bitte in den Einstellungen bestätigen`, `The cloud file would delete ${s.last?.blocked?.deletes} entries – please confirm in the settings`));
  return set('ok', s.lastAt ? L(`Sync ${time(s.lastAt)}`, `Sync ${time(s.lastAt)}`) : L('Cloud-Sync', "Cloud sync"), L(`Mit „${s.folderName}“ synchronisiert${s.lastAt ? ` um ${s.lastAt.toLocaleTimeString('de-DE')}` : ''}. Änderungen werden automatisch abgeglichen.`, `Synced with “${s.folderName}”${s.lastAt ? ` at ${s.lastAt.toLocaleTimeString(LOCALE)}` : ''}. Changes are synced automatically.`));
}

/** Apple-Gerät (Mac, iPhone, iPad) – für Tastenbeschriftungen ⌘/⌥ */
export const isApple = () => /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
/** Beschriftung eines Kürzels passend zum System, z. B. „⌥M“ am Mac, „Alt+M“ sonst. */
export const keyLabel = (mod: 'alt' | 'ctrl', key: string) => (isApple() ? (mod === 'alt' ? '⌥' : '⌘') + key : (mod === 'alt' ? L('Alt+', "Alt+") : L('Strg+', "Ctrl+")) + key);
