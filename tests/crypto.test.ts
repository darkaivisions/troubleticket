import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { AppDB } from '../src/db/schema';
import {
  adoptPassword, bytesToText, decryptWithPassword, decryptWithVault, deriveKey, encryptBytes, encryptWithVault,
  getVault, NeedPasswordError, parseEnvelope, randomBytes, setPassword, verifyPassword, WrongPasswordError,
} from '../src/io/crypto';
import { SYNC_FILE, syncOnce, type SyncCodec, type SyncStore } from '../src/io/sync';

const fast = 1000; // weniger Runden im Test

describe('Verschlüsselung', () => {
  it('verschlüsselt und entschlüsselt (Text und Binärdaten)', async () => {
    const salt = randomBytes(16);
    const key = await deriveKey('Sommer 2026 Kaffee!', salt, fast);
    const text = await encryptBytes(key, salt, fast, 'Hallo Tickets ✓', { name: 'a.json', mime: 'application/json' });
    const env = parseEnvelope(text)!;
    expect(env).toMatchObject({ kind: 'encrypted', alg: 'AES-256-GCM', name: 'a.json' });
    expect(text).not.toContain('Hallo');
    expect(bytesToText(await decryptWithPassword(env, 'Sommer 2026 Kaffee!'))).toBe('Hallo Tickets ✓');
    const bin = new Uint8Array(200_000).map((_, i) => (i * 31 + 7) % 256); // z. B. eine Excel-Datei, > Chunkgröße
    const env2 = parseEnvelope(await encryptBytes(key, salt, fast, bin))!;
    expect(await decryptWithPassword(env2, 'Sommer 2026 Kaffee!')).toEqual(bin);
  });

  it('falsches Passwort und manipulierte Datei werden erkannt; gleiche Daten ergeben verschiedene Dateien', async () => {
    const salt = randomBytes(16);
    const key = await deriveKey('richtig-richtig', salt, fast);
    const a = await encryptBytes(key, salt, fast, 'geheim');
    const b = await encryptBytes(key, salt, fast, 'geheim');
    expect(a).not.toBe(b); // zufälliger IV
    const env = parseEnvelope(a)!;
    await expect(decryptWithPassword(env, 'falsch-falsch')).rejects.toBeInstanceOf(WrongPasswordError);
    const tampered = { ...env, data: env.data.slice(0, -4) + (env.data.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
    await expect(decryptWithPassword(tampered, 'richtig-richtig')).rejects.toBeInstanceOf(WrongPasswordError);
    expect(parseEnvelope('{"app":"troubleticket","tables":{}}')).toBeNull();
  });

  it('Tresor: Passwort festlegen, prüfen, fremde Datei braucht Passwort, Übernahme', async () => {
    const pc = new AppDB('crypto-pc');
    const laptop = new AppDB('crypto-laptop');
    await expect(setPassword('kurz', pc)).rejects.toThrow(/8 Zeichen/);
    const v = await setPassword('Mein langes Passwort', pc);
    expect(await verifyPassword('Mein langes Passwort', pc)).toBe(true);
    expect(await verifyPassword('anderes Passwort', pc)).toBe(false);
    const env = parseEnvelope(await encryptWithVault(v, 'Daten vom PC'))!;
    expect(bytesToText(await decryptWithVault(env, pc))).toBe('Daten vom PC');
    await expect(decryptWithVault(env, laptop)).rejects.toBeInstanceOf(NeedPasswordError);
    await expect(adoptPassword(env, 'falsches Passwort', laptop)).rejects.toBeInstanceOf(WrongPasswordError);
    await adoptPassword(env, 'Mein langes Passwort', laptop);
    expect(bytesToText(await decryptWithVault(env, laptop))).toBe('Daten vom PC');
    expect((await getVault(laptop))!.salt).toBe(v.salt);
  }, 30_000);

  it('Cloud-Sync mit verschlüsselter Datei: Anbieter sieht nur Chiffretext', async () => {
    const files = new Map<string, { text: string; modified: number }>();
    const store: SyncStore = {
      read: async () => files.get(SYNC_FILE) ?? null,
      write: async (text) => void files.set(SYNC_FILE, { text, modified: Date.now() }),
      copies: async () => [],
      remove: async () => {},
    };
    const codecFor = (d: AppDB): SyncCodec => ({
      decode: async (t) => (parseEnvelope(t) ? bytesToText(await decryptWithVault(parseEnvelope(t)!, d)) : t),
      encode: async (t) => {
        const v = await getVault(d);
        return v ? encryptWithVault(v, t) : t;
      },
      needsRewrite: async (t) => !!(await getVault(d)) !== !!parseEnvelope(t),
    });
    const a = new AppDB('crypto-sync-a');
    const b = new AppDB('crypto-sync-b');
    await a.tickets.put({ uid: 'x1', key: 'A-1', typeUid: 't', title: 'Kundentermin Geheim GmbH', description: '', statusId: 'neu', priority: 3, reporterUid: 'u', tags: [], fields: {}, createdAt: '2026-12-01', createdBy: 'u', lastActivityAt: '2026-12-01' });
    await syncOnce(store, a, { device: 'A', backup: false, codec: codecFor(a) }); // noch Klartext
    expect(files.get(SYNC_FILE)!.text).toContain('Geheim GmbH');
    await setPassword('Cloud Passwort 123', a);
    const r = await syncOnce(store, a, { device: 'A', backup: false, codec: codecFor(a) });
    expect(r.pushed).toBe(true); // neu verschlüsselt geschrieben
    expect(files.get(SYNC_FILE)!.text).not.toContain('Geheim');
    await expect(syncOnce(store, b, { device: 'B', backup: false, codec: codecFor(b) })).rejects.toBeInstanceOf(NeedPasswordError);
    await adoptPassword(parseEnvelope(files.get(SYNC_FILE)!.text)!, 'Cloud Passwort 123', b);
    await syncOnce(store, b, { device: 'B', backup: false, codec: codecFor(b) });
    expect((await b.tickets.get('x1'))?.title).toBe('Kundentermin Geheim GmbH');
  }, 30_000);
});
