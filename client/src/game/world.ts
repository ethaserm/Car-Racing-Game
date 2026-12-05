import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { TrackTheme } from '@racer/shared';
import type { Track } from './track';
import type { Assets, PropName, PropTemplate } from './assets';

// ============================================================================ palette (Golden Hour)
export const PALETTE = {
  skyTop: '#F08A6C', skyMid: '#F7A57C', horizon: '#FFE29A', fog: '#FBD69C',
  meadow: '#B2D463', meadow2: '#9BC85A', dry: '#CDD67A', meadowDark: '#84B552',
  road: '#E8D9AE', roadDark: '#D3C293', sand: '#EED9A2', verge: '#C9D97A', rock: '#CF9A72', rockDark: '#A8714F',
  sea: '#4FBFC4', shallow: '#93D9C8', coral: '#F2543D', cream: '#FFF6E3', sun: '#FFE6C8', sunGlow: '#FFF0C8',
  quay: '#E9D4AA', plank: '#B9835A', plankDark: '#8F6142',
};
export const SUN_DIR = new THREE.Vector3(0.74, 0.48, 0.5).normalize();
const SMALL_RANGE = 170; // m, draw distance for grass/flower tiles (tile centre to camera)
const SEA_Y = -1.2;

// ============================================================================ themes
interface ThemeCfg {
  /** Shoreline distance beyond the track's +x extent; null = no sea. */
  shore: number | null;
  shoreWobble: number;
  /** Terrain relief. */
  rough: number; hillAmp: number; hillD: [number, number]; hillCut: number; ridgeAmp: number; ridgeD: [number, number]; ridgePow: number;
  /** Distance beyond the barrier over which terrain blends from flat to full relief. */
  flatten: number;
  trees: number; bushes: number; beachPalms: number; rocks: number; bigRockFrac: number; cliffs: number; cliffMinD: number;
  grass: number; flowerClumps: number; balloons: number; fences: number; clouds: number;
  slopeMax: number; forestBase: number;
}

const THEMES: Record<TrackTheme, ThemeCfg> = {
  coast: {
    shore: 118, shoreWobble: 80,
    rough: 1, hillAmp: 70, hillD: [70, 380], hillCut: 0.36, ridgeAmp: 230, ridgeD: [330, 720], ridgePow: 5, flatten: 30,
    trees: 1250, bushes: 380, beachPalms: 90, rocks: 260, bigRockFrac: 0.4, cliffs: 45, cliffMinD: 200,
    grass: 5200, flowerClumps: 130, balloons: 9, fences: 10, clouds: 26, slopeMax: 0.55, forestBase: 0.15,
  },
  harbour: {
    shore: 34, shoreWobble: 10,
    rough: 0.55, hillAmp: 55, hillD: [120, 420], hillCut: 0.36, ridgeAmp: 210, ridgeD: [360, 760], ridgePow: 5, flatten: 30,
    trees: 650, bushes: 320, beachPalms: 150, rocks: 110, bigRockFrac: 0.3, cliffs: 25, cliffMinD: 240,
    grass: 3600, flowerClumps: 170, balloons: 15, fences: 3, clouds: 26, slopeMax: 0.55, forestBase: 0.15,
  },
  ridge: {
    shore: null, shoreWobble: 0,
    rough: 1.4, hillAmp: 110, hillD: [16, 110], hillCut: 0.2, ridgeAmp: 300, ridgeD: [35, 230], ridgePow: 2.5, flatten: 12,
    trees: 1900, bushes: 260, beachPalms: 0, rocks: 560, bigRockFrac: 0.45, cliffs: 110, cliffMinD: 45,
    grass: 4200, flowerClumps: 60, balloons: 4, fences: 5, clouds: 30, slopeMax: 0.75, forestBase: 0.3,
  },
};

// ============================================================================ helpers
export const C = (c: THREE.ColorRepresentation) => new THREE.Color(c);
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export function rng(seed: number) {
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

/** Tracks every GPU resource a world creates (shared asset templates are never registered). */
export class Owned {
  readonly geos = new Set<THREE.BufferGeometry>();
  readonly mats = new Set<THREE.Material>();
  readonly texs = new Set<THREE.Texture>();
  readonly inst = new Set<THREE.InstancedMesh>();
  geo<T extends THREE.BufferGeometry>(g: T): T { this.geos.add(g); return g; }
  mat<T extends THREE.Material>(m: T): T { this.mats.add(m); return m; }
  tex<T extends THREE.Texture>(t: T): T { this.texs.add(t); return t; }
  dispose() {
    this.inst.forEach((m) => m.dispose());
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.texs.forEach((t) => t.dispose());
    this.inst.clear(); this.geos.clear(); this.mats.clear(); this.texs.clear();
  }
}

// ============================================================================ track distance field (cached per track)
interface DistField { x0: number; z0: number; nx: number; nz: number; res: number; data: Float32Array }
const DF_CACHE = new Map<string, DistField>();

function distField(track: Track): DistField {
  const hit = DF_CACHE.get(track.id);
  if (hit) return hit;
  const { minX, maxX, minZ, maxZ } = track.geo.bounds;
  const res = 4, pad = 320;
  const x0 = minX - pad, z0 = minZ - pad;
  const nx = Math.ceil((maxX - minX + pad * 2) / res) + 1, nz = Math.ceil((maxZ - minZ + pad * 2) / res) + 1;
  const P = track.points, TN = P.length;
  const tx = new Float32Array(TN), tz = new Float32Array(TN);
  for (let i = 0; i < TN; i++) { tx[i] = P[i].x; tz[i] = P[i].z; }
  const data = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    const z = z0 + j * res;
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * res;
      let best = Infinity;
      for (let k = 0; k < TN; k++) { const dx = tx[k] - x, dz = tz[k] - z, d = dx * dx + dz * dz; if (d < best) best = d; }
      data[j * nx + i] = Math.sqrt(best);
    }
  }
  const df = { x0, z0, nx, nz, res, data };
  DF_CACHE.set(track.id, df);
  return df;
}

// ============================================================================ sky, sea
export function buildSky(own: Owned, colors: { top: string; mid: string; horizon: string; fog: string } = { top: PALETTE.skyTop, mid: PALETTE.skyMid, horizon: PALETTE.horizon, fog: PALETTE.fog }): THREE.Mesh {
  const mat = own.mat(new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: { value: C(colors.top) }, mid: { value: C(colors.mid) }, horizon: { value: C(colors.horizon) }, ground: { value: C(colors.fog) },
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
  }));
  const sky = new THREE.Mesh(own.geo(new THREE.SphereGeometry(1300, 40, 20)), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  sky.name = 'sky';
  return sky;
}

function buildSea(own: Owned, x: number, z: number): { mesh: THREE.Mesh; uniforms: { uTime: { value: number } } } {
  const geo = own.geo(new THREE.PlaneGeometry(3400, 4400, 90, 110));
  geo.rotateX(-Math.PI / 2);
  const uniforms = { uTime: { value: 0 } };
  const mat = own.mat(new THREE.MeshStandardMaterial({ color: PALETTE.sea, roughness: 0.32, metalness: 0.05, flatShading: true, transparent: true, opacity: 0.86 }));
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      transformed.y += sin(position.x * 0.09 + uTime * 0.9) * 0.22 + cos(position.z * 0.07 + uTime * 0.7) * 0.25 + sin((position.x + position.z) * 0.13 + uTime * 1.3) * 0.1;`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, SEA_Y, z);
  mesh.receiveShadow = true;
  mesh.name = 'sea';
  return { mesh, uniforms };
}

// ============================================================================ road
export function roadTexture(own: Owned, roadWidth: number): THREE.CanvasTexture {
  const W = 512, Hh = 1024, LEN = 25; // roadWidth across, 25 m along
  const cv = document.createElement('canvas'); cv.width = W; cv.height = Hh;
  const g = cv.getContext('2d')!;
  const r = rng(77);
  const px = (l: number) => ((l + roadWidth / 2) / roadWidth) * W, py = (s: number) => (s / LEN) * Hh;
  g.fillStyle = PALETTE.road; g.fillRect(0, 0, W, Hh);
  for (let i = 0; i < 40; i++) {
    const x = r() * W, y = r() * Hh, rad = 30 + r() * 90;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    const light = r() < 0.5;
    gr.addColorStop(0, light ? 'rgba(250,240,212,0.22)' : 'rgba(205,188,145,0.06)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    for (const oy of [-Hh, 0, Hh]) { g.save(); g.translate(0, oy); g.fillRect(x - rad, y - rad, rad * 2, rad * 2); g.restore(); }
  }
  const lane = roadWidth * 0.217;
  for (const l of [-lane, lane]) { g.fillStyle = 'rgba(150,128,90,0.08)'; g.fillRect(px(l - 1.2), 0, px(1.2) - px(-1.2), Hh); }
  for (let i = 0; i < 9000; i++) {
    const v = r();
    g.fillStyle = v < 0.5 ? `rgba(255,248,225,${0.15 + r() * 0.25})` : `rgba(150,128,92,${0.08 + r() * 0.16})`;
    g.fillRect(r() * W, r() * Hh, 1 + r() * 2, 1 + r() * 2);
  }
  const edge = g.createLinearGradient(0, 0, W, 0);
  edge.addColorStop(0, 'rgba(150,120,80,0.3)'); edge.addColorStop(0.05, 'rgba(150,120,80,0)'); edge.addColorStop(0.95, 'rgba(150,120,80,0)'); edge.addColorStop(1, 'rgba(150,120,80,0.3)');
  g.fillStyle = edge; g.fillRect(0, 0, W, Hh);
  g.fillStyle = PALETTE.cream;
  for (const l of [-(roadWidth / 2 - 0.55), roadWidth / 2 - 0.55]) g.fillRect(px(l - 0.13), 0, px(0.26) - px(0), Hh);
  for (let k = 0; k < 3; k++) g.fillRect(px(-0.12), py(k * (LEN / 3) + 1), px(0.24) - px(0), py(3.2));
  const tex = own.tex(new THREE.CanvasTexture(cv));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function buildRoad(own: Owned, track: Track): THREE.Mesh {
  const half = track.roadHalf;
  const cols = [-1, -0.867, -0.667, -0.417, -0.167, 0, 0.167, 0.417, 0.667, 0.867, 1].map((f) => f * half);
  const P = track.points, TN = P.length;
  const rows = TN + 1;
  const pos = new Float32Array(rows * cols.length * 3), uv = new Float32Array(rows * cols.length * 2);
  for (let r = 0; r < rows; r++) {
    const p = P[r % TN], s = r * track.step;
    const rx = Math.cos(p.h), rz = -Math.sin(p.h);
    cols.forEach((l, c) => {
      const k = (r * cols.length + c);
      const t = l / half;
      pos[k * 3] = p.x + rx * l; pos[k * 3 + 1] = 0.02 + 0.035 * (1 - t * t); pos[k * 3 + 2] = p.z + rz * l;
      uv[k * 2] = (l + half) / (2 * half); uv[k * 2 + 1] = s / 25;
    });
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols.length - 1; c++) {
    const a = r * cols.length + c, b = a + 1, d = a + cols.length, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const geo = own.geo(new THREE.BufferGeometry());
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  if (nrm.getY(0) < 0) { for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; geo.setIndex(idx); geo.computeVertexNormals(); }
  const mesh = new THREE.Mesh(geo, own.mat(new THREE.MeshLambertMaterial({ map: roadTexture(own, track.roadWidth) })));
  mesh.receiveShadow = true;
  mesh.name = 'road';
  return mesh;
}

// ============================================================================ instancing
interface InstOpts { cast?: boolean; receive?: boolean; tile?: number; fog?: boolean; material?: (m: THREE.Material) => THREE.Material }

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
export function mat4(x: number, y: number, z: number, ry: number, sx: number, sy = sx, sz = sx, rx = 0, rz = 0): THREE.Matrix4 {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}

/** Merge coloured boxes into one flat-shaded vertex-coloured geometry (procedural pier, boats, quay). */
function boxes(list: { size: [number, number, number]; pos: [number, number, number]; ry?: number; col: string }[]): THREE.BufferGeometry {
  const parts = list.map((b) => {
    const g = new THREE.BoxGeometry(...b.size).toNonIndexed();
    g.deleteAttribute('uv');
    g.applyMatrix4(mat4(b.pos[0], b.pos[1], b.pos[2], b.ry ?? 0, 1));
    const c = C(b.col), n = g.attributes.position.count, col = new Float32Array(n * 3);
    const nrm = g.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < n; i++) { const k = 0.9 + 0.1 * nrm.getY(i); col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  });
  const out = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  return out;
}

// ============================================================================ world
export interface World {
  /** Per-frame: animate balloons/clouds/sea, keep the sky on the camera and the shadow frustum on `focus`. */
  update(t: number, focus: THREE.Vector3, camera: THREE.Camera): void;
  readonly sun: THREE.DirectionalLight;
  /** Change the sun's shadow map resolution (quality switch). */
  setShadowMapSize(size: number): void;
  /** Remove everything from the scene and free all geometry/materials/textures this world created. */
  dispose(): void;
}

export function buildWorld(scene: THREE.Scene, assets: Assets, track: Track, opts: { shadows?: boolean; shadowMapSize?: number } = {}): World {
  const t0 = performance.now();
  const cfg = THEMES[track.def.theme];
  const theme = track.def.theme;
  const own = new Owned();
  const P = track.points, TN = P.length, L = track.lengthM, STEP = track.step;
  const WALL_HALF = track.wallHalf, ROAD_HALF = track.roadHalf;
  const BARRIER_OFFSET = WALL_HALF + 1.0; // car centre is clamped at WALL_HALF; +~half car width so the body kisses the barrier
  const KERB_OFFSET = ROAD_HALF + 0.5;
  const { minX, maxX, minZ, maxZ } = track.geo.bounds;
  const CX = (minX + maxX) / 2, CZ = (minZ + maxZ) / 2;

  // ---------------------------------------------------------------- distance + height fields
  const DF = distField(track);
  const trackDist = (x: number, z: number): number => {
    const fx = (x - DF.x0) / DF.res, fz = (z - DF.z0) / DF.res;
    if (fx >= 0 && fz >= 0 && fx < DF.nx - 1 && fz < DF.nz - 1) {
      const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, o = j * DF.nx + i, D = DF.data;
      const a = D[o], b = D[o + 1], c = D[o + DF.nx], d = D[o + DF.nx + 1];
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    let best = Infinity;
    for (let k = 0; k < TN; k += 6) best = Math.min(best, (P[k].x - x) ** 2 + (P[k].z - z) ** 2);
    return Math.sqrt(best);
  };

  const hasSea = cfg.shore !== null;
  const shoreBase = maxX + (cfg.shore ?? 0);
  const shoreX = (z: number) => hasSea
    ? shoreBase + (N2.fbm(z * 0.004 + 3, 1.7, 3) - 0.5) * cfg.shoreWobble + (theme === 'coast' ? 0.00022 * (z - CZ) ** 2 : 0.00006 * (z - CZ) ** 2)
    : 1e6;
  /** Signed distance to the shoreline: > 0 is sea. */
  const seaE = (x: number, z: number) => x - shoreX(z);

  // flattened village disc (coast: the original start village; ridge: a small hamlet by the start)
  const VILLAGE = theme === 'coast' ? { x: 50, z: -4, r: 46 } : theme === 'ridge' ? { x: 34, z: 10, r: 20 } : { x: 0, z: 0, r: 0 };

  const heightAt = (x: number, z: number, d = trackDist(x, z)): number => {
    const e = seaE(x, z);
    let h = (N1.fbm(x * 0.011, z * 0.011, 3) - 0.5) * 2 * (1.2 + 5 * ss(20, 220, d)) * cfg.rough;
    h += Math.max(0, N2.fbm(x * 0.0045 + 7, z * 0.0045 - 3, 3) - cfg.hillCut) * 2.2 * cfg.hillAmp * ss(cfg.hillD[0], cfg.hillD[1], d);
    const ridge = 1 - Math.abs(N3.noise(x * 0.0024 + 3, z * 0.0024 + 9) * 2 - 1);
    h += ridge ** cfg.ridgePow * cfg.ridgeAmp * ss(cfg.ridgeD[0], cfg.ridgeD[1], d);
    h = Math.max(h, -0.9);
    if (hasSea) {
      if (theme === 'harbour') {
        // stone quay: flat promenade right up to a steep sea wall
        const inland = 1 - ss(-200, -40, e);
        h = h * inland + 0.35 - (e > -3 ? 7 * ss(-3, 2, e) : 0);
      } else {
        const inland = 1 - ss(-170, -25, e);
        h = h * inland + 0.35 - 0.075 * Math.max(0, e + 22);
      }
      h = Math.max(h, -9);
    }
    if (VILLAGE.r > 0) {
      const vk = 1 - ss(VILLAGE.r - 8, VILLAGE.r + 22, Math.hypot(x - VILLAGE.x, z - VILLAGE.z));
      h += (0.3 - h) * vk;
    }
    const k = ss(WALL_HALF + 1.5, WALL_HALF + cfg.flatten, d);
    return -0.06 + (h + 0.06) * k;
  };

  // ---------------------------------------------------------------- terrain mesh
  const axis = (centre: number): number[] => {
    const out: number[] = [0];
    let x = 0, step = 5;
    while (x < 1550) { x += step; out.push(x); if (x > 250) step *= 1.075; }
    const neg = out.slice(1).map((v) => -v).reverse();
    return [...neg, ...out].map((v) => v + centre);
  };
  const xs = axis(CX + (hasSea ? 40 : 0)), zs = axis(CZ);
  const nxT = xs.length, nzT = zs.length;
  const H = new Float32Array(nxT * nzT), D = new Float32Array(nxT * nzT);
  {
    const jr = makeNoise(31);
    for (let j = 0; j < nzT; j++) for (let i = 0; i < nxT; i++) {
      const x = xs[i], z = zs[j], d = trackDist(x, z);
      D[j * nxT + i] = d;
      H[j * nxT + i] = heightAt(x, z, d) + (jr.noise(x * 0.9, z * 0.9) - 0.5) * 0.5 * ss(16, 50, d);
    }
  }
  const terrainMesh = (() => {
    const quads = (nxT - 1) * (nzT - 1);
    const pos = new Float32Array(quads * 18), col = new Float32Array(quads * 18);
    const Pc = {
      meadow: C(PALETTE.meadow), meadow2: C(PALETTE.meadow2), dry: C(PALETTE.dry), dark: C(PALETTE.meadowDark), verge: C(PALETTE.verge),
      sand: C(PALETTE.sand), rock: C(PALETTE.rock), rockDark: C(PALETTE.rockDark), shallow: C(PALETTE.shallow), deep: C('#5DBFB8'),
      quay: C(PALETTE.quay), pine: C('#6FA551'),
    };
    const fr = rng(5);
    const tmp = new THREE.Color(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), ab = new THREE.Vector3();
    let o = 0;
    const emit = (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number) => {
      a.set(xs[i0], H[j0 * nxT + i0], zs[j0]); b.set(xs[i1], H[j1 * nxT + i1], zs[j1]); c.set(xs[i2], H[j2 * nxT + i2], zs[j2]);
      n.subVectors(b, a).cross(ab.subVectors(c, a)).normalize();
      const cx = (a.x + b.x + c.x) / 3, cz = (a.z + b.z + c.z) / 3, ch = (a.y + b.y + c.y) / 3;
      const d = (D[j0 * nxT + i0] + D[j1 * nxT + i1] + D[j2 * nxT + i2]) / 3;
      const e = seaE(cx, cz);
      tmp.copy(Pc.meadow).lerp(Pc.meadow2, ss(0.35, 0.65, N1.fbm(cx * 0.018, cz * 0.018, 3)));
      tmp.lerp(Pc.dry, ss(0.58, 0.72, N2.noise(cx * 0.009 + 11, cz * 0.009)) * 0.8);
      tmp.lerp(Pc.dark, ss(15, 70, ch) * 0.7);
      if (theme === 'ridge') tmp.lerp(Pc.pine, ss(8, 60, ch) * 0.35);
      const vergeK = (1 - ss(WALL_HALF + 1, WALL_HALF + 7 + N3.noise(cx * 0.05, cz * 0.05) * 8, d)) * (0.15 + 0.6 * ss(0.45, 0.62, N3.noise(cx * 0.03 + 5, cz * 0.03)));
      tmp.lerp(Pc.verge, vergeK);
      const ridge = 1 - Math.abs(N3.noise(cx * 0.0024 + 3, cz * 0.0024 + 9) * 2 - 1);
      tmp.multiplyScalar(1 - ss(0.75, 0.95, ridge) * (1 - ss(5, 50, ch)) * 0.25 * ss(300, 450, d));
      tmp.lerp(n.y < 0.62 ? Pc.rockDark : Pc.rock, ss(theme === 'ridge' ? 0.9 : 0.86, 0.7, n.y));
      if (hasSea) {
        if (theme === 'harbour') {
          tmp.lerp(Pc.quay, ss(-22, -16, e));
          if (e > -3 && ch < -0.5) tmp.copy(Pc.quay).multiplyScalar(0.82);
        } else tmp.lerp(Pc.sand, ss(-48, -26, e));
        if (ch < SEA_Y + 0.3 && e > -3) tmp.copy(Pc.shallow).lerp(Pc.deep, ss(-1, -6, ch));
      }
      tmp.multiplyScalar(0.95 + fr() * 0.08);
      for (const v of [a, b, c]) { pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z; col[o] = tmp.r; col[o + 1] = tmp.g; col[o + 2] = tmp.b; o += 3; }
    };
    for (let j = 0; j < nzT - 1; j++) for (let i = 0; i < nxT - 1; i++) {
      if ((i + j) % 2 === 0) { emit(i, j, i + 1, j + 1, i + 1, j); emit(i, j, i, j + 1, i + 1, j + 1); }
      else { emit(i, j, i, j + 1, i + 1, j); emit(i + 1, j, i, j + 1, i + 1, j + 1); }
    }
    const geo = own.geo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, own.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    return mesh;
  })();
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
    const h00 = H[j * nxT + i], h10 = H[j * nxT + i + 1], h01 = H[(j + 1) * nxT + i], h11 = H[(j + 1) * nxT + i + 1];
    if ((i + j) % 2 === 0) return fu > fv ? h00 + fu * (h10 - h00) + fv * (h11 - h10) : h00 + fv * (h01 - h00) + fu * (h11 - h01);
    return fu + fv < 1 ? h00 + fu * (h10 - h00) + fv * (h01 - h00) : h11 + (1 - fu) * (h01 - h11) + (1 - fv) * (h10 - h11);
  };

  // ---------------------------------------------------------------- scene graph
  const root = new THREE.Group(); root.name = 'world';
  scene.add(root);

  const instance = (parent: THREE.Object3D, tpl: PropTemplate, mats: THREE.Matrix4[], o: InstOpts = {}): THREE.InstancedMesh[] => {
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
    const fogless = new Map<THREE.Material, THREE.Material>();
    for (const list of buckets.values()) for (const part of tpl.parts) {
      let material = part.material;
      if (o.material) material = o.material(material);
      if (o.fog === false) {
        let m = fogless.get(material);
        if (!m) { m = own.mat(material.clone()); (m as THREE.MeshLambertMaterial).fog = false; fogless.set(material, m); }
        material = m;
      }
      const im = new THREE.InstancedMesh(part.geometry, material, list.length);
      own.inst.add(im);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = !!o.cast; im.receiveShadow = o.receive ?? true;
      im.computeBoundingSphere();
      im.name = tpl.name;
      parent.add(im); out.push(im);
    }
    return out;
  };

  /** Segments tiled along the track at a lateral offset, each stretched to close the chord between samples. */
  const alongTrack = (offset: number, every: number, segLen: number, filter: (i: number) => boolean, y = 0): THREE.Matrix4[] => {
    const out: THREE.Matrix4[] = [];
    const at = (i: number) => { const p = P[((i % TN) + TN) % TN]; return { x: p.x + Math.cos(p.h) * offset, z: p.z - Math.sin(p.h) * offset }; };
    for (let i = 0; i < TN; i += every) {
      if (!filter(i)) continue;
      const a = at(i), b = at(i + every);
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      out.push(mat4((a.x + b.x) / 2, y, (a.z + b.z) / 2, Math.atan2(b.x - a.x, b.z - a.z), 1, 1, len / segLen));
    }
    return out;
  };

  // ---------------------------------------------------------------- atmosphere + light
  const fogCol = C(PALETTE.fog);
  scene.background = fogCol.clone();
  scene.fog = new THREE.Fog(fogCol, theme === 'ridge' ? 180 : 220, 1300);
  const sky = buildSky(own);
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
  root.add(terrainMesh);
  const sea = hasSea ? buildSea(own, shoreX(CZ) + 1600, CZ) : null;
  if (sea) root.add(sea.mesh);
  root.add(buildRoad(own, track));

  const curv = P.map((_, i) => angDiff(P[(i + 3) % TN].h, P[(i - 3 + TN) % TN].h) / (6 * STEP));
  const kerbMask = curv.map((_, i) => { for (let k = -4; k <= 4; k++) if (Math.abs(curv[(i + k + TN) % TN]) > 0.012) return true; return false; });
  const kerbMats = [...alongTrack(KERB_OFFSET, 1, 2, (i) => kerbMask[i], 0.0), ...alongTrack(-KERB_OFFSET, 1, 2, (i) => kerbMask[i], 0.0)];
  instance(root, assets.prop('kerb_seg'), kerbMats, { receive: true });
  const barMats = [...alongTrack(BARRIER_OFFSET, 2, 4, () => true, -0.05), ...alongTrack(-BARRIER_OFFSET, 2, 4, () => true, -0.05)];
  instance(root, assets.prop('barrier_seg'), barMats, { cast: true, tile: 160 });

  // start / finish gate at s = 0, scaled to span the barriers
  const gateTpl = assets.prop('gate');
  const gw = gateTpl.box.max.x - gateTpl.box.min.x;
  const gk = gw > 0 ? THREE.MathUtils.clamp((BARRIER_OFFSET * 2 + 1.2) / gw, 0.4, 4) : 1;
  const g0 = track.at(0);
  // The chase camera starts ~7.5 m behind the line, so a banner at normal height fills the top of the screen.
  // Lift the whole gate above the camera's field of view and carry the posts down with stilts.
  const GATE_LIFT = 3.4;
  instance(root, gateTpl, [mat4(g0.x, GATE_LIFT, g0.z, g0.h, gk)], { cast: true });
  {
    const stiltMat = own.mat(new THREE.MeshLambertMaterial({ color: 0xF2543D }));
    const stiltGeo = own.geo(new THREE.BoxGeometry(0.8, GATE_LIFT + 0.4, 0.8));
    for (const sd of [-1, 1]) {
      const off = sd * (gw / 2 - 0.7) * gk;
      const st = new THREE.Mesh(stiltGeo, stiltMat);
      st.position.set(g0.x + Math.cos(g0.h) * off, (GATE_LIFT + 0.4) / 2 - 0.2, g0.z - Math.sin(g0.h) * off);
      st.rotation.y = g0.h; st.scale.set(gk, 1, gk); st.castShadow = true;
      root.add(st);
    }
  }
  {
    const cv = document.createElement('canvas'); cv.width = 128; cv.height = 16;
    const g = cv.getContext('2d')!;
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#2B2B3A' : '#FFF6E3'; g.fillRect(i * 8, j * 8, 8, 8); }
    const tex = own.tex(new THREE.CanvasTexture(cv)); tex.magFilter = THREE.NearestFilter; tex.colorSpace = THREE.SRGBColorSpace;
    const line = new THREE.Mesh(own.geo(new THREE.PlaneGeometry(track.roadWidth - 0.6, 1.5)), own.mat(new THREE.MeshLambertMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2 })));
    line.rotation.set(-Math.PI / 2, 0, 0); line.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), g0.h);
    line.position.set(g0.x, 0.065, g0.z);
    line.receiveShadow = true;
    root.add(line);
  }

  // ---------------------------------------------------------------- scatter
  const rand = rng(1234 + track.id.length * 977);
  const lists = new Map<PropName, THREE.Matrix4[]>();
  const push = (name: PropName, m: THREE.Matrix4) => { const l = lists.get(name) ?? []; l.push(m); lists.set(name, l); };
  const occ = new Map<string, { x: number; z: number; r: number }[]>();
  const OC = 12;
  const free = (x: number, z: number, r: number) => {
    const ix = Math.floor(x / OC), iz = Math.floor(z / OC);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const o of occ.get(`${ix + a},${iz + b}`) ?? []) if (Math.hypot(o.x - x, o.z - z) < o.r + r) return false;
    return true;
  };
  const claim = (x: number, z: number, r: number) => { const k = `${Math.floor(x / OC)},${Math.floor(z / OC)}`; const l = occ.get(k) ?? []; l.push({ x, z, r }); occ.set(k, l); };
  const seatAt = (x: number, z: number, r: number) => {
    let y = groundAt(x, z);
    for (let k = 0; k < 8; k++) y = Math.min(y, groundAt(x + Math.cos(k * 0.785) * r, z + Math.sin(k * 0.785) * r));
    return y;
  };
  const slopeAt = (x: number, z: number) => Math.max(Math.abs(groundAt(x + 1.5, z) - groundAt(x - 1.5, z)), Math.abs(groundAt(x, z + 1.5) - groundAt(x, z - 1.5))) / 3;
  const nearTrack = (minOff: number, spread: number) => {
    const p = track.at(rand() * L), side = rand() < 0.5 ? -1 : 1;
    const off = minOff - Math.log(1 - rand() * 0.999) * spread;
    return { x: p.x + Math.cos(p.h) * side * off, z: p.z - Math.sin(p.h) * side * off };
  };
  const DISC_X = CX + (hasSea ? 40 : 0);
  const inDisk = (rad: number) => { const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * rad; return { x: DISC_X + Math.cos(a) * r, z: CZ + Math.sin(a) * r }; };
  const inVillage = (x: number, z: number, pad = 0) => VILLAGE.r > 0 && Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < VILLAGE.r + pad;
  /** Yaw that turns a prop's +z face (house doors, stall counters) toward the nearest road. */
  const faceRoad = (x: number, z: number) => {
    const pr = track.project(x, z), h = track.at(pr.s).h;
    return pr.lateral >= 0 ? h - Math.PI / 2 : h + Math.PI / 2;
  };
  const placeHouse = (x: number, z: number, s: number, yaw: number) => {
    push('house_a', mat4(x, seatAt(x, z, 3 * s) - 0.05, z, yaw, s)); claim(x, z, 5.5 * s);
  };

  // stalls along the start straight (both sides), as in the original village
  const vr = rng(42);
  const stallsAt = (s0: number, side: 1 | -1) => {
    const p = track.at(track.wrapS(s0)), off = side * (BARRIER_OFFSET + 5 + vr() * 1.5);
    const x = p.x + Math.cos(p.h) * off, z = p.z - Math.sin(p.h) * off;
    if (trackDist(x, z) < WALL_HALF + 4 || seaE(x, z) > -6 || !free(x, z, 2.6)) return null;
    push('stall_a', mat4(x, groundAt(x, z), z, p.h - side * Math.PI / 2 + (vr() - 0.5) * 0.2, 1)); claim(x, z, 2.6);
    return { x, z, p };
  };
  if (theme === 'coast') {
    const houseSpots: [number, number][] = [[30, -42], [31, -26], [29, 22], [32, 38], [47, -50], [50, -33], [46, -14], [49, 6], [47, 24], [51, 43], [66, -40], [68, -20], [65, 2], [69, 26], [84, -10], [82, 14]];
    for (const [hx, hz] of houseSpots) {
      const x = hx + (vr() - 0.5) * 3, z = hz + (vr() - 0.5) * 3;
      if (trackDist(x, z) < WALL_HALF + 8) continue;
      push('house_a', mat4(x, groundAt(x, z) - 0.05, z, -Math.PI / 2 + (vr() - 0.5) * 0.35, 0.9 + vr() * 0.35)); claim(x, z, 6);
    }
  }
  for (let i = 0; i < 9; i++) {
    const s0 = -30 + i * 7.5 + (vr() - 0.5) * 1.5;
    if (Math.abs(s0) < 5) continue;
    const st = stallsAt(s0, 1);
    if (st && i % 2 === 0) { const lx = st.x - Math.cos(st.p.h) * 2.2, lz = st.z + Math.sin(st.p.h) * 2.2; push('post_a', mat4(lx, groundAt(lx, lz), lz, 0, 1.6, 2.2, 1.6)); }
  }
  for (let i = 0; i < 6; i++) stallsAt(i < 3 ? 14 + i * 8 : -14 - (i - 3) * 8, -1);

  if (theme === 'harbour') {
    // dense town: houses in rows along both sides of the road wherever there is room, stalls in the gaps
    const hr = rng(77);
    for (let s0 = 40; s0 < L - 30; s0 += 11 + hr() * 4) {
      for (const side of [1, -1] as const) {
        if (hr() < 0.18) continue;
        const p = track.at(s0), off = side * (BARRIER_OFFSET + 7.5 + hr() * 3.5);
        const x = p.x + Math.cos(p.h) * off, z = p.z - Math.sin(p.h) * off;
        if (trackDist(x, z) < WALL_HALF + 6 || seaE(x, z) > -14 || !free(x, z, 5)) continue;
        if (hr() < 0.22) { push('stall_a', mat4(x, groundAt(x, z), z, p.h - side * Math.PI / 2, 1)); claim(x, z, 2.6); continue; }
        placeHouse(x, z, 0.85 + hr() * 0.3, p.h - side * Math.PI / 2 + (hr() - 0.5) * 0.15);
        // second row behind
        const off2 = off + side * (11 + hr() * 3);
        const x2 = p.x + Math.cos(p.h) * off2, z2 = p.z - Math.sin(p.h) * off2;
        if (hr() < 0.7 && trackDist(x2, z2) > WALL_HALF + 6 && seaE(x2, z2) < -14 && free(x2, z2, 5)) placeHouse(x2, z2, 0.85 + hr() * 0.35, faceRoad(x2, z2) + (hr() - 0.5) * 0.4);
      }
    }
    // infield town grid fills the remaining blocks
    for (let gx = minX - 30; gx < maxX + 30; gx += 13) for (let gz = minZ - 30; gz < maxZ + 30; gz += 13) {
      const x = gx + (hr() - 0.5) * 4, z = gz + (hr() - 0.5) * 4, d = trackDist(x, z);
      if (d < WALL_HALF + 8 || d > 60 || seaE(x, z) > -14 || hr() < 0.35 || !free(x, z, 5.2)) continue;
      placeHouse(x, z, 0.8 + hr() * 0.35, faceRoad(x, z) + (hr() - 0.5) * 0.3);
    }
  } else if (theme === 'ridge') {
    // a small hamlet of chalets by the start line
    const hr = rng(78);
    for (let i = 0, n = 0; i < 200 && n < 6; i++) {
      const x = VILLAGE.x + (hr() - 0.5) * 2 * VILLAGE.r, z = VILLAGE.z + (hr() - 0.5) * 2 * VILLAGE.r;
      if (trackDist(x, z) < WALL_HALF + 8 || !free(x, z, 5.5)) continue;
      placeHouse(x, z, 0.85 + hr() * 0.25, faceRoad(x, z) + (hr() - 0.5) * 0.4); n++;
    }
  }

  // trees, bushes
  const pickTree = (x: number, z: number, y: number, d: number, e: number): PropName | null => {
    const r = rand();
    if (theme === 'ridge') return r < 0.42 ? 'pine_a' : r < 0.84 ? 'pine_b' : r < 0.94 ? 'broadleaf_b' : 'broadleaf_a';
    if (theme === 'harbour' && d < 70) return r < 0.72 ? (rand() < 0.5 ? 'palm_a' : 'palm_b') : r < 0.9 ? 'broadleaf_a' : 'broadleaf_b';
    if (e > -95) return rand() < 0.5 ? 'palm_a' : 'palm_b';
    if (inVillage(x, z, 6)) { if (r < 0.6) return null; return rand() < 0.6 ? 'palm_a' : 'broadleaf_a'; }
    if (y > 6 || d > 170) return r < 0.82 ? (rand() < 0.5 ? 'pine_a' : 'pine_b') : 'broadleaf_a';
    return r < 0.5 ? 'broadleaf_a' : r < 0.6 ? 'broadleaf_b' : r < 0.82 ? 'pine_a' : 'pine_b';
  };
  let trees = 0, bushes = 0;
  for (let tries = 0; tries < 70000 && (trees < cfg.trees || bushes < cfg.bushes); tries++) {
    const { x, z } = rand() < 0.5 ? nearTrack(WALL_HALF + 5, theme === 'ridge' ? 30 : 38) : inDisk(720);
    const d = trackDist(x, z);
    if (d < WALL_HALF + 5) continue;
    const e = seaE(x, z);
    if (e > -14) continue;
    const y = groundAt(x, z);
    if (slopeAt(x, z) > cfg.slopeMax) continue;
    const forest = N1.fbm(x * 0.012 + 40, z * 0.012, 3);
    if (rand() > cfg.forestBase + (1 - cfg.forestBase) * ss(0.42, 0.62, forest) && e < -80) continue;
    const isBush = bushes < cfg.bushes && rand() < 0.3;
    if (!isBush && trees >= cfg.trees) continue;
    const name = isBush ? 'bush_a' : pickTree(x, z, y, d, e);
    if (!name) continue;
    const rad = isBush ? 1.2 : 2.6;
    if (!free(x, z, rad)) continue;
    claim(x, z, rad);
    const s = (isBush ? 0.8 + rand() * 0.8 : 0.8 + rand() * 0.6) * (d > 200 ? 1.25 : 1);
    push(name, mat4(x, seatAt(x, z, 0.6) - 0.15, z, rand() * Math.PI * 2, s, s * (0.9 + rand() * 0.2), s));
    if (isBush) bushes++; else trees++;
  }
  // palms along the beach / promenade
  for (let i = 0, n = 0; hasSea && i < 3000 && n < cfg.beachPalms; i++) {
    const z = CZ + (rand() - 0.5) * (theme === 'harbour' ? (maxZ - minZ) + 160 : 900);
    const x = theme === 'harbour' ? shoreX(z) - 6 - rand() * 14 : shoreX(z) - 20 - rand() * 55;
    if (trackDist(x, z) < WALL_HALF + 4.5 || !free(x, z, 2.2)) continue;
    const y = groundAt(x, z); if (y < SEA_Y + 0.4) continue;
    claim(x, z, 2.2); n++;
    const s = 0.85 + rand() * 0.45;
    push(rand() < 0.5 ? 'palm_a' : 'palm_b', mat4(x, y - 0.1, z, rand() * 6.28, s));
  }

  // rocks: scattered small near the track, large in the hills
  for (let i = 0, n = 0; i < 6000 && n < cfg.rocks; i++) {
    const big = rand() < cfg.bigRockFrac;
    const { x, z } = big ? (theme === 'ridge' && rand() < 0.5 ? nearTrack(WALL_HALF + 8, 40) : inDisk(380)) : nearTrack(WALL_HALF + 3.5, 30);
    const d = trackDist(x, z);
    if (d < WALL_HALF + 3.5 || seaE(x, z) > -2) continue;
    if (theme === 'harbour' && seaE(x, z) > -22) continue;
    const s = big ? 2 + rand() * 4 : 0.5 + rand() * 1.1;
    if (big && d < (theme === 'ridge' ? WALL_HALF + 4 + s : 40)) continue;
    if (!free(x, z, s * 0.9)) continue;
    claim(x, z, s * 0.9); n++;
    const name: PropName = (['rock_a', 'rock_b', 'rock_c'] as const)[Math.floor(rand() * 3)];
    push(name, mat4(x, seatAt(x, z, 0.8 * s) - 0.15 * s, z, rand() * 6.28, s, s * (0.7 + rand() * 0.5), s));
  }
  // cliffs on the hills and ridges, away from the sea (ridge: also close to the road)
  for (let i = 0, n = 0; i < 9000 && n < cfg.cliffs; i++) {
    const near = theme === 'ridge' && rand() < 0.55;
    const { x, z } = near ? nearTrack(WALL_HALF + 22, 45) : inDisk(900);
    const d = trackDist(x, z);
    if (d < cfg.cliffMinD || seaE(x, z) > -150) continue;
    const y = groundAt(x, z);
    if (!near && y < 10 && rand() < 0.85) continue;
    const s = d < 140 ? 1.1 + rand() * 1.3 : 2.5 + rand() * 3;
    if (d < 9 * s + WALL_HALF + 4) continue;
    if (!free(x, z, 5 * s)) continue;
    claim(x, z, 5 * s); n++;
    push('cliff_a', mat4(x, seatAt(x, z, 4 * s) - 0.6 * s, z, rand() * 6.28, s, s * (0.8 + rand() * 0.6), s));
  }

  // grass tufts + flowers (small, no shadows, tiled for culling)
  for (let i = 0, n = 0; i < 30000 && n < cfg.grass; i++) {
    const { x, z } = rand() < 0.75 ? nearTrack(BARRIER_OFFSET + 1, 16) : inDisk(420);
    const d = trackDist(x, z);
    if (d < BARRIER_OFFSET + 0.8 || seaE(x, z) > -24 || inVillage(x, z, -10)) continue;
    if (slopeAt(x, z) > 0.5) continue;
    if (rand() > 0.3 + 0.7 * ss(0.35, 0.6, N2.fbm(x * 0.05, z * 0.05, 2))) continue;
    n++;
    const s = 0.8 + rand() * 1.0;
    push(rand() < 0.55 ? 'grass_a' : 'grass_b', mat4(x, groundAt(x, z) - 0.03, z, rand() * 6.28, s * 1.3, s, s * 1.3));
  }
  for (let c = 0; c < cfg.flowerClumps; c++) {
    const { x: fx, z: fz } = rand() < 0.7 ? nearTrack(BARRIER_OFFSET + 3, 22) : inDisk(380);
    const cnt = 8 + Math.floor(rand() * 14);
    for (let k = 0; k < cnt; k++) {
      const a = rand() * 6.28, r = Math.sqrt(rand()) * 4.5, x = fx + Math.cos(a) * r, z = fz + Math.sin(a) * r;
      if (trackDist(x, z) < BARRIER_OFFSET + 0.8 || seaE(x, z) > -24) continue;
      const s = 0.9 + rand() * 0.8;
      push('flowers_a', mat4(x, groundAt(x, z) - 0.02, z, rand() * 6.28, s));
    }
  }

  // fence lines of posts in the infield meadows
  for (let f = 0; f < cfg.fences; f++) {
    const { x: fx, z: fz } = nearTrack(WALL_HALF + 18, 30);
    const a = rand() * Math.PI;
    for (let k = 0; k < 14; k++) {
      const x = fx + Math.cos(a) * k * 2.5, z = fz + Math.sin(a) * k * 2.5;
      if (trackDist(x, z) < WALL_HALF + 6 || seaE(x, z) > -10 || !free(x, z, 0.5)) break;
      push('post_a', mat4(x, groundAt(x, z) - 0.05, z, a, 1));
    }
  }

  // ---------------------------------------------------------------- harbour seafront: quay posts, piers, boats
  const boats: { obj: THREE.Object3D; y: number; ph: number }[] = [];
  if (theme === 'harbour') {
    const sea0 = (z: number) => shoreX(z);
    // lamp/bollard posts along the quay edge
    for (let z = minZ - 60; z < maxZ + 60; z += 7) {
      const x = sea0(z) - 6;
      if (trackDist(x, z) < WALL_HALF + 3) continue;
      push('post_a', mat4(x, groundAt(x, z) - 0.05, z, 0, 1.3, z % 21 < 7 ? 2.6 : 1.2, 1.3));
    }
    // piers: deck + posts + rails, merged into one vertex-coloured mesh
    const parts: Parameters<typeof boxes>[0] = [];
    const pierZ = [CZ - 70, CZ + 25, CZ + 105];
    pierZ.forEach((pz, k) => {
      const x0 = sea0(pz) - 3, len = 46 + k * 12, w = 5;
      parts.push({ size: [len, 0.35, w], pos: [x0 + len / 2, 0.45, pz], col: PALETTE.plank });
      for (let i = 0; i < len; i += 3) parts.push({ size: [0.25, 0.08, w + 0.1], pos: [x0 + i, 0.66, pz], col: PALETTE.plankDark });
      for (let i = 4; i <= len; i += 6) for (const sd of [-1, 1]) {
        parts.push({ size: [0.45, 5, 0.45], pos: [x0 + i, -1.9, pz + sd * (w / 2 - 0.2)], col: PALETTE.plankDark });
        parts.push({ size: [0.18, 1.1, 0.18], pos: [x0 + i, 1.15, pz + sd * (w / 2 - 0.1)], col: PALETTE.cream });
      }
      for (const sd of [-1, 1]) parts.push({ size: [len - 2, 0.14, 0.14], pos: [x0 + len / 2 + 1, 1.6, pz + sd * (w / 2 - 0.1)], col: PALETTE.cream });
      // a little kiosk at the end
      parts.push({ size: [4, 2.6, 3.6], pos: [x0 + len - 3, 1.95, pz], col: PALETTE.cream });
      parts.push({ size: [4.6, 0.3, 4.2], pos: [x0 + len - 3, 3.4, pz], col: PALETTE.coral });
    });
    const pierGeo = own.geo(boxes(parts));
    const pier = new THREE.Mesh(pierGeo, own.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    pier.castShadow = true; pier.receiveShadow = true; pier.name = 'piers';
    root.add(pier);
    // moored boats bobbing between the piers
    const hull = own.geo(boxes([
      { size: [2.4, 1.0, 6.5], pos: [0, 0.3, 0], col: '#FFF6E3' },
      { size: [2.5, 0.35, 6.6], pos: [0, 0.85, 0], col: PALETTE.coral },
      { size: [1.6, 1.0, 2.0], pos: [0, 1.4, -0.6], col: '#8FC6D8' },
      { size: [0.12, 5.5, 0.12], pos: [0, 3.5, 1.2], col: '#8A5A3C' },
    ]));
    const hullMat = own.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    const br = rng(55);
    for (let i = 0; i < 9; i++) {
      const pz = pierZ[i % 3] + (br() < 0.5 ? -1 : 1) * (7 + br() * 4);
      const m = new THREE.Mesh(hull, hullMat);
      m.position.set(sea0(pz) + 10 + br() * 30, SEA_Y, pz);
      m.rotation.y = Math.PI / 2 + (br() - 0.5) * 0.4;
      m.castShadow = true;
      root.add(m);
      boats.push({ obj: m, y: SEA_Y - 0.1, ph: br() * 6.28 });
    }
  }

  // Small props: fine tiles, no shadows, hidden beyond SMALL_RANGE.
  // Big props: near the track they cast shadows (fine tiles); far away skip the shadow pass and use coarse tiles.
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
  for (let i = 0; i < cfg.clouds; i++) {
    const a = cr() * Math.PI * 2, r = 220 + cr() * 560;
    const s = 2.6 + cr() * 2.8;
    cloudMats.push(mat4(CX + Math.cos(a) * r, 110 + cr() * 130 + r * 0.06, CZ + Math.sin(a) * r, cr() * 6.28, s, s * (0.7 + cr() * 0.4), s));
  }
  const cloudMat = new Map<THREE.Material, THREE.Material>();
  instance(clouds, assets.prop('cloud_a'), cloudMats, {
    fog: false, receive: false,
    material: (m) => {
      if (!cloudMat.has(m)) {
        const src = (m as THREE.MeshStandardMaterial).color ?? C('#FFFFFF');
        cloudMat.set(m, own.mat(new THREE.MeshLambertMaterial({ vertexColors: (m as THREE.MeshLambertMaterial).vertexColors, color: src.clone().lerp(C('#FFF6EA'), 0.4), emissive: C('#FFD9BE'), emissiveIntensity: 0.55, flatShading: true })));
      }
      return cloudMat.get(m)!;
    },
  });
  scene.add(clouds);

  const balloons: { obj: THREE.Object3D; ax: number; az: number; y: number; r: number; w: number; ph: number }[] = [];
  const br = rng(321);
  for (let i = 0; i < cfg.balloons; i++) {
    const obj = assets.object(i % 2 ? 'balloon_b' : 'balloon_a');
    const ang = (i / cfg.balloons) * Math.PI * 2 + (br() - 0.5) * 0.5, rad = (theme === 'harbour' ? 60 : 90) + br() * 190;
    const ax = CX + Math.cos(ang) * rad * 1.2, az = CZ + Math.sin(ang) * rad;
    obj.scale.setScalar(0.7 + br() * 0.35);
    obj.traverse((m) => { m.castShadow = false; });
    balloons.push({ obj, ax, az, y: (theme === 'ridge' ? 90 : 32) + br() * 55, r: 10 + br() * 25, w: (0.012 + br() * 0.02) * (br() < 0.5 ? -1 : 1), ph: br() * 6.28 });
    root.add(obj);
  }

  // ---------------------------------------------------------------- per-frame
  const lightRot = new THREE.Matrix4().lookAt(SUN_DIR, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
  const lightInv = lightRot.clone().invert();
  let texel = (SH * 2) / sun.shadow.mapSize.x;
  const ls = new THREE.Vector3();
  let lastT = 0, cloudDrift = 0;

  console.info(`[world] ${track.id} (${theme}) built in ${(performance.now() - t0).toFixed(0)} ms`, Object.fromEntries([...lists].map(([k, v]) => [k, v.length])));

  const update = (t: number, focus: THREE.Vector3, camera: THREE.Camera) => {
    const dt = Math.min(0.1, Math.max(0, t - lastT)); lastT = t;
    sky.position.copy(camera.position);
    ls.copy(focus).applyMatrix4(lightInv);
    ls.x = Math.round(ls.x / texel) * texel; ls.y = Math.round(ls.y / texel) * texel;
    ls.applyMatrix4(lightRot);
    sun.target.position.copy(ls);
    sun.position.copy(ls).addScaledVector(SUN_DIR, 300);
    sun.target.updateMatrixWorld();
    if (sea) sea.uniforms.uTime.value = t;
    for (const st of smallTiles) st.mesh.visible = st.c.distanceToSquared(camera.position) < SMALL_RANGE * SMALL_RANGE;
    cloudDrift += dt;
    clouds.position.set(Math.sin(cloudDrift * 0.012) * 90, 0, Math.cos(cloudDrift * 0.009) * 70);
    for (const b of balloons) {
      const a = b.ph + t * b.w;
      b.obj.position.set(b.ax + Math.cos(a) * b.r, b.y + Math.sin(t * 0.5 + b.ph) * 2.2, b.az + Math.sin(a) * b.r);
      b.obj.rotation.y = a * 0.5;
    }
    for (const b of boats) {
      b.obj.position.y = b.y + Math.sin(t * 1.1 + b.ph) * 0.18;
      b.obj.rotation.z = Math.sin(t * 0.8 + b.ph) * 0.04;
    }
  };

  const setShadowMapSize = (size: number) => {
    if (sun.shadow.mapSize.x === size) return;
    sun.shadow.mapSize.set(size, size);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    texel = (SH * 2) / size;
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    scene.remove(root, sky, clouds, hemi, sun, sun.target);
    sun.dispose();
    hemi.dispose();
    own.dispose();
    if (scene.fog) scene.fog = null;
    scene.background = null;
  };
  return { update, sun, setShadowMapSize, dispose };
}
