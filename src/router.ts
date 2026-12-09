export type View = (root: HTMLElement, params: string[]) => Promise<void> | void;

const routes = new Map<string, View>();
/** Für Ansichten, die zu einem anderen Menüpunkt gehören (z. B. ein einzelnes Ticket → „Tickets“). */
const navAlias: Record<string, string> = { ticket: 'tickets' };
let guard: (() => View | null) | null = null;

export function route(name: string, view: View) {
  routes.set(name, view);
}
/** Vor jeder Ansicht prüfen (z. B. Anmeldung) – liefert eine Ersatzansicht oder null. */
export function setGuard(fn: () => View | null) {
  guard = fn;
}

export function navigate(hash: string) {
  if (location.hash === hash) void render();
  else location.hash = hash;
}

export const currentRoute = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);

let seq = 0;
export async function render() {
  const [name = 'dashboard', ...params] = currentRoute();
  const blocked = guard?.() ?? null;
  const view = blocked ?? routes.get(name) ?? routes.get('dashboard')!;
  const navKey = blocked ? '' : routes.has(name) ? navAlias[name] ?? name : 'dashboard';
  let label = '';
  document.querySelectorAll<HTMLAnchorElement>('#nav a, #mini-nav a').forEach((a) => {
    const on = a.dataset.route === navKey;
    a.classList.toggle('active', on);
    if (on) {
      a.setAttribute('aria-current', 'page');
      if (!label) label = a.querySelector('.lbl')?.textContent ?? '';
    } else a.removeAttribute('aria-current');
  });
  const title = document.getElementById('page-title');
  if (title) title.textContent = label;
  const root = document.getElementById('app')!;
  const my = ++seq;
  const frag = document.createElement('div');
  await view(frag, params);
  if (my !== seq) return; // schnellere Navigation hat überholt
  const scroll = name === lastName ? window.scrollY : 0;
  lastName = name;
  root.replaceChildren(...frag.childNodes);
  window.scrollTo(0, scroll);
  root.classList.remove('enter');
  if (!scroll) {
    void root.offsetWidth; // Animation neu starten
    root.classList.add('enter');
  }
}
let lastName = '';

window.addEventListener('hashchange', () => void render());
