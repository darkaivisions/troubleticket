// Sprache der Oberfläche: Deutsch (Standard) oder Englisch.
// Wird einmal beim Start festgelegt (gespeicherte Wahl, sonst Browsersprache); ein Wechsel lädt die App neu.
// Texte stehen direkt im Code als L('Deutsch', 'English').

export type Lang = 'de' | 'en';
export type LangPref = 'auto' | Lang;
const KEY = 'tt-lang';

export function langPref(): LangPref {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    return v === 'de' || v === 'en' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

function detect(): Lang {
  // Außerhalb des Browsers (Tests) immer Deutsch
  if (typeof window === 'undefined') return 'de';
  const pref = langPref();
  if (pref !== 'auto') return pref;
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language || 'de'];
  return /^de\b/i.test(langs[0] ?? 'de') ? 'de' : 'en';
}

export const LANG: Lang = detect();
/** Für Zahlen und Datumsangaben */
export const LOCALE = LANG === 'en' ? 'en-GB' : 'de-DE';
/** Text in der aktiven Sprache */
export const L = (de: string, en: string): string => (LANG === 'en' ? en : de);

export function setLangPref(v: LangPref): void {
  try {
    if (v === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    /* egal */
  }
  location.reload();
}

/** Feste Texte aus index.html übersetzen (Navigation, Tooltips, Titel). */
export function translateStatic(): void {
  document.documentElement.lang = LANG;
  if (LANG === 'de') return;
  const map: Record<string, string> = {
    Dashboard: 'Dashboard', Tickets: 'Tickets', Board: 'Board', 'Neues Ticket': 'New ticket', Verwaltung: 'Administration',
    Einstellungen: 'Settings', Einklappen: 'Collapse', Minimal: 'Minimal', Suchen: 'Search', 'Meine Tickets': 'My tickets', Neu: 'New',
    Hauptnavigation: 'Main navigation', Menü: 'Menu', 'Navigation (Minimal)': 'Navigation (minimal)', Benachrichtigungen: 'Notifications',
    'Seitenleiste einklappen': 'Collapse sidebar', 'Suchen (Strg+K)': 'Search (Ctrl+K)', 'Design wählen': 'Choose theme', 'Design schnell wechseln': 'Quick theme switch',
  };
  const tr = (s: string | null) => (s && map[s.trim()]) || null;
  document.querySelectorAll<HTMLElement>('.lbl, .vt-label').forEach((el) => {
    const t = tr(el.textContent);
    if (t) el.textContent = t;
  });
  document.querySelectorAll<HTMLElement>('[title], [aria-label]').forEach((el) => {
    for (const a of ['title', 'aria-label']) {
      const t = tr(el.getAttribute(a));
      if (t) el.setAttribute(a, t);
    }
  });
}
