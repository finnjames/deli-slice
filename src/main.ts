import './ui/style.css';
import { parseSTL, writeBinarySTL } from './core/stl';
import { parse3MF, write3MF } from './core/threemf';
import { computeFaceData, indexMesh, bbox, type FaceData, type IndexedMesh, type BBox, type Vec3 } from './core/mesh';
import { detectBase, baseMask, bedContact, type BaseDetection } from './core/base';
import {
  classifyFaces, rank, scores, paretoFront, DEFAULT_SETTINGS, DEFAULT_SWEEP, DEFAULT_WEIGHTS,
  type FeatureAxes, type OrientationResult, type Settings, type Weights,
} from './core/analysis';
import { featureAxes, selectBox, CentroidGrid, MAX_FEATURES } from './core/features';
import { infoBtn, setupInfo } from './ui/info';
import { describeLean, orientWith, slicerWorldAngles, validLabels, type AxisName, type LeanLabels } from './core/orient';
import { Viewer, FEATURE_COLORS, CLASS_COLORS } from './ui/viewer';
import { labelFont, labelOutline, extrudeLabel } from './ui/label';
import { labelFrame, baseCenter, undersideSpan, labelThickness, placeLabel, type LabelMode } from './core/label';
import { effectiveTheme, onThemeChange, toggleTheme } from './ui/theme';
import type { WorkerRequest, WorkerResponse } from './worker/sweep.worker';
import type { GeoRequest, GeoResponse } from './worker/geometry.worker';
import type { Adjacency } from './core/adjacency';
import { growSelection, DEFAULT_THIN, DEFAULT_SEGMENT, type ThinPart, type Segmentation } from './core/parts';
import type { Importance } from './core/importance';

// ---------------- state ----------------

interface FeatureSlot {
  name: string;
  axes: FeatureAxes | null;
  faces: number;
}

interface Model {
  name: string;
  positions: Float32Array;
  fd: FaceData;
  im: IndexedMesh;
  bb: BBox;
  detected: BaseDetection;
  grid: CentroidGrid;
}

const state = {
  model: null as Model | null,
  settings: { ...DEFAULT_SETTINGS } as Settings,
  featureBits: new Uint8Array(0),
  features: Array.from({ length: MAX_FEATURES }, (_, i): FeatureSlot => ({ name: `Feature ${i + 1}`, axes: null, faces: 0 })),
  /** How many feature slots are shown; “Add feature” raises it, up to MAX_FEATURES. */
  featureCount: 0,
  /** The feature being painted (null = not painting; clicks and drags orbit). */
  activeFeature: 0,
  painting: false,
  weights: structuredClone(DEFAULT_WEIGHTS),
  labels: { front: '-X', right: '+Y' } as LeanLabels,
  rows: [] as OrientationResult[],
  /** Feature slot index for each entry in rows[i].features. */
  rowSlots: [] as number[],
  pareto: new Map<OrientationResult, boolean>(),
  score: new Map<OrientationResult, number>(),
  rankIdx: new Map<OrientationResult, number>(),
  selected: null as OrientationResult | null,
  sortKey: 'rank',
  /** Show every row instead of the first TOP_ROWS. */
  showAll: false,
  sortAsc: true,
  showFeatures: true,
  sweepId: 0,
  overlay: 'importance' as 'overhang' | 'thickness' | 'segments' | 'importance',
  /** Whether the selected-orientation metrics are expanded under “See metrics”. */
  showMetrics: false,
  /** Show every metric column; otherwise Auto hides the ones that don't drive its ranking. */
  allColumns: false,
  tool: 'orbit' as 'orbit' | 'grow' | 'segment' | 'brush',
  geo: {
    session: 0,
    adj: null as Adjacency | null,
    thickness: null as Float32Array | null,
    parts: [] as ThinPart[],
    seg: null as Segmentation | null,
    importance: null as Importance | null,
  },
  /** Faces highlighted by a candidate's Preview button. */
  preview: null as { key: string; faces: Uint32Array } | null,
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const keyOf = (r: OrientationResult) => `${r.tilt}|${r.az}`;

// ---------------- viewer ----------------

const viewer = new Viewer($('viewer'));

// ---------------- worker ----------------

let worker: Worker | null = null;
let workerBusy = false;

function newWorker(): Worker {
  const w = new Worker(new URL('./worker/sweep.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<WorkerResponse>) => onWorkerMessage(e.data);
  w.onerror = (e) => setStatus(`Sweep worker crashed: ${e.message}`);
  const m = state.model;
  if (m) {
    const msg: WorkerRequest = { type: 'load', fd: m.fd, vertices: m.im.vertices, indices: m.im.indices };
    w.postMessage(msg);
  }
  return w;
}

function onWorkerMessage(m: WorkerResponse): void {
  if (m.id !== state.sweepId) return;
  if (m.type === 'progress') {
    const p = $<HTMLProgressElement>('progress');
    p.hidden = false;
    p.value = m.done / Math.max(1, m.total);
  } else if (m.type === 'result') {
    workerBusy = false;
    $<HTMLProgressElement>('progress').hidden = true;
    state.rows = m.rows;
    setStatus(`Swept ${m.rows.length} orientations in ${(m.ms / 1000).toFixed(1)} s.`);
    afterResults();
  } else if (m.type === 'error') {
    workerBusy = false;
    $<HTMLProgressElement>('progress').hidden = true;
    setStatus(`Sweep failed: ${m.message}`);
  }
}

let sweepTimer = 0;
function scheduleSweep(delay = 350): void {
  clearTimeout(sweepTimer);
  sweepTimer = window.setTimeout(runSweep, delay);
}

/**
 * Both ranking modes use importance, which part analysis produces. Until rows carry those
 * metrics, the app shows a loading state rather than ranking by something else.
 */
function autoPending(): boolean {
  return !(state.rows.length > 0 && state.rows.every((r) => r.auto));
}

function runSweep(): void {
  const m = state.model;
  if (!m) return;
  if (!state.geo.importance) {
    // Part analysis re-runs the sweep when it finishes.
    renderPending();
    return;
  }
  if (!worker) worker = newWorker();
  else if (workerBusy) {
    worker.terminate();
    worker = newWorker();
  }
  // Compact active feature slots into bits 0..k-1 for the worker.
  const slots: number[] = [];
  const axes: FeatureAxes[] = [];
  state.features.forEach((f, i) => {
    if (f.axes) { slots.push(i); axes.push(f.axes); }
  });
  const bits = new Uint8Array(m.fd.count);
  for (let i = 0; i < bits.length; i++) {
    const b = state.featureBits[i];
    if (!b) continue;
    let o = 0;
    slots.forEach((s, k) => { if (b & (1 << s)) o |= 1 << k; });
    bits[i] = o;
  }
  state.rowSlots = slots;
  state.sweepId++;
  workerBusy = true;
  setStatus('Sweeping orientations…');
  const msg: WorkerRequest = {
    type: 'sweep', id: state.sweepId, featureBits: bits, features: axes, settings: { ...state.settings },
    options: { ...DEFAULT_SWEEP, weights: weightsForRows() },
    auto: state.geo.importance ? { weight: state.geo.importance.weight, parts: state.geo.importance.parts.map((ap) => ({ long: ap.long, weight: ap.weight })) } : null,
  };
  worker.postMessage(msg, [bits.buffer]);
}

// ---------------- loading ----------------

function setStatus(s: string): void {
  $('status').textContent = s;
}

async function loadFile(file: File): Promise<void> {
  setStatus(`Reading ${file.name}…`);
  try {
    const buf = await file.arrayBuffer();
    const positions = /\.3mf$/i.test(file.name) ? parse3MF(new Uint8Array(buf)) : parseSTL(buf);
    const fd = computeFaceData(positions);
    const im = indexMesh(positions);
    const bb = bbox(im.vertices);
    const detected = detectBase(fd, bb.min[2], bb.max[2]);
    state.model = { name: file.name.replace(/\.(stl|3mf)$/i, ''), positions, fd, im, bb, detected, grid: new CentroidGrid(fd, 1) };
    state.featureBits = new Uint8Array(fd.count);
    state.features.forEach((f) => { f.axes = null; f.faces = 0; });
    updateFeatureToggle();
    state.selected = null;
    state.rows = [];
    state.settings.baseTop = detected.top ?? bb.min[2] - 1;
    $('file-name').textContent = `${file.name} · ${fd.count.toLocaleString()} triangles · ${fmt(bb.max[0] - bb.min[0])}×${fmt(bb.max[1] - bb.min[1])}×${fmt(bb.max[2] - bb.min[2])} mm`;
    worker?.terminate();
    worker = newWorker();
    workerBusy = false;
    state.preview = null;
    setStatus('');
    setupBaseControls();
    startGeometry();
    renderFeatures();
    refreshModelView(true);
    runSweep();
  } catch (err) {
    setStatus(`Could not load ${file.name}: ${(err as Error).message}`);
    console.error(err);
  }
}

$<HTMLInputElement>('file').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) void loadFile(f);
});
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('drop-hint').hidden = false; });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop-hint').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop-hint').hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (f) void loadFile(f);
});

// ---------------- base controls ----------------

function currentBaseMask(): Uint8Array {
  const m = state.model!;
  return baseMask(m.fd, state.settings.baseTop);
}

/**
 * Range sliders draw their filled part from --fill, so they look alike in every browser. A slider
 * with data-default also draws a dot there (--def) and, while dragged, snaps to it from within
 * 3% of its range (or one step, if larger). Keyboard steps never snap, so every value stays reachable.
 */
function syncRange(el: HTMLInputElement): void {
  const min = +el.min || 0, max = el.max === '' ? 100 : +el.max;
  const frac = (v: number) => (max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) : 0);
  el.style.setProperty('--fill', `${frac(+el.value) * 100}%`);
  if (el.dataset.default !== undefined && el.dataset.default !== '') el.style.setProperty('--def', String(frac(+el.dataset.default)));
  else el.style.removeProperty('--def');
}
let rangeDragging: HTMLInputElement | null = null;
document.addEventListener('pointerdown', (e) => {
  if (e.target instanceof HTMLInputElement && e.target.type === 'range') rangeDragging = e.target;
}, true);
document.addEventListener('pointerup', () => { rangeDragging = null; }, true);
// Capture phase, so each slider's own handler already sees the snapped value.
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || el.type !== 'range') return;
  const def = el.dataset.default;
  if (el === rangeDragging && def !== undefined && def !== '') {
    const span = (+el.max || 100) - (+el.min || 0);
    const zone = Math.max(0.03 * span, +el.step || 0);
    if (Math.abs(+el.value - +def) <= zone + 1e-9) el.value = def;
  }
  syncRange(el);
}, true);

function setupBaseControls(): void {
  const m = state.model!;
  const range = $<HTMLInputElement>('base-top');
  const num = $<HTMLInputElement>('base-top-num');
  const H = m.bb.max[2] - m.bb.min[2];
  range.min = String(m.bb.min[2] - 0.01);
  range.max = String(m.bb.min[2] + 0.5 * H);
  const top = state.settings.baseTop ?? m.bb.min[2];
  range.value = String(top);
  range.dataset.default = m.detected.top !== null ? String(m.detected.top) : '';
  syncRange(range);
  num.value = top.toFixed(2);
  const d = m.detected;
  // The base-top controls only need attention when detection fails.
  $<HTMLDetailsElement>('base-adjust').open = d.top === null;
  $('base-detected').textContent = d.top !== null
    ? `Base top detected at z = ${d.top.toFixed(2)} mm (${d.flatArea.toFixed(0)} mm² flat).`
    : 'No flat base found. Raise “Base top” to mark one.';
}

let baseViewTimer = 0;
function setBaseTop(v: number): void {
  if (!Number.isFinite(v)) return;
  state.settings.baseTop = v;
  $<HTMLInputElement>('base-top').value = String(v);
  syncRange($<HTMLInputElement>('base-top'));
  $<HTMLInputElement>('base-top-num').value = v.toFixed(2);
  clearTimeout(baseViewTimer);
  baseViewTimer = window.setTimeout(() => { refreshModelView(false); rerunThin(); }, 80);
  scheduleSweep(500);
}

$<HTMLInputElement>('base-top').addEventListener('input', (e) => setBaseTop(+(e.target as HTMLInputElement).value));
$<HTMLInputElement>('base-top-num').addEventListener('change', (e) => setBaseTop(+(e.target as HTMLInputElement).value));
$('base-reset').addEventListener('click', () => {
  const m = state.model;
  if (m) setBaseTop(m.detected.top ?? m.bb.min[2] - 1);
});
document.querySelectorAll<HTMLInputElement>('input[name="base-mode"]').forEach((el) =>
  el.addEventListener('change', () => {
    state.settings.baseMode = el.value as Settings['baseMode'];
    viewer.setBaseCut(state.settings.baseMode === 'cut');
    void updateLabel();
    refreshSelectedView();
    rerunThin();
    scheduleSweep(0);
  }),
);

// ---------------- base label ----------------

const labelSettings = { text: '', mode: 'deboss' as LabelMode, cap: 4, depth: 0.6 };
/** The placed label in model coordinates, when there is one to print. */
let labelGeom: { pos: Float32Array; mode: LabelMode } | null = null;
let labelToken = 0;

async function updateLabel(): Promise<void> {
  const token = ++labelToken;
  const m = state.model;
  const s = labelSettings;
  const keep = state.settings.baseMode === 'keep';
  const text = s.text.trim();
  $('label-opts').hidden = !text;
  const note = $('label-note');
  const done = (geom: typeof labelGeom, msg: string) => {
    if (token !== labelToken) return;
    labelGeom = geom;
    viewer.setLabel(geom?.pos ?? null, s.mode);
    note.textContent = msg;
    if (state.selected) renderSelected();
  };
  if (!text) return done(null, '');
  if (!keep) return done(null, 'Labels need Keep base.');
  if (!m) return done(null, '');
  let font;
  try { font = await labelFont(); } catch (e) { return done(null, (e as Error).message); }
  if (token !== labelToken) return;
  const outline = labelOutline(font, text, s.cap);
  if (!outline) return done(null, 'osifont has none of these characters.');
  const center = baseCenter(m.fd, state.settings.baseTop);
  const frame = labelFrame(state.labels.front);
  const span = undersideSpan(m.positions, m.fd, center, frame, outline.width / 2, outline.height / 2);
  if (!span) return done(null, 'No base underside under the text.');
  const local = extrudeLabel(outline, labelThickness(s.depth, span));
  const notes: string[] = [];
  if (span.missing) notes.push('The text runs past the base. Shorten it or make it smaller.');
  if (span.hi - span.lo > 0.05) notes.push('The underside isn’t flat here, so some letters go deeper.');
  if (s.mode === 'emboss') notes.push('Embossed text lifts the base off the bed when printed flat.');
  done({ pos: placeLabel(local, center, frame, span, s.mode), mode: s.mode }, notes.join(' '));
}

$<HTMLInputElement>('label-text').addEventListener('input', (e) => { labelSettings.text = (e.target as HTMLInputElement).value; void updateLabel(); });
$<HTMLSelectElement>('label-mode').addEventListener('change', (e) => { labelSettings.mode = (e.target as HTMLSelectElement).value as LabelMode; void updateLabel(); });
for (const [id, key] of [['label-size', 'cap'], ['label-depth', 'depth']] as const) {
  $<HTMLInputElement>(id).addEventListener('change', (e) => {
    const v = +(e.target as HTMLInputElement).value;
    if (!(v > 0)) return;
    labelSettings[key] = v;
    void updateLabel();
  });
}
$('label-opts').hidden = true;

// ---------------- thresholds ----------------

// Rough-overhang angle, bed exclusion, and footprint trim are fixed at their defaults (settings review).
for (const [id, key] of [['th-support', 'supportDeg']] as const) {
  $<HTMLInputElement>(id).addEventListener('change', (e) => {
    const v = +(e.target as HTMLInputElement).value;
    if (!Number.isFinite(v)) return;
    state.settings[key] = v;
    refreshSelectedView();
    scheduleSweep(0);
  });
}

// ---------------- features ----------------

function recomputeFeature(k: number): void {
  const m = state.model;
  const f = state.features[k];
  if (!m) return;
  let faces = 0;
  for (let i = 0; i < state.featureBits.length; i++) if (state.featureBits[i] & (1 << k)) faces++;
  f.faces = faces;
  f.axes = faces > 0 ? featureAxes(f.name, m.im.vertices, m.im.indices, state.featureBits, k) : null;
}

const vecStr = (v: Vec3) => `(${v.map((x) => x.toFixed(2)).join(', ')})`;

function renderFeatures(): void {
  const host = $('features');
  // Park the paint tools first: clearing the list would otherwise take them out of the page.
  $('paint-holder').appendChild($('paint-tools'));
  host.innerHTML = '';
  state.features.slice(0, state.featureCount).forEach((f, k) => {
    const painting = state.painting && state.activeFeature === k;
    const last = k === state.featureCount - 1;
    const el = document.createElement('div');
    el.className = `feat${painting ? ' painting' : ''}`;
    const c = FEATURE_COLORS[k].map((x) => Math.round(x * 255)).join(',');
    const bb = state.model?.bb;
    const d = (i: number, hi: boolean) => (bb ? (hi ? bb.max[i] : bb.min[i]).toFixed(1) : '');
    el.innerHTML = `
      <div class="head">
        <span class="dot" style="background: rgb(${c})"></span>
        <input type="text" value="${f.name.replace(/"/g, '&quot;')}" />
        <span class="muted small">${plural(f.faces, 'face')}</span>
        <button class="small-btn paint" aria-pressed="${painting}" title="${painting ? 'Stop painting' : 'Paint faces onto this feature'}">Paint</button>
        <button class="small-btn clear">Clear</button>
        ${last ? '<button class="small-btn remove" title="Remove this feature">Remove</button>' : ''}
      </div>
      <div class="tools-slot"></div>
      <div class="axes">${f.axes
        ? `Long ${vecStr(f.axes.long)} · ${f.axes.extents[0].toFixed(1)} mm<br>Width ${vecStr(f.axes.width)} · ${f.axes.extents[1].toFixed(1)} mm<br>Thickness ${vecStr(f.axes.thick)} · ${f.axes.extents[2].toFixed(1)} mm`
        : 'Empty. Add faces with a detected part’s “Add as feature”, a click tool, or “Box selection”.'}</div>
      <details><summary class="small">Box selection ${infoBtn('Box selection', 'Selects faces inside the box, in the file’s coordinates. Replace swaps this feature’s faces for them. Add and Remove change the feature.')}</summary>
        <div class="box">
          <span></span><span class="muted">min</span><span class="muted">max</span>
          <span>x</span><input data-b="x0" type="number" step="0.5" value="${d(0, false)}" /><input data-b="x1" type="number" step="0.5" value="${d(0, true)}" />
          <span>y</span><input data-b="y0" type="number" step="0.5" value="${d(1, false)}" /><input data-b="y1" type="number" step="0.5" value="${d(1, true)}" />
          <span>z</span><input data-b="z0" type="number" step="0.5" value="${d(2, false)}" /><input data-b="z1" type="number" step="0.5" value="${d(2, true)}" />
          <span></span>
          <select data-b="mode"><option value="replace">replace</option><option value="add">add</option><option value="remove">remove</option></select>
          <button class="small-btn apply">Apply</button>
        </div>
      </details>`;
    if (painting) el.querySelector('.tools-slot')!.appendChild($('paint-tools'));
    (el.querySelector('.paint') as HTMLButtonElement).addEventListener('click', () => setPainting(painting ? null : k));
    el.querySelector<HTMLButtonElement>('.remove')?.addEventListener('click', () => {
      for (let i = 0; i < state.featureBits.length; i++) state.featureBits[i] &= ~(1 << k);
      f.name = `Feature ${k + 1}`;
      state.featureCount--;
      if (state.activeFeature === k) { state.activeFeature = 0; if (state.painting) setPainting(null, false); }
      featuresChanged(k);
      renderThinList();
    });
    (el.querySelector('input[type="text"]') as HTMLInputElement).addEventListener('change', (e) => {
      f.name = (e.target as HTMLInputElement).value || `Feature ${k + 1}`;
      if (f.axes) f.axes.name = f.name;
      renderTable();
      renderSelected();
    });
    (el.querySelector('.clear') as HTMLButtonElement).addEventListener('click', () => {
      for (let i = 0; i < state.featureBits.length; i++) state.featureBits[i] &= ~(1 << k);
      featuresChanged(k);
    });
    (el.querySelector('.apply') as HTMLButtonElement).addEventListener('click', () => {
      const m = state.model;
      if (!m) return;
      const g = (n: string) => {
        const v = (el.querySelector(`[data-b="${n}"]`) as HTMLInputElement).value.trim();
        return v === '' ? NaN : +v;
      };
      const lo = (v: number) => (Number.isFinite(v) ? v : -Infinity);
      const hi = (v: number) => (Number.isFinite(v) ? v : Infinity);
      const mode = (el.querySelector('[data-b="mode"]') as HTMLSelectElement).value as 'replace' | 'add' | 'remove';
      selectBox(m.fd, state.featureBits, k, { min: [lo(g('x0')), lo(g('y0')), lo(g('z0'))], max: [hi(g('x1')), hi(g('y1')), hi(g('z1'))] }, mode);
      featuresChanged(k);
    });
    host.appendChild(el);
  });
  const add = $('add-feature');
  const full = state.featureCount >= MAX_FEATURES;
  add.setAttribute('aria-disabled', String(full));
  add.title = full ? 'There’s a three-feature limit.' : 'Add another feature';
}

/** Start painting feature k (null stops). Painting turns the click tools on in the 3D view. */
function setPainting(k: number | null, render = true): void {
  state.painting = k !== null;
  if (k !== null) state.activeFeature = k;
  state.tool = state.painting ? (document.querySelector<HTMLInputElement>('input[name="tool"]:checked')!.value as typeof state.tool) : 'orbit';
  viewer.controls.enabled = state.tool !== 'brush';
  if (render) renderFeatures();
}

/** Show one more feature slot; returns its index, or null at the limit. */
function addFeature(): number | null {
  if (state.featureCount >= MAX_FEATURES) return null;
  state.featureCount++;
  renderFeatures();
  renderThinList();
  return state.featureCount - 1;
}
$('add-feature').addEventListener('click', () => {
  const k = addFeature();
  if (k !== null) setPainting(k);
});

function featuresChanged(k: number): void {
  recomputeFeature(k);
  updateFeatureToggle();
  renderFeatures();
  renderWeights();
  refreshSelectedView();
  scheduleSweep(600);
}

// ---------------- geometry: thickness, thin parts, segmentation ----------------

let geoWorkers: Worker[] = [];
let geoMain: Worker | null = null;

function geoStatus(t: string): void {
  $('geo-status').textContent = t;
  if (state.model && autoPending()) renderPending();
}

function thinOptions() {
  return {
    ...DEFAULT_THIN,
    maxThickness: +$<HTMLInputElement>('thin-max').value || DEFAULT_THIN.maxThickness,
  };
}

function segOptions() {
  return { ...DEFAULT_SEGMENT };
}

/** Faces excluded from thin-part detection: the base, when it will be cut off. */
function thinExclude(): Uint8Array {
  return state.settings.baseMode === 'cut' ? currentBaseMask() : new Uint8Array(state.model!.fd.count);
}

/**
 * Measure thickness in parallel (one BVH per worker, faces handed out in chunks), then let
 * one worker build adjacency, smooth, detect thin parts, and segment.
 */
function startGeometry(): void {
  const m = state.model!;
  for (const w of geoWorkers) w.terminate();
  geoMain?.terminate();
  geoWorkers = [];
  geoMain = null;
  const session = ++state.geo.session;
  state.geo.adj = state.geo.thickness = state.geo.seg = null;
  state.geo.importance = null;
  state.geo.parts = [];
  renderThinList();
  const n = m.fd.count;
  const raw = new Float32Array(n);
  const nw = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  const chunk = 8192;
  let next = 0, done = 0;
  const t0 = performance.now();
  geoStatus(`Part analysis: measuring thickness (${plural(nw, 'worker')})…`);
  const dispatch = (w: Worker) => {
    if (next >= n) return;
    const start = next, end = Math.min(n, next + chunk);
    next = end;
    const msg: GeoRequest = { type: 'thickness', start, end };
    w.postMessage(msg);
  };
  for (let k = 0; k < nw; k++) {
    const w = new Worker(new URL('./worker/geometry.worker.ts', import.meta.url), { type: 'module' });
    geoWorkers.push(w);
    w.onmessage = (e: MessageEvent<GeoResponse>) => {
      if (session !== state.geo.session) return;
      const r = e.data;
      if (r.type === 'error') { geoStatus(`Part analysis failed: ${r.message}`); return; }
      if (r.type !== 'thickness') return;
      raw.set(r.values, r.start);
      done += r.values.length;
      geoStatus(`Part analysis: measuring thickness… ${Math.round((100 * done) / n)}%`);
      if (done >= n) finishThickness(raw, session, performance.now() - t0);
      else dispatch(w);
    };
    const init: GeoRequest = { type: 'init', positions: m.positions };
    w.postMessage(init);
    dispatch(w);
  }
}

function finishThickness(raw: Float32Array, session: number, ms: number): void {
  const m = state.model!;
  geoMain = geoWorkers.shift() ?? null;
  for (const w of geoWorkers) w.terminate();
  geoWorkers = [];
  if (!geoMain) return;
  geoStatus(`Part analysis: finding parts…`);
  geoMain.onmessage = (e: MessageEvent<GeoResponse>) => {
    if (session !== state.geo.session) return;
    const r = e.data;
    if (r.type === 'error') geoStatus(`Part analysis failed: ${r.message}`);
    else if (r.type === 'analyzed') {
      state.geo.adj = r.adj;
      state.geo.thickness = r.thickness;
      state.geo.parts = r.parts;
      state.geo.seg = r.seg;
      state.geo.importance = r.importance;
      geoStatus(`Part analysis done in ${((ms + r.ms) / 1000).toFixed(1)} s: ${plural(r.parts.filter((p) => p.elongated).length, 'elongated thin part')}, ${plural(r.seg.segments.length, 'segment')}.`);
      renderThinList();
      renderWeights();
      refreshColors();
      runSweep(); // adds importance-weighted metrics to every row
    } else if (r.type === 'thin') {
      state.geo.parts = r.parts;
      state.geo.importance = r.importance;
      renderWeights();
      scheduleSweep(200);
      state.preview = null;
      renderThinList();
      refreshColors();
    } else if (r.type === 'segment') {
      state.geo.seg = r.seg;
      geoStatus(`Re-segmented into ${plural(r.seg.segments.length, 'segment')}.`);
      refreshColors();
    }
  };
  const msg: GeoRequest = {
    type: 'analyze', fd: m.fd, vertices: m.im.vertices, indices: m.im.indices, raw,
    exclude: thinExclude(), thin: thinOptions(), segment: segOptions(),
  };
  geoMain.postMessage(msg, [raw.buffer]);
}

function rerunThin(): void {
  if (!geoMain || !state.geo.adj) return;
  const msg: GeoRequest = { type: 'thin', exclude: thinExclude(), thin: thinOptions() };
  geoMain.postMessage(msg);
}

$('thin-max').addEventListener('change', rerunThin);

function assignFaces(slot: number, faces: ArrayLike<number>, name: string | null, mode: 'replace' | 'add' | 'remove'): void {
  const b = 1 << slot;
  if (mode === 'replace') for (let i = 0; i < state.featureBits.length; i++) state.featureBits[i] &= ~b;
  for (let k = 0; k < faces.length; k++) {
    const f = faces[k];
    state.featureBits[f] = mode === 'remove' ? state.featureBits[f] & ~b : state.featureBits[f] | b;
  }
  const f = state.features[slot];
  if (name && /^Feature \d$/.test(f.name)) f.name = name;
  featuresChanged(slot);
}

function renderThinList(): void {
  const host = $('thin-list');
  host.innerHTML = '';
  const parts = state.geo.parts;
  if (!state.geo.adj) return;
  if (!parts.length) { host.innerHTML = '<p class="muted small">No thin parts at this threshold.</p>'; return; }
  const elong = parts.filter((p) => p.elongated);
  const rest = parts.filter((p) => !p.elongated);
  const card = (p: ThinPart, label: string, key: string, sub: boolean) => {
    const el = document.createElement('div');
    el.className = `cand${sub ? ' sub' : ''}`;
    el.innerHTML = `
      <div>${p.elongated ? '<span class="badge">elongated</span>' : ''}<b>${label}</b> · ${p.extents[0].toFixed(1)} × ${p.extents[1].toFixed(1)} mm · ${p.thickness.toFixed(2)} mm thick · ${p.area.toFixed(0)} mm²</div>
      <div class="acts">
        <button class="small-btn prev ${state.preview?.key === key ? 'on' : ''}">Preview</button>
        <span class="muted">Add as feature</span>
        ${state.features.slice(0, state.featureCount).map((f, k) => `<button class="small-btn use" data-k="${k}" title="Replace ${f.name}">${k + 1}</button>`).join('')}
        ${state.featureCount < MAX_FEATURES ? '<button class="small-btn use" data-k="new" title="Make a new feature from this part">New</button>' : ''}
      </div>`;
    (el.querySelector('.prev') as HTMLButtonElement).onclick = () => {
      state.preview = state.preview?.key === key ? null : { key, faces: p.faces };
      renderThinList();
      refreshColors();
    };
    el.querySelectorAll<HTMLButtonElement>('.use').forEach((btn) => {
      btn.onclick = () => {
        state.preview = null;
        const k = btn.dataset.k === 'new' ? addFeature() : +btn.dataset.k!;
        if (k === null) return;
        assignFaces(k, p.faces, label, 'replace');
        renderThinList();
      };
    });
    host.appendChild(el);
  };
  elong.forEach((p, i) => {
    card(p, `Part ${i + 1}`, `e${i}`, false);
    if (p.tip) card(p.tip, `Part ${i + 1} tip`, `e${i}t`, true);
  });
  if (rest.length) {
    const d = document.createElement('details');
    d.innerHTML = `<summary class="small">${plural(rest.length, 'other thin region')}</summary>`;
    host.appendChild(d);
    const inner = document.createElement('div');
    d.appendChild(inner);
    const saved = host;
    rest.forEach((p, i) => {
      card(p, `Region ${i + 1}`, `r${i}`, false);
      inner.appendChild(saved.lastElementChild!);
    });
  }
}

// Closing “Detected thin parts” also ends any part preview, so nothing stays highlighted unseen.
$<HTMLDetailsElement>('thin-fold').addEventListener('toggle', (e) => {
  if (!(e.target as HTMLDetailsElement).open && state.preview) { state.preview = null; renderThinList(); refreshColors(); }
});

/** "Show features" only matters once a feature has faces. */
function updateFeatureToggle(): void {
  const any = state.features.some((f) => f.faces > 0);
  $('tb-features-wrap').hidden = !any;
}

// ---------------- click tools ----------------

document.querySelectorAll<HTMLInputElement>('input[name="tool"]').forEach((el) =>
  el.addEventListener('change', () => {
    state.tool = el.value as typeof state.tool;
    if (!state.painting) state.tool = 'orbit';
    $('tool-grow').hidden = state.tool !== 'grow';
    $('tool-brush').hidden = state.tool !== 'brush';
    viewer.controls.enabled = state.tool !== 'brush';
  }),
);

let brushing = false;
let brushErase = false;
let brushTouched = false;
let brushPending: { x: number; y: number } | null = null;
let downAt: { x: number; y: number; alt: boolean } | null = null;

function brushAt(x: number, y: number): void {
  const m = state.model;
  if (!m) return;
  const hit = viewer.pick(x, y);
  if (!hit) return;
  const r = +$<HTMLInputElement>('brush-r').value || 1;
  const b = 1 << state.activeFeature;
  m.grid.query(hit.point, r, (f) => {
    state.featureBits[f] = brushErase ? state.featureBits[f] & ~b : state.featureBits[f] | b;
  });
  brushTouched = true;
  refreshColors();
}

function clickSelect(x: number, y: number, remove: boolean): void {
  const m = state.model;
  if (!m) return;
  if (!state.geo.adj) { setStatus('This tool is available once part analysis finishes.'); return; }
  const hit = viewer.pick(x, y);
  if (!hit) return;
  const exclude = state.settings.baseMode === 'cut' ? currentBaseMask() : null;
  let faces: ArrayLike<number>;
  if (state.tool === 'grow') {
    const dist = $<HTMLInputElement>('grow-dist').value.trim();
    faces = growSelection(m.fd, state.geo.adj, state.geo.thickness, hit.face, exclude, {
      creaseDeg: +$<HTMLInputElement>('grow-crease').value || 40,
      thicknessTolerance: (+$<HTMLInputElement>('grow-tol').value || 0) / 100,
      maxDistance: dist === '' ? Infinity : +dist,
      thinSeedBelow: thinOptions().maxThickness,
      fillPasses: 3,
    });
  } else {
    const seg = state.geo.seg;
    if (!seg) return;
    const id = seg.label[hit.face];
    const out: number[] = [];
    for (let i = 0; i < seg.label.length; i++) if (seg.label[i] === id && !exclude?.[i]) out.push(i);
    faces = out;
  }
  assignFaces(state.activeFeature, faces, null, remove ? 'remove' : 'add');
}

viewer.canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || state.tool === 'orbit') return;
  if (state.tool === 'brush') {
    brushing = true;
    brushErase = e.altKey;
    viewer.canvas.setPointerCapture(e.pointerId);
    brushAt(e.clientX, e.clientY);
  } else downAt = { x: e.clientX, y: e.clientY, alt: e.altKey };
});
viewer.canvas.addEventListener('pointermove', (e) => {
  if (!brushing) return;
  const first = brushPending === null;
  brushPending = { x: e.clientX, y: e.clientY };
  if (first)
    requestAnimationFrame(() => {
      if (brushPending) brushAt(brushPending.x, brushPending.y);
      brushPending = null;
    });
});
viewer.canvas.addEventListener('pointerup', (e) => {
  if (downAt) {
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
    const alt = downAt.alt;
    downAt = null;
    if (moved < 5) clickSelect(e.clientX, e.clientY, alt);
  }
  if (!brushing) return;
  brushing = false;
  if (brushTouched) {
    brushTouched = false;
    featuresChanged(state.activeFeature);
  }
});

// ---------------- ranking / weights ----------------

function renderWeights(): void {
  const host = $('weights');
  const w = state.weights;
  const imp = state.geo.importance;
  host.innerHTML = '';
  const intro = document.createElement('p');
  intro.className = 'muted small';
  host.appendChild(intro);
  if (!imp) {
    intro.textContent = 'Ranking starts when part analysis finishes.';
    if (w.mode === 'auto') return;
  } else if (w.mode === 'auto') {
    intro.textContent = 'Favors orientations that keep supports and rough surfaces off detail and stand thin parts up.';
    return;
  } else {
    intro.textContent = 'Starts from Automatic’s weights. Thin and detailed faces count up to 4×. Lower scores are better.';
  }
  const add = (label: string, text: string, get: () => number, set: (v: number) => void, def: number) => {
    const row = document.createElement('div');
    row.className = 'row small';
    row.innerHTML = `<span class="lbl"><label>${label}</label>${infoBtn(label, text)}</span><input type="range" min="0" max="2" step="0.1" value="${get()}" data-default="${def}" /><span class="val">${get().toFixed(1)}</span>`;
    const inp = row.querySelector('input') as HTMLInputElement;
    inp.addEventListener('input', () => {
      set(+inp.value);
      (row.querySelector('.val') as HTMLElement).textContent = (+inp.value).toFixed(1);
      reRank();
    });
    // On release, re-sweep so the 1° refinement follows the new top 5.
    inp.addEventListener('change', () => scheduleSweep(0));
    host.appendChild(row);
  };
  add('Support on important faces', 'How much to avoid supports on detailed and thin surfaces. Supports leave scars where they touch.', () => w.autoSupport, (v) => (w.autoSupport = v), DEFAULT_WEIGHTS.autoSupport);
  add('Rough overhang on important faces', 'How much to avoid shallow overhangs on important surfaces. They print rough even without supports.', () => w.autoRough, (v) => (w.autoRough = v), DEFAULT_WEIGHTS.autoRough);
  add('Stair-stepping on important faces', 'How much to avoid nearly flat upward surfaces on important areas. Layers show there as visible steps. The base is ignored.', () => w.autoStair, (v) => (w.autoStair = v), DEFAULT_WEIGHTS.autoStair);
  add('Thin parts lying flat', 'How much to keep thin parts like swords and staffs upright. Thin parts lying flat print jagged and can sag.', () => w.autoThin, (v) => (w.autoThin = v), DEFAULT_WEIGHTS.autoThin);
  add('Small footprint', 'How much to avoid little contact with the bed. Prints with too little contact can come loose. Raise it if your slicer can’t paint supports around the base for you.', () => w.autoFootprint, (v) => (w.autoFootprint = v), DEFAULT_WEIGHTS.autoFootprint);
  const minRow = document.createElement('div');
  minRow.className = 'row small';
  minRow.innerHTML = `<span class="lbl"><label for="fp-min">Minimum footprint (mm²)</label>${infoBtn('Minimum footprint', 'Contact with the bed below this area is penalized. Raise it if tilted prints come loose. It often decides how far the top pick tilts.')}</span><input id="fp-min" type="number" min="0" step="5" value="${w.footprintMin}" />`;
  (minRow.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => {
    const v = +(e.target as HTMLInputElement).value;
    if (!Number.isFinite(v) || v < 0) return;
    w.footprintMin = v;
    reRank();
    scheduleSweep(0);
  });
  host.appendChild(minRow);
  add('Build height', 'How much to prefer shorter prints. Taller prints take longer and have more chances to fail.', () => w.height, (v) => (w.height = v), DEFAULT_WEIGHTS.height);
  state.features.forEach((f, k) => {
    if (!f.axes) return;
    add(`${f.name}: steep long axis`, 'How much to stand this feature upright. Thin blades print best standing up.', () => w.featureElev[k], (v) => (w.featureElev[k] = v), 0);
    add(`${f.name}: support area`, 'How much to keep supports off this feature.', () => w.featureSupport[k], (v) => (w.featureSupport[k] = v), 0);
  });
  if (imp && imp.parts.length) {
    const list = document.createElement('div');
    list.className = 'small muted';
    list.innerHTML = 'Tracked thin parts: ' + imp.parts.map((ap, k) => `<a href="#" data-k="${k}">#${k + 1}</a> ${ap.extent.toFixed(1)} mm (${Math.round(ap.weight * 100)}%)`).join(', ');
    list.querySelectorAll<HTMLAnchorElement>('a').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        const ap = imp.parts[+a.dataset.k!];
        const key = `auto${a.dataset.k}`;
        state.preview = state.preview?.key === key ? null : { key, faces: ap.faces };
        refreshColors();
      };
    });
    host.appendChild(list);
  }
  host.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(syncRange);
}

$<HTMLSelectElement>('rank-mode').addEventListener('change', (e) => {
  state.weights.mode = (e.target as HTMLSelectElement).value as Weights['mode'];
  renderWeights();
  if (autoPending()) state.selected = null;
  else if (!state.selected) state.selected = rank(state.rows, weightsForRows())[0] ?? null;
  reRank();
  refreshSelectedView();
  scheduleSweep(0); // refine around the new top 5
});

/** Weights are stored per feature slot; ranking functions index by result feature position. */
function weightsForRows(): Weights {
  // Automatic always ranks with the defaults; Manual uses the user's.
  const w = state.weights.mode === 'auto' ? { ...DEFAULT_WEIGHTS } : state.weights;
  return { ...w, featureElev: state.rowSlots.map((s) => w.featureElev[s] ?? 0), featureSupport: state.rowSlots.map((s) => w.featureSupport[s] ?? 0) };
}

function reRank(): void {
  const w = weightsForRows();
  const front = paretoFront(state.rows, w);
  state.pareto = new Map(state.rows.map((r, i) => [r, front[i]]));
  const ranked = rank(state.rows, w);
  state.rankIdx = new Map(ranked.map((r, i) => [r, i + 1]));
  const s = scores(state.rows, w);
  state.score = new Map(state.rows.map((r, i) => [r, s[i]]));
  renderTable();
}

function afterResults(): void {
  // Keep the selection on the same orientation if it still exists.
  const find = (r: OrientationResult | null) => (r ? state.rows.find((x) => keyOf(x) === keyOf(r)) ?? null : null);
  const prevSel = find(state.selected);
  reRank();
  state.selected = autoPending() ? null : prevSel ?? rank(state.rows, weightsForRows())[0] ?? null;
  renderTable();
  refreshSelectedView();
}

// ---------------- labels ----------------

const AXES: AxisName[] = ['+X', '-X', '+Y', '-Y'];
for (const id of ['lbl-front', 'lbl-right']) {
  const sel = $<HTMLSelectElement>(id);
  sel.innerHTML = AXES.map((a) => `<option value="${a}">${a.replace('-', '−')}</option>`).join('');
}
$<HTMLSelectElement>('lbl-front').value = state.labels.front;
$<HTMLSelectElement>('lbl-right').value = state.labels.right;
function labelsChanged(): void {
  const front = $<HTMLSelectElement>('lbl-front').value as AxisName;
  const right = $<HTMLSelectElement>('lbl-right').value as AxisName;
  state.labels = { front, right };
  void updateLabel();
  let warn = '';
  if (!validLabels(front, right)) warn = '“Front” and “Right” must be on different axes.';
  else {
    // Right-handed check: right should equal front × up.
    const f = front[1] === 'X' ? [front[0] === '+' ? 1 : -1, 0] : [0, front[0] === '+' ? 1 : -1];
    const expected = [f[1], -f[0]]; // front × z
    const r = right[1] === 'X' ? [right[0] === '+' ? 1 : -1, 0] : [0, right[0] === '+' ? 1 : -1];
    if (expected[0] !== r[0] || expected[1] !== r[1]) warn = '“Right” is mirrored: a model facing front would have its right on the other side.';
  }
  $('lbl-warn').textContent = warn;
  renderTable();
  renderSelected();
}
for (const id of ['lbl-front', 'lbl-right']) $(id).addEventListener('change', labelsChanged);

// ---------------- table ----------------

interface Col {
  key: string;
  label: string;
  title?: string;
  cls?: string;
  value: (r: OrientationResult) => number | string;
  render?: (r: OrientationResult) => string;
}

function columns(): Col[] {
  const cols: Col[] = [
    { key: 'rank', label: '#', value: (r) => state.rankIdx.get(r) ?? 0 },
    { key: 'pareto', label: '★', title: 'Best trade-offs. No other row is better on every measure.', value: (r) => (state.pareto.get(r) ? 0 : 1), render: (r) => (state.pareto.get(r) ? '★' : ''), cls: 'pareto' },
    { key: 'tilt', label: 'Tilt°', value: (r) => r.tilt, cls: 'tilt' },
    { key: 'az', label: 'Az°', value: (r) => r.az },
    { key: 'support', label: 'Support mm²', value: (r) => r.support, render: (r) => fmt(r.support) },
    { key: 'rough', label: 'Rough mm²', value: (r) => r.rough, render: (r) => fmt(r.rough) },
    { key: 'height', label: 'Height mm', value: (r) => r.height, render: (r) => fmt(r.height) },
    { key: 'footprint', label: 'Footprint mm²', title: 'Flat contact area with the bed.', value: (r) => -r.footprint, render: (r) => `<span class="${weightsForRows().autoFootprint > 0 && +r.footprint.toFixed(1) < weightsForRows().footprintMin ? 'low' : ''}">${fmt(r.footprint)}</span>` },
  ];
  state.rowSlots.forEach((slot, k) => {
    const n = state.features[slot].name;
    cols.push(
      { key: `f${k}s`, label: `${n} sup`, value: (r) => r.features[k]?.support ?? 0, render: (r) => fmt(r.features[k]?.support ?? NaN) },
      { key: `f${k}r`, label: `${n} rough`, value: (r) => r.features[k]?.rough ?? 0, render: (r) => fmt(r.features[k]?.rough ?? NaN) },
      { key: `f${k}e`, label: `${n} long∠`, title: 'How steeply the feature’s long axis stands. Steeper is better for blades.', value: (r) => -(r.features[k]?.longElev ?? 0), render: (r) => fmt(r.features[k]?.longElev ?? NaN, 0) },
      { key: `f${k}t`, label: `${n} thick∠`, title: 'How far the feature’s thin side tilts.', value: (r) => r.features[k]?.thickTilt ?? 0, render: (r) => fmt(r.features[k]?.thickTilt ?? NaN, 0) },
    );
  });
  if (state.rows[0]?.auto) {
    cols.push(
      { key: 'isup', label: 'Imp. support', title: 'Support area, weighted by importance.', value: (r) => r.auto?.support ?? 0, render: (r) => fmt(r.auto?.support ?? NaN) },
      { key: 'irough', label: 'Imp. rough', title: 'Rough overhang area, weighted by importance.', value: (r) => r.auto?.rough ?? 0, render: (r) => fmt(r.auto?.rough ?? NaN, 0) },
      { key: 'istair', label: 'Imp. stairs', title: 'Stair-stepped area, weighted by importance.', value: (r) => r.auto?.stair ?? 0, render: (r) => fmt(r.auto?.stair ?? NaN, 0) },
      { key: 'tflat', label: 'Thin flat', title: 'How flat thin parts lie. 0 is upright and 1 is flat.', value: (r) => r.auto?.thinFlat ?? 0, render: (r) => fmt(r.auto?.thinFlat ?? NaN, 2) },
    );
  }
  cols.push({ key: 'score', label: 'Score', value: (r) => state.score.get(r) ?? 0, render: (r) => fmt(state.score.get(r) ?? NaN, 3) });
  // Auto's default view: the columns that decide its ranking. The rest are under “All columns”.
  const extra = new Set(['rough', 'height', 'footprint', 'irough', 'istair']);
  return state.weights.mode === 'auto' && !state.allColumns ? cols.filter((c) => !extra.has(c.key)) : cols;
}

/** “1 face”, “2 faces”: a count with its noun in the matching number. */
function plural(n: number, one: string, many = `${one}s`): string { return `${n.toLocaleString()} ${n === 1 ? one : many}`; }

const TOP_ROWS = 3;

function renderTable(): void {
  const table = $<HTMLTableElement>('results');
  if (autoPending()) {
    table.innerHTML = '';
    $('table-count').textContent = '';
    $<HTMLButtonElement>('see-more').hidden = true;
    return;
  }
  const cols = columns();
  let rows = state.rows;
  const starOnly = $('pareto-only').getAttribute('aria-pressed') === 'true';
  if (starOnly) rows = rows.filter((r) => state.pareto.get(r));
  const col = cols.find((c) => c.key === state.sortKey) ?? cols[0];
  rows = [...rows].sort((a, b) => {
    const va = col.value(a), vb = col.value(b);
    const c = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number);
    return state.sortAsc ? c : -c;
  });
  const total = rows.length;
  if (!state.showAll) rows = rows.slice(0, TOP_ROWS);
  const more = $<HTMLButtonElement>('see-more');
  more.hidden = total <= TOP_ROWS;
  more.textContent = state.showAll ? 'See fewer' : 'See more';
  const head = `<thead><tr>${cols.map((c) => `<th data-k="${c.key}" class="${c.cls ?? ''} ${c.key === state.sortKey ? `sorted ${state.sortAsc ? 'asc' : ''}` : ''}" title="${c.title ?? ''}">${c.label}</th>`).join('')}</tr></thead>`;
  const body = rows
    .map((r, i) => `<tr data-i="${i}" class="${r === state.selected ? 'sel' : ''} ${r.refined ? 'refined' : ''}">${cols.map((c) => `<td class="${c.cls ?? ''}">${c.render ? c.render(r) : c.value(r)}</td>`).join('')}</tr>`)
    .join('');
  table.innerHTML = head + `<tbody>${body}</tbody>`;
  $('table-count').textContent = !state.rows.length ? ''
    : `${starOnly ? `${rows.length} of ${plural(total, '★ row')} (${state.rows.length} in all)` : `${rows.length} of ${plural(state.rows.length, 'row')}`}. A dot after the tilt marks a 1° refinement.`;
  table.querySelectorAll('th').forEach((th) =>
    th.addEventListener('click', () => {
      const k = th.dataset.k!;
      if (state.sortKey === k) state.sortAsc = !state.sortAsc;
      else { state.sortKey = k; state.sortAsc = true; }
      renderTable();
    }),
  );
  table.querySelectorAll('tbody tr').forEach((tr) => {
    const r = rows[+(tr as HTMLElement).dataset.i!];
    tr.addEventListener('click', () => {
      state.selected = r;
      table.querySelectorAll('tr.sel').forEach((x) => x.classList.remove('sel'));
      tr.classList.add('sel');
      refreshSelectedView();
    });
  });
}
// Keep the sticky table header directly under the controls bar, whatever height it wraps to.
new ResizeObserver(([e]) => {
  $('table-wrap').style.setProperty('--tools-h', `${(e.target as HTMLElement).offsetHeight}px`);
}).observe($('table-tools'));

// Styled and titled like “★ only”: gold while on, with a tooltip that says what it shows now.
function renderAllColsToggle(): void {
  const el = $('all-cols');
  el.setAttribute('aria-pressed', String(state.allColumns));
  el.title = state.allColumns
    ? 'Showing every column. Click to show fewer.'
    : 'Showing the main columns. Click to show every column.';
}
$('all-cols').addEventListener('click', () => {
  state.allColumns = !state.allColumns;
  renderAllColsToggle();
  renderTable();
});
renderAllColsToggle();

// ---------------- settings panel ----------------

// The drawer's width centers it under the title shield: twice the shield's left inset plus its width.
const shieldEl = document.querySelector<HTMLElement>('.shield')!;
new ResizeObserver(() => {
  const r = shieldEl.getBoundingClientRect();
  document.documentElement.style.setProperty('--side-w', `${Math.round(r.left * 2 + r.width)}px`);
}).observe(shieldEl);

// The old collapsed/expanded preference no longer applies.
// Retired preferences: the collapsible Settings drawer and the Advanced section.
try { localStorage.removeItem('deli-slice.drawer'); localStorage.removeItem('deli-slice.advanced'); } catch { /* storage unavailable */ }

function renderStarToggle(): void {
  const el = $('pareto-only');
  el.title = el.getAttribute('aria-pressed') === 'true'
    ? 'Showing only the best trade-offs. Click to show every row.'
    : 'Showing every row. Click to show only the best trade-offs.';
}
$('pareto-only').addEventListener('click', () => {
  const el = $('pareto-only');
  el.setAttribute('aria-pressed', String(el.getAttribute('aria-pressed') !== 'true'));
  renderStarToggle();
  renderTable();
});
renderStarToggle();
$('see-more').addEventListener('click', () => {
  state.showAll = !state.showAll;
  renderTable();
});

// ---------------- divider between the 3D view and the results ----------------

{
  const split = $('split');
  const wrap = $('viewer-wrap');
  const MIN = 160;
  const setHeight = (h: number) => {
    const max = (wrap.parentElement as HTMLElement).clientHeight - MIN;
    wrap.style.flexBasis = `${Math.round(Math.max(MIN, Math.min(max, h)))}px`;
  };
  // While dragging, only the bar moves (a transform, so nothing re-lays out and the 3D canvas
  // isn't resized on every move); the 3D view takes the new height on release.
  let start = 0, startH = 0;
  const clampedDy = (e: PointerEvent) => {
    const max = (wrap.parentElement as HTMLElement).clientHeight - MIN;
    return Math.max(MIN, Math.min(max, startH + e.clientY - start)) - startH;
  };
  split.addEventListener('pointerdown', (e) => {
    start = e.clientY;
    startH = wrap.getBoundingClientRect().height;
    split.setPointerCapture(e.pointerId);
    split.classList.add('dragging');
  });
  split.addEventListener('pointermove', (e) => {
    if (split.hasPointerCapture(e.pointerId)) split.style.transform = `translateY(${clampedDy(e)}px)`;
  });
  const end = (e: PointerEvent, apply: boolean) => {
    if (!split.hasPointerCapture(e.pointerId)) return;
    split.releasePointerCapture(e.pointerId);
    split.classList.remove('dragging');
    split.style.transform = '';
    if (apply) setHeight(startH + clampedDy(e));
  };
  split.addEventListener('pointerup', (e) => end(e, true));
  split.addEventListener('pointercancel', (e) => end(e, false));
  split.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 80 : 20;
    if (e.key === 'ArrowUp') setHeight(wrap.getBoundingClientRect().height - step);
    else if (e.key === 'ArrowDown') setHeight(wrap.getBoundingClientRect().height + step);
    else return;
    e.preventDefault();
  });
  split.addEventListener('dblclick', () => { wrap.style.flexBasis = ''; });
}

// ---------------- selected orientation ----------------

function refreshModelView(resetCamera: boolean): void {
  const m = state.model;
  if (!m) return;
  viewer.setModel({ positions: m.positions, fd: m.fd, vertices: m.im.vertices }, currentBaseMask(), resetCamera);
  viewer.setBaseCut(state.settings.baseMode === 'cut');
  void updateLabel();
  refreshSelectedView();
}

/** Colour for thickness t (mm): dark blue (thin) → yellow → red (≥ 4 mm), log scale. */
function thicknessColor(t: number): [number, number, number] {
  if (!Number.isFinite(t)) return [0.4, 0.4, 0.4];
  const x = Math.max(0, Math.min(1, Math.log(1 + t) / Math.log(5)));
  const stops: [number, number, number, number][] = [[0, 0.1, 0.15, 0.6], [0.35, 0.1, 0.6, 0.9], [0.6, 0.95, 0.85, 0.2], [1, 0.85, 0.15, 0.1]];
  for (let k = 1; k < stops.length; k++) {
    if (x <= stops[k][0]) {
      const a = stops[k - 1], b = stops[k], f = (x - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
    }
  }
  return [0.85, 0.15, 0.1];
}

/** Importance weight 1 (gray) → 4 (magenta). */
function importanceColor(w: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (w - 1) / 3));
  return [0.6 + 0.35 * t, 0.6 - 0.45 * t, 0.62 + 0.25 * t];
}

function segmentColor(id: number): [number, number, number] {
  const h = ((id * 137.508) % 360) / 360, s = 0.55, l = 0.55;
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function renderLegend(): void {
  const host = $('legend');
  if (state.overlay === 'thickness') {
    const g = [0, 0.25, 0.5, 1, 2, 4].map((t) => thicknessColor(t).map((c) => Math.round(c * 255)).join(','));
    host.innerHTML = `<span>thin 0 mm</span><i class="grad" style="background: linear-gradient(90deg, ${g.map((c) => `rgb(${c})`).join(', ')})"></i><span>4+ mm thick</span>`;
  } else if (state.overlay === 'importance') {
    const g = [1, 2, 3, 4].map((w) => importanceColor(w).map((c) => Math.round(c * 255)).join(','));
    host.innerHTML = state.geo.importance
      ? `<span>importance 1×</span><i class="grad" style="background: linear-gradient(90deg, ${g.map((c) => `rgb(${c})`).join(', ')})"></i><span>4× (thin or finely detailed)</span>`
      : '<span>Importance appears after part analysis.</span>';
  } else if (state.overlay === 'segments') {
    host.innerHTML = state.geo.seg ? '<span>One color per segment (thickness-based)</span>' : '<span>Segments appear after part analysis.</span>';
  } else {
    host.innerHTML = '<span><i style="background: #db2424"></i>Needs support</span><span><i style="background: #fa941f"></i>Rough overhang</span><span><i style="background: #b8b8bd"></i>Fine</span>';
  }
}

function refreshColors(): void {
  const m = state.model;
  if (!m) return;
  const n = m.fd.count;
  const bm = currentBaseMask();
  const rgb = new Float32Array(n * 3);
  const u = state.selected?.u ?? ([0, 0, 1] as Vec3);
  const cls = state.overlay === 'overhang' ? classifyFaces(m.fd, m.im.vertices, m.im.indices, state.settings, u) : null;
  const th = state.overlay === 'thickness' ? state.geo.thickness : null;
  const seg = state.overlay === 'segments' ? state.geo.seg : null;
  const imp = state.overlay === 'importance' ? state.geo.importance : null;
  const active = state.features.map((f) => f.faces > 0);
  const bits = state.showFeatures ? state.featureBits : null;
  let prev: Uint8Array | null = null;
  if (state.preview) { prev = new Uint8Array(n); for (const f of state.preview.faces) prev[f] = 1; }
  for (let i = 0; i < n; i++) {
    let c: [number, number, number];
    let neutral = false;
    if (bm[i] && state.settings.baseMode === 'cut') { c = CLASS_COLORS[3]; neutral = true; }
    else if (cls) { c = CLASS_COLORS[cls[i]] ?? CLASS_COLORS[0]; neutral = cls[i] === 0; }
    else if (th) c = thicknessColor(th[i]);
    else if (seg) c = segmentColor(seg.label[i]);
    else if (imp) c = importanceColor(imp.weight[i]);
    else { c = CLASS_COLORS[0]; neutral = true; }
    let [r, g, b] = c;
    if (bits && bits[i]) {
      for (let k = 0; k < 3; k++) {
        if (active[k] && bits[i] & (1 << k)) {
          const fc = FEATURE_COLORS[k];
          const t = neutral ? 0.75 : 0.45;
          r = r * (1 - t) + fc[0] * t; g = g * (1 - t) + fc[1] * t; b = b * (1 - t) + fc[2] * t;
          break;
        }
      }
    }
    if (prev && prev[i]) { r = r * 0.2 + 0.1 * 0.8; g = g * 0.2 + 0.95 * 0.8; b = b * 0.2 + 1.0 * 0.8; }
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
  }
  viewer.setFaceRGB(rgb);
  renderLegend();
}

function refreshSelectedView(): void {
  const m = state.model;
  if (!m) return;
  viewer.setOrientation(state.selected?.u ?? null);
  refreshColors();
  renderSelected();
}

/** Auto's loading state, in the panel that otherwise shows the selected orientation. */
function renderPending(): void {
  const waiting = !state.geo.importance;
  const host = $('selected');
  // Build the spinner once and then change only the text: replacing it on every progress
  // update restarts its animation, which makes it jitter.
  let box = host.querySelector<HTMLElement>('.pending');
  if (!box) {
    host.innerHTML = '<div class="pending" role="status"><span class="spinner" aria-hidden="true"></span><div><b></b><div class="muted small"></div></div></div>';
    box = host.querySelector<HTMLElement>('.pending')!;
  }
  box.querySelector('b')!.textContent = waiting ? 'Analyzing parts' : 'Ranking orientations';
  box.querySelector('.muted')!.textContent = waiting
    ? `Ranking starts when part analysis finishes. ${$('geo-status').textContent}`
    : 'Sweeping orientations.';
}

function renderSelected(): void {
  const host = $('selected');
  const r = state.selected;
  const m = state.model;
  if (m && autoPending()) { renderPending(); return; }
  if (!r || !m) { host.innerHTML = '<span class="muted">Load a model to analyze.</span>'; return; }
  const lean = describeLean(r.u, state.labels);
  const ang = slicerWorldAngles(r.u);
  // One row per metric: [label, value HTML, optional tooltip].
  const rowsHtml: [string, string, string?][] = [
    ['Orientation', `Tilt ${r.tilt}°, azimuth ${r.az}°`],
    ['Top tips', `${lean.words} <span class="muted">(${lean.axes})</span>`],
    ['Support needed', `${fmt(r.support)} mm²`],
    ['Rough overhang', `${fmt(r.rough)} mm²`],
  ];
  if (r.auto) {
    rowsHtml.push(
      ['Support on important faces', fmt(r.auto.support)],
      ['Rough overhang on important faces', fmt(r.auto.rough, 0)],
      ['Stair-stepping on important faces', fmt(r.auto.stair, 0)],
      ['Thin parts lying flat', `${fmt(r.auto.thinFlat, 2)}${r.auto.partElev.length ? ` <span class="muted">(long axes at ${r.auto.partElev.map((e) => `${e.toFixed(0)}°`).join(', ')})</span>` : ''}`, '0 is upright and 1 is flat.'],
    );
  }
  rowsHtml.push(
    ['Footprint', `${fmt(r.footprint)} mm²`, 'Flat contact area with the bed.'],
    [state.settings.baseMode === 'keep' ? 'Bed contact' : 'Bed contact (figure only)', '<span id="contact-line"></span>'],
    ['Build height', `${fmt(r.height)} mm`],
  );
  state.rowSlots.forEach((s, k) => {
    const f = r.features[k];
    if (f) rowsHtml.push([`“${state.features[s].name}”`, `support ${fmt(f.support)} mm² · rough ${fmt(f.rough)} mm² · long axis ${fmt(f.longElev, 0)}° · thickness axis ${fmt(f.thickTilt, 0)}°`]);
  });
  rowsHtml.push(['Up vector', `<span class="muted">${vecStr(r.u)}</span>`]);
  const metricsTable = `<table class="kv">${rowsHtml.map(([k, v, t]) => `<tr${t ? ` title="${t}"` : ''}><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
  host.innerHTML = `
    <div class="slicer">
      <b>PrusaSlicer 2.9 / OrcaSlicer 2.5:</b> import the original file and set coordinates to “World”.
      Under “Rotate”, enter <b>X = ${ang.x.toFixed(2)}°</b> and press Enter, then <b>Y = ${ang.y.toFixed(2)}°</b> and press Enter.
      Order matters, and Z is free. Verified against both slicers’ source.
      <div class="slicer-note">Then turn on supports. In PrusaSlicer, open “Paint-on supports” and click “Automatic painting”: it adds enforcers where the print could lift off the bed or tip over. OrcaSlicer has no automatic painting, so paint enforcers near the base by hand.</div>
    </div>
    <div style="display:flex; gap:6px; align-items:start">
      <button id="exp-stl">Export STL</button><button id="exp-3mf">Export 3MF</button>
    </div>
    <details id="sel-metrics" class="sel-metrics"${state.showMetrics ? ' open' : ''}>
      <summary>See metrics</summary>
      ${metricsTable}
    </details>`;
  $('sel-metrics').addEventListener('toggle', (e) => { state.showMetrics = (e.target as HTMLDetailsElement).open; });
  const stlBtn = $('exp-stl') as HTMLButtonElement;
  stlBtn.onclick = () => exportRow(r, 'stl');
  if (labelGeom?.mode === 'deboss' && state.settings.baseMode === 'keep') {
    stlBtn.disabled = true;
    stlBtn.title = 'STL can’t carry a debossed label. Export 3MF, and PrusaSlicer cuts the letters in.';
  }
  ($('exp-3mf') as HTMLButtonElement).onclick = () => exportRow(r, '3mf');
  // Base contact (keep mode) or figure contact (cut mode).
  const keep = state.settings.baseMode === 'keep';
  const bm = currentBaseMask();
  let filter: Uint8Array | null = null;
  if (!keep) { filter = new Uint8Array(bm.length); for (let i = 0; i < bm.length; i++) filter[i] = bm[i] ? 0 : 1; }
  const c = bedContact(m.im.vertices, m.im.indices, m.fd, r.u, filter);
  const desc = c.kind === 'face' ? `${fmt(c.area)} mm² flat, ${fmt(c.span)} mm across`
    : c.kind === 'edge' ? `a ${fmt(c.span)} mm edge, no flat area`
    : c.kind === 'point' ? 'a single point, no flat area' : 'none';
  $('contact-line').textContent = desc[0].toUpperCase() + desc.slice(1);
  $('base-contact').textContent = keep ? `${desc[0].toUpperCase()}${desc.slice(1)}.` : '';
}

function download(data: BlobPart, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportRow(r: OrientationResult, kind: 'stl' | '3mf'): void {
  const m = state.model;
  if (!m) return;
  const label = state.settings.baseMode === 'keep' ? labelGeom : null;
  const [oriented, lab] = orientWith(m.positions, label?.pos ?? null, r.u, label?.mode === 'emboss');
  const name = `${m.name}_t${r.tilt}_a${r.az}.${kind}`;
  if (kind === 'stl') {
    // An embossed label joins the model; a debossed one can't be carried (the button is disabled).
    let soup = oriented;
    if (lab && label!.mode === 'emboss') { soup = new Float32Array(oriented.length + lab.length); soup.set(oriented); soup.set(lab, oriented.length); }
    download(writeBinarySTL(soup, `deli-slice tilt ${r.tilt} az ${r.az}`), name, 'model/stl');
  } else {
    const extra = lab ? { ...indexMesh(lab), name: 'Label', type: label!.mode === 'emboss' ? 'ModelPart' as const : 'NegativeVolume' as const } : null;
    download(write3MF(indexMesh(oriented), m.name, extra) as BlobPart, name, 'model/3mf');
  }
}

// ---------------- toolbar ----------------

$<HTMLInputElement>('tb-features').addEventListener('change', (e) => {
  state.showFeatures = (e.target as HTMLInputElement).checked;
  refreshColors();
});
$('tb-reset').addEventListener('click', () => viewer.resetCamera());
$<HTMLSelectElement>('tb-overlay').addEventListener('change', (e) => {
  state.overlay = (e.target as HTMLSelectElement).value as typeof state.overlay;
  refreshColors();
});

// ---------------- theme switch ----------------

function renderThemeSwitch(): void {
  const el = $<HTMLButtonElement>('theme-switch');
  const dark = effectiveTheme() === 'dark';
  el.setAttribute('aria-checked', String(dark));
  el.title = `Switch to ${dark ? 'light' : 'dark'} mode`;
}
$('theme-switch').addEventListener('click', toggleTheme);
onThemeChange(renderThemeSwitch);
renderThemeSwitch();

// ---------------- init ----------------

renderFeatures();
renderWeights();
renderSelected();
renderLegend();
labelsChanged();
setupInfo();
(window as unknown as { deliSlice: unknown }).deliSlice = { state };
