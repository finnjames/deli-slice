// Orientation sweep worker. Receives the mesh once ('load'), then sweep requests.

import { prepare, sweep, type AutoInput, type FeatureAxes, type Settings, type SweepOptions, type OrientationResult } from '../core/analysis';
import type { FaceData } from '../core/mesh';

export type WorkerRequest =
  | { type: 'load'; fd: FaceData; vertices: Float32Array; indices: Uint32Array }
  | { type: 'sweep'; id: number; featureBits: Uint8Array; features: FeatureAxes[]; settings: Settings; options: SweepOptions; auto: AutoInput | null };

export type WorkerResponse =
  | { type: 'progress'; id: number; done: number; total: number }
  | { type: 'result'; id: number; rows: OrientationResult[]; ms: number; candidates: number }
  | { type: 'error'; id: number; message: string };

let fd: FaceData | null = null;
let vertices: Float32Array | null = null;
let indices: Uint32Array | null = null;

// Typed loosely so this file compiles alongside the DOM lib.
const ctx = self as unknown as { postMessage(msg: unknown): void; onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null };

ctx.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  if (m.type === 'load') {
    fd = m.fd;
    vertices = m.vertices;
    indices = m.indices;
    return;
  }
  if (m.type === 'sweep') {
    try {
      if (!fd || !vertices || !indices) throw new Error('No mesh loaded');
      const t0 = performance.now();
      const p = prepare(fd, vertices, indices, m.featureBits, m.features, m.settings, 61, m.auto);
      const rows = sweep(p, m.options, (done, total) => {
        const msg: WorkerResponse = { type: 'progress', id: m.id, done, total };
        ctx.postMessage(msg);
      });
      const msg: WorkerResponse = { type: 'result', id: m.id, rows, ms: performance.now() - t0, candidates: p.n };
      ctx.postMessage(msg);
    } catch (err) {
      const msg: WorkerResponse = { type: 'error', id: m.id, message: String((err as Error)?.message ?? err) };
      ctx.postMessage(msg);
    }
  }
};
