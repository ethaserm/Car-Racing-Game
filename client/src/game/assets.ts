import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Root node names of client/public/models/props.glb (origin at ground centre, metres, Y-up). */
export const PROP_NAMES = [
  'pine_a', 'pine_b', 'palm_a', 'palm_b', 'broadleaf_a', 'broadleaf_b', 'bush_a', 'rock_a', 'rock_b', 'rock_c', 'cliff_a',
  'grass_a', 'grass_b', 'flowers_a', 'balloon_a', 'balloon_b', 'stall_a', 'house_a', 'gate', 'barrier_seg', 'kerb_seg',
  'post_a', 'cloud_a',
] as const;
export type PropName = (typeof PROP_NAMES)[number];

/** One drawable piece of a prop: geometry already in prop-local space (origin at ground centre). */
export interface PropPart { geometry: THREE.BufferGeometry; material: THREE.Material }
export interface PropTemplate { name: PropName; parts: PropPart[]; box: THREE.Box3; fromGlb: boolean }

export interface Assets {
  prop(name: PropName): PropTemplate;
  /** Fresh Object3D built from the template (for the few non-instanced props such as balloons). */
  object(name: PropName): THREE.Group;
  /** Names that came from props.glb (the rest are procedural fallbacks). */
  readonly glbNames: PropName[];
}

// Rough expected heights (m); GLB nodes far outside 1/3x..3x of this get normalised.
const EXPECTED_H: Record<PropName, number> = {
  pine_a: 8, pine_b: 8, palm_a: 7, palm_b: 7, broadleaf_a: 6, broadleaf_b: 6, bush_a: 1.2, rock_a: 1.2, rock_b: 1.2, rock_c: 1.2,
  cliff_a: 7, grass_a: 0.5, grass_b: 0.6, flowers_a: 0.45, balloon_a: 12, balloon_b: 12, stall_a: 3, house_a: 6, gate: 7,
  barrier_seg: 0.8, kerb_seg: 0.12, post_a: 1.2, cloud_a: 8,
};

// ---------------------------------------------------------------- procedural fallbacks

const VC = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
const GLB_VC = new THREE.MeshLambertMaterial({ vertexColors: true });
const VC_CLOUD =new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: new THREE.Color('#FFE6CC'), emissiveIntensity: 0.45 });

type Col = THREE.ColorRepresentation | ((centroid: THREE.Vector3, normal: THREE.Vector3) => THREE.Color);

/** Deterministic, position-keyed vertex jitter, so duplicated seam vertices move together. */
function jitter(geo: THREE.BufferGeometry, amt: number, seed = 1): THREE.BufferGeometry {
  const p = geo.attributes.position as THREE.BufferAttribute;
  const h = (x: number, y: number, z: number, k: number) => {
    const s = Math.sin(Math.round(x * 100) * 12.9898 + Math.round(y * 100) * 78.233 + Math.round(z * 100) * 37.719 + k * 19.19 + seed) * 43758.5453;
    return (s - Math.floor(s)) * 2 - 1;
  };
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    p.setXYZ(i, x + h(x, y, z, 1) * amt, y + h(x, y, z, 2) * amt, z + h(x, y, z, 3) * amt);
  }
  return geo;
}

class Builder {
  private geos: THREE.BufferGeometry[] = [];
  constructor(private material: THREE.Material = VC) {}
  add(geo: THREE.BufferGeometry, col: Col, pos: [number, number, number] = [0, 0, 0], rot: [number, number, number] = [0, 0, 0], scl: [number, number, number] = [1, 1, 1]): this {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(...scl));
    const g = (geo.index ? geo.toNonIndexed() : geo.clone());
    g.applyMatrix4(m);
    for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
    const p = g.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(p.count * 3);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cen = new THREE.Vector3(), n = new THREE.Vector3();
    const fixed = typeof col === 'function' ? null : new THREE.Color(col);
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
      cen.copy(a).add(b).add(c).multiplyScalar(1 / 3);
      n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
      const cc = fixed ?? (col as (c: THREE.Vector3, n: THREE.Vector3) => THREE.Color)(cen, n);
      for (let j = 0; j < 3; j++) { colors[(i + j) * 3] = cc.r; colors[(i + j) * 3 + 1] = cc.g; colors[(i + j) * 3 + 2] = cc.b; }
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.geos.push(g);
    return this;
  }
  group(): THREE.Group {
    const geo = mergeGeometries(this.geos)!;
    geo.computeVertexNormals();
    const grp = new THREE.Group();
    grp.add(new THREE.Mesh(geo, this.material));
    return grp;
  }
}

const C = (hex: string) => new THREE.Color(hex);
const shade = (hex: string, k: number) => C(hex).multiplyScalar(k);

function pine(dark: boolean): THREE.Group {
  const g = new Builder();
  const leaf = dark ? '#3E8A4F' : '#4F9E4E';
  g.add(new THREE.CylinderGeometry(0.22, 0.32, 1.8, 5), '#8A5A3C', [0, 0.9, 0]);
  const tiers: [number, number, number][] = dark ? [[2.3, 3.0, 2.6], [1.8, 2.7, 4.1], [1.25, 2.4, 5.5], [0.7, 1.8, 6.7]] : [[2.6, 3.2, 2.7], [1.9, 2.8, 4.3], [1.2, 2.4, 5.8]];
  tiers.forEach(([r, h, y], i) => g.add(jitter(new THREE.ConeGeometry(r, h, 7), 0.12, i), (_c, n) => shade(leaf, 0.92 + n.y * 0.12 + (i % 2) * 0.04), [0, y, 0], [0, i * 0.7, 0]));
  return g.group();
}

function palm(variant: number): THREE.Group {
  const g = new Builder();
  const lean = variant ? -0.12 : 0.1;
  let x = 0, y = 0;
  for (let i = 0; i < 6; i++) {
    const r = 0.24 - i * 0.015;
    g.add(new THREE.CylinderGeometry(r * 0.85, r, 1.15, 6), i % 2 ? '#B08356' : '#9C7148', [x, y + 0.57, 0], [0, 0, -lean * (1 + i * 0.25)]);
    x += Math.sin(lean * (1 + i * 0.25)) * 1.15; y += Math.cos(lean * (1 + i * 0.25)) * 1.15;
  }
  const leafGeo = new THREE.BoxGeometry(0.85, 0.06, 3.4); leafGeo.translate(0, 0, 1.7);
  const leafGeo2 = new THREE.ConeGeometry(0.42, 1.2, 4); leafGeo2.rotateX(Math.PI / 2); leafGeo2.translate(0, 0, 3.9);
  for (let k = 0; k < 7; k++) {
    const yaw = (k / 7) * Math.PI * 2 + variant * 0.4, droop = 0.35 + (k % 2) * 0.25;
    const col = k % 2 ? '#5FA544' : '#71B84C';
    const lg = leafGeo.clone().rotateX(droop).rotateY(yaw).translate(x, y, 0);
    const lt = leafGeo2.clone().rotateX(droop + 0.25).rotateY(yaw).translate(x, y - 0.3, 0);
    g.add(lg, col); g.add(lt, col);
  }
  for (let k = 0; k < 3; k++) g.add(new THREE.IcosahedronGeometry(0.2, 0), '#6E4A2E', [x + Math.cos(k * 2) * 0.3, y - 0.3, Math.sin(k * 2) * 0.3]);
  return g.group();
}

function broadleaf(golden: boolean): THREE.Group {
  const g = new Builder();
  const base = golden ? '#E8A93F' : '#7CBE4F';
  g.add(new THREE.CylinderGeometry(0.25, 0.38, 2.6, 6), '#8A5A3C', [0, 1.3, 0]);
  g.add(new THREE.CylinderGeometry(0.1, 0.14, 1.4, 5), '#8A5A3C', [0.5, 2.5, 0], [0, 0, -0.7]);
  const blobs: [number, number, number, number][] = [[0, 4.1, 0, 2.1], [1.2, 3.6, 0.6, 1.5], [-1.1, 3.7, -0.4, 1.55], [0.2, 5.0, -0.3, 1.4], [-0.3, 3.5, 1.1, 1.3]];
  blobs.forEach(([x, y, z, r], i) => g.add(jitter(new THREE.IcosahedronGeometry(r, 0), 0.15, i), (_c, n) => shade(base, 0.86 + n.y * 0.16 + (i % 2) * 0.05), [x, y, z], [i, i * 2, 0]));
  return g.group();
}

function bush(): THREE.Group {
  const g = new Builder();
  g.add(new THREE.IcosahedronGeometry(0.85, 0), (_c, n) => shade('#6BAE48', 0.9 + n.y * 0.15), [0, 0.6, 0], [0, 0, 0], [1.2, 0.85, 1.1]);
  g.add(new THREE.IcosahedronGeometry(0.6, 0), (_c, n) => shade('#7CBE4F', 0.9 + n.y * 0.15), [0.7, 0.45, 0.3], [1, 0, 0]);
  g.add(new THREE.IcosahedronGeometry(0.55, 0), (_c, n) => shade('#5FA544', 0.9 + n.y * 0.15), [-0.6, 0.4, -0.2], [0, 1, 0]);
  return g.group();
}

function rock(v: number): THREE.Group {
  const g = new Builder();
  const col = ['#CDBBA0', '#BFAE94', '#D8C7A6'][v];
  const geo = v === 0 ? new THREE.DodecahedronGeometry(0.9, 0) : v === 1 ? new THREE.IcosahedronGeometry(1, 0) : new THREE.OctahedronGeometry(1, 1);
  const s: [number, number, number] = v === 0 ? [1.3, 0.75, 1] : v === 1 ? [1, 0.65, 1.4] : [0.8, 1.1, 0.9];
  g.add(jitter(geo, 0.12, v), (_c, n) => shade(col, 0.82 + n.y * 0.2), [0, 0.35 * s[1], 0], [0, v, 0], s);
  return g.group();
}

function cliff(): THREE.Group {
  const g = new Builder();
  const rockCol = (c: THREE.Vector3, n: THREE.Vector3) => (n.y > 0.75 && c.y > 14 ? C('#9BC85A') : shade(c.y > 9 ? '#D39A70' : '#BF845E', 0.88 + Math.abs(n.x) * 0.12));
  g.add(jitter(new THREE.CylinderGeometry(6.5, 9, 18, 8, 3), 1.1, 3), rockCol, [0, 9, 0]);
  g.add(jitter(new THREE.CylinderGeometry(4, 6, 11, 7, 2), 0.8, 5), rockCol, [6, 5.5, 3]);
  return g.group();
}

function grass(tall: boolean): THREE.Group {
  const g = new Builder();
  const col = tall ? '#A6D05C' : '#8DBE4E';
  const n = 5, h = tall ? 0.7 : 0.5;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    g.add(new THREE.ConeGeometry(0.07, h * (0.75 + (i % 3) * 0.15), 3), shade(col, 0.92 + (i % 2) * 0.12), [Math.cos(a) * 0.12, h * 0.4, Math.sin(a) * 0.12], [Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35]);
  }
  return g.group();
}

function flowers(): THREE.Group {
  const g = new Builder();
  const cols = ['#F2543D', '#FFF6E3', '#FFD25A', '#F49AC1', '#FFF6E3'];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.4, r = 0.18 + (i % 2) * 0.1;
    g.add(new THREE.CylinderGeometry(0.015, 0.02, 0.38, 3), '#7DB34A', [Math.cos(a) * r, 0.19, Math.sin(a) * r]);
    g.add(new THREE.OctahedronGeometry(0.09, 0), cols[i], [Math.cos(a) * r, 0.4, Math.sin(a) * r]);
  }
  for (let i = 0; i < 3; i++) g.add(new THREE.ConeGeometry(0.06, 0.3, 3), '#8DBE4E', [Math.cos(i * 2) * 0.08, 0.15, Math.sin(i * 2) * 0.08]);
  return g.group();
}

function balloon(v: number): THREE.Group {
  const g = new Builder();
  const [c1, c2] = v ? ['#FFD25A', '#F2543D'] : ['#F2543D', '#FFF6E3'];
  const env = new THREE.IcosahedronGeometry(4, 1);
  env.scale(1, 1.15, 1);
  g.add(env, (c) => (Math.floor(((Math.atan2(c.z, c.x) + Math.PI) / (Math.PI * 2)) * 8) % 2 ? C(c1) : C(c2)), [0, 9.2, 0]);
  g.add(new THREE.CylinderGeometry(1.4, 0.8, 1.6, 8), c1, [0, 5.0, 0]);
  for (const [x, z] of [[-0.55, -0.55], [0.55, -0.55], [-0.55, 0.55], [0.55, 0.55]]) g.add(new THREE.BoxGeometry(0.05, 2.6, 0.05), '#6E4A2E', [x * 1.4, 3.3, z * 1.4], [z * 0.25, 0, -x * 0.25]);
  g.add(new THREE.BoxGeometry(1.2, 1.0, 1.2), '#A8754A', [0, 1.6, 0]);
  return g.group();
}

function stall(): THREE.Group {
  const g = new Builder();
  g.add(new THREE.BoxGeometry(3.2, 1.0, 1.3), '#C88B5A', [0, 0.5, 0.2]);
  g.add(new THREE.BoxGeometry(3.3, 0.12, 1.4), '#FFF6E3', [0, 1.06, 0.2]);
  for (const x of [-1.5, 1.5]) for (const z of [-0.5, 0.8]) g.add(new THREE.BoxGeometry(0.12, 2.6, 0.12), '#8A5A3C', [x, 1.3, z]);
  for (let i = 0; i < 6; i++) g.add(new THREE.BoxGeometry(3.3 / 6, 0.1, 2.0), i % 2 ? '#FFF6E3' : '#F2543D', [-1.65 + 3.3 / 12 + (i * 3.3) / 6, 2.6, 0.3], [0.25, 0, 0]);
  for (let i = 0; i < 4; i++) g.add(new THREE.IcosahedronGeometry(0.18, 0), ['#FFD25A', '#F2543D', '#7CBE4F', '#F49AC1'][i], [-1.1 + i * 0.7, 1.25, 0.4]);
  return g.group();
}

function house(): THREE.Group {
  const g = new Builder();
  g.add(new THREE.BoxGeometry(5, 3.2, 4.2), (_c, n) => shade('#FFF1DA', 0.94 + Math.abs(n.z) * 0.06), [0, 1.6, 0]);
  const roof = new THREE.ConeGeometry(4.1, 2.3, 4); roof.rotateY(Math.PI / 4); roof.scale(1.0, 1, 0.84);
  g.add(roof, '#F2543D', [0, 4.35, 0]);
  g.add(new THREE.BoxGeometry(0.6, 1.4, 0.6), '#D9C3A0', [1.4, 4.6, -0.6]);
  g.add(new THREE.BoxGeometry(1.0, 1.9, 0.1), '#A86A45', [0, 0.95, 2.12]);
  for (const x of [-1.6, 1.6]) g.add(new THREE.BoxGeometry(0.9, 0.8, 0.1), '#8FC6D8', [x, 1.9, 2.12]);
  for (const z of [-0.9, 0.9]) g.add(new THREE.BoxGeometry(0.1, 0.8, 0.9), '#8FC6D8', [2.52, 1.9, z]);
  g.add(new THREE.BoxGeometry(5.2, 0.25, 4.4), '#E0C9A0', [0, 0.12, 0]);
  return g.group();
}

function gate(): THREE.Group {
  const g = new Builder();
  const half = 11.5;
  for (const s of [-1, 1]) {
    g.add(new THREE.BoxGeometry(1.1, 6.4, 1.1), '#F2543D', [s * half, 3.2, 0]);
    g.add(new THREE.BoxGeometry(1.3, 0.4, 1.3), '#FFF6E3', [s * half, 6.5, 0]);
    g.add(new THREE.BoxGeometry(1.4, 0.6, 1.4), '#FFF6E3', [s * half, 0.3, 0]);
  }
  g.add(new THREE.BoxGeometry(half * 2 + 1.1, 1.3, 0.5), '#FFF6E3', [0, 5.7, 0]);
  const n = 24, w = (half * 2) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++)
    g.add(new THREE.BoxGeometry(w, 0.32, 0.56), (i + j) % 2 ? '#2B2B3A' : '#FFFFFF', [-half + w / 2 + i * w, 4.86 - j * 0.32, 0]);
  for (let i = 0; i < 9; i++) g.add(new THREE.ConeGeometry(0.35, 0.7, 3), i % 2 ? '#FFD25A' : '#F2543D', [-half + 1.5 + i * 2.5, 6.7, 0], [Math.PI, 0, 0]);
  return g.group();
}

function barrier(): THREE.Group {
  const g = new Builder();
  for (let i = 0; i < 4; i++) g.add(new THREE.BoxGeometry(0.5, 0.65, 1.0), i % 2 ? '#FFF6E3' : '#F2543D', [0, 0.33, -1.5 + i]);
  g.add(new THREE.BoxGeometry(0.62, 0.12, 4.0), '#FFF6E3', [0, 0.71, 0]);
  return g.group();
}

function kerb(): THREE.Group {
  const g = new Builder();
  g.add(new THREE.BoxGeometry(1.0, 0.1, 1.0), '#F2543D', [0, 0.05, -0.5]);
  g.add(new THREE.BoxGeometry(1.0, 0.1, 1.0), '#FFF6E3', [0, 0.05, 0.5]);
  return g.group();
}

function post(): THREE.Group {
  const g = new Builder();
  g.add(new THREE.BoxGeometry(0.18, 1.1, 0.18), '#FFF6E3', [0, 0.55, 0]);
  g.add(new THREE.BoxGeometry(0.22, 0.25, 0.22), '#F2543D', [0, 1.0, 0]);
  return g.group();
}

function cloud(): THREE.Group {
  const g = new Builder(VC_CLOUD);
  const col = (c: THREE.Vector3, n: THREE.Vector3) => (n.y < -0.2 ? C('#FFD8C2') : c.y < 2 ? C('#FFE9DA') : C('#FFFBF4'));
  const blobs: [number, number, number, number][] = [[0, 4, 0, 6], [6.5, 3, 1, 4.6], [-6.5, 3, -0.5, 4.8], [2.5, 6.5, -1, 4.2], [-11, 2, 1, 3], [11, 2, -1, 3]];
  blobs.forEach(([x, y, z, r], i) => g.add(jitter(new THREE.IcosahedronGeometry(r, 1), r * 0.08, i), col, [x, y, z], [0, i, 0], [1, 0.75, 0.85]));
  return g.group();
}

const FALLBACKS: Record<PropName, () => THREE.Group> = {
  pine_a: () => pine(false), pine_b: () => pine(true), palm_a: () => palm(0), palm_b: () => palm(1),
  broadleaf_a: () => broadleaf(false), broadleaf_b: () => broadleaf(true), bush_a: bush,
  rock_a: () => rock(0), rock_b: () => rock(1), rock_c: () => rock(2), cliff_a: cliff,
  grass_a: () => grass(false), grass_b: () => grass(true), flowers_a: flowers,
  balloon_a: () => balloon(0), balloon_b: () => balloon(1), stall_a: stall, house_a: house, gate,
  barrier_seg: barrier, kerb_seg: kerb, post_a: post, cloud_a: cloud,
};

// ---------------------------------------------------------------- templates

/** Collapse an object hierarchy into prop-local parts, merging meshes that share a material. */
function toTemplate(name: PropName, root: THREE.Object3D, fromGlb: boolean): PropTemplate {
  root.updateWorldMatrix(true, true);
  const origin = new THREE.Vector3().setFromMatrixPosition(root.matrixWorld);
  const toLocal = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const g = mesh.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(toLocal, mesh.matrixWorld));
    const list = byMat.get(mesh.material) ?? [];
    list.push(g); byMat.set(mesh.material, list);
  });
  const parts: PropPart[] = [];
  if (fromGlb) {
    // Bake plain-colour materials into vertex colours so the whole prop is one draw call.
    const baked: THREE.BufferGeometry[] = [];
    for (const [material, geos] of [...byMat]) {
      const m = material as THREE.MeshStandardMaterial;
      const plain = !m.map && !m.transparent && m.opacity >= 1 && (!m.emissive || m.emissive.getHex() === 0) && m.color;
      if (!plain) continue;
      for (const src of geos) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', src.attributes.position);
        if (src.attributes.normal) g.setAttribute('normal', src.attributes.normal);
        if (src.index) g.setIndex(src.index);
        const flat = g.index ? g.toNonIndexed() : g;
        if (!flat.attributes.normal) flat.computeVertexNormals();
        const n = flat.attributes.position.count, col = new Float32Array(n * 3);
        const vc = src.attributes.color as THREE.BufferAttribute | undefined;
        for (let i = 0; i < n; i++) {
          col[i * 3] = m.color.r * (vc && !src.index ? vc.getX(i) : 1);
          col[i * 3 + 1] = m.color.g * (vc && !src.index ? vc.getY(i) : 1);
          col[i * 3 + 2] = m.color.b * (vc && !src.index ? vc.getZ(i) : 1);
        }
        flat.setAttribute('color', new THREE.BufferAttribute(col, 3));
        baked.push(flat);
      }
      byMat.delete(material);
    }
    const merged = baked.length ? mergeGeometries(baked) : null;
    if (merged) parts.push({ geometry: merged, material: GLB_VC });
  }
  for (const [material, geos] of byMat) {
    let merged: THREE.BufferGeometry | null = null;
    if (geos.length > 1) {
      const anyNonIndexed = geos.some((g) => !g.index);
      try { merged = mergeGeometries(anyNonIndexed ? geos.map((g) => (g.index ? g.toNonIndexed() : g)) : geos); } catch { merged = null; }
    }
    if (merged) parts.push({ geometry: merged, material });
    else for (const geometry of geos) parts.push({ geometry, material });
  }
  const box = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox!); }
  if (fromGlb && !box.isEmpty()) {
    // Defensive scale normalisation if the exported node is wildly off-scale.
    const h = box.max.y - box.min.y, want = EXPECTED_H[name];
    if (h > 0 && (h < want / 3 || h > want * 3)) {
      const k = want / h;
      for (const p of parts) p.geometry.scale(k, k, k);
      box.min.multiplyScalar(k); box.max.multiplyScalar(k);
    }
  }
  return { name, parts, box, fromGlb };
}

function findNode(scene: THREE.Object3D, name: string): THREE.Object3D | null {
  const exact = scene.getObjectByName(name);
  if (exact) return exact;
  let found: THREE.Object3D | null = null;
  const lower = name.toLowerCase();
  scene.traverse((o) => {
    if (found) return;
    const n = o.name.toLowerCase();
    if (n === lower || n.startsWith(lower + '.') || n.startsWith(lower + '_0') || n === lower.replace('_', '')) found = o;
  });
  return found;
}

let assetsPromise: Promise<Assets> | null = null;

/**
 * Loads props.glb once per page and caches the resulting templates across game sessions (quick restart and
 * track switches never re-download or rebuild them). Template geometries/materials are shared and must not be
 * disposed by a session.
 */
export function loadAssets(): Promise<Assets> {
  if (!assetsPromise) assetsPromise = buildAssets().catch((err) => { assetsPromise = null; throw err; });
  return assetsPromise;
}

async function buildAssets(): Promise<Assets> {
  let gltfScene: THREE.Object3D | null = null;
  try {
    const gltf = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/props.glb`);
    gltfScene = gltf.scene;
  } catch (err) {
    console.info('[assets] props.glb not available, using procedural props', err instanceof Error ? err.message : err);
  }
  const templates = new Map<PropName, PropTemplate>();
  const glbNames: PropName[] = [];
  for (const name of PROP_NAMES) {
    const node = gltfScene ? findNode(gltfScene, name) : null;
    let t: PropTemplate | null = null;
    if (node) {
      t = toTemplate(name, node, true);
      if (t.parts.length === 0) t = null; else glbNames.push(name);
    }
    templates.set(name, t ?? toTemplate(name, FALLBACKS[name](), false));
  }
  if (gltfScene) console.info(`[assets] props.glb: ${glbNames.length}/${PROP_NAMES.length} nodes`, PROP_NAMES.filter((n) => !glbNames.includes(n)));
  return {
    glbNames,
    prop: (name) => templates.get(name)!,
    object(name) {
      const g = new THREE.Group();
      for (const p of templates.get(name)!.parts) { const m = new THREE.Mesh(p.geometry, p.material); m.castShadow = true; g.add(m); }
      return g;
    },
  };
}
