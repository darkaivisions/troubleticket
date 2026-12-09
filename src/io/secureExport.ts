import { L } from '../i18n';
// Einheitlicher Weg für Exporte und das Öffnen von Dateien – mit Verschlüsselung.
import { h, toast } from '../ui';
import {
  adoptPassword, bytesToText, decryptWithPassword, decryptWithVault, ENC_EXT, encryptWithVault, getVault,
  NeedPasswordError, parseEnvelope, setPassword, WrongPasswordError, type Envelope,
} from './crypto';

export function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.rel = 'noopener';
  // Safari braucht den Link im Dokument und Zeit, bevor die Adresse freigegeben wird
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 60_000);
}

/** Kleiner modaler Dialog im Stil des Projekt-Assistenten. */
export function modal(build: (close: (v?: unknown) => void) => (Node | string)[]): Promise<unknown> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'wizard pw-dialog' }) as HTMLDialogElement;
    const close = (v?: unknown) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(undefined);
    });
    dlg.append(...build(close));
    document.body.append(dlg);
    dlg.showModal();
    (dlg.querySelector('input') as HTMLInputElement | null)?.focus();
  });
}

/** Passwort-Felder mit Stärke-Anzeige; liefert die Elemente und eine Prüffunktion. */
export function passwordFields(withRepeat = true) {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', placeholder: L('mindestens 8 Zeichen', "at least 8 characters") }) as HTMLInputElement;
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: L('Passwort wiederholen', "Repeat password") }) as HTMLInputElement;
  const meter = h('div', { class: 'pw-meter' }, h('i'));
  const hint = h('div', { class: 'muted pw-hint' });
  const rate = () => {
    const v = pw.value;
    let score = 0;
    if (v.length >= 8) score++;
    if (v.length >= 12) score++;
    if (/[a-z]/.test(v) && /[A-Z]/.test(v)) score++;
    if (/\d/.test(v)) score++;
    if (/[^A-Za-z0-9]/.test(v) || v.length >= 16) score++;
    const labels = ['zu kurz', 'schwach', 'mittel', 'gut', 'stark', 'sehr stark'];
    meter.dataset.s = String(v.length < 8 ? 0 : score);
    hint.textContent = v ? L(`Stärke: ${labels[v.length < 8 ? 0 : score]}`, `Strength: ${labels[v.length < 8 ? 0 : score]}`) : L('Tipp: ein Satz aus mehreren Wörtern ist sicher und gut zu merken.', "Tip: a sentence of several words is secure and easy to remember.");
  };
  pw.addEventListener('input', rate);
  rate();
  const ack = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const warning = h('div', { class: 'danger-box', role: 'alert' },
    h('strong', {}, L('⚠ Achtung: Dieses Passwort kann niemand wiederherstellen.', "⚠ Warning: nobody can recover this password.")),
    h('ul', {},
      h('li', {}, L('Es wird nirgends gespeichert – nicht in der App, nicht in der Cloud, nicht beim Entwickler.', "It is not stored anywhere – not in the app, not in the cloud, not by the developer.")),
      h('li', {}, L('Vergisst du es, sind ALLE verschlüsselten Exporte, Sicherungsdateien und die Cloud-Datei für immer unlesbar.', "If you forget it, ALL encrypted exports, backup files and the cloud file become unreadable forever.")),
      h('li', {}, L('Andere PCs können dann nicht mehr synchronisieren.', "Other PCs will then no longer be able to sync."))),
    h('label', { class: 'danger-ack' }, ack, h('span', {}, L('Ich habe das Passwort sicher notiert (z. B. im Passwort-Manager) und verstanden, dass es nicht wiederhergestellt werden kann.', "I have stored the password safely (e.g. in a password manager) and understand that it cannot be recovered."))));
  const check = (): string | null => {
    if (pw.value.length < 8) return L('Das Passwort muss mindestens 8 Zeichen lang sein.', "The password must be at least 8 characters long.");
    if (withRepeat && pw.value !== pw2.value) return L('Die beiden Passwörter stimmen nicht überein.', "The two passwords do not match.");
    if (!ack.checked) {
      warning.classList.remove('shake');
      void warning.offsetWidth;
      warning.classList.add('shake');
      return L('Bitte bestätige den Warnhinweis: Das Passwort ist nicht wiederherstellbar.', "Please confirm the warning: the password cannot be recovered.");
    }
    return null;
  };
  return { pw, pw2, meter, hint, ack, check, nodes: [h('label', { class: 'field' }, L('Passwort', "Password"), pw), meter, hint, withRepeat ? h('label', { class: 'field' }, L('Wiederholen', "Repeat"), pw2) : '', warning] };
}

/** Fragt nach einem Passwort (für eine bestimmte Datei) – wiederholt bei falscher Eingabe. */
export async function askPasswordFor(env: Envelope, title: string, adopt = false): Promise<Uint8Array | null> {
  const res = await modal((close) => {
    const pw = h('input', { type: 'password', autocomplete: 'current-password' }) as HTMLInputElement;
    const err = h('p', { class: 'warn', style: 'min-height:1.2em;margin:4px 0 0' });
    const ok = async () => {
      btn.disabled = true;
      btn.textContent = L('Prüfe …', "Checking …");
      try {
        const bytes = adopt ? (await adoptPassword(env, pw.value), await decryptWithVault(env)) : await decryptWithPassword(env, pw.value);
        close(bytes);
      } catch (e) {
        err.textContent = e instanceof WrongPasswordError ? L('Falsches Passwort. Bitte erneut versuchen.', "Wrong password. Please try again.") : (e as Error).message;
        btn.disabled = false;
        btn.textContent = L('Entschlüsseln', "Decrypt");
        pw.select();
      }
    };
    pw.addEventListener('keydown', (e) => e.key === 'Enter' && void ok());
    const btn = h('button', { class: 'primary', onclick: ok }, L('Entschlüsseln', "Decrypt")) as HTMLButtonElement;
    return [
      h('div', { class: 'wiz-steps' }, L('🔒 Verschlüsselt', "🔒 Encrypted")),
      h('h2', {}, title),
      h('p', { class: 'muted' }, env.name ? L(`Datei: ${env.name}`, `File: ${env.name}`) : L('Bitte das Passwort eingeben, mit dem die Datei verschlüsselt wurde.', "Please enter the password the file was encrypted with.")),
      h('label', { class: 'field' }, L('Passwort', "Password"), pw),
      err,
      h('div', { class: 'wiz-actions' }, h('button', { class: 'ghost', onclick: () => close(null) }, L('Abbrechen', "Cancel")), btn),
    ];
  });
  return (res as Uint8Array | null) ?? null;
}

/**
 * Datei exportieren. Mit hinterlegtem Passwort immer verschlüsselt (Dateiname + ".enc").
 * Ohne Passwort wird einmal gefragt: Passwort festlegen oder diesmal unverschlüsselt.
 */
export async function exportFile(data: Uint8Array | string, name: string, mime: string): Promise<void> {
  let vault = await getVault();
  if (!vault) {
    const choice = await modal((close) => {
      const f = passwordFields();
      const err = h('p', { class: 'warn', style: 'min-height:1.2em;margin:4px 0 0' });
      const ok = async () => {
        const problem = f.check();
        if (problem) return void (err.textContent = problem);
        btn.disabled = true;
        btn.textContent = L('Verschlüssele …', "Encrypting …");
        await setPassword(f.pw.value);
        close('set');
      };
      f.pw2.addEventListener('keydown', (e) => e.key === 'Enter' && void ok());
      const btn = h('button', { class: 'primary', onclick: ok }, L('Festlegen & verschlüsselt exportieren', "Set & export encrypted")) as HTMLButtonElement;
      return [
        h('div', { class: 'wiz-steps' }, L('🔒 Export verschlüsseln', "🔒 Encrypt export")),
        h('h2', {}, L('Passwort für Exporte festlegen', "Set a password for exports")),
        h('p', { class: 'muted' }, L('Exporte enthalten die Tickets des Teams. Mit einem Passwort sind sie verschlüsselt (AES-256) und ohne das Passwort nicht lesbar. Das Passwort gilt künftig für alle Exporte, Sicherungsdateien und die Cloud-Datei.', "Exports contain your team's tickets. With a password they are encrypted (AES-256) and unreadable without it. The password will apply to all exports, backup files and the cloud file.")),
        ...f.nodes,
        err,
        h('div', { class: 'wiz-actions' },
          h('button', { class: 'ghost', onclick: () => close('plain') }, L('Diesmal unverschlüsselt', "Unencrypted this time")),
          btn),
      ];
    });
    if (!choice) return;
    if (choice === 'plain') {
      download(name, new Blob([data as BlobPart], { type: mime }));
      toast(L('Unverschlüsselt exportiert', "Exported unencrypted"));
      return;
    }
    vault = await getVault();
  }
  const text = await encryptWithVault(vault!, data, { name, mime });
  download(name + ENC_EXT, new Blob([text], { type: 'application/octet-stream' }));
  toast(L(`Verschlüsselt exportiert: ${name}${ENC_EXT}`, `Exported encrypted: ${name}${ENC_EXT}`));
}

/** Datei öffnen – verschlüsselte Dateien werden (mit Geräteschlüssel oder nach Passwortabfrage) entschlüsselt. */
export async function readMaybeEncrypted(file: File): Promise<{ bytes: Uint8Array; name: string } | null> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder().decode(raw.subarray(0, 200));
  if (!head.trimStart().startsWith('{') || !head.includes('encrypted')) return { bytes: raw, name: file.name };
  const env = parseEnvelope(new TextDecoder().decode(raw));
  if (!env) return { bytes: raw, name: file.name };
  const name = env.name ?? file.name.replace(/\.enc$/i, '');
  try {
    return { bytes: await decryptWithVault(env), name };
  } catch (e) {
    if (!(e instanceof NeedPasswordError)) throw e;
  }
  const bytes = await askPasswordFor(env, L('Passwort eingeben', "Enter password"));
  return bytes ? { bytes, name } : null;
}

/** Verschlüsselte Datei entschlüsseln und im Originalformat speichern (z. B. um eine CSV in Excel zu öffnen). */
export async function decryptToDownload(file: File): Promise<void> {
  const res = await readMaybeEncrypted(file);
  if (!res) return;
  if (res.name === file.name) return toast(L('Diese Datei ist nicht verschlüsselt.', "This file is not encrypted."));
  const env = parseEnvelope(bytesToText(new Uint8Array(await file.arrayBuffer())));
  download(res.name, new Blob([res.bytes as BlobPart], { type: env?.mime ?? 'application/octet-stream' }));
  toast(L(`Entschlüsselt gespeichert: ${res.name}`, `Saved decrypted: ${res.name}`));
}
