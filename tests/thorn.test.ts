// Validation against the reference Python analysis. Runs only when test-data/Thorn.stl exists.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSTL } from '../src/core/stl';
import { computeFaceData, indexMesh, bbox } from '../src/core/mesh';
import { detectBase, bedContact } from '../src/core/base';
import { prepare, evaluate, meshCache, DEFAULT_SETTINGS, type MeshData } from '../src/core/analysis';
import { featureAxes, selectBox } from '../src/core/features';
import { upVector } from '../src/core/orient';

const path = fileURLToPath(new URL('../test-data/Thorn.stl', import.meta.url));
const have = existsSync(path);

const EXPECTED: [number, number, number, number][] = [
  // tilt, azimuth, support-needed mm², rough overhang mm²
  [0, 0, 57, 344],
  [35, 255, 31, 276],
  [40, 135, 26, 251],
  [25, 180, 63, 229],
];

describe.skipIf(!have)('Thorn.stl', () => {
  const load = () => {
    const b = readFileSync(path);
    const pos = parseSTL(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    return { pos, fd: computeFaceData(pos), im: indexMesh(pos) };
  };
  const m = have ? load() : null!;
  const mesh: MeshData = have ? { fd: m.fd, vertices: m.im.vertices, indices: m.im.indices } : null!;
  const cache = have ? meshCache(mesh) : null!;

  it('detects the flat base top near z = 2.1', () => {
    const bb = bbox(m.im.vertices);
    const d = detectBase(m.fd, bb.min[2], bb.max[2]);
    expect(d.top).not.toBeNull();
    expect(d.top!).toBeGreaterThan(2.0);
    expect(d.top!).toBeLessThan(2.2);
  });

  for (const top of [2.0, 2.1]) {
    it(`matches the reference table within 5% (figure = centroid z > ${top})`, () => {
      const p = prepare(mesh, { settings: { ...DEFAULT_SETTINGS, supportDeg: 20, baseTop: top } }, cache);
      for (const [t, a, s, r] of EXPECTED) {
        const res = evaluate(p, t, a);
        expect(Math.abs(res.support - s) / s).toBeLessThan(0.05);
        expect(Math.abs(res.rough - r) / r).toBeLessThan(0.05);
      }
    });
  }

  it('sword long axis and elevations', () => {
    const bits = new Uint8Array(m.fd.count);
    selectBox(m.fd, bits, 0, { min: [-Infinity, 2, 3], max: [-4, Infinity, 14] }, 'replace');
    const ax = featureAxes('sword', m.im.vertices, m.im.indices, bits, 0)!;
    const ref = [-0.82, 0.37, -0.44];
    const cos = Math.abs(ax.long[0] * ref[0] + ax.long[1] * ref[1] + ax.long[2] * ref[2]) / Math.hypot(...ref);
    expect(cos).toBeGreaterThan(0.999);
    const p = prepare(mesh, { settings: { ...DEFAULT_SETTINGS, baseTop: 2.1 }, featureBits: bits, features: [ax] }, cache);
    expect(evaluate(p, 0, 0).features[0].longElev).toBeCloseTo(26, 0);
    expect(evaluate(p, 35, 255).features[0].longElev).toBeCloseTo(26, 0);
    expect(evaluate(p, 25, 180).features[0].longElev).toBeCloseTo(3, 0);
  });

  it('upright, the base rim touches the bed and the 0.7 mm recess does not', () => {
    const c = bedContact(m.im.vertices, m.im.indices, m.fd, upVector(0, 0), null);
    expect(c.kind).toBe('face');
    // Rim only: the recessed underside sits 0.7 mm up.
    let recess = 0;
    for (let i = 0; i < m.fd.count; i++) if (m.fd.nz[i] < -0.98 && Math.abs(m.fd.cz[i] - 0.71) < 0.05) recess += m.fd.area[i];
    expect(recess).toBeGreaterThan(10);
    expect(c.area).toBeGreaterThan(10);
    const tilted = bedContact(m.im.vertices, m.im.indices, m.fd, upVector(35, 255), null);
    expect(tilted.area).toBe(0);
    expect(tilted.kind).not.toBe('face');
  });
});

describe.skipIf(!have)('Thorn.stl thin parts', () => {
  it('finds the sword as the top elongated thin part, with a blade tip section', async () => {
    const { buildBVH } = await import('../src/core/bvh');
    const { buildAdjacency } = await import('../src/core/adjacency');
    const { computeThickness, smoothThickness } = await import('../src/core/thickness');
    const { detectThinParts } = await import('../src/core/parts');
    const { baseMask } = await import('../src/core/base');
    const b = readFileSync(path);
    const pos = parseSTL(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    const fd = computeFaceData(pos), im = indexMesh(pos);
    const adj = buildAdjacency(im.vertices, im.indices);
    const t = smoothThickness(computeThickness(fd, buildBVH(pos)), fd, adj, 2);
    const parts = detectThinParts(fd, adj, t, baseMask(fd, 2.13));
    const ref = [-0.82, 0.37, -0.44];
    const angle = (v: number[]) => (Math.acos(Math.min(1, Math.abs(v[0] * ref[0] + v[1] * ref[1] + v[2] * ref[2]) / Math.hypot(...ref))) * 180) / Math.PI;
    const top = parts[0];
    expect(top.elongated).toBe(true);
    expect(angle(top.long)).toBeLessThan(10);
    expect(top.tip).toBeDefined();
    expect(angle(top.tip!.long)).toBeLessThan(3);
    // The tip section is the blade: nearly all of it lies in the reference sword box.
    let inBox = 0, all = 0;
    for (const f of top.tip!.faces) {
      all += fd.area[f];
      if (fd.cx[f] < -3 && fd.cy[f] > 1 && fd.cz[f] > 2 && fd.cz[f] < 15) inBox += fd.area[f];
    }
    expect(inBox / all).toBeGreaterThan(0.7);
  });
});

describe.skipIf(!have)('Thorn.stl auto ranking', () => {
  it('prefers leaning toward the sword side, keeping the blade steep and the islands few', async () => {
    const { buildBVH } = await import('../src/core/bvh');
    const { buildAdjacency } = await import('../src/core/adjacency');
    const { computeThickness, smoothThickness } = await import('../src/core/thickness');
    const { detectThinParts } = await import('../src/core/parts');
    const { computeImportance } = await import('../src/core/importance');
    const { baseMask } = await import('../src/core/base');
    const { sweep, DEFAULT_SWEEP } = await import('../src/core/analysis');
    const { rank, DEFAULT_WEIGHTS } = await import('../src/core/score');
    const b = readFileSync(path);
    const pos = parseSTL(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    const fd = computeFaceData(pos), im = indexMesh(pos);
    const adj = buildAdjacency(im.vertices, im.indices);
    const t = smoothThickness(computeThickness(fd, buildBVH(pos)), fd, adj, 2);
    const base = baseMask(fd, 2.13);
    const imp = computeImportance(fd, adj, t, detectThinParts(fd, adj, t, base), base);
    const p = prepare({ fd, vertices: im.vertices, indices: im.indices }, { settings: { ...DEFAULT_SETTINGS, baseTop: 2.13 }, auto: { weight: imp.weight, parts: imp.parts } });
    // At the defaults (no footprint term): within 15° of the hand-picked 35° / 255° orientation
    // ("34° toward its right, slightly back").
    const w = DEFAULT_WEIGHTS;
    const rows = sweep(p, { ...DEFAULT_SWEEP, weights: w });
    const best = rank(rows, w)[0];
    const ref = upVector(35, 255);
    const ang = (Math.acos(Math.min(1, best.u[0] * ref[0] + best.u[1] * ref[1] + best.u[2] * ref[2])) * 180) / Math.PI;
    expect(ang).toBeLessThan(15);
    expect(best.auto!.partElev[0]).toBeGreaterThan(25); // the sword (largest tracked part) stays steep
    expect(best.footprint).toBeLessThan(10); // a tilted thin base stands on a sliver
    // Upright, the lowered sword's tip is one of the islands; leaning lands several of them.
    const upright = rows.find((r) => r.tilt === 0)!;
    expect(best.islands).toBeLessThan(upright.islands);

    // With the footprint penalty on (10 mm² at a 0.5 mm trim), the winner tilts less, still
    // toward the same side, and keeps the sword steep.
    const wf = { ...DEFAULT_WEIGHTS, terms: { ...DEFAULT_WEIGHTS.terms, footprint: 1 } };
    const bestF = rank(sweep(p, { ...DEFAULT_SWEEP, weights: wf }), wf)[0];
    // The penalty is linear, so the winner can sit a hair under the minimum.
    expect(bestF.footprint).toBeGreaterThan(0.95 * DEFAULT_WEIGHTS.footprintMin);
    expect(bestF.footprint).toBeGreaterThan(best.footprint);
    expect(bestF.tilt).toBeGreaterThan(5);
    expect(Math.abs(((bestF.az - best.az + 540) % 360) - 180)).toBeLessThan(30);
    expect(bestF.auto!.partElev[0]).toBeGreaterThan(25);
  });
});
