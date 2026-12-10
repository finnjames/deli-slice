import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { box, soup } from './helpers';
import { computeFaceData, signedVolume } from '../src/core/mesh';
import { labelFrame, undersideZ, undersideSpan, baseCenter, placeLabel, labelThickness, LABEL_OVERLAP } from '../src/core/label';
import { parseLabelFont, labelOutline, extrudeLabel } from '../src/ui/label';
import { orientWith } from '../src/core/orient';

const buf = readFileSync(fileURLToPath(new URL('../src/ui/fonts/osifont-lgpl3fe.ttf', import.meta.url)));
const font = parseLabelFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);

const zRange = (p: Float32Array) => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 2; i < p.length; i += 3) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); }
  return [lo, hi];
};

describe('label text', () => {
  it('keeps the holes in letters and extrudes closed, outward solids', () => {
    const o = labelOutline(font, 'O8', 5)!;
    expect(o.shapes.some((s) => s.holes.length > 0)).toBe(true);
    expect(o.height).toBeGreaterThan(3);
    const solid = extrudeLabel(o, 1);
    // Positive volume, and less than the filled bounding box because of the counters.
    const v = signedVolume(solid);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(o.width * o.height * 1);
  });

  it('gives nothing for blank text', () => {
    expect(labelOutline(font, '   ', 5)).toBeNull();
  });
});

describe('label placement', () => {
  // A 20 × 20 × 2 mm base with its underside at z = 0.
  const pos = soup(box([-10, -10, 0], [10, 10, 2]));
  const fd = computeFaceData(pos);
  const frame = labelFrame('-X');

  it('reads from below with the front edge at the top', () => {
    expect(frame.up).toEqual([-1, 0, 0]);
    expect(frame.right[0]).toBeCloseTo(0);
    expect(frame.right[1]).toBe(-1);
  });

  it('finds the underside and the base edge', () => {
    expect(undersideZ(pos, fd, 3, -4)).toBeCloseTo(0);
    expect(undersideZ(pos, fd, 30, 0)).toBeNull();
    expect(baseCenter(fd, 2)).toEqual([0, 0]);
    expect(undersideSpan(pos, fd, [0, 0], frame, 5, 2)).toEqual({ lo: 0, hi: 0, missing: 0 });
    expect(undersideSpan(pos, fd, [0, 0], frame, 15, 2)!.missing).toBeGreaterThan(0);
  });

  it('cuts into the base for deboss and stands proud for emboss, both outward', () => {
    const o = labelOutline(font, 'AB', 5)!;
    const span = { lo: 0, hi: 0, missing: 0 };
    const solid = extrudeLabel(o, labelThickness(0.6, span));
    const de = placeLabel(solid, [0, 0], frame, span, 'deboss');
    const em = placeLabel(solid, [0, 0], frame, span, 'emboss');
    expect(zRange(de)[0]).toBeCloseTo(-LABEL_OVERLAP, 5);
    expect(zRange(de)[1]).toBeCloseTo(0.6, 5);
    expect(zRange(em)[0]).toBeCloseTo(-0.6, 5);
    expect(zRange(em)[1]).toBeCloseTo(LABEL_OVERLAP, 5);
    expect(signedVolume(de)).toBeGreaterThan(0);
    expect(signedVolume(em)).toBeGreaterThan(0);
  });

  it('lets an embossed label set the bed height, but not a debossed one', () => {
    const o = labelOutline(font, 'A', 5)!;
    const span = { lo: 0, hi: 0, missing: 0 };
    const solid = extrudeLabel(o, labelThickness(0.6, span));
    const [m1, d] = orientWith(pos, placeLabel(solid, [0, 0], frame, span, 'deboss'), [0, 0, 1], false);
    expect(zRange(m1)[0]).toBeCloseTo(0, 5);
    expect(zRange(d!)[0]).toBeCloseTo(-LABEL_OVERLAP, 5);
    const [m2, e] = orientWith(pos, placeLabel(solid, [0, 0], frame, span, 'emboss'), [0, 0, 1], true);
    expect(zRange(e!)[0]).toBeCloseTo(0, 5);
    expect(zRange(m2)[0]).toBeCloseTo(0.6, 5);
  });

  it('sizes letters by capital height', () => {
    expect(labelOutline(font, 'H', 4)!.height).toBeCloseTo(4, 5);
  });
});
