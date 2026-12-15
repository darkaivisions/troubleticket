import { L } from '../i18n';
// Cloud-Sync über einen Ordner, den das Programm des Cloud-Anbieters (OneDrive, Dropbox, Google Drive,
// Nextcloud, iCloud …) ohnehin synchronisiert. Die App legt dort EINE Datei ab und führt Änderungen
// mehrerer Geräte Datensatz für Datensatz zusammen – nichts wird blind überschrieben.
//
// Zusammenführen (Drei-Wege-Abgleich je Datensatz):
//   Basis  = Stand, auf den sich dieses Gerät und die Cloud-Datei beim letzten Sync geeinigt haben
//   Lokal  = aktueller Stand im Browser
//   Cloud  = aktueller Inhalt der Sync-Datei
//   - nur eine Seite hat geändert  → diese Änderung gilt (auch Löschungen)
//   - beide haben gleich geändert  → nichts zu tun
//   - beide haben verschieden geändert → Tickets und Benutzer werden Feld für Feld zusammengeführt;
//     bei demselben Feld (und bei allen anderen Datensätzen) gilt die neuere Änderung; Ändern schlägt Löschen
// Schutz: vor jeder Übernahme aus der Cloud wird eine Sicherung angelegt; würde der Sync viele
// Einträge löschen, wird erst nachgefragt; eine unlesbare Cloud-Datei wird nie überschrieben.
import Dexie from 'dexie';
import { db, stamping, SYNCED_TABLES, type AppDB, type Settings, type SyncedTable } from '../db/schema';
import { backupFileName, createBackup, latestBackup, setBackupMirror, SYNC_TABLE_RE } from './backup';
import type { BackupRow } from '../db/schema';
import { ENC_EXT } from './crypto';
import { bytesToText, decryptWithVault, encryptWithVault, getVault, NeedPasswordError, parseEnvelope, type Envelope } from './crypto';

export const SYNC_FILE = 'troubleticket-sync.json';
/** Konfliktkopien der Cloud-Programme, z. B. "troubleticket-sync (Konfliktkopie).json" oder "troubleticket-sync-LAPTOP.json" */
export const isConflictCopy = (name: string) => name !== SYNC_FILE && /^troubleticket-sync[^/]*\.json$/i.test(name);

// ---------------------------------------------------------------------------
// Datensätze (geräteunabhängig: keine lokalen numerischen IDs)

export type Rec = Record<string, unknown> & { updatedAt?: number };
export type Records = Record<string, Rec>;

export interface SyncFile {
  app: 'troubleticket';
  kind: 'sync';
  version: 1;
  savedAt: string;
  device: string;
  /** Gerät → letzter Sync (Anzeige) */
  devices?: Record<string, string>;
  records: Records;
}

/** Vergleichbare Darstellung ohne Zeitstempel (sortierte Schlüssel). */
export function canon(r: Rec | undefined): string {
  if (!r) return '∅';
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(v as object).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (k === 'updatedAt' || x === undefined || x === null || x === '') continue;
        o[k] = norm(x);
      }
      return o;
    }
    return v;
  };
  return JSON.stringify(norm(r));
}
const same = (a: Rec | undefined, b: Rec | undefined) => canon(a) === canon(b);

export interface MergeResult {
  merged: Records;
  conflicts: number;
}

const sameValue = (a: unknown, b: unknown) => canon({ v: a }) === canon({ v: b });

/** Felder, die nur zusammen einen gültigen Stand ergeben (Status gehört zum Workflow des Typs, SLA-Uhr zum Status). */
const STATUS_FIELDS = ['typeUid', 'statusId', 'resolvedAt', 'slaPausedMs', 'slaPausedSince'];
const isPlain = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
/** Workflows, Regeln usw. sind in sich verzahnt und bleiben deshalb ganze Datensätze. */
const mergesByField = (key: string) => key.startsWith('T:') || key.startsWith('U:');

/** Beide Seiten haben denselben Datensatz geändert: je Feld gilt die Seite, die es geändert hat, sonst die neuere. */
function mergeFields(b: Rec, l: Rec, r: Rec, ticket: boolean): { out: Rec; conflict: boolean } {
  const remoteNewer = (r.updatedAt ?? 0) > (l.updatedAt ?? 0);
  const newer = remoteNewer ? r : l;
  const out: Rec = {};
  let conflict = false;
  const put = (target: Rec, k: string, v: unknown) => {
    if (v !== undefined) target[k] = v;
  };
  const pick = (bo: Rec, lo: Rec, ro: Rec, keys: string[]): Rec => {
    const unchanged = (o: Rec) => keys.every((k) => sameValue(o[k], bo[k]));
    if (unchanged(ro)) return lo;
    if (unchanged(lo)) return ro;
    if (!keys.every((k) => sameValue(lo[k], ro[k]))) conflict = true;
    return remoteNewer ? ro : lo;
  };
  const groups = ticket ? [STATUS_FIELDS] : [];
  const special = new Set(['updatedAt', ...(ticket ? [...STATUS_FIELDS, 'tags', 'fields', 'lastActivityAt', 'firstResponseAt', 'deleted'] : [])]);
  for (const k of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) if (!special.has(k)) groups.push([k]);
  for (const keys of groups) {
    const side = pick(b, l, r, keys);
    for (const k of keys) put(out, k, side[k]);
  }
  if (ticket) {
    // Schlagwörter: Ergänzungen beider Seiten behalten, Entferntes bleibt entfernt
    const list = (o: Rec) => (Array.isArray(o.tags) ? (o.tags as string[]) : []);
    const [bt, lt, rt] = [list(b), list(l), list(r)];
    out.tags = [...new Set([...lt, ...rt])].filter((x) => (lt.includes(x) && rt.includes(x)) || !bt.includes(x));
    // Eigene Felder einzeln
    const [bf, lf, rf] = [b, l, r].map((o) => (isPlain(o.fields) ? o.fields : {}));
    const fields: Rec = {};
    for (const k of new Set([...Object.keys(bf), ...Object.keys(lf), ...Object.keys(rf)])) put(fields, k, pick(bf, lf, rf, [k])[k]);
    out.fields = fields;
    const times = (k: string) => [l[k], r[k]].filter((x): x is string => typeof x === 'string').sort();
    put(out, 'lastActivityAt', times('lastActivityAt').at(-1));
    put(out, 'firstResponseAt', times('firstResponseAt')[0]);
    // Wie bisher: eine spätere Bearbeitung holt ein gelöschtes Ticket zurück und umgekehrt
    put(out, 'deleted', newer.deleted);
  }
  out.updatedAt = Math.max(l.updatedAt ?? 0, r.updatedAt ?? 0);
  return { out, conflict };
}

/** Drei-Wege-Abgleich je Schlüssel. */
export function merge3(base: Records, local: Records, remote: Records): MergeResult {
  const merged: Records = {};
  let conflicts = 0;
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  for (const k of keys) {
    const b = base[k];
    const l = local[k];
    const r = remote[k];
    let out: Rec | undefined;
    if (same(l, r)) out = l ?? r;
    else if (same(l, b)) out = r; // nur Cloud hat geändert
    else if (same(r, b)) out = l; // nur lokal geändert
    else if (b && l && r && mergesByField(k)) {
      const m = mergeFields(b, l, r, k.startsWith('T:'));
      if (m.conflict) conflicts++;
      out = m.out;
    } else {
      conflicts++;
      if (!l) out = r; // Ändern schlägt Löschen
      else if (!r) out = l;
      else out = (r.updatedAt ?? 0) > (l.updatedAt ?? 0) ? r : l;
    }
    if (out) merged[k] = out;
  }
  return { merged, conflicts };
}

/** Konfliktkopien der Cloud-Programme einmischen: Vereinigung, bei gleichem Schlüssel gewinnt die neuere Änderung. */
export function absorbCopies(main: Records, copies: Records[]): Records {
  const out = { ...main };
  for (const c of copies) {
    for (const [k, r] of Object.entries(c)) {
      const m = out[k];
      if (!m || (!same(m, r) && (r.updatedAt ?? 0) > (m.updatedAt ?? 0))) out[k] = r;
    }
  }
  return out;
}

export function parseSyncFile(text: string): SyncFile {
  let f: SyncFile;
  try {
    f = JSON.parse(text);
  } catch {
    throw new Error(L('Die Sync-Datei in der Cloud ist beschädigt (kein gültiges JSON). Sie wird nicht überschrieben.', "The sync file in the cloud is damaged (not valid JSON). It will not be overwritten."));
  }
  if (f?.app !== 'troubleticket' || f.kind !== 'sync' || typeof f.records !== 'object') throw new Error(L('Die Sync-Datei gehört nicht zu dieser App.', "The sync file does not belong to this app."));
  if (f.version > 1) throw new Error(L('Die Sync-Datei stammt aus einer neueren App-Version. Bitte die App aktualisieren.', "The sync file was created by a newer app version. Please update the app."));
  return f;
}

// ---------------------------------------------------------------------------
// Lokale Daten ⇄ Datensätze (Schlüssel "<Präfix>:<uid>", Präfixe aus SYNCED_TABLES)

const PREFIX_TO_TABLE = new Map<string, SyncedTable>(Object.entries(SYNCED_TABLES).map(([t, p]) => [p, t as SyncedTable]));
const tableOfKey = (k: string): SyncedTable | 'settings' | undefined => {
  const p = k.slice(0, k.indexOf(':'));
  return p === 'S' ? 'settings' : PREFIX_TO_TABLE.get(p);
};
/** Tickets und Aktivität zählen für den Löschschutz. */
const isEntryKey = (k: string) => k.startsWith('T:') || k.startsWith('EV:');

export async function collectLocal(d: AppDB): Promise<Records> {
  const recs: Records = {};
  for (const [table, prefix] of Object.entries(SYNCED_TABLES)) {
    for (const r of (await d.table(table).toArray()) as Rec[]) recs[`${prefix}:${r.uid as string}`] = r;
  }
  const s = await d.settings.get('main');
  if (s) recs['S:main'] = s as unknown as Rec;
  return recs;
}

export interface ApplyPlan {
  puts: number;
  deletes: number;
  /** Anzahl lokal vorhandener Tickets/Aktivitäten (für die Löschschutz-Prüfung) */
  localEntries: number;
  entryDeletes: number;
}

export function planApply(local: Records, merged: Records): ApplyPlan {
  let puts = 0;
  let deletes = 0;
  let entryDeletes = 0;
  for (const k of new Set([...Object.keys(local), ...Object.keys(merged)])) {
    if (same(local[k], merged[k])) continue;
    if (merged[k]) puts++;
    else {
      deletes++;
      if (isEntryKey(k)) entryDeletes++;
    }
  }
  return { puts, deletes, entryDeletes, localEntries: Object.keys(local).filter(isEntryKey).length };
}

/** Übernimmt den zusammengeführten Stand in die lokale Datenbank (nur die Unterschiede). */
export async function applyMerged(d: AppDB, local: Records, merged: Records): Promise<number> {
  const changed = [...new Set([...Object.keys(local), ...Object.keys(merged)])].filter((k) => !same(local[k], merged[k]));
  if (!changed.length) return 0;
  stamping.off = true;
  try {
    await d.transaction('rw', [...Object.keys(SYNCED_TABLES).map((t) => d.table(t)), d.settings], async () => {
      for (const k of changed) {
        const table = tableOfKey(k);
        if (!table) continue;
        const r = merged[k];
        if (table === 'settings') {
          if (r) await d.settings.put({ ...(r as unknown as Settings), id: 'main' });
          continue;
        }
        if (r) await d.table(table).put(r);
        else await d.table(table).delete(k.slice(k.indexOf(':') + 1));
      }
    });
  } finally {
    stamping.off = false;
  }
  return changed.length;
}

// ---------------------------------------------------------------------------
// Ein Sync-Durchlauf gegen einen beliebigen Speicher (Ordner im Browser, im Test: Arbeitsspeicher)

export interface SyncStore {
  read(): Promise<{ text: string; modified: number } | null>;
  write(text: string): Promise<void>;
  /** Konfliktkopien der Cloud-Programme */
  copies(): Promise<{ name: string; text: string }[]>;
  remove(name: string): Promise<void>;
}

export interface SyncResult {
  pulled: number; // lokal übernommene Änderungen
  pushed: boolean; // Cloud-Datei aktualisiert
  conflicts: number;
  copiesMerged: number;
  /** Sync angehalten, weil er viele Einträge löschen würde */
  blocked?: { deletes: number; of: number };
  remoteModified?: number;
}

const BASE_KEY = 'syncBase';

export async function loadBase(d: AppDB, key = BASE_KEY): Promise<Records> {
  const m = await d.meta.get(key);
  try {
    return m ? (JSON.parse(m.value) as Records) : {};
  } catch {
    return {};
  }
}
export const resetBase = (d: AppDB) => d.meta.delete(BASE_KEY);

/** Viele Löschungen auf einmal (z. B. leere Datei auf einem anderen Gerät) erst nach Rückfrage übernehmen. */
export const DELETE_GUARD = { min: 20, share: 0.3 };

/** Ver-/Entschlüsselung der Cloud-Datei (ohne Codec: Klartext). */
export interface SyncCodec {
  decode(text: string): Promise<string>;
  encode(text: string): Promise<string>;
  /** Muss die vorhandene Datei neu geschrieben werden (z. B. jetzt verschlüsseln oder neues Passwort)? */
  needsRewrite(text: string): Promise<boolean>;
}
const plainCodec: SyncCodec = { decode: async (t) => t, encode: async (t) => t, needsRewrite: async () => false };

export interface SyncOptions {
  device: string;
  allowMassDelete?: boolean;
  backup?: boolean;
  codec?: SyncCodec;
  /** eigener Speicherplatz für den gemeinsamen Stand (Abgleich per Datei nutzt einen eigenen) */
  baseKey?: string;
  /**
   * Gemeinsamer Stand = die gelesene Cloud-Datei statt des Ergebnisses.
   * Für den Abgleich per Datei: Ob die neue Datei wirklich zurück in die Cloud gelegt wird, weiß die App nicht –
   * die zuletzt gelesene Datei ist aber sicher ein gemeinsamer Stand, daher gehen so nie Einträge verloren.
   */
  baseFromRemote?: boolean;
}

export async function syncOnce(store: SyncStore, d: AppDB, opts: SyncOptions = { device: 'Gerät' }): Promise<SyncResult> {
  const baseKey = opts.baseKey ?? BASE_KEY;
  const codec = opts.codec ?? plainCodec;
  const file = await store.read();
  const remoteFile = file ? parseSyncFile(await codec.decode(file.text)) : null;
  const rewrite = file ? await codec.needsRewrite(file.text) : false;
  const copies: { name: string; recs: Records }[] = [];
  for (const c of await store.copies()) {
    try {
      copies.push({ name: c.name, recs: parseSyncFile(await codec.decode(c.text)).records });
    } catch {
      /* unlesbare Kopie (oder fremdes Passwort): liegen lassen */
    }
  }
  const remote = absorbCopies(remoteFile?.records ?? {}, copies.map((c) => c.recs));
  let base = await loadBase(d, baseKey);

  const local = await collectLocal(d);
  // Hat diese Datei noch nie einen gemeinsamen Stand mit uns gehabt, gilt die Vereinigung beider Seiten.
  if (!remoteFile && !copies.length) base = {};
  const { merged, conflicts } = merge3(base, local, remote);

  const plan = planApply(local, merged);
  if (!opts.allowMassDelete && plan.entryDeletes >= DELETE_GUARD.min && plan.entryDeletes > plan.localEntries * DELETE_GUARD.share) {
    return { pulled: 0, pushed: false, conflicts, copiesMerged: 0, blocked: { deletes: plan.entryDeletes, of: plan.localEntries }, remoteModified: file?.modified };
  }

  let pulled = 0;
  if (plan.puts + plan.deletes > 0) {
    if (opts.backup !== false) await createBackup('auto', L('vor Übernahme aus der Cloud', "before applying changes from the cloud"), d);
    pulled = await applyMerged(d, local, merged);
  }

  // Cloud-Datei nur schreiben, wenn sie sich ändert (oder Konfliktkopien aufgeräumt werden)
  const remoteMain = remoteFile?.records ?? {};
  const differs = Object.keys(merged).length !== Object.keys(remoteMain).length || Object.keys(merged).some((k) => !same(merged[k], remoteMain[k]));
  let pushed = false;
  if (differs || !remoteFile || copies.length || rewrite) {
    const out: SyncFile = {
      app: 'troubleticket',
      kind: 'sync',
      version: 1,
      savedAt: new Date().toISOString(),
      device: opts.device,
      devices: { ...(remoteFile?.devices ?? {}), [opts.device]: new Date().toISOString() },
      records: merged,
    };
    await store.write(await codec.encode(JSON.stringify(out)));
    pushed = true;
    for (const c of copies) await store.remove(c.name);
  }
  // Basis erst nach erfolgreichem Schreiben merken – sonst würden lokale Änderungen beim nächsten Mal verworfen.
  await d.meta.put({ key: baseKey, value: JSON.stringify(opts.baseFromRemote ? remoteFile?.records ?? {} : merged) });
  const after = pushed ? await store.read() : file;
  return { pulled, pushed, conflicts, copiesMerged: copies.length, remoteModified: after?.modified };
}

// ---------------------------------------------------------------------------
// Abgleich per Datei (Safari, Firefox, iPhone/iPad – Browser ohne Ordnerzugriff)

export const MANUAL_BASE_KEY = 'manualSyncBase';

/**
 * Gleicht mit einer von Hand gewählten Cloud-Datei ab (weitere gewählte Dateien gelten als Konfliktkopien).
 * Ohne Datei wird eine neue Cloud-Datei aus den eigenen Daten erstellt.
 * Liefert den neuen Dateiinhalt, den der Nutzer zurück in den Cloud-Ordner legt.
 */
export async function syncWithFiles(files: File[], opts: { allowMassDelete?: boolean } = {}, d: AppDB = db): Promise<{ result: SyncResult; text?: string }> {
  const main = files.find((f) => f.name === SYNC_FILE) ?? files[0];
  const others = files.filter((f) => f !== main);
  let written: string | undefined;
  const store: SyncStore = {
    read: async () => (main ? { text: await main.text(), modified: main.lastModified } : null),
    write: async (text) => {
      written = text;
    },
    copies: async () => Promise.all(others.map(async (f) => ({ name: f.name, text: await f.text() }))),
    remove: async () => {},
  };
  const device = (await d.meta.get('deviceName'))?.value || 'Gerät';
  const result = await syncOnce(store, d, { device, allowMassDelete: opts.allowMassDelete, codec: vaultCodec, baseKey: MANUAL_BASE_KEY, baseFromRemote: true });
  if (!result.blocked) await d.meta.put({ key: 'manualSyncAt', value: new Date().toISOString() });
  return { result, text: written };
}

// ---------------------------------------------------------------------------
// Cloud-Ordner im Browser (Chrome/Edge)

type DirHandle = FileSystemDirectoryHandle & {
  queryPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
  values?: () => AsyncIterable<FileSystemHandle>;
};

export const syncSupported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

function folderStore(dir: DirHandle): SyncStore {
  return {
    async read() {
      try {
        const f = await (await dir.getFileHandle(SYNC_FILE)).getFile();
        return { text: await f.text(), modified: f.lastModified };
      } catch (e) {
        if ((e as DOMException).name === 'NotFoundError') return null;
        throw e;
      }
    },
    async write(text) {
      const w = await (await dir.getFileHandle(SYNC_FILE, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    },
    async copies() {
      const out: { name: string; text: string }[] = [];
      if (!dir.values) return out;
      for await (const h of dir.values()) {
        if (h.kind === 'file' && isConflictCopy(h.name)) out.push({ name: h.name, text: await (await (h as FileSystemFileHandle).getFile()).text() });
      }
      return out;
    },
    remove: (name) => dir.removeEntry(name),
  };
}

/** Mit hinterlegtem Passwort wird die Cloud-Datei verschlüsselt geschrieben; verschlüsselte Dateien werden gelesen. */
export const vaultCodec: SyncCodec = {
  async decode(text) {
    const env = parseEnvelope(text);
    return env ? bytesToText(await decryptWithVault(env)) : text;
  },
  async encode(text) {
    const v = await getVault();
    return v ? encryptWithVault(v, text, { name: SYNC_FILE, mime: 'application/json' }) : text;
  },
  async needsRewrite(text) {
    const env = parseEnvelope(text);
    const v = await getVault();
    return v ? !env || env.salt !== v.salt : !!env;
  },
};

export interface SyncStatus {
  state: 'off' | 'ok' | 'syncing' | 'needs-permission' | 'needs-password' | 'error' | 'confirm';
  /** verschlüsselte Cloud-Datei, für die das Passwort fehlt */
  envelope?: Envelope;
  folderName?: string;
  device: string;
  lastAt?: Date;
  last?: SyncResult;
  error?: string;
  others?: { device: string; at: string }[];
}

let dir: DirHandle | null = null;
let status: SyncStatus = { state: 'off', device: '' };
const listeners = new Set<(s: SyncStatus) => void>();
function setStatus(p: Partial<SyncStatus>) {
  status = { ...status, ...p };
  listeners.forEach((l) => l(status));
}
export const getSyncStatus = () => status;
export function onSyncStatus(fn: (s: SyncStatus) => void): () => void {
  listeners.add(fn);
  fn(status);
  return () => listeners.delete(fn);
}

function defaultDevice(): string {
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Gerät';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : 'Browser';
  return `${os}-${br}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}
export async function setDeviceName(name: string) {
  const n = name.trim().slice(0, 40) || defaultDevice();
  await db.meta.put({ key: 'deviceName', value: n });
  setStatus({ device: n });
}

let running: Promise<void> | null = null;
let again = false;
let applying = false;
let lastSeenModified = 0;

/** Einen Sync anstoßen. Läuft bereits einer, folgt direkt danach ein weiterer. */
export function syncNow(opts: { allowMassDelete?: boolean } = {}): Promise<void> {
  if (!dir || status.state === 'needs-permission' || status.state === 'off') return Promise.resolve();
  if (status.state === 'needs-password') setStatus({ state: 'ok' }); // nach Passworteingabe erneut versuchen
  if (running) {
    again = true;
    return running;
  }
  const run = async () => {
    setStatus({ state: 'syncing' });
    try {
      const work = async () => {
        applying = true;
        try {
          return await syncOnce(folderStore(dir!), db, { device: status.device, allowMassDelete: opts.allowMassDelete, codec: vaultCodec });
        } finally {
          applying = false;
        }
      };
      const locks = (navigator as Navigator & { locks?: LockManager }).locks;
      const res = locks ? await locks.request('troubleticket-cloud-sync', work) : await work();
      lastSeenModified = res.remoteModified ?? lastSeenModified;
      if (res.blocked) {
        setStatus({ state: 'confirm', last: res, error: undefined });
        return;
      }
      const file = await folderStore(dir!).read().catch(() => null);
      let others: SyncStatus['others'];
      try {
        const f = file ? parseSyncFile(await vaultCodec.decode(file.text)) : null;
        others = Object.entries(f?.devices ?? {}).filter(([n]) => n !== status.device).map(([device, at]) => ({ device, at }));
      } catch {
        others = undefined;
      }
      setStatus({ state: 'ok', lastAt: new Date(), last: res, error: undefined, others, envelope: undefined });
      if (res.pulled > 0) window.dispatchEvent(new CustomEvent('cloudsync-pulled', { detail: res }));
    } catch (e) {
      if (e instanceof NeedPasswordError) return setStatus({ state: 'needs-password', envelope: e.envelope, error: undefined });
      const err = e as DOMException;
      if (err.name === 'NotAllowedError' || err.name === 'SecurityError') setStatus({ state: 'needs-permission', error: undefined });
      else setStatus({ state: 'error', error: err.message || String(e) });
    }
  };
  running = run().finally(() => {
    running = null;
    if (again) {
      again = false;
      void syncNow();
    }
  });
  return running;
}

/** Wartet, bis kein Abgleich mehr läuft (auch nachgereihte). */
export async function syncIdle(): Promise<void> {
  while (running) await running;
}

export async function chooseSyncFolder(): Promise<string> {
  const h = await (window as unknown as { showDirectoryPicker: (o: object) => Promise<DirHandle> }).showDirectoryPicker({ id: 'troubleticket-cloud', mode: 'readwrite', startIn: 'documents' });
  const prev = (await db.handles.get('syncDir'))?.handle as DirHandle | undefined;
  if (!prev || !(await prev.isSameEntry(h))) await resetBase(db); // neuer Ordner → neu zusammenführen
  dir = h;
  await db.handles.put({ key: 'syncDir', handle: h });
  setStatus({ state: 'ok', folderName: h.name, error: undefined });
  await syncNow();
  await writeLatestBackup();
  return h.name;
}

export async function grantSync(): Promise<boolean> {
  if (!dir) return false;
  if ((await dir.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return false;
  setStatus({ state: 'ok', error: undefined });
  await syncNow();
  await writeLatestBackup();
  return true;
}

export async function disconnectSync(): Promise<void> {
  dir = null;
  await db.handles.delete('syncDir');
  await resetBase(db);
  setStatus({ state: 'off', folderName: undefined, error: undefined, last: undefined, lastAt: undefined, others: undefined });
}

/** Jede Sicherung zusätzlich als Datei in „<Cloud-Ordner>/Sicherungen“ (verschlüsselt, wenn ein Passwort gesetzt ist). */
export const BACKUP_DIR = 'Sicherungen';
const KEEP_FILES = { daily: 60, safety: 30 };
async function writeBackupFile(row: BackupRow): Promise<void> {
  if (!dir || status.state === 'off' || status.state === 'needs-permission') return;
  const sub = await dir.getDirectoryHandle(BACKUP_DIR, { create: true });
  const name = backupFileName(row.at, row.kind);
  const text = JSON.stringify(row.data, null, 1);
  const vault = await getVault();
  const w = await (await sub.getFileHandle(vault ? name + ENC_EXT : name, { create: true })).createWritable();
  await w.write(vault ? await encryptWithVault(vault, text, { name, mime: 'application/json' }) : text);
  await w.close();
  // alte Dateien aufräumen (die Sicherungen in der App bleiben davon unberührt)
  const names: string[] = [];
  for await (const h of (sub as DirHandle).values?.() ?? []) if (h.kind === 'file') names.push(h.name);
  const drop = (prefix: string, keep: number) => names.filter((n) => n.startsWith(prefix)).sort().reverse().slice(keep);
  for (const n of [...drop('tickets-sicherung-', KEEP_FILES.daily), ...drop('tickets-sicherheitskopie-', KEEP_FILES.safety)]) await sub.removeEntry(n);
}
async function writeLatestBackup() {
  const b = await latestBackup();
  if (b) await writeBackupFile({ ...b, kind: b.kind === 'safety' ? 'auto' : b.kind }).catch(() => {});
}

let debounce: ReturnType<typeof setTimeout> | undefined;
export async function initSync(): Promise<void> {
  const name = (await db.meta.get('deviceName'))?.value;
  setStatus({ device: name ?? '' });
  if (!name) await setDeviceName('');
  if (!syncSupported()) return;
  setBackupMirror(writeBackupFile);

  // Auslöser immer registrieren – sie greifen, sobald ein Ordner gewählt ist (auch erst später in der Sitzung).
  // Eigene Änderungen nach kurzer Ruhe hochladen
  Dexie.on('storagemutated', (parts: Record<string, unknown>) => {
    if (applying || !dir || status.state === 'off') return;
    if (!Object.keys(parts).some((k) => SYNC_TABLE_RE.test(k))) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => void syncNow(), 4000);
  });
  // Änderungen anderer Geräte: Datei regelmäßig auf neuen Stand prüfen (nur Metadaten, sehr günstig)
  setInterval(async () => {
    if (!dir || status.state !== 'ok' || document.visibilityState !== 'visible') return;
    try {
      const f = await (await dir.getFileHandle(SYNC_FILE)).getFile();
      if (f.lastModified !== lastSeenModified) void syncNow();
    } catch {
      /* Datei (noch) nicht da */
    }
  }, 30_000);
  window.addEventListener('vaultchange', () => {
    if (dir && (status.state === 'ok' || status.state === 'needs-password')) void syncNow();
  });
  document.addEventListener('visibilitychange', () => {
    if (dir && status.state === 'ok') void syncNow(); // beim Zurückkehren holen, beim Verlassen senden
  });

  const stored = (await db.handles.get('syncDir'))?.handle as DirHandle | undefined;
  if (!stored) return;
  dir = stored;
  const perm = (await stored.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
  setStatus({ state: perm === 'granted' ? 'ok' : 'needs-permission', folderName: stored.name });
  if (perm === 'granted') await syncNow();
}
