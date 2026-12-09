import { L } from './i18n';
// Seitenleiste: am PC ein-/ausklappbar (wird gemerkt), am Handy als ausfahrbares Menü.
const KEY = 'tt-side';
const mobile = () => window.matchMedia('(max-width: 640px)').matches;

export function mountSidebar(): void {
  const html = document.documentElement;
  const menu = document.getElementById('menu-btn')!;
  const collapse = document.getElementById('side-collapse')!;
  const backdrop = document.getElementById('side-backdrop')!;
  const sidebar = document.getElementById('sidebar')!;

  const setCollapsed = (c: boolean) => {
    if (c) html.dataset.side = 'collapsed';
    else delete html.dataset.side;
    try {
      localStorage.setItem(KEY, c ? 'collapsed' : 'open');
    } catch {
      /* egal */
    }
    sync();
  };
  const setDrawer = (open: boolean) => {
    html.classList.toggle('side-open', open);
    backdrop.hidden = !open;
    sync();
    if (open) (sidebar.querySelector('nav a.active') as HTMLElement | null)?.focus();
  };
  const sync = () => {
    const expanded = mobile() ? html.classList.contains('side-open') : html.dataset.side !== 'collapsed';
    menu.setAttribute('aria-expanded', String(expanded));
    const label = expanded ? L('Seitenleiste einklappen', "Collapse sidebar") : L('Seitenleiste ausklappen', "Expand sidebar");
    collapse.title = label;
    collapse.setAttribute('aria-label', label);
    const lbl = collapse.querySelector('.lbl');
    if (lbl) lbl.textContent = expanded ? L('Einklappen', "Collapse") : L('Ausklappen', "Expand");
  };

  menu.addEventListener('click', () => (mobile() ? setDrawer(!html.classList.contains('side-open')) : setCollapsed(html.dataset.side !== 'collapsed')));
  collapse.addEventListener('click', () => setCollapsed(html.dataset.side !== 'collapsed'));
  backdrop.addEventListener('click', () => setDrawer(false));
  sidebar.addEventListener('click', (e) => {
    if (mobile() && (e.target as Element).closest('nav a')) setDrawer(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && html.classList.contains('side-open')) {
      setDrawer(false);
      menu.focus();
    }
    // Strg/Cmd + B klappt die Leiste ein/aus
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyB' && !mobile()) {
      e.preventDefault();
      setCollapsed(html.dataset.side !== 'collapsed');
    }
  });
  window.matchMedia('(max-width: 640px)').addEventListener('change', () => setDrawer(false));
  sync();
}
