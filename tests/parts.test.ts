import { describe, it, expect } from 'vitest';
import { gridBox, slabWithPost, soup } from './helpers';
import { computeFaceData, indexMesh, signedVolume } from '../src/core/mesh';
import { buildBVH, raycast } from '../src/core/bvh';
import { buildAdjacency } from '../src/core/adjacency';
import { computeThickness, smoothThickness } from '../src/core/thickness';
import { detectThinParts, segmentByThickness, growSelection, DEFAULT_THIN, DEFAULT_GROW } from '../src/core/parts';

function prep(pos: Float32Array) {
  const fd = computeFaceData(pos);
  const im = indexMesh(pos);
  const adj = buildAdjacency(im.vertices, im.indices);
  const bvh = buildBVH(pos);
  return { fd, im, adj, bvh };
}

describe('BVH ray casting', () => {
  it('finds the nearest hit and misses correctly', () => {
    const pos = soup(gridBox([0, 0, 0], [10, 10, 10], 2.5));
    const { bvh } = prep(pos);
    const hit = { t: 0, tri: -1 };
    raycast(bvh, 5, 5, -5, 0, 0, 1, 0, 1000, hit);
    expect(hit.t).toBeCloseTo(5, 5);
    raycast(bvh, 5, 5, 5, 0, 0, 1, 0, 1000, hit); // from inside, up
    expect(hit.t).toBeCloseTo(5, 5);
    raycast(bvh, 20, 5, 5, 0, 0, 1, 0, 1000, hit);
    expect(hit.t).toBe(Infinity);
  });
});

describe('adjacency', () => {
  it('a closed box: every face has exactly 3 neighbours', () => {
    const { adj, fd } = prep(soup(gridBox([0, 0, 0], [4, 4, 4], 1)));
    for (let f = 0; f < fd.count; f++) expect(adj.offsets[f + 1] - adj.offsets[f]).toBe(3);
  });
});

describe('thickness', () => {
  it('measures a plate as its thickness on the big faces', () => {
    const pos = soup(gridBox([0, 0, 0], [20, 10, 1], 1));
    const { fd, bvh, adj } = prep(pos);
    const t = smoothThickness(computeThickness(fd, bvh), fd, adj, 0);
    for (let i = 0; i < fd.count; i++) {
      if (Math.abs(fd.nz[i]) > 0.99 && fd.cx[i] > 3 && fd.cx[i] < 17 && fd.cy[i] > 3 && fd.cy[i] < 7) {
        expect(t[i]).toBeGreaterThan(0.95);
        expect(t[i]).toBeLessThan(1.25); // cone rays at 30° read up to 1/cos30 ≈ 1.15
      }
    }
  });

  it('measures post walls across the post', () => {
    const pos = soup(slabWithPost());
    expect(signedVolume(pos)).toBeCloseTo(10 * 10 * 2 + 2 * 2 * 4, 4);
    const { fd, bvh } = prep(pos);
    const t = computeThickness(fd, bvh);
    for (let i = 0; i < fd.count; i++)
      if (fd.cz[i] > 2.5 && fd.cz[i] < 5.5 && Math.abs(fd.nz[i]) < 0.01) expect(t[i]).toBeLessThan(2.4);
  });
});

describe('thin-part detection', () => {
  const pos = soup(gridBox([0, 0, 0], [10, 10, 10], 1), gridBox([20, 0, 0], [50, 4, 0.8], 0.5));
  const { fd, bvh, adj } = prep(pos);
  const t = smoothThickness(computeThickness(fd, bvh), fd, adj, 1);
  const parts = detectThinParts(fd, adj, t, null, DEFAULT_THIN);

  it('finds the plate and not the cube', () => {
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) for (const f of p.faces) expect(fd.cx[f]).toBeGreaterThan(15);
  });

  it('reports it as elongated along X', () => {
    const p = parts[0];
    expect(p.elongated).toBe(true);
    expect(Math.abs(p.long[0])).toBeGreaterThan(0.99);
    expect(p.extents[0]).toBeGreaterThan(28);
    expect(p.thickness).toBeLessThan(1.2);
  });
});

describe('segmentation', () => {
  it('never puts two separate shells in one segment', () => {
    const pos = soup(gridBox([0, 0, 0], [10, 10, 10], 1), gridBox([20, 0, 0], [50, 4, 0.8], 0.5));
    const { fd, bvh, adj } = prep(pos);
    const t = smoothThickness(computeThickness(fd, bvh), fd, adj, 1);
    const seg = segmentByThickness(fd, adj, t);
    const cube = new Set<number>(), plate = new Set<number>();
    for (let i = 0; i < fd.count; i++) (fd.cx[i] < 15 ? cube : plate).add(seg.label[i]);
    for (const id of cube) expect(plate.has(id)).toBe(false);
    expect(seg.segments.reduce((s, x) => s + x.faces, 0)).toBe(fd.count);
  });
});

describe('grow selection', () => {
  const pos = soup(slabWithPost());
  const { fd, adj } = prep(pos);
  const postTop = Array.from({ length: fd.count }, (_, i) => i).find((i) => fd.cz[i] > 5.9)!;
  const bottom = Array.from({ length: fd.count }, (_, i) => i).find((i) => fd.cz[i] < 0.1)!;

  it('stops at the concave crease ring around the post', () => {
    const g = growSelection(fd, adj, null, postTop, null, DEFAULT_GROW);
    expect(g.length).toBe(10); // post: 4 walls + top, 2 triangles each
    for (const f of g) expect(fd.cz[f]).toBeGreaterThan(2);
  });

  it('from the slab, covers the slab but not the post', () => {
    const g = growSelection(fd, adj, null, bottom, null, DEFAULT_GROW);
    expect(g.length).toBe(2 + 8 + 8);
  });

  it('crosses the crease when the threshold allows it, and respects distance limits', () => {
    expect(growSelection(fd, adj, null, postTop, null, { ...DEFAULT_GROW, creaseDeg: 95 }).length).toBe(fd.count);
    expect(growSelection(fd, adj, null, postTop, null, { ...DEFAULT_GROW, maxDistance: 0.1 }).length).toBe(1);
  });

  it('thick seeds get a two-sided thickness band; thin seeds may enter thinner faces', () => {
    const box = soup(gridBox([0, 0, 0], [10, 10, 10], 1));
    const b = prep(box);
    // Fake thickness: x < 5 is "thin" (1 mm), x ≥ 5 is "thick" (3 mm).
    const t = new Float32Array(b.fd.count);
    for (let i = 0; i < b.fd.count; i++) t[i] = b.fd.cx[i] < 5 ? 1 : 3;
    const thick = Array.from({ length: b.fd.count }, (_, i) => i).find((i) => b.fd.cx[i] > 8 && b.fd.cz[i] > 9.9)!;
    const thin = Array.from({ length: b.fd.count }, (_, i) => i).find((i) => b.fd.cx[i] < 2 && b.fd.cz[i] > 9.9)!;
    const opts = { ...DEFAULT_GROW, fillPasses: 0 };
    for (const f of growSelection(b.fd, b.adj, t, thick, null, opts)) expect(t[f]).toBe(3);
    for (const f of growSelection(b.fd, b.adj, t, thin, null, opts)) expect(t[f]).toBe(1);
    // With a high thin-seed cutoff, the 3 mm seed counts as thin and may enter 1 mm faces.
    expect(growSelection(b.fd, b.adj, t, thick, null, { ...opts, thinSeedBelow: 10 }).length).toBe(b.fd.count);
  });
});
