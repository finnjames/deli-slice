import { describe, it, expect } from 'vitest';
import { indexMesh, computeFaceData } from '../src/core/mesh';
import { buildFootprintIndex, footprintArea } from '../src/core/footprint';
import { prepare, evaluate, DEFAULT_SETTINGS } from '../src/core/analysis';
import { scores, breakdown, footprintShortfall, DEFAULT_WEIGHTS, FOOTPRINT_SHARE, type Weights } from '../src/core/score';
import { upVector } from '../src/core/orient';
import { box, gridBox, soup } from './helpers';

const fp = (pos: Float32Array, u: [number, number, number], trim = 0.5) => {
  const im = indexMesh(pos);
  return footprintArea(buildFootprintIndex(im.vertices, im.indices), u, trim);
};

/** Reverse every triangle's winding. */
const flip = (pos: Float32Array) => {
  const out = new Float32Array(pos);
  for (let t = 0; t < out.length; t += 9) for (let k = 0; k < 3; k++) [out[t + 3 + k], out[t + 6 + k]] = [out[t + 6 + k], out[t + 3 + k]];
  return out;
};

describe('footprint', () => {
  const block = soup(box([0, 0, 0], [10, 20, 5]));

  it('is the full base of an upright box', () => {
    expect(fp(block, [0, 0, 1])).toBeCloseTo(200, 6);
  });

  it('is a thin strip along the lowest edge of a box on its edge', () => {
    // 45° about X: the bottom edge runs along X (10 mm) and the 90° corner gives a strip 2 × trim wide.
    expect(fp(block, upVector(45, 90))).toBeCloseTo(10 * 2 * 0.5, 4);
    expect(fp(block, upVector(45, 90), 1)).toBeCloseTo(10 * 2 * 1, 4);
  });

  it('is a small triangle under a corner', () => {
    // Cube on a corner (u along the body diagonal): the section is an equilateral triangle.
    const cube = soup(box([0, 0, 0], [10, 10, 10]));
    const s = 1 / Math.sqrt(3);
    const d = 0.5;
    // Plane x + y + z = d√3 cuts the axes at d√3; triangle side d√3·√2.
    const side = d * Math.sqrt(3) * Math.SQRT2;
    expect(fp(cube, [s, s, s], d)).toBeCloseTo((Math.sqrt(3) / 4) * side * side, 4);
  });

  it('subtracts holes and adds separate islands', () => {
    // Two upright boxes side by side: areas add.
    const two = soup(box([0, 0, 0], [2, 2, 3]), box([5, 0, 0], [8, 2, 3]));
    expect(fp(two, [0, 0, 1])).toBeCloseTo(4 + 6, 6);
    // A recessed underside: 10×10 slab with a 6×6 pocket 1 mm deep, built from a ring of four
    // walls plus a lid; at 0.5 mm the section is the ring only.
    const ring = soup(
      box([0, 0, 0], [10, 2, 3]), box([0, 8, 0], [10, 10, 3]),
      box([0, 2, 0], [2, 8, 3]), box([8, 2, 0], [10, 8, 3]),
    );
    expect(fp(ring, [0, 0, 1])).toBeCloseTo(100 - 36, 6);
  });

  it('ignores winding direction', () => {
    expect(fp(flip(block), upVector(45, 90))).toBeCloseTo(10, 4);
  });

  it('works on finely tessellated meshes', () => {
    expect(fp(soup(gridBox([0, 0, 0], [10, 20, 5], 1)), upVector(45, 90))).toBeCloseTo(10, 3);
  });

  it('is reported per orientation and penalised in auto ranking below the minimum', () => {
    const pos = soup(gridBox([0, 0, 0], [30, 4, 0.8], 1));
    const fd = computeFaceData(pos), im = indexMesh(pos);
    const auto = { weight: new Float32Array(fd.count).fill(1), parts: [] };
    const p = prepare({ fd, vertices: im.vertices, indices: im.indices }, { settings: DEFAULT_SETTINGS, auto });
    const flat = evaluate(p, 0, 0), tilted = evaluate(p, 30, 0);
    expect(flat.footprint).toBeCloseTo(120, 3);
    expect(tilted.footprint).toBeLessThan(10);
    expect(footprintShortfall(120, 20)).toBe(0);
    expect(footprintShortfall(5, 20)).toBeCloseTo(0.75, 9);
    expect(footprintShortfall(5, 10)).toBeCloseTo(0.5, 9);
    const only: Weights = { ...DEFAULT_WEIGHTS, terms: { support: 0, islands: 0, rough: 0, stair: 0, thin: 0, footprint: 1, height: 0 } };
    const s = scores([flat, tilted], only);
    expect(s[0]).toBe(0);
    // No flat contact at all costs FOOTPRINT_SHARE of the important surface.
    expect(s[1]).toBeCloseTo(100 * FOOTPRINT_SHARE * footprintShortfall(tilted.footprint, only.footprintMin), 6);
    expect(breakdown(tilted, [flat, tilted], DEFAULT_WEIGHTS).footprint).toBe(0); // off by default
  });
});
