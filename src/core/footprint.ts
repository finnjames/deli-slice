// Footprint: the flat area a model would stand on if its bottom were trimmed flat.
//
// For an up vector u, the footprint is the area of the cross-section of the closed mesh by
// the plane at height lo + trim, where lo is the lowest vertex along u. Each triangle that
// crosses the plane contributes one segment; with outward winding, orienting every segment
// along u × n makes the section's outer loops counter-clockwise and its holes clockwise
// (seen from +u), so summing ½ u·(p × q) over the segments gives the net area. The segments
// never need to be chained into loops.
//
// To skip most triangles, they are bucketed by centroid into grid cells, each with a
// bounding sphere; only cells whose sphere reaches below the plane are visited.

import type { Vec3 } from './mesh';

export interface FootprintIndex {
  /** Mesh vertices relative to `origin` (reduces round-off in the cross products). */
  v: Float64Array;
  idx: Uint32Array;
  /** Triangles grouped by cell: cell c owns tris[cellStart[c] .. cellStart[c + 1]). */
  tris: Uint32Array;
  cellStart: Uint32Array;
  /** Cell sphere centres (xyz) and radii. */
  cc: Float64Array;
  cr: Float64Array;
  /** Vertices grouped by cell (for the exact lowest point). */
  verts: Uint32Array;
  vertStart: Uint32Array;
}

export function buildFootprintIndex(vertices: Float32Array, indices: Uint32Array, cellSize = 2): FootprintIndex {
  const nv = vertices.length / 3;
  const nt = indices.length / 3;
  let ox = 0, oy = 0, oz = 0;
  for (let i = 0; i < nv; i++) { ox += vertices[i * 3]; oy += vertices[i * 3 + 1]; oz += vertices[i * 3 + 2]; }
  if (nv) { ox /= nv; oy /= nv; oz /= nv; }
  const v = new Float64Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    v[i * 3] = vertices[i * 3] - ox;
    v[i * 3 + 1] = vertices[i * 3 + 1] - oy;
    v[i * 3 + 2] = vertices[i * 3 + 2] - oz;
  }
  // Cell of each triangle (by centroid); cells keyed by integer grid coordinates.
  const cellOf = new Map<string, number>();
  const triCell = new Uint32Array(nt);
  const cellKey = (x: number, y: number, z: number) => `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
  for (let t = 0; t < nt; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const key = cellKey((v[a] + v[b] + v[c]) / 3, (v[a + 1] + v[b + 1] + v[c + 1]) / 3, (v[a + 2] + v[b + 2] + v[c + 2]) / 3);
    let id = cellOf.get(key);
    if (id === undefined) { id = cellOf.size; cellOf.set(key, id); }
    triCell[t] = id;
  }
  const nc = cellOf.size;
  const cellStart = new Uint32Array(nc + 1);
  for (let t = 0; t < nt; t++) cellStart[triCell[t] + 1]++;
  for (let c = 0; c < nc; c++) cellStart[c + 1] += cellStart[c];
  const fill = cellStart.slice(0, nc);
  const tris = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) tris[fill[triCell[t]]++] = t;

  // Each vertex goes to the cell of one triangle that uses it; the cell's sphere then
  // covers all its triangles' vertices, so it also covers its own vertex list.
  const vertCell = new Int32Array(nv).fill(-1);
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const vi = indices[t * 3 + k];
    if (vertCell[vi] < 0) vertCell[vi] = triCell[t];
  }
  const vertStart = new Uint32Array(nc + 1);
  let used = 0;
  for (let i = 0; i < nv; i++) if (vertCell[i] >= 0) { vertStart[vertCell[i] + 1]++; used++; }
  for (let c = 0; c < nc; c++) vertStart[c + 1] += vertStart[c];
  const vfill = vertStart.slice(0, nc);
  const verts = new Uint32Array(used);
  for (let i = 0; i < nv; i++) if (vertCell[i] >= 0) verts[vfill[vertCell[i]]++] = i;

  // Sphere per cell: centre = mean of its triangles' vertices, radius = farthest vertex.
  const cc = new Float64Array(nc * 3);
  const cr = new Float64Array(nc);
  for (let c = 0; c < nc; c++) {
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let j = cellStart[c]; j < cellStart[c + 1]; j++) {
      const t = tris[j];
      for (let k = 0; k < 3; k++) { const p = indices[t * 3 + k] * 3; sx += v[p]; sy += v[p + 1]; sz += v[p + 2]; n++; }
    }
    sx /= n; sy /= n; sz /= n;
    let r2 = 0;
    for (let j = cellStart[c]; j < cellStart[c + 1]; j++) {
      const t = tris[j];
      for (let k = 0; k < 3; k++) {
        const p = indices[t * 3 + k] * 3;
        const dx = v[p] - sx, dy = v[p + 1] - sy, dz = v[p + 2] - sz;
        r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
      }
    }
    cc[c * 3] = sx; cc[c * 3 + 1] = sy; cc[c * 3 + 2] = sz;
    cr[c] = Math.sqrt(r2) + 1e-9;
  }
  return { v, idx: indices, tris, cellStart, cc, cr, verts, vertStart };
}

/** Cross-section area (mm²) at `trim` above the lowest vertex along unit `u`. */
export function footprintArea(fi: FootprintIndex, u: Vec3, trim: number): number {
  const [ux, uy, uz] = u;
  const { v, idx, tris, cellStart, cc, cr, verts, vertStart } = fi;
  const nc = cr.length;
  if (nc === 0) return 0;
  // Lowest vertex: any cell's minimum is at most centre·u + r, so only cells whose sphere
  // bottom is below the best such bound can hold it.
  const ch = new Float64Array(nc);
  let bound = Infinity;
  for (let c = 0; c < nc; c++) {
    ch[c] = cc[c * 3] * ux + cc[c * 3 + 1] * uy + cc[c * 3 + 2] * uz;
    if (vertStart[c + 1] > vertStart[c]) bound = Math.min(bound, ch[c] + cr[c]);
  }
  let lo = Infinity;
  for (let c = 0; c < nc; c++) {
    if (ch[c] - cr[c] > bound) continue;
    for (let j = vertStart[c]; j < vertStart[c + 1]; j++) {
      const p = verts[j] * 3;
      const h = v[p] * ux + v[p + 1] * uy + v[p + 2] * uz;
      if (h < lo) lo = h;
    }
  }
  const plane = lo + trim;
  let twice = 0;
  const P = [0, 0, 0], Q = [0, 0, 0];
  for (let c = 0; c < nc; c++) {
    if (ch[c] - cr[c] >= plane) continue;
    for (let j = cellStart[c]; j < cellStart[c + 1]; j++) {
      const t = tris[j];
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, d = idx[t * 3 + 2] * 3;
      const ha = v[a] * ux + v[a + 1] * uy + v[a + 2] * uz - plane;
      const hb = v[b] * ux + v[b + 1] * uy + v[b + 2] * uz - plane;
      const hd = v[d] * ux + v[d + 1] * uy + v[d + 2] * uz - plane;
      const sa = ha >= 0, sb = hb >= 0, sd = hd >= 0;
      if (sa === sb && sb === sd) continue;
      // The two edges whose ends lie on opposite sides of the plane.
      let k = 0;
      const edge = (p: number, hp: number, q: number, hq: number) => {
        const s = hp / (hp - hq);
        const out = k++ === 0 ? P : Q;
        out[0] = v[p] + s * (v[q] - v[p]);
        out[1] = v[p + 1] + s * (v[q + 1] - v[p + 1]);
        out[2] = v[p + 2] + s * (v[q + 2] - v[p + 2]);
      };
      if (sa !== sb) edge(a, ha, b, hb);
      if (sb !== sd) edge(b, hb, d, hd);
      if (sd !== sa) edge(d, hd, a, ha);
      // Triangle normal from winding, n = (b − a) × (d − a); segment direction t = u × n.
      const e1x = v[b] - v[a], e1y = v[b + 1] - v[a + 1], e1z = v[b + 2] - v[a + 2];
      const e2x = v[d] - v[a], e2y = v[d + 1] - v[a + 1], e2z = v[d + 2] - v[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const tx = uy * nz - uz * ny, ty = uz * nx - ux * nz, tz = ux * ny - uy * nx;
      const dx = Q[0] - P[0], dy = Q[1] - P[1], dz = Q[2] - P[2];
      // u·(P × Q), negated when the segment runs against t.
      const cross = ux * (P[1] * Q[2] - P[2] * Q[1]) + uy * (P[2] * Q[0] - P[0] * Q[2]) + uz * (P[0] * Q[1] - P[1] * Q[0]);
      twice += dx * tx + dy * ty + dz * tz >= 0 ? cross : -cross;
    }
  }
  // Inward-wound meshes give a negative sum; the magnitude is still the area.
  return Math.abs(twice) / 2;
}
