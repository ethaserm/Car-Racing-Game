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
