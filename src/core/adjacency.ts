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
