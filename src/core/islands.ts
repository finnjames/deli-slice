// Islands: places where a print starts in mid-air, such as a fingertip, a chin, the tip of a
// lowered sword, or the corner of a cloak. Each one needs a support of its own, even where the
// faces around it are steep enough that the support-area metrics never see it.
//
// An island is a local minimum of height on the surface: a vertex whose neighbours are all
// higher, with the solid above it (its normal points down), off the bed. Sculpted meshes have
// hundreds of such minima from surface texture, so a minimum counts only if it hangs at least
// ISLAND_DEPTH below the point where it joins lower material: its basin is flooded, lowest vertex
// first, until the flood either rises that far or reaches a vertex lower than the minimum. Past a
// saddle the flood runs downhill into the next basin, so a shallower dimple beside the minimum is
// absorbed and a deeper one ends it. This is the minimum's topological persistence, cut off at
// ISLAND_DEPTH.

import { dot, normalize, type FaceData, type Vec3 } from './mesh';
import { buildVertexGraph, edgeGraph, vertexComponents, type VertexGraph } from './adjacency';
import { buildBVH, windingAlong } from './bvh';

/** A minimum counts as an island only if it hangs at least this far (mm) below where it joins lower material. */
export const ISLAND_DEPTH = 0.3;

/** Island geometry for one mesh and base choice; independent of the up vector. */
export interface IslandGeometry {
  graph: VertexGraph;
  /** Unit vertex normals, 3 per vertex (0 for vertices not in the graph). */
  normals: Float32Array;
  /** Vertices that can be an island's lowest point for some up vector within the sweep's tilt. */
  candidates: Uint32Array;
  /**
   * For each candidate, a cone that holds every up vector for which it can be a minimum: unit
   * axis (3 per candidate) and the cosine of its half-angle. One dot product rules most out.
   */
  axis: Float32Array;
  cosReach: Float32Array;
  /** Vertices on the outline of the cut (none when the base is kept), and the cap each is on. */
  outline: Uint32Array;
  cap: Int32Array;
  caps: number;
}

interface Candidate {
  vertex: number;
  axis: Vec3;
  cosReach: number;
}

export interface IslandMesh {
  fd: FaceData;
  vertices: Float32Array;
  indices: Uint32Array;
  /** Faces that are printed: the figure, plus the base when it's kept. */
  printed: Uint8Array;
  /**
   * Faces cut away with the base. The cut is capped by a flat face pointing down (−Z), so it is
   * added to the normals of the vertices on the cut: a second foot hanging over the bed is an island.
   */
  cut: Uint8Array | null;
}

/** Up vectors sampled over the sweep's tilt cap, Fibonacci-spaced. */
function capDirections(maxTiltDeg: number, n: number): Vec3[] {
  const zMin = Math.cos((maxTiltDeg * Math.PI) / 180);
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: n }, (_, i): Vec3 => {
    const z = 1 - ((1 - zMin) * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    return [r * Math.cos(i * golden), r * Math.sin(i * golden), z];
  });
}

function vertexNormals(m: IslandMesh, nv: number): Float32Array {
  const { fd, indices, printed, cut } = m;
  const n = new Float32Array(nv * 3);
  for (let f = 0; f < fd.count; f++) {
    const a = fd.area[f];
    const [x, y, z] = printed[f] ? [fd.nx[f] * a, fd.ny[f] * a, fd.nz[f] * a] : cut?.[f] ? [0, 0, -a] : [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k] * 3;
      n[v] += x; n[v + 1] += y; n[v + 2] += z;
    }
  }
  for (let v = 0; v < nv * 3; v += 3) {
    const l = Math.hypot(n[v], n[v + 1], n[v + 2]);
    if (l > 0) { n[v] /= l; n[v + 1] /= l; n[v + 2] /= l; }
  }
  return n;
}

/**
 * Vertices that are a local minimum with a downward normal for at least one sampled up vector,
 * with a tolerance that covers the gaps between samples: if every edge rises along u, it rises
 * to within the chord between u and the nearest sample along that sample. Each candidate's cone
 * bounds the samples it passes for, widened by the same gap.
 */
function minimumCandidates(vertices: Float32Array, g: VertexGraph, normals: Float32Array, maxTiltDeg: number): Candidate[] {
  const samples = 256;
  const dirs = capDirections(maxTiltDeg + 1, samples);
  const capSolidAngle = 2 * Math.PI * (1 - Math.cos(((maxTiltDeg + 1) * Math.PI) / 180));
  const gap = 1.25 * Math.sqrt(capSolidAngle / samples); // above the covering radius of the samples
  const tol = 2 * Math.sin(gap / 2);
  const out: Candidate[] = [];
  const nv = g.offsets.length - 1;
  const edge = new Float64Array(3 * 64); // unit edge directions of one vertex
  for (let v = 0; v < nv; v++) {
    const s0 = g.offsets[v], deg = Math.min(64, g.offsets[v + 1] - s0);
    if (deg === 0) continue;
    const nx = normals[v * 3], ny = normals[v * 3 + 1], nz = normals[v * 3 + 2];
    for (let k = 0; k < deg; k++) {
      const w = g.nbrs[s0 + k] * 3;
      const ex = vertices[w] - vertices[v * 3], ey = vertices[w + 1] - vertices[v * 3 + 1], ez = vertices[w + 2] - vertices[v * 3 + 2];
      const l = Math.hypot(ex, ey, ez) || 1;
      edge[k * 3] = ex / l; edge[k * 3 + 1] = ey / l; edge[k * 3 + 2] = ez / l;
    }
    const rises = ([dx, dy, dz]: Vec3) => {
      if (nx * dx + ny * dy + nz * dz >= tol) return false;
      for (let k = 0; k < deg * 3; k += 3) if (edge[k] * dx + edge[k + 1] * dy + edge[k + 2] * dz <= -tol) return false;
      return true;
    };
    const hits = dirs.filter(rises);
    if (!hits.length) continue;
    const axis = normalize(hits.reduce<Vec3>((s, d) => [s[0] + d[0], s[1] + d[1], s[2] + d[2]], [0, 0, 0]));
    const spread = Math.max(...hits.map((d) => Math.acos(Math.min(1, dot(axis, d)))));
    out.push({ vertex: v, axis, cosReach: Math.cos(Math.min(Math.PI, spread + gap)) });
  }
  return out;
}

/**
 * Candidates inside another shell are never islands: a separate part's lowest point is often
 * sunk into the body it belongs to. Only meshes with more than one shell need the ray tests.
 */
function outsideOtherShells(m: IslandMesh, g: VertexGraph, candidates: Candidate[]): Candidate[] {
  const shells = vertexComponents(g);
  if (shells.count <= 1 || candidates.length === 0) return candidates;
  const { fd, vertices, indices, printed } = m;
  const soup = new Float32Array(fd.count * 9);
  indices.forEach((v, i) => soup.set(vertices.subarray(v * 3, v * 3 + 3), i * 3));
  const bvh = buildBVH(soup);
  const faceShell = (f: number) => shells.id[indices[f * 3]];
  // An oblique direction, so the ray rarely runs along an edge.
  const [dx, dy, dz] = [0.267, 0.534, 0.802];
  return candidates.filter(({ vertex: v }) => {
    const own = shells.id[v];
    return windingAlong(bvh, vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2], dx, dy, dz,
      (f) => printed[f] === 1 && faceShell(f) !== own, fd.nx, fd.ny, fd.nz) <= 0;
  });
}

/**
 * Where the base is cut off, the figure stands on flat caps: one per foot, say. A cap is solid, so
 * every vertex on its outline joins the cap's lowest point through it. The outline is the edges
 * between printed and cut faces, in loops; a loop inside an odd number of others (seen from
 * above) is a hole, in the cap of the loop just outside it. Each cap counts as connected, which
 * misses an island only where one cap is so curved that part of it hangs (a horseshoe).
 */
function cutCaps(m: IslandMesh, g: VertexGraph): { cap: Int32Array; caps: number } {
  const nv = m.vertices.length / 3;
  const { indices, vertices: V, cut } = m;
  if (!cut) return { cap: new Int32Array(nv).fill(-1), caps: 0 };
  const printedEdge = (a: number, b: number) => g.nbrs.subarray(g.offsets[a], g.offsets[a + 1]).includes(b);
  const keyed = new Map<number, [number, number]>();
  cut.forEach((c, f) => {
    if (!c) return;
    for (let k = 0; k < 3; k++) {
      const a = indices[f * 3 + k], b = indices[f * 3 + ((k + 1) % 3)];
      if (printedEdge(a, b)) keyed.set(Math.min(a, b) * nv + Math.max(a, b), [a, b]);
    }
  });
  const edges = [...keyed.values()];
  const loops = vertexComponents(edgeGraph(edges, nv));
  const loopEdges = Array.from({ length: loops.count }, (): [number, number][] => []);
  edges.forEach((e) => loopEdges[loops.id[e[0]]].push(e));
  /** Whether a ray from vertex v toward +X crosses loop l an odd number of times. */
  const inside = (v: number, l: number) => {
    const px = V[v * 3], py = V[v * 3 + 1];
    return loopEdges[l].reduce((odd, [a, b]) => {
      const xa = V[a * 3], ya = V[a * 3 + 1], xb = V[b * 3], yb = V[b * 3 + 1];
      return (ya > py) !== (yb > py) && px < xa + ((py - ya) * (xb - xa)) / (yb - ya) ? !odd : odd;
    }, false);
  };
  const containers = loopEdges.map((es, l) => loopEdges.map((_, o) => o).filter((o) => o !== l && inside(es[0][0], o)));
  const depth = containers.map((c) => c.length);
  const capOf = depth.map((d, l) => (d % 2 === 0 ? l : containers[l].find((o) => depth[o] === d - 1) ?? l));
  return { cap: Int32Array.from(loops.id, (l) => (l < 0 ? -1 : capOf[l])), caps: loops.count };
}

export function buildIslandGeometry(m: IslandMesh, maxTiltDeg: number): IslandGeometry {
  const nv = m.vertices.length / 3;
  const graph = buildVertexGraph(m.indices, nv, (f) => m.printed[f] === 1);
  const normals = vertexNormals(m, nv);
  const candidates = outsideOtherShells(m, graph, minimumCandidates(m.vertices, graph, normals, maxTiltDeg));
  const { cap, caps } = cutCaps(m, graph);
  return {
    graph,
    normals,
    candidates: Uint32Array.from(candidates, (c) => c.vertex),
    axis: Float32Array.from(candidates.flatMap((c) => c.axis)),
    cosReach: Float32Array.from(candidates, (c) => c.cosReach),
    outline: Uint32Array.from({ length: nv }, (_, v) => v).filter((v) => cap[v] >= 0),
    cap,
    caps,
  };
}

/** Per-vertex weight: the area-weighted mean of its printed faces' weights. */
export function vertexWeights(m: IslandMesh, faceWeight: Float32Array | null): Float32Array {
  const nv = m.vertices.length / 3;
  const sum = new Float32Array(nv), area = new Float32Array(nv);
  for (let f = 0; f < m.fd.count; f++) {
    if (!m.printed[f]) continue;
    const a = m.fd.area[f], w = faceWeight ? faceWeight[f] : 1;
    for (let k = 0; k < 3; k++) { const v = m.indices[f * 3 + k]; sum[v] += a * w; area[v] += a; }
  }
  return sum.map((s, v) => (area[v] > 0 ? s / area[v] : 1));
}

export interface IslandSummary {
  count: number;
  /** Σ vertex weight over the islands. */
  weighted: number;
}

/**
 * A function that finds the islands for one up vector, given every graph vertex's height along
 * it and the height (lowest point + bed exclusion) at or below which nothing counts. It owns its
 * scratch buffers, so each finder serves one sweep at a time.
 *
 * Equal heights are common (a flat underside at tilt 0), so vertices are ordered by height and
 * then by index: a flat-bottomed island has exactly one lowest vertex.
 */
export function islandFinder(geo: IslandGeometry, weight: Float32Array, depth = ISLAND_DEPTH): (h: Float32Array, floor: number, u: Vec3) => IslandSummary {
  const { offsets, nbrs } = geo.graph;
  const nv = offsets.length - 1;
  const mark = new Uint32Array(nv);
  const heap = new Uint32Array(nv);
  const { outline, cap } = geo;
  const capLow = new Int32Array(geo.caps); // each cap's lowest vertex, for the current up vector
  let gen = 0;
  /** a is lower than b: by height, then by index. */
  const below = (h: Float32Array, a: number, b: number) => h[a] < h[b] || (h[a] === h[b] && a < b);

  /** How far the basin of minimum v0 rises before it drains into lower material, capped at `depth`. */
  const persistence = (h: Float32Array, v0: number): number => {
    gen++;
    let size = 0;
    const push = (v: number) => {
      mark[v] = gen;
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!below(h, v, heap[p])) break;
        heap[i] = heap[p];
        i = p;
      }
      heap[i] = v;
    };
    const pop = () => {
      const top = heap[0], last = heap[--size];
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= size) break;
        const c = l + 1 < size && below(h, heap[l + 1], heap[l]) ? l + 1 : l;
        if (!below(h, heap[c], last)) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
      return top;
    };
    push(v0);
    const h0 = h[v0];
    let level = h0; // the highest vertex flooded so far: past a saddle, the flood runs downhill
    while (size) {
      const v = pop();
      if (below(h, v, v0) || (cap[v] >= 0 && below(h, capLow[cap[v]], v0))) return level - h0; // joined lower material
      if (h[v] > level) level = h[v];
      if (level - h0 >= depth) return depth;
      for (let k = offsets[v]; k < offsets[v + 1]; k++) if (mark[nbrs[k]] !== gen) push(nbrs[k]);
    }
    return depth; // the whole shell rises from here: a floating part
  };

  const { normals, candidates, axis, cosReach } = geo;
  return (h, floor, [ux, uy, uz]) => {
    capLow.fill(-1);
    outline.forEach((v) => { const c = cap[v]; if (capLow[c] < 0 || below(h, v, capLow[c])) capLow[c] = v; });
    let count = 0, weighted = 0;
    for (let c = 0; c < candidates.length; c++) {
      if (axis[c * 3] * ux + axis[c * 3 + 1] * uy + axis[c * 3 + 2] * uz < cosReach[c]) continue;
      const v = candidates[c], hv = h[v];
      if (hv <= floor || normals[v * 3] * ux + normals[v * 3 + 1] * uy + normals[v * 3 + 2] * uz >= 0) continue;
      let lowest = true;
      for (let k = offsets[v], end = offsets[v + 1]; k < end && lowest; k++) lowest = below(h, v, nbrs[k]);
      if (!lowest || persistence(h, v) < depth) continue;
      count++;
      weighted += weight[v];
    }
    return { count, weighted };
  };
}
