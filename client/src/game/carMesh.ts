import * as THREE from 'three';

const flat = (c: number) => new THREE.MeshLambertMaterial({ color: c, flatShading: true });

export interface CarMesh { group: THREE.Group; wheels: THREE.Mesh[]; rearWheelLocal: THREE.Vector3[] }

export function buildCarMesh(): CarMesh {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4), flat(0xF05A4A)); body.position.y = 0.65;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.55, 1.8), flat(0xFFF1D0)); cabin.position.set(0, 1.2, -0.2);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.3, 1.2), flat(0x3A4A6A)); glass.position.set(0, 1.25, -0.2);
  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.1, 0.4), flat(0x2B2B3A)); spoiler.position.set(0, 1.25, -1.9);
  group.add(body, cabin, glass, spoiler);
  for (const x of [-0.6, 0.6]) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.02, 4.02), flat(0xFFE29A)); stripe.position.set(x * 0.3, 0.96, 0); group.add(stripe);
  }
  const wheels: THREE.Mesh[] = [];
  const geo = new THREE.CylinderGeometry(0.42, 0.42, 0.35, 8); geo.rotateZ(Math.PI / 2);
  const mat = flat(0x2B2B3A);
  for (const [x, z] of [[-0.95, 1.3], [0.95, 1.3], [-0.95, -1.3], [0.95, -1.3]]) {
    const w = new THREE.Mesh(geo, mat); w.position.set(x, 0.42, z); group.add(w); wheels.push(w);
  }
  return { group, wheels, rearWheelLocal: [new THREE.Vector3(-0.95, 0.15, -1.4), new THREE.Vector3(0.95, 0.15, -1.4)] };
}
