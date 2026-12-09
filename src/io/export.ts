// CSV-Export der (gefilterten) Ticketliste – öffnet direkt in Excel/LibreOffice (Semikolon, UTF-8 mit BOM).
import { L } from '../i18n';
import type { Ticket } from '../db/schema';
import type { AppState } from '../state';
import { statusOf } from '../logic/workflow';
import { workflowOf } from '../logic/tickets';
import { PRIORITIES } from '../components/bits';
import { exportFile } from './secureExport';

const cell = (v: unknown) => {
  const s = Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function ticketsCsv(rows: Ticket[], s: Pick<AppState, 'types' | 'workflows' | 'userMap' | 'groupMap'>): string {
  const fieldIds = new Map<string, string>();
  for (const t of rows) for (const f of s.types.get(t.typeUid)?.fields ?? []) if (!fieldIds.has(f.id)) fieldIds.set(f.id, f.label);
  const head = [L('Nr.', 'No.'), L('Titel', 'Title'), L('Typ', 'Type'), L('Status', 'Status'), L('Priorität', 'Priority'), L('Melder', 'Reporter'), L('Bearbeiter', 'Assignee'), L('Gruppe', 'Group'), L('Schlagwörter', 'Tags'), L('Erstellt', 'Created'), L('Erste Reaktion', 'First response'), L('Gelöst', 'Resolved'), L('Letzte Aktivität', 'Last activity'), L('Beschreibung', 'Description'), ...fieldIds.values()];
  const lines = [head.map(cell).join(';')];
  for (const t of rows) {
    lines.push([
      t.key, t.title, s.types.get(t.typeUid)?.name, statusOf(workflowOf(s, t), t.statusId)?.name ?? t.statusId, PRIORITIES[t.priority],
      s.userMap.get(t.reporterUid)?.name, s.userMap.get(t.assigneeUid ?? '')?.name, s.groupMap.get(t.groupUid ?? '')?.name, t.tags,
      t.createdAt, t.firstResponseAt, t.resolvedAt, t.lastActivityAt, t.description,
      ...[...fieldIds.keys()].map((id) => t.fields?.[id]),
    ].map(cell).join(';'));
  }
  return '﻿' + lines.join('\r\n');
}

export async function exportTicketsCsv(rows: Ticket[], s: AppState): Promise<void> {
  await exportFile(ticketsCsv(rows, s), `tickets-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
}
