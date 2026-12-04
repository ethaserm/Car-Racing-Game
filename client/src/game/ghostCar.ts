import * as THREE from 'three';
import type { GhostFrame } from '@racer/shared';
import { buildCarMesh } from './carMesh';

const GHOST_COLOR = 0x6ab4ff;
const OPACITY = 0.45;

function makeLabel(): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.font = 'bold 30px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#bfe0ff'; ctx.fillText('Ghost', 64, 24);
  }
  const tex = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.8 }));
  sprite.scale.set(2.4, 0.9, 1);
  sprite.position.y = 2.6;
  return sprite;
}

export class GhostCar {
  private group: THREE.Group;
  private materials: THREE.Material[] = [];
  private label: THREE.Sprite | null = null;

  constructor(private scene: THREE.Scene) {
    const car = buildCarMesh();
    const { group } = car;
    const ghostify = () => {
      this.materials.forEach((m) => m.dispose());
      this.materials = [];
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const src = m.material as THREE.MeshLambertMaterial;
        const mat = src.clone();
        mat.color.lerp(new THREE.Color(GHOST_COLOR), 0.65);
        mat.transparent = true; mat.opacity = OPACITY; mat.depthWrite = false;
        m.material = mat;
        m.castShadow = false;
        this.materials.push(mat);
      });
    };
    ghostify();
    car.onReady(ghostify);
    if (typeof document !== 'undefined') {
      this.label = makeLabel();
      group.add(this.label);
    }
    group.visible = false;
    this.group = group;
    scene.add(group);
  }

  update(frame: GhostFrame | null): void {
    if (!frame) { this.group.visible = false; return; }
    this.group.visible = true;
    this.group.position.set(frame.x, frame.y, frame.z);
    this.group.rotation.y = frame.heading;
  }

  dispose(): void {
    this.scene.remove(this.group);
    const geos = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) geos.add(m.geometry); });
    geos.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
    if (this.label) { this.label.material.map?.dispose(); this.label.material.dispose(); }
  }
}
