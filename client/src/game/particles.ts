import * as THREE from 'three';

export const TIER_COLORS = [0xffffff, 0x3DA5FF, 0xFF9F1C, 0xB65CFF] as const;
const MAX = 400;

export class Sparks {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private col = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private life = new Float32Array(MAX);
  private head = 0;
  private c = new THREE.Color();

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.35, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.points.frustumCulled = false;
    this.pos.fill(-9999);
  }

  emit(p: THREE.Vector3, tier: number, carVel: THREE.Vector3) {
    this.c.set(TIER_COLORS[tier]);
    const i = this.head; this.head = (this.head + 1) % MAX;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([carVel.x * 0.3 + (Math.random() - 0.5) * 4, 1.5 + Math.random() * 3, carVel.z * 0.3 + (Math.random() - 0.5) * 4], i * 3);
    this.col.set([this.c.r, this.c.g, this.c.b], i * 3);
    this.life[i] = 0.5 + Math.random() * 0.3;
  }

  update(dt: number) {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.pos[i * 3 + 1] = -9999; continue; }
      this.vel[i * 3 + 1] -= 14 * dt;
      for (let k = 0; k < 3; k++) this.pos[i * 3 + k] += this.vel[i * 3 + k] * dt;
      if (this.pos[i * 3 + 1] < 0.05) { this.pos[i * 3 + 1] = 0.05; this.vel[i * 3 + 1] *= -0.3; }
      const f = Math.min(1, this.life[i] * 2.5);
      // fade via colour (additive blending)
      void f;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }
}

/** Boost speed-lines: streaks flying past the camera, opacity follows boost. */
export class SpeedLines {
  readonly mesh: THREE.LineSegments;
  private seeds: THREE.Vector3[] = [];
  private mat: THREE.LineBasicMaterial;
  private t = 0;
  constructor(private count = 60) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 6), 3));
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, r = 1.2 + Math.random() * 2.5;
      this.seeds.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r * 0.7, Math.random()));
    }
    this.mat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthTest: false, fog: false });
    this.mesh = new THREE.LineSegments(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
  }
  update(dt: number, strength: number) {
    this.mat.opacity = Math.min(0.7, strength * 1.5);
    this.mesh.visible = strength > 0.01;
    if (!this.mesh.visible) return;
    this.t += dt * (2 + strength * 4);
    const p = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const len = 1 + strength * 4;
    for (let i = 0; i < this.count; i++) {
      const s = this.seeds[i];
      const z = -(((s.z + this.t) % 1) * 14) - 2; // in camera space, forward = -z
      p.setXYZ(i * 2, s.x, s.y, z);
      p.setXYZ(i * 2 + 1, s.x, s.y, z - len);
    }
    p.needsUpdate = true;
  }
}

/** Tyre marks: a ring buffer of dark ground quads laid down behind each rear wheel while drifting. */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private head = 0;
  private last: (THREE.Vector3 | null)[] = [null, null];
  constructor(private cap = 900, private halfWidth = 0.15) {
    this.pos = new Float32Array(cap * 4 * 3).fill(0);
    const idx = new Uint32Array(cap * 6);
    for (let i = 0; i < cap; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.MeshBasicMaterial({
      color: 0x1b1a20, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: true,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  /** Lay a segment for wheel `w` (0/1) ending at world position `p`; `active` false breaks the trail. */
  add(w: number, p: THREE.Vector3, active: boolean) {
    const prev = this.last[w];
    if (!active) { this.last[w] = null; return; }
    if (!prev) { this.last[w] = p.clone(); return; }
    const dx = p.x - prev.x, dz = p.z - prev.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.25) return; // wait for enough travel
    if (len > 6) { prev.copy(p); return; } // teleport
    const nx = (-dz / len) * this.halfWidth, nz = (dx / len) * this.halfWidth;
    const y = 0.07;
    const o = this.head * 12;
    this.head = (this.head + 1) % this.cap;
    const a = this.pos;
    a[o] = prev.x + nx; a[o + 1] = y; a[o + 2] = prev.z + nz;
    a[o + 3] = prev.x - nx; a[o + 4] = y; a[o + 5] = prev.z - nz;
    a[o + 6] = p.x + nx; a[o + 7] = y; a[o + 8] = p.z + nz;
    a[o + 9] = p.x - nx; a[o + 10] = y; a[o + 11] = p.z - nz;
    (this.mesh.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    prev.copy(p);
  }

  /** Break trails (e.g. after a respawn) and optionally wipe everything. */
  reset(clear = false) {
    this.last[0] = this.last[1] = null;
    if (clear) { this.pos.fill(0); this.head = 0; (this.mesh.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true; }
  }
}
