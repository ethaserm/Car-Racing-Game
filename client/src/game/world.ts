import * as THREE from 'three';
import { track, trackAt, ROAD_LENGTH, ROAD_WIDTH, WALL_HALF, STEP } from './track';
import type { Assets, PropName, PropTemplate } from './assets';

// ============================================================================ palette (Golden Hour)
export const PALETTE = {
  skyTop: '#F08A6C', skyMid: '#F7A57C', horizon: '#FFE29A', fog: '#FBD69C',
  meadow: '#B2D463', meadow2: '#9BC85A', dry: '#CDD67A', meadowDark: '#84B552',
  road: '#E8D9AE', roadDark: '#D3C293', sand: '#EED9A2', verge: '#C9D97A', rock: '#CF9A72', rockDark: '#A8714F',
  sea: '#4FBFC4', shallow: '#93D9C8', coral: '#F2543D', cream: '#FFF6E3', sun: '#FFE6C8', sunGlow: '#FFF0C8',
};
const SUN_DIR = new THREE.Vector3(0.74, 0.48, 0.5).normalize();
const BARRIER_OFFSET = WALL_HALF + 1.0; // car centre is clamped at WALL_HALF; +~half car width so the body kisses the barrier
const KERB_OFFSET = ROAD_WIDTH / 2 + 0.5;
const SMALL_RANGE = 170; // m, draw distance for grass/flower tiles (tile centre to camera)

// ============================================================================ helpers
const C = (c: THREE.ColorRepresentation) => new THREE.Color(c);
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise(seed: number) {
  const r = rng(seed);
  const perm = new Uint16Array(512), vals = new Float32Array(256);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  for (let i = 0; i < 256; i++) vals[i] = r();
  const v = (x: number, y: number) => vals[perm[(x & 255) + perm[y & 255]]];
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf);
    const a = v(xi, yi), b = v(xi + 1, yi), c = v(xi, yi + 1), d = v(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
  };
  const fbm = (x: number, y: number, oct = 4) => {
    let s = 0, amp = 0.5, norm = 0;
    for (let i = 0; i < oct; i++) { s += noise(x, y) * amp; norm += amp; amp *= 0.5; x = x * 2.03 + 17.1; y = y * 2.03 - 9.7; }
    return s / norm;
  };
  return { noise, fbm };
}
const N1 = makeNoise(7), N2 = makeNoise(99), N3 = makeNoise(2024);

// ============================================================================ track distance field
const TN = track.length;
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (const p of track) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
const CX = (minX + maxX) / 2, CZ = (minZ + maxZ) / 2;

const DF_RES = 4, DF_PAD = 320;
const DF_X0 = minX - DF_PAD, DF_Z0 = minZ - DF_PAD;
const DF_NX = Math.ceil((maxX - minX + DF_PAD * 2) / DF_RES) + 1, DF_NZ = Math.ceil((maxZ - minZ + DF_PAD * 2) / DF_RES) + 1;
let DF: Float32Array | null = null;

function buildDF() {
  const df = new Float32Array(DF_NX * DF_NZ);
  const tx = new Float32Array(TN), tz = new Float32Array(TN);
  for (let i = 0; i < TN; i++) { tx[i] = track[i].x; tz[i] = track[i].z; }
  for (let j = 0; j < DF_NZ; j++) {
    const z = DF_Z0 + j * DF_RES;
    for (let i = 0; i < DF_NX; i++) {
      const x = DF_X0 + i * DF_RES;
      let best = Infinity;
      for (let k = 0; k < TN; k++) { const dx = tx[k] - x, dz = tz[k] - z, d = dx * dx + dz * dz; if (d < best) best = d; }
      df[j * DF_NX + i] = Math.sqrt(best);
    }
  }
  DF = df;
}

/** Approximate distance from (x,z) to the track centreline. */
function trackDist(x: number, z: number): number {
  const fx = (x - DF_X0) / DF_RES, fz = (z - DF_Z0) / DF_RES;
  if (DF && fx >= 0 && fz >= 0 && fx < DF_NX - 1 && fz < DF_NZ - 1) {
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, o = j * DF_NX + i;
    const a = DF[o], b = DF[o + 1], c = DF[o + DF_NX], d = DF[o + DF_NX + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  let best = Infinity;
  for (let k = 0; k < TN; k += 6) best = Math.min(best, (track[k].x - x) ** 2 + (track[k].z - z) ** 2);
  return Math.sqrt(best);
}

// ============================================================================ height function
const VILLAGE = { x: 50, z: -4, r: 46 };
const shoreX = (z: number) => 118 + (N2.fbm(z * 0.004 + 3, 1.7, 3) - 0.5) * 80 + 0.00022 * (z + 20) ** 2;
const SEA_Y = -1.2;

function heightAt(x: number, z: number, d = trackDist(x, z)): number {
  const e = x - shoreX(z);
  let h = (N1.fbm(x * 0.011, z * 0.011, 3) - 0.5) * 2 * (1.2 + 5 * ss(20, 220, d));
  h += Math.max(0, N2.fbm(x * 0.0045 + 7, z * 0.0045 - 3, 3) - 0.36) * 2.2 * 70 * ss(70, 380, d);
  const ridge = 1 - Math.abs(N3.noise(x * 0.0024 + 3, z * 0.0024 + 9) * 2 - 1);
  h += ridge ** 5 * 230 * ss(330, 720, d);
  h = Math.max(h, -0.9);
  const inland = 1 - ss(-170, -25, e);
  h = h * inland + 0.35 - 0.075 * Math.max(0, e + 22);
  h = Math.max(h, -9);
  const vk = 1 - ss(VILLAGE.r - 8, VILLAGE.r + 22, Math.hypot(x - VILLAGE.x, z - VILLAGE.z));
  h += (0.3 - h) * vk;
  const k = ss(WALL_HALF + 1.5, WALL_HALF + 30, d);
  return -0.06 + (h + 0.06) * k;
}

// ============================================================================ terrain mesh
interface Terrain { mesh: THREE.Mesh; groundAt(x: number, z: number): number }

function axis(centre: number): number[] {
  const out: number[] = [0];
  let x = 0, step = 5;
  while (x < 1550) { x += step; out.push(x); if (x > 250) step *= 1.075; }
  const neg = out.slice(1).map((v) => -v).reverse();
  return [...neg, ...out].map((v) => v + centre);
}

function buildTerrain(): Terrain {
  const xs = axis(CX + 40), zs = axis(CZ);
  const nx = xs.length, nz = zs.length;
  const H = new Float32Array(nx * nz), D = new Float32Array(nx * nz);
  const jr = makeNoise(31);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = xs[i], z = zs[j], d = trackDist(x, z);
    D[j * nx + i] = d;
    H[j * nx + i] = heightAt(x, z, d) + (jr.noise(x * 0.9, z * 0.9) - 0.5) * 0.5 * ss(16, 50, d);
  }
  const quads = (nx - 1) * (nz - 1);
  const pos = new Float32Array(quads * 18), col = new Float32Array(quads * 18);
  const P = {
    meadow: C(PALETTE.meadow), meadow2: C(PALETTE.meadow2), dry: C(PALETTE.dry), dark: C(PALETTE.meadowDark), verge: C(PALETTE.verge),
    sand: C(PALETTE.sand), rock: C(PALETTE.rock), rockDark: C(PALETTE.rockDark), shallow: C(PALETTE.shallow), deep: C('#5DBFB8'),
  };
  const fr = rng(5);
  const tmp = new THREE.Color(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  let o = 0;
  const emit = (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number) => {
    a.set(xs[i0], H[j0 * nx + i0], zs[j0]); b.set(xs[i1], H[j1 * nx + i1], zs[j1]); c.set(xs[i2], H[j2 * nx + i2], zs[j2]);
    n.subVectors(b, a).cross(c.clone().sub(a)).normalize();
    const cx = (a.x + b.x + c.x) / 3, cz = (a.z + b.z + c.z) / 3, ch = (a.y + b.y + c.y) / 3;
    const d = (D[j0 * nx + i0] + D[j1 * nx + i1] + D[j2 * nx + i2]) / 3;
    const e = cx - shoreX(cz);
    // meadow base with large soft patches
    tmp.copy(P.meadow).lerp(P.meadow2, ss(0.35, 0.65, N1.fbm(cx * 0.018, cz * 0.018, 3)));
    tmp.lerp(P.dry, ss(0.58, 0.72, N2.noise(cx * 0.009 + 11, cz * 0.009)) * 0.8);
    tmp.lerp(P.dark, ss(15, 70, ch) * 0.7);
    // sandy verge patches next to the road
    const vergeK = (1 - ss(WALL_HALF + 1, WALL_HALF + 7 + N3.noise(cx * 0.05, cz * 0.05) * 8, d)) * (0.15 + 0.6 * ss(0.45, 0.62, N3.noise(cx * 0.03 + 5, cz * 0.03)));
    tmp.lerp(P.verge, vergeK);
    // darker ground at the foot of the ridges
    const ridge = 1 - Math.abs(N3.noise(cx * 0.0024 + 3, cz * 0.0024 + 9) * 2 - 1);
    tmp.multiplyScalar(1 - ss(0.75, 0.95, ridge) * (1 - ss(5, 50, ch)) * 0.25 * ss(300, 450, d));
    // rock on steep faces
    tmp.lerp(n.y < 0.62 ? P.rockDark : P.rock, ss(0.86, 0.7, n.y));
    // beach and shallows
    tmp.lerp(P.sand, ss(-48, -26, e));
    if (ch < SEA_Y + 0.3) tmp.copy(P.shallow).lerp(P.deep, ss(-1, -6, ch));
    tmp.multiplyScalar(0.95 + fr() * 0.08);
    for (const v of [a, b, c]) { pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z; col[o] = tmp.r; col[o + 1] = tmp.g; col[o + 2] = tmp.b; o += 3; }
  };
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    if ((i + j) % 2 === 0) { emit(i, j, i + 1, j + 1, i + 1, j); emit(i, j, i, j + 1, i + 1, j + 1); }
    else { emit(i, j, i, j + 1, i + 1, j); emit(i + 1, j, i, j + 1, i + 1, j + 1); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  mesh.receiveShadow = true;
  mesh.name = 'terrain';

  const find = (arr: number[], v: number) => {
    let lo = 0, hi = arr.length - 2;
    if (v <= arr[0]) return 0;
    if (v >= arr[hi]) return hi;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (arr[m] <= v) lo = m; else hi = m - 1; }
    return lo;
  };
  const groundAt = (x: number, z: number) => {
    const i = find(xs, x), j = find(zs, z);
    const fu = Math.min(1, Math.max(0, (x - xs[i]) / (xs[i + 1] - xs[i]))), fv = Math.min(1, Math.max(0, (z - zs[j]) / (zs[j + 1] - zs[j])));
    const h00 = H[j * nx + i], h10 = H[j * nx + i + 1], h01 = H[(j + 1) * nx + i], h11 = H[(j + 1) * nx + i + 1];
    if ((i + j) % 2 === 0) return fu > fv ? h00 + fu * (h10 - h00) + fv * (h11 - h10) : h00 + fv * (h01 - h00) + fu * (h11 - h01);
    return fu + fv < 1 ? h00 + fu * (h10 - h00) + fv * (h01 - h00) : h11 + (1 - fu) * (h01 - h11) + (1 - fv) * (h10 - h11);
  };
  return { mesh, groundAt };
}

// ============================================================================ sky, sea, lights
function buildSky(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: { value: C(PALETTE.skyTop) }, mid: { value: C(PALETTE.skyMid) }, horizon: { value: C(PALETTE.horizon) }, ground: { value: C(PALETTE.fog) },
      sunDir: { value: SUN_DIR.clone() }, sunCol: { value: C(PALETTE.sunGlow) },
    },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() { vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */`
      uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 ground; uniform vec3 sunDir; uniform vec3 sunCol;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float y = d.y;
        vec3 col = mix(horizon, mid, smoothstep(0.01, 0.16, y));
        col = mix(col, top * 0.92, smoothstep(0.12, 0.55, y));
        col = mix(col, ground, smoothstep(0.0, -0.06, y));
        float s = max(dot(d, sunDir), 0.0);
        col += sunCol * (pow(s, 5.0) * 0.28 + pow(s, 48.0) * 0.45);
        col = mix(col, sunCol * 3.2, smoothstep(0.9986, 0.9992, s));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1300, 40, 20), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  sky.name = 'sky';
  return sky;
}

function buildSea(): { mesh: THREE.Mesh; uniforms: { uTime: { value: number } } } {
  const geo = new THREE.PlaneGeometry(3400, 4400, 90, 110);
  geo.rotateX(-Math.PI / 2);
  const uniforms = { uTime: { value: 0 } };
  const mat = new THREE.MeshStandardMaterial({ color: PALETTE.sea, roughness: 0.32, metalness: 0.05, flatShading: true, transparent: true, opacity: 0.86 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      transformed.y += sin(position.x * 0.09 + uTime * 0.9) * 0.22 + cos(position.z * 0.07 + uTime * 0.7) * 0.25 + sin((position.x + position.z) * 0.13 + uTime * 1.3) * 0.1;`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(shoreX(CZ) + 1600, SEA_Y, CZ);
  mesh.receiveShadow = true;
  mesh.name = 'sea';
  return { mesh, uniforms };
}

// ============================================================================ road
function roadTexture(): THREE.CanvasTexture {
  const W = 512, Hh = 1024, LEN = 25; // 12 m across, 25 m along
  const cv = document.createElement('canvas'); cv.width = W; cv.height = Hh;
  const g = cv.getContext('2d')!;
  const r = rng(77);
  const px = (l: number) => ((l + ROAD_WIDTH / 2) / ROAD_WIDTH) * W, py = (s: number) => (s / LEN) * Hh;
  g.fillStyle = PALETTE.road; g.fillRect(0, 0, W, Hh);
  // large soft blotches
  for (let i = 0; i < 40; i++) {
    const x = r() * W, y = r() * Hh, rad = 30 + r() * 90;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    const light = r() < 0.5;
    gr.addColorStop(0, light ? 'rgba(250,240,212,0.22)' : 'rgba(205,188,145,0.06)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    for (const oy of [-Hh, 0, Hh]) { g.save(); g.translate(0, oy); g.fillRect(x - rad, y - rad, rad * 2, rad * 2); g.restore(); }
  }
  // worn racing lines
  for (const l of [-2.6, 2.6]) { g.fillStyle = 'rgba(150,128,90,0.08)'; g.fillRect(px(l - 1.2), 0, px(1.2) - px(-1.2), Hh); }
  // speckle
  for (let i = 0; i < 9000; i++) {
    const v = r();
    g.fillStyle = v < 0.5 ? `rgba(255,248,225,${0.15 + r() * 0.25})` : `rgba(150,128,92,${0.08 + r() * 0.16})`;
    g.fillRect(r() * W, r() * Hh, 1 + r() * 2, 1 + r() * 2);
  }
  // edge shading + lines
  const edge = g.createLinearGradient(0, 0, W, 0);
  edge.addColorStop(0, 'rgba(150,120,80,0.3)'); edge.addColorStop(0.05, 'rgba(150,120,80,0)'); edge.addColorStop(0.95, 'rgba(150,120,80,0)'); edge.addColorStop(1, 'rgba(150,120,80,0.3)');
  g.fillStyle = edge; g.fillRect(0, 0, W, Hh);
  g.fillStyle = PALETTE.cream;
  for (const l of [-(ROAD_WIDTH / 2 - 0.55), ROAD_WIDTH / 2 - 0.55]) g.fillRect(px(l - 0.13), 0, px(0.26) - px(0), Hh);
  // dashed centre line: 3 dashes of 3.2 m per 25 m
  for (let k = 0; k < 3; k++) g.fillRect(px(-0.12), py(k * (LEN / 3) + 1), px(0.24) - px(0), py(3.2));
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function buildRoad(): THREE.Mesh {
  const cols = [-6, -5.2, -4, -2.5, -1, 0, 1, 2.5, 4, 5.2, 6];
  const rows = TN + 1;
  const pos = new Float32Array(rows * cols.length * 3), uv = new Float32Array(rows * cols.length * 2);
  for (let r = 0; r < rows; r++) {
    const p = track[r % TN], s = r * STEP;
    const rx = Math.cos(p.h), rz = -Math.sin(p.h);
    cols.forEach((l, c) => {
      const k = (r * cols.length + c);
      const t = l / (ROAD_WIDTH / 2);
      pos[k * 3] = p.x + rx * l; pos[k * 3 + 1] = 0.02 + 0.035 * (1 - t * t); pos[k * 3 + 2] = p.z + rz * l;
      uv[k * 2] = (l + ROAD_WIDTH / 2) / ROAD_WIDTH; uv[k * 2 + 1] = s / 25;
    });
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols.length - 1; c++) {
    const a = r * cols.length + c, b = a + 1, d = a + cols.length, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // make sure normals face up regardless of winding
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  if (nrm.getY(0) < 0) { for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; geo.setIndex(idx); geo.computeVertexNormals(); }
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: roadTexture() }));
  mesh.receiveShadow = true;
  mesh.name = 'road';
  return mesh;
}

// ============================================================================ instancing
interface InstOpts { cast?: boolean; receive?: boolean; tile?: number; fog?: boolean; material?: (m: THREE.Material) => THREE.Material }

function instance(parent: THREE.Object3D, tpl: PropTemplate, mats: THREE.Matrix4[], o: InstOpts = {}): THREE.InstancedMesh[] {
  if (mats.length === 0) return [];
  const tile = o.tile ?? Infinity;
  const buckets = new Map<string, THREE.Matrix4[]>();
  const v = new THREE.Vector3();
  for (const m of mats) {
    v.setFromMatrixPosition(m);
    const key = Number.isFinite(tile) ? `${Math.floor(v.x / tile)},${Math.floor(v.z / tile)}` : 'all';
    const list = buckets.get(key) ?? [];
    list.push(m); buckets.set(key, list);
  }
  const out: THREE.InstancedMesh[] = [];
  for (const list of buckets.values()) for (const part of tpl.parts) {
    let material = part.material;
    if (o.material) material = o.material(material);
    if (o.fog === false) { material = material.clone(); (material as THREE.MeshLambertMaterial).fog = false; }
    const im = new THREE.InstancedMesh(part.geometry, material, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, m));
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = !!o.cast; im.receiveShadow = o.receive ?? true;
    im.computeBoundingSphere();
    im.name = tpl.name;
    parent.add(im); out.push(im);
  }
  return out;
}

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
function mat4(x: number, y: number, z: number, ry: number, sx: number, sy = sx, sz = sx, rx = 0, rz = 0): THREE.Matrix4 {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}

/** Segments tiled along the track at a lateral offset, each stretched to close the chord between samples. */
function alongTrack(offset: number, every: number, segLen: number, filter: (i: number) => boolean, y = 0): THREE.Matrix4[] {
  const out: THREE.Matrix4[] = [];
  const at = (i: number) => { const p = track[((i % TN) + TN) % TN]; return { x: p.x + Math.cos(p.h) * offset, z: p.z - Math.sin(p.h) * offset }; };
  for (let i = 0; i < TN; i += every) {
    if (!filter(i)) continue;
    const a = at(i), b = at(i + every);
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    out.push(mat4((a.x + b.x) / 2, y, (a.z + b.z) / 2, Math.atan2(b.x - a.x, b.z - a.z), 1, 1, len / segLen));
  }
  return out;
}

// ============================================================================ world
export interface World {
  /** Per-frame: animate balloons/clouds/sea, keep the sky on the camera and the shadow frustum on `focus`. */
  update(t: number, focus: THREE.Vector3, camera: THREE.Camera): void;
  readonly sun: THREE.DirectionalLight;
}

export function buildWorld(scene: THREE.Scene, assets: Assets, opts: { shadows?: boolean; shadowMapSize?: number } = {}): World {
  const t0 = performance.now();
  if (!DF) buildDF();
  const root = new THREE.Group(); root.name = 'world';
  scene.add(root);

  // ---------------------------------------------------------------- atmosphere + light
  const fogCol = C(PALETTE.fog);
  scene.background = fogCol.clone();
  scene.fog = new THREE.Fog(fogCol, 220, 1300);
  const sky = buildSky();
  scene.add(sky);

  const hemi = new THREE.HemisphereLight('#FFF1DE', '#C6DE8E', 1.35);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(PALETTE.sun, 2.3);
  const shadows = opts.shadows ?? true;
  sun.castShadow = shadows;
  sun.shadow.mapSize.set(opts.shadowMapSize ?? 2048, opts.shadowMapSize ?? 2048);
  const SH = 55;
  Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 600 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 3;
  sun.position.copy(SUN_DIR).multiplyScalar(250);
  scene.add(sun, sun.target);

  // ---------------------------------------------------------------- ground, sea, road
  const terrain = buildTerrain();
  root.add(terrain.mesh);
  const sea = buildSea();
  root.add(sea.mesh);
  root.add(buildRoad());
  const groundAt = terrain.groundAt;

  // kerbs on corners (curvature over +/-3 samples), barriers along both walls
  const curv = track.map((_, i) => angDiff(track[(i + 3) % TN].h, track[(i - 3 + TN) % TN].h) / (6 * STEP));
  const kerbMask = curv.map((_, i) => { for (let k = -4; k <= 4; k++) if (Math.abs(curv[(i + k + TN) % TN]) > 0.012) return true; return false; });
  const kerbMats = [...alongTrack(KERB_OFFSET, 1, 2, (i) => kerbMask[i], 0.0), ...alongTrack(-KERB_OFFSET, 1, 2, (i) => kerbMask[i], 0.0)];
  instance(root, assets.prop('kerb_seg'), kerbMats, { receive: true });
  const barMats = [...alongTrack(BARRIER_OFFSET, 2, 4, () => true, -0.05), ...alongTrack(-BARRIER_OFFSET, 2, 4, () => true, -0.05)];
  instance(root, assets.prop('barrier_seg'), barMats, { cast: true, tile: 160 });

  // start / finish gate at s = 0, scaled to span the barriers
  const gateTpl = assets.prop('gate');
  const gw = gateTpl.box.max.x - gateTpl.box.min.x;
  const gk = gw > 0 ? THREE.MathUtils.clamp((BARRIER_OFFSET * 2 + 1.2) / gw, 0.4, 4) : 1;
  const g0 = trackAt(0);
  instance(root, gateTpl, [mat4(g0.x, 0, g0.z, g0.h, gk)], { cast: true });
  // start-line grid stripe painted across the road
  {
    const cv = document.createElement('canvas'); cv.width = 128; cv.height = 16;
    const g = cv.getContext('2d')!;
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#2B2B3A' : '#FFF6E3'; g.fillRect(i * 8, j * 8, 8, 8); }
    const tex = new THREE.CanvasTexture(cv); tex.magFilter = THREE.NearestFilter; tex.colorSpace = THREE.SRGBColorSpace;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_WIDTH - 0.6, 1.5), new THREE.MeshLambertMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2 }));
    line.rotation.set(-Math.PI / 2, 0, 0); line.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), g0.h);
    line.position.set(g0.x, 0.065, g0.z);
    line.receiveShadow = true;
    root.add(line);
  }

  // ---------------------------------------------------------------- scatter
  const rand = rng(1234);
  const lists = new Map<PropName, THREE.Matrix4[]>();
  const push = (name: PropName, m: THREE.Matrix4) => { const l = lists.get(name) ?? []; l.push(m); lists.set(name, l); };
  // coarse occupancy hash for big props
  const occ = new Map<string, { x: number; z: number; r: number }[]>();
  const OC = 12;
  const free = (x: number, z: number, r: number) => {
    const ix = Math.floor(x / OC), iz = Math.floor(z / OC);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const o of occ.get(`${ix + a},${iz + b}`) ?? []) if (Math.hypot(o.x - x, o.z - z) < o.r + r) return false;
    return true;
  };
  const claim = (x: number, z: number, r: number) => { const k = `${Math.floor(x / OC)},${Math.floor(z / OC)}`; const l = occ.get(k) ?? []; l.push({ x, z, r }); occ.set(k, l); };
  /** Lowest ground under a footprint, so props on slopes never hang over the downhill side. */
  const seatAt = (x: number, z: number, r: number) => {
    let y = groundAt(x, z);
    for (let k = 0; k < 8; k++) y = Math.min(y, groundAt(x + Math.cos(k * 0.785) * r, z + Math.sin(k * 0.785) * r));
    return y;
  };
  const slopeAt = (x: number, z: number) => Math.max(Math.abs(groundAt(x + 1.5, z) - groundAt(x - 1.5, z)), Math.abs(groundAt(x, z + 1.5) - groundAt(x, z - 1.5))) / 3;
  const nearTrack = (minOff: number, spread: number) => {
    const p = trackAt(rand() * ROAD_LENGTH), side = rand() < 0.5 ? -1 : 1;
    const off = minOff - Math.log(1 - rand() * 0.999) * spread;
    return { x: p.x + Math.cos(p.h) * side * off, z: p.z - Math.sin(p.h) * side * off };
  };
  const inDisk = (rad: number) => { const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * rad; return { x: CX + 40 + Math.cos(a) * r, z: CZ + Math.sin(a) * r }; };
  const inVillage = (x: number, z: number, pad = 0) => Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < VILLAGE.r + pad;

  // village: houses on two loose streets facing the track, stalls by the start line
  const vr = rng(42);
  const houseSpots: [number, number][] = [[30, -42], [31, -26], [29, 22], [32, 38], [47, -50], [50, -33], [46, -14], [49, 6], [47, 24], [51, 43], [66, -40], [68, -20], [65, 2], [69, 26], [84, -10], [82, 14]];
  for (const [hx, hz] of houseSpots) {
    const x = hx + (vr() - 0.5) * 3, z = hz + (vr() - 0.5) * 3;
    if (trackDist(x, z) < WALL_HALF + 8) continue;
    const s = 0.9 + vr() * 0.35;
    push('house_a', mat4(x, groundAt(x, z) - 0.05, z, -Math.PI / 2 + (vr() - 0.5) * 0.35, s)); claim(x, z, 5.5 * s);
  }
  for (let i = 0; i < 9; i++) {
    const z = -30 + i * 7.5 + (vr() - 0.5) * 1.5;
    if (Math.abs(z) < 5) continue;
    const p = trackAt(z >= 0 ? z : ROAD_LENGTH + z);
    const off = BARRIER_OFFSET + 5 + vr() * 1.5;
    const x = p.x + Math.cos(p.h) * off, zz = p.z - Math.sin(p.h) * off;
    push('stall_a', mat4(x, groundAt(x, zz), zz, p.h - Math.PI / 2 + (vr() - 0.5) * 0.2, 1)); claim(x, zz, 2.6);
    if (i % 2 === 0) { const lx = x - Math.cos(p.h) * 2.2, lz = zz + Math.sin(p.h) * 2.2; push('post_a', mat4(lx, groundAt(lx, lz), lz, 0, 1.6, 2.2, 1.6)); }
  }
  // the infield side of the start straight gets stalls too
  for (let i = 0; i < 6; i++) {
    const s0 = (i < 3 ? 14 + i * 8 : ROAD_LENGTH - 14 - (i - 3) * 8);
    const p = trackAt(s0), off = -(BARRIER_OFFSET + 5);
    const x = p.x + Math.cos(p.h) * off, z = p.z - Math.sin(p.h) * off;
    push('stall_a', mat4(x, groundAt(x, z), z, p.h + Math.PI / 2, 1)); claim(x, z, 2.6);
  }

  // trees, bushes
  const treeCounts: Partial<Record<PropName, number>> = {};
  const want = { tree: 1250, bush: 380 };
  let trees = 0, bushes = 0;
  for (let tries = 0; tries < 60000 && (trees < want.tree || bushes < want.bush); tries++) {
    const pt = rand() < 0.5 ? nearTrack(WALL_HALF + 5, 38) : inDisk(720);
    const { x, z } = pt;
    const d = trackDist(x, z);
    if (d < WALL_HALF + 5) continue;
    const e = x - shoreX(z);
    if (e > -14) continue;
    const y = groundAt(x, z);
    if (slopeAt(x, z) > 0.55) continue;
    const forest = N1.fbm(x * 0.012 + 40, z * 0.012, 3);
    if (rand() > 0.15 + 0.85 * ss(0.42, 0.62, forest) && e < -80) continue;
    const isBush = bushes < want.bush && rand() < 0.3;
    let name: PropName;
    if (isBush) name = 'bush_a';
    else if (e > -95) name = rand() < 0.5 ? 'palm_a' : 'palm_b';
    else if (inVillage(x, z, 6)) { if (rand() < 0.6) continue; name = rand() < 0.6 ? 'palm_a' : 'broadleaf_a'; }
    else if (y > 6 || d > 170) name = rand() < 0.82 ? (rand() < 0.5 ? 'pine_a' : 'pine_b') : 'broadleaf_a';
    else { const r = rand(); name = r < 0.5 ? 'broadleaf_a' : r < 0.6 ? 'broadleaf_b' : r < 0.82 ? 'pine_a' : 'pine_b'; }
    const rad = isBush ? 1.2 : 2.6;
    if (!free(x, z, rad)) continue;
    claim(x, z, rad);
    const s = (isBush ? 0.8 + rand() * 0.8 : 0.8 + rand() * 0.6) * (d > 200 ? 1.25 : 1);
    push(name, mat4(x, y - 0.15, z, rand() * Math.PI * 2, s, s * (0.9 + rand() * 0.2), s));
    treeCounts[name] = (treeCounts[name] ?? 0) + 1;
    if (isBush) bushes++; else trees++;
  }
  // palms along the beach
  for (let i = 0, n = 0; i < 2000 && n < 90; i++) {
    const z = CZ + (rand() - 0.5) * 900, x = shoreX(z) - 20 - rand() * 55;
    if (trackDist(x, z) < WALL_HALF + 6 || !free(x, z, 2.5)) continue;
    const y = groundAt(x, z); if (y < SEA_Y + 0.4) continue;
    claim(x, z, 2.5); n++;
    const s = 0.85 + rand() * 0.45;
    push(rand() < 0.5 ? 'palm_a' : 'palm_b', mat4(x, y - 0.1, z, rand() * 6.28, s));
  }

  // rocks: scattered small near the track, large in the hills
  for (let i = 0, n = 0; i < 4000 && n < 260; i++) {
    const big = rand() < 0.4;
    const { x, z } = big ? inDisk(380) : nearTrack(WALL_HALF + 3.5, 30);
    const d = trackDist(x, z);
    if (d < WALL_HALF + 3.5 || x - shoreX(z) > -2) continue;
    const s = big ? 2 + rand() * 4 : 0.5 + rand() * 1.1;
    if (big && d < 40) continue;
    if (!free(x, z, s * 0.9)) continue;
    claim(x, z, s * 0.9); n++;
    const name: PropName = (['rock_a', 'rock_b', 'rock_c'] as const)[Math.floor(rand() * 3)];
    push(name, mat4(x, seatAt(x, z, 0.8 * s) - 0.15 * s, z, rand() * 6.28, s, s * (0.7 + rand() * 0.5), s));
  }
  // cliffs on the hills and ridges, away from the sea
  for (let i = 0, n = 0; i < 6000 && n < 45; i++) {
    const { x, z } = inDisk(900);
    const d = trackDist(x, z);
    if (d < 200 || x - shoreX(z) > -150) continue;
    const y = groundAt(x, z);
    if (y < 10 && rand() < 0.85) continue;
    const s = 2.5 + rand() * 3;
    if (!free(x, z, 5 * s)) continue;
    claim(x, z, 5 * s); n++;
    push('cliff_a', mat4(x, seatAt(x, z, 4 * s) - 0.6 * s, z, rand() * 6.28, s, s * (0.8 + rand() * 0.6), s));
  }

  // grass tufts + flowers (small, no shadows, tiled for culling)
  for (let i = 0, n = 0; i < 30000 && n < 5200; i++) {
    const { x, z } = rand() < 0.75 ? nearTrack(BARRIER_OFFSET + 1, 16) : inDisk(420);
    const d = trackDist(x, z);
    if (d < BARRIER_OFFSET + 0.8 || x - shoreX(z) > -24 || inVillage(x, z, -10)) continue;
    if (slopeAt(x, z) > 0.5) continue;
    if (rand() > 0.3 + 0.7 * ss(0.35, 0.6, N2.fbm(x * 0.05, z * 0.05, 2))) continue;
    n++;
    const s = 0.8 + rand() * 1.0;
    push(rand() < 0.55 ? 'grass_a' : 'grass_b', mat4(x, groundAt(x, z) - 0.03, z, rand() * 6.28, s * 1.3, s, s * 1.3));
  }
  for (let c = 0; c < 130; c++) {
    const { x: fx, z: fz } = rand() < 0.7 ? nearTrack(BARRIER_OFFSET + 3, 22) : inDisk(380);
    const cnt = 8 + Math.floor(rand() * 14);
    for (let k = 0; k < cnt; k++) {
      const a = rand() * 6.28, r = Math.sqrt(rand()) * 4.5, x = fx + Math.cos(a) * r, z = fz + Math.sin(a) * r;
      if (trackDist(x, z) < BARRIER_OFFSET + 0.8 || x - shoreX(z) > -24) continue;
      const s = 0.9 + rand() * 0.8;
      push('flowers_a', mat4(x, groundAt(x, z) - 0.02, z, rand() * 6.28, s));
    }
  }

  // fence lines of posts in the infield meadows
  for (let f = 0; f < 10; f++) {
    const { x: fx, z: fz } = nearTrack(WALL_HALF + 18, 30);
    const a = rand() * Math.PI;
    for (let k = 0; k < 14; k++) {
      const x = fx + Math.cos(a) * k * 2.5, z = fz + Math.sin(a) * k * 2.5;
      if (trackDist(x, z) < WALL_HALF + 6 || !free(x, z, 0.5)) break;
      push('post_a', mat4(x, groundAt(x, z) - 0.05, z, a, 1));
    }
  }

  // Small props: fine tiles, no shadows, hidden beyond SMALL_RANGE (they vanish into fog/sub-pixel anyway).
  // Big props: near the track they cast shadows (fine tiles so the shadow pass only draws tiles around the car);
  // far away they skip the shadow pass entirely and use coarse tiles to keep draw calls low.
  const SMALL = new Set<PropName>(['grass_a', 'grass_b', 'flowers_a']);
  const smallTiles: { mesh: THREE.InstancedMesh; c: THREE.Vector3 }[] = [];
  const pv = new THREE.Vector3();
  for (const [name, mats] of lists) {
    const tpl = assets.prop(name);
    if (SMALL.has(name)) {
      for (const mesh of instance(root, tpl, mats, { cast: false, receive: true, tile: 64 })) {
        mesh.computeBoundingSphere();
        smallTiles.push({ mesh, c: mesh.boundingSphere!.center.clone() });
      }
      continue;
    }
    const near: THREE.Matrix4[] = [], far: THREE.Matrix4[] = [];
    for (const m of mats) { pv.setFromMatrixPosition(m); (trackDist(pv.x, pv.z) < 75 ? near : far).push(m); }
    instance(root, tpl, near, { cast: true, receive: true, tile: 110 });
    instance(root, tpl, far, { cast: false, receive: true, tile: 340 });
  }

  // ---------------------------------------------------------------- clouds + balloons
  const clouds = new THREE.Group(); clouds.name = 'clouds';
  const cloudMats: THREE.Matrix4[] = [];
  const cr = rng(9);
  for (let i = 0; i < 26; i++) {
    const a = cr() * Math.PI * 2, r = 220 + cr() * 560;
    const s = 2.6 + cr() * 2.8;
    cloudMats.push(mat4(CX + Math.cos(a) * r, 110 + cr() * 130 + r * 0.06, CZ + Math.sin(a) * r, cr() * 6.28, s, s * (0.7 + cr() * 0.4), s));
  }
  const cloudMat = new Map<THREE.Material, THREE.Material>();
  instance(clouds, assets.prop('cloud_a'), cloudMats, {
    fog: false, receive: false,
    // soft, self-lit clouds: keep the authored tint but never let the green ground bounce darken the undersides
    material: (m) => {
      if (!cloudMat.has(m)) {
        const src = (m as THREE.MeshStandardMaterial).color ?? C('#FFFFFF');
        cloudMat.set(m, new THREE.MeshLambertMaterial({ vertexColors: (m as THREE.MeshLambertMaterial).vertexColors, color: src.clone().lerp(C('#FFF6EA'), 0.4), emissive: C('#FFD9BE'), emissiveIntensity: 0.55, flatShading: true }));
      }
      return cloudMat.get(m)!;
    },
  });
  scene.add(clouds);

  const balloons: { obj: THREE.Object3D; ax: number; az: number; y: number; r: number; w: number; ph: number }[] = [];
  const br = rng(321);
  for (let i = 0; i < 9; i++) {
    const obj = assets.object(i % 2 ? 'balloon_b' : 'balloon_a');
    const ang = (i / 9) * Math.PI * 2 + (br() - 0.5) * 0.5, rad = 90 + br() * 190;
    const ax = CX + Math.cos(ang) * rad * 1.2, az = CZ + Math.sin(ang) * rad;
    obj.scale.setScalar(0.7 + br() * 0.35);
    obj.traverse((m) => { m.castShadow = false; }); // high-altitude blobs would smear the road
    balloons.push({ obj, ax, az, y: 32 + br() * 55, r: 10 + br() * 25, w: (0.012 + br() * 0.02) * (br() < 0.5 ? -1 : 1), ph: br() * 6.28 });
    root.add(obj);
  }

  // ---------------------------------------------------------------- per-frame
  // Shadow frustum follows the focus, snapped to shadow texels in light space to avoid shimmer.
  const lightRot = new THREE.Matrix4().lookAt(SUN_DIR, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
  const lightInv = lightRot.clone().invert();
  const texel = (SH * 2) / sun.shadow.mapSize.x;
  const ls = new THREE.Vector3();
  let lastT = 0, cloudDrift = 0;

  console.info(`[world] built in ${(performance.now() - t0).toFixed(0)} ms`, Object.fromEntries([...lists].map(([k, v]) => [k, v.length])));

  const update = (t: number, focus: THREE.Vector3, camera: THREE.Camera) => {
    const dt = Math.min(0.1, Math.max(0, t - lastT)); lastT = t;
    sky.position.copy(camera.position);
    ls.copy(focus).applyMatrix4(lightInv);
    ls.x = Math.round(ls.x / texel) * texel; ls.y = Math.round(ls.y / texel) * texel;
    ls.applyMatrix4(lightRot);
    sun.target.position.copy(ls);
    sun.position.copy(ls).addScaledVector(SUN_DIR, 300);
    sun.target.updateMatrixWorld();
    sea.uniforms.uTime.value = t;
    for (const st of smallTiles) st.mesh.visible = st.c.distanceToSquared(camera.position) < SMALL_RANGE * SMALL_RANGE;
    cloudDrift += dt;
    clouds.position.set(Math.sin(cloudDrift * 0.012) * 90, 0, Math.cos(cloudDrift * 0.009) * 70);
    for (const b of balloons) {
      const a = b.ph + t * b.w;
      b.obj.position.set(b.ax + Math.cos(a) * b.r, b.y + Math.sin(t * 0.5 + b.ph) * 2.2, b.az + Math.sin(a) * b.r);
      b.obj.rotation.y = a * 0.5;
    }
  };
  return { update, sun };
}
