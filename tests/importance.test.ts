import { describe, it, expect } from 'vitest';
import { gridBox, soup } from './helpers';
import { computeFaceData, indexMesh } from '../src/core/mesh';
import { buildBVH } from '../src/core/bvh';
import { buildAdjacency } from '../src/core/adjacency';
import { computeThickness, smoothThickness } from '../src/core/thickness';
import { detectThinParts } from '../src/core/parts';
import { curvature, computeImportance } from '../src/core/importance';
import { prepare, evaluate, DEFAULT_SETTINGS, type MeshData } from '../src/core/analysis';
import { rank, scores, DEFAULT_WEIGHTS, THIN_PRICE, type Weights } from '../src/core/score';

// A 10 mm cube and, separately, a 30 × 4 × 0.8 mm plate (a stand-in for a blade).
const pos = soup(gridBox([0, 0, 0], [10, 10, 10], 1), gridBox([20, 0, 0], [50, 4, 0.8], 0.5));
const fd = computeFaceData(pos);
const im = indexMesh(pos);
const adj = buildAdjacency(im.vertices, im.indices);
const thick = smoothThickness(computeThickness(fd, buildBVH(pos)), fd, adj, 1);
const parts = detectThinParts(fd, adj, thick, null);
const imp = computeImportance(fd, adj, thick, parts, null);

describe('curvature', () => {
  it('is zero inside flat faces and high along edges', () => {
    const k = curvature(fd, adj, 0);
    let flat = 0, edge = 0;
    for (let i = 0; i < fd.count; i++) {
      if (fd.cx[i] > 15) continue; // cube only
      const inside = fd.cx[i] > 2 && fd.cx[i] < 8 && fd.cy[i] > 2 && fd.cy[i] < 8;
      if (fd.nz[i] > 0.99 && inside) flat = Math.max(flat, k[i]);
      if (fd.nz[i] > 0.99 && fd.cx[i] > 9.5) edge = Math.max(edge, k[i]);
    }
    expect(flat).toBeLessThan(1e-6);
    expect(edge).toBeGreaterThan(0.5);
  });
});

describe('importance', () => {
  it('weights thin faces above thick ones', () => {
    let plateTop = 0, cubeTop = 0;
    for (let i = 0; i < fd.count; i++) {
      if (fd.nz[i] < 0.99) continue;
      const centre = fd.cx[i] > 25 && fd.cx[i] < 45 && fd.cy[i] > 1 && fd.cy[i] < 3;
      if (centre && fd.cz[i] > 0.7) plateTop = Math.max(plateTop, imp.thin[i]);
      if (fd.cx[i] > 3 && fd.cx[i] < 7 && fd.cy[i] > 3 && fd.cy[i] < 7 && fd.cz[i] > 9.9) cubeTop = Math.max(cubeTop, imp.thin[i]);
    }
    expect(plateTop).toBeGreaterThan(0.9);
    expect(cubeTop).toBe(0);
  });

  it('counts faces that point down at half weight: they are rarely seen', () => {
    const cube = (pick: (i: number) => boolean) => Array.from({ length: fd.count }, (_, i) => i).filter((i) => fd.cx[i] < 15 && pick(i));
    const interior = (i: number) => fd.cx[i] > 3 && fd.cx[i] < 7 && fd.cy[i] > 3 && fd.cy[i] < 7;
    for (const i of cube((i) => interior(i) && fd.nz[i] > 0.99)) expect(imp.weight[i]).toBeCloseTo(1, 6);
    for (const i of cube((i) => interior(i) && fd.nz[i] < -0.99)) expect(imp.weight[i]).toBeCloseTo(0.5, 6);
    for (const i of cube((i) => Math.abs(fd.nz[i]) < 0.01)) expect(imp.view[i]).toBe(1);
    for (let i = 0; i < fd.count; i++) expect(imp.weight[i]).toBeGreaterThanOrEqual(0.5 - 1e-6);
  });

  it('tracks the elongated plate as a thin part along X', () => {
    expect(imp.parts.length).toBeGreaterThan(0);
    expect(Math.abs(imp.parts[0].long[0])).toBeGreaterThan(0.99);
    expect(imp.parts.reduce((s, p) => s + p.share, 0)).toBeCloseTo(1, 6);
    // Its importance-weighted area: the plate is thin all over, so above its plain area.
    const plain = imp.parts[0].faces.reduce((s, f) => s + fd.area[f], 0);
    expect(imp.parts[0].area).toBeGreaterThan(plain);
  });
});

describe('auto metrics', () => {
  const plateOnly = soup(gridBox([0, 0, 0], [30, 4, 0.8], 1));
  const f2 = computeFaceData(plateOnly);
  const i2 = indexMesh(plateOnly);
  const twice = new Float32Array(f2.count).fill(2);
  const auto = { weight: twice, parts: [{ long: [1, 0, 0] as [number, number, number], area: 50 }] };
  const mesh: MeshData = { fd: f2, vertices: i2.vertices, indices: i2.indices };
  const p = prepare(mesh, { settings: DEFAULT_SETTINGS, auto });

  it('weighted areas are importance × area', () => {
    const r = evaluate(p, 20, 90);
    expect(r.auto!.support).toBeCloseTo(2 * r.support, 6);
    expect(r.auto!.rough).toBeCloseTo(2 * r.rough, 6);
  });

  it('thinFlat is cos² of the part elevation', () => {
    expect(evaluate(p, 0, 0).auto!.thinFlat).toBeCloseTo(1, 6);
    expect(evaluate(p, 60, 0).auto!.thinFlat).toBeCloseTo(0.25, 6);
    expect(evaluate(p, 60, 0).auto!.partElev[0]).toBeCloseTo(60, 6);
    expect(evaluate(p, 60, 0).auto!.thin).toBeCloseTo(50 * 0.25, 6); // its area × cos²
    // Tilting about the part's own axis leaves it flat.
    expect(evaluate(p, 60, 90).auto!.thinFlat).toBeCloseTo(1, 6);
  });

  it('auto ranking prefers standing the thin part up when other metrics tie', () => {
    const w: Weights = { ...DEFAULT_WEIGHTS, terms: { support: 0, islands: 0, rough: 0, stair: 0, thin: 1, footprint: 0, height: 0 } };
    const rows = [evaluate(p, 0, 0), evaluate(p, 30, 0), evaluate(p, 60, 0)];
    expect(rank(rows, w)[0].tilt).toBe(60);
    const s = scores(rows, w);
    expect(s[0]).toBeGreaterThan(s[1]);
    expect(s[1]).toBeGreaterThan(s[2]);
    expect(s[0]).toBeCloseTo((100 * THIN_PRICE * 50) / rows[0].auto!.surface, 6);
  });

  it('without importance, auto mode falls back to support area', () => {
    const plain = prepare(mesh, { settings: DEFAULT_SETTINGS });
    const rows = [evaluate(plain, 0, 0), evaluate(plain, 30, 0)];
    expect(rows[0].auto).toBeNull();
    expect(scores(rows, DEFAULT_WEIGHTS)).toEqual(rows.map((r) => r.support));
  });
});
