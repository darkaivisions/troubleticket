import { L } from '../i18n';
// Verschlüsselung für alles, was die App verlässt (Exporte, Sicherungsdateien, Cloud-Datei).
// AES-256-GCM, Schlüssel per PBKDF2-SHA-256 (600 000 Runden) aus dem Passwort – nur Web Crypto, keine Fremdbibliothek.
// Das Passwort wird nie gespeichert. Im Browser liegt nur der daraus abgeleitete, nicht exportierbare Schlüssel
// (CryptoKey), damit Exporte ohne erneute Eingabe verschlüsselt werden können.
import { db, type AppDB } from '../db/schema';

export const KDF_ITER = 600_000;
export const ENC_EXT = '.enc';

export interface Envelope {
  app: 'troubleticket';
  kind: 'encrypted';
  v: 1;
  alg: 'AES-256-GCM';
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string; // base64
  iv: string; // base64
  /** ursprünglicher Dateiname und Typ (zum Entschlüsseln) */
  name?: string;
  mime?: string;
  data: string; // base64
}

export class WrongPasswordError extends Error {
  constructor() {
    super(L('Falsches Passwort – die Datei konnte nicht entschlüsselt werden.', "Wrong password – the file could not be decrypted."));
  }
}
/** Datei ist mit einem Passwort verschlüsselt, das auf diesem Gerät nicht hinterlegt ist. */
export class NeedPasswordError extends Error {
  constructor(public envelope: Envelope) {
    super(L('Für diese verschlüsselte Datei wird das Passwort benötigt.', "This encrypted file needs its password."));
  }
}

const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export const randomBytes = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export async function deriveKey(password: string, salt: Uint8Array<ArrayBufferLike>, iter = KDF_ITER): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBytes(key: CryptoKey, salt: Uint8Array, iter: number, data: Uint8Array | string, meta: { name?: string; mime?: string } = {}): Promise<string> {
  const iv = randomBytes(12);
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, bytes as BufferSource));
  const env: Envelope = { app: 'troubleticket', kind: 'encrypted', v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter, salt: toB64(salt), iv: toB64(iv), ...meta, data: toB64(ct) };
  return JSON.stringify(env);
}

/** Erkennt eine verschlüsselte Datei (gibt den Umschlag zurück) – sonst null. */
export function parseEnvelope(text: string): Envelope | null {
  const t = text.trimStart();
  if (!t.startsWith('{') || !t.includes('"kind":"encrypted"')) return null;
  try {
    const e = JSON.parse(t) as Envelope;
    return e?.app === 'troubleticket' && e.kind === 'encrypted' && e.v === 1 ? e : null;
  } catch {
    return null;
  }
}

export async function decryptWithKey(env: Envelope, key: CryptoKey): Promise<Uint8Array> {
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(env.iv) as BufferSource }, key, fromB64(env.data) as BufferSource));
  } catch {
    throw new WrongPasswordError();
  }
}
export async function decryptWithPassword(env: Envelope, password: string): Promise<Uint8Array> {
  return decryptWithKey(env, await deriveKey(password, fromB64(env.salt), env.iter));
}
export const bytesToText = (b: Uint8Array) => dec.decode(b);

// ---------------------------------------------------------------------------
// Tresor: hinterlegter Schlüssel dieses Geräts

export interface Vault {
  key: 'vault';
  salt: string;
  iter: number;
  cryptoKey: CryptoKey;
  /** verschlüsseltes Prüfwort, um ein eingegebenes Passwort zu bestätigen */
  check: string;
  createdAt: string;
}

let cache: Vault | null | undefined;
export async function getVault(d: AppDB = db): Promise<Vault | null> {
  if (d === db && cache !== undefined) return cache;
  const v = ((await d.secrets.get('vault')) as Vault | undefined) ?? null;
  if (d === db) cache = v;
  return v;
}

/** Neues Passwort festlegen (neues Salz → neuer Schlüssel). */
export async function setPassword(password: string, d: AppDB = db, salt: Uint8Array = randomBytes(16)): Promise<Vault> {
  if (password.length < 8) throw new Error(L('Das Passwort muss mindestens 8 Zeichen lang sein.', "The password must be at least 8 characters long."));
  const key = await deriveKey(password, salt);
  const v: Vault = { key: 'vault', salt: toB64(salt), iter: KDF_ITER, cryptoKey: key, check: await encryptBytes(key, salt, KDF_ITER, 'troubleticket-ok'), createdAt: new Date().toISOString() };
  await d.secrets.put(v as unknown as { key: string } & Record<string, unknown>);
  if (d === db) cache = v;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('vaultchange'));
  return v;
}

export async function verifyPassword(password: string, d: AppDB = db): Promise<boolean> {
  const v = await getVault(d);
  if (!v) return false;
  try {
    return bytesToText(await decryptWithPassword(parseEnvelope(v.check)!, password)) === 'troubleticket-ok';
  } catch {
    return false;
  }
}

/** Passwort einer fremden Datei (z. B. Cloud-Datei vom anderen PC) übernehmen – prüft es vorher. */
export async function adoptPassword(env: Envelope, password: string, d: AppDB = db): Promise<void> {
  await decryptWithPassword(env, password); // wirft bei falschem Passwort
  await setPassword(password, d, fromB64(env.salt));
}

export async function removePassword(d: AppDB = db): Promise<void> {
  await d.secrets.delete('vault');
  if (d === db) cache = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('vaultchange'));
}

/** Mit dem Schlüssel dieses Geräts verschlüsseln (Tresor muss existieren). */
export async function encryptWithVault(v: Vault, data: Uint8Array | string, meta: { name?: string; mime?: string } = {}): Promise<string> {
  return encryptBytes(v.cryptoKey, fromB64(v.salt), v.iter, data, meta);
}

/** Entschlüsselt mit dem Geräteschlüssel, falls die Datei mit demselben Passwort/Salz verschlüsselt wurde. */
export async function decryptWithVault(env: Envelope, d: AppDB = db): Promise<Uint8Array> {
  const v = await getVault(d);
  if (!v || v.salt !== env.salt || v.iter !== env.iter) throw new NeedPasswordError(env);
  return decryptWithKey(env, v.cryptoKey);
}
