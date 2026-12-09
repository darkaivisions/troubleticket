import { db, type AppDB, type Settings } from './schema';
import { buildTemplate, type TemplateId } from './templates';

export function defaultSettings(): Settings {
  return {
    id: 'main',
    teamName: '',
    sla: {
      enabled: true,
      warnPct: 75,
      targets: {
        1: { responseH: 1, resolveH: 4 },
        2: { responseH: 4, resolveH: 24 },
        3: { responseH: 8, resolveH: 72 },
        4: { responseH: 24, resolveH: 168 },
      },
      business: { days: [0, 1, 2, 3, 4], start: '08:00', end: '17:00' },
    },
    backupIntervalMin: 15,
  };
}

export async function getSettings(d: AppDB = db): Promise<Settings> {
  const s = await d.settings.get('main');
  return s ? { ...defaultSettings(), ...s } : defaultSettings();
}

export async function saveSettings(s: Settings, d: AppDB = db): Promise<void> {
  await d.settings.put({ ...s, id: 'main' });
}

/** Vorlage einspielen (Typen, Workflows, Gruppen, Regeln) – ergänzt, löscht nichts. */
export async function applyTemplate(id: TemplateId, d: AppDB = db): Promise<void> {
  const t = buildTemplate(id);
  await d.transaction('rw', [d.groups, d.workflows, d.types, d.rules, d.settings], async () => {
    await d.groups.bulkPut(t.groups);
    await d.workflows.bulkPut(t.workflows);
    const offset = await d.types.count();
    await d.types.bulkPut(t.types.map((x) => ({ ...x, order: x.order + offset })));
    const rOffset = await d.rules.count();
    await d.rules.bulkPut(t.rules.map((r) => ({ ...r, order: r.order + rOffset })));
    if (!(await d.settings.get('main'))) await d.settings.put(defaultSettings());
  });
}

/** Ist schon etwas eingerichtet (Typen vorhanden)? */
export const isConfigured = async (d: AppDB = db) => (await d.types.count()) > 0;
