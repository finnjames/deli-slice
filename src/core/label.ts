// Placing a text label on the underside of a model's base. Pure geometry on triangle soups; the
// text outlines themselves come from the UI side (three.js + osifont).

import type { FaceData, Vec3 } from './mesh';
import { axisVec, type AxisName } from './orient';

export type LabelMode = 'emboss' | 'deboss';

/**
 * Directions on the underside, as seen from below with the model's front edge at the top: `up`
 * is the model's front and `right` is z × front. Text laid out along (right, up) then reads
 * correctly from below; right × up = −z points at the viewer.
 */
export function labelFrame(front: AxisName): { right: Vec3; up: Vec3 } {
  const f = axisVec(front);
  return { right: [-f[1], f[0], 0], up: f };
}

/**
 * Height of the model's underside straight above (x, y): the lowest downward-facing triangle
 * whose XY projection contains the point, or null if none does.
 */
export function undersideZ(positions: Float32Array, fd: FaceData, x: number, y: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < fd.count; i++) {
    if (fd.nz[i] > -0.2) continue;
    const o = i * 9;
    const ax = positions[o], ay = positions[o + 1], bx = positions[o + 3], by = positions[o + 4], cx = positions[o + 6], cy = positions[o + 7];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
    const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
    const z = l1 * positions[o + 2] + l2 * positions[o + 5] + l3 * positions[o + 8];
    if (best === null || z < best) best = z;
  }
  return best;
}

/** XY centre of the base: the faces at or below baseTop, or within 1 mm of the bottom if there is no base. */
export function baseCenter(fd: FaceData, baseTop: number | null): [number, number] {
  let lo = Infinity;
  for (let i = 0; i < fd.count; i++) if (fd.cz[i] < lo) lo = fd.cz[i];
  // At least the faces on the very bottom, even when no base was detected.
  const top = Math.max(baseTop ?? lo + 1, lo + 0.01);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < fd.count; i++) {
    if (fd.cz[i] > top) continue;
    if (fd.cx[i] < x0) x0 = fd.cx[i];
    if (fd.cx[i] > x1) x1 = fd.cx[i];
    if (fd.cy[i] < y0) y0 = fd.cy[i];
    if (fd.cy[i] > y1) y1 = fd.cy[i];
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

export interface UndersideSpan {
  /** Lowest and highest underside heights found under the label. */
  lo: number;
  hi: number;
  /** Sample points with no underside above them: the label runs past the base. */
  missing: number;
}

/** Sample the underside at the label rectangle's corners, edge midpoints, and centre. */
export function undersideSpan(positions: Float32Array, fd: FaceData, center: [number, number], frame: { right: Vec3; up: Vec3 }, halfW: number, halfH: number): UndersideSpan | null {
  let lo = Infinity, hi = -Infinity, missing = 0;
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) {
    const x = center[0] + a * halfW * frame.right[0] + b * halfH * frame.up[0];
    const y = center[1] + a * halfW * frame.right[1] + b * halfH * frame.up[1];
    const z = undersideZ(positions, fd, x, y);
    if (z === null) { missing++; continue; }
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  return missing === 9 ? null : { lo, hi, missing };
}

/** How far a label overlaps the base, so the slicer joins or cuts cleanly instead of meeting a coplanar face. */
export const LABEL_OVERLAP = 0.1;

/** Solid thickness to extrude for a label of the given depth over an underside spanning `span`. */
export function labelThickness(depth: number, span: UndersideSpan): number {
  return depth + LABEL_OVERLAP + (span.hi - span.lo);
}

/**
 * Map an extruded label from its own frame (text in x, y centred on the origin; z from 0 to the
 * thickness) onto the underside. Deboss: the solid starts just below the underside and reaches
 * `depth` into the base, for the slicer to subtract. Emboss: it starts just inside the base and
 * stands `depth` proud of the underside. The deboss mapping mirrors, so its winding is flipped to
 * keep normals outward.
 */
export function placeLabel(local: Float32Array, center: [number, number], frame: { right: Vec3; up: Vec3 }, span: UndersideSpan, mode: LabelMode): Float32Array {
  const out = new Float32Array(local.length);
  const { right: r, up: f } = frame;
  const z0 = mode === 'deboss' ? span.lo - LABEL_OVERLAP : span.hi + LABEL_OVERLAP;
  const sz = mode === 'deboss' ? 1 : -1;
  for (let i = 0; i < local.length; i += 3) {
    const x = local[i], y = local[i + 1], z = local[i + 2];
    out[i] = center[0] + x * r[0] + y * f[0];
    out[i + 1] = center[1] + x * r[1] + y * f[1];
    out[i + 2] = z0 + sz * z;
  }
  if (mode === 'deboss') {
    // Swap the 2nd and 3rd vertex of each triangle.
    for (let t = 0; t < out.length; t += 9) {
      for (let k = 0; k < 3; k++) {
        const a = out[t + 3 + k];
        out[t + 3 + k] = out[t + 6 + k];
        out[t + 6 + k] = a;
      }
    }
  }
  return out;
}
