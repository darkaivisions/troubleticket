// Grafischer Workflow-Editor (reines SVG, kein Framework):
//  - Status-Knoten verschieben (ziehen), Hintergrund ziehen = verschieben, Mausrad = zoomen
//  - Übergang anlegen: vom Griff ● rechts am Knoten auf einen anderen Knoten ziehen
//  - Klick auf Knoten/Pfeil öffnet die Eigenschaften rechts; Entf löscht, Strg+Z macht rückgängig
//  - Übergangstabelle darunter als Tastatur-Alternative
import { L } from '../i18n';
import { h } from '../ui';
import type { Role, StatusCategory, WfStatus, WfTransition, Workflow } from '../db/schema';
import { autoLayout, CATEGORY_NAMES, slugId, statusOf, validateWorkflow } from '../logic/workflow';
import { ROLES } from '../logic/permissions';
import { select } from './bits';

const NS = 'http://www.w3.org/2000/svg';
const W = 168;
const H = 54;
const svgEl = (tag: string, attrs: Record<string, string | number> = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el as SVGElement;
};

type Sel = { kind: 'status'; id: string } | { kind: 'tr'; id: string } | null;

export interface EditorApi {
  el: HTMLElement;
  get(): Workflow;
}

export function workflowEditor(initial: Workflow, fieldOptions: [string, string][], onChange: (wf: Workflow) => void): EditorApi {
  let wf: Workflow = structuredClone(initial);
  let sel: Sel = null;
  const history: string[] = [];
  const view = { x: 20, y: 20, k: 1 };

  const svg = svgEl('svg', { class: 'wf-canvas', role: 'application', 'aria-label': L('Workflow-Diagramm', 'Workflow diagram'), tabindex: 0 }) as SVGSVGElement;
  const defs = svgEl('defs');
  defs.innerHTML = '<marker id="wf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="currentColor"/></marker><marker id="wf-arrow-sel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="var(--accent)"/></marker>';
  const vp = svgEl('g', { class: 'vp' });
  svg.append(defs, vp);
  const side = h('div', { class: 'wf-side' });
  const issues = h('div', { class: 'wf-issues' });
  const table = h('div', { class: 'wf-table' });
  const undoBtn = h('button', { class: 'small', title: L('Rückgängig (Strg+Z)', 'Undo (Ctrl+Z)'), onclick: () => undo() }, L('↶ Rückgängig', '↶ Undo')) as HTMLButtonElement;
  const toolbar = h('div', { class: 'wf-toolbar row' },
    h('button', { class: 'small primary', onclick: () => addStatus() }, L('+ Status', '+ Status')),
    h('button', { class: 'small', onclick: () => mutate(() => (wf = autoLayout(wf))), title: L('Status automatisch anordnen', 'Arrange statuses automatically') }, L('Anordnen', 'Arrange')),
    undoBtn,
    h('span', { class: 'spacer' }),
    h('button', { class: 'small ghost', 'aria-label': L('Verkleinern', 'Zoom out'), onclick: () => zoom(1 / 1.2) }, '−'),
    h('button', { class: 'small ghost', onclick: () => fit() }, L('Einpassen', 'Fit')),
    h('button', { class: 'small ghost', 'aria-label': L('Vergrößern', 'Zoom in'), onclick: () => zoom(1.2) }, '+'));
  const el = h('div', { class: 'wf-editor' }, toolbar, h('div', { class: 'wf-stage' }, h('div', { class: 'wf-canvas-wrap' }, svg), side), issues, table);

  // ---------- Änderungen ----------
  /** light = Eigenschaften-Panel nicht neu aufbauen (Tippen im Namensfeld behält den Fokus) */
  const mutate = (fn: () => void, record = true, light = false) => {
    if (record) {
      history.push(JSON.stringify(wf));
      if (history.length > 80) history.shift();
    }
    fn();
    draw(light);
    onChange(structuredClone(wf));
  };
  const undo = () => {
    const prev = history.pop();
    if (!prev) return;
    wf = JSON.parse(prev);
    if (sel && !(sel.kind === 'status' ? statusOf(wf, sel.id) : wf.transitions.some((t) => t.id === sel!.id))) sel = null;
    draw();
    onChange(structuredClone(wf));
  };
  const addStatus = () => {
    const name = L('Neuer Status', 'New status');
    const id = slugId(name, wf.statuses.map((s) => s.id));
    const maxX = Math.max(0, ...wf.statuses.map((s) => s.x));
    mutate(() => wf.statuses.push({ id, name, category: 'open', x: maxX + 220, y: 60 }));
    sel = { kind: 'status', id };
    draw();
    (side.querySelector('input') as HTMLInputElement | null)?.select();
  };
  const addTransition = (from: string, to: string) => {
    if (from === to) return;
    const existing = wf.transitions.find((t) => t.from === from && t.to === to);
    if (existing) {
      sel = { kind: 'tr', id: existing.id };
      return draw();
    }
    const ids = new Set(wf.transitions.map((t) => t.id));
    let id = `${from === '*' ? 'any' : from}-${to}`;
    for (let i = 2; ids.has(id); i++) id = `${from}-${to}-${i}`;
    mutate(() => wf.transitions.push({ id, from, to, name: statusOf(wf, to)?.name ?? to, roles: [], requiredFields: [] }));
    sel = { kind: 'tr', id };
    draw();
  };
  const removeSel = () => {
    if (!sel) return;
    if (sel.kind === 'tr') {
      const id = sel.id;
      mutate(() => (wf.transitions = wf.transitions.filter((t) => t.id !== id)));
    } else {
      const id = sel.id;
      if (wf.statuses.length <= 1 || id === wf.initial) return;
      mutate(() => {
        wf.statuses = wf.statuses.filter((s) => s.id !== id);
        wf.transitions = wf.transitions.filter((t) => t.from !== id && t.to !== id);
      });
    }
    sel = null;
    draw();
  };

  // ---------- Koordinaten ----------
  const toWorld = (e: PointerEvent | WheelEvent) => {
    const r = svg.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k };
  };
  const applyView = () => vp.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  const zoom = (f: number, cx?: number, cy?: number) => {
    const r = svg.getBoundingClientRect();
    const px = cx ?? r.width / 2;
    const py = cy ?? r.height / 2;
    const k = Math.min(2.5, Math.max(0.3, view.k * f));
    view.x = px - ((px - view.x) / view.k) * k;
    view.y = py - ((py - view.y) / view.k) * k;
    view.k = k;
    applyView();
  };
  const fit = () => {
    const r = svg.getBoundingClientRect();
    if (!wf.statuses.length || !r.width) return;
    const minX = Math.min(...wf.statuses.map((s) => s.x)) - 40;
    const minY = Math.min(...wf.statuses.map((s) => s.y)) - 40;
    const maxX = Math.max(...wf.statuses.map((s) => s.x + W)) + 40;
    const maxY = Math.max(...wf.statuses.map((s) => s.y + H)) + 40;
    view.k = Math.min(1.4, r.width / (maxX - minX), r.height / (maxY - minY));
    view.x = -minX * view.k + (r.width - (maxX - minX) * view.k) / 2;
    view.y = -minY * view.k + (r.height - (maxY - minY) * view.k) / 2;
    applyView();
  };

  // ---------- Zeichnen ----------
  const center = (s: WfStatus) => ({ x: s.x + W / 2, y: s.y + H / 2 });
  /** Schnittpunkt der Linie vom Mittelpunkt in Richtung (dx,dy) mit dem Rechteck */
  const edgePoint = (s: WfStatus, dx: number, dy: number) => {
    const c = center(s);
    const tx = dx ? (W / 2 + 4) / Math.abs(dx) : Infinity;
    const ty = dy ? (H / 2 + 4) / Math.abs(dy) : Infinity;
    const t = Math.min(tx, ty);
    return { x: c.x + dx * t, y: c.y + dy * t };
  };

  const drawEdge = (t: WfTransition, layer: SVGElement) => {
    const a = statusOf(wf, t.from);
    const b = statusOf(wf, t.to);
    if (!a || !b) return;
    const ca = center(a);
    const cb = center(b);
    const len = Math.hypot(cb.x - ca.x, cb.y - ca.y) || 1;
    const ux = (cb.x - ca.x) / len;
    const uy = (cb.y - ca.y) / len;
    const twoWay = wf.transitions.some((o) => o.from === t.to && o.to === t.from);
    const off = twoWay ? 18 : 0;
    // Normale (für gegenläufige Pfeile seitlich versetzt)
    const nx = -uy * off;
    const ny = ux * off;
    const p1 = edgePoint(a, ux, uy);
    const p2 = edgePoint(b, -ux, -uy);
    const s1 = { x: p1.x + nx, y: p1.y + ny };
    const s2 = { x: p2.x + nx, y: p2.y + ny };
    const mid = { x: (s1.x + s2.x) / 2 + nx * 0.6, y: (s1.y + s2.y) / 2 + ny * 0.6 };
    const d = `M${s1.x} ${s1.y} Q${mid.x} ${mid.y} ${s2.x} ${s2.y}`;
    const on = sel?.kind === 'tr' && sel.id === t.id;
    const g = svgEl('g', { class: `wf-edge${on ? ' sel' : ''}`, 'data-id': t.id });
    g.append(
      svgEl('path', { d, class: 'line', 'marker-end': `url(#${on ? 'wf-arrow-sel' : 'wf-arrow'})` }),
      svgEl('path', { d, class: 'hit' }),
    );
    const lx = (s1.x + 2 * mid.x + s2.x) / 4;
    const ly = (s1.y + 2 * mid.y + s2.y) / 4;
    const label = svgEl('text', { x: lx, y: ly - 5, 'text-anchor': 'middle', class: 'label' });
    label.textContent = t.name + (t.roles.length ? ' 👤' : '') + (t.requireComment || t.requiredFields.length ? ' ✎' : '');
    g.append(label);
    g.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      sel = { kind: 'tr', id: t.id };
      draw();
    });
    layer.append(g);
  };

  const drawNode = (s: WfStatus, layer: SVGElement) => {
    const on = sel?.kind === 'status' && sel.id === s.id;
    const anyIn = wf.transitions.filter((t) => t.from === '*' && t.to === s.id);
    const g = svgEl('g', { class: `wf-node cat-${s.category}${on ? ' sel' : ''}${s.id === wf.initial ? ' start' : ''}`, transform: `translate(${s.x} ${s.y})`, 'data-id': s.id });
    g.append(
      svgEl('rect', { width: W, height: H, rx: 10, class: 'box' }),
      svgEl('rect', { width: 6, height: H, rx: 3, class: 'bar' }),
    );
    const name = svgEl('text', { x: 18, y: 23, class: 'name' });
    name.textContent = s.name.length > 20 ? s.name.slice(0, 19) + '…' : s.name;
    const cat = svgEl('text', { x: 18, y: 41, class: 'cat' });
    cat.textContent = CATEGORY_NAMES[s.category] + (s.id === wf.initial ? L(' · Start', ' · start') : '');
    g.append(name, cat);
    if (s.id === wf.initial) g.append(svgEl('path', { d: `M-22 ${H / 2 - 7} l12 7 -12 7z`, class: 'start-mark' }));
    if (anyIn.length) {
      const b = svgEl('text', { x: W - 10, y: 16, 'text-anchor': 'end', class: 'any' });
      b.textContent = '↺';
      const tt = svgEl('title');
      tt.textContent = L(`Von überall erreichbar: ${anyIn.map((t) => t.name).join(', ')}`, `Reachable from anywhere: ${anyIn.map((t) => t.name).join(', ')}`);
      b.append(tt);
      b.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        sel = { kind: 'tr', id: anyIn[0].id };
        draw();
      });
      g.append(b);
    }
    const handle = svgEl('circle', { cx: W, cy: H / 2, r: 7, class: 'handle' });
    const ht = svgEl('title');
    ht.textContent = L('Ziehen, um einen Übergang anzulegen', 'Drag to create a transition');
    handle.append(ht);
    g.append(handle);

    // Verschieben
    g.addEventListener('pointerdown', (e) => {
      if ((e.target as Element) === handle) return;
      e.stopPropagation();
      const start = toWorld(e);
      const ox = s.x;
      const oy = s.y;
      let moved = false;
      let recorded = false;
      g.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const p = toWorld(ev);
        const nx = Math.round((ox + p.x - start.x) / 10) * 10;
        const ny = Math.round((oy + p.y - start.y) / 10) * 10;
        if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < 3) return;
        if (!recorded) {
          history.push(JSON.stringify(wf));
          recorded = true;
        }
        moved = true;
        s.x = nx;
        s.y = ny;
        g.setAttribute('transform', `translate(${s.x} ${s.y})`);
        redrawEdges();
      };
      const up = () => {
        g.removeEventListener('pointermove', move);
        g.removeEventListener('pointerup', up);
        sel = { kind: 'status', id: s.id };
        if (moved) onChange(structuredClone(wf));
        draw();
      };
      g.addEventListener('pointermove', move);
      g.addEventListener('pointerup', up);
    });

    // Verbinden
    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const tmp = svgEl('path', { class: 'wf-temp', 'marker-end': 'url(#wf-arrow-sel)' });
      vp.append(tmp);
      const from = { x: s.x + W, y: s.y + H / 2 };
      svg.classList.add('connecting');
      const move = (ev: PointerEvent) => {
        const p = toWorld(ev);
        tmp.setAttribute('d', `M${from.x} ${from.y} L${p.x} ${p.y}`);
        svg.querySelectorAll('.wf-node').forEach((n) => n.classList.toggle('target', n !== g && n.contains(document.elementFromPoint(ev.clientX, ev.clientY))));
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        svg.classList.remove('connecting');
        tmp.remove();
        const target = (document.elementFromPoint(ev.clientX, ev.clientY) as Element | null)?.closest('.wf-node') as SVGElement | null;
        svg.querySelectorAll('.wf-node.target').forEach((n) => n.classList.remove('target'));
        if (target && target !== g) addTransition(s.id, target.dataset.id!);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    layer.append(g);
  };

  let edgeLayer = svgEl('g');
  const redrawEdges = () => {
    const nl = svgEl('g', { class: 'edges' });
    for (const t of wf.transitions) if (t.from !== '*') drawEdge(t, nl);
    edgeLayer.replaceWith(nl);
    edgeLayer = nl;
  };

  const draw = (light = false) => {
    vp.replaceChildren();
    edgeLayer = svgEl('g', { class: 'edges' });
    vp.append(edgeLayer);
    for (const t of wf.transitions) if (t.from !== '*') drawEdge(t, edgeLayer);
    const nodes = svgEl('g', { class: 'nodes' });
    for (const s of wf.statuses) drawNode(s, nodes);
    vp.append(nodes);
    applyView();
    undoBtn.disabled = !history.length;
    if (!light) drawSide();
    drawIssues();
    drawTable();
  };

  // ---------- Hintergrund: verschieben & zoomen ----------
  svg.addEventListener('pointerdown', (e) => {
    sel = null;
    draw();
    const sx = e.clientX - view.x;
    const sy = e.clientY - view.y;
    svg.setPointerCapture(e.pointerId);
    svg.classList.add('panning');
    const move = (ev: PointerEvent) => {
      view.x = ev.clientX - sx;
      view.y = ev.clientY - sy;
      applyView();
    };
    const up = () => {
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      svg.classList.remove('panning');
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
  });
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  el.addEventListener('keydown', (e) => {
    if ((e.target as Element).closest('input, select, textarea')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undo();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
      e.preventDefault();
      removeSel();
    }
  });

  // ---------- Eigenschaften ----------
  const drawSide = () => {
    if (!sel) {
      side.replaceChildren(
        h('h3', {}, L('So geht’s', 'How it works')),
        h('ul', { class: 'help' },
          h('li', {}, L('Knoten ziehen = verschieben', 'Drag a node to move it')),
          h('li', {}, L('Vom Punkt ● rechts am Status auf einen anderen Status ziehen = Übergang', 'Drag from the dot ● on the right of a status onto another status = transition')),
          h('li', {}, L('Klick auf Status oder Pfeil = bearbeiten', 'Click a status or arrow = edit')),
          h('li', {}, L('Hintergrund ziehen = Ansicht verschieben, Mausrad = Zoom', 'Drag background = pan, mouse wheel = zoom')),
          h('li', {}, L('Entf = löschen, Strg+Z = rückgängig', 'Del = delete, Ctrl+Z = undo'))),
        h('div', { class: 'legend-cats' }, ...(Object.keys(CATEGORY_NAMES) as StatusCategory[]).map((c) => h('span', {}, h('i', { class: `dot cat-${c}` }), CATEGORY_NAMES[c]))));
      return;
    }
    if (sel.kind === 'status') {
      const s = statusOf(wf, sel.id)!;
      const name = h('input', { value: s.name }) as HTMLInputElement;
      name.addEventListener('input', () => {
        const v = name.value;
        mutate(() => (s.name = v), false, true);
      });
      name.addEventListener('focus', () => history.push(JSON.stringify(wf)), { once: true });
      side.replaceChildren(
        h('h3', {}, L('Status', 'Status')),
        h('label', { class: 'field' }, L('Name', 'Name'), name),
        h('label', { class: 'field' }, L('Kategorie', 'Category'), select<StatusCategory>((Object.keys(CATEGORY_NAMES) as StatusCategory[]).map((c) => [c, CATEGORY_NAMES[c]]), s.category, (v) => mutate(() => (s.category = v)))),
        h('p', { class: 'muted small' }, L('Die Kategorie steuert Dashboard, Filter und SLA: „Wartend“ hält die Lösungsuhr an, „Erledigt“ beendet sie.', 'The category drives dashboard, filters and SLA: “Waiting” pauses the resolution clock, “Done” stops it.')),
        h('p', { class: 'muted small' }, 'ID: ', h('code', {}, s.id)),
        s.id === wf.initial ? h('p', { class: 'ok-ink small' }, L('▶ Startstatus neuer Tickets', '▶ Start status of new tickets')) : h('button', { class: 'small', onclick: () => mutate(() => (wf.initial = s.id)) }, L('▶ Als Start festlegen', '▶ Make start status')),
        h('button', { class: 'small', onclick: () => addTransition('*', s.id) }, L('↺ Von überall erreichbar machen', '↺ Make reachable from anywhere')),
        h('hr'),
        h('button', { class: 'small ghost danger-ink', disabled: s.id === wf.initial || wf.statuses.length <= 1, onclick: removeSel }, L('Status löschen', 'Delete status')));
      return;
    }
    const t = wf.transitions.find((x) => x.id === sel!.id)!;
    const name = h('input', { value: t.name }) as HTMLInputElement;
    name.addEventListener('focus', () => history.push(JSON.stringify(wf)), { once: true });
    name.addEventListener('input', () => {
      const v = name.value;
      mutate(() => (t.name = v), false, true);
    });
    const statusOpts = wf.statuses.map((s) => [s.id, s.name] as [string, string]);
    const roleBox = (r: Role) => {
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
      cb.checked = t.roles.includes(r);
      cb.addEventListener('change', () => mutate(() => (t.roles = cb.checked ? [...t.roles, r] : t.roles.filter((x) => x !== r))));
      return h('label', { class: 'check' }, cb, h('span', {}, ROLES[r].name));
    };
    const reqBox = ([id, label]: [string, string]) => {
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
      cb.checked = t.requiredFields.includes(id);
      cb.addEventListener('change', () => mutate(() => (t.requiredFields = cb.checked ? [...t.requiredFields, id] : t.requiredFields.filter((x) => x !== id))));
      return h('label', { class: 'check' }, cb, h('span', {}, label));
    };
    const flag = (key: 'requireComment' | 'assignSelf', label: string) => {
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
      cb.checked = !!t[key];
      cb.addEventListener('change', () => mutate(() => (t[key] = cb.checked || undefined)));
      return h('label', { class: 'check' }, cb, h('span', {}, label));
    };
    side.replaceChildren(
      h('h3', {}, L('Übergang', 'Transition')),
      h('label', { class: 'field' }, L('Beschriftung (Knopf)', 'Label (button)'), name),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, L('von', 'from'), select<string>([['*', L('↺ überall', '↺ anywhere')], ...statusOpts], t.from, (v) => mutate(() => (t.from = v)))),
        h('label', { class: 'field' }, L('nach', 'to'), select<string>(statusOpts, t.to, (v) => mutate(() => (t.to = v))))),
      h('fieldset', {}, h('legend', {}, L('Wer darf?', 'Who may?')), ...(['agent', 'reporter', 'admin'] as Role[]).map(roleBox), h('p', { class: 'muted small' }, L('Nichts angehakt = Bearbeiter und Admins. Melder nur bei eigenen Tickets.', 'Nothing checked = agents and admins. Reporters only on own tickets.'))),
      h('fieldset', {}, h('legend', {}, L('Voraussetzungen', 'Requirements')), flag('requireComment', L('Kommentar erforderlich', 'Comment required')), ...fieldOptions.map(reqBox)),
      h('fieldset', {}, h('legend', {}, L('Automatisch', 'Automatic')), flag('assignSelf', L('Ausführenden zuweisen, falls niemand zugewiesen', 'Assign the acting user if unassigned'))),
      h('hr'),
      h('button', { class: 'small ghost danger-ink', onclick: removeSel }, L('Übergang löschen', 'Delete transition')));
  };

  const drawIssues = () => {
    const v = validateWorkflow(wf);
    issues.replaceChildren(...v.errors.map((e) => h('div', { class: 'issue err' }, '✕ ', e)), ...v.warnings.map((w) => h('div', { class: 'issue warn' }, '⚠ ', w)));
    if (!v.errors.length && !v.warnings.length) issues.append(h('div', { class: 'issue ok' }, L('✓ Workflow ist vollständig', '✓ Workflow is complete')));
  };

  const drawTable = () => {
    const name = (id: string) => (id === '*' ? L('↺ überall', '↺ anywhere') : statusOf(wf, id)?.name ?? id);
    let from = wf.statuses[0]?.id ?? '';
    let to = wf.statuses[1]?.id ?? from;
    table.replaceChildren(
      h('details', {},
        h('summary', {}, L(`Übergänge als Liste (${wf.transitions.length})`, `Transitions as list (${wf.transitions.length})`)),
        h('table', { class: 'admin-table' }, h('tbody', {}, ...wf.transitions.map((t) => h('tr', { class: sel?.kind === 'tr' && sel.id === t.id ? 'sel' : '' },
          h('td', {}, name(t.from)), h('td', {}, '→'), h('td', {}, name(t.to)), h('td', {}, h('button', { class: 'link', onclick: () => {
            sel = { kind: 'tr', id: t.id };
            draw();
          } }, t.name)))))),
        h('div', { class: 'row add-row' },
          select<string>([['*', L('↺ überall', '↺ anywhere')], ...wf.statuses.map((s) => [s.id, s.name] as [string, string])], from, (v) => (from = v)),
          '→',
          select<string>(wf.statuses.map((s) => [s.id, s.name] as [string, string]), to, (v) => (to = v)),
          h('button', { class: 'small', onclick: () => addTransition(from, to) }, L('+ Übergang', '+ Transition')))));
  };

  draw();
  requestAnimationFrame(() => fit());
  return { el, get: () => structuredClone(wf) };
}
