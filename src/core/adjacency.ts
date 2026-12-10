// Face adjacency through shared edges, in CSR form.

export interface Adjacency {
  /** Neighbors of face f are nbrs[offsets[f] .. offsets[f+1]). */
  offsets: Uint32Array;
  nbrs: Uint32Array;
  /** Shared-edge length for each entry in nbrs. */
  edgeLen: Float32Array;
}

/**
 * Faces are adjacent when they share an edge (both vertex indices). Edges used by more
 * than two faces (non-manifold) connect all of them.
 */
export function buildAdjacency(vertices: Float32Array, indices: Uint32Array): Adjacency {
  const nf = indices.length / 3;
  const nv = vertices.length / 3;
  // Bucket each edge under its smaller vertex.
  const cnt = new Uint32Array(nv + 1);
  for (let f = 0; f < nf; f++)
    for (let k = 0; k < 3; k++) {
      const a = indices[f * 3 + k], b = indices[f * 3 + ((k + 1) % 3)];
      cnt[Math.min(a, b) + 1]++;
    }
  for (let i = 0; i < nv; i++) cnt[i + 1] += cnt[i];
  const fill = cnt.slice(0, nv);
  const other = new Uint32Array(nf * 3);
  const face = new Uint32Array(nf * 3);
  for (let f = 0; f < nf; f++)
    for (let k = 0; k < 3; k++) {
      const a = indices[f * 3 + k], b = indices[f * 3 + ((k + 1) % 3)];
      const lo = Math.min(a, b);
      const s = fill[lo]++;
      other[s] = Math.max(a, b);
      face[s] = f;
    }
  // Within each bucket, faces with the same other vertex share the edge.
  const deg = new Uint32Array(nf + 1);
  const pairsA: number[] = [];
  const pairsB: number[] = [];
  const pairsL: number[] = [];
  for (let v = 0; v < nv; v++) {
    const s0 = cnt[v], s1 = cnt[v + 1];
    for (let i = s0; i < s1; i++)
      for (let j = i + 1; j < s1; j++) {
        if (other[i] !== other[j] || face[i] === face[j]) continue;
        const w = other[i];
        const len = Math.hypot(vertices[v * 3] - vertices[w * 3], vertices[v * 3 + 1] - vertices[w * 3 + 1], vertices[v * 3 + 2] - vertices[w * 3 + 2]);
        pairsA.push(face[i]);
        pairsB.push(face[j]);
        pairsL.push(len);
        deg[face[i] + 1]++;
        deg[face[j] + 1]++;
      }
  }
  for (let f = 0; f < nf; f++) deg[f + 1] += deg[f];
  const offsets = deg.slice();
  const pos = deg.slice(0, nf);
  const nbrs = new Uint32Array(offsets[nf]);
  const edgeLen = new Float32Array(offsets[nf]);
  for (let p = 0; p < pairsA.length; p++) {
    const a = pairsA[p], b = pairsB[p];
    nbrs[pos[a]] = b; edgeLen[pos[a]++] = pairsL[p];
    nbrs[pos[b]] = a; edgeLen[pos[b]++] = pairsL[p];
  }
  return { offsets, nbrs, edgeLen };
}

/** Vertex graph through shared edges, in CSR form: the neighbours of v are nbrs[offsets[v] .. offsets[v+1]). */
export interface VertexGraph {
  offsets: Uint32Array;
  nbrs: Uint32Array;
}

/** Vertices joined by an edge of a face with `keep(f)`, each edge once in each direction. */
export function buildVertexGraph(indices: Uint32Array, vertexCount: number, keep: (f: number) => boolean = () => true): VertexGraph {
  const nf = indices.length / 3;
  // Each undirected edge once, keyed lo·n + hi, then sorted so duplicates sit together.
  const keys: number[] = [];
  for (let f = 0; f < nf; f++) {
    if (!keep(f)) continue;
    for (let k = 0; k < 3; k++) {
      const a = indices[f * 3 + k], b = indices[f * 3 + ((k + 1) % 3)];
      keys.push(a < b ? a * vertexCount + b : b * vertexCount + a);
    }
  }
  return graphFromKeys(keys, vertexCount);
}

/** Graph of the given undirected edges (duplicates allowed). */
export const edgeGraph = (edges: [number, number][], vertexCount: number): VertexGraph =>
  graphFromKeys(edges.map(([a, b]) => (a < b ? a * vertexCount + b : b * vertexCount + a)), vertexCount);

/** Graph from undirected edge keys lo·n + hi. */
function graphFromKeys(keys: number[], vertexCount: number): VertexGraph {
  const sorted = Float64Array.from(keys).sort();
  const edges = sorted.filter((k, i) => i === 0 || k !== sorted[i - 1]);
  const ends = (k: number): [number, number] => { const a = Math.floor(k / vertexCount); return [a, k - a * vertexCount]; };
  const offsets = new Uint32Array(vertexCount + 1);
  for (const k of edges) { const [a, b] = ends(k); offsets[a + 1]++; offsets[b + 1]++; }
  for (let v = 0; v < vertexCount; v++) offsets[v + 1] += offsets[v];
  const fill = offsets.slice(0, vertexCount);
  const nbrs = new Uint32Array(offsets[vertexCount]);
  for (const k of edges) { const [a, b] = ends(k); nbrs[fill[a]++] = b; nbrs[fill[b]++] = a; }
  return { offsets, nbrs };
}

/** Connected component of each vertex (-1 for vertices with no edges) and the number of components. */
export function vertexComponents(g: VertexGraph): { id: Int32Array; count: number } {
  const n = g.offsets.length - 1;
  const id = new Int32Array(n).fill(-1);
  const stack = new Uint32Array(n);
  let count = 0;
  for (let s = 0; s < n; s++) {
    if (id[s] >= 0 || g.offsets[s + 1] === g.offsets[s]) continue;
    let top = 0;
    stack[top++] = s;
    id[s] = count;
    while (top) {
      const v = stack[--top];
      for (let k = g.offsets[v]; k < g.offsets[v + 1]; k++) {
        const w = g.nbrs[k];
        if (id[w] < 0) { id[w] = count; stack[top++] = w; }
      }
    }
    count++;
  }
  return { id, count };
}
