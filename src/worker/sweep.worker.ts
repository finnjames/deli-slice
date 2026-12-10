// Orientation sweep worker. Receives the mesh once ('load'), then sweep requests. What depends
// only on the mesh (the footprint index, island geometry per base choice) is kept between sweeps,
// so a newer request doesn't restart the worker: the running sweep yields to the event loop every
// few milliseconds and stops once a newer request has arrived.

import { prepare, sweepSteps, meshCache, type MeshCache, type MeshData, type OrientationResult, type SweepOptions, type SweepRequest } from '../core/analysis';

export type WorkerRequest =
  | ({ type: 'load' } & MeshData)
  | ({ type: 'sweep'; id: number; options: SweepOptions } & SweepRequest);

export type WorkerResponse =
  | { type: 'progress'; id: number; done: number; total: number }
  | { type: 'result'; id: number; rows: OrientationResult[]; ms: number }
  | { type: 'error'; id: number; message: string };

// Typed loosely so this file compiles alongside the DOM lib.
const ctx = self as unknown as { postMessage(msg: WorkerResponse): void; onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null };

let loaded: { mesh: MeshData; cache: MeshCache } | null = null;
let latest = 0;

/** Resolves after pending messages have been handled. */
const yieldToMessages = () => new Promise<void>((resolve) => {
  const ch = new MessageChannel();
  ch.port1.onmessage = () => resolve();
  ch.port2.postMessage(null);
});

async function run(m: Extract<WorkerRequest, { type: 'sweep' }>): Promise<WorkerResponse | null> {
  if (!loaded) throw new Error('No mesh loaded');
  const t0 = performance.now();
  const steps = sweepSteps(prepare(loaded.mesh, m, loaded.cache), m.options);
  let lastYield = performance.now();
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return { type: 'result', id: m.id, rows: step.value as OrientationResult[], ms: performance.now() - t0 };
    if (performance.now() - lastYield < 25) continue;
    ctx.postMessage({ type: 'progress', id: m.id, ...step.value });
    await yieldToMessages();
    if (m.id !== latest) return null;
    lastYield = performance.now();
  }
}

ctx.onmessage = ({ data: m }) => {
  if (m.type === 'load') {
    const mesh = { fd: m.fd, vertices: m.vertices, indices: m.indices };
    loaded = { mesh, cache: meshCache(mesh) };
    return;
  }
  latest = m.id;
  run(m).then(
    (res) => { if (res) ctx.postMessage(res); },
    (err) => ctx.postMessage({ type: 'error', id: m.id, message: String((err as Error)?.message ?? err) }),
  );
};
