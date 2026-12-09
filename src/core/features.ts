// Feature selection helpers and principal axes (PCA of unique vertices).

import type { FaceData, Vec3 } from './mesh';
import type { FeatureAxes } from './analysis';

export const MAX_FEATURES = 3;

/** Symmetric 3x3 eigen-decomposition by cyclic Jacobi. Returns eigenvalues descending. */
export function eigenSym3(a: number[]): { values: number[]; vectors: Vec3[] } {
  const m = [[a[0], a[1], a[2]], [a[3], a[4], a[5]], [a[6], a[7], a[8]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = m[0][1] ** 2 + m[0][2] ** 2 + m[1][2] ** 2;
    if (off < 1e-24) break;
    for (let p = 0; p < 2; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(m[p][q]) < 1e-300) continue;
        const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const mkp = m[k][p], mkq = m[k][q];
          m[k][p] = c * mkp - s * mkq;
          m[k][q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < 3; k++) {
          const mpk = m[p][k], mqk = m[q][k];
          m[p][k] = c * mpk - s * mqk;
          m[q][k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  const pairs = [0, 1, 2].map((i) => ({ val: m[i][i], vec: [v[0][i], v[1][i], v[2][i]] as Vec3 }));
  pairs.sort((x, y) => y.val - x.val);
  return { values: pairs.map((p) => p.val), vectors: pairs.map((p) => p.vec) };
}

/** Deterministic axis sign: the largest-magnitude component is made positive. */
function canon(v: Vec3): Vec3 {
  let k = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(v[i]) > Math.abs(v[k])) k = i;
  return v[k] < 0 ? [-v[0], -v[1], -v[2]] : v;
}

export function featureAxes(
  name: string,
  vertices: Float32Array,
  indices: Uint32Array,
  featureBits: Uint8Array,
  bit: number,
): FeatureAxes | null {
  const nv = vertices.length / 3;
  const used = new Uint8Array(nv);
  const list: number[] = [];
  for (let f = 0; f < featureBits.length; f++) {
    if (!(featureBits[f] & (1 << bit))) continue;
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k];
      if (!used[v]) { used[v] = 1; list.push(v); }
    }
  }
  if (list.length < 3) return null;
  let mx = 0, my = 0, mz = 0;
  for (const v of list) { mx += vertices[v * 3]; my += vertices[v * 3 + 1]; mz += vertices[v * 3 + 2]; }
  mx /= list.length; my /= list.length; mz /= list.length;
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const v of list) {
    const x = vertices[v * 3] - mx, y = vertices[v * 3 + 1] - my, z = vertices[v * 3 + 2] - mz;
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z;
  }
  const n = list.length;
  const { vectors } = eigenSym3([xx / n, xy / n, xz / n, xy / n, yy / n, yz / n, xz / n, yz / n, zz / n]);
  const axes = vectors.map(canon) as [Vec3, Vec3, Vec3];
  const ext: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let lo = Infinity, hi = -Infinity;
    const a = axes[k];
    for (const v of list) {
      const d = vertices[v * 3] * a[0] + vertices[v * 3 + 1] * a[1] + vertices[v * 3 + 2] * a[2];
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    ext[k] = hi - lo;
  }
  return { name, long: axes[0], width: axes[1], thick: axes[2], extents: ext, centroid: [mx, my, mz], vertexCount: n };
}

export interface Box {
  min: Vec3;
  max: Vec3;
}

/** Set (or clear) feature `bit` on faces whose centroid lies inside the box. Returns count. */
export function selectBox(fd: FaceData, featureBits: Uint8Array, bit: number, box: Box, mode: 'add' | 'replace' | 'remove'): number {
  const b = 1 << bit;
  let n = 0;
  for (let i = 0; i < fd.count; i++) {
    const inside =
      fd.cx[i] > box.min[0] && fd.cx[i] < box.max[0] &&
      fd.cy[i] > box.min[1] && fd.cy[i] < box.max[1] &&
      fd.cz[i] > box.min[2] && fd.cz[i] < box.max[2];
    if (mode === 'replace') featureBits[i] = inside ? featureBits[i] | b : featureBits[i] & ~b;
    else if (inside) featureBits[i] = mode === 'add' ? featureBits[i] | b : featureBits[i] & ~b;
    if (featureBits[i] & b) n++;
  }
  return n;
}

/** Uniform grid over face centroids for fast radius queries (brush selection). */
export class CentroidGrid {
  private cell: number;
  private map = new Map<string, number[]>();
  constructor(private fd: FaceData, cell = 1) {
    this.cell = cell;
    for (let i = 0; i < fd.count; i++) {
      const k = this.key(fd.cx[i], fd.cy[i], fd.cz[i]);
      let arr = this.map.get(k);
      if (!arr) this.map.set(k, (arr = []));
      arr.push(i);
    }
  }
  private key(x: number, y: number, z: number) {
    const c = this.cell;
    return `${Math.floor(x / c)},${Math.floor(y / c)},${Math.floor(z / c)}`;
  }
  query(p: Vec3, r: number, cb: (face: number) => void): void {
    const c = this.cell, fd = this.fd, r2 = r * r;
    const x0 = Math.floor((p[0] - r) / c), x1 = Math.floor((p[0] + r) / c);
    const y0 = Math.floor((p[1] - r) / c), y1 = Math.floor((p[1] + r) / c);
    const z0 = Math.floor((p[2] - r) / c), z1 = Math.floor((p[2] + r) / c);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const arr = this.map.get(`${x},${y},${z}`);
          if (!arr) continue;
          for (const i of arr) {
            const dx = fd.cx[i] - p[0], dy = fd.cy[i] - p[1], dz = fd.cz[i] - p[2];
            if (dx * dx + dy * dy + dz * dz <= r2) cb(i);
          }
        }
  }
}
