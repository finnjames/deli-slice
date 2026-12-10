// How each ranking term appears in the UI: its weight slider, its table column, and its line under
// "See metrics". One table, so the three always agree with each other and with score.ts.

import type { OrientationResult } from '../core/analysis';
import type { TermKey } from '../core/score';

export const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');

export interface Measure {
  /** Table column header. */
  column: string;
  /** Header tooltip. */
  title: string;
  value: (r: OrientationResult) => number;
  digits: number;
  /** Shown after the value under "See metrics". */
  unit?: string;
  /** Lower is better unless this is set. */
  higherIsBetter?: boolean;
}

export interface TermView {
  /** Slider label, and the line's label under "See metrics" unless `metric` is set. */
  label: string;
  metric?: string;
  /** Slider tooltip: what the term counts and why. */
  info: string;
  measure: Measure;
  /** Shown in the table without "All columns" in Automatic. */
  main: boolean;
}

export const TERM_VIEWS: Record<TermKey, TermView> = {
  support: {
    label: 'Support on important faces',
    info: 'How much to avoid supports on detailed, thin, and visible surfaces. Supports leave scars where they touch.',
    measure: { column: 'Imp. support', title: 'Support area, weighted by importance (mm²).', value: (r) => r.auto?.support ?? NaN, digits: 1 },
    main: true,
  },
  islands: {
    label: 'Islands',
    info: 'How much to avoid points where the print starts in mid-air, such as a fingertip, a chin, or a lowered sword tip. Each needs a support of its own, even where the surface around it is steep.',
    measure: { column: 'Islands', title: 'Points where the print starts in mid-air. Each needs its own support.', value: (r) => r.islands, digits: 0 },
    main: true,
  },
  rough: {
    label: 'Rough overhang on important faces',
    info: 'How much to avoid shallow overhangs on important surfaces. They print rough even without supports.',
    measure: { column: 'Imp. rough', title: 'Rough overhang area, weighted by importance (mm²).', value: (r) => r.auto?.rough ?? NaN, digits: 0 },
    main: false,
  },
  stair: {
    label: 'Stair-stepping on important faces',
    info: 'How much to avoid nearly flat upward surfaces on important areas. Layers show there as visible steps. The base is ignored.',
    measure: { column: 'Imp. stairs', title: 'Stair-stepped area, weighted by importance (mm²).', value: (r) => r.auto?.stair ?? NaN, digits: 0 },
    main: false,
  },
  thin: {
    label: 'Thin parts lying flat',
    info: 'How much to keep thin parts like swords and staffs upright. Thin parts lying flat need support along their length and print jagged.',
    measure: { column: 'Thin flat', title: 'How flat thin parts lie. 0 is upright and 1 is flat.', value: (r) => r.auto?.thinFlat ?? NaN, digits: 2 },
    main: true,
  },
  footprint: {
    label: 'Small footprint',
    metric: 'Footprint',
    info: 'How much to avoid little contact with the bed. Prints with too little contact can come loose. Raise it if your slicer can’t paint supports around the base for you.',
    measure: { column: 'Footprint mm²', title: 'Flat contact area with the bed.', value: (r) => r.footprint, digits: 1, unit: 'mm²', higherIsBetter: true },
    main: false,
  },
  height: {
    label: 'Build height',
    info: 'How much to prefer shorter prints. Taller prints take longer and have more chances to fail.',
    measure: { column: 'Height mm', title: 'Build height.', value: (r) => r.height, digits: 1, unit: 'mm' },
    main: false,
  },
};

/** Short names for the score breakdown. */
export const TERM_SHORT: Record<TermKey, string> = {
  support: 'support', islands: 'islands', rough: 'rough', stair: 'stairs', thin: 'thin parts', footprint: 'footprint', height: 'height',
};
