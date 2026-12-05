// Scene for A-to-B route maps: heightfield terrain mesh, road ribbon, water, ramps, gate markers (two flag poles +
// checker strip, nothing overhead), scattered props. Everything is derived from the shared RouteTerrain, so what
// you see is what the sim drives on.
import * as THREE from 'three';
import { capsuleDist } from '@racer/shared';
import type { Biome, RouteGate, RouteTerrain, Surface } from '@racer/shared';
import type { Assets, PropName, PropTemplate } from './assets';
import type { RouteCourse } from './track';
import { C, Owned, PALETTE, SUN_DIR, buildSky, mat4, rng, roadTexture } from './world';
import type { World } from './world';

interface BiomeLook {
  sky: { top: string; mid: string; horizon: string; fog: string };
  ground: string; ground2: string; dark: string; dry: string;
  rock: string; rockDark: string; fast: string; rough: string; sand: string; bed: string;
  water: string; road: string;
  hemiSky: string; hemiGround: string; sun: string;
  trees: PropName[]; treeDensity: number;
}

const LOOKS: Record<Biome, BiomeLook> = {
  golden: {
    sky: { top: PALETTE.skyTop, mid: PALETTE.skyMid, horizon: PALETTE.horizon, fog: PALETTE.fog },
    ground: PALETTE.meadow, ground2: PALETTE.meadow2, dark: PALETTE.meadowDark, dry: PALETTE.dry,
    rock: PALETTE.rock, rockDark: PALETTE.rockDark, fast: '#E6C48C', rough: '#A98E74', sand: PALETTE.sand, bed: '#5E8F86',
    water: PALETTE.sea, road: '#FFFFFF', hemiSky: '#FFF1DE', hemiGround: '#C6DE8E', sun: PALETTE.sun,
    trees: ['broadleaf_a', 'broadleaf_b', 'pine_a', 'pine_b', 'bush_a'], treeDensity: 1,
  },
  coast: {
    sky: { top: '#5FA9E0', mid: '#8FCBEF', horizon: '#FFF0C8', fog: '#D6ECF0' },
    ground: '#A8D86C', ground2: '#93CB5E', dark: '#78B455', dry: '#D9DC86',
    rock: '#D8B38E', rockDark: '#B08463', fast: '#F0DDA8', rough: '#B8A486', sand: '#F3E2B0', bed: '#4D9DA3',
    water: '#3FB7C8', road: '#FFFFFF', hemiSky: '#F4FBFF', hemiGround: '#CDE6A0', sun: '#FFF4E0',
    trees: ['palm_a', 'palm_b', 'broadleaf_a', 'bush_a'], treeDensity: 0.8,
  },
  snow: {
    sky: { top: '#7FA6DA', mid: '#B4CCEC', horizon: '#F4EEF2', fog: '#E4ECF4' },
    ground: '#F3F6FB', ground2: '#E2EAF4', dark: '#C9D6E6', dry: '#EEF1F6',
    rock: '#9A97A8', rockDark: '#716E80', fast: '#D9D2C8', rough: '#B5B8C6', sand: '#E8E4DE', bed: '#5D7F96',
    water: '#7DB9D6', road: '#E9E6F0', hemiSky: '#F2F6FF', hemiGround: '#CFDCEB', sun: '#FFF2E8',
    trees: ['pine_a', 'pine_b'], treeDensity: 0.9,
  },
  desert: {
    sky: { top: '#E58A5C', mid: '#F0AD78', horizon: '#FFE1A4', fog: '#F5D3A2' },
    ground: '#E7C189', ground2: '#DDB277', dark: '#CFA067', dry: '#EED29C',
    rock: '#C9794D', rockDark: '#9A5634', fast: '#F2D9A8', rough: '#B48660', sand: '#EBC98F', bed: '#4F9C9A',
    water: '#46B3B5', road: '#FFF4E0', hemiSky: '#FFEBD2', hemiGround: '#E3C08C', sun: '#FFE2BE',
    trees: ['palm_a', 'bush_a', 'palm_b'], treeDensity: 0.25,
  },
};

const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Render grid step in heightfield cells (2 => 4 m quads). */
const RENDER_STEP = 2;
const GATE_COLORS = { start: ['#111111', '#FFFFFF'], mid: ['#FF7A1A', '#FFFFFF'] } as const;

function checkerTexture(own: Owned, a: string, b: string, cols: number, rows: number): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cols * 16; cv.height = rows * 16;
  const g = cv.getContext('2d')!;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { g.fillStyle = (x + y) % 2 ? a : b; g.fillRect(x * 16, y * 16, 16, 16); }
  const t = own.tex(new THREE.CanvasTexture(cv));
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.NearestFilter;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

export interface RouteWorld extends World {
  /** Highlight gate `i` as the next target (poles glow and pulse). -1 = none. */
  setActiveGate(i: number): void;
}

export function buildRouteWorld(scene: THREE.Scene, assets: Assets, course: RouteCourse, opts: { shadows?: boolean; shadowMapSize?: number } = {}): RouteWorld {
  const t0 = performance.now();
  const t: RouteTerrain = course.terrain;
  const def = course.def;
  const look = LOOKS[def.biome];
  const own = new Owned();
  const root = new THREE.Group(); root.name = 'route-world';
  scene.add(root);

  // ---------------------------------------------------------------- atmosphere + light
  const fogCol = C(look.sky.fog);
  scene.background = fogCol.clone();
  scene.fog = new THREE.Fog(fogCol, 260, 1400);
  const sky = buildSky(own, look.sky);
  scene.add(sky);
  const hemi = new THREE.HemisphereLight(look.hemiSky, look.hemiGround, 1.35);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(look.sun, 2.3);
  sun.castShadow = opts.shadows ?? true;
  sun.shadow.mapSize.set(opts.shadowMapSize ?? 2048, opts.shadowMapSize ?? 2048);
  const SH = 60;
  Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 700 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  // ---------------------------------------------------------------- terrain mesh
  {
    const step = RENDER_STEP, cell = t.cell;
    const nxR = Math.floor((t.nx - 1) / step) + 1, nzR = Math.floor((t.nz - 1) / step) + 1;
    const X = (i: number) => t.x0 + i * step * cell, Z = (j: number) => t.z0 + j * step * cell;
    const Hs = new Float32Array(nxR * nzR);
    for (let j = 0; j < nzR; j++) for (let i = 0; i < nxR; i++) Hs[j * nxR + i] = t.heights[(j * step) * t.nx + i * step];
    const quads = (nxR - 1) * (nzR - 1);
    const pos = new Float32Array(quads * 18), col = new Float32Array(quads * 18);
    const P = {
      ground: C(look.ground), ground2: C(look.ground2), dark: C(look.dark), dry: C(look.dry), rock: C(look.rock), rockDark: C(look.rockDark),
      fast: C(look.fast), rough: C(look.rough), sand: C(look.sand), bed: C(look.bed), verge: C(look.dry),
    };
    const fr = rng(def.seed + 5);
    const tmp = new THREE.Color(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), ab = new THREE.Vector3();
    let o = 0;
    const emit = (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number) => {
      a.set(X(i0), Hs[j0 * nxR + i0], Z(j0)); b.set(X(i1), Hs[j1 * nxR + i1], Z(j1)); c.set(X(i2), Hs[j2 * nxR + i2], Z(j2));
      n.subVectors(b, a).cross(ab.subVectors(c, a)).normalize();
      const cx = (a.x + b.x + c.x) / 3, cz = (a.z + b.z + c.z) / 3, ch = (a.y + b.y + c.y) / 3;
      const s: Surface = t.surfaceAt(cx, cz);
      tmp.copy(P.ground).lerp(P.ground2, ss(0.35, 0.65, fr() * 0.3 + ((Math.sin(cx * 0.013) + Math.cos(cz * 0.011)) * 0.25 + 0.5) * 0.7));
      tmp.lerp(P.dark, ss(12, 60, ch) * 0.6);
      const rd = t.roadDistAt(cx, cz);
      tmp.lerp(P.verge, (1 - ss(def.roadHalf + 0.5, def.roadHalf + 6, rd)) * 0.7);
      if (s === 'fast') tmp.lerp(P.fast, 0.85);
      else if (s === 'rough') tmp.copy(P.rough).multiplyScalar(0.85 + fr() * 0.3);
      else if (s === 'sand') tmp.lerp(P.sand, 0.5);
      tmp.lerp(n.y < 0.55 ? P.rockDark : P.rock, ss(0.86, 0.66, n.y));
      if (ch < def.waterY + 0.4) tmp.lerp(P.bed, ss(def.waterY + 0.4, def.waterY - 1.5, ch));
      if (ch < def.waterY - 6) tmp.copy(P.rockDark).multiplyScalar(0.35 + 0.65 * ss(def.waterY - 30, def.waterY - 6, ch)); // chasm depths
      tmp.multiplyScalar(0.95 + fr() * 0.08);
      for (const v of [a, b, c]) { pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z; col[o] = tmp.r; col[o + 1] = tmp.g; col[o + 2] = tmp.b; o += 3; }
    };
    for (let j = 0; j < nzR - 1; j++) for (let i = 0; i < nxR - 1; i++) {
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
    root.add(mesh);
  }

  // ---------------------------------------------------------------- road ribbon
  {
    const R = t.road, half = def.roadHalf;
    const cols = [-1, -0.75, -0.4, 0, 0.4, 0.75, 1].map((f) => f * half);
    const pos = new Float32Array(R.length * cols.length * 3), uv = new Float32Array(R.length * cols.length * 2);
    R.forEach((p, r) => {
      const rx = Math.cos(p.h), rz = -Math.sin(p.h);
      cols.forEach((l, ci) => {
        const k = r * cols.length + ci, f = l / half;
        const x = p.x + rx * l, z = p.z + rz * l;
        pos[k * 3] = x; pos[k * 3 + 1] = Math.max(p.y, t.terrainAt(x, z)) + 0.08 + 0.03 * (1 - f * f); pos[k * 3 + 2] = z;
        uv[k * 2] = (l + half) / (2 * half); uv[k * 2 + 1] = p.s / 25;
      });
    });
    const idx: number[] = [];
    for (let r = 0; r < R.length - 1; r++) for (let ci = 0; ci < cols.length - 1; ci++) {
      const a = r * cols.length + ci, b = a + 1, d = a + cols.length, e = d + 1;
      idx.push(a, b, d, b, e, d);
    }
    const geo = own.geo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    if (nrm.getY(0) < 0) { for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; geo.setIndex(idx); geo.computeVertexNormals(); }
    const mesh = new THREE.Mesh(geo, own.mat(new THREE.MeshLambertMaterial({ map: roadTexture(own, half * 2), color: look.road })));
    mesh.receiveShadow = true;
    mesh.name = 'road';
    root.add(mesh);
  }

  // ---------------------------------------------------------------- water (lakes)
  const waterMat = own.mat(new THREE.MeshStandardMaterial({ color: look.water, roughness: 0.25, metalness: 0.05, transparent: true, opacity: 0.85, flatShading: true }));
  for (const lk of def.lakes) {
    const ex = lk.x1 - lk.x0, ez = lk.z1 - lk.z0, len = Math.hypot(ex, ez);
    const r = lk.r + 3.5;
    const shape = new THREE.Shape();
    const ang = Math.atan2(ez, ex);
    const seg = 14;
    // stadium outline in local (along, across) coords
    for (let k = 0; k <= seg; k++) { const a = -Math.PI / 2 + (Math.PI * k) / seg; const x = len / 2 + Math.cos(a) * r, y = Math.sin(a) * r; if (k === 0) shape.moveTo(x, y); else shape.lineTo(x, y); }
    for (let k = 0; k <= seg; k++) { const a = Math.PI / 2 + (Math.PI * k) / seg; shape.lineTo(-len / 2 + Math.cos(a) * r, Math.sin(a) * r); }
    const geo = own.geo(new THREE.ShapeGeometry(shape, 4));
    geo.rotateX(Math.PI / 2); // shape y -> world z
    const mesh = new THREE.Mesh(geo, waterMat);
    mesh.rotation.y = -ang;
    mesh.position.set((lk.x0 + lk.x1) / 2, def.waterY, (lk.z0 + lk.z1) / 2);
    mesh.name = 'lake';
    root.add(mesh);
  }

  // ---------------------------------------------------------------- ramps
  {
    const wood = C('#C98B4E'), stripe = C('#FF7A1A'), white = C('#FFF6E3'), side = C('#8F6142');
    const pos: number[] = [], col: number[] = [];
    const tri = (p: THREE.Vector3[], c: THREE.Color) => { for (const v of p) { pos.push(v.x, v.y, v.z); col.push(c.r, c.g, c.b); } };
    for (const r of def.ramps) {
      const s = Math.sin(r.heading), co = Math.cos(r.heading);
      const P = (u: number, v: number, top: boolean) => {
        const x = r.x + s * u + co * v, z = r.z + co * u - s * v;
        const g = t.terrainAt(x, z);
        return new THREE.Vector3(x, top ? g + (r.height * (u + r.length)) / r.length + 0.04 : g - 0.3, z);
      };
      const W = r.width / 2, N = 8;
      for (let k = 0; k < N; k++) {
        const u0 = -r.length + (r.length * k) / N, u1 = -r.length + (r.length * (k + 1)) / N;
        const c = k === N - 1 ? white : k % 2 ? wood : wood.clone().multiplyScalar(0.92);
        // top face with chevron stripes in the middle third
        for (const [v0, v1] of [[-W, -W / 3], [-W / 3, W / 3], [W / 3, W]] as const) {
          const cc = v0 === -W / 3 && k % 2 === 0 ? stripe : c;
          tri([P(u0, v0, true), P(u1, v1, true), P(u1, v0, true)], cc);
          tri([P(u0, v0, true), P(u0, v1, true), P(u1, v1, true)], cc);
        }
        // side walls
        for (const v of [-W, W]) {
          tri([P(u0, v, false), P(u1, v, true), P(u0, v, true)], side);
          tri([P(u0, v, false), P(u1, v, false), P(u1, v, true)], side);
        }
      }
      // lip face
      tri([P(0, -W, false), P(0, W, true), P(0, -W, true)], side);
      tri([P(0, -W, false), P(0, W, false), P(0, W, true)], side);
    }
    if (pos.length) {
      const geo = own.geo(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, own.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide })));
      mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'ramps';
      root.add(mesh);
    }
  }

  // ---------------------------------------------------------------- gates: two flag poles + checker strip
  const gateGroups: { group: THREE.Group; poles: THREE.Mesh[]; flags: THREE.Mesh[]; gate: RouteGate }[] = [];
  const poleGeo = own.geo(new THREE.CylinderGeometry(0.16, 0.2, 7, 8));
  poleGeo.translate(0, 3.5, 0);
  const capGeo = own.geo(new THREE.SphereGeometry(0.38, 10, 8));
  capGeo.translate(0, 7.2, 0);
  const flagGeo = own.geo(new THREE.PlaneGeometry(2.4, 1.5, 6, 1));
  flagGeo.translate(1.2, 6.1, 0);
  const poleMat = own.mat(new THREE.MeshLambertMaterial({ color: '#F4F1EA' }));
  const poleActive = own.mat(new THREE.MeshLambertMaterial({ color: '#FFD23F', emissive: '#FFB000', emissiveIntensity: 0.9 }));
  const startTex = checkerTexture(own, GATE_COLORS.start[0], GATE_COLORS.start[1], 4, 2);
  const midTex = checkerTexture(own, GATE_COLORS.mid[0], GATE_COLORS.mid[1], 4, 2);
  const flagStart = own.mat(new THREE.MeshLambertMaterial({ map: startTex, side: THREE.DoubleSide }));
  const flagMid = own.mat(new THREE.MeshLambertMaterial({ map: midTex, side: THREE.DoubleSide }));
  def.gates.forEach((g, gi) => {
    const isEnd = gi === 0 || gi === def.gates.length - 1;
    const group = new THREE.Group(); group.name = `gate-${gi}`;
    const cs = Math.cos(g.heading), sn = Math.sin(g.heading);
    const poles: THREE.Mesh[] = [], flags: THREE.Mesh[] = [];
    for (const side of [-1, 1]) {
      const x = g.x + cs * g.halfWidth * side, z = g.z - sn * g.halfWidth * side;
      const y = t.groundAt(x, z) - 0.2;
      const pole = new THREE.Mesh(poleGeo, poleMat); pole.position.set(x, y, z); pole.castShadow = true;
      const cap = new THREE.Mesh(capGeo, poleMat); cap.position.copy(pole.position);
      const flag = new THREE.Mesh(flagGeo, isEnd ? flagStart : flagMid);
      flag.position.copy(pole.position);
      flag.rotation.y = g.heading + Math.PI / 2 + (side > 0 ? 0 : Math.PI); // flags point outward from the gate
      group.add(pole, cap, flag);
      poles.push(pole, cap); flags.push(flag);
    }
    // checker strip draped on the ground across the full gate width
    const segs = Math.max(4, Math.round(g.halfWidth));
    const pos: number[] = [], uv: number[] = [];
    const depth = isEnd ? 3 : 1.6;
    for (let k = 0; k <= segs; k++) {
      const v = -g.halfWidth + (2 * g.halfWidth * k) / segs;
      for (const u of [-depth / 2, depth / 2]) {
        const x = g.x + sn * u + cs * v, z = g.z + cs * u - sn * v;
        pos.push(x, t.groundAt(x, z) + 0.12, z);
        uv.push((v + g.halfWidth) / (depth * 0.5), u > 0 ? (isEnd ? 2 : 1) : 0);
      }
    }
    const idx: number[] = [];
    for (let k = 0; k < segs; k++) { const a = k * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const sg = own.geo(new THREE.BufferGeometry());
    sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    sg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    sg.setIndex(idx); sg.computeVertexNormals();
    const stripTex = (isEnd ? startTex : midTex).clone(); own.tex(stripTex); stripTex.needsUpdate = true;
    stripTex.repeat.set(0.5, 0.5);
    const strip = new THREE.Mesh(sg, own.mat(new THREE.MeshLambertMaterial({ map: stripTex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, transparent: !isEnd, opacity: isEnd ? 1 : 0.85 })));
    strip.receiveShadow = true;
    group.add(strip);
    root.add(group);
    gateGroups.push({ group, poles, flags, gate: g });
  });
  let activeGate = -1;
  const setActiveGate = (i: number) => {
    if (i === activeGate) return;
    gateGroups.forEach((gg, k) => { for (const p of gg.poles) p.material = k === i ? poleActive : poleMat; for (const p of gg.poles) p.scale.setScalar(1); });
    activeGate = i;
  };

  // ---------------------------------------------------------------- props
  const lists = new Map<PropName, THREE.Matrix4[]>();
  const push = (name: PropName, m: THREE.Matrix4) => { const l = lists.get(name) ?? []; l.push(m); lists.set(name, l); };
  const rand = rng(def.seed * 7 + 11);
  const axes = def.gates.slice(1).map((g, i) => ({ x0: def.gates[i].x, z0: def.gates[i].z, x1: g.x, z1: g.z, r: 18 }));
  const clearOfLines = (x: number, z: number) =>
    axes.every((a) => capsuleDist(a, x, z) > a.r) && def.ramps.every((r) => Math.hypot(r.x - x, r.z - z) > r.length + 10)
    && def.gates.every((g) => Math.hypot(g.x - x, g.z - z) > g.halfWidth + 6);
  const slopeAt = (x: number, z: number) => Math.max(Math.abs(t.terrainAt(x + 1.5, z) - t.terrainAt(x - 1.5, z)), Math.abs(t.terrainAt(x, z + 1.5) - t.terrainAt(x, z - 1.5))) / 3;
  const b = def.bounds;
  const area = (b.maxX - b.minX) * (b.maxZ - b.minZ);
  const nTrees = Math.round((area / 1100) * look.treeDensity);
  for (let k = 0; k < nTrees; k++) {
    const x = b.minX + rand() * (b.maxX - b.minX), z = b.minZ + rand() * (b.maxZ - b.minZ);
    const s = t.surfaceAt(x, z);
    if (s === 'road' || s === 'water' || s === 'fast' || s === 'rough' || s === 'rock') continue;
    if (t.roadDistAt(x, z) < def.roadHalf + 7 || slopeAt(x, z) > 0.45 || !clearOfLines(x, z)) continue;
    // clumps: skip some trees in "meadow" patches
    if (Math.sin(x * 0.021 + def.seed) * Math.cos(z * 0.017) > 0.35) continue;
    const name = look.trees[Math.floor(rand() * look.trees.length)];
    const sc = 0.8 + rand() * 0.6;
    push(name, mat4(x, t.terrainAt(x, z) - 0.15, z, rand() * 6.28, sc));
  }
  // boulders in rough zones, rocks on chasm rims and around mesas
  for (const zn of def.zones) {
    if (zn.surface !== 'rough') continue;
    const len = Math.hypot(zn.x1 - zn.x0, zn.z1 - zn.z0);
    const n = Math.round(((len + zn.r) * zn.r) / 55);
    for (let k = 0; k < n; k++) {
      const f = rand(), a = rand() * 6.28, rr = Math.sqrt(rand()) * zn.r;
      const x = zn.x0 + (zn.x1 - zn.x0) * f + Math.cos(a) * rr, z = zn.z0 + (zn.z1 - zn.z0) * f + Math.sin(a) * rr;
      if (t.surfaceAt(x, z) !== 'rough') continue;
      const nm: PropName = (['rock_a', 'rock_b', 'rock_c'] as const)[Math.floor(rand() * 3)];
      push(nm, mat4(x, t.terrainAt(x, z) - 0.2, z, rand() * 6.28, 0.35 + rand() * 0.5));
    }
  }
  for (const ch of def.chasms) {
    for (let k = 0; k < 24; k++) {
      const f = rand(), side = rand() < 0.5 ? -1 : 1;
      const ex = ch.x1 - ch.x0, ez = ch.z1 - ch.z0, L = Math.hypot(ex, ez);
      const off = ch.r + 2 + rand() * 6;
      const x = ch.x0 + ex * f + (ez / L) * off * side, z = ch.z0 + ez * f - (ex / L) * off * side;
      if (!clearOfLines(x, z) || t.roadDistAt(x, z) < def.roadHalf + 3) continue;
      push((['rock_a', 'rock_b'] as const)[k % 2], mat4(x, t.terrainAt(x, z) - 0.3, z, rand() * 6.28, 0.5 + rand() * 0.7));
    }
  }
  // big cliffs ring the border
  const per = 2 * ((b.maxX - b.minX) + (b.maxZ - b.minZ));
  for (let d = 0; d < per; d += 55) {
    let x: number, z: number;
    const w = b.maxX - b.minX, h = b.maxZ - b.minZ;
    if (d < w) { x = b.minX + d; z = b.minZ - 14; } else if (d < w + h) { x = b.maxX + 14; z = b.minZ + d - w; }
    else if (d < 2 * w + h) { x = b.maxX - (d - w - h); z = b.maxZ + 14; } else { x = b.minX - 14; z = b.maxZ - (d - 2 * w - h); }
    push('cliff_a', mat4(x, t.terrainAt(x, z) - 4, z, rand() * 6.28, 2.2 + rand() * 1.6));
  }
  const inst = (tpl: PropTemplate, mats: THREE.Matrix4[], cast: boolean) => {
    // tile into ~250 m buckets so frustum culling works
    const buckets = new Map<string, THREE.Matrix4[]>();
    const v = new THREE.Vector3();
    for (const m of mats) { v.setFromMatrixPosition(m); const k = `${Math.floor(v.x / 250)},${Math.floor(v.z / 250)}`; (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(m); }
    for (const list of buckets.values()) for (const part of tpl.parts) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, list.length);
      own.inst.add(im);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = cast; im.receiveShadow = true;
      im.computeBoundingSphere();
      im.name = tpl.name;
      root.add(im);
    }
  };
  for (const [name, mats] of lists) inst(assets.prop(name), mats, name !== 'cliff_a');

  // clouds
  const clouds = new THREE.Group(); clouds.name = 'clouds';
  const cr = rng(def.seed + 99);
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const cloudMats: THREE.Matrix4[] = [];
  for (let i = 0; i < 26; i++) {
    const a = cr() * Math.PI * 2, r = 250 + cr() * 700, s = 2.6 + cr() * 2.8;
    cloudMats.push(mat4(cx + Math.cos(a) * r, 130 + cr() * 140, cz + Math.sin(a) * r, cr() * 6.28, s, s * (0.7 + cr() * 0.4), s));
  }
  for (const part of assets.prop('cloud_a').parts) {
    const m = own.mat(new THREE.MeshLambertMaterial({ color: '#FFFFFF', emissive: C(look.sky.horizon), emissiveIntensity: 0.5, flatShading: true, fog: false }));
    const im = new THREE.InstancedMesh(part.geometry, m, cloudMats.length);
    own.inst.add(im);
    cloudMats.forEach((mm, i) => im.setMatrixAt(i, mm));
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    clouds.add(im);
  }
  scene.add(clouds);

  console.info(`[route-world] ${def.id} built in ${(performance.now() - t0).toFixed(0)} ms`, Object.fromEntries([...lists].map(([k, v]) => [k, v.length])));

  // ---------------------------------------------------------------- per-frame
  let lastT = 0;
  const update = (time: number, focus: THREE.Vector3, camera: THREE.Camera) => {
    const dt = Math.min(0.1, Math.max(0, time - lastT)); lastT = time;
    sky.position.copy(camera.position);
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(SUN_DIR, 300);
    sun.target.updateMatrixWorld();
    clouds.position.x += dt * 1.5;
    for (const gg of gateGroups) for (const f of gg.flags) {
      f.rotation.z = Math.sin(time * 2.2 + gg.gate.x) * 0.05;
    }
    if (activeGate >= 0) {
      const k = 1 + 0.12 * Math.sin(time * 6);
      for (const p of gateGroups[activeGate].poles) p.scale.set(k, 1, k);
    }
  };
  const setShadowMapSize = (size: number) => {
    if (sun.shadow.mapSize.x === size) return;
    sun.shadow.mapSize.set(size, size);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  };
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    scene.remove(root, sky, clouds, hemi, sun, sun.target);
    sun.dispose(); hemi.dispose();
    own.dispose();
    if (scene.fog) scene.fog = null;
    scene.background = null;
  };
  return { update, sun, setShadowMapSize, dispose, setActiveGate };
}
