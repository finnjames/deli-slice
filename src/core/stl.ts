// STL reading (binary and ASCII) and binary writing.

import { computeFaceData } from './mesh';

export function isBinarySTL(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 84) return false;
  const n = new DataView(buf).getUint32(80, true);
  if (84 + 50 * n === buf.byteLength) return true;
  // Not an exact binary size: treat as ASCII if it looks like text.
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(1024, buf.byteLength)));
  return !(/^\s*solid/i.test(head) && /facet|endsolid/i.test(head));
}

export function parseSTL(buf: ArrayBuffer): Float32Array {
  return isBinarySTL(buf) ? parseBinarySTL(buf) : parseAsciiSTL(new TextDecoder().decode(buf));
}

export function parseBinarySTL(buf: ArrayBuffer): Float32Array {
  const dv = new DataView(buf);
  const n = dv.getUint32(80, true);
  if (84 + 50 * n > buf.byteLength) throw new Error(`Truncated binary STL: header says ${n} triangles`);
  const out = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50 + 12; // skip facet normal
    for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(o + k * 4, true);
  }
  return out;
}

export function parseAsciiSTL(text: string): Float32Array {
  const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
  const vals: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) vals.push(+m[1], +m[2], +m[3]);
  if (vals.length % 9 !== 0) throw new Error('ASCII STL: vertex count is not a multiple of 3');
  if (vals.length === 0) throw new Error('ASCII STL: no vertices found');
  return new Float32Array(vals);
}

export function writeBinarySTL(positions: Float32Array, header = 'deli-slice export'): ArrayBuffer {
  const n = positions.length / 9;
  const buf = new ArrayBuffer(84 + 50 * n);
  const dv = new DataView(buf);
  const enc = new TextEncoder().encode(header.slice(0, 79));
  new Uint8Array(buf, 0, 80).set(enc);
  dv.setUint32(80, n, true);
  const fd = computeFaceData(positions);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50;
    dv.setFloat32(o, fd.nx[i], true);
    dv.setFloat32(o + 4, fd.ny[i], true);
    dv.setFloat32(o + 8, fd.nz[i], true);
    for (let k = 0; k < 9; k++) dv.setFloat32(o + 12 + k * 4, positions[i * 9 + k], true);
  }
  return buf;
}
