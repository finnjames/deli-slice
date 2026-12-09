// Flat-base detection and base/bed contact.

import type { FaceData, Vec3 } from './mesh';

export interface BaseDetection {
  /** Height of the detected base top, or null if no flat base was found. */
  top: number | null;
  /** Area (mm²) of the flat up-facing region that defined the base top. */
  flatArea: number;
  zMin: number;
  zMax: number;
}

/**
 * Find the largest up-facing flat area (normal z > 0.98) near the bottom of the model
 * and return its height. Faces are binned by centroid z (0.05 mm bins) within the lower
 * part of the model; the heaviest bin and its significant neighbours form the flat
 * region; the base top is the highest centroid in that region, so the whole top
 * surface counts as base even if it is slightly uneven.
 */
export function detectBase(fd: FaceData, zMin: number, zMax: number): BaseDetection {
  const H = zMax - zMin;
  const window = Math.min(Math.max(0.25 * H, 1), 10);
  const bin = 0.05;
  const nb = Math.ceil(window / bin) + 1;
  const areaByBin = new Float64Array(nb);
  for (let i = 0; i < fd.count; i++) {
    if (fd.nz[i] <= 0.98) continue;
    const z = fd.cz[i] - zMin;
    if (z < 0 || z > window) continue;
    areaByBin[Math.floor(z / bin)] += fd.area[i];
  }
  let best = -1, bestA = 0;
  for (let b = 0; b < nb; b++) if (areaByBin[b] > bestA) { bestA = areaByBin[b]; best = b; }
  let total = 0;
  for (let i = 0; i < fd.count; i++) total += fd.area[i];
  // Require a meaningful flat area: at least 1 mm² and 0.5% of the surface.
  if (best < 0 || bestA < Math.max(1, 0.005 * total)) return { top: null, flatArea: 0, zMin, zMax };
  let lo = best, hi = best;
  while (lo > 0 && areaByBin[lo - 1] > 0.05 * bestA) lo--;
  while (hi < nb - 1 && areaByBin[hi + 1] > 0.05 * bestA) hi++;
  let top = -Infinity, flatArea = 0;
  for (let i = 0; i < fd.count; i++) {
    if (fd.nz[i] <= 0.98) continue;
    const z = fd.cz[i] - zMin;
    if (z < 0 || z > window) continue;
    const b = Math.floor(z / bin);
    if (b >= lo && b <= hi) {
      flatArea += fd.area[i];
      if (fd.cz[i] > top) top = fd.cz[i];
    }
  }
  return { top, flatArea, zMin, zMax };
}

/** Base mask: 1 for faces whose centroid is at or below `top`. */
export function baseMask(fd: FaceData, top: number | null): Uint8Array {
  const m = new Uint8Array(fd.count);
  if (top === null) return m;
  for (let i = 0; i < fd.count; i++) if (fd.cz[i] <= top) m[i] = 1;
  return m;
}

export interface BedContact {
  /** Area of down-facing faces lying flat on the bed (all corners within tol), mm². */
  area: number;
  /** Number of mesh vertices within tol of the bed. */
  vertexCount: number;
  /** Longest extent of the contact vertices, mm. */
  span: number;
  kind: 'face' | 'edge' | 'point' | 'none';
}

/**
 * What touches the bed for up vector u: vertices within `tol` of the lowest point,
 * and the area of faces lying flat on it. A tilted flat base touches only along an edge.
 */
export function bedContact(
  vertices: Float32Array,
  indices: Uint32Array,
  fd: FaceData,
  u: Vec3,
  faceFilter: Uint8Array | null,
  tol = 0.05,
): BedContact {
  const [ux, uy, uz] = u;
  const nv = vertices.length / 3;
  // Only vertices referenced by included faces count.
  const used = new Uint8Array(nv);
  for (let f = 0; f < fd.count; f++) {
    if (faceFilter && !faceFilter[f]) continue;
    used[indices[f * 3]] = used[indices[f * 3 + 1]] = used[indices[f * 3 + 2]] = 1;
  }
  const h = new Float32Array(nv);
  let lo = Infinity;
  for (let i = 0; i < nv; i++) {
    h[i] = vertices[i * 3] * ux + vertices[i * 3 + 1] * uy + vertices[i * 3 + 2] * uz;
    if (used[i] && h[i] < lo) lo = h[i];
  }
  if (lo === Infinity) return { area: 0, vertexCount: 0, span: 0, kind: 'none' };
  const pts: number[] = [];
  for (let i = 0; i < nv; i++) if (used[i] && h[i] <= lo + tol) pts.push(i);
  let area = 0;
  const cosFlat = Math.cos((2 * Math.PI) / 180);
  for (let f = 0; f < fd.count; f++) {
    if (faceFilter && !faceFilter[f]) continue;
    const d = fd.nx[f] * ux + fd.ny[f] * uy + fd.nz[f] * uz;
    if (d > -cosFlat) continue;
    const a = indices[f * 3], b = indices[f * 3 + 1], c = indices[f * 3 + 2];
    if (h[a] <= lo + tol && h[b] <= lo + tol && h[c] <= lo + tol) area += fd.area[f];
  }
  // Span: approximate diameter via two farthest-point sweeps.
  let span = 0;
  if (pts.length > 1) {
    const far = (from: number) => {
      let best = from, bd = -1;
      for (const j of pts) {
        const dx = vertices[j * 3] - vertices[from * 3];
        const dy = vertices[j * 3 + 1] - vertices[from * 3 + 1];
        const dz = vertices[j * 3 + 2] - vertices[from * 3 + 2];
        const d = dx * dx + dy * dy + dz * dz;
        if (d > bd) { bd = d; best = j; }
      }
      return { best, d: Math.sqrt(bd) };
    };
    const a = far(pts[0]);
    span = far(a.best).d;
  }
  const kind: BedContact['kind'] = area >= 1 ? 'face' : span >= 1 ? 'edge' : 'point';
  return { area, vertexCount: pts.length, span, kind };
}
