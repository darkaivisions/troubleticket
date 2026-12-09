// Vorlagen für den Start: Ticket-Typen, Workflows, Gruppen und Beispielregeln.
// Alles danach frei änderbar (Admin-Bereich).
import { L } from '../i18n';
import { newUid, type Group, type Rule, type TicketType, type Workflow, type WfStatus, type WfTransition } from './schema';

export type TemplateId = 'it' | 'service' | 'facility' | 'generic';
export const TEMPLATES: { id: TemplateId; name: string; desc: string }[] = [
  { id: 'it', name: L('IT-Helpdesk', 'IT help desk'), desc: L('Störungen, Service-Anfragen, Änderungen – mit Rückfrage-Status und Auto-Schließen', 'Incidents, service requests, changes – with on-hold status and auto-close') },
  { id: 'service', name: L('Kundenservice', 'Customer service'), desc: L('Anfragen und Reklamationen von Kunden, Antwortzeiten im Blick', 'Customer requests and complaints, response times in view') },
  { id: 'facility', name: L('Haustechnik / Facility', 'Facility management'), desc: L('Schadensmeldungen und Aufträge mit Ort und Gewerk', 'Damage reports and work orders with location and trade') },
  { id: 'generic', name: L('Allgemein', 'Generic'), desc: L('Ein schlanker Ablauf für beliebige Aufgaben', 'A lean flow for any kind of task') },
];

export interface TemplateData {
  groups: Group[];
  workflows: Workflow[];
  types: TicketType[];
  rules: Rule[];
}

const st = (id: string, name: string, category: WfStatus['category'], x: number, y: number): WfStatus => ({ id, name, category, x, y });
const tr = (from: string, to: string, name: string, extra: Partial<WfTransition> = {}): WfTransition => ({
  id: `${from === '*' ? 'any' : from}-${to}`, from, to, name, roles: [], requiredFields: [], ...extra,
});

/** Ausführlicher Ablauf mit Rückfrage und Abschluss durch den Melder. */
function supportFlow(name: string): Workflow {
  return {
    uid: newUid(),
    name,
    initial: 'neu',
    statuses: [
      st('neu', L('Neu', 'New'), 'new', 60, 140),
      st('arbeit', L('In Arbeit', 'In progress'), 'open', 280, 140),
      st('wartet', L('Wartet auf Rückmeldung', 'Waiting for reply'), 'waiting', 500, 40),
      st('geloest', L('Gelöst', 'Resolved'), 'done', 500, 240),
      st('geschlossen', L('Geschlossen', 'Closed'), 'done', 720, 240),
    ],
    transitions: [
      tr('neu', 'arbeit', L('Annehmen', 'Accept'), { assignSelf: true }),
      tr('arbeit', 'wartet', L('Rückfrage', 'Ask reporter'), { requireComment: true }),
      tr('wartet', 'arbeit', L('Fortsetzen', 'Resume')),
      tr('arbeit', 'geloest', L('Lösen', 'Resolve'), { requireComment: true, requiredFields: ['assignee'] }),
      tr('geloest', 'geschlossen', L('Schließen', 'Close'), { roles: ['agent', 'admin', 'reporter'] }),
      tr('geloest', 'arbeit', L('Wiedereröffnen', 'Reopen'), { roles: ['agent', 'admin', 'reporter'], requireComment: true }),
      tr('neu', 'geschlossen', L('Verwerfen', 'Discard'), { requireComment: true }),
    ],
  };
}

/** Schlanker Ablauf: Offen → In Bearbeitung → Erledigt. */
function simpleFlow(name: string): Workflow {
  return {
    uid: newUid(),
    name,
    initial: 'offen',
    statuses: [
      st('offen', L('Offen', 'Open'), 'new', 60, 120),
      st('bearbeitung', L('In Bearbeitung', 'In progress'), 'open', 300, 120),
      st('erledigt', L('Erledigt', 'Done'), 'done', 540, 120),
    ],
    transitions: [
      tr('offen', 'bearbeitung', L('Starten', 'Start'), { assignSelf: true }),
      tr('bearbeitung', 'erledigt', L('Erledigen', 'Complete')),
      tr('offen', 'erledigt', L('Direkt erledigen', 'Complete directly')),
      tr('erledigt', 'offen', L('Wiedereröffnen', 'Reopen'), { roles: ['agent', 'admin', 'reporter'] }),
    ],
  };
}

const type = (name: string, color: number, wf: Workflow, order: number, extra: Partial<TicketType> = {}): TicketType => ({
  uid: newUid(), name, color, workflowUid: wf.uid, fields: [], defaultPriority: 3, order, ...extra,
});

function rule(name: string, order: number, r: Omit<Rule, 'uid' | 'name' | 'order' | 'active' | 'match'> & Partial<Rule>): Rule {
  return { uid: newUid(), name, order, active: true, match: 'all', ...r };
}

export function buildTemplate(id: TemplateId): TemplateData {
  if (id === 'it') {
    const team = { uid: newUid(), name: 'IT-Support', color: 0 };
    const wf = supportFlow(L('Support', 'Support'));
    const simple = simpleFlow(L('Einfach', 'Simple'));
    const stoerung = type(L('Störung', 'Incident'), 7, wf, 0, {
      defaultPriority: 2,
      defaultGroupUid: team.uid,
      fields: [
        { id: 'system', label: L('Betroffenes System', 'Affected system'), kind: 'select', options: ['E-Mail', 'Netzwerk', 'Drucker', 'PC/Laptop', 'Telefon', 'Software', L('Sonstiges', 'Other')] },
        { id: 'arbeitsplatz', label: L('Arbeitsplatz / Raum', 'Workplace / room'), kind: 'text' },
        { id: 'blockiert', label: L('Arbeit blockiert', 'Work blocked'), kind: 'checkbox' },
      ],
    });
    const anfrage = type(L('Service-Anfrage', 'Service request'), 0, wf, 1, {
      defaultGroupUid: team.uid,
      fields: [{ id: 'gewuenscht', label: L('Gewünscht bis', 'Needed by'), kind: 'date' }],
    });
    const aufgabe = type(L('Aufgabe', 'Task'), 2, simple, 2);
    return {
      groups: [team],
      workflows: [wf, simple],
      types: [stoerung, anfrage, aufgabe],
      rules: [
        rule(L('Neue Tickets im Team verteilen', 'Distribute new tickets in the team'), 0, {
          trigger: { kind: 'ticket.created' },
          conditions: [{ field: 'assignee', op: 'empty' }, { field: 'group', op: 'eq', value: team.uid }],
          actions: [{ kind: 'assign', mode: 'roundrobin', groupUid: team.uid }],
        }),
        rule(L('Blockierte Arbeit = hohe Priorität', 'Blocked work = high priority'), 1, {
          trigger: { kind: 'ticket.created' },
          conditions: [{ field: 'field.blockiert', op: 'eq', value: 'true' }, { field: 'priority', op: 'gt', value: '2' }],
          actions: [{ kind: 'set', field: 'priority', value: '2' }, { kind: 'tag', op: 'add', tag: 'blockiert' }],
        }),
        rule(L('Kritisch: Admins benachrichtigen', 'Critical: notify admins'), 2, {
          trigger: { kind: 'ticket.created' },
          conditions: [{ field: 'priority', op: 'eq', value: '1' }],
          actions: [{ kind: 'notify', target: 'admins', text: L('Kritisches Ticket {{ticket.key}}: {{ticket.title}}', 'Critical ticket {{ticket.key}}: {{ticket.title}}') }],
        }),
        rule(L('Antwort des Melders → weiterarbeiten', 'Reporter replied → resume'), 3, {
          trigger: { kind: 'comment.added', commentBy: 'reporter', visibility: 'public' },
          conditions: [{ field: 'status', op: 'eq', value: 'wartet' }],
          actions: [{ kind: 'status', statusId: 'arbeit' }, { kind: 'notify', target: 'assignee', text: L('{{reporter.name}} hat auf {{ticket.key}} geantwortet', '{{reporter.name}} replied to {{ticket.key}}') }],
        }),
        rule(L('Gelöste Tickets nach 3 Tagen schließen', 'Close resolved tickets after 3 days'), 4, {
          trigger: { kind: 'ticket.idle', hours: 72 },
          conditions: [{ field: 'status', op: 'eq', value: 'geloest' }],
          actions: [{ kind: 'status', statusId: 'geschlossen' }, { kind: 'comment', internal: false, text: L('Automatisch geschlossen – keine Rückmeldung innerhalb von 3 Tagen.', 'Closed automatically – no reply within 3 days.') }],
        }),
        rule(L('SLA verletzt → eskalieren', 'SLA breached → escalate'), 5, {
          trigger: { kind: 'sla.breached' },
          conditions: [],
          actions: [{ kind: 'tag', op: 'add', tag: 'eskaliert' }, { kind: 'notify', target: 'admins', text: L('SLA verletzt: {{ticket.key}} {{ticket.title}}', 'SLA breached: {{ticket.key}} {{ticket.title}}') }],
        }),
      ],
    };
  }
  if (id === 'service') {
    const team = { uid: newUid(), name: L('Service-Team', 'Service team'), color: 2 };
    const wf = supportFlow(L('Kundenanfrage', 'Customer request'));
    const kundenFelder = [
      { id: 'kunde', label: L('Kunde', 'Customer'), kind: 'text' as const, required: true },
      { id: 'kontakt', label: L('Kontakt (E-Mail/Telefon)', 'Contact (email/phone)'), kind: 'text' as const },
      { id: 'kanal', label: L('Kanal', 'Channel'), kind: 'select' as const, options: ['E-Mail', L('Telefon', 'Phone'), 'Chat', L('Vor Ort', 'On site')] },
    ];
    return {
      groups: [team],
      workflows: [wf],
      types: [
        type(L('Anfrage', 'Request'), 0, wf, 0, { defaultGroupUid: team.uid, fields: kundenFelder }),
        type(L('Reklamation', 'Complaint'), 7, wf, 1, { defaultPriority: 2, defaultGroupUid: team.uid, fields: [...kundenFelder, { id: 'auftrag', label: L('Auftrags-/Rechnungsnr.', 'Order/invoice no.'), kind: 'text' }] }),
      ],
      rules: [
        rule(L('Neue Anfragen verteilen (geringste Last)', 'Distribute new requests (least load)'), 0, {
          trigger: { kind: 'ticket.created' },
          conditions: [{ field: 'assignee', op: 'empty' }],
          actions: [{ kind: 'assign', mode: 'leastload', groupUid: team.uid }],
        }),
        rule(L('Kunde hat geantwortet → weiterarbeiten', 'Customer replied → resume'), 1, {
          trigger: { kind: 'comment.added', commentBy: 'reporter', visibility: 'public' },
          conditions: [{ field: 'status', op: 'eq', value: 'wartet' }],
          actions: [{ kind: 'status', statusId: 'arbeit' }],
        }),
        rule(L('Erinnerung bei 2 Tagen Stillstand', 'Reminder after 2 idle days'), 2, {
          trigger: { kind: 'ticket.idle', hours: 48 },
          conditions: [{ field: 'statusCategory', op: 'eq', value: 'open' }],
          actions: [{ kind: 'notify', target: 'assignee', text: L('{{ticket.key}} wartet seit 2 Tagen auf Bearbeitung', '{{ticket.key}} has been idle for 2 days') }],
        }),
      ],
    };
  }
  if (id === 'facility') {
    const haus = { uid: newUid(), name: L('Haustechnik', 'Facilities'), color: 3 };
    const wf = supportFlow(L('Auftrag', 'Work order'));
    return {
      groups: [haus],
      workflows: [wf],
      types: [
        type(L('Schadensmeldung', 'Damage report'), 7, wf, 0, {
          defaultGroupUid: haus.uid,
          fields: [
            { id: 'ort', label: L('Gebäude / Raum', 'Building / room'), kind: 'text', required: true },
            { id: 'gewerk', label: L('Gewerk', 'Trade'), kind: 'select', options: [L('Elektro', 'Electrical'), L('Sanitär', 'Plumbing'), L('Heizung/Klima', 'HVAC'), L('Schreiner', 'Carpentry'), L('Reinigung', 'Cleaning'), L('Sonstiges', 'Other')] },
            { id: 'gefahr', label: L('Gefahr für Personen', 'Danger to people'), kind: 'checkbox' },
          ],
        }),
        type(L('Auftrag', 'Work order'), 3, wf, 1, { defaultGroupUid: haus.uid, fields: [{ id: 'ort', label: L('Gebäude / Raum', 'Building / room'), kind: 'text' }, { id: 'termin', label: L('Wunschtermin', 'Preferred date'), kind: 'date' }] }),
      ],
      rules: [
        rule(L('Gefahr → kritisch + Admins informieren', 'Danger → critical + notify admins'), 0, {
          trigger: { kind: 'ticket.created' },
          conditions: [{ field: 'field.gefahr', op: 'eq', value: 'true' }],
          actions: [{ kind: 'set', field: 'priority', value: '1' }, { kind: 'notify', target: 'admins', text: L('Gefahrenmeldung {{ticket.key}}: {{ticket.title}}', 'Danger report {{ticket.key}}: {{ticket.title}}') }],
        }),
        rule(L('Neue Meldungen verteilen', 'Distribute new reports'), 1, {
          trigger: { kind: 'ticket.created' },
          conditions: [{ field: 'assignee', op: 'empty' }],
          actions: [{ kind: 'assign', mode: 'roundrobin', groupUid: haus.uid }],
        }),
      ],
    };
  }
  const wf = simpleFlow(L('Standard', 'Standard'));
  return {
    groups: [],
    workflows: [wf],
    types: [type(L('Aufgabe', 'Task'), 0, wf, 0), type(L('Problem', 'Problem'), 7, wf, 1, { defaultPriority: 2 })],
    rules: [],
  };
}
