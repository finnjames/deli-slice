// Core mesh representation: a triangle soup (9 floats per triangle) plus derived
// per-face data. Normals are always recomputed from vertex winding; STL facet
// normals are frequently wrong (Thorn.stl's agree with the winding on ~5% of faces).

export type Vec3 = [number, number, number];

export interface FaceData {
  count: number;
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  cx: Float32Array;
  cy: Float32Array;
  cz: Float32Array;
  area: Float32Array;
}

export interface IndexedMesh {
  /** Unique vertex positions, 3 floats each. */
  vertices: Float32Array;
  /** 3 vertex indices per triangle, same triangle order as the soup. */
  indices: Uint32Array;
}

export function triCount(positions: Float32Array): number {
  return Math.floor(positions.length / 9);
}

export function computeFaceData(positions: Float32Array): FaceData {
  const n = triCount(positions);
  const fd: FaceData = {
    count: n,
    nx: new Float32Array(n),
    ny: new Float32Array(n),
    nz: new Float32Array(n),
    cx: new Float32Array(n),
    cy: new Float32Array(n),
    cz: new Float32Array(n),
    area: new Float32Array(n),
  };
  const p = positions;
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const ax = p[o], ay = p[o + 1], az = p[o + 2];
    const bx = p[o + 3], by = p[o + 4], bz = p[o + 5];
    const cx = p[o + 6], cy = p[o + 7], cz = p[o + 8];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const qx = e1y * e2z - e1z * e2y;
    const qy = e1z * e2x - e1x * e2z;
    const qz = e1x * e2y - e1y * e2x;
    const len = Math.sqrt(qx * qx + qy * qy + qz * qz);
    fd.area[i] = len / 2;
    if (len > 0) {
      fd.nx[i] = qx / len;
      fd.ny[i] = qy / len;
      fd.nz[i] = qz / len;
    }
    fd.cx[i] = (ax + bx + cx) / 3;
    fd.cy[i] = (ay + by + cy) / 3;
    fd.cz[i] = (az + bz + cz) / 3;
  }
  return fd;
}

/** Deduplicate exactly-equal vertex positions (bitwise float equality). */
export function indexMesh(positions: Float32Array): IndexedMesh {
  const nv = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  let cap = 1;
  while (cap < nv * 2) cap <<= 1;
  const mask = cap - 1;
  const table = new Int32Array(cap).fill(-1);
  const out = new Float32Array(positions.length);
  const outBits = new Uint32Array(out.buffer);
  const indices = new Uint32Array(nv);
  let count = 0;
  for (let i = 0; i < nv; i++) {
    const a = bits[i * 3], b = bits[i * 3 + 1], c = bits[i * 3 + 2];
    let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77) ^ Math.imul(c, 0xc2b2ae3d);
    h ^= h >>> 15;
    let slot = h & mask;
    for (;;) {
      const idx = table[slot];
      if (idx === -1) {
        table[slot] = count;
        outBits[count * 3] = a;
        outBits[count * 3 + 1] = b;
        outBits[count * 3 + 2] = c;
        indices[i] = count++;
        break;
      }
      if (outBits[idx * 3] === a && outBits[idx * 3 + 1] === b && outBits[idx * 3 + 2] === c) {
        indices[i] = idx;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return { vertices: out.slice(0, count * 3), indices };
}

export interface BBox {
  min: Vec3;
  max: Vec3;
}

export function bbox(vertices: Float32Array): BBox {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = vertices[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

/** Signed volume (positive for a closed mesh with outward-facing winding). */
export function signedVolume(positions: Float32Array): number {
  let v = 0;
  const p = positions;
  for (let o = 0; o + 8 < p.length; o += 9) {
    v +=
      p[o] * (p[o + 4] * p[o + 8] - p[o + 5] * p[o + 7]) -
      p[o + 1] * (p[o + 3] * p[o + 8] - p[o + 5] * p[o + 6]) +
      p[o + 2] * (p[o + 3] * p[o + 7] - p[o + 4] * p[o + 6]);
  }
  return v / 6;
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}
