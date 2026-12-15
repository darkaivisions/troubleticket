// Zentrale Uhr der Ticket-Logik. Nur für Beispieldaten und Tests verstellbar.
export const clock = { now: (): number => Date.now() };
export const nowIso = (): string => new Date(clock.now()).toISOString();
