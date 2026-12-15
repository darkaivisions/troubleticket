// Beispieldaten zum Ausprobieren: Personen und rund 30 Tickets mit Verlauf über die letzten Wochen.
// Läuft über die normale Ticket-Logik (Regeln, SLA, Verlauf), nur mit zurückgestellter Uhr.
import { db, type AppDB, type Priority, type StatusCategory, type Ticket, type TicketType, type User } from './schema';
import { applyTemplate } from './seed';
import { clock } from '../logic/clock';
import { createUser } from '../logic/session';
import { addComment, createTicket, setStatus, updateTicket, workflowOf, loadEnv } from '../logic/tickets';

type Who = 'admin' | 'bert' | 'clara' | 'david' | 'eva' | 'jonas';
type Step =
  | ['take', Who] // Bearbeiter übernimmt (→ erster offener Status)
  | ['say', Who, string] // öffentlicher Kommentar
  | ['note', Who, string] // interne Notiz
  | ['ask', Who, string] // Rückfrage (→ wartend)
  | ['solve', Who, string] // gelöst (→ erster erledigt-Status)
  | ['close', Who] // geschlossen (→ letzter erledigt-Status)
  | ['tag', string];

interface Spec {
  ago: number; // Stunden vor jetzt angelegt
  type: number; // Index des Ticket-Typs
  by: Who;
  title: string;
  text?: string;
  prio?: Priority;
  fields?: Record<string, unknown>;
  steps?: [number, Step][]; // [Stunden nach Anlage, Schritt]
}

const PEOPLE: Record<Exclude<Who, 'admin'>, { name: string; role: User['role']; staff: boolean }> = {
  bert: { name: 'Bert Becker', role: 'agent', staff: true },
  clara: { name: 'Clara Kaiser', role: 'agent', staff: true },
  david: { name: 'David Demir', role: 'reporter', staff: false },
  eva: { name: 'Eva Engel', role: 'reporter', staff: false },
  jonas: { name: 'Jonas Jung', role: 'viewer', staff: false },
};

const D = 24;
const SPECS: Spec[] = [
  { ago: 41 * D, type: 0, by: 'david', title: 'Outlook startet nicht mehr', text: 'Nach dem Update hängt Outlook beim Profil laden.', fields: { system: 'E-Mail', arbeitsplatz: 'B 2.14' }, steps: [[1, ['take', 'bert']], [2, ['say', 'bert', 'Profil neu angelegt, bitte testen.']], [3, ['solve', 'bert', 'Outlook-Profil war beschädigt und wurde neu erstellt.']], [20, ['close', 'david']]] },
  { ago: 38 * D, type: 1, by: 'eva', title: 'Zugang zum Projektlaufwerk P:', text: 'Ich brauche Schreibrechte auf P:\\Marketing.', steps: [[3, ['take', 'clara']], [5, ['solve', 'clara', 'Rechte über die Gruppe GG-Marketing vergeben.']], [30, ['close', 'eva']]] },
  { ago: 35 * D, type: 0, by: 'david', title: 'WLAN im Besprechungsraum bricht ab', fields: { system: 'Netzwerk', arbeitsplatz: 'Raum Elbe' }, steps: [[2, ['take', 'bert']], [4, ['note', 'bert', 'Access Point zeigt viele Neustarts – Netzteil prüfen.']], [26, ['solve', 'bert', 'Netzteil des Access Points getauscht.']], [50, ['close', 'bert']]] },
  { ago: 33 * D, type: 2, by: 'admin', title: 'Lizenzen Office 365 prüfen', steps: [[24, ['take', 'admin']], [72, ['solve', 'admin', '12 ungenutzte Lizenzen gekündigt.']]] },
  { ago: 30 * D, type: 0, by: 'eva', title: 'Drucker Empfang druckt nur leere Seiten', prio: 3, fields: { system: 'Drucker', arbeitsplatz: 'Empfang' }, steps: [[1, ['take', 'clara']], [3, ['solve', 'clara', 'Toner war falsch eingesetzt.']], [24, ['close', 'eva']]] },
  { ago: 28 * D, type: 1, by: 'david', title: 'Zweiter Monitor für Homeoffice', fields: { gewuenscht: '' }, steps: [[5, ['take', 'bert']], [6, ['ask', 'bert', 'Welcher Anschluss ist an deinem Laptop – USB-C oder HDMI?']], [20, ['say', 'david', 'USB-C.']], [26, ['solve', 'bert', 'Monitor mit USB-C-Kabel liegt zur Abholung bereit.']], [80, ['close', 'david']]] },
  { ago: 25 * D, type: 0, by: 'david', title: 'VPN verbindet sich nicht', prio: 2, fields: { system: 'Netzwerk', blockiert: true }, steps: [[1, ['take', 'clara']], [2, ['say', 'clara', 'Bitte einmal das Zertifikat neu importieren, Anleitung kommt per Mail.']], [4, ['solve', 'clara', 'Zertifikat war abgelaufen.']], [28, ['close', 'david']]] },
  { ago: 22 * D, type: 2, by: 'admin', title: 'Backup-Rücksicherung testen', steps: [[2, ['take', 'bert']], [30, ['solve', 'bert', 'Testwiederherstellung erfolgreich (Fileserver, 3 Stichproben).']]] },
  { ago: 20 * D, type: 0, by: 'eva', title: 'Excel stürzt beim Öffnen großer Dateien ab', fields: { system: 'Software' }, steps: [[4, ['take', 'clara']], [6, ['ask', 'clara', 'Kannst du mir eine Beispieldatei schicken?']], [28, ['say', 'eva', 'Liegt unter P:\\Marketing\\Test.xlsx']], [32, ['solve', 'clara', '64-Bit-Office installiert, jetzt stabil.']], [60, ['close', 'eva']]] },
  { ago: 18 * D, type: 1, by: 'david', title: 'Neuer Mitarbeiter: Konto für Lena Lorenz', text: 'Start am Montag, Abteilung Vertrieb.', steps: [[2, ['take', 'bert']], [8, ['solve', 'bert', 'Konto, Postfach und Laptop eingerichtet.']], [40, ['close', 'david']]] },
  { ago: 15 * D, type: 0, by: 'david', title: 'Telefon zeigt „Keine Registrierung“', fields: { system: 'Telefon', arbeitsplatz: 'B 1.03' }, steps: [[2, ['take', 'clara']], [5, ['solve', 'clara', 'Telefon neu am SIP-Server registriert.']], [30, ['close', 'david']]] },
  { ago: 14 * D, type: 0, by: 'eva', title: 'Laptop sehr langsam', prio: 3, fields: { system: 'PC/Laptop' }, steps: [[6, ['take', 'bert']], [8, ['note', 'bert', 'Festplatte 98 % voll, Downloads-Ordner 60 GB.']], [9, ['solve', 'bert', 'Aufgeräumt und SSD-Speicher erweitert.']], [44, ['close', 'eva']]] },
  { ago: 12 * D, type: 2, by: 'admin', title: 'Firewall-Firmware aktualisieren', steps: [[24, ['take', 'clara']], [26, ['note', 'clara', 'Wartungsfenster Freitag 18 Uhr abgestimmt.']], [100, ['solve', 'clara', 'Firmware 7.4.2 eingespielt.']]] },
  { ago: 10 * D, type: 1, by: 'eva', title: 'Software „Canva“ installieren', steps: [[3, ['take', 'clara']], [4, ['solve', 'clara', 'Über das Softwareportal freigegeben.']], [26, ['close', 'eva']]] },
  { ago: 9 * D, type: 0, by: 'david', title: 'Kein Zugriff auf das CRM', prio: 1, fields: { system: 'Software', blockiert: true }, steps: [[0.3, ['take', 'bert']], [0.5, ['note', 'bert', 'Lizenzserver nicht erreichbar – Dienst neu gestartet.']], [1, ['solve', 'bert', 'Lizenzdienst lief nicht, ist wieder da.']], [3, ['close', 'david']]] },
  { ago: 8 * D, type: 0, by: 'eva', title: 'Beamer im Schulungsraum erkennt kein Signal', fields: { system: 'Sonstiges', arbeitsplatz: 'Schulungsraum' }, steps: [[5, ['take', 'bert']], [7, ['solve', 'bert', 'HDMI-Kabel defekt, ersetzt.']]] },
  { ago: 7 * D, type: 1, by: 'david', title: 'Headset für Teams-Meetings', steps: [[4, ['take', 'clara']], [6, ['solve', 'clara', 'Jabra Evolve2 ausgegeben.']], [30, ['close', 'david']]] },
  { ago: 6 * D, type: 0, by: 'eva', title: 'Mails an externe Adressen kommen zurück', prio: 2, fields: { system: 'E-Mail' }, steps: [[1, ['take', 'clara']], [2, ['note', 'clara', 'SPF-Eintrag fehlt nach DNS-Umzug.']], [3, ['solve', 'clara', 'SPF-Eintrag ergänzt, Zustellung läuft wieder.']]] },
  { ago: 5 * D, type: 2, by: 'admin', title: 'Inventur Notebooks', steps: [[2, ['take', 'bert']], [3, ['note', 'bert', '23 von 27 Geräten erfasst.']]] },
  { ago: 4 * D, type: 0, by: 'david', title: 'Scanner speichert nicht mehr im Netzordner', fields: { system: 'Drucker', arbeitsplatz: 'B 2.01' }, steps: [[3, ['take', 'bert']], [4, ['ask', 'bert', 'Kommt eine Fehlermeldung am Display? Bitte ein Foto schicken.']]] },
  { ago: 3.5 * D, type: 1, by: 'eva', title: 'Diensthandy für Außendienst', steps: [[6, ['take', 'clara']], [7, ['note', 'clara', 'Bestellung beim Händler ausgelöst, Lieferung ca. 1 Woche.']]] },
  { ago: 3 * D, type: 0, by: 'eva', title: 'Bildschirm flackert', prio: 3, fields: { system: 'PC/Laptop', arbeitsplatz: 'B 2.22' }, steps: [[20, ['take', 'bert']]] },
  { ago: 2.2 * D, type: 0, by: 'david', title: 'Teams-Anrufe brechen nach 5 Minuten ab', fields: { system: 'Software' }, steps: [[2, ['take', 'clara']], [3, ['ask', 'clara', 'Passiert das im Büro, im Homeoffice oder überall?']], [20, ['say', 'david', 'Nur im Homeoffice, im Büro geht es.']]] },
  { ago: 30, type: 2, by: 'admin', title: 'Passwort-Richtlinie überarbeiten', prio: 3 },
  { ago: 26, type: 0, by: 'eva', title: 'Kalender wird nicht mit dem Handy synchronisiert', fields: { system: 'E-Mail' }, steps: [[1, ['take', 'bert']], [2, ['ask', 'bert', 'Welches Handy und welche App nutzt du?']]] },
  { ago: 20, type: 1, by: 'david', title: 'Zugang zu Power BI', text: 'Für die Vertriebsberichte, @Clara weißt du, wer das freigibt?' },
  { ago: 9, type: 0, by: 'eva', title: 'Server „FS01“ meldet Plattenfehler', prio: 1, text: 'Laut Monitoring ist ein Laufwerk im RAID ausgefallen.', fields: { system: 'Sonstiges', blockiert: true }, steps: [[0.5, ['take', 'bert']], [1, ['note', 'bert', 'Ersatzplatte bestellt, RAID läuft degradiert.']]] },
  { ago: 6, type: 0, by: 'david', title: 'Drucker 2. OG: Papierstau', prio: 4, fields: { system: 'Drucker', arbeitsplatz: '2. OG Flur' } },
  { ago: 3, type: 1, by: 'eva', title: 'Zusätzliche Tastatur mit Ziffernblock', prio: 4 },
  { ago: 1, type: 0, by: 'david', title: 'Website lädt extrem langsam', prio: 2, text: 'Kunden beschweren sich, Startseite braucht 20 Sekunden.', fields: { system: 'Netzwerk' } },
];

export async function hasDemoData(d: AppDB = db): Promise<boolean> {
  return (await d.users.toArray()).some((u) => u.name === PEOPLE.bert.name);
}

/** Legt Beispielpersonen und -tickets an. Gibt die Zahl der neuen Tickets zurück. */
export async function loadDemoData(me: User | null, d: AppDB = db): Promise<number> {
  if (!(await d.types.count())) await applyTemplate('it', d);
  const groups = (await d.groups.toArray()).map((g) => g.uid);
  const users = await d.users.toArray();
  const admin = me?.role === 'admin' ? me : users.find((u) => u.role === 'admin' && u.active) ?? (await createUser({ name: 'Ada Admin', role: 'admin', groups }, d));
  const who = { admin } as Record<Who, User>;
  for (const [k, p] of Object.entries(PEOPLE) as [Exclude<Who, 'admin'>, (typeof PEOPLE)[keyof typeof PEOPLE]][]) {
    who[k] = users.find((u) => u.name === p.name) ?? (await createUser({ name: p.name, role: p.role, email: `${p.name.split(' ')[0].toLowerCase()}@beispiel.de`, groups: p.staff ? groups : [] }, d));
  }
  const types = (await d.types.orderBy('order').toArray()).filter((t) => !t.archived);
  const env = await loadEnv(d);
  const statusFor = (type: TicketType, cat: StatusCategory, last = false) => {
    const list = (workflowOf(env, { typeUid: type.uid } as Ticket)?.statuses ?? []).filter((s) => s.category === cat);
    return (last ? list[list.length - 1] : list[0])?.id;
  };

  const realNow = Date.now();
  let made = 0;
  try {
    for (const spec of SPECS) {
      const type = types[spec.type % types.length];
      const start = realNow - spec.ago * 3600_000;
      clock.now = () => start;
      const fields: Record<string, unknown> = Object.fromEntries(Object.entries(spec.fields ?? {}).filter(([k, v]) => v !== '' && type.fields.some((f) => f.id === k)));
      // Pflichtfelder anderer Vorlagen mit Platzhaltern füllen
      for (const f of type.fields) {
        if (!f.required || fields[f.id] != null) continue;
        fields[f.id] = f.kind === 'select' ? f.options?.[0] : f.kind === 'multiselect' ? f.options?.slice(0, 1) : f.kind === 'number' ? 1 : f.kind === 'date' ? new Date(start).toISOString().slice(0, 10) : f.kind === 'checkbox' ? false : f.kind === 'user' ? admin.uid : String(fields.arbeitsplatz ?? 'Haus A, Raum 1.0' + (made % 9 + 1));
      }
      const t = await createTicket({ typeUid: type.uid, title: spec.title, description: spec.text, priority: spec.prio, reporterUid: who[spec.by].uid, fields }, { user: who[spec.by] }, d);
      made++;
      for (const [h, step] of spec.steps ?? []) {
        const at = start + h * 3600_000;
        if (at > realNow) break;
        clock.now = () => at;
        const [kind] = step;
        const u = step[0] === 'tag' ? admin : who[step[1]];
        const to = kind === 'take' ? statusFor(type, 'open') : kind === 'ask' ? statusFor(type, 'waiting') : kind === 'solve' ? statusFor(type, 'done') : kind === 'close' ? statusFor(type, 'done', true) : undefined;
        const text = step.length > 2 ? (step[2] as string) : '';
        if (kind === 'say' || kind === 'note' || kind === 'ask' || kind === 'solve') await addComment(t.uid, text, kind === 'note', { user: u }, d, undefined, kind === 'say');
        if (kind === 'tag') await updateTicket(t.uid, { tags: [...((await d.tickets.get(t.uid))?.tags ?? []), step[1]] }, { user: admin }, d);
        if (to) await setStatus(t.uid, to, { user: u }, d, undefined, kind === 'take' ? { assigneeUid: u.uid } : {});
      }
    }
  } finally {
    clock.now = () => Date.now();
  }
  return made;
}
