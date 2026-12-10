// Orientation metrics and the sweep. Pure functions on typed arrays; runs in a worker.
//
// prepare() gathers what a sweep needs from the mesh once; evaluate() measures one up vector by
// composing small kernels (heights, face sums, islands, thin parts, footprint); sweep() evaluates a
// coarse grid, then a 1° grid around the best seeds. Ranking lives in score.ts.

import type { FaceData, Vec3 } from './mesh';
import { upVector } from './orient';
import { buildFootprintIndex, footprintArea, type FootprintIndex } from './footprint';
import { buildIslandGeometry, islandFinder, vertexWeights, type IslandGeometry, type IslandMesh, type IslandSummary } from './islands';
import { rank, type Weights, DEFAULT_WEIGHTS } from './score';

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
  /** Upward faces flatter than this (degrees from horizontal) count as stair-stepped. */
  stairDeg: number;
  /** Faces whose centroid is within this height of the lowest point are ignored. */
  bedExclusion: number;
  /** Footprint is the cross-section this far (mm) above the lowest point of the whole mesh. */
  footprintTrim: number;
}

export const DEFAULT_SETTINGS: Settings = {
  baseMode: 'cut',
  baseTop: null,
  supportDeg: 15,
  roughDeg: 45,
  stairDeg: 20,
  bedExclusion: 0.3,
  footprintTrim: 0.5,
};

export interface MeshData {
  fd: FaceData;
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface FeatureMetrics {
  support: number;
  rough: number;
  /** asin|L·u| in degrees: elevation of the long axis from horizontal. */
  longElev: number;
  /** asin|T·u| in degrees. */
  thickTilt: number;
  /** Importance-weighted area of the feature's faces (mm²); the same for every orientation. */
  area: number;
}

/** Importance-weighted metrics (present when importance was supplied to prepare()). */
export interface AutoMetrics {
  /** Importance-weighted area of every printed face (mm²): the scale scores are measured against. */
  surface: number;
  /** Σ importance × area over support-needed faces. */
  support: number;
  /** Σ importance × area over rough-overhang faces. */
  rough: number;
  /**
   * Stair-stepping: Σ importance × area over upward faces flatter than stairDeg, base always
   * excluded. There each layer's step is at least 1 / tan(stairDeg) ≈ 3 layer heights wide, wide
   * enough to show as rings. Faces within 1° of flat are skipped: they print as one clean top
   * layer. Layer height only scales the effect, so it doesn't change the ranking.
   */
  stair: number;
  /** Σ importance over the islands' lowest points. */
  islands: number;
  /** Σ tracked-part area × cos²(long-axis elevation), mm²: how much thin-part area lies flat. */
  thin: number;
  /** thin ÷ total tracked-part area: 0 when every tracked thin part stands upright, 1 when all lie flat. */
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
  /** Points where the print starts in mid-air (see islands.ts). */
  islands: number;
  height: number;
  /** Flat area (mm²) left on the bed if the whole mesh, base included, is trimmed flat by footprintTrim. */
  footprint: number;
  features: FeatureMetrics[];
  refined: boolean;
  auto: AutoMetrics | null;
}

/** A thin part tracked by Automatic: its long axis and importance-weighted area (mm²). */
export interface TrackedPart {
  long: Vec3;
  area: number;
}

/** Input for automatic weighting: per-face importance and the thin parts to keep steep. */
export interface AutoInput {
  weight: Float32Array;
  parts: TrackedPart[];
}

export interface SweepRequest {
  settings: Settings;
  /** Bit k of featureBits[i] is set when face i belongs to feature k. */
  featureBits?: Uint8Array;
  features?: FeatureAxes[];
  auto?: AutoInput | null;
  /** Faces that can't matter beyond this tilt are left out. */
  maxTiltDeg?: number;
}

/**
 * What a mesh needs for every sweep, whatever the settings: the footprint index, and island
 * geometry per base choice, built on first use. A worker keeps one per loaded mesh.
 */
export interface MeshCache {
  footprint: FootprintIndex;
  islands: Map<string, IslandGeometry>;
}

export const meshCache = (mesh: MeshData): MeshCache => ({
  footprint: buildFootprintIndex(mesh.vertices, mesh.indices),
  islands: new Map(),
});

/** Per-face columns for the faces a sweep looks at. */
interface FaceColumns {
  n: number;
  nx: Float32Array; ny: Float32Array; nz: Float32Array;
  cx: Float32Array; cy: Float32Array; cz: Float32Array;
  area: Float32Array;
  feat: Uint8Array;
  /** Importance per face (null without auto input). */
  imp: Float32Array | null;
  /** Importance for stair-stepping: as imp, but 0 on base faces even when the base is kept. */
  stairImp: Float32Array | null;
}

export interface Prepared {
  settings: Settings;
  maxTiltDeg: number;
  faces: FaceColumns;
  /** Printed vertices (ids and positions): they set the lowest point and build height. */
  vid: Uint32Array;
  vx: Float32Array; vy: Float32Array; vz: Float32Array;
  /** Height of every vertex along the current up vector (scratch, filled by evaluate). */
  h: Float32Array;
  features: FeatureAxes[];
  featureArea: number[];
  auto: { parts: TrackedPart[]; surface: number } | null;
  footprint: FootprintIndex;
  islands: (h: Float32Array, floor: number, u: Vec3) => IslandSummary;
}

const D2R = Math.PI / 180;
/** Up-facing faces within 1° of flat print as a single top layer, with no steps. */
const FLAT_COS = Math.cos(1 * D2R);

/** Base faces (centroid at or below the base top), whether or not they're cut off. */
const baseFaces = (fd: FaceData, s: Settings): Uint8Array =>
  s.baseTop === null ? new Uint8Array(fd.count) : Uint8Array.from(fd.cz, (z) => (z <= s.baseTop! ? 1 : 0));

/** Faces that are printed: everything but the base, when it's cut off. */
const printedFaces = (fd: FaceData, s: Settings, base: Uint8Array): Uint8Array =>
  s.baseMode === 'keep' ? Uint8Array.from(fd.area, (a) => (a > 0 ? 1 : 0)) : Uint8Array.from(fd.area, (a, i) => (a > 0 && !base[i] ? 1 : 0));

/**
 * Faces that can matter for some u within maxTilt of +Z: a rough overhang needs its normal within
 * rough + maxTilt of −Z; stair-stepping (auto only) needs an upward face within stairDeg + maxTilt of +Z.
 */
function faceColumns(fd: FaceData, printed: Uint8Array, base: Uint8Array, s: Settings, maxTiltDeg: number, featureBits: Uint8Array | undefined, auto: AutoInput | null): FaceColumns {
  const nzRough = -Math.cos(Math.min(180, s.roughDeg + maxTiltDeg + 1) * D2R);
  const nzStair = Math.cos(Math.min(180, s.stairDeg + maxTiltDeg + 1) * D2R);
  const ids = Uint32Array.from({ length: fd.count }, (_, i) => i).filter((i) => printed[i] && (fd.nz[i] < nzRough || (auto !== null && fd.nz[i] > nzStair)));
  const pick = <T extends Float32Array | Uint8Array>(src: ArrayLike<number>, make: (n: number) => T): T => {
    const out = make(ids.length);
    ids.forEach((i, j) => { out[j] = src[i]; });
    return out;
  };
  const f32 = (src: ArrayLike<number>) => pick(src, (n) => new Float32Array(n));
  return {
    n: ids.length,
    nx: f32(fd.nx), ny: f32(fd.ny), nz: f32(fd.nz),
    cx: f32(fd.cx), cy: f32(fd.cy), cz: f32(fd.cz),
    area: f32(fd.area),
    feat: pick(featureBits ?? new Uint8Array(fd.count), (n) => new Uint8Array(n)),
    imp: auto ? f32(auto.weight) : null,
    stairImp: auto ? f32(auto.weight.map((w, i) => (base[i] ? 0 : w))) : null,
  };
}

/** Select the faces and vertices a sweep needs, and the island finder for its base choice. */
export function prepare(mesh: MeshData, req: SweepRequest, cache: MeshCache = meshCache(mesh)): Prepared {
  const { fd, vertices, indices } = mesh;
  const { settings, featureBits, features = [], auto = null, maxTiltDeg = 61 } = req;
  const base = baseFaces(fd, settings);
  const printed = printedFaces(fd, settings, base);
  const nv = vertices.length / 3;
  const used = new Uint8Array(nv);
  printed.forEach((p, f) => { if (p) used[indices[f * 3]] = used[indices[f * 3 + 1]] = used[indices[f * 3 + 2]] = 1; });
  const vid = Uint32Array.from({ length: nv }, (_, v) => v).filter((v) => used[v]);
  const coord = (k: number) => Float32Array.from(vid, (v) => vertices[v * 3 + k]);
  const islandMesh: IslandMesh = { fd, vertices, indices, printed, cut: settings.baseMode === 'cut' ? base : null };
  const key = `${settings.baseMode}|${settings.baseTop}|${maxTiltDeg}`;
  if (!cache.islands.has(key)) cache.islands.set(key, buildIslandGeometry(islandMesh, maxTiltDeg));
  const weightedArea = (inFace: (f: number) => boolean) =>
    fd.area.reduce((s, a, f) => (printed[f] && inFace(f) ? s + a * (auto ? auto.weight[f] : 1) : s), 0);
  return {
    settings, maxTiltDeg,
    faces: faceColumns(fd, printed, base, settings, maxTiltDeg, featureBits, auto),
    vid, vx: coord(0), vy: coord(1), vz: coord(2),
    h: new Float32Array(nv),
    features,
    featureArea: features.map((_, k) => weightedArea((f) => ((featureBits?.[f] ?? 0) & (1 << k)) !== 0)),
    auto: auto && { parts: auto.parts, surface: weightedArea(() => true) },
    footprint: cache.footprint,
    islands: islandFinder(cache.islands.get(key)!, vertexWeights(islandMesh, auto?.weight ?? null)),
  };
}

// ---------- evaluate: one up vector ----------

/** Heights of the printed vertices along u (written to p.h), and their range. */
function heights(p: Prepared, [ux, uy, uz]: Vec3): { lo: number; hi: number } {
  const { vid, vx, vy, vz, h } = p;
  let lo = Infinity, hi = -Infinity;
  for (let j = 0; j < vid.length; j++) {
    const z = vx[j] * ux + vy[j] * uy + vz[j] * uz;
    h[vid[j]] = z;
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  return { lo, hi };
}

interface FaceSums {
  support: number; rough: number;
  wSupport: number; wRough: number; wStair: number;
  featSupport: number[]; featRough: number[];
}

/**
 * Area sums over the faces above `floor`. A downward face's slope is θ = arccos(−n·u) from
 * horizontal: it needs support when θ < supportDeg and is a rough overhang when θ < roughDeg.
 * An upward face flatter than stairDeg (but not flat) is stair-stepped.
 */
function faceSums(p: Prepared, [ux, uy, uz]: Vec3, floor: number): FaceSums {
  const { n, nx, ny, nz, cx, cy, cz, area, feat, imp, stairImp } = p.faces;
  const cs = Math.cos(p.settings.supportDeg * D2R);
  const cr = Math.cos(p.settings.roughDeg * D2R);
  const cst = Math.cos(p.settings.stairDeg * D2R);
  const nf = p.features.length;
  const featSupport = new Array<number>(nf).fill(0), featRough = new Array<number>(nf).fill(0);
  let support = 0, rough = 0, wSupport = 0, wRough = 0, wStair = 0;
  for (let i = 0; i < n; i++) {
    const d = nx[i] * ux + ny[i] * uy + nz[i] * uz;
    const roughFace = -d > cr;
    const stairFace = stairImp !== null && d > cst && d < FLAT_COS;
    if (!roughFace && !stairFace) continue;
    if (cx[i] * ux + cy[i] * uy + cz[i] * uz <= floor) continue;
    const a = area[i];
    if (stairFace) { wStair += a * stairImp![i]; continue; }
    const sup = -d > cs;
    rough += a;
    if (sup) support += a;
    if (imp) {
      wRough += a * imp[i];
      if (sup) wSupport += a * imp[i];
    }
    for (let k = 0, f = feat[i]; f && k < nf; k++) {
      if (!(f & (1 << k))) continue;
      featRough[k] += a;
      if (sup) featSupport[k] += a;
    }
  }
  return { support, rough, wSupport, wRough, wStair, featSupport, featRough };
}

/** asin|a·u| in degrees: how steeply axis a stands. */
const elevation = (a: Vec3, u: Vec3) => Math.asin(Math.min(1, Math.abs(a[0] * u[0] + a[1] * u[1] + a[2] * u[2]))) / D2R;

export function evaluate(p: Prepared, tilt: number, az: number, refined = false): OrientationResult {
  const u = upVector(tilt, az);
  const { lo, hi } = heights(p, u);
  const floor = lo + p.settings.bedExclusion;
  const sums = faceSums(p, u, floor);
  const islands = p.islands(p.h, floor, u);
  const features = p.features.map((ax, k): FeatureMetrics => ({
    support: sums.featSupport[k],
    rough: sums.featRough[k],
    longElev: elevation(ax.long, u),
    thickTilt: elevation(ax.thick, u),
    area: p.featureArea[k],
  }));
  const auto = p.auto && ((): AutoMetrics => {
    const partElev = p.auto!.parts.map((part) => elevation(part.long, u));
    const flat = (e: number) => Math.cos(e * D2R) ** 2;
    const thin = p.auto!.parts.reduce((s, part, k) => s + part.area * flat(partElev[k]), 0);
    const tracked = p.auto!.parts.reduce((s, part) => s + part.area, 0);
    return {
      surface: p.auto!.surface,
      support: sums.wSupport, rough: sums.wRough, stair: sums.wStair,
      islands: islands.weighted,
      thin, thinFlat: tracked > 0 ? thin / tracked : 0, partElev,
    };
  })();
  return {
    tilt, az, u,
    support: sums.support, rough: sums.rough, islands: islands.count,
    height: hi - lo,
    footprint: footprintArea(p.footprint, u, p.settings.footprintTrim),
    features, refined, auto,
  };
}

/** Per-face class for display: 0 fine, 1 rough overhang, 2 support needed, 3 base (excluded). */
export function classifyFaces(
  fd: FaceData,
  vertices: Float32Array,
  indices: Uint32Array,
  settings: Settings,
  u: Vec3,
): Uint8Array {
  const base = baseFaces(fd, settings);
  const printed = printedFaces(fd, settings, base);
  const [ux, uy, uz] = u;
  let lo = Infinity;
  printed.forEach((p, f) => {
    if (!p) return;
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k] * 3;
      lo = Math.min(lo, vertices[v] * ux + vertices[v + 1] * uy + vertices[v + 2] * uz);
    }
  });
  const floor = lo + settings.bedExclusion;
  const cs = Math.cos(settings.supportDeg * D2R);
  const cr = Math.cos(settings.roughDeg * D2R);
  return Uint8Array.from({ length: fd.count }, (_, f) => {
    if (!printed[f]) return base[f] ? 3 : 0;
    const m = -(fd.nx[f] * ux + fd.ny[f] * uy + fd.nz[f] * uz);
    if (m <= cr || fd.cx[f] * ux + fd.cy[f] * uy + fd.cz[f] * uz <= floor) return 0;
    return m > cs ? 2 : 1;
  });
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

const range = (from: number, to: number, step = 1): number[] =>
  Array.from({ length: Math.max(0, Math.floor((to - from) / step + 1e-9) + 1) }, (_, i) => from + i * step);

/** Tilt 0 once, then every tiltStep × azStep up to tiltMax. */
export const coarseGrid = (o: SweepOptions): [number, number][] => [
  [0, 0],
  ...range(o.tiltStep, o.tiltMax, o.tiltStep).flatMap((t) => range(0, 360 - o.azStep, o.azStep).map((a): [number, number] => [t, a])),
];

/** 1° neighbourhood around a coarse result: ±3° tilt, ±8° azimuth (all azimuths at ~1° of arc near tilt 0). */
export function refineGrid([t0, a0]: [number, number], o: SweepOptions): [number, number][] {
  const dt = Math.ceil(o.tiltStep / 2), da = Math.ceil(o.azStep / 2);
  const wrap = (a: number) => ((a % 360) + 360) % 360;
  return range(Math.max(0, t0 - dt), Math.min(o.tiltMax, t0 + dt)).flatMap((t): [number, number][] =>
    t === 0 ? [[0, 0]]
    : t0 <= o.tiltStep ? range(0, 359, Math.max(1, Math.round(1 / Math.sin(t * D2R)))).map((a): [number, number] => [t, a])
    : range(a0 - da, a0 + da).map((a): [number, number] => [t, wrap(a)]),
  );
}

/**
 * The sweep, one evaluation per step: the coarse grid, then the 1° grid around the best
 * `refineTop` seeds under `o.weights`. Each step yields progress; the rows are the return value.
 * A caller can stop between steps, which is how a worker drops a sweep that a newer one replaced.
 */
export function* sweepSteps(p: Prepared, o: SweepOptions = DEFAULT_SWEEP): Generator<{ done: number; total: number }, OrientationResult[]> {
  const key = ([t, a]: [number, number]) => `${t}|${a}`;
  const coarse = coarseGrid(o);
  const rows: OrientationResult[] = [];
  let total = coarse.length + o.refineTop * 120; // an estimate until the refinement is known
  for (const [t, a] of coarse) {
    rows.push(evaluate(p, t, a));
    yield { done: rows.length, total };
  }
  const seen = new Set(coarse.map(key));
  const todo = rank(rows, o.weights)
    .slice(0, o.refineTop)
    .flatMap((s) => refineGrid([s.tilt, s.az], o))
    .filter((ta) => !seen.has(key(ta)) && seen.add(key(ta)));
  total = coarse.length + todo.length;
  for (const [t, a] of todo) {
    rows.push(evaluate(p, t, a, true));
    yield { done: rows.length, total };
  }
  return rows;
}

export function sweep(p: Prepared, o: SweepOptions = DEFAULT_SWEEP, onProgress?: (done: number, total: number) => void): OrientationResult[] {
  const steps = sweepSteps(p, o);
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return step.value;
    if (step.value.done % 16 === 0) onProgress?.(step.value.done, step.value.total);
  }
}
