// Test helpers: simple closed meshes with outward winding.

export function box(min: [number, number, number], max: [number, number, number]): number[] {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const v = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  // Quads listed counter-clockwise when viewed from outside.
  const quads = [
    [0, 3, 2, 1], // -Z
    [4, 5, 6, 7], // +Z
    [0, 1, 5, 4], // -Y
    [2, 3, 7, 6], // +Y
    [0, 4, 7, 3], // -X
    [1, 2, 6, 5], // +X
  ];
  const out: number[] = [];
  for (const [a, b, c, d] of quads) out.push(...v[a], ...v[b], ...v[c], ...v[a], ...v[c], ...v[d]);
  return out;
}

export function soup(...parts: number[][]): Float32Array {
  return new Float32Array(parts.flat());
}

/** Box surface subdivided into a grid of roughly `step`-sized quads (outward winding). */
export function gridBox(min: [number, number, number], max: [number, number, number], step: number): number[] {
  const out: number[] = [];
  // For each axis-aligned face: origin, two edge vectors (u, v) with u × v pointing outward.
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const faces: [number[], number[], number[]][] = [
    [[x0, y0, z0], [0, dy, 0], [dx, 0, 0]], // -Z
    [[x0, y0, z1], [dx, 0, 0], [0, dy, 0]], // +Z
    [[x0, y0, z0], [dx, 0, 0], [0, 0, dz]], // -Y
    [[x0, y1, z0], [0, 0, dz], [dx, 0, 0]], // +Y
    [[x0, y0, z0], [0, 0, dz], [0, dy, 0]], // -X
    [[x1, y0, z0], [0, dy, 0], [0, 0, dz]], // +X
  ];
  for (const [o, u, v] of faces) {
    const nu = Math.max(1, Math.round(Math.hypot(...u) / step)), nv = Math.max(1, Math.round(Math.hypot(...v) / step));
    const P = (i: number, j: number) => [0, 1, 2].map((k) => o[k] + (u[k] * i) / nu + (v[k] * j) / nv);
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
        out.push(...a, ...b, ...c, ...a, ...c, ...d);
      }
  }
  return out;
}

/**
 * A 10×10×2 slab with a 2×2×4 post on top, as one connected closed surface: the post's
 * walls share vertices with a square hole in the slab's top, so the junction is a concave
 * crease ring.
 */
export function slabWithPost(): number[] {
  const B = [[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0]];
  const T = B.map(([x, y]) => [x, y, 2]);
  const I = [[-1, -1, 2], [1, -1, 2], [1, 1, 2], [-1, 1, 2]];
  const S = I.map(([x, y]) => [x, y, 6]);
  const out: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  quad(B[0], B[3], B[2], B[1]); // bottom (normal −z)
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    quad(B[k], B[n], T[n], T[k]); // outer walls
    quad(T[k], T[n], I[n], I[k]); // top ring (normal +z)
    quad(I[k], I[n], S[n], S[k]); // post walls
  }
  quad(S[0], S[1], S[2], S[3]); // post top
  return out;
}
