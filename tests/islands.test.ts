import { describe, it, expect } from 'vitest';
import { box, gridBox, soup } from './helpers';
import { computeFaceData, indexMesh } from '../src/core/mesh';
import { buildBVH, windingAlong } from '../src/core/bvh';
import { buildVertexGraph, vertexComponents } from '../src/core/adjacency';
import { prepare, evaluate, DEFAULT_SETTINGS, type Settings } from '../src/core/analysis';

type P3 = [number, number, number];

/** Islands at one orientation. */
const islands = (pos: Float32Array, tilt: number, az: number, settings: Partial<Settings> = {}) => {
  const fd = computeFaceData(pos), im = indexMesh(pos);
  const p = prepare({ fd, vertices: im.vertices, indices: im.indices }, { settings: { ...DEFAULT_SETTINGS, ...settings } });
  return evaluate(p, tilt, az).islands;
};

/** Drop a box's face, by its index in `box`'s quad order (−Z, +Z, −Y, +Y, −X, +X). */
const without = (quads: number[], face: number) => quads.filter((_, i) => Math.floor(i / 18) !== face);

/**
 * A 10 × 10 × 2 slab (z 8 to 10) with 1 × 1 posts hanging from its underside, as one connected
 * surface. Each post is [x, y, bottom z].
 */
function hangingPosts(posts: P3[]): Float32Array {
  const isPost = (i: number, j: number) => posts.some(([x, y]) => x === i && y === j);
  const underside = Array.from({ length: 100 }, (_, k) => [(k % 10) - 5, Math.floor(k / 10) - 5])
    .filter(([i, j]) => !isPost(i, j))
    .flatMap(([i, j]) => {
      const a = [i, j, 8], b = [i, j + 1, 8], c = [i + 1, j + 1, 8], d = [i + 1, j, 8];
      return [...a, ...b, ...c, ...a, ...c, ...d];
    });
  return soup(without(box([-5, -5, 8], [5, 5, 10]), 0), underside, ...posts.map(([x, y, z]) => without(box([x, y, z], [x + 1, y + 1, 8]), 1)));
}

/** Move the given vertices of a triangle soup (matched exactly). */
const displace = (pos: Float32Array, moves: [P3, P3][]) => {
  const out = new Float32Array(pos);
  for (let v = 0; v < out.length; v += 3)
    for (const [from, to] of moves) if (from.every((c, k) => out[v + k] === c)) out.set(to, v);
  return out;
};

/** A square tube (outer half-width o, inner i) from z0 to z1, closed at both ends by rings. */
function tube(o: number, i: number, z0: number, z1: number): number[] {
  const sq = (r: number) => [[-r, -r], [r, -r], [r, r], [-r, r]];
  const O = sq(o), I = sq(i);
  const at = ([x, y]: number[], z: number) => [x, y, z];
  const out: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    quad(at(O[k], z0), at(O[n], z0), at(O[n], z1), at(O[k], z1)); // outer wall
    quad(at(I[k], z1), at(I[n], z1), at(I[n], z0), at(I[k], z0)); // inner wall, facing the hole
    quad(at(O[k], z1), at(O[n], z1), at(I[n], z1), at(I[k], z1)); // top ring
    quad(at(O[k], z0), at(I[k], z0), at(I[n], z0), at(O[n], z0)); // bottom ring
  }
  return out;
}

describe('islands', () => {
  it('a post that reaches the bed holds the slab up: no island', () => {
    expect(islands(hangingPosts([[0, 0, 0]]), 0, 0)).toBe(0);
  });

  it('a shorter post hangs in mid-air: one island, even with a flat bottom', () => {
    expect(islands(hangingPosts([[0, 0, 0], [3, 3, 3]]), 0, 0)).toBe(1);
    expect(islands(hangingPosts([[0, 0, 0], [3, 3, 3], [-4, 2, 5]]), 0, 0)).toBe(2);
  });

  it('ignores minima within the bed exclusion', () => {
    expect(islands(hangingPosts([[0, 0, 0], [3, 3, 0.2]]), 0, 0)).toBe(0);
  });

  it('a tilted slab hangs its lowest corner in mid-air', () => {
    // Tilted 30° toward +X, the slab's −X edge is its lowest part, 3.5 mm out from the post.
    expect(islands(hangingPosts([[0, 0, 0]]), 30, 0)).toBe(1);
  });

  it('a dimple on top is a minimum, but not an island: it faces up', () => {
    const dimpled = displace(soup(gridBox([0, 0, 0], [10, 10, 10], 1)), [[[5, 5, 10], [5, 5, 9.5]]]);
    expect(islands(dimpled, 0, 0)).toBe(0);
  });

  it('texture under an island counts once, however its dimples nest', () => {
    // A floating block whose underside has a deeper bump and, beside it, a shallower one.
    const floating = soup(box([0, 0, 0], [4, 4, 10]), gridBox([10, 0, 5], [16, 6, 7], 1));
    expect(islands(floating, 0, 0)).toBe(1);
    const bumpy = displace(floating, [[[12, 3, 5], [12, 3, 4.8]], [[14, 3, 5], [14, 3, 4.9]]]);
    expect(islands(bumpy, 0, 0)).toBe(1);
  });

  it('a part sunk into another shell starts inside it: no island', () => {
    expect(islands(soup(box([0, 0, 0], [10, 10, 10]), box([3, 3, 4], [7, 7, 14])), 0, 0)).toBe(0);
    expect(islands(soup(box([0, 0, 0], [10, 10, 10]), box([12, 3, 4], [16, 7, 14])), 0, 0)).toBe(1);
  });

  describe('with the base cut off', () => {
    // A square tube (a foot with a hole in its sole) and a post, both standing on the cut at z = 2.
    const feet = soup(tube(3, 1, 2, 8), box([5, -1, 2], [7, 1, 8]));
    const cut = { baseMode: 'cut' as const, baseTop: 2 };

    it('both feet stand on the bed upright', () => {
      expect(islands(feet, 0, 0, cut)).toBe(0);
    });

    it('tilted, the higher foot hangs; the hole in the other is not an island', () => {
      expect(islands(feet, 30, 0, cut)).toBe(1); // the post hangs
      expect(islands(feet, 30, 180, cut)).toBe(1); // the tube hangs: its sole, once
    });
  });
});

describe('vertex graph', () => {
  it('lists each edge once and finds shells', () => {
    const im = indexMesh(soup(box([0, 0, 0], [1, 1, 1]), box([3, 0, 0], [4, 1, 1])));
    const g = buildVertexGraph(im.indices, im.vertices.length / 3);
    // A box triangulated into 12 triangles has 18 edges.
    expect(g.nbrs.length).toBe(2 * 2 * 18);
    expect(vertexComponents(g).count).toBe(2);
    const keepFirst = buildVertexGraph(im.indices, im.vertices.length / 3, (f) => f < 12);
    expect(vertexComponents(keepFirst).count).toBe(1);
  });
});

describe('winding along a ray', () => {
  const pos = soup(box([0, 0, 0], [10, 10, 10]));
  const fd = computeFaceData(pos);
  const bvh = buildBVH(pos);
  const wind = (o: P3) => windingAlong(bvh, ...o, 0.267, 0.534, 0.802, () => true, fd.nx, fd.ny, fd.nz);

  it('is 1 inside a closed surface and 0 outside', () => {
    expect(wind([5, 5, 5])).toBe(1);
    expect(wind([-5, -5, -5])).toBe(0);
    expect(wind([15, 5, 5])).toBe(0);
  });
});
