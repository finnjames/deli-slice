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
import { describeLean, orientPositions, slicerWorldAngles, validLabels, type AxisName, type LeanLabels } from './core/orient';
import { Viewer, FEATURE_COLORS, CLASS_COLORS } from './ui/viewer';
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
  features: Array.from({ length: MAX_FEATURES }, (_, i): FeatureSlot => ({ name: `feature ${i + 1}`, axes: null, faces: 0 })),
  activeFeature: 0,
  weights: structuredClone(DEFAULT_WEIGHTS) as Weights,
  labels: { front: '-X', right: '+Y', possessive: 'its' } as LeanLabels,
  rows: [] as OrientationResult[],
  /** Feature slot index for each entry in rows[i].features. */
  rowSlots: [] as number[],
  pareto: new Map<OrientationResult, boolean>(),
  score: new Map<OrientationResult, number>(),
  rankIdx: new Map<OrientationResult, number>(),
  selected: null as OrientationResult | null,
  cmpA: null as OrientationResult | null,
  cmpB: null as OrientationResult | null,
  sortKey: 'rank',
  sortAsc: true,
  unrotated: false,
  showFeatures: true,
  sweepId: 0,
  overlay: 'overhang' as 'overhang' | 'thickness' | 'segments' | 'importance',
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
const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const keyOf = (r: OrientationResult) => `${r.tilt}|${r.az}`;

// ---------------- viewer ----------------

const viewer = new Viewer($('viewer'));

// ---------------- worker ----------------

let worker: Worker | null = null;
let workerBusy = false;

function newWorker(): Worker {
  const w = new Worker(new URL('./worker/sweep.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<WorkerResponse>) => onWorkerMessage(e.data);
  w.onerror = (e) => setStatus(`Worker error: ${e.message}`);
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
    setStatus(`${m.rows.length} orientations in ${(m.ms / 1000).toFixed(1)} s (${state.model!.fd.count.toLocaleString()} faces).`);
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

function runSweep(): void {
  const m = state.model;
  if (!m) return;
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
    state.selected = state.cmpA = state.cmpB = null;
    state.rows = [];
    state.settings.baseTop = detected.top ?? bb.min[2] - 1;
    $('file-name').textContent = `${file.name} · ${fd.count.toLocaleString()} triangles · ${fmt(bb.max[0] - bb.min[0])}×${fmt(bb.max[1] - bb.min[1])}×${fmt(bb.max[2] - bb.min[2])} mm`;
    worker?.terminate();
    worker = newWorker();
    workerBusy = false;
    state.preview = null;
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

function setupBaseControls(): void {
  const m = state.model!;
  const range = $<HTMLInputElement>('base-top');
  const num = $<HTMLInputElement>('base-top-num');
  const H = m.bb.max[2] - m.bb.min[2];
  range.min = String(m.bb.min[2] - 0.01);
  range.max = String(m.bb.min[2] + 0.5 * H);
  const top = state.settings.baseTop ?? m.bb.min[2];
  range.value = String(top);
  num.value = top.toFixed(2);
  const d = m.detected;
  $('base-detected').textContent = d.top !== null
    ? `Detected flat base top at z = ${d.top.toFixed(2)} mm (${d.flatArea.toFixed(0)} mm² flat area).`
    : 'No flat base detected; nothing is treated as base unless you raise the slider.';
}

let baseViewTimer = 0;
function setBaseTop(v: number): void {
  if (!Number.isFinite(v)) return;
  state.settings.baseTop = v;
  $<HTMLInputElement>('base-top').value = String(v);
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
    refreshSelectedView();
    rerunThin();
    scheduleSweep(0);
  }),
);

// ---------------- thresholds ----------------

for (const [id, key] of [['th-support', 'supportDeg'], ['th-rough', 'roughDeg'], ['th-bed', 'bedExclusion']] as const) {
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
  host.innerHTML = '';
  state.features.forEach((f, k) => {
    const el = document.createElement('div');
    el.className = 'feat';
    const c = FEATURE_COLORS[k].map((x) => Math.round(x * 255)).join(',');
    const bb = state.model?.bb;
    const d = (i: number, hi: boolean) => (bb ? (hi ? bb.max[i] : bb.min[i]).toFixed(1) : '');
    el.innerHTML = `
      <div class="head">
        <input type="radio" name="active-feature" ${state.activeFeature === k ? 'checked' : ''} title="Active for brush" />
        <span class="dot" style="background: rgb(${c})"></span>
        <input type="text" value="${f.name.replace(/"/g, '&quot;')}" />
        <span class="muted small">${f.faces} faces</span>
        <button class="small-btn clear">Clear</button>
      </div>
      <div class="axes">${f.axes
        ? `Long ${vecStr(f.axes.long)} · ${f.axes.extents[0].toFixed(1)} mm<br>Width ${vecStr(f.axes.width)} · ${f.axes.extents[1].toFixed(1)} mm<br>Thickness ${vecStr(f.axes.thick)} · ${f.axes.extents[2].toFixed(1)} mm`
        : 'Not defined. Use a detected part, a click tool, or box selection.'}</div>
      <details><summary class="small">Box selection (face centroids)</summary>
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
    (el.querySelector('input[type="radio"]') as HTMLInputElement).addEventListener('change', () => { state.activeFeature = k; });
    (el.querySelector('input[type="text"]') as HTMLInputElement).addEventListener('change', (e) => {
      f.name = (e.target as HTMLInputElement).value || `feature ${k + 1}`;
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
}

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
}

function thinOptions() {
  return {
    ...DEFAULT_THIN,
    maxThickness: +$<HTMLInputElement>('thin-max').value || DEFAULT_THIN.maxThickness,
    minArea: +$<HTMLInputElement>('thin-min').value || 0,
  };
}

function segOptions() {
  return {
    ...DEFAULT_SEGMENT,
    levels: Math.round(+$<HTMLInputElement>('seg-levels').value) || DEFAULT_SEGMENT.levels,
    smoothness: +$<HTMLInputElement>('seg-smooth').value,
  };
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
  geoStatus(`Part analysis: measuring thickness (${nw} workers)…`);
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
    if (r.type === 'error') geoStatus(`Part finding failed: ${r.message}`);
    else if (r.type === 'analyzed') {
      state.geo.adj = r.adj;
      state.geo.thickness = r.thickness;
      state.geo.parts = r.parts;
      state.geo.seg = r.seg;
      state.geo.importance = r.importance;
      geoStatus(`Part analysis done in ${((ms + r.ms) / 1000).toFixed(1)} s: ${r.parts.filter((p) => p.elongated).length} elongated thin parts, ${r.seg.segments.length} segments.`);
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
      geoStatus(`Part analysis: ${r.seg.segments.length} segments.`);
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

for (const id of ['thin-max', 'thin-min']) $(id).addEventListener('change', rerunThin);
$('seg-run').addEventListener('click', () => {
  if (!geoMain || !state.geo.adj) return;
  geoStatus('Part analysis: segmenting…');
  const msg: GeoRequest = { type: 'segment', segment: segOptions() };
  geoMain.postMessage(msg);
});

function assignFaces(slot: number, faces: ArrayLike<number>, name: string | null, mode: 'replace' | 'add' | 'remove'): void {
  const b = 1 << slot;
  if (mode === 'replace') for (let i = 0; i < state.featureBits.length; i++) state.featureBits[i] &= ~b;
  for (let k = 0; k < faces.length; k++) {
    const f = faces[k];
    state.featureBits[f] = mode === 'remove' ? state.featureBits[f] & ~b : state.featureBits[f] | b;
  }
  const f = state.features[slot];
  if (name && /^feature \d$/.test(f.name)) f.name = name;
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
        <span class="muted">Use as</span>
        ${state.features.map((f, k) => `<button class="small-btn use" data-k="${k}" title="Replace ${f.name}">${k + 1}</button>`).join('')}
      </div>`;
    (el.querySelector('.prev') as HTMLButtonElement).onclick = () => {
      state.preview = state.preview?.key === key ? null : { key, faces: p.faces };
      renderThinList();
      refreshColors();
    };
    el.querySelectorAll<HTMLButtonElement>('.use').forEach((btn) => {
      btn.onclick = () => {
        state.preview = null;
        assignFaces(+btn.dataset.k!, p.faces, label.toLowerCase(), 'replace');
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
    d.innerHTML = `<summary class="small">${rest.length} other thin region${rest.length > 1 ? 's' : ''}</summary>`;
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

// ---------------- advanced panel ----------------

const advanced = $<HTMLDetailsElement>('advanced');
try { advanced.open = localStorage.getItem('deli-slice.advanced') === '1'; } catch { /* storage unavailable */ }
advanced.addEventListener('toggle', () => {
  try { localStorage.setItem('deli-slice.advanced', advanced.open ? '1' : '0'); } catch { /* storage unavailable */ }
  if (!advanced.open) {
    // Closing the panel turns off click tools and previews so nothing selects invisibly.
    const orbit = document.querySelector<HTMLInputElement>('input[name="tool"][value="orbit"]');
    if (orbit && !orbit.checked) { orbit.checked = true; orbit.dispatchEvent(new Event('change')); }
    if (state.preview) { state.preview = null; renderThinList(); refreshColors(); }
  }
});

/** "Show features" only matters once a feature has faces. */
function updateFeatureToggle(): void {
  $('tb-features-wrap').hidden = !state.features.some((f) => f.faces > 0);
}

// ---------------- click tools ----------------

document.querySelectorAll<HTMLInputElement>('input[name="tool"]').forEach((el) =>
  el.addEventListener('change', () => {
    state.tool = el.value as typeof state.tool;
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
  if (!state.geo.adj) { setStatus('Wait for the thickness pass to finish before using this tool.'); return; }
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
  host.innerHTML = '';
  if (w.mode === 'auto') { renderAutoWeights(host); return; }
  if (w.mode !== 'weighted') return;
  const add = (label: string, get: () => number, set: (v: number) => void) => {
    const row = document.createElement('div');
    row.className = 'row small';
    row.innerHTML = `<label>${label}</label><input type="range" min="0" max="2" step="0.1" value="${get()}" /><span>${get().toFixed(1)}</span>`;
    const inp = row.querySelector('input') as HTMLInputElement;
    inp.addEventListener('input', () => {
      set(+inp.value);
      (row.querySelector('span') as HTMLElement).textContent = (+inp.value).toFixed(1);
      reRank();
    });
    host.appendChild(row);
  };
  add('Support-needed area', () => w.support, (v) => (w.support = v));
  add('Rough-overhang area', () => w.rough, (v) => (w.rough = v));
  add('Build height', () => w.height, (v) => (w.height = v));
  state.features.forEach((f, k) => {
    if (!f.axes) return;
    add(`${f.name}: steep long axis`, () => w.featureElev[k], (v) => (w.featureElev[k] = v));
    add(`${f.name}: support area`, () => w.featureSupport[k], (v) => (w.featureSupport[k] = v));
  });
  const note = document.createElement('p');
  note.className = 'muted small';
  note.textContent = 'Each metric is scaled 0–1 across all rows, then weighted and summed; lower is better.';
  host.appendChild(note);
}

function renderAutoWeights(host: HTMLElement): void {
  const w = state.weights;
  const imp = state.geo.importance;
  const intro = document.createElement('p');
  intro.className = 'muted small';
  intro.innerHTML = imp
    ? 'Ranks by support and rough overhang on <b>important</b> surfaces (thin and finely detailed faces count up to 4×), and by how flat the detected thin parts lie. Use “Color: importance” to see the weights.'
    : 'Waiting for the thickness pass; rows are ranked by support area until it finishes.';
  host.appendChild(intro);
  const add = (label: string, title: string, get: () => number, set: (v: number) => void) => {
    const row = document.createElement('div');
    row.className = 'row small';
    row.title = title;
    row.innerHTML = `<label>${label}</label><input type="range" min="0" max="2" step="0.1" value="${get()}" /><span>${get().toFixed(1)}</span>`;
    const inp = row.querySelector('input') as HTMLInputElement;
    inp.addEventListener('input', () => {
      set(+inp.value);
      (row.querySelector('span') as HTMLElement).textContent = (+inp.value).toFixed(1);
      reRank();
    });
    host.appendChild(row);
  };
  add('Supports on important faces', 'Importance-weighted support-needed area, scaled 0–1 across rows', () => w.autoSupport, (v) => (w.autoSupport = v));
  add('Rough overhang on important faces', 'Importance-weighted rough-overhang area, scaled 0–1 across rows', () => w.autoRough, (v) => (w.autoRough = v));
  add('Thin parts lying flat', 'Weighted mean of cos²(elevation) over the tracked thin parts: 0 = all vertical, 1 = all flat', () => w.autoThin, (v) => (w.autoThin = v));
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
}

$<HTMLSelectElement>('rank-mode').addEventListener('change', (e) => {
  state.weights.mode = (e.target as HTMLSelectElement).value as Weights['mode'];
  renderWeights();
  reRank();
  scheduleSweep(0); // refine around the new top 5
});
$('rerun').addEventListener('click', () => runSweep());

/** Weights are stored per feature slot; ranking functions index by result feature position. */
function weightsForRows(): Weights {
  const w = state.weights;
  return { ...w, featureElev: state.rowSlots.map((s) => w.featureElev[s] ?? 0), featureSupport: state.rowSlots.map((s) => w.featureSupport[s] ?? 0) };
}

function reRank(): void {
  const w = weightsForRows();
  const front = paretoFront(state.rows, w.mode);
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
  state.cmpA = find(state.cmpA);
  state.cmpB = find(state.cmpB);
  const prevSel = find(state.selected);
  reRank();
  state.selected = prevSel ?? rank(state.rows, weightsForRows())[0] ?? null;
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
  state.labels = { front, right, possessive: $<HTMLInputElement>('lbl-poss').value || "the model's" };
  let warn = '';
  if (!validLabels(front, right)) warn = 'Front and right must be on different axes.';
  else {
    // Right-handed check: right should equal front × up.
    const f = front[1] === 'X' ? [front[0] === '+' ? 1 : -1, 0] : [0, front[0] === '+' ? 1 : -1];
    const expected = [f[1], -f[0]]; // front × z
    const r = right[1] === 'X' ? [right[0] === '+' ? 1 : -1, 0] : [0, right[0] === '+' ? 1 : -1];
    if (expected[0] !== r[0] || expected[1] !== r[1]) warn = 'Right is mirrored relative to front (a figure facing front would have its right on the other side).';
  }
  $('lbl-warn').textContent = warn;
  renderTable();
  renderSelected();
}
for (const id of ['lbl-front', 'lbl-right', 'lbl-poss']) $(id).addEventListener('change', labelsChanged);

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
    { key: 'pareto', label: 'P', title: 'Pareto front: no other row is at least as good on every metric and better on one. Metrics: support, rough, and feature long-axis elevation; in Auto mode, the three auto metrics.', value: (r) => (state.pareto.get(r) ? 0 : 1), render: (r) => (state.pareto.get(r) ? '★' : ''), cls: 'pareto' },
    { key: 'tilt', label: 'Tilt°', value: (r) => r.tilt, cls: 'tilt' },
    { key: 'az', label: 'Az°', value: (r) => r.az },
    { key: 'lean', label: 'Lean (top tips…)', cls: 'lean', value: (r) => describeLean(r.u, state.labels).words, render: (r) => { const d = describeLean(r.u, state.labels); return `<span title="${d.axes}">${d.words}</span>`; } },
    { key: 'support', label: 'Support mm²', value: (r) => r.support, render: (r) => fmt(r.support) },
    { key: 'rough', label: 'Rough mm²', value: (r) => r.rough, render: (r) => fmt(r.rough) },
    { key: 'height', label: 'Height mm', value: (r) => r.height, render: (r) => fmt(r.height) },
  ];
  state.rowSlots.forEach((slot, k) => {
    const n = state.features[slot].name;
    cols.push(
      { key: `f${k}s`, label: `${n} sup`, value: (r) => r.features[k]?.support ?? 0, render: (r) => fmt(r.features[k]?.support ?? NaN) },
      { key: `f${k}r`, label: `${n} rough`, value: (r) => r.features[k]?.rough ?? 0, render: (r) => fmt(r.features[k]?.rough ?? NaN) },
      { key: `f${k}e`, label: `${n} long∠`, title: 'Long-axis elevation from horizontal, asin|L·u|. Steeper is better for thin blades.', value: (r) => -(r.features[k]?.longElev ?? 0), render: (r) => fmt(r.features[k]?.longElev ?? NaN, 0) },
      { key: `f${k}t`, label: `${n} thick∠`, title: 'Thickness-axis tilt, asin|T·u|', value: (r) => r.features[k]?.thickTilt ?? 0, render: (r) => fmt(r.features[k]?.thickTilt ?? NaN, 0) },
    );
  });
  if (state.rows[0]?.auto) {
    cols.push(
      { key: 'isup', label: 'Imp. sup', title: 'Importance-weighted support-needed area (mm² × weight)', value: (r) => r.auto?.support ?? 0, render: (r) => fmt(r.auto?.support ?? NaN) },
      { key: 'irough', label: 'Imp. rough', title: 'Importance-weighted rough-overhang area', value: (r) => r.auto?.rough ?? 0, render: (r) => fmt(r.auto?.rough ?? NaN, 0) },
      { key: 'tflat', label: 'Thin flat', title: 'How flat the tracked thin parts lie: weighted mean of cos²(long-axis elevation). 0 = vertical, 1 = flat.', value: (r) => r.auto?.thinFlat ?? 0, render: (r) => fmt(r.auto?.thinFlat ?? NaN, 2) },
    );
  }
  if (state.weights.mode !== 'lex') cols.push({ key: 'score', label: 'Score', value: (r) => state.score.get(r) ?? 0, render: (r) => fmt(state.score.get(r) ?? NaN, 3) });
  cols.push({
    key: 'cmp', label: 'A / B', value: () => 0,
    render: (r) => `<input type="radio" name="cmpA" data-cmp="a" ${state.cmpA === r ? 'checked' : ''}/> <input type="radio" name="cmpB" data-cmp="b" ${state.cmpB === r ? 'checked' : ''}/>`,
  });
  return cols;
}

function renderTable(): void {
  const table = $<HTMLTableElement>('results');
  const cols = columns();
  let rows = state.rows;
  if ($<HTMLInputElement>('pareto-only').checked) rows = rows.filter((r) => state.pareto.get(r));
  const col = cols.find((c) => c.key === state.sortKey) ?? cols[0];
  rows = [...rows].sort((a, b) => {
    const va = col.value(a), vb = col.value(b);
    const c = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number);
    return state.sortAsc ? c : -c;
  });
  const head = `<thead><tr>${cols.map((c) => `<th data-k="${c.key}" class="${c.cls ?? ''} ${c.key === state.sortKey ? `sorted ${state.sortAsc ? 'asc' : ''}` : ''}" title="${c.title ?? ''}">${c.label}</th>`).join('')}</tr></thead>`;
  const body = rows
    .map((r, i) => `<tr data-i="${i}" class="${r === state.selected ? 'sel' : ''} ${r.refined ? 'refined' : ''}">${cols.map((c) => `<td class="${c.cls ?? ''}">${c.render ? c.render(r) : c.value(r)}</td>`).join('')}</tr>`)
    .join('');
  table.innerHTML = head + `<tbody>${body}</tbody>`;
  $('table-count').textContent = state.rows.length ? `${rows.length} of ${state.rows.length} rows · a dot after the tilt marks a 1° refinement row` : '';
  table.querySelectorAll('th').forEach((th) =>
    th.addEventListener('click', () => {
      const k = th.dataset.k!;
      if (k === 'cmp') return;
      if (state.sortKey === k) state.sortAsc = !state.sortAsc;
      else { state.sortKey = k; state.sortAsc = true; }
      renderTable();
    }),
  );
  table.querySelectorAll('tbody tr').forEach((tr) => {
    const r = rows[+(tr as HTMLElement).dataset.i!];
    tr.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.dataset.cmp) {
        if (t.dataset.cmp === 'a') state.cmpA = r; else state.cmpB = r;
        $<HTMLButtonElement>('compare-btn').disabled = !(state.cmpA && state.cmpB);
        return;
      }
      state.selected = r;
      table.querySelectorAll('tr.sel').forEach((x) => x.classList.remove('sel'));
      tr.classList.add('sel');
      refreshSelectedView();
    });
  });
  $<HTMLButtonElement>('compare-btn').disabled = !(state.cmpA && state.cmpB);
}
$('pareto-only').addEventListener('change', renderTable);

// ---------------- selected orientation ----------------

function refreshModelView(resetCamera: boolean): void {
  const m = state.model;
  if (!m) return;
  viewer.setModel({ positions: m.positions, fd: m.fd, vertices: m.im.vertices }, currentBaseMask(), resetCamera);
  viewer.setBaseCut(state.settings.baseMode === 'cut');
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
      : '<span>Importance appears after the thickness pass.</span>';
  } else if (state.overlay === 'segments') {
    host.innerHTML = state.geo.seg ? '<span>One color per segment (thickness-based)</span>' : '<span>Segments appear after the thickness pass.</span>';
  } else {
    host.innerHTML = '<span><i style="background: #db2424"></i>support needed</span><span><i style="background: #fa941f"></i>rough overhang</span><span><i style="background: #b8b8bd"></i>fine</span>';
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
  viewer.setOrientation(state.unrotated ? null : state.selected?.u ?? null);
  refreshColors();
  renderSelected();
}

function renderSelected(): void {
  const host = $('selected');
  const r = state.selected;
  const m = state.model;
  if (!r || !m) { host.innerHTML = '<span class="muted">Load a model to analyze.</span>'; return; }
  const lean = describeLean(r.u, state.labels);
  const ang = slicerWorldAngles(r.u);
  const feats = state.rowSlots
    .map((s, k) => {
      const f = r.features[k];
      return f ? `<span><b>${state.features[s].name}</b>: support ${fmt(f.support)} · rough ${fmt(f.rough)} mm² · long axis ${fmt(f.longElev, 0)}° · thickness axis ${fmt(f.thickTilt, 0)}°</span>` : '';
    })
    .join('');
  host.innerHTML = `
    <div>
      <div><b>Tilt ${r.tilt}°, azimuth ${r.az}°</b> — top tips ${lean.words} <span class="muted">(${lean.axes})</span></div>
      <div class="metrics"><span>Support needed <b>${fmt(r.support)}</b> mm²</span><span>Rough overhang <b>${fmt(r.rough)}</b> mm²</span><span>Build height <b>${fmt(r.height)}</b> mm</span>
      <span class="muted">up vector ${vecStr(r.u)}</span></div>
      <div class="metrics">${feats}</div>
      ${r.auto ? `<div class="metrics"><span>Important-surface support <b>${fmt(r.auto.support)}</b></span><span>rough <b>${fmt(r.auto.rough, 0)}</b></span><span>thin parts lying flat <b>${fmt(r.auto.thinFlat, 2)}</b>${r.auto.partElev.length ? ` <span class="muted">(long-axis elevation ${r.auto.partElev.map((e) => `${e.toFixed(0)}°`).join(', ')})</span>` : ''}</span></div>` : ''}
      <div id="contact-line" class="small"></div>
    </div>
    <div style="display:flex; gap:6px; align-items:start">
      <button id="exp-stl">Export STL</button><button id="exp-3mf">Export 3MF</button>
    </div>
    <div class="slicer">
      <b>PrusaSlicer 2.9 / OrcaSlicer 2.5:</b> import the original file, select the object, set coordinates to <b>World</b>,
      type Rotate <b>X = ${ang.x.toFixed(2)}°</b> and press Enter, then Rotate <b>Y = ${ang.y.toFixed(2)}°</b> and press Enter (order matters; rotation about Z is free).
      Both slicers apply each typed value as a relative right-handed rotation about the world axis (verified in source: PrusaSlicer version_2.9.7, OrcaSlicer v2.5.3).
      Not verified for PrusaSlicer 3.0 alphas or other versions — use the exported file there.
    </div>`;
  ($('exp-stl') as HTMLButtonElement).onclick = () => exportRow(r, 'stl');
  ($('exp-3mf') as HTMLButtonElement).onclick = () => exportRow(r, '3mf');
  // Base contact (keep mode) or figure contact (cut mode).
  const keep = state.settings.baseMode === 'keep';
  const bm = currentBaseMask();
  let filter: Uint8Array | null = null;
  if (!keep) { filter = new Uint8Array(bm.length); for (let i = 0; i < bm.length; i++) filter[i] = bm[i] ? 0 : 1; }
  const c = bedContact(m.im.vertices, m.im.indices, m.fd, r.u, filter);
  const what = keep ? 'Base on the bed' : 'Figure (base removed) on the bed';
  const desc = c.kind === 'face' ? `flat contact, ${fmt(c.area)} mm² (span ${fmt(c.span)} mm)`
    : c.kind === 'edge' ? `touches only along an edge/arc about ${fmt(c.span)} mm long — no flat contact`
    : c.kind === 'point' ? 'touches at a point — no flat contact' : 'no contact';
  $('contact-line').textContent = `${what}: ${desc}.`;
  $('base-contact').textContent = keep ? `${desc}.` : '';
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
  const oriented = orientPositions(m.positions, r.u);
  const name = `${m.name}_t${r.tilt}_a${r.az}.${kind}`;
  if (kind === 'stl') download(writeBinarySTL(oriented, `deli-slice tilt ${r.tilt} az ${r.az}`), name, 'model/stl');
  else {
    const im = indexMesh(oriented);
    download(write3MF(im.vertices, im.indices, m.name) as BlobPart, name, 'model/3mf');
  }
}

// ---------------- toolbar ----------------

$<HTMLInputElement>('tb-unrotated').addEventListener('change', (e) => {
  state.unrotated = (e.target as HTMLInputElement).checked;
  refreshSelectedView();
});
$<HTMLInputElement>('tb-below').addEventListener('change', (e) => viewer.setBelowView((e.target as HTMLInputElement).checked));
$<HTMLInputElement>('tb-features').addEventListener('change', (e) => {
  state.showFeatures = (e.target as HTMLInputElement).checked;
  refreshColors();
});
$('tb-reset').addEventListener('click', () => viewer.resetCamera());
$<HTMLSelectElement>('tb-overlay').addEventListener('change', (e) => {
  state.overlay = (e.target as HTMLSelectElement).value as typeof state.overlay;
  refreshColors();
});

// ---------------- comparison ----------------

let cmpViewers: [Viewer, Viewer] | null = null;

function openCompare(): void {
  const m = state.model;
  const a = state.cmpA, b = state.cmpB;
  if (!m || !a || !b) return;
  $('compare').hidden = false;
  if (!cmpViewers) cmpViewers = [new Viewer($('cmp-a')), new Viewer($('cmp-b'))];
  const bm = currentBaseMask();
  [a, b].forEach((r, i) => {
    const v = cmpViewers![i];
    v.setModel({ positions: m.positions, fd: m.fd, vertices: m.im.vertices }, bm, true);
    v.setBaseCut(state.settings.baseMode === 'cut');
    v.setOrientation(r.u);
    v.setColors(classifyFaces(m.fd, m.im.vertices, m.im.indices, state.settings, r.u), state.showFeatures ? state.featureBits : null, state.features.map((f) => f.faces > 0));
    $(i === 0 ? 'cmp-a-title' : 'cmp-b-title').textContent = `${i === 0 ? 'A' : 'B'}: tilt ${r.tilt}°, az ${r.az}° — ${describeLean(r.u, state.labels).words}`;
  });
  const rowsSpec: [string, (r: OrientationResult) => number, number][] = [
    ['Support needed (mm²)', (r) => r.support, 1],
    ['Rough overhang (mm²)', (r) => r.rough, 1],
    ['Build height (mm)', (r) => r.height, 1],
  ];
  if (a.auto && b.auto) {
    rowsSpec.push(['Important-surface support', (r) => r.auto!.support, 1], ['Important-surface rough', (r) => r.auto!.rough, 0], ['Thin parts lying flat (0–1)', (r) => r.auto!.thinFlat, 2]);
  }
  state.rowSlots.forEach((s, k) => {
    const n = state.features[s].name;
    rowsSpec.push([`${n} support (mm²)`, (r) => r.features[k].support, 1], [`${n} rough (mm²)`, (r) => r.features[k].rough, 1], [`${n} long-axis elevation (°)`, (r) => r.features[k].longElev, 0], [`${n} thickness-axis tilt (°)`, (r) => r.features[k].thickTilt, 0]);
  });
  $('cmp-table').innerHTML = `<thead><tr><th style="text-align:left">Metric</th><th>A</th><th>B</th><th>B − A</th></tr></thead><tbody>${rowsSpec
    .map(([n, f, d]) => `<tr><td style="text-align:left">${n}</td><td>${fmt(f(a), d)}</td><td>${fmt(f(b), d)}</td><td>${(f(b) - f(a) >= 0 ? '+' : '') + fmt(f(b) - f(a), d)}</td></tr>`)
    .join('')}</tbody>`;
}
$('compare-btn').addEventListener('click', openCompare);
$('compare-close').addEventListener('click', () => { $('compare').hidden = true; });

// ---------------- init ----------------

renderFeatures();
renderWeights();
renderSelected();
renderLegend();
labelsChanged();
(window as unknown as { deliSlice: unknown }).deliSlice = { state };
