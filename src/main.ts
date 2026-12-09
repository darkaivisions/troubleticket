import { L, translateStatic } from './i18n';
import './styles.css';
import './themes.css';
import './effects.css';
import './app.css';
import { applyTheme, currentTheme, mountThemeButton, mountThemeSelect } from './themes';
import { mountSidebar } from './sidebar';
import { keyLabel, renderBackupStatus, renderSyncStatus, toast } from './ui';
import { initSync, onSyncStatus } from './io/sync';
import { initBackups, onBackupStatus } from './io/backup';
import { render, route, setGuard } from './router';
import { db } from './db/schema';
import { getSettings } from './db/seed';
import { me, onSession, refreshSession, restoreSession } from './logic/session';
import { runTimeRules } from './logic/rules';
import { dashboardView } from './views/dashboard';
import { ticketsView } from './views/tickets';
import { ticketView } from './views/ticket';
import { boardView } from './views/board';
import { newTicketView } from './views/newTicket';
import { settingsView, timeRulesOn } from './views/settings';
import { adminView } from './views/admin/index';
import { loginView } from './views/login';
import { mountPalette } from './components/commandPalette';
import { mountTopbar, refreshTopbar } from './components/topbar';

route('dashboard', dashboardView);
route('tickets', ticketsView);
route('ticket', ticketView);
route('board', boardView);
route('neu', newTicketView);
route('admin', adminView);
route('einstellungen', settingsView);
setGuard(() => (me() ? null : loginView));

// ---------- Minimal-Ansicht: nur „Meine Tickets“, Neu, Einstellungen ----------
const VIEW_KEY = 'tt-view';
const isMinimal = () => document.documentElement.dataset.view === 'minimal';
function mountViewToggle(): void {
  const btn = document.getElementById('view-toggle')!;
  const sync = () => {
    btn.setAttribute('aria-pressed', String(isMinimal()));
    btn.title = isMinimal() ? L(`Zur vollen Ansicht (${keyLabel('alt', 'M')})`, `Full view (${keyLabel('alt', 'M')})`) : L(`Minimal: nur meine Tickets (${keyLabel('alt', 'M')})`, `Minimal: just my tickets (${keyLabel('alt', 'M')})`);
  };
  const toggle = () => {
    const on = !isMinimal();
    if (on) document.documentElement.dataset.view = 'minimal';
    else delete document.documentElement.dataset.view;
    try {
      localStorage.setItem(VIEW_KEY, on ? 'minimal' : 'full');
    } catch {
      /* egal */
    }
    sync();
    if (on && !location.hash.startsWith('#/ticket')) location.hash = '#/tickets/mine';
    else void render();
  };
  btn.addEventListener('click', toggle);
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyM') {
      e.preventDefault();
      toggle();
    }
  });
  sync();
}

async function applyBrand() {
  const s = await getSettings();
  const b = document.getElementById('brand-name');
  if (b) b.textContent = s.teamName || 'TroubleTicket';
  document.title = s.teamName ? `${s.teamName} · TroubleTicket` : 'TroubleTicket';
}

(async () => {
  translateStatic();
  applyTheme(currentTheme());
  mountThemeButton();
  mountThemeSelect();
  mountSidebar();
  mountViewToggle();
  mountPalette();
  mountTopbar();
  const app = document.getElementById('app')!;
  try {
    await db.open();
  } catch (e) {
    console.error(e);
    app.innerHTML = '';
    app.append(Object.assign(document.createElement('div'), {
      className: 'card',
      textContent: L(`Dieser Browser erlaubt der App keinen Speicher (privates Fenster? Safari mit lokaler Datei?). Bitte in Chrome oder Edge in einem normalen Fenster öffnen. (${(e as Error).message})`, `This browser does not allow the app to store data (private window? Safari with a local file?). Please open it in Chrome or Edge in a normal window. (${(e as Error).message})`),
    }));
    return;
  }
  await restoreSession();
  onSession(() => {
    void refreshTopbar();
  });
  await initBackups();
  onBackupStatus(renderBackupStatus);
  await applyBrand();
  await refreshTopbar();
  await render();
  onSyncStatus(renderSyncStatus);

  // Änderungen von anderen Geräten anzeigen – aber nie mitten in eine Eingabe hinein neu zeichnen
  let pendingRender = false;
  const typing = () => !!document.activeElement?.closest('#app input, #app select, #app textarea, dialog');
  window.addEventListener('cloudsync-pulled', async () => {
    toast(L('Änderungen aus dem Team übernommen', 'Changes from the team applied'));
    await refreshSession();
    await applyBrand();
    await refreshTopbar();
    if (typing()) pendingRender = true;
    else void render();
  });
  document.addEventListener('focusout', () => setTimeout(() => {
    if (pendingRender && !typing()) {
      pendingRender = false;
      void render();
    }
  }, 300));
  // Glocke aktuell halten (eigene Änderungen)
  let bellTimer: ReturnType<typeof setTimeout>;
  const { default: Dexie } = await import('dexie');
  Dexie.on('storagemutated', () => {
    clearTimeout(bellTimer);
    bellTimer = setTimeout(() => void refreshTopbar(), 800);
  });

  await initSync();

  // Zeitgesteuerte Regeln (SLA, Stillstand, täglich) – minütlich
  const tick = async () => {
    if (!me() || !(await timeRulesOn())) return;
    try {
      const n = await runTimeRules(db);
      if (n && !typing()) void render();
    } catch (e) {
      console.error('Zeitregeln', e);
    }
  };
  setTimeout(() => void tick(), 5_000);
  setInterval(() => void tick(), 60_000);

  const { maybeStartSetup } = await import('./views/setupWizard');
  await maybeStartSetup();
})();
