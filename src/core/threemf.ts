// 3MF reading (all mesh objects, components, build-item transforms) and writing.
// 3MF transforms are 12 numbers "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32"
// applied with the row-vector convention: p' = p·M + T, where T = (m30, m31, m32).

import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';

/** Affine transform in row-vector form: p' = p·m (3x3, row-major) + t. */
export interface Affine {
  m: number[]; // 9 entries, row-major
  t: number[]; // 3 entries
}

export const IDENTITY: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export function parseTransform(s: string | undefined): Affine {
  if (!s) return IDENTITY;
  const v = s.trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) throw new Error(`Bad 3MF transform "${s}"`);
  return { m: v.slice(0, 9), t: v.slice(9, 12) };
}

/** Compose: apply `a` first, then `b`. p·(Ma·Mb) + (ta·Mb + tb). */
export function compose(a: Affine, b: Affine): Affine {
  const m = new Array<number>(9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += a.m[r * 3 + k] * b.m[k * 3 + c];
      m[r * 3 + c] = s;
    }
  const t = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let s = b.t[c];
    for (let k = 0; k < 3; k++) s += a.t[k] * b.m[k * 3 + c];
    t[c] = s;
  }
  return { m, t };
}

export function applyAffine(a: Affine, x: number, y: number, z: number): [number, number, number] {
  const m = a.m;
  return [
    x * m[0] + y * m[3] + z * m[6] + a.t[0],
    x * m[1] + y * m[4] + z * m[7] + a.t[1],
    x * m[2] + y * m[5] + z * m[8] + a.t[2],
  ];
}

interface ObjectDef {
  vertices?: Float32Array;
  triangles?: Uint32Array;
  components: { objectid: string; transform: Affine; path?: string }[];
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    const key = m[1].includes(':') && !m[1].startsWith('xmlns') ? m[1].split(':')[1] : m[1];
    out[key] = m[3] ?? m[4];
  }
  return out;
}

function parseModelXml(xml: string): { objects: Map<string, ObjectDef>; items: { objectid: string; transform: Affine; path?: string }[] } {
  const objects = new Map<string, ObjectDef>();
  const objRe = /<(?:\w+:)?object\b([^>]*?)(\/>|>([\s\S]*?)<\/(?:\w+:)?object>)/g;
  let om: RegExpExecArray | null;
  while ((om = objRe.exec(xml)) !== null) {
    const a = attrs(om[1]);
    const body = om[3] ?? '';
    const def: ObjectDef = { components: [] };
    const vSec = /<(?:\w+:)?vertices\b[^>]*>([\s\S]*?)<\/(?:\w+:)?vertices>/.exec(body);
    const tSec = /<(?:\w+:)?triangles\b[^>]*>([\s\S]*?)<\/(?:\w+:)?triangles>/.exec(body);
    if (vSec && tSec) {
      const vs: number[] = [];
      const vRe = /<(?:\w+:)?vertex\b([^>]*)\/?>/g;
      let vm: RegExpExecArray | null;
      while ((vm = vRe.exec(vSec[1])) !== null) {
        const va = attrs(vm[1]);
        vs.push(+va.x, +va.y, +va.z);
      }
      const ts: number[] = [];
      const tRe = /<(?:\w+:)?triangle\b([^>]*)\/?>/g;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(tSec[1])) !== null) {
        const ta = attrs(tm[1]);
        ts.push(+ta.v1, +ta.v2, +ta.v3);
      }
      def.vertices = new Float32Array(vs);
      def.triangles = new Uint32Array(ts);
    }
    const cRe = /<(?:\w+:)?component\b([^>]*)\/?>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cRe.exec(body)) !== null) {
      const ca = attrs(cm[1]);
      def.components.push({ objectid: ca.objectid, transform: parseTransform(ca.transform), path: ca.path });
    }
    objects.set(a.id, def);
  }
  const items: { objectid: string; transform: Affine; path?: string }[] = [];
  const build = /<(?:\w+:)?build\b[^>]*>([\s\S]*?)<\/(?:\w+:)?build>/.exec(xml);
  if (build) {
    const iRe = /<(?:\w+:)?item\b([^>]*)\/?>/g;
    let im: RegExpExecArray | null;
    while ((im = iRe.exec(build[1])) !== null) {
      const ia = attrs(im[1]);
      items.push({ objectid: ia.objectid, transform: parseTransform(ia.transform), path: ia.path });
    }
  }
  return { objects, items };
}

function normPath(p: string): string {
  return p.replace(/^\/+/, '');
}

/** Parse a 3MF from its unzipped file map. Returns a triangle soup. */
export function parse3MFFiles(files: Record<string, Uint8Array>): Float32Array {
  const lower = new Map(Object.keys(files).map((k) => [normPath(k).toLowerCase(), k]));
  const get = (p: string) => {
    const k = lower.get(normPath(p).toLowerCase());
    return k === undefined ? undefined : strFromU8(files[k]);
  };
  let rootPath = '3D/3dmodel.model';
  const rels = get('_rels/.rels');
  if (rels) {
    const m = /<Relationship\b[^>]*Type="[^"]*3dmodel"[^>]*>/i.exec(rels) ?? null;
    if (m) {
      const t = /Target="([^"]+)"/.exec(m[0]);
      if (t) rootPath = normPath(t[1]);
    }
  }
  const models = new Map<string, ReturnType<typeof parseModelXml>>();
  const loadModel = (p: string) => {
    const key = normPath(p).toLowerCase();
    let mdl = models.get(key);
    if (!mdl) {
      const xml = get(p);
      if (xml === undefined) throw new Error(`3MF: missing model part ${p}`);
      mdl = parseModelXml(xml);
      models.set(key, mdl);
    }
    return mdl;
  };
  const root = loadModel(rootPath);
  const chunks: Float32Array[] = [];
  const emit = (path: string, id: string, xf: Affine, depth: number) => {
    if (depth > 32) throw new Error('3MF: component nesting too deep');
    const obj = loadModel(path).objects.get(id);
    if (!obj) throw new Error(`3MF: object ${id} not found in ${path}`);
    if (obj.vertices && obj.triangles) {
      const v = obj.vertices, t = obj.triangles;
      const out = new Float32Array(t.length * 3);
      for (let i = 0; i < t.length; i++) {
        const j = t[i] * 3;
        if (j + 2 >= v.length) throw new Error(`3MF: triangle index ${t[i]} out of range in object ${id}`);
        const p = applyAffine(xf, v[j], v[j + 1], v[j + 2]);
        out[i * 3] = p[0];
        out[i * 3 + 1] = p[1];
        out[i * 3 + 2] = p[2];
      }
      chunks.push(out);
    }
    for (const c of obj.components) emit(c.path ? normPath(c.path) : path, c.objectid, compose(c.transform, xf), depth + 1);
  };
  if (root.items.length > 0) {
    for (const it of root.items) emit(it.path ? normPath(it.path) : rootPath, it.objectid, it.transform, 0);
  } else {
    for (const [id, o] of root.objects) if (o.vertices) emit(rootPath, id, IDENTITY, 0);
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  if (total === 0) throw new Error('3MF: no mesh triangles found');
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export function parse3MF(bytes: Uint8Array): Float32Array {
  return parse3MFFiles(unzipSync(bytes));
}

/** A second volume in the same object, such as a base label. */
export interface ExtraVolume {
  vertices: Float32Array;
  indices: Uint32Array;
  name: string;
  /** PrusaSlicer volume type: a solid part, or a negative volume it subtracts when slicing. */
  type: 'ModelPart' | 'NegativeVolume';
}

/**
 * Write an indexed mesh as a minimal single-object 3MF (units: mm). With `extra`, the object gets a
 * second volume after the first, and Metadata/Slic3r_PE_model.config tells PrusaSlicer which
 * triangles belong to which volume and its type (as PrusaSlicer 2.9's own 3MF export does).
 * PrusaSlicer reads each volume's vertices as one contiguous range, so the extra volume's vertices
 * follow the main mesh's.
 */
export function write3MF(main: { vertices: Float32Array; indices: Uint32Array }, name = 'deli-slice', extra: ExtraVolume | null = null): Uint8Array {
  let vertices = main.vertices, indices = main.indices;
  if (extra) {
    const nv = main.vertices.length / 3;
    vertices = new Float32Array(main.vertices.length + extra.vertices.length);
    vertices.set(main.vertices);
    vertices.set(extra.vertices, main.vertices.length);
    indices = new Uint32Array(main.indices.length + extra.indices.length);
    indices.set(main.indices);
    for (let i = 0; i < extra.indices.length; i++) indices[main.indices.length + i] = extra.indices[i] + nv;
  }
  const fmt = (x: number) => {
    const s = x.toFixed(5);
    return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  };
  const parts: string[] = [];
  parts.push(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n' +
      ` <metadata name="Application">deli-slice</metadata>\n <resources>\n  <object id="1" type="model" name="${escapeXml(name)}">\n   <mesh>\n    <vertices>\n`,
  );
  for (let i = 0; i < vertices.length; i += 3)
    parts.push(`     <vertex x="${fmt(vertices[i])}" y="${fmt(vertices[i + 1])}" z="${fmt(vertices[i + 2])}"/>\n`);
  parts.push('    </vertices>\n    <triangles>\n');
  for (let i = 0; i < indices.length; i += 3)
    parts.push(`     <triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>\n`);
  parts.push('    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build>\n  <item objectid="1"/>\n </build>\n</model>\n');
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n';
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    '3D/3dmodel.model': strToU8(parts.join('')),
  };
  if (extra) {
    const n1 = main.indices.length / 3, n2 = extra.indices.length / 3;
    const vol = (first: number, last: number, vname: string, type: string) =>
      `  <volume firstid="${first}" lastid="${last}">\n` +
      `   <metadata type="volume" key="name" value="${escapeXml(vname)}"/>\n` +
      `   <metadata type="volume" key="volume_type" value="${type}"/>\n  </volume>\n`;
    files['Metadata/Slic3r_PE_model.config'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n <object id="1" instances_count="1">\n' +
        `  <metadata type="object" key="name" value="${escapeXml(name)}"/>\n` +
        vol(0, n1 - 1, name, 'ModelPart') + vol(n1, n1 + n2 - 1, extra.name, extra.type) +
        ' </object>\n</config>\n',
    );
  }
  return zipSync(files, { level: 6 });
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] as string);
}
