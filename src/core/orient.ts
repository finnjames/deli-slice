// Orientation helpers: up vectors, rotations, slicer angles, plain-language lean.

import type { Vec3 } from './mesh';

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Up vector in the model's original coordinates for tilt t and azimuth a (degrees). */
export function upVector(tiltDeg: number, azDeg: number): Vec3 {
  const t = tiltDeg * D2R, a = azDeg * D2R;
  return [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), Math.cos(t)];
}

/** 3x3 rotation (row-major, column-vector convention v' = R·v), minimal rotation taking u to +Z. */
export function rotationToUp(u: Vec3): number[] {
  const [ux, uy, uz] = u;
  // axis k = u × z = (uy, -ux, 0); |k| = sin t; cos t = uz
  const s = Math.hypot(ux, uy);
  const c = uz;
  if (s < 1e-12) return c >= 0 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [1, 0, 0, 0, -1, 0, 0, 0, -1];
  const kx = uy / s, ky = -ux / s; // kz = 0
  const C = 1 - c;
  // Rodrigues with kz = 0
  return [
    c + kx * kx * C, kx * ky * C, ky * s,
    kx * ky * C, c + ky * ky * C, -kx * s,
    -ky * s, kx * s, c,
  ];
}

export function applyMat(R: number[], x: number, y: number, z: number): Vec3 {
  return [R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z];
}

/**
 * Rotate a triangle soup so `u` points up, then translate so it sits on z = 0 and is
 * centred on the XY origin (bounding-box centre).
 */
export function orientPositions(positions: Float32Array, u: Vec3): Float32Array {
  return orientWith(positions, null, u)[0];
}

/**
 * Rotate `positions` so u points up, centred on the XY origin with its lowest point on z = 0, and
 * move `extra` (such as a base label) the same way. With `extraRests`, extra's lowest point counts
 * too (an embossed label the print stands on); otherwise it doesn't affect the placement (a
 * debossed label the slicer subtracts).
 */
export function orientWith(positions: Float32Array, extra: Float32Array | null, u: Vec3, extraRests = false): [Float32Array, Float32Array | null] {
  const R = rotationToUp(u);
  const out = new Float32Array(positions.length);
  let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const p = applyMat(R, positions[i], positions[i + 1], positions[i + 2]);
    out[i] = p[0];
    out[i + 1] = p[1];
    out[i + 2] = p[2];
    if (p[0] < minx) minx = p[0];
    if (p[0] > maxx) maxx = p[0];
    if (p[1] < miny) miny = p[1];
    if (p[1] > maxy) maxy = p[1];
    if (p[2] < minz) minz = p[2];
  }
  if (extra && extraRests) {
    for (let i = 0; i < extra.length; i += 3) {
      const z = applyMat(R, extra[i], extra[i + 1], extra[i + 2])[2];
      if (z < minz) minz = z;
    }
  }
  const ox = (minx + maxx) / 2, oy = (miny + maxy) / 2;
  for (let i = 0; i < out.length; i += 3) {
    out[i] -= ox;
    out[i + 1] -= oy;
    out[i + 2] -= minz;
  }
  if (!extra) return [out, null];
  const ex = new Float32Array(extra.length);
  for (let i = 0; i < extra.length; i += 3) {
    const p = applyMat(R, extra[i], extra[i + 1], extra[i + 2]);
    ex[i] = p[0] - ox;
    ex[i + 1] = p[1] - oy;
    ex[i + 2] = p[2] - minz;
  }
  return [out, ex];
}

/**
 * Angles to type into PrusaSlicer 2.9 / OrcaSlicer 2.5 "Rotate" fields in World
 * coordinates on a freshly imported (unrotated) object: first X, then Y.
 * Both slicers apply each typed value as a relative rotation about the world axis,
 * pre-multiplied (Selection::transform_instance_relative), right-handed (Eigen AngleAxis).
 * Result: R = Ry(y)·Rx(x), with R·u = +Z.
 */
export function slicerWorldAngles(u: Vec3): { x: number; y: number } {
  const [ux, uy, uz] = u;
  const x = Math.atan2(uy, uz);
  const r = Math.hypot(uy, uz);
  const y = Math.atan2(-ux, r);
  return { x: x * R2D, y: y * R2D };
}

export type AxisName = '+X' | '-X' | '+Y' | '-Y';

export function axisVec(a: AxisName): Vec3 {
  switch (a) {
    case '+X': return [1, 0, 0];
    case '-X': return [-1, 0, 0];
    case '+Y': return [0, 1, 0];
    case '-Y': return [0, -1, 0];
  }
}

function negAxis(a: AxisName): AxisName {
  return (a[0] === '+' ? '-' : '+') + a[1] as AxisName;
}

export interface LeanLabels {
  front: AxisName;
  right: AxisName;
}

export interface LeanDescription {
  /** e.g. "toward its right, slightly back" */
  words: string;
  /** e.g. "34° toward +Y, 10° toward +X" */
  axes: string;
  /** Signed side-view tilts in degrees: positive = top tips toward right / front. */
  towardRight: number;
  towardFront: number;
}

/**
 * Describe which way the model's top tips when printed with up vector u.
 * Rotating u to vertical tips the model's original +Z toward −u_horizontal, so the
 * lean direction is the opposite of u's horizontal part. Components are side-view
 * angles: atan2(lean·dir, u_z).
 */
export function describeLean(u: Vec3, labels: LeanLabels): LeanDescription {
  const R = axisVec(labels.right), F = axisVec(labels.front);
  const lr = -(u[0] * R[0] + u[1] * R[1]);
  const lf = -(u[0] * F[0] + u[1] * F[1]);
  const towardRight = Math.atan2(lr, u[2]) * R2D;
  const towardFront = Math.atan2(lf, u[2]) * R2D;

  // Axis-based text: model axes, which way the top tips.
  const lx = -u[0], ly = -u[1];
  const ax = Math.atan2(lx, u[2]) * R2D, ay = Math.atan2(ly, u[2]) * R2D;
  const axisParts: [number, string][] = [
    [Math.abs(ay), ay >= 0 ? '+Y' : '−Y'],
    [Math.abs(ax), ax >= 0 ? '+X' : '−X'],
  ];
  axisParts.sort((a, b) => b[0] - a[0]);
  const axisText = axisParts.filter(([d]) => Math.round(d) >= 1).map(([d, n]) => `${Math.round(d)}° toward ${n}`);
  const axes = axisText.length ? axisText.join(', ') : 'upright';

  // Always "its": the app doesn't care which character the model represents.
  const side = (v: number) => (v >= 0 ? 'its right' : 'its left');
  const fb = (v: number) => (v >= 0 ? 'forward' : 'back');
  const parts: { mag: number; primary: string; secondary: string }[] = [
    { mag: Math.abs(towardRight), primary: `toward ${side(towardRight)}`, secondary: `toward ${side(towardRight)}` },
    { mag: Math.abs(towardFront), primary: fb(towardFront), secondary: fb(towardFront) },
  ];
  parts.sort((a, b) => b.mag - a.mag);
  let words: string;
  if (parts[0].mag < 2) words = 'upright';
  else {
    words = `${Math.round(parts[0].mag)}° ${parts[0].primary}`;
    const s = parts[1];
    if (s.mag >= 3) words += s.mag < 0.4 * parts[0].mag ? `, slightly ${s.secondary}` : `, ${Math.round(s.mag)}° ${s.secondary}`;
  }
  return { words, axes, towardRight, towardFront };
}

export function validLabels(front: AxisName, right: AxisName): boolean {
  return front[1] !== right[1] && right !== negAxis(front);
}
