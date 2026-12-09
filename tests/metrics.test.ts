import { describe, it, expect } from 'vitest';
import { box, soup } from './helpers';
import { computeFaceData, indexMesh, signedVolume, bbox } from '../src/core/mesh';
import { prepare, evaluate, DEFAULT_SETTINGS, classifyFaces, paretoFront, rank, DEFAULT_WEIGHTS, sweep, type Settings } from '../src/core/analysis';
import { detectBase, bedContact } from '../src/core/base';
import { featureAxes, selectBox } from '../src/core/features';
import { upVector } from '../src/core/orient';

function setup(pos: Float32Array, settings: Partial<Settings> = {}, bits?: Uint8Array) {
  const fd = computeFaceData(pos);
  const im = indexMesh(pos);
  const fb = bits ?? new Uint8Array(fd.count);
  const s = { ...DEFAULT_SETTINGS, ...settings };
  return { fd, im, fb, s, p: prepare(fd, im.vertices, im.indices, fb, [], s) };
}

describe('cube', () => {
  const cube = soup(box([0, 0, 0], [10, 10, 10]));

  it('has outward winding', () => {
    expect(signedVolume(cube)).toBeCloseTo(1000, 3);
  });

  it('upright: no overhang', () => {
    const { p } = setup(cube);
    const r = evaluate(p, 0, 0);
    expect(r.support).toBe(0);
    expect(r.rough).toBe(0);
    expect(r.height).toBeCloseTo(10, 5);
  });

  it('tipped 45° onto an edge: bottom and −X faces sit exactly at 45°', () => {
    // u = (sin45, 0, cos45). Faces −Z and −X both have theta = 45°.
    const a = evaluate(setup(cube, { supportDeg: 20, roughDeg: 50 }).p, 45, 0);
    expect(a.support).toBe(0);
    expect(a.rough).toBeCloseTo(200, 3);
    const b = evaluate(setup(cube, { supportDeg: 50, roughDeg: 60 }).p, 45, 0);
    expect(b.support).toBeCloseTo(200, 3);
    const c = evaluate(setup(cube, { supportDeg: 20, roughDeg: 40 }).p, 45, 0);
    expect(c.rough).toBe(0);
    expect(a.height).toBeCloseTo(10 * Math.SQRT2, 4);
  });

  it('tilted 30°: only the bottom face (theta 30°) is a rough overhang', () => {
    const r = evaluate(setup(cube).p, 30, 0);
    expect(r.support).toBe(0);
    expect(r.rough).toBeCloseTo(100, 3);
    const s = evaluate(setup(cube, { supportDeg: 35 }).p, 30, 0);
    expect(s.support).toBeCloseTo(100, 3);
  });

  it('azimuth picks which side faces down', () => {
    // u leans toward −Y (az 270), so the faces with n·u < 0 are −Z and +Y.
    const { fd, im, s } = setup(cube, { roughDeg: 50 });
    const cls = classifyFaces(fd, im.vertices, im.indices, s, upVector(45, 270));
    const flagged = new Set<string>();
    for (let i = 0; i < fd.count; i++) if (cls[i]) flagged.add(`${fd.nx[i].toFixed(0)},${fd.ny[i].toFixed(0)},${fd.nz[i].toFixed(0)}`);
    expect([...flagged].sort()).toEqual(['0,0,-1', '0,1,0']);
  });
});

describe('horizontal plate', () => {
  const plate = soup(box([0, 0, 0], [40, 10, 1]));

  it('upright: bottom face is on the bed, no overhang', () => {
    expect(evaluate(setup(plate).p, 0, 0).support).toBe(0);
  });

  it('tilted 10°: the whole underside needs support', () => {
    const r = evaluate(setup(plate).p, 10, 0);
    expect(r.support).toBeCloseTo(400, 2);
    expect(r.rough).toBeCloseTo(400, 2);
  });

  it('faces within 0.3 mm of the lowest point are ignored', () => {
    // At 0.5° the underside centroid is 20·sin(0.5°) ≈ 0.17 mm above the lowest edge.
    expect(evaluate(setup(plate).p, 0.5, 0).support).toBe(0);
  });

  it('principal axes and feature metrics', () => {
    const fd = computeFaceData(plate);
    const im = indexMesh(plate);
    const bits = new Uint8Array(fd.count).fill(1);
    const ax = featureAxes('plate', im.vertices, im.indices, bits, 0)!;
    expect(Math.abs(ax.long[0])).toBeCloseTo(1, 6);
    expect(Math.abs(ax.thick[2])).toBeCloseTo(1, 6);
    expect(ax.extents[0]).toBeCloseTo(40, 4);
    expect(ax.extents[1]).toBeCloseTo(10, 4);
    expect(ax.extents[2]).toBeCloseTo(1, 4);
    const p = prepare(fd, im.vertices, im.indices, bits, [ax], DEFAULT_SETTINGS);
    const up = evaluate(p, 0, 0);
    expect(up.features[0].longElev).toBeCloseTo(0, 4);
    expect(up.features[0].thickTilt).toBeCloseTo(90, 4);
    const t = evaluate(p, 30, 0);
    expect(t.features[0].longElev).toBeCloseTo(30, 4);
    expect(t.features[0].support).toBeCloseTo(t.support, 6);
  });
});

describe('base handling', () => {
  // 20×20×2 slab with a 4×4×10 tower standing on it.
  const model = soup(box([-10, -10, 0], [10, 10, 2]), box([-2, -2, 2], [2, 2, 12]));

  it('detects the base top', () => {
    const fd = computeFaceData(model);
    const bb = bbox(model);
    const d = detectBase(fd, bb.min[2], bb.max[2]);
    expect(d.top).toBeCloseTo(2, 6);
  });

  it('cut mode ignores base faces; keep mode counts them', () => {
    const cut = evaluate(setup(model, { baseTop: 2, baseMode: 'cut' }).p, 30, 0);
    const keep = evaluate(setup(model, { baseTop: 2, baseMode: 'keep' }).p, 30, 0);
    // Cut: only the tower, whose bottom face is base-coincident (z = 2, centroid ≤ top) → excluded.
    expect(cut.rough).toBe(0);
    // Keep: slab underside (400 mm², theta 30°) is a rough overhang.
    expect(keep.rough).toBeCloseTo(400 + 16, 2);
    expect(cut.height).toBeLessThan(keep.height);
  });

  it('bed contact: flat upright, edge when tilted', () => {
    const fd = computeFaceData(model);
    const im = indexMesh(model);
    const flat = bedContact(im.vertices, im.indices, fd, upVector(0, 0), null);
    expect(flat.kind).toBe('face');
    expect(flat.area).toBeCloseTo(400, 3);
    const tilted = bedContact(im.vertices, im.indices, fd, upVector(10, 0), null);
    expect(tilted.kind).toBe('edge');
    expect(tilted.area).toBe(0);
    expect(tilted.span).toBeCloseTo(20, 4);
  });
});

describe('box selection', () => {
  it('selects faces by centroid', () => {
    const pos = soup(box([0, 0, 0], [10, 10, 10]), box([20, 0, 0], [30, 10, 10]));
    const fd = computeFaceData(pos);
    const bits = new Uint8Array(fd.count);
    expect(selectBox(fd, bits, 1, { min: [15, -1, -1], max: [35, 11, 11] }, 'replace')).toBe(12);
    expect(bits.filter((b) => b === 2).length).toBe(12);
  });
});

describe('ranking and sweep', () => {
  it('Pareto front excludes dominated rows', () => {
    const mk = (s: number, r: number) => ({ tilt: 0, az: 0, u: [0, 0, 1] as [number, number, number], support: s, rough: r, height: 1, features: [], refined: false, auto: null });
    const front = paretoFront([mk(1, 5), mk(2, 2), mk(3, 3), mk(1, 6)]);
    expect(front).toEqual([true, true, false, false]);
  });

  it('sweep returns coarse grid plus refinement, best first under default ranking', () => {
    const pos = soup(box([0, 0, 0], [10, 10, 10]));
    const { p } = setup(pos);
    const rows = sweep(p);
    expect(rows.length).toBeGreaterThan(289);
    const best = rank(rows, DEFAULT_WEIGHTS)[0];
    expect(best.support).toBe(0);
    expect(best.rough).toBe(0);
  });
});
