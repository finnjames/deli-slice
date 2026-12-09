// Automatic importance: which surfaces deserve protection from support scars and rough
// overhangs, and which parts should not lie flat. Derived from geometry only.

import type { FaceData, Vec3 } from './mesh';
import type { Adjacency } from './adjacency';
import type { ThinPart } from './parts';

export interface ImportanceOptions {
  /** Thin-part threshold (mm); faces well below it count as thin. */
  thinMax: number;
  /** Extra weight for fully thin faces. */
  thinGain: number;
  /** Extra weight for the most detailed faces. */
  detailGain: number;
  /** Faces above this percentile of local curvature start to count as detailed. */
  detailFrom: number;
  /** How many elongated thin parts to track for the flat-lying penalty. */
  maxParts: number;
}

export const DEFAULT_IMPORTANCE: ImportanceOptions = { thinMax: 1.6, thinGain: 1.5, detailGain: 1.5, detailFrom: 0.6, maxParts: 5 };

export interface AutoPart {
  long: Vec3;
  /** Relative weight; all parts sum to 1. */
  weight: number;
  extent: number;
  thickness: number;
  area: number;
  faces: Uint32Array;
}

export interface Importance {
  /** Per-face weight ≥ 1 (0 for excluded faces). */
  weight: Float32Array;
  /** Per-face thinness 0..1. */
  thin: Float32Array;
  /** Per-face detail 0..1. */
  detail: Float32Array;
  parts: AutoPart[];
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Local curvature per face: mean over neighbours of (angle between normals) / (centroid
 * distance), in radians per mm, then area-weighted smoothing over the 1-ring.
 */
export function curvature(fd: FaceData, adj: Adjacency, smoothing = 3): Float32Array {
  const n = fd.count;
  let k = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let e = adj.offsets[i]; e < adj.offsets[i + 1]; e++) {
      const j = adj.nbrs[e];
      const d = Math.hypot(fd.cx[j] - fd.cx[i], fd.cy[j] - fd.cy[i], fd.cz[j] - fd.cz[i]);
      if (d <= 0) continue;
      const dot = fd.nx[i] * fd.nx[j] + fd.ny[i] * fd.ny[j] + fd.nz[i] * fd.nz[j];
      s += Math.acos(Math.max(-1, Math.min(1, dot))) / d;
      c++;
    }
    k[i] = c ? s / c : 0;
  }
  for (let it = 0; it < smoothing; it++) {
    const next = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = k[i] * fd.area[i], w = fd.area[i];
      for (let e = adj.offsets[i]; e < adj.offsets[i + 1]; e++) {
        const j = adj.nbrs[e];
        s += k[j] * fd.area[j];
        w += fd.area[j];
      }
      next[i] = w > 0 ? s / w : k[i];
    }
    k = next;
  }
  return k;
}

/**
 * weight = 1 + thinGain·thin + detailGain·detail, where
 * - thin = 1 at or below half the thin threshold, fading to 0 at 1.25× the threshold;
 * - detail ranks local curvature by surface area: 0 up to the `detailFrom` percentile,
 *   rising to 1 at the 95th percentile.
 * Parts: the largest elongated thin parts (their tip sections when found, since those carry
 * the cleaner axis), weighted by area × (threshold / thickness).
 */
export function computeImportance(
  fd: FaceData,
  adj: Adjacency,
  thickness: Float32Array,
  thinParts: ThinPart[],
  exclude: Uint8Array | null,
  opts: ImportanceOptions = DEFAULT_IMPORTANCE,
): Importance {
  const n = fd.count;
  const thin = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = thickness[i];
    thin[i] = Number.isFinite(t) ? smoothstep(1.25 * opts.thinMax, 0.5 * opts.thinMax, t) : 0;
  }
  // Area-weighted percentile of curvature.
  const kap = curvature(fd, adj);
  const idx = Array.from({ length: n }, (_, i) => i).filter((i) => !exclude?.[i]);
  idx.sort((a, b) => kap[a] - kap[b]);
  let total = 0;
  for (const i of idx) total += fd.area[i];
  const pct = new Float32Array(n);
  let acc = 0;
  for (const i of idx) {
    acc += fd.area[i];
    pct[i] = total > 0 ? acc / total : 0;
  }
  const detail = new Float32Array(n);
  const weight = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (exclude?.[i]) continue;
    detail[i] = Math.max(0, Math.min(1, (pct[i] - opts.detailFrom) / (0.95 - opts.detailFrom)));
    weight[i] = 1 + opts.thinGain * thin[i] + opts.detailGain * detail[i];
  }
  const chosen = thinParts
    .filter((p) => p.elongated)
    .map((p) => p.tip ?? p)
    .sort((a, b) => b.area - a.area)
    .slice(0, opts.maxParts);
  const raw = chosen.map((p) => p.area * (opts.thinMax / Math.max(p.thickness, 0.05)));
  const sum = raw.reduce((s, x) => s + x, 0) || 1;
  const parts: AutoPart[] = chosen.map((p, k) => ({
    long: p.long, weight: raw[k] / sum, extent: p.extents[0], thickness: p.thickness, area: p.area, faces: p.faces,
  }));
  return { weight, thin, detail, parts };
}
