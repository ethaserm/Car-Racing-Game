import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * Player / ghost car visual.
 *
 * buildCarMesh() returns synchronously with a light placeholder; the real model
 * (client/public/models/car.glb, built by tools/blender/car.py) is swapped in as soon
 * as it has loaded. Every instance gets its own geometry + material clones, so one
 * car's colour / transparency changes never leak into another.
 *
 * Wheel hierarchy per corner:  steer pivot (rotation.y) -> spin pivot (rotation.x) -> mesh.
 * `wheels` holds the spin pivots, so `w.rotation.x += ...` keeps working unchanged.
 */

const MODEL_URL = `${import.meta.env.BASE_URL}models/car.glb`;
const WHEEL_NAMES = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'] as const;
/** Fallback hub positions (match tools/blender/car.py); replaced by the GLB's node positions. */
const WHEEL_POS: Record<(typeof WHEEL_NAMES)[number], [number, number, number]> = {
  wheel_FL: [0.84, 0.42, 1.32],
  wheel_FR: [-0.84, 0.42, 1.32],
  wheel_RL: [0.84, 0.42, -1.3],
  wheel_RR: [-0.84, 0.42, -1.3],
};
const MAX_STEER_RAD = 0.45;
export const BODY_MATERIAL_NAME = 'Body';
export const CAR_READY_EVENT = 'carready';

export interface CarMesh {
  group: THREE.Group;
  /** Spin pivots in FL, FR, RL, RR order. Rotate `.x` to roll the wheels. */
  wheels: THREE.Object3D[];
  rearWheelLocal: THREE.Vector3[];
  /** Turn the front wheels; `steer` is the -1..1 input value. */
  setSteer(steer: number): void;
  /** Recolour the material named 'Body' (per-player colour). */
  setBodyColor(color: THREE.ColorRepresentation): void;
  /** Runs once the GLB model has replaced the placeholder (immediately if it already has). */
  onReady(cb: (group: THREE.Group) => void): void;
  readonly isReady: boolean;
}

// ------------------------------------------------------------------ template loading
let templatePromise: Promise<THREE.Object3D> | null = null;

function toLambert(src: THREE.Material): THREE.Material {
  const s = src as THREE.MeshStandardMaterial;
  const m = new THREE.MeshLambertMaterial({
    name: s.name,
    color: s.color ? s.color.clone() : new THREE.Color(0xffffff),
    flatShading: true,
  });
  if (s.emissive && (s.emissive.r > 0 || s.emissive.g > 0 || s.emissive.b > 0)) {
    m.emissive.copy(s.emissive);
    m.emissiveIntensity = s.emissiveIntensity ?? 1;
  }
  src.dispose();
  return m;
}

/** Starts (once) and returns the GLB load. Safe to call early to warm the cache. */
export function preloadCarModel(): Promise<THREE.Object3D> {
  if (!templatePromise) {
    templatePromise = new GLTFLoader().loadAsync(MODEL_URL).then((gltf) => {
      const converted = new Map<THREE.Material, THREE.Material>();
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const swap = (mat: THREE.Material) => {
          let c = converted.get(mat);
          if (!c) { c = toLambert(mat); converted.set(mat, c); }
          return c;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
      });
      return gltf.scene;
    });
  }
  return templatePromise;
}

/** Deep clone with per-instance geometry and material copies. */
function instantiate(template: THREE.Object3D): THREE.Object3D {
  const root = template.clone(true);
  const mats = new Map<THREE.Material, THREE.Material>();
  const cloneMat = (m: THREE.Material) => {
    let c = mats.get(m);
    if (!c) { c = m.clone(); mats.set(m, c); }
    return c;
  };
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry = mesh.geometry.clone();
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(cloneMat) : cloneMat(mesh.material);
    mesh.castShadow = true;
  });
  return root;
}

// ------------------------------------------------------------------ placeholder
const flat = (c: number, name = '') => new THREE.MeshLambertMaterial({ color: c, flatShading: true, name });

function buildPlaceholder(): { body: THREE.Group; wheel: () => THREE.Mesh; dispose: () => void } {
  const body = new THREE.Group();
  const bodyMat = flat(0xf2543d, BODY_MATERIAL_NAME);
  const tub = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.52, 3.9), bodyMat); tub.position.y = 0.78;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.55, 2.0), flat(0x2e3f55)); cabin.position.set(0, 1.3, -0.6);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.1, 1.66), bodyMat); roof.position.set(0, 1.6, -0.78);
  const bumpers = new THREE.Mesh(new THREE.BoxGeometry(1.84, 0.18, 4.1), flat(0x2b2b2b)); bumpers.position.y = 0.5;
  for (const m of [tub, cabin, roof, bumpers]) { m.castShadow = true; body.add(m); }
  const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.32, 12); wheelGeo.rotateZ(Math.PI / 2);
  const wheelMat = flat(0x262626);
  return {
    body,
    wheel: () => { const w = new THREE.Mesh(wheelGeo, wheelMat); w.castShadow = true; return w; },
    dispose: () => {
      wheelGeo.dispose(); wheelMat.dispose();
      body.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }
      });
    },
  };
}

// ------------------------------------------------------------------ public API
export function buildCarMesh(): CarMesh {
  const group = new THREE.Group();
  group.name = 'carMesh';

  const placeholder = buildPlaceholder();
  group.add(placeholder.body);

  const steerPivots: THREE.Object3D[] = [];
  const wheels: THREE.Object3D[] = [];
  for (const name of WHEEL_NAMES) {
    const steer = new THREE.Group();
    steer.name = `${name}_steer`;
    steer.position.fromArray(WHEEL_POS[name]);
    const spin = new THREE.Group();
    spin.name = `${name}_spin`;
    spin.add(placeholder.wheel());
    steer.add(spin);
    group.add(steer);
    steerPivots.push(steer);
    wheels.push(spin);
  }

  let ready = false;
  let bodyColor: THREE.Color | null = null;
  const readyCbs: ((g: THREE.Group) => void)[] = [];

  const applyBodyColor = () => {
    if (!bodyColor) return;
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of list) if (m.name === BODY_MATERIAL_NAME) (m as THREE.MeshLambertMaterial).color.copy(bodyColor!);
    });
  };

  preloadCarModel().then((template) => {
    const model = instantiate(template);
    const carNode = model.getObjectByName('car') ?? model;

    // move the wheel meshes into our pivots, placed at the GLB hub positions
    WHEEL_NAMES.forEach((name, i) => {
      const node = model.getObjectByName(name);
      if (!node) return;
      steerPivots[i].position.copy(node.position);
      node.removeFromParent();
      node.position.set(0, 0, 0);
      const spin = wheels[i];
      const old = spin.children.slice();
      old.forEach((c) => spin.remove(c));
      spin.add(node);
    });
    group.remove(placeholder.body);
    placeholder.dispose();
    carNode.removeFromParent();
    group.add(carNode);

    ready = true;
    applyBodyColor();
    readyCbs.splice(0).forEach((cb) => cb(group));
    (group as THREE.Object3D).dispatchEvent({ type: CAR_READY_EVENT } as never);
  }).catch((err) => {
    console.warn('car.glb failed to load; keeping placeholder car', err);
  });

  return {
    group,
    wheels,
    rearWheelLocal: [new THREE.Vector3(-0.84, 0.1, -1.35), new THREE.Vector3(0.84, 0.1, -1.35)],
    setSteer(steer: number) {
      const a = THREE.MathUtils.clamp(steer, -1, 1) * MAX_STEER_RAD;
      steerPivots[0].rotation.y = a;
      steerPivots[1].rotation.y = a;
    },
    setBodyColor(color: THREE.ColorRepresentation) {
      bodyColor = new THREE.Color(color);
      applyBodyColor();
    },
    onReady(cb: (g: THREE.Group) => void) {
      if (ready) cb(group); else readyCbs.push(cb);
    },
    get isReady() { return ready; },
  };
}
