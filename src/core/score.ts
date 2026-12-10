// Ranking: every measure is priced in one currency, support-equivalent area on important surfaces
// (mm²), so that measures add up and their weights mean the same on every model. A score is
// the total, as a percentage of the model's importance-weighted surface (lower is better).
//
// The prices say how bad one unit of each measure is next to 1 mm² of support scars on a face of
// the same importance. They were set so that Thorn.stl ranks as it did when its measures were
// min-max scaled across the sweep (which priced them by each model's own spread, and so amplified
// measures that hardly varied), and then rounded.

import type { OrientationResult } from './analysis';

/** Price of 1 mm² of rough (unsupported, shallow) overhang. Supported faces print rough too. */
export const ROUGH_PRICE = 0.2;
/** Price of 1 mm² of stair-stepped upward surface. */
export const STAIR_PRICE = 0.35;
/** Price of one island: its support's contact and scar, as mm² of support on the same surface. */
export const ISLAND_PRICE = 1;
/** Price of 1 mm² of thin part lying flat (× cos² of its elevation): it needs support along its length and prints jagged. */
export const THIN_PRICE = 0.3;
/** At weight 1, no flat contact at all costs this share of the important surface. */
export const FOOTPRINT_SHARE = 0.05;
/** At weight 1, each 10% of extra build height over the shortest orientation costs this share. */
export const HEIGHT_SHARE = 0.01;
/** At weight 1, support on a feature counts this many times more, on top of what it already costs. */
export const FEATURE_SUPPORT_PRICE = 4;

export type TermKey = 'support' | 'islands' | 'rough' | 'stair' | 'thin' | 'footprint' | 'height';

export interface FeatureWeights {
  /** Weight on the feature's long axis lying flat (priced like a tracked thin part). */
  steep: number;
  /** Weight on support needed on the feature. */
  support: number;
}

export interface Weights {
  /**
   * 'auto' = Automatic: the app ranks with DEFAULT_WEIGHTS and shows no controls. 'weighted' =
   * Manual: the same terms with the user's weights, plus per-feature terms. Both score the same
   * way; only who picks the weights differs.
   */
  mode: 'weighted' | 'auto';
  /** Multiplier on each term's price. */
  terms: Record<TermKey, number>;
  /** Per feature, in the order of each row's `features`. */
  features: FeatureWeights[];
  /** Footprint (mm²) at or above which there is no footprint cost. */
  footprintMin: number;
}

export const DEFAULT_WEIGHTS: Weights = {
  mode: 'auto',
  // Footprint is off: tree supports and the slicer's automatic support painting hold tilted prints down.
  terms: { support: 1, islands: 1, rough: 1, stair: 1, thin: 1, footprint: 0, height: 0 },
  features: [],
  footprintMin: 10,
};

/** What a cost needs beyond its row: the scale of the model and of the sweep. */
export interface ScoreContext {
  /** Importance-weighted surface (mm²) that scores are a percentage of. */
  surface: number;
  /** Lowest build height among the rows. */
  minHeight: number;
  footprintMin: number;
}

/** 0 when the footprint reaches the minimum, rising linearly to 1 at no flat contact. */
export function footprintShortfall(footprint: number, min: number): number {
  return min > 0 ? Math.max(0, 1 - footprint / min) : 0;
}

const flatness = (elevDeg: number) => Math.cos((elevDeg * Math.PI) / 180) ** 2;

export interface Term {
  key: TermKey;
  /** Cost in support-equivalent mm² at weight 1. Rows always carry auto metrics here. */
  cost: (r: OrientationResult, c: ScoreContext) => number;
}

/** The terms of a score, in display order. */
export const TERMS: readonly Term[] = [
  { key: 'support', cost: (r) => r.auto!.support },
  { key: 'islands', cost: (r) => ISLAND_PRICE * r.auto!.islands },
  { key: 'rough', cost: (r) => ROUGH_PRICE * r.auto!.rough },
  { key: 'stair', cost: (r) => STAIR_PRICE * r.auto!.stair },
  { key: 'thin', cost: (r) => THIN_PRICE * r.auto!.thin },
  { key: 'footprint', cost: (r, c) => FOOTPRINT_SHARE * c.surface * footprintShortfall(r.footprint, c.footprintMin) },
  { key: 'height', cost: (r, c) => HEIGHT_SHARE * c.surface * 10 * (r.height / c.minHeight - 1) },
];

/** A weighted cost: one term or one feature's term, with the weight that applies to it. */
interface Priced {
  weight: number;
  cost: (r: OrientationResult, c: ScoreContext) => number;
}

/** Every weighted cost in a score: the terms, then each feature's two terms. */
function priced(w: Weights): Priced[] {
  return [
    ...TERMS.map((t) => ({ weight: w.terms[t.key], cost: t.cost })),
    ...w.features.flatMap((f, k): Priced[] => [
      { weight: f.steep, cost: (r) => THIN_PRICE * r.features[k].area * flatness(r.features[k].longElev) },
      { weight: f.support, cost: (r) => FEATURE_SUPPORT_PRICE * r.features[k].support },
    ]),
  ];
}

const hasAuto = (rows: OrientationResult[]) => rows.length > 0 && rows.every((r) => r.auto);

export function scoreContext(rows: OrientationResult[], w: Weights): ScoreContext {
  return {
    surface: rows[0]?.auto?.surface || 1,
    minHeight: Math.max(1e-9, Math.min(...rows.map((r) => r.height))),
    footprintMin: w.footprintMin,
  };
}

/**
 * Score per row (lower is better): the weighted costs, as a percentage of the important surface.
 * Until rows carry importance-based metrics, rows score by plain support area.
 */
export function scores(rows: OrientationResult[], w: Weights): number[] {
  if (!hasAuto(rows)) return rows.map((r) => r.support);
  const c = scoreContext(rows, w);
  const terms = priced(w).filter((p) => p.weight !== 0);
  return rows.map((r) => (100 * terms.reduce((s, p) => s + p.weight * p.cost(r, c), 0)) / c.surface);
}

/** Each term's share of one row's score, in TERMS order (percent of the important surface). */
export function breakdown(r: OrientationResult, rows: OrientationResult[], w: Weights): Record<TermKey, number> {
  const c = scoreContext(rows, w);
  return Object.fromEntries(TERMS.map((t) => [t.key, r.auto ? (100 * w.terms[t.key] * t.cost(r, c)) / c.surface : 0])) as Record<TermKey, number>;
}

export function rank(rows: OrientationResult[], w: Weights): OrientationResult[] {
  const s = scores(rows, w);
  return rows.map((r, i) => ({ r, s: s[i] })).sort((a, b) => a.s - b.s).map((x) => x.r);
}

/** Auto's ★: metric differences under this fraction of the metric's spread count as ties. */
export const PARETO_TIE_STEP = 0.05;

/**
 * Pareto front. With importance-based metrics: minimise each weighted cost with a nonzero weight
 * (each is monotone in its measure, and the footprint cost uses the shortfall, so footprint above
 * the minimum is not a trade-off). Without them (before part analysis): minimise plain support
 * and rough, maximise each feature's long-axis elevation.
 *
 * Near-ties: the continuous metrics vary smoothly with angle, so almost every row is slightly
 * better than the rest at something and the exact front is most rows. So, in score order, a
 * front row is kept only if no row already kept is within `tieStep` × the metric's spread of it,
 * or better, on every metric. The top-scoring row is always kept.
 */
export function paretoFront(rows: OrientationResult[], w: Weights, tieStep?: number): boolean[] {
  const auto = hasAuto(rows);
  const step = tieStep ?? (auto ? PARETO_TIE_STEP : 0);
  const c = auto ? scoreContext(rows, w) : null;
  const terms = priced(w).filter((p) => p.weight > 0);
  const obj = rows.map((r) => (c ? terms.map((p) => p.cost(r, c)) : [r.support, r.rough, ...r.features.map((f) => -f.longElev)]));
  const dominates = (b: number[], a: number[]) => b.every((x, k) => x <= a[k] + 1e-9) && b.some((x, k) => x < a[k] - 1e-9);
  const front = obj.map((a, i) => !obj.some((b, j) => j !== i && dominates(b, a)));
  if (!auto || !(step > 0) || obj.length === 0) return front;
  const eps = obj[0].map((_, k) => step * (Math.max(...obj.map((o) => o[k])) - Math.min(...obj.map((o) => o[k]))));
  const s = scores(rows, w);
  const order = rows.map((_, i) => i).filter((i) => front[i]).sort((a, b) => s[a] - s[b]);
  const kept = order.reduce<number[]>((acc, i) => (acc.some((j) => obj[j].every((x, k) => x <= obj[i][k] + eps[k])) ? acc : [...acc, i]), []);
  const keptSet = new Set(kept);
  return rows.map((_, i) => keptSet.has(i));
}
