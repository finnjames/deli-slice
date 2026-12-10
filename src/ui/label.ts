// Label text as 3D geometry, in osifont (ISO 3098 lettering for CAD; LGPL-3 with font exception,
// https://github.com/hikikomori82/osifont). Loaded only when a label is first used.

import * as THREE from 'three';
import { TTFLoader } from 'three/examples/jsm/loaders/TTFLoader.js';
import { Font } from 'three/examples/jsm/loaders/FontLoader.js';

const FONT_URL = new URL('./fonts/osifont-lgpl3fe.ttf', import.meta.url).href;
let fontPromise: Promise<Font> | null = null;

export function parseLabelFont(buf: ArrayBuffer): Font {
  return new Font(new TTFLoader().parse(buf) as ConstructorParameters<typeof Font>[0]);
}

export function labelFont(): Promise<Font> {
  fontPromise ??= fetch(FONT_URL)
    .then((r) => {
      if (!r.ok) throw new Error(`Could not load the label font (${r.status}).`);
      return r.arrayBuffer();
    })
    .then(parseLabelFont);
  return fontPromise;
}

export interface LabelOutline {
  shapes: THREE.Shape[];
  /** Extent of the lettering in mm, and its centre in the font's own coordinates. */
  width: number;
  height: number;
  cx: number;
  cy: number;
}

const capRatio = new WeakMap<Font, number>();

/** Capital height as a fraction of the font size. */
function capHeight(font: Font): number {
  let r = capRatio.get(font);
  if (r === undefined) {
    const g = new THREE.ShapeGeometry(font.generateShapes('H', 1));
    g.computeBoundingBox();
    r = g.boundingBox!.max.y - g.boundingBox!.min.y || 0.7;
    g.dispose();
    capRatio.set(font, r);
  }
  return r;
}

/** Outlines of one line of text with capitals `capMm` tall, or null if nothing would print. */
export function labelOutline(font: Font, text: string, capMm: number): LabelOutline | null {
  const shapes = font.generateShapes(text, capMm / capHeight(font));
  if (!shapes.length) return null;
  const g = new THREE.ShapeGeometry(shapes);
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  g.dispose();
  if (!Number.isFinite(bb.min.x)) return null;
  return { shapes, width: bb.max.x - bb.min.x, height: bb.max.y - bb.min.y, cx: (bb.min.x + bb.max.x) / 2, cy: (bb.min.y + bb.max.y) / 2 };
}

/** The outlines extruded to `thickness` mm, centred on the origin in x and y, as a triangle soup. */
export function extrudeLabel(o: LabelOutline, thickness: number): Float32Array {
  const g = new THREE.ExtrudeGeometry(o.shapes, { depth: thickness, bevelEnabled: false, curveSegments: 4 });
  g.translate(-o.cx, -o.cy, 0);
  const soup = g.index ? g.toNonIndexed() : g;
  const out = Float32Array.from(soup.getAttribute('position').array as ArrayLike<number>);
  g.dispose();
  soup.dispose();
  return out;
}
