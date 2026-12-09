// Gemeinsamer Lesezugriff der Ansichten: Konfiguration, Benutzer, angemeldete Person.
import { db, type Group, type Settings, type User } from './db/schema';
import { getSettings } from './db/seed';
import { loadEnv, type Env } from './logic/tickets';
import type { QueryCtx } from './logic/query';
import { me } from './logic/session';

export interface AppState extends Env {
  groups: Group[];
  settings: Settings;
  user: User;
  userMap: Map<string, User>;
  groupMap: Map<string, Group>;
}

export async function loadState(): Promise<AppState> {
  const [env, groups, settings] = await Promise.all([loadEnv(db), db.groups.toArray(), getSettings()]);
  const user = me();
  if (!user) throw new Error('Nicht angemeldet');
  return {
    ...env,
    groups: groups.sort((a, b) => a.name.localeCompare(b.name)),
    settings,
    user,
    userMap: new Map(env.users.map((u) => [u.uid, u])),
    groupMap: new Map(groups.map((g) => [g.uid, g])),
  };
}

export function queryCtx(s: AppState): QueryCtx {
  return { me: s.user.uid, types: s.types, workflows: s.workflows, settings: s.settings, userNames: new Map(s.users.map((u) => [u.uid, u.name])) };
}
