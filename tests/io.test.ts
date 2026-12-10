import { describe, it, expect } from 'vitest';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { box, soup } from './helpers';
import { parseSTL, writeBinarySTL, isBinarySTL } from '../src/core/stl';
import { parse3MF, write3MF, parseTransform, compose, applyAffine } from '../src/core/threemf';
import { indexMesh } from '../src/core/mesh';
import { rotationToUp, applyMat, upVector, slicerWorldAngles, orientPositions, describeLean } from '../src/core/orient';

describe('STL', () => {
  const cube = soup(box([0, 0, 0], [1, 2, 3]));

  it('binary round trip', () => {
    const buf = writeBinarySTL(cube);
    expect(isBinarySTL(buf)).toBe(true);
    expect(Array.from(parseSTL(buf))).toEqual(Array.from(cube));
  });

  it('parses ASCII', () => {
    const lines = ['solid test'];
    for (let i = 0; i < cube.length; i += 9) {
      lines.push(' facet normal 0 0 0', '  outer loop');
      for (let k = 0; k < 9; k += 3) lines.push(`   vertex ${cube[i + k]} ${cube[i + k + 1]} ${cube[i + k + 2]}`);
      lines.push('  endloop', ' endfacet');
    }
    lines.push('endsolid test');
    const buf = new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer;
    expect(isBinarySTL(buf)).toBe(false);
    expect(Array.from(parseSTL(buf))).toEqual(Array.from(cube));
  });
});

const CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>';
const RELS =
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="r0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
const TRI = '<mesh><vertices><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/></vertices>' +
  '<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>';

function pack(model: string): Uint8Array {
  return zipSync({ '[Content_Types].xml': strToU8(CT), '_rels/.rels': strToU8(RELS), '3D/3dmodel.model': strToU8(model) });
}

describe('3MF', () => {
  it('round trips an indexed mesh', () => {
    const cube = soup(box([0, 0, 0], [1, 2, 3]));
    const im = indexMesh(cube);
    expect(Array.from(parse3MF(write3MF(im)))).toEqual(Array.from(cube));
  });

  it('marks a second volume for PrusaSlicer by triangle range and type', () => {
    const cube = indexMesh(soup(box([0, 0, 0], [1, 2, 3])));
    const tag = indexMesh(soup(box([0, 0, -0.1], [0.5, 0.5, 0.5])));
    const bytes = write3MF(cube, 'mini', { ...tag, name: 'Label', type: 'NegativeVolume' });
    const files = unzipSync(bytes);
    const config = strFromU8(files['Metadata/Slic3r_PE_model.config']);
    expect(config).toContain('<volume firstid="0" lastid="11">');
    expect(config).toContain('<volume firstid="12" lastid="23">');
    expect(config).toContain('key="volume_type" value="ModelPart"');
    expect(config).toContain('key="volume_type" value="NegativeVolume"');
    // Every triangle is still in the model, with the label's vertices after the cube's.
    expect(parse3MF(bytes).length).toBe(24 * 9);
    expect(Object.keys(unzipSync(write3MF(cube)))).not.toContain('Metadata/Slic3r_PE_model.config');
  });

  it('applies build-item transforms with the row-vector convention p·M + T', () => {
    // M rows: (0 1 0), (-1 0 0), (0 0 1): x → +y, y → −x. T = (10, 20, 30).
    const model = `<model unit="millimeter"><resources><object id="1" type="model">${TRI}</object></resources>` +
      '<build><item objectid="1" transform="0 1 0 -1 0 0 0 0 1 10 20 30"/></build></model>';
    const p = Array.from(parse3MF(pack(model)));
    expect(p.slice(0, 3)).toEqual([10, 21, 30]); // (1,0,0)·M + T
    expect(p.slice(3, 6)).toEqual([9, 20, 30]); // (0,1,0)·M + T
    expect(p.slice(6, 9)).toEqual([10, 20, 31]);
  });

  it('includes all build items and composes component transforms', () => {
    const model = '<model><resources>' +
      `<object id="1">${TRI}</object>` +
      '<object id="2"><components><component objectid="1" transform="2 0 0 0 2 0 0 0 2 1 0 0"/></components></object>' +
      '</resources><build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 5"/></build></model>';
    const p = Array.from(parse3MF(pack(model)));
    expect(p.length).toBe(18);
    // second triangle: (1,0,0)·2 + (1,0,0) = (3,0,0), then + (0,0,5)
    expect(p.slice(9, 12)).toEqual([3, 0, 5]);
  });

  it('compose applies the first transform first', () => {
    const a = parseTransform('0 1 0 -1 0 0 0 0 1 0 0 0'); // rotate +90° about z (row-vector)
    const b = parseTransform('1 0 0 0 1 0 0 0 1 5 0 0'); // translate x+5
    expect(applyAffine(compose(a, b), 1, 0, 0)).toEqual([5, 1, 0]);
    expect(applyAffine(compose(b, a), 1, 0, 0)).toEqual([0, 6, 0]);
  });
});

describe('orientation math', () => {
  const cases: [number, number][] = [[0, 0], [35, 255], [40, 135], [25, 180], [60, 15], [5, 300]];

  it('rotationToUp maps u to +Z', () => {
    for (const [t, a] of cases) {
      const u = upVector(t, a);
      const r = applyMat(rotationToUp(u), ...u);
      expect(r[0]).toBeCloseTo(0, 9);
      expect(r[1]).toBeCloseTo(0, 9);
      expect(r[2]).toBeCloseTo(1, 9);
    }
  });

  it('slicer world angles: Ry(y)·Rx(x)·u = +Z', () => {
    for (const [t, a] of cases) {
      const u = upVector(t, a);
      const { x, y } = slicerWorldAngles(u);
      const cx = Math.cos((x * Math.PI) / 180), sx = Math.sin((x * Math.PI) / 180);
      const cy = Math.cos((y * Math.PI) / 180), sy = Math.sin((y * Math.PI) / 180);
      const v1 = [u[0], cx * u[1] - sx * u[2], sx * u[1] + cx * u[2]]; // Rx
      const v2 = [cy * v1[0] + sy * v1[2], v1[1], -sy * v1[0] + cy * v1[2]]; // Ry
      expect(v2[0]).toBeCloseTo(0, 9);
      expect(v2[1]).toBeCloseTo(0, 9);
      expect(v2[2]).toBeCloseTo(1, 9);
    }
  });

  it('orientPositions puts the mesh on z = 0', () => {
    const cube = soup(box([0, 0, 0], [10, 10, 10]));
    const o = orientPositions(cube, upVector(45, 0));
    let min = Infinity;
    for (let i = 2; i < o.length; i += 3) min = Math.min(min, o[i]);
    expect(min).toBeCloseTo(0, 5);
  });

  it('describes the lean in model terms', () => {
    const d = describeLean(upVector(35, 255), { front: '-X', right: '+Y' });
    expect(d.axes).toBe('34° toward +Y, 10° toward +X');
    expect(d.words).toBe('34° toward its right, slightly back');
    expect(describeLean(upVector(0, 0), { front: '-X', right: '+Y' }).words).toBe('upright');
  });
});
