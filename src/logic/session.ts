// Angemeldeter Benutzer auf diesem Gerät (pro Gerät gemerkt) und optionale PIN.
// Die PIN ist eine Ordnung im Team (wer arbeitet gerade an diesem Gerät), keine Zugriffssicherheit.
import { db, newUid, type AppDB, type Role, type User } from '../db/schema';
import { fromB64, randomBytes, toB64 } from '../io/crypto';

const KEY = 'tt-user';
let current: User | null = null;
const listeners = new Set<(u: User | null) => void>();

export const me = () => current;

export function storedUserUid(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Beim Start: gemerkten Benutzer laden (falls noch aktiv). */
export async function restoreSession(d: AppDB = db): Promise<User | null> {
  const uid = storedUserUid();
  const u = uid ? await d.users.get(uid) : undefined;
  current = u && u.active ? u : null;
  return current;
}

export function setSession(u: User | null): void {
  current = u;
  try {
    if (u) localStorage.setItem(KEY, u.uid);
    else localStorage.removeItem(KEY);
  } catch {
    /* egal */
  }
  listeners.forEach((l) => l(u));
}

export function onSession(fn: (u: User | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Nach einem Sync: Rolle/Name des angemeldeten Benutzers können sich geändert haben. */
export async function refreshSession(d: AppDB = db): Promise<void> {
  if (!current) return;
  const u = await d.users.get(current.uid);
  if (!u || !u.active) return setSession(null);
  if (JSON.stringify(u) !== JSON.stringify(current)) setSession(u);
}

const PIN_ITER = 100_000;
async function pinHash(pin: string, salt: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: PIN_ITER }, base, 256);
  return toB64(new Uint8Array(bits));
}
export async function makePin(pin: string): Promise<User['pin']> {
  const salt = randomBytes(16);
  return { salt: toB64(salt), hash: await pinHash(pin, salt) };
}
export async function checkPin(u: User, pin: string): Promise<boolean> {
  if (!u.pin) return true;
  return (await pinHash(pin, fromB64(u.pin.salt))) === u.pin.hash;
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const raw = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] ?? '?').slice(0, 2);
  return raw.toUpperCase();
}

export async function createUser(p: { name: string; role: Role; email?: string; groups?: string[]; pin?: string }, d: AppDB = db): Promise<User> {
  const taken = new Set((await d.users.toArray()).map((u) => u.initials));
  let initials = initialsOf(p.name);
  for (let i = 2; taken.has(initials); i++) initials = initialsOf(p.name) + i;
  const u: User = {
    uid: newUid(),
    name: p.name.trim(),
    initials,
    role: p.role,
    groups: p.groups ?? [],
    active: true,
    createdAt: new Date().toISOString(),
    ...(p.email ? { email: p.email } : {}),
    ...(p.pin ? { pin: await makePin(p.pin) } : {}),
  };
  await d.users.put(u);
  return u;
}
