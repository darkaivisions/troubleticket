import { L } from './i18n';
// Design-Auswahl: setzt data-theme auf <html>, merkt sich die Wahl im Browser (localStorage).
import { h } from './ui';

export interface Theme {
  id: string;
  name: string;
  /** Vorschau: Hintergrund, Fläche, Akzent, Text */
  prev: [string, string, string, string];
  color: string; // für <meta name="theme-color">
}

export const THEMES: Theme[] = [
  { id: 'auto', name: L('Automatisch', "Automatic"), prev: ['linear-gradient(90deg,#f7f7f5 50%,#111 50%)', '#ffffff', '#1f6feb', '#191919'], color: '#1f6feb' },
  { id: 'hell', name: L('Hell', "Light"), prev: ['#f7f7f5', '#ffffff', '#1f6feb', '#191919'], color: '#f7f7f5' },
  { id: 'dunkel', name: L('Dunkel', "Dark"), prev: ['#111111', '#222222', '#4b8ef5', '#efefef'], color: '#111111' },
  { id: 'mitternacht', name: L('Mitternacht', "Midnight"), prev: ['#0b1220', '#18233b', '#38bdf8', '#e6edf7'], color: '#0b1220' },
  { id: 'papier', name: L('Papier', "Paper"), prev: ['#e6dcc8', '#f1e8d7', '#1f4e79', '#2b2118'], color: '#e6dcc8' },
  { id: 'wald', name: L('Wald', "Forest"), prev: ['#0e1a13', '#1c3124', '#6cc38a', '#e4efe6'], color: '#0e1a13' },
  { id: 'ozean', name: L('Ozean', "Ocean"), prev: ['linear-gradient(180deg,#073444,#05202a)', '#104252', '#3fd0e0', '#e2f5f8'], color: '#062631' },
  { id: 'sonnenuntergang', name: L('Sonnenuntergang', "Sunset"), prev: ['linear-gradient(160deg,#2b1238,#4a1a3d 45%,#7a2e3a 80%,#a8503a)', 'rgba(70,26,58,.85)', '#ff8a5c', '#fff0e8'], color: '#2a1230' },
  { id: 'neon', name: L('Neon', "Neon"), prev: ['radial-gradient(circle at 20% 0%,rgba(255,43,214,.5),#07060d 70%)', '#1a1730', '#ff2bd6', '#00d5f0'], color: '#07060d' },
  { id: 'lavendel', name: L('Lavendel', "Lavender"), prev: ['#d9cfee', '#e9e2f7', '#6a46d4', '#241c3b'], color: '#d9cfee' },
  { id: 'kontrast', name: L('Kontrast', "Contrast"), prev: ['#000000', '#141414', '#ffd400', '#ffffff'], color: '#000000' },
];

const KEY = 'tt-theme';

export function currentTheme(): string {
  try {
    return localStorage.getItem(KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

export function applyTheme(id: string): void {
  const t = THEMES.find((x) => x.id === id) ?? THEMES[0];
  const html = document.documentElement;
  if (html.dataset.themeReady) {
    html.classList.add('theme-fading');
    clearTimeout((applyTheme as unknown as { _t?: number })._t);
    (applyTheme as unknown as { _t?: number })._t = window.setTimeout(() => html.classList.remove('theme-fading'), 500);
  }
  html.dataset.themeReady = '1';
  if (t.id === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t.id;
  try {
    localStorage.setItem(KEY, t.id);
  } catch {
    /* privater Modus o. Ä. – Design gilt dann nur bis zum Neuladen */
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.color);
  window.dispatchEvent(new CustomEvent('themechange', { detail: t.id }));
}

/** Raster mit allen Designs (für Popover und Einstellungen). */
export function themeGrid(onPick?: () => void): HTMLElement {
  const grid = h('div', { class: 'theme-grid', role: 'radiogroup', 'aria-label': L('Design', "Theme") });
  const draw = () => {
    const cur = currentTheme();
    grid.replaceChildren(...THEMES.map((t) => {
      const b = h('button', { type: 'button', class: `theme-opt${t.id === cur ? ' on' : ''}`, role: 'radio', 'aria-checked': String(t.id === cur), onclick: () => {
        applyTheme(t.id);
        draw();
        onPick?.();
      } },
        h('span', { class: 'theme-prev', style: `background:${t.prev[0]}` },
          h('i', { style: `background:${t.prev[1]}` }), h('i', { style: `background:${t.prev[1]}` }), h('i', { style: `background:${t.prev[2]}` })),
        h('span', {}, t.name));
      return b;
    }));
  };
  draw();
  window.addEventListener('themechange', () => grid.isConnected && draw());
  return grid;
}

/** Knopf in der Kopfzeile, öffnet die Design-Auswahl. */
export function mountThemeButton(): void {
  const btn = document.getElementById('theme-btn')!;
  let pop: HTMLElement | null = null;
  const close = () => {
    pop?.remove();
    pop = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc);
  };
  const outside = (e: Event) => {
    if (pop && !pop.contains(e.target as Node) && !btn.contains(e.target as Node)) close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
      btn.focus();
    }
  };
  btn.addEventListener('click', () => {
    if (pop) return close();
    pop = h('div', { class: 'theme-pop', role: 'dialog', 'aria-label': L('Design wählen', "Choose theme") }, h('h3', {}, L('Design wählen', "Choose theme")), themeGrid(), effectsToggle());
    document.body.append(pop);
    btn.setAttribute('aria-expanded', 'true');
    (pop.querySelector('.theme-opt.on') as HTMLElement | null)?.focus();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc);
  });
}

/** Schnellwahl-Dropdown in der Kopfzeile (auf jeder Seite sichtbar). */
export function mountThemeSelect(): void {
  const sel = document.getElementById('theme-select') as HTMLSelectElement;
  const dot = document.querySelector('.theme-quick .theme-dot') as HTMLElement;
  sel.replaceChildren(...THEMES.map((t) => h('option', { value: t.id }, t.name)));
  const sync = () => {
    const cur = currentTheme();
    sel.value = cur;
    const t = THEMES.find((x) => x.id === cur) ?? THEMES[0];
    dot.style.background = `${t.prev[0].startsWith('linear') || t.prev[0].startsWith('radial') ? '' : t.prev[0]}`;
    dot.style.backgroundImage = `linear-gradient(135deg, ${t.prev[2]} 0 50%, ${t.prev[0].includes('gradient') ? t.prev[1] : t.prev[0]} 50% 100%)`;
  };
  sel.addEventListener('change', () => applyTheme(sel.value));
  window.addEventListener('themechange', sync);
  sync();
}

const FX_KEY = 'tt-fx';
export function effectsOn(): boolean {
  try {
    return localStorage.getItem(FX_KEY) !== 'off';
  } catch {
    return true;
  }
}
export function setEffects(on: boolean): void {
  if (on) delete document.documentElement.dataset.fx;
  else document.documentElement.dataset.fx = 'off';
  try {
    localStorage.setItem(FX_KEY, on ? 'on' : 'off');
  } catch {
    /* egal */
  }
  window.dispatchEvent(new CustomEvent('fxchange'));
}

/** Schalter „Animationen & Effekte“. */
export function effectsToggle(): HTMLElement {
  const cb = h('input', { type: 'checkbox', onchange: () => setEffects(cb.checked) });
  cb.checked = effectsOn();
  window.addEventListener('fxchange', () => (cb.checked = effectsOn()));
  return h('label', { class: 'fx-toggle' }, cb, h('span', {}, L('Animationen & Effekte', "Animations & effects")));
}
