// Thickness-based part finding: thin-part detection, segmentation, and grow selection.

import type { FaceData, Vec3 } from './mesh';
import type { Adjacency } from './adjacency';
import { eigenSym3 } from './features';

// ---------------- shared helpers ----------------

export interface PartShape {
  /** Area-weighted centroid. */
  centroid: Vec3;
  long: Vec3;
  width: Vec3;
  thick: Vec3;
  /** Extents along long, width, thick (mm), from face centroids. */
  extents: Vec3;
  area: number;
}

/** Principal axes of a face set, from area-weighted face centroids. */
export function partShape(fd: FaceData, faces: ArrayLike<number>): PartShape {
  let A = 0, mx = 0, my = 0, mz = 0;
  for (let k = 0; k < faces.length; k++) {
    const i = faces[k], a = fd.area[i];
    A += a; mx += fd.cx[i] * a; my += fd.cy[i] * a; mz += fd.cz[i] * a;
  }
  if (A === 0) A = 1e-12;
  mx /= A; my /= A; mz /= A;
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let k = 0; k < faces.length; k++) {
    const i = faces[k], a = fd.area[i];
    const x = fd.cx[i] - mx, y = fd.cy[i] - my, z = fd.cz[i] - mz;
    xx += a * x * x; xy += a * x * y; xz += a * x * z; yy += a * y * y; yz += a * y * z; zz += a * z * z;
  }
  const { vectors } = eigenSym3([xx, xy, xz, xy, yy, yz, xz, yz, zz].map((v) => v / A));
  const ext: Vec3 = [0, 0, 0];
  for (let d = 0; d < 3; d++) {
    const v = vectors[d];
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < faces.length; k++) {
      const i = faces[k];
      const p = fd.cx[i] * v[0] + fd.cy[i] * v[1] + fd.cz[i] * v[2];
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    ext[d] = hi - lo;
  }
  return { centroid: [mx, my, mz], long: vectors[0], width: vectors[1], thick: vectors[2], extents: ext, area: A };
}

function weightedMedian(vals: number[], weights: number[]): number {
  const idx = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const total = weights.reduce((s, w) => s + w, 0);
  let acc = 0;
  for (const i of idx) {
    acc += weights[i];
    if (acc >= total / 2) return vals[i];
  }
  return vals[idx[idx.length - 1]] ?? NaN;
}

// ---------------- 1. thin-part detection ----------------

export interface ThinPartOptions {
  /** Faces thinner than this (mm) are "thin". */
  maxThickness: number;
  /** Ignore candidate regions smaller than this (mm²). */
  minArea: number;
  /** long / width extent ratio at or above which a part counts as elongated. */
  elongation: number;
}

export const DEFAULT_THIN: ThinPartOptions = { maxThickness: 1.6, minArea: 2, elongation: 2.5 };

export interface ThinPart extends PartShape {
  faces: Uint32Array;
  /** Area-weighted median thickness (mm). */
  thickness: number;
  /** extents[0] / extents[1] */
  ratio: number;
  elongated: boolean;
  /** For elongated parts: the section from a free end up to where the part widens, if any. */
  tip?: ThinPart;
}

/**
 * Connected regions of thin faces, largest-risk first. Faces with exclude[i] = 1 (e.g. the
 * base) are skipped. Regions are ranked elongated-first, then by long extent.
 */
export function detectThinParts(
  fd: FaceData,
  adj: Adjacency,
  thickness: Float32Array,
  exclude: Uint8Array | null,
  opts: ThinPartOptions = DEFAULT_THIN,
): ThinPart[] {
  const n = fd.count;
  const thin = new Uint8Array(n);
  for (let i = 0; i < n; i++) thin[i] = !exclude?.[i] && thickness[i] < opts.maxThickness ? 1 : 0;
  const seen = new Uint8Array(n);
  const parts: ThinPart[] = [];
  const queue = new Uint32Array(n);
  for (let s = 0; s < n; s++) {
    if (!thin[s] || seen[s]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = s;
    seen[s] = 1;
    while (qh < qt) {
      const f = queue[qh++];
      for (let k = adj.offsets[f]; k < adj.offsets[f + 1]; k++) {
        const g = adj.nbrs[k];
        if (thin[g] && !seen[g]) { seen[g] = 1; queue[qt++] = g; }
      }
    }
    const faces = queue.slice(0, qt);
    let area = 0;
    for (const f of faces) area += fd.area[f];
    if (area < opts.minArea) continue;
    const shape = partShape(fd, faces);
    const ratio = shape.extents[0] / Math.max(shape.extents[1], 1e-9);
    const vals: number[] = [], ws: number[] = [];
    for (const f of faces) { vals.push(thickness[f]); ws.push(fd.area[f]); }
    const part: ThinPart = { ...shape, faces, thickness: weightedMedian(vals, ws), ratio, elongated: ratio >= opts.elongation };
    if (part.elongated) {
      const tip = tipSection(fd, adj, faces, shape);
      if (tip && tip.length < faces.length) {
        const ts = partShape(fd, tip);
        const tr = ts.extents[0] / Math.max(ts.extents[1], 1e-9);
        const tv: number[] = [], tw: number[] = [];
        for (const f of tip) { tv.push(thickness[f]); tw.push(fd.area[f]); }
        if (tr >= opts.elongation) part.tip = { ...ts, faces: tip, thickness: weightedMedian(tv, tw), ratio: tr, elongated: true };
      }
    }
    parts.push(part);
  }
  parts.sort((a, b) => Number(b.elongated) - Number(a.elongated) || b.extents[0] - a.extents[0]);
  return parts;
}

/** Geodesic (surface path) distance from `seed` to every face in `allowed` (Dijkstra on centroids). */
export function geodesicDistances(fd: FaceData, adj: Adjacency, seed: number, allowed: Uint8Array | null): Float64Array {
  const dist = new Float64Array(fd.count).fill(Infinity);
  const heap = new MinHeap();
  dist[seed] = 0;
  heap.push(0, seed);
  while (heap.size) {
    const d = heap.topKey(), f = heap.pop();
    if (d > dist[f]) continue;
    for (let k = adj.offsets[f]; k < adj.offsets[f + 1]; k++) {
      const g = adj.nbrs[k];
      if (allowed && !allowed[g]) continue;
      const nd = d + Math.hypot(fd.cx[g] - fd.cx[f], fd.cy[g] - fd.cy[f], fd.cz[g] - fd.cz[f]);
      if (nd < dist[g]) { dist[g] = nd; heap.push(nd, g); }
    }
  }
  return dist;
}

/**
 * The free-end section of an elongated part: walk from each end (extreme along the long
 * axis) in 0.5 mm geodesic bands and cut where a band's area exceeds 1.4× the median of the previous
 * 4 mm of bands for two bands in a row (after at least 3 mm). Returns the longer of the two end sections, or null if
 * neither end shows a clear widening. Heuristic; works for blades, staffs, and tails that
 * join something bulkier.
 */
export function tipSection(fd: FaceData, adj: Adjacency, faces: Uint32Array, shape: PartShape): Uint32Array | null {
  const allowed = new Uint8Array(fd.count);
  for (const f of faces) allowed[f] = 1;
  const bw = 0.5, minBands = 6, jump = 1.4, window = 8;
  let best: Uint32Array | null = null, bestLen = 0;
  for (const sgn of [1, -1]) {
    let tip = -1, far = -Infinity;
    for (const f of faces) {
      const d = sgn * ((fd.cx[f] - shape.centroid[0]) * shape.long[0] + (fd.cy[f] - shape.centroid[1]) * shape.long[1] + (fd.cz[f] - shape.centroid[2]) * shape.long[2]);
      if (d > far) { far = d; tip = f; }
    }
    const dist = geodesicDistances(fd, adj, tip, allowed);
    let maxd = 0;
    for (const f of faces) if (dist[f] < Infinity && dist[f] > maxd) maxd = dist[f];
    const nb = Math.floor(maxd / bw) + 1;
    const band = new Float64Array(nb);
    for (const f of faces) if (dist[f] < Infinity) band[Math.floor(dist[f] / bw)] += fd.area[f];
    let cut = -1;
    for (let b = minBands; b + 1 < nb; b++) {
      // Compare with the recent bands (tapered tips grow gradually) and require the widening
      // to persist for two bands so single noisy bands don't cut.
      const prev = Array.from(band.subarray(Math.max(1, b - window), b)).sort((x, y) => x - y);
      const med = prev[prev.length >> 1];
      if (med > 0 && band[b] > jump * med && band[b + 1] > jump * med) { cut = b; break; }
    }
    if (cut < 0) continue;
    const len = cut * bw;
    if (len <= bestLen) continue;
    const out: number[] = [];
    for (const f of faces) if (dist[f] < len) out.push(f);
    best = Uint32Array.from(out);
    bestLen = len;
  }
  return best;
}

class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size(): number { return this.k.length; }
  topKey(): number { return this.k[0]; }
  push(key: number, val: number): void {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop(): number {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}

// ---------------- 2. segmentation ----------------

export interface SegmentOptions {
  /** Number of thickness levels for clustering. */
  levels: number;
  /** Smoothness weight: higher gives fewer, larger segments. */
  smoothness: number;
  /** Segments smaller than this fraction of total area are merged into a neighbour. */
  minFraction: number;
  /** Concave creases sharper than this (degrees) are cheap to cut along. */
  creaseDeg: number;
}

export const DEFAULT_SEGMENT: SegmentOptions = { levels: 4, smoothness: 3, minFraction: 0.004, creaseDeg: 30 };

export interface Segmentation {
  /** Segment id per face (0..count-1). */
  label: Int32Array;
  segments: { id: number; area: number; faces: number; thickness: number }[];
}

/** Concavity-aware edge weight: low across concave creases (good cut places), 1 elsewhere. */
function edgeWeights(fd: FaceData, adj: Adjacency, creaseDeg: number): Float32Array {
  const w = new Float32Array(adj.nbrs.length);
  const crease = (creaseDeg * Math.PI) / 180;
  for (let i = 0; i < fd.count; i++) {
    for (let k = adj.offsets[i]; k < adj.offsets[i + 1]; k++) {
      const j = adj.nbrs[k];
      const d = fd.nx[i] * fd.nx[j] + fd.ny[i] * fd.ny[j] + fd.nz[i] * fd.nz[j];
      const theta = Math.acos(Math.max(-1, Math.min(1, d)));
      const concave = (fd.cx[j] - fd.cx[i]) * fd.nx[i] + (fd.cy[j] - fd.cy[i]) * fd.ny[i] + (fd.cz[j] - fd.cz[i]) * fd.nz[i] > 0;
      const f = concave ? Math.max(0.05, 1 - theta / crease) : 1;
      w[k] = adj.edgeLen[k] * f;
    }
  }
  return w;
}

/**
 * Segment the surface into parts of similar thickness, in the spirit of Shapira et al.:
 * log-normalised thickness → k-means levels (area-weighted) → label smoothing (iterated
 * conditional modes with concavity-aware boundary costs, standing in for graph cut) →
 * connected components → small segments merged into the neighbour they share the most
 * boundary with.
 */
export function segmentByThickness(fd: FaceData, adj: Adjacency, thickness: Float32Array, opts: SegmentOptions = DEFAULT_SEGMENT): Segmentation {
  const n = fd.count;
  // Normalise: log(t / tmax * a + 1) / log(a + 1), a = 4; tmax = 99th percentile.
  const sorted = Array.from(thickness).filter(Number.isFinite).sort((a, b) => a - b);
  const tmax = sorted[Math.floor(0.99 * (sorted.length - 1))] || 1;
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = Number.isFinite(thickness[i]) ? Math.min(thickness[i], tmax) : tmax;
    s[i] = Math.log((t / tmax) * 4 + 1) / Math.log(5);
  }
  // k-means (area-weighted), initialised at quantiles.
  const K = Math.max(1, opts.levels);
  const mu = new Float64Array(K);
  const ss = Array.from(s).sort((a, b) => a - b);
  for (let k = 0; k < K; k++) mu[k] = ss[Math.floor(((k + 0.5) / K) * (n - 1))];
  const lab = new Int32Array(n);
  const sd = new Float64Array(K).fill(0.1);
  for (let it = 0; it < 30; it++) {
    const sum = new Float64Array(K), wsum = new Float64Array(K), sq = new Float64Array(K);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let k = 0; k < K; k++) { const d = Math.abs(s[i] - mu[k]); if (d < bd) { bd = d; best = k; } }
      lab[i] = best;
      sum[best] += s[i] * fd.area[i];
      sq[best] += s[i] * s[i] * fd.area[i];
      wsum[best] += fd.area[i];
    }
    let moved = 0;
    for (let k = 0; k < K; k++) {
      if (wsum[k] === 0) continue;
      const m = sum[k] / wsum[k];
      moved += Math.abs(m - mu[k]);
      mu[k] = m;
      sd[k] = Math.max(0.02, Math.sqrt(Math.max(0, sq[k] / wsum[k] - m * m)));
    }
    if (moved < 1e-6) break;
  }
  // ICM smoothing. Data cost: Gaussian NLL scaled by area; smoothness: lambda × edge weight.
  const w = edgeWeights(fd, adj, opts.creaseDeg);
  let meanArea = 0, meanEdge = 0;
  for (let i = 0; i < n; i++) meanArea += fd.area[i];
  meanArea /= n;
  for (let k = 0; k < adj.edgeLen.length; k++) meanEdge += adj.edgeLen[k];
  meanEdge /= Math.max(1, adj.edgeLen.length);
  const lambda = opts.smoothness;
  const cost = new Float64Array(K);
  for (let it = 0; it < 8; it++) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const aw = fd.area[i] / meanArea;
      for (let k = 0; k < K; k++) {
        const z = (s[i] - mu[k]) / sd[k];
        cost[k] = aw * (0.5 * z * z + Math.log(sd[k]));
      }
      for (let e = adj.offsets[i]; e < adj.offsets[i + 1]; e++) {
        const lj = lab[adj.nbrs[e]];
        const c = (lambda * w[e]) / meanEdge;
        for (let k = 0; k < K; k++) if (k !== lj) cost[k] += c;
      }
      let best = lab[i], bc = cost[best];
      for (let k = 0; k < K; k++) if (cost[k] < bc) { bc = cost[k]; best = k; }
      if (best !== lab[i]) { lab[i] = best; changed++; }
    }
    if (changed === 0) break;
  }
  // Connected components of equal labels.
  const comp = new Int32Array(n).fill(-1);
  const queue = new Uint32Array(n);
  let nc = 0;
  for (let st = 0; st < n; st++) {
    if (comp[st] >= 0) continue;
    let qh = 0, qt = 0;
    queue[qt++] = st;
    comp[st] = nc;
    while (qh < qt) {
      const f = queue[qh++];
      for (let k = adj.offsets[f]; k < adj.offsets[f + 1]; k++) {
        const g = adj.nbrs[k];
        if (comp[g] < 0 && lab[g] === lab[f]) { comp[g] = nc; queue[qt++] = g; }
      }
    }
    nc++;
  }
  // Region areas and shared boundary lengths.
  const area = new Float64Array(nc);
  let total = 0;
  for (let i = 0; i < n; i++) { area[comp[i]] += fd.area[i]; total += fd.area[i]; }
  const nb: Map<number, number>[] = Array.from({ length: nc }, () => new Map());
  for (let i = 0; i < n; i++)
    for (let k = adj.offsets[i]; k < adj.offsets[i + 1]; k++) {
      const a = comp[i], b = comp[adj.nbrs[k]];
      if (a !== b) nb[a].set(b, (nb[a].get(b) ?? 0) + adj.edgeLen[k] / 2);
    }
  // Merge small regions, smallest first, into the neighbour with the longest shared boundary.
  const parent = new Int32Array(nc);
  for (let i = 0; i < nc; i++) parent[i] = i;
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const minArea = opts.minFraction * total;
  const order = Array.from({ length: nc }, (_, i) => i).sort((a, b) => area[a] - area[b]);
  for (const r0 of order) {
    const r = find(r0);
    if (area[r] >= minArea) continue;
    let best = -1, bl = -1;
    for (const [o, len] of nb[r]) {
      const ro = find(o);
      if (ro !== r && len > bl) { bl = len; best = ro; }
    }
    if (best < 0) continue;
    parent[r] = best;
    area[best] += area[r];
    for (const [o, len] of nb[r]) {
      const ro = find(o);
      if (ro === best) continue;
      nb[best].set(ro, (nb[best].get(ro) ?? 0) + len);
      nb[ro].set(best, (nb[ro].get(best) ?? 0) + len);
    }
    nb[r].clear();
  }
  // Compact ids, largest segment first.
  const roots = new Map<number, number>();
  for (let i = 0; i < nc; i++) { const r = find(i); if (!roots.has(r)) roots.set(r, roots.size); }
  const label = new Int32Array(n);
  const segs = Array.from({ length: roots.size }, (_, id) => ({ id, area: 0, faces: 0, tsum: 0 }));
  for (let i = 0; i < n; i++) {
    const id = roots.get(find(comp[i]))!;
    label[i] = id;
    const sg = segs[id];
    sg.area += fd.area[i];
    sg.faces++;
    if (Number.isFinite(thickness[i])) sg.tsum += thickness[i] * fd.area[i];
  }
  const byArea = [...segs].sort((a, b) => b.area - a.area);
  const remap = new Int32Array(segs.length);
  byArea.forEach((sg, k) => { remap[sg.id] = k; });
  for (let i = 0; i < n; i++) label[i] = remap[label[i]];
  return {
    label,
    segments: byArea.map((sg, k) => ({ id: k, area: sg.area, faces: sg.faces, thickness: sg.area ? sg.tsum / sg.area : NaN })),
  };
}

export function segmentFaces(seg: Segmentation, id: number): Uint32Array {
  const out: number[] = [];
  for (let i = 0; i < seg.label.length; i++) if (seg.label[i] === id) out.push(i);
  return Uint32Array.from(out);
}

// ---------------- 4. grow selection ----------------

export interface GrowOptions {
  /** Stop at concave creases sharper than this (degrees). Convex edges never stop growth. */
  creaseDeg: number;
  /** Stop entering faces thicker than seed × (1 + tolerance); for thick seeds also thinner than seed / (1 + tolerance). */
  thicknessTolerance: number;
  /** Maximum path distance from the seed along the surface (mm); Infinity = unlimited. */
  maxDistance: number;
  /**
   * Seeds thinner than this (mm) are treated as thin parts: thinner faces are always allowed,
   * so a blade's tapering edges are included. Thicker seeds get the two-sided limit, so a
   * click on the torso doesn't spread into every thinner part attached to it.
   */
  thinSeedBelow: number;
  /** Passes that add unselected faces with at least two selected neighbours (fills slivers). */
  fillPasses: number;
}

export const DEFAULT_GROW: GrowOptions = { creaseDeg: 40, thicknessTolerance: 0.6, maxDistance: Infinity, thinSeedBelow: 1.6, fillPasses: 3 };

/**
 * Grow a selection from a seed face across neighbours (Dijkstra on centroid distances),
 * stopping at sharp concave creases, at faces outside the seed's thickness band (see
 * GrowOptions), and at the distance limit, then fill one-face slivers. Faces with
 * exclude[i] = 1 are never entered.
 */
export function growSelection(
  fd: FaceData,
  adj: Adjacency,
  thickness: Float32Array | null,
  seed: number,
  exclude: Uint8Array | null,
  opts: GrowOptions = DEFAULT_GROW,
): Uint32Array {
  const n = fd.count;
  const dist = new Float64Array(n).fill(Infinity);
  const done = new Uint8Array(n);
  const tSeed = thickness ? thickness[seed] : NaN;
  const tCap = Number.isFinite(tSeed) ? tSeed * (1 + opts.thicknessTolerance) : Infinity;
  const tFloor = Number.isFinite(tSeed) && tSeed >= opts.thinSeedBelow ? tSeed / (1 + opts.thicknessTolerance) : 0;
  const crease = Math.cos((opts.creaseDeg * Math.PI) / 180);
  const heap = new MinHeap();
  dist[seed] = 0;
  heap.push(0, seed);
  const out: number[] = [];
  while (heap.size) {
    const d = heap.topKey(), f = heap.pop();
    if (done[f]) continue;
    done[f] = 1;
    out.push(f);
    for (let k = adj.offsets[f]; k < adj.offsets[f + 1]; k++) {
      const g = adj.nbrs[k];
      if (done[g] || exclude?.[g]) continue;
      if (thickness && (thickness[g] > tCap || thickness[g] < tFloor)) continue;
      const dot = fd.nx[f] * fd.nx[g] + fd.ny[f] * fd.ny[g] + fd.nz[f] * fd.nz[g];
      if (dot < crease) {
        const concave = (fd.cx[g] - fd.cx[f]) * fd.nx[f] + (fd.cy[g] - fd.cy[f]) * fd.ny[f] + (fd.cz[g] - fd.cz[f]) * fd.nz[f] > 0;
        if (concave) continue;
      }
      const nd = d + Math.hypot(fd.cx[g] - fd.cx[f], fd.cy[g] - fd.cy[f], fd.cz[g] - fd.cz[f]);
      if (nd > opts.maxDistance || nd >= dist[g]) continue;
      dist[g] = nd;
      heap.push(nd, g);
    }
  }
  // Fill slivers: faces with at least two selected neighbours and at least half of them selected.
  for (let pass = 0; pass < opts.fillPasses; pass++) {
    const add: number[] = [];
    for (const f of out)
      for (let k = adj.offsets[f]; k < adj.offsets[f + 1]; k++) {
        const g = adj.nbrs[k];
        if (done[g] || exclude?.[g]) continue;
        let c = 0, d = 0;
        for (let q = adj.offsets[g]; q < adj.offsets[g + 1]; q++) { d++; if (done[adj.nbrs[q]]) c++; }
        if (c >= 2 && 2 * c >= d) { done[g] = 1; add.push(g); }
      }
    if (!add.length) break;
    for (const g of add) out.push(g);
  }
  return Uint32Array.from(out);
}
