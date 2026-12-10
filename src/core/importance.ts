// Automatic importance: which surfaces deserve protection from support scars and rough
// overhangs, and which parts should not lie flat. Derived from geometry only: thin faces chip and
// scar, finely curved faces carry sculpted detail, and faces that point down when the miniature
// stands on the table are seen least.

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
  /**
   * Multiplier for faces that point straight down in the model's own (display) orientation, which
   * the viewer rarely sees: under the chin, the arms, the hem of a cloak. It rises smoothly to 1 for
   * faces pointing sideways or up.
   */
  hidden: number;
}

export const DEFAULT_IMPORTANCE: ImportanceOptions = { thinMax: 1.6, thinGain: 1.5, detailGain: 1.5, detailFrom: 0.6, maxParts: 5, hidden: 0.5 };

export interface AutoPart {
  long: Vec3;
  /** Importance-weighted area of the part's faces (mm²): how much a flat-lying part costs. */
  area: number;
  /** This part's share of all tracked parts' area (they sum to 1), for display. */
  share: number;
  extent: number;
  thickness: number;
  faces: Uint32Array;
}

export interface Importance {
  /** Per-face weight, from `hidden` to 4 (0 for excluded faces). */
  weight: Float32Array;
  /** Per-face thinness 0..1. */
  thin: Float32Array;
  /** Per-face detail 0..1. */
  detail: Float32Array;
  /** Per-face visibility in the display pose, `hidden`..1. */
  view: Float32Array;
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
 * weight = (1 + thinGain·thin + detailGain·detail) × view, where
 * - thin = 1 at or below half the thin threshold, fading to 0 at 1.25× the threshold;
 * - detail ranks local curvature by surface area: 0 up to the `detailFrom` percentile,
 *   rising to 1 at the 95th percentile;
 * - view = `hidden` for faces pointing within about 30° of straight down in the model's own
 *   orientation (normal z ≤ −0.85), rising smoothly to 1 at normal z = −0.2 and above.
 * Parts: the largest elongated thin parts (their tip sections when found, since those carry
 * the cleaner axis), each with its importance-weighted area, so a big blade outweighs a horn tip.
 */
export function computeImportance(
  fd: FaceData,
  adj: Adjacency,
  thickness: Float32Array,
  thinParts: ThinPart[],
  exclude: Uint8Array | null,
  opts: ImportanceOptions = DEFAULT_IMPORTANCE,
): Importance {
  const thin = thickness.map((t) => (Number.isFinite(t) ? smoothstep(1.25 * opts.thinMax, 0.5 * opts.thinMax, t) : 0));
  const pct = areaPercentile(fd, curvature(fd, adj), exclude);
  const detail = pct.map((p, i) => (exclude?.[i] ? 0 : Math.max(0, Math.min(1, (p - opts.detailFrom) / (0.95 - opts.detailFrom)))));
  const view = fd.nz.map((nz) => opts.hidden + (1 - opts.hidden) * smoothstep(-0.85, -0.2, nz));
  const weight = detail.map((d, i) => (exclude?.[i] ? 0 : (1 + opts.thinGain * thin[i] + opts.detailGain * d) * view[i]));
  return { weight, thin, detail, view, parts: trackedParts(fd, thinParts, weight, opts.maxParts) };
}

/** Each face's rank in `value`, as the share of the (non-excluded) surface area at or below it. */
function areaPercentile(fd: FaceData, value: Float32Array, exclude: Uint8Array | null): Float32Array {
  const idx = Array.from({ length: fd.count }, (_, i) => i).filter((i) => !exclude?.[i]).sort((a, b) => value[a] - value[b]);
  const total = idx.reduce((s, i) => s + fd.area[i], 0);
  const pct = new Float32Array(fd.count);
  idx.reduce((acc, i) => { pct[i] = total > 0 ? (acc + fd.area[i]) / total : 0; return acc + fd.area[i]; }, 0);
  return pct;
}

/** The largest elongated thin parts (tip sections when found), with their importance-weighted areas. */
function trackedParts(fd: FaceData, thinParts: ThinPart[], weight: Float32Array, maxParts: number): AutoPart[] {
  const chosen = thinParts
    .filter((p) => p.elongated)
    .map((p) => p.tip ?? p)
    .sort((a, b) => b.area - a.area)
    .slice(0, maxParts);
  const area = chosen.map((p) => p.faces.reduce((s, f) => s + fd.area[f] * weight[f], 0));
  const total = area.reduce((s, a) => s + a, 0) || 1;
  return chosen.map((p, k) => ({
    long: p.long, area: area[k], share: area[k] / total, extent: p.extents[0], thickness: p.thickness, faces: p.faces,
  }));
}
