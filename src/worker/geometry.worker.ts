// Geometry worker: thickness (one face range per worker, run in parallel), then adjacency,
// smoothing, thin-part detection, and segmentation (one worker keeps this state).

import { computeFaceData, type FaceData } from '../core/mesh';
import { buildBVH } from '../core/bvh';
import { buildAdjacency, type Adjacency } from '../core/adjacency';
import { computeThickness, smoothThickness } from '../core/thickness';
import { detectThinParts, segmentByThickness, type ThinPart, type ThinPartOptions, type Segmentation, type SegmentOptions } from '../core/parts';
import { computeImportance, DEFAULT_IMPORTANCE, type Importance } from '../core/importance';

export type GeoRequest =
  | { type: 'init'; positions: Float32Array }
  | { type: 'thickness'; start: number; end: number }
  | { type: 'analyze'; fd: FaceData; vertices: Float32Array; indices: Uint32Array; raw: Float32Array; exclude: Uint8Array; thin: ThinPartOptions; segment: SegmentOptions }
  | { type: 'thin'; exclude: Uint8Array; thin: ThinPartOptions }
  | { type: 'segment'; segment: SegmentOptions };

export type GeoResponse =
  | { type: 'thickness'; start: number; values: Float32Array }
  | { type: 'analyzed'; adj: Adjacency; thickness: Float32Array; parts: ThinPart[]; seg: Segmentation; importance: Importance; ms: number }
  | { type: 'thin'; parts: ThinPart[]; importance: Importance }
  | { type: 'segment'; seg: Segmentation }
  | { type: 'error'; message: string };

const ctx = self as unknown as { postMessage(msg: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<GeoRequest>) => void) | null };
const send = (m: GeoResponse, transfer?: Transferable[]) => ctx.postMessage(m, transfer);

let tfd: FaceData | null = null;
let bvh: ReturnType<typeof buildBVH> | null = null;
let fd: FaceData | null = null;
let adj: Adjacency | null = null;
let thickness: Float32Array | null = null;

ctx.onmessage = (e: MessageEvent<GeoRequest>) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      tfd = computeFaceData(m.positions);
      bvh = buildBVH(m.positions);
    } else if (m.type === 'thickness') {
      if (!tfd || !bvh) throw new Error('init first');
      const values = computeThickness(tfd, bvh, undefined, undefined, m.start, m.end);
      send({ type: 'thickness', start: m.start, values }, [values.buffer]);
    } else if (m.type === 'analyze') {
      const t0 = performance.now();
      fd = m.fd;
      adj = buildAdjacency(m.vertices, m.indices);
      thickness = smoothThickness(m.raw, fd, adj, 2);
      const parts = detectThinParts(fd, adj, thickness, m.exclude, m.thin);
      const seg = segmentByThickness(fd, adj, thickness, m.segment);
      const importance = computeImportance(fd, adj, thickness, parts, m.exclude, { ...DEFAULT_IMPORTANCE, thinMax: m.thin.maxThickness });
      send({ type: 'analyzed', adj, thickness, parts, seg, importance, ms: performance.now() - t0 });
    } else if (m.type === 'thin') {
      if (!fd || !adj || !thickness) throw new Error('not analyzed yet');
      const parts = detectThinParts(fd, adj, thickness, m.exclude, m.thin);
      const importance = computeImportance(fd, adj, thickness, parts, m.exclude, { ...DEFAULT_IMPORTANCE, thinMax: m.thin.maxThickness });
      send({ type: 'thin', parts, importance });
    } else if (m.type === 'segment') {
      if (!fd || !adj || !thickness) throw new Error('not analyzed yet');
      send({ type: 'segment', seg: segmentByThickness(fd, adj, thickness, m.segment) });
    }
  } catch (err) {
    send({ type: 'error', message: String((err as Error)?.message ?? err) });
  }
};
