// Orientation metrics and the sweep. Pure functions on typed arrays; runs in a worker.

import type { FaceData, Vec3 } from './mesh';
import { upVector } from './orient';

export type BaseMode = 'cut' | 'keep';

export interface FeatureAxes {
  name: string;
  /** Unit long axis (largest variance). */
  long: Vec3;
  width: Vec3;
  /** Unit thickness axis (smallest variance). */
  thick: Vec3;
  extents: Vec3; // along long, width, thick
  centroid: Vec3;
  vertexCount: number;
}

export interface Settings {
  baseMode: BaseMode;
  /** Base-top height; faces with centroid z <= baseTop are base. null = no base. */
  baseTop: number | null;
  supportDeg: number;
  roughDeg: number;
  /** Faces whose centroid is within this height of the lowest point are ignored. */
  bedExclusion: number;
}

export const DEFAULT_SETTINGS: Settings = {
  baseMode: 'cut',
  baseTop: null,
  supportDeg: 20,
  roughDeg: 45,
  bedExclusion: 0.3,
};

export interface FeatureMetrics {
  support: number;
  rough: number;
  /** asin|L·u| in degrees: elevation of the long axis from horizontal. */
  longElev: number;
  /** asin|T·u| in degrees. */
  thickTilt: number;
}

/** Automatic-importance metrics (present when importance was supplied to prepare()). */
export interface AutoMetrics {
  /** Σ importance × area over support-needed faces. */
  support: number;
  /** Σ importance × area over rough-overhang faces. */
  rough: number;
  /** Σ part weight × cos²(long-axis elevation): 1 = every tracked thin part lies flat, 0 = all vertical. */
  thinFlat: number;
  /** Long-axis elevation of each tracked part, degrees. */
  partElev: number[];
}

export interface OrientationResult {
  tilt: number;
  az: number;
  u: Vec3;
  support: number;
  rough: number;
  height: number;
  features: FeatureMetrics[];
  refined: boolean;
  auto: AutoMetrics | null;
}

/** Input for automatic weighting: per-face importance and the thin parts to keep steep. */
export interface AutoInput {
  weight: Float32Array;
  parts: { long: Vec3; weight: number }[];
}

export interface Prepared {
  settings: Settings;
  maxTiltDeg: number;
  // Candidate faces (non-base, could be a rough overhang for some u within maxTilt).
  n: number;
  nx: Float32Array; ny: Float32Array; nz: Float32Array;
  cx: Float32Array; cy: Float32Array; cz: Float32Array;
  area: Float32Array;
  feat: Uint8Array;
  // Vertices that define the lowest point and build height.
  vx: Float32Array; vy: Float32Array; vz: Float32Array;
  features: FeatureAxes[];
  /** Importance per candidate face (null when no auto input). */
  imp: Float32Array | null;
  autoParts: { long: Vec3; weight: number }[];
}

const D2R = Math.PI / 180;

/**
 * Select the faces and vertices a sweep needs. `featureBits[i]` has bit k set if face i
 * belongs to feature k.
 */
export function prepare(
  fd: FaceData,
  vertices: Float32Array,
  indices: Uint32Array,
  featureBits: Uint8Array,
  features: FeatureAxes[],
  settings: Settings,
  maxTiltDeg = 61,
  auto: AutoInput | null = null,
): Prepared {
  const useBase = settings.baseMode === 'keep' || settings.baseTop === null;
  const top = settings.baseTop ?? -Infinity;
  const isBase = (i: number) => !useBase && fd.cz[i] <= top;
  // A face can be a rough overhang for some u within maxTilt of +Z only if the angle
  // between its normal and -Z is below rough + maxTilt.
  const limit = Math.min(180, settings.roughDeg + maxTiltDeg + 1) * D2R;
  const nzMax = -Math.cos(limit); // n·(-z) > cos(limit)  <=>  nz < -cos(limit)
  let n = 0;
  const keep = new Uint8Array(fd.count);
  for (let i = 0; i < fd.count; i++) {
    if (isBase(i) || fd.area[i] === 0) continue;
    if (fd.nz[i] < nzMax) { keep[i] = 1; n++; }
  }
  const p: Prepared = {
    settings, maxTiltDeg, n,
    nx: new Float32Array(n), ny: new Float32Array(n), nz: new Float32Array(n),
    cx: new Float32Array(n), cy: new Float32Array(n), cz: new Float32Array(n),
    area: new Float32Array(n), feat: new Uint8Array(n),
    vx: new Float32Array(0), vy: new Float32Array(0), vz: new Float32Array(0),
    features,
    imp: auto ? new Float32Array(n) : null,
    autoParts: auto?.parts ?? [],
  };
  let j = 0;
  for (let i = 0; i < fd.count; i++) {
    if (!keep[i]) continue;
    p.nx[j] = fd.nx[i]; p.ny[j] = fd.ny[i]; p.nz[j] = fd.nz[i];
    p.cx[j] = fd.cx[i]; p.cy[j] = fd.cy[i]; p.cz[j] = fd.cz[i];
    p.area[j] = fd.area[i]; p.feat[j] = featureBits[i] ?? 0;
    if (p.imp && auto) p.imp[j] = auto.weight[i];
    j++;
  }
  // Vertices of included (non-base) faces.
  const nv = vertices.length / 3;
  const used = new Uint8Array(nv);
  let cnt = 0;
  for (let f = 0; f < fd.count; f++) {
    if (isBase(f)) continue;
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k];
      if (!used[v]) { used[v] = 1; cnt++; }
    }
  }
  p.vx = new Float32Array(cnt); p.vy = new Float32Array(cnt); p.vz = new Float32Array(cnt);
  j = 0;
  for (let v = 0; v < nv; v++) {
    if (!used[v]) continue;
    p.vx[j] = vertices[v * 3]; p.vy[j] = vertices[v * 3 + 1]; p.vz[j] = vertices[v * 3 + 2];
    j++;
  }
  return p;
}

export function evaluate(p: Prepared, tilt: number, az: number, refined = false): OrientationResult {
  const u = upVector(tilt, az);
  const [ux, uy, uz] = u;
  let lo = Infinity, hi = -Infinity;
  const { vx, vy, vz } = p;
  for (let i = 0; i < vx.length; i++) {
    const h = vx[i] * ux + vy[i] * uy + vz[i] * uz;
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  const cut = lo + p.settings.bedExclusion;
  const cs = Math.cos(p.settings.supportDeg * D2R);
  const cr = Math.cos(p.settings.roughDeg * D2R);
  let support = 0, rough = 0, wSupport = 0, wRough = 0;
  const imp = p.imp;
  const nf = p.features.length;
  const fs = [0, 0, 0], fr = [0, 0, 0];
  const { nx, ny, nz, cx, cy, cz, area, feat } = p;
  for (let i = 0; i < p.n; i++) {
    // theta = arccos(-n·u) is the face's slope from horizontal; it is a downward face
    // when n·u < 0. theta < T  <=>  -n·u > cos T.
    const m = -(nx[i] * ux + ny[i] * uy + nz[i] * uz);
    if (m <= 0 || m <= cr) continue;
    if (cx[i] * ux + cy[i] * uy + cz[i] * uz <= cut) continue;
    const a = area[i];
    rough += a;
    const sup = m > cs;
    if (sup) support += a;
    if (imp) {
      const wa = a * imp[i];
      wRough += wa;
      if (sup) wSupport += wa;
    }
    const f = feat[i];
    if (f) {
      for (let k = 0; k < nf; k++) {
        if (f & (1 << k)) {
          fr[k] += a;
          if (sup) fs[k] += a;
        }
      }
    }
  }
  const features: FeatureMetrics[] = p.features.map((ax, k) => ({
    support: fs[k],
    rough: fr[k],
    longElev: Math.asin(Math.min(1, Math.abs(ax.long[0] * ux + ax.long[1] * uy + ax.long[2] * uz))) / D2R,
    thickTilt: Math.asin(Math.min(1, Math.abs(ax.thick[0] * ux + ax.thick[1] * uy + ax.thick[2] * uz))) / D2R,
  }));
  let auto: AutoMetrics | null = null;
  if (imp) {
    let thinFlat = 0;
    const partElev = p.autoParts.map((ap) => {
      const s = Math.min(1, Math.abs(ap.long[0] * ux + ap.long[1] * uy + ap.long[2] * uz));
      thinFlat += ap.weight * (1 - s * s); // cos² of elevation
      return Math.asin(s) / D2R;
    });
    auto = { support: wSupport, rough: wRough, thinFlat, partElev };
  }
  return { tilt, az, u, support, rough, height: hi - lo, features, refined, auto };
}

/** Per-face class for display: 0 fine, 1 rough overhang, 2 support needed, 3 base (excluded). */
export function classifyFaces(
  fd: FaceData,
  vertices: Float32Array,
  indices: Uint32Array,
  settings: Settings,
  u: Vec3,
): Uint8Array {
  const useBase = settings.baseMode === 'keep' || settings.baseTop === null;
  const top = settings.baseTop ?? -Infinity;
  const out = new Uint8Array(fd.count);
  const [ux, uy, uz] = u;
  let lo = Infinity;
  for (let f = 0; f < fd.count; f++) {
    const base = !useBase && fd.cz[f] <= top;
    if (base) { out[f] = 3; continue; }
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k] * 3;
      const h = vertices[v] * ux + vertices[v + 1] * uy + vertices[v + 2] * uz;
      if (h < lo) lo = h;
    }
  }
  const cut = lo + settings.bedExclusion;
  const cs = Math.cos(settings.supportDeg * D2R);
  const cr = Math.cos(settings.roughDeg * D2R);
  for (let f = 0; f < fd.count; f++) {
    if (out[f] === 3) continue;
    const m = -(fd.nx[f] * ux + fd.ny[f] * uy + fd.nz[f] * uz);
    if (m <= 0 || m <= cr) continue;
    if (fd.cx[f] * ux + fd.cy[f] * uy + fd.cz[f] * uz <= cut) continue;
    out[f] = m > cs ? 2 : 1;
  }
  return out;
}

// ---------- ranking ----------

export interface Weights {
  /**
   * 'lex' = support-needed area, then rough overhang. 'weighted' = normalised sum of the
   * plain metrics. 'auto' = normalised sum of importance-weighted support, importance-
   * weighted rough overhang, and how flat the detected thin parts lie.
   */
  mode: 'lex' | 'weighted' | 'auto';
  support: number;
  rough: number;
  height: number;
  /** Per feature: weight on long-axis steepness (90° − elevation). */
  featureElev: number[];
  /** Per feature: weight on the feature's support-needed area. */
  featureSupport: number[];
  /** Auto mode weights. */
  autoSupport: number;
  autoRough: number;
  autoThin: number;
}

export const DEFAULT_WEIGHTS: Weights = {
  mode: 'lex',
  support: 1,
  rough: 0.5,
  height: 0,
  featureElev: [0, 0, 0],
  featureSupport: [0, 0, 0],
  autoSupport: 1,
  autoRough: 0.5,
  autoThin: 1,
};

/** Weighted score (lower is better); metrics are min-max normalised across `rows`. */
export function scores(rows: OrientationResult[], w: Weights): number[] {
  if (rows.length === 0) return [];
  if (w.mode === 'lex') {
    // Encode lexicographic order into a single number for display and sorting.
    const maxR = Math.max(...rows.map((r) => r.rough), 1);
    return rows.map((r) => r.support + (r.rough / maxR) * 1e-3);
  }
  const range = (vals: number[]) => {
    const lo = Math.min(...vals), hi = Math.max(...vals);
    return (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0);
  };
  if (w.mode === 'auto') {
    if (!rows.every((r) => r.auto)) return rows.map((r) => r.support); // no importance yet
    const as = range(rows.map((r) => r.auto!.support));
    const ar = range(rows.map((r) => r.auto!.rough));
    // thinFlat is already 0..1 and comparable across models; don't stretch tiny differences.
    return rows.map((r) => w.autoSupport * as(r.auto!.support) + w.autoRough * ar(r.auto!.rough) + w.autoThin * r.auto!.thinFlat);
  }
  const ns = range(rows.map((r) => r.support));
  const nr = range(rows.map((r) => r.rough));
  const nh = range(rows.map((r) => r.height));
  const nf = rows[0].features.length;
  const ne = Array.from({ length: nf }, (_, k) => range(rows.map((r) => 90 - r.features[k].longElev)));
  const nfs = Array.from({ length: nf }, (_, k) => range(rows.map((r) => r.features[k].support)));
  return rows.map((r) => {
    let s = w.support * ns(r.support) + w.rough * nr(r.rough) + w.height * nh(r.height);
    for (let k = 0; k < nf; k++) s += (w.featureElev[k] ?? 0) * ne[k](90 - r.features[k].longElev) + (w.featureSupport[k] ?? 0) * nfs[k](r.features[k].support);
    return s;
  });
}

export function compareLex(a: OrientationResult, b: OrientationResult): number {
  return a.support - b.support || a.rough - b.rough;
}

export function rank(rows: OrientationResult[], w: Weights): OrientationResult[] {
  if (w.mode === 'lex') return [...rows].sort(compareLex);
  const s = scores(rows, w);
  return rows.map((r, i) => [r, s[i]] as const).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
}

/**
 * Pareto front. Default: minimise support and rough, maximise each feature's long-axis
 * elevation. Auto mode (when rows carry auto metrics): minimise importance-weighted support,
 * importance-weighted rough, and thin-part flatness.
 */
export function paretoFront(rows: OrientationResult[], mode: Weights['mode'] = 'lex'): boolean[] {
  const auto = mode === 'auto' && rows.length > 0 && rows.every((r) => r.auto);
  const obj = rows.map((r) => (auto ? [r.auto!.support, r.auto!.rough, r.auto!.thinFlat] : [r.support, r.rough, ...r.features.map((f) => -f.longElev)]));
  return obj.map((a, i) =>
    !obj.some((b, j) => j !== i && b.every((x, k) => x <= a[k] + 1e-9) && b.some((x, k) => x < a[k] - 1e-9)),
  );
}

// ---------- sweep ----------

export interface SweepOptions {
  tiltMax: number; // 60
  tiltStep: number; // 5
  azStep: number; // 15
  refineTop: number; // 5
  weights: Weights;
}

export const DEFAULT_SWEEP: SweepOptions = { tiltMax: 60, tiltStep: 5, azStep: 15, refineTop: 5, weights: DEFAULT_WEIGHTS };

export function coarseGrid(o: SweepOptions): [number, number][] {
  const out: [number, number][] = [[0, 0]];
  for (let t = o.tiltStep; t <= o.tiltMax + 1e-9; t += o.tiltStep)
    for (let a = 0; a < 360 - 1e-9; a += o.azStep) out.push([t, a]);
  return out;
}

/** 1° neighbourhood around a coarse result: ±3° tilt, ±8° azimuth (all azimuths near tilt 0). */
export function refineGrid(seed: [number, number], o: SweepOptions): [number, number][] {
  const [t0, a0] = seed;
  const out: [number, number][] = [];
  const dt = Math.ceil(o.tiltStep / 2);
  const da = Math.ceil(o.azStep / 2);
  for (let t = Math.max(0, t0 - dt); t <= Math.min(o.tiltMax, t0 + dt); t++) {
    if (t === 0) { out.push([0, 0]); continue; }
    if (t0 <= o.tiltStep) {
      // Near vertical the azimuth grid is dense in arc length; sweep all azimuths at ~1° arc.
      const step = Math.max(1, Math.round(1 / Math.sin(t * D2R)));
      for (let a = 0; a < 360; a += step) out.push([t, a]);
    } else {
      for (let a = a0 - da; a <= a0 + da; a++) out.push([t, ((a % 360) + 360) % 360]);
    }
  }
  return out;
}

export function sweep(p: Prepared, o: SweepOptions = DEFAULT_SWEEP, onProgress?: (done: number, total: number) => void): OrientationResult[] {
  const coarse = coarseGrid(o);
  const results = new Map<string, OrientationResult>();
  const key = (t: number, a: number) => `${t}|${a}`;
  let done = 0;
  const estTotal = coarse.length + o.refineTop * 120;
  for (const [t, a] of coarse) {
    results.set(key(t, a), evaluate(p, t, a));
    if (++done % 16 === 0) onProgress?.(done, estTotal);
  }
  const seeds = rank([...results.values()], o.weights).slice(0, o.refineTop);
  const todo: [number, number][] = [];
  const seen = new Set(results.keys());
  for (const s of seeds)
    for (const [t, a] of refineGrid([s.tilt, s.az], o)) {
      const k = key(t, a);
      if (!seen.has(k)) { seen.add(k); todo.push([t, a]); }
    }
  const total = coarse.length + todo.length;
  for (const [t, a] of todo) {
    results.set(key(t, a), evaluate(p, t, a, true));
    if (++done % 16 === 0) onProgress?.(done, total);
  }
  onProgress?.(total, total);
  return [...results.values()];
}
