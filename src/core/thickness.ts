// Local thickness per face (shape diameter function, after Shapira, Shamir & Cohen-Or 2008):
// cast a small cone of rays inward from each face and take a robust average of the
// distances to the opposite wall.

import type { FaceData } from './mesh';
import type { Adjacency } from './adjacency';
import { raycast, type BVH, type Hit } from './bvh';

export interface ThicknessOptions {
  /** Cone half-angle in degrees for the side rays. */
  coneDeg: number;
  /** Number of side rays around the central ray. */
  sideRays: number;
  /** Ignore hits farther than this (mm). */
  maxDist: number;
}

export const DEFAULT_THICKNESS: ThicknessOptions = { coneDeg: 30, sideRays: 4, maxDist: 1000 };

/**
 * Raw per-face thickness in mm for faces [start, end) (NaN where no valid hit was found, e.g. holes in the mesh).
 * A hit counts only if the struck face points along the ray, i.e. the ray left the solid
 * through it; this ignores hits on inner surfaces of touching or self-intersecting parts.
 */
export function computeThickness(
  fd: FaceData,
  bvh: BVH,
  opts: ThicknessOptions = DEFAULT_THICKNESS,
  onProgress?: (done: number, total: number) => void,
  start = 0,
  end = fd.count,
): Float32Array {
  const n = end - start;
  const out = new Float32Array(n);
  const hit: Hit = { t: 0, tri: -1 };
  const ca = Math.cos((opts.coneDeg * Math.PI) / 180), sa = Math.sin((opts.coneDeg * Math.PI) / 180);
  const ring: [number, number][] = [];
  for (let k = 0; k < opts.sideRays; k++) {
    const a = (2 * Math.PI * k) / opts.sideRays;
    ring.push([Math.cos(a) * sa, Math.sin(a) * sa]);
  }
  const vals = new Float64Array(1 + opts.sideRays);
  const { nx, ny, nz } = fd;
  let dxr = 0, dyr = 0, dzr = 0;
  for (let i = start; i < end; i++) {
    if (fd.area[i] === 0) { out[i - start] = NaN; continue; }
    // Inward direction and a tangent frame.
    const ix = -nx[i], iy = -ny[i], iz = -nz[i];
    let tx: number, ty: number, tz: number;
    if (Math.abs(ix) < 0.9) { tx = 0; ty = -iz; tz = iy; } else { tx = iz; ty = 0; tz = -ix; }
    const tl = Math.hypot(tx, ty, tz);
    tx /= tl; ty /= tl; tz /= tl;
    const bx = iy * tz - iz * ty, by = iz * tx - ix * tz, bz = ix * ty - iy * tx;
    const ox = fd.cx[i], oy = fd.cy[i], oz = fd.cz[i];
    let m = 0;
    for (let r = -1; r < ring.length; r++) {
      if (r < 0) { dxr = ix; dyr = iy; dzr = iz; }
      else {
        const [p, q] = ring[r];
        dxr = ix * ca + tx * p + bx * q;
        dyr = iy * ca + ty * p + by * q;
        dzr = iz * ca + tz * p + bz * q;
      }
      raycast(bvh, ox, oy, oz, dxr, dyr, dzr, 1e-5, opts.maxDist, hit, i, nx, ny, nz);
      if (hit.t < Infinity) vals[m++] = hit.t;
    }
    out[i - start] = m === 0 ? NaN : robustMean(vals, m);
    if (onProgress && ((i - start) & 8191) === 0) onProgress(i - start, n);
  }
  onProgress?.(n, n);
  return out;
}

/** Mean of the values within one standard deviation of the median (Shapira's filter). */
function robustMean(v: Float64Array, m: number): number {
  const a = Array.from(v.subarray(0, m)).sort((x, y) => x - y);
  const med = m % 2 ? a[(m - 1) >> 1] : (a[m / 2 - 1] + a[m / 2]) / 2;
  if (m < 3) return med;
  let mean = 0;
  for (const x of a) mean += x;
  mean /= m;
  let sd = 0;
  for (const x of a) sd += (x - mean) ** 2;
  sd = Math.sqrt(sd / m);
  let s = 0, c = 0;
  for (const x of a) if (Math.abs(x - med) <= sd + 1e-12) { s += x; c++; }
  return c ? s / c : med;
}

/**
 * Fill NaNs from neighbours, then smooth in the log domain by averaging each face with its
 * 1-ring `iterations` times (area-weighted). Keeps thin/thick boundaries but removes speckle.
 */
export function smoothThickness(raw: Float32Array, fd: FaceData, adj: Adjacency, iterations = 2): Float32Array {
  const n = raw.length;
  let cur = new Float32Array(n);
  for (let i = 0; i < n; i++) cur[i] = Number.isFinite(raw[i]) && raw[i] > 0 ? Math.log(raw[i]) : NaN;
  // Fill holes (bounded passes).
  for (let pass = 0; pass < 20; pass++) {
    let missing = 0;
    const next = cur.slice();
    for (let i = 0; i < n; i++) {
      if (!Number.isNaN(cur[i])) continue;
      let s = 0, c = 0;
      for (let k = adj.offsets[i]; k < adj.offsets[i + 1]; k++) {
        const v = cur[adj.nbrs[k]];
        if (!Number.isNaN(v)) { s += v; c++; }
      }
      if (c) next[i] = s / c; else missing++;
    }
    cur = next;
    if (!missing) break;
  }
  for (let it = 0; it < iterations; it++) {
    const next = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = Number.isNaN(cur[i]) ? 0 : cur[i] * fd.area[i];
      let w = Number.isNaN(cur[i]) ? 0 : fd.area[i];
      for (let k = adj.offsets[i]; k < adj.offsets[i + 1]; k++) {
        const j = adj.nbrs[k];
        if (Number.isNaN(cur[j])) continue;
        s += cur[j] * fd.area[j];
        w += fd.area[j];
      }
      next[i] = w > 0 ? s / w : NaN;
    }
    cur = next;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Number.isNaN(cur[i]) ? NaN : Math.exp(cur[i]);
  return out;
}
