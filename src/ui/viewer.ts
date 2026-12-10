// three.js viewer: model on a bed plane, per-face colours, rotated/unrotated.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { FaceData, Vec3 } from '../core/mesh';
import { effectiveTheme, onThemeChange } from './theme';

export const CLASS_COLORS: Record<number, [number, number, number]> = {
  0: [0.72, 0.72, 0.74], // fine
  1: [0.98, 0.58, 0.12], // rough overhang
  2: [0.86, 0.14, 0.14], // support needed
  3: [0.5, 0.5, 0.52], // base
};

export const FEATURE_COLORS: [number, number, number][] = [
  [0.2, 0.45, 0.95],
  [0.1, 0.72, 0.5],
  [0.62, 0.3, 0.92],
];

export interface ModelData {
  positions: Float32Array;
  fd: FaceData;
  vertices: Float32Array; // unique vertices
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private group = new THREE.Group();
  private figMesh: THREE.Mesh | null = null;
  private baseMesh: THREE.Mesh | null = null;
  private labelMesh: THREE.Mesh | null = null;
  /** An embossed label is part of what the print stands on. */
  private labelRests = false;
  private bed = new THREE.Group();
  /** For each face: 0 = figure mesh, 1 = base mesh; and its index within that mesh. */
  private faceMesh = new Uint8Array(0);
  private faceLocal = new Uint32Array(0);
  /** Inverse map: local triangle index in figure / base mesh → original face index. */
  private localToFace: [Uint32Array, Uint32Array] = [new Uint32Array(0), new Uint32Array(0)];
  private model: ModelData | null = null;
  private baseMask: Uint8Array = new Uint8Array(0);
  private radius = 10;
  private pending = false;
  private baseCut = true;
  private u: Vec3 | null = null;
  private ro: ResizeObserver;
  private offTheme: () => void;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(this.palette().clear);
    this.offTheme = onThemeChange(() => this.applyScheme());
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.requestRender());
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4a6a, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(0.5, -1, 1.5);
    this.camera.add(key);
    this.scene.add(this.camera);
    this.scene.add(this.group);
    this.scene.add(this.bed);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
  }

  /** Scene colours: a pale blue-grey in light mode, a dark, greyish navy in dark mode. */
  private palette() {
    return effectiveTheme() === 'dark'
      ? { clear: 0x0e1626, gridMajor: 0x4a5a78, gridMinor: 0x1f2a3e, bed: 0x9a9a9a, bedOpacity: 0.08 }
      : { clear: 0xe6edf7, gridMajor: 0x8ea6cc, gridMinor: 0xc5d3e8, bed: 0x808080, bedOpacity: 0.12 };
  }

  private applyScheme(): void {
    this.renderer.setClearColor(this.palette().clear);
    this.buildBed();
    this.requestRender();
  }

  dispose(): void {
    this.offTheme();
    this.ro.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender(): void {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      this.renderer.render(this.scene, this.camera);
    });
  }

  /** (Re)build meshes. baseMask[i] = 1 marks base faces (drawn separately so they can be hidden). */
  setModel(model: ModelData, baseMask: Uint8Array, resetCamera: boolean): void {
    this.model = model;
    this.baseMask = baseMask;
    for (const m of [this.figMesh, this.baseMesh]) {
      if (m) {
        this.group.remove(m);
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    }
    const n = model.fd.count;
    this.faceMesh = new Uint8Array(n);
    this.faceLocal = new Uint32Array(n);
    let nb = 0;
    for (let i = 0; i < n; i++) if (baseMask[i]) nb++;
    const counts = [n - nb, nb];
    const pos = [new Float32Array(counts[0] * 9), new Float32Array(counts[1] * 9)];
    const nor = [new Float32Array(counts[0] * 9), new Float32Array(counts[1] * 9)];
    const k = [0, 0];
    this.localToFace = [new Uint32Array(counts[0]), new Uint32Array(counts[1])];
    const { positions, fd } = model;
    for (let i = 0; i < n; i++) {
      const m = baseMask[i] ? 1 : 0;
      const j = k[m]++;
      this.faceMesh[i] = m;
      this.faceLocal[i] = j;
      this.localToFace[m][j] = i;
      pos[m].set(positions.subarray(i * 9, i * 9 + 9), j * 9);
      for (let c = 0; c < 3; c++) {
        nor[m][j * 9 + c * 3] = fd.nx[i];
        nor[m][j * 9 + c * 3 + 1] = fd.ny[i];
        nor[m][j * 9 + c * 3 + 2] = fd.nz[i];
      }
    }
    const make = (m: number, opts: THREE.MeshLambertMaterialParameters) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos[m], 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor[m], 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(counts[m] * 9).fill(0.7), 3));
      g.computeBoundingSphere();
      g.computeBoundingBox();
      const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, ...opts }));
      this.group.add(mesh);
      return mesh;
    };
    this.figMesh = make(0, {});
    this.baseMesh = make(1, { transparent: true, opacity: 1 });
    this.applyBaseStyle();
    // Frame
    let r = 0;
    const v = model.vertices;
    let cx = 0, cy = 0, cz = 0;
    const nv = v.length / 3;
    for (let i = 0; i < v.length; i += 3) { cx += v[i]; cy += v[i + 1]; cz += v[i + 2]; }
    cx /= nv; cy /= nv; cz /= nv;
    for (let i = 0; i < v.length; i += 3) r = Math.max(r, Math.hypot(v[i] - cx, v[i + 1] - cy, v[i + 2] - cz));
    this.radius = r || 10;
    this.buildBed();
    this.setOrientation(this.u);
    if (resetCamera) this.resetCamera();
    this.requestRender();
  }

  private buildBed(): void {
    this.bed.clear();
    const size = Math.ceil((this.radius * 3) / 10) * 10;
    const pal = this.palette();
    const grid = new THREE.GridHelper(size, size / 5, pal.gridMajor, pal.gridMinor);
    grid.rotation.x = Math.PI / 2;
    this.bed.add(grid);
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({ color: pal.bed, transparent: true, opacity: pal.bedOpacity, side: THREE.DoubleSide, depthWrite: false }),
    );
    plane.position.z = -0.01;
    this.bed.add(plane);
  }

  /** Show a base label (triangle soup in model coordinates), or none. */
  setLabel(positions: Float32Array | null, mode: 'emboss' | 'deboss'): void {
    if (this.labelMesh) {
      this.group.remove(this.labelMesh);
      this.labelMesh.geometry.dispose();
      (this.labelMesh.material as THREE.Material).dispose();
      this.labelMesh = null;
    }
    this.labelRests = !!positions && mode === 'emboss';
    if (positions) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      g.computeVertexNormals();
      const deboss = mode === 'deboss';
      this.labelMesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({
        color: deboss ? 0xd04a3a : 0xe0a030,
        transparent: deboss,
        opacity: deboss ? 0.7 : 1,
        side: THREE.DoubleSide,
      }));
      this.labelMesh.visible = !this.baseCut;
      this.group.add(this.labelMesh);
    }
    this.setOrientation(this.u);
  }

  setBaseCut(cut: boolean): void {
    if (this.labelMesh) this.labelMesh.visible = !cut;
    this.baseCut = cut;
    this.applyBaseStyle();
    this.setOrientation(this.u);
  }

  private applyBaseStyle(): void {
    if (!this.baseMesh) return;
    const mat = this.baseMesh.material as THREE.MeshLambertMaterial;
    mat.opacity = this.baseCut ? 0.3 : 1;
    mat.depthWrite = !this.baseCut;
    mat.needsUpdate = true;
    this.requestRender();
  }

  /**
   * Place the model so `u` points up and the lowest relevant point touches z = 0
   * (relevant = non-base vertices when the base will be cut off). null = unrotated,
   * sitting on its own lowest point.
   */
  setOrientation(u: Vec3 | null): void {
    this.u = u;
    if (!this.model) return;
    const q = new THREE.Quaternion();
    if (u) q.setFromUnitVectors(new THREE.Vector3(...u).normalize(), new THREE.Vector3(0, 0, 1));
    this.group.quaternion.copy(q);
    const uu: Vec3 = u ?? [0, 0, 1];
    // Lowest point over relevant faces' vertices (positions soup).
    const p = this.model.positions;
    let lo = Infinity, minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    const useAll = !this.baseCut;
    const v = new THREE.Vector3();
    for (let f = 0; f < this.model.fd.count; f++) {
      if (!useAll && this.baseMask[f]) continue;
      for (let c = 0; c < 3; c++) {
        const o = f * 9 + c * 3;
        const h = p[o] * uu[0] + p[o + 1] * uu[1] + p[o + 2] * uu[2];
        if (h < lo) lo = h;
      }
    }
    // Horizontal centre from the rotated bounding box of all vertices (cheap: unique vertices).
    const vv = this.model.vertices;
    for (let i = 0; i < vv.length; i += 3) {
      v.set(vv[i], vv[i + 1], vv[i + 2]).applyQuaternion(q);
      if (v.x < minx) minx = v.x;
      if (v.x > maxx) maxx = v.x;
      if (v.y < miny) miny = v.y;
      if (v.y > maxy) maxy = v.y;
    }
    if (this.labelRests && this.labelMesh && !this.baseCut) {
      const lp = this.labelMesh.geometry.getAttribute('position').array as Float32Array;
      for (let i = 0; i < lp.length; i += 3) {
        const h = lp[i] * uu[0] + lp[i + 1] * uu[1] + lp[i + 2] * uu[2];
        if (h < lo) lo = h;
      }
    }
    if (lo === Infinity) lo = 0;
    this.group.position.set(-(minx + maxx) / 2, -(miny + maxy) / 2, -lo);
    this.group.updateMatrixWorld(true);
    this.requestRender();
  }

  /** Colour faces by class; feature faces tinted when featureBits is given. */
  setColors(classes: Uint8Array | null, featureBits: Uint8Array | null, activeFeatures: boolean[]): void {
    if (!this.model || !this.figMesh || !this.baseMesh) return;
    const cols = [
      (this.figMesh.geometry.getAttribute('color') as THREE.BufferAttribute),
      (this.baseMesh.geometry.getAttribute('color') as THREE.BufferAttribute),
    ];
    const arrs = cols.map((c) => c.array as Float32Array);
    const n = this.model.fd.count;
    for (let i = 0; i < n; i++) {
      const cls = this.baseMask[i] ? 3 : classes ? classes[i] : 0;
      let [r, g, b] = CLASS_COLORS[cls] ?? CLASS_COLORS[0];
      if (featureBits && featureBits[i]) {
        for (let k = 0; k < 3; k++) {
          if (activeFeatures[k] && featureBits[i] & (1 << k)) {
            const fc = FEATURE_COLORS[k];
            const t = cls === 0 || cls === 3 ? 0.75 : 0.45;
            r = r * (1 - t) + fc[0] * t;
            g = g * (1 - t) + fc[1] * t;
            b = b * (1 - t) + fc[2] * t;
            break;
          }
        }
      }
      const a = arrs[this.faceMesh[i]];
      const o = this.faceLocal[i] * 9;
      for (let c = 0; c < 9; c += 3) { a[o + c] = r; a[o + c + 1] = g; a[o + c + 2] = b; }
    }
    for (const c of cols) c.needsUpdate = true;
    this.requestRender();
  }

  /** Set per-face colours directly: rgb has 3 floats per face (original face order). */
  setFaceRGB(rgb: Float32Array): void {
    if (!this.model || !this.figMesh || !this.baseMesh) return;
    const cols = [
      (this.figMesh.geometry.getAttribute('color') as THREE.BufferAttribute),
      (this.baseMesh.geometry.getAttribute('color') as THREE.BufferAttribute),
    ];
    const arrs = cols.map((c) => c.array as Float32Array);
    const n = this.model.fd.count;
    for (let i = 0; i < n; i++) {
      const a = arrs[this.faceMesh[i]];
      const o = this.faceLocal[i] * 9;
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      for (let c = 0; c < 9; c += 3) { a[o + c] = r; a[o + c + 1] = g; a[o + c + 2] = b; }
    }
    for (const c of cols) c.needsUpdate = true;
    this.requestRender();
  }

  resetCamera(): void {
    const r = this.radius;
    const target = new THREE.Vector3(0, 0, r * 0.8);
    this.camera.position.set(-2.6 * r, -2.2 * r, 1.8 * r);
    this.controls.target.copy(target);
    this.camera.lookAt(target);
    this.controls.update();
    this.requestRender();
  }

  /** Raycast at client coordinates; returns the hit point (model coordinates) and face index. */
  pick(clientX: number, clientY: number): { point: Vec3; face: number } | null {
    if (!this.figMesh) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const targets = [this.figMesh];
    if (this.baseMesh && this.baseMesh.visible && !this.baseCut) targets.push(this.baseMesh);
    const hit = rc.intersectObjects(targets, false)[0];
    if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return null;
    const local = this.group.worldToLocal(hit.point.clone());
    const which = hit.object === this.figMesh ? 0 : 1;
    return { point: [local.x, local.y, local.z], face: this.localToFace[which][hit.faceIndex] };
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }
}
