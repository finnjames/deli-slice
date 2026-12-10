// Bounding-volume hierarchy over a triangle soup, for nearest-hit ray casts.
// Object-median split on the longest axis; flat typed arrays; iterative traversal.

const LEAF = 4;

export interface BVH {
  /** Node bounds: 6 floats per node (minx, miny, minz, maxx, maxy, maxz). */
  bounds: Float32Array;
  /** For inner nodes: index of the left child (right = left + 1). For leaves: first triangle slot. */
  first: Uint32Array;
  /** 0 for inner nodes; triangle count for leaves. */
  count: Uint32Array;
  /** Triangle ids in leaf order. */
  order: Uint32Array;
  /** Triangle vertices in leaf order (9 floats each), for cache-friendly tests. */
  tris: Float32Array;
  nodeCount: number;
}

export function buildBVH(positions: Float32Array): BVH {
  const n = positions.length / 9;
  const cen = new Float32Array(n * 3);
  const tmin = new Float32Array(n * 3);
  const tmax = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    for (let k = 0; k < 3; k++) {
      const a = positions[o + k], b = positions[o + 3 + k], c = positions[o + 6 + k];
      tmin[i * 3 + k] = Math.min(a, b, c);
      tmax[i * 3 + k] = Math.max(a, b, c);
      cen[i * 3 + k] = (a + b + c) / 3;
    }
  }
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const maxNodes = Math.max(1, 2 * Math.ceil(n / LEAF) * 2);
  const bounds = new Float32Array(maxNodes * 6);
  const first = new Uint32Array(maxNodes);
  const count = new Uint32Array(maxNodes);
  let nodeCount = 1;

  // Quickselect on order[lo..hi) by centroid axis so that element k is in place.
  const select = (lo: number, hi: number, k: number, axis: number) => {
    hi--;
    while (hi > lo) {
      const pv = cen[order[(lo + hi) >> 1] * 3 + axis];
      let i = lo, j = hi;
      while (i <= j) {
        while (cen[order[i] * 3 + axis] < pv) i++;
        while (cen[order[j] * 3 + axis] > pv) j--;
        if (i <= j) {
          const t = order[i]; order[i] = order[j]; order[j] = t;
          i++; j--;
        }
      }
      if (k <= j) hi = j;
      else if (k >= i) lo = i;
      else break;
    }
  };

  const stack: number[] = [0, 0, n]; // node, lo, hi
  while (stack.length) {
    const hi = stack.pop()!, lo = stack.pop()!, node = stack.pop()!;
    let bx0 = Infinity, by0 = Infinity, bz0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
    for (let i = lo; i < hi; i++) {
      const t = order[i] * 3;
      if (tmin[t] < bx0) bx0 = tmin[t];
      if (tmin[t + 1] < by0) by0 = tmin[t + 1];
      if (tmin[t + 2] < bz0) bz0 = tmin[t + 2];
      if (tmax[t] > bx1) bx1 = tmax[t];
      if (tmax[t + 1] > by1) by1 = tmax[t + 1];
      if (tmax[t + 2] > bz1) bz1 = tmax[t + 2];
      const x = cen[t], y = cen[t + 1], z = cen[t + 2];
      if (x < cx0) cx0 = x; if (x > cx1) cx1 = x;
      if (y < cy0) cy0 = y; if (y > cy1) cy1 = y;
      if (z < cz0) cz0 = z; if (z > cz1) cz1 = z;
    }
    const b = node * 6;
    bounds[b] = bx0; bounds[b + 1] = by0; bounds[b + 2] = bz0;
    bounds[b + 3] = bx1; bounds[b + 4] = by1; bounds[b + 5] = bz1;
    const ex = cx1 - cx0, ey = cy1 - cy0, ez = cz1 - cz0;
    if (hi - lo <= LEAF || Math.max(ex, ey, ez) === 0) {
      first[node] = lo;
      count[node] = hi - lo;
      continue;
    }
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const mid = (lo + hi) >> 1;
    select(lo, hi, mid, axis);
    const left = nodeCount;
    nodeCount += 2;
    first[node] = left;
    count[node] = 0;
    stack.push(left + 1, mid, hi, left, lo, mid);
  }

  const tris = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) tris.set(positions.subarray(order[i] * 9, order[i] * 9 + 9), i * 9);
  return {
    bounds: bounds.slice(0, nodeCount * 6),
    first: first.slice(0, nodeCount),
    count: count.slice(0, nodeCount),
    order,
    tris,
    nodeCount,
  };
}

export interface Hit {
  t: number;
  tri: number;
}

const stackBuf = new Uint32Array(256);
const stackT = new Float64Array(256);

/**
 * Nearest intersection along origin + t·dir for t in (tMin, tMax). Returns t = Infinity on
 * a miss. Both faces of each triangle are hit (no culling). If `fnx/fny/fnz` are given, a
 * triangle only counts when its normal points along the ray (the ray exits the solid there)
 * and it is not `skipTri`. Children are visited nearest-first so far subtrees are pruned.
 * The slab test is written out inline: this loop is the hot path of thickness estimation.
 */
export function raycast(
  bvh: BVH,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  tMin: number, tMax: number,
  out: Hit,
  skipTri = -1,
  fnx: Float32Array | null = null, fny: Float32Array | null = null, fnz: Float32Array | null = null,
): Hit {
  const { bounds, first, count, tris, order } = bvh;
  // Avoid 0 × Infinity = NaN in the slab test when a ray lies exactly on a box plane.
  const ix = 1 / (dx || 1e-30), iy = 1 / (dy || 1e-30), iz = 1 / (dz || 1e-30);
  let best = tMax, bestTri = -1;
  let sp = 0;
  stackBuf[sp] = 0; stackT[sp++] = -Infinity;
  while (sp > 0) {
    --sp;
    if (stackT[sp] > best) continue;
    const node = stackBuf[sp];
    const c = count[node];
    if (c === 0) {
      const l = first[node];
      let tl = Infinity, tr = Infinity;
      for (let side = 0; side < 2; side++) {
        const b = (l + side) * 6;
        let t0 = (bounds[b] - ox) * ix, t1 = (bounds[b + 3] - ox) * ix;
        let lo = t0 < t1 ? t0 : t1, hi = t0 < t1 ? t1 : t0;
        t0 = (bounds[b + 1] - oy) * iy; t1 = (bounds[b + 4] - oy) * iy;
        if (t0 > t1) { const tt = t0; t0 = t1; t1 = tt; }
        if (t0 > lo) lo = t0;
        if (t1 < hi) hi = t1;
        t0 = (bounds[b + 2] - oz) * iz; t1 = (bounds[b + 5] - oz) * iz;
        if (t0 > t1) { const tt = t0; t0 = t1; t1 = tt; }
        if (t0 > lo) lo = t0;
        if (t1 < hi) hi = t1;
        const te = hi < lo || hi < tMin || lo > best ? Infinity : lo;
        if (side === 0) tl = te; else tr = te;
      }
      if (sp + 2 > stackBuf.length) throw new Error('BVH stack overflow');
      if (tl <= tr) {
        if (tr !== Infinity) { stackBuf[sp] = l + 1; stackT[sp++] = tr; }
        if (tl !== Infinity) { stackBuf[sp] = l; stackT[sp++] = tl; }
      } else {
        if (tl !== Infinity) { stackBuf[sp] = l; stackT[sp++] = tl; }
        if (tr !== Infinity) { stackBuf[sp] = l + 1; stackT[sp++] = tr; }
      }
      continue;
    }
    const f = first[node];
    for (let s = f; s < f + c; s++) {
      const o = s * 9;
      const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
      const e1x = tris[o + 3] - ax, e1y = tris[o + 4] - ay, e1z = tris[o + 5] - az;
      const e2x = tris[o + 6] - ax, e2y = tris[o + 7] - ay, e2z = tris[o + 8] - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-12 && det < 1e-12) continue;
      const inv = 1 / det;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t <= tMin || t >= best) continue;
      const tri = order[s];
      if (tri === skipTri) continue;
      if (fnx && fnx[tri] * dx + fny![tri] * dy + fnz![tri] * dz <= 0) continue;
      best = t;
      bestTri = tri;
    }
  }
  out.t = bestTri < 0 ? Infinity : best;
  out.tri = bestTri;
  return out;
}

/**
 * Generalised winding number of the triangles with `accept(tri)` around a point: the signed count
 * of crossings along the ray origin + t·dir, t > 0, +1 where the ray leaves through a face (its
 * normal points along the ray) and −1 where it enters. With outward winding it is the number of
 * accepted closed shells that contain the point, so it is 0 outside them all.
 */
export function windingAlong(
  bvh: BVH,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  accept: (tri: number) => boolean,
  fnx: Float32Array, fny: Float32Array, fnz: Float32Array,
): number {
  const { bounds, first, count, tris, order } = bvh;
  const ix = 1 / (dx || 1e-30), iy = 1 / (dy || 1e-30), iz = 1 / (dz || 1e-30);
  const stack = [0];
  let winding = 0;
  while (stack.length) {
    const node = stack.pop()!;
    const b = node * 6;
    let t0 = (bounds[b] - ox) * ix, t1 = (bounds[b + 3] - ox) * ix;
    let lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    t0 = (bounds[b + 1] - oy) * iy; t1 = (bounds[b + 4] - oy) * iy;
    lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
    t0 = (bounds[b + 2] - oz) * iz; t1 = (bounds[b + 5] - oz) * iz;
    lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
    if (hi < lo || hi < 0) continue;
    const c = count[node];
    if (c === 0) { stack.push(first[node], first[node] + 1); continue; }
    for (let s = first[node]; s < first[node] + c; s++) {
      const tri = order[s];
      if (!accept(tri)) continue;
      const o = s * 9;
      const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
      const e1x = tris[o + 3] - ax, e1y = tris[o + 4] - ay, e1z = tris[o + 5] - az;
      const e2x = tris[o + 6] - ax, e2y = tris[o + 7] - ay, e2z = tris[o + 8] - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-12 && det < 1e-12) continue;
      const inv = 1 / det;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      if ((e2x * qx + e2y * qy + e2z * qz) * inv <= 0) continue;
      winding += fnx[tri] * dx + fny[tri] * dy + fnz[tri] * dz > 0 ? 1 : -1;
    }
  }
  return winding;
}
