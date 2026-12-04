import * as THREE from 'three';
import { track, trackAt, ROAD_LENGTH, ROAD_WIDTH, WALL_HALF } from './track';

const flat = (c: number) => new THREE.MeshLambertMaterial({ color: c, flatShading: true });

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

export function buildWorld(scene: THREE.Scene): void {
  // Sky gradient dome
  const skyGeo = new THREE.SphereGeometry(900, 24, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color('#F08A6C') }, bot: { value: new THREE.Color('#FFE29A') } },
    vertexShader: 'varying float vY; void main(){ vY = normalize(position).y; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bot; varying float vY; void main(){ gl_FragColor = vec4(mix(bot, top, smoothstep(0.0, 0.75, vY)), 1.0); }',
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));
  scene.background = new THREE.Color('#FFE29A');
  scene.fog = new THREE.Fog('#FFD9A0', 120, 520);

  // Lights
  scene.add(new THREE.HemisphereLight('#FFE9C4', '#B2D463', 0.85));
  const sun = new THREE.DirectionalLight('#FFC27A', 1.6);
  sun.position.set(-200, 120, 250);
  scene.add(sun);

  // Sun disc
  const disc = new THREE.Mesh(new THREE.CircleGeometry(40, 24), new THREE.MeshBasicMaterial({ color: '#FFF3C4', fog: false }));
  disc.position.set(-300, 90, 700);
  disc.lookAt(0, 0, 0);
  scene.add(disc);

  // Meadow
  const cx = track.reduce((a, p) => a + p.x, 0) / track.length, cz = track.reduce((a, p) => a + p.z, 0) / track.length;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), flat(0xB2D463));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(cx, -0.05, cz);
  scene.add(ground);

  const rand = rng(1234);
  const dist = (x: number, z: number) => {
    let d = Infinity;
    for (let i = 0; i < track.length; i += 3) d = Math.min(d, Math.hypot(track[i].x - x, track[i].z - z));
    return d;
  };

  // Hills
  const hillMats = [flat(0x9CC25A), flat(0xC4B86A), flat(0x8DB352)];
  for (let i = 0; i < 28; i++) {
    const a = rand() * Math.PI * 2, r = 180 + rand() * 380;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    if (dist(x, z) < 50) continue;
    const rad = 40 + rand() * 70, h = 15 + rand() * 40;
    const hill = new THREE.Mesh(new THREE.ConeGeometry(rad, h, 7), hillMats[i % 3]);
    hill.position.set(x, h / 2 - 1, z);
    hill.rotation.y = rand() * 3;
    scene.add(hill);
  }

  // Road ribbon
  const pos: number[] = [], idx: number[] = [];
  const loop = [...track, { ...track[0], s: ROAD_LENGTH }];
  const nz = loop.length;
  for (const p of loop) {
    const rx = Math.cos(p.h), rz = -Math.sin(p.h); // right-hand side perpendicular
    pos.push(p.x - rx * ROAD_WIDTH / 2, 0.02, p.z - rz * ROAD_WIDTH / 2, p.x + rx * ROAD_WIDTH / 2, 0.02, p.z + rz * ROAD_WIDTH / 2);
  }
  for (let i = 0; i < nz - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  rg.setIndex(idx);
  rg.computeVertexNormals();
  const road = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({ color: 0xE8D9AE, side: THREE.DoubleSide }));
  scene.add(road);

  // Dashed centre line
  const dash = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.02, 3), new THREE.MeshBasicMaterial({ color: 0xFFFFFF, fog: true }), Math.floor(ROAD_LENGTH / 8));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < dash.count; i++) {
    const p = trackAt(i * 8 + 4);
    e.set(0, p.h, 0); q.setFromEuler(e);
    m.compose(new THREE.Vector3(p.x, 0.06, p.z), q, new THREE.Vector3(1, 1, 1));
    dash.setMatrixAt(i, m);
  }
  scene.add(dash);

  // Edge posts
  const postGeo = new THREE.BoxGeometry(0.3, 1, 0.3);
  const posts = new THREE.InstancedMesh(postGeo, flat(0xFFFFFF), Math.floor(ROAD_LENGTH / 10) * 2);
  const tops = new THREE.InstancedMesh(new THREE.BoxGeometry(0.32, 0.25, 0.32), flat(0xF05A4A), posts.count);
  let n = 0;
  for (let i = 0; i < ROAD_LENGTH / 10; i++) {
    const p = trackAt(i * 10);
    for (const side of [-1, 1]) {
      const x = p.x + Math.cos(p.h) * side * (ROAD_WIDTH / 2 + 0.6), z = p.z - Math.sin(p.h) * side * (ROAD_WIDTH / 2 + 0.6);
      m.makeTranslation(x, 0.5, z); posts.setMatrixAt(n, m);
      m.makeTranslation(x, 0.95, z); tops.setMatrixAt(n, m);
      n++;
    }
  }
  scene.add(posts, tops);

  // Low barriers along the walls
  const barGeo = new THREE.BoxGeometry(0.5, 0.7, 4.2);
  const bars = new THREE.InstancedMesh(barGeo, flat(0xF05A4A), Math.floor(ROAD_LENGTH / 4) * 2);
  const barQ = new THREE.Quaternion(), barS = new THREE.Vector3(1, 1, 1), barP = new THREE.Vector3(), barE = new THREE.Euler();
  let bn = 0;
  for (let i = 0; i < ROAD_LENGTH / 4; i++) {
    const p = trackAt(i * 4);
    barE.set(0, p.h, 0); barQ.setFromEuler(barE);
    for (const side of [-1, 1]) {
      barP.set(p.x + Math.cos(p.h) * side * (WALL_HALF + 0.25), 0.35, p.z - Math.sin(p.h) * side * (WALL_HALF + 0.25));
      m.compose(barP, barQ, barS); bars.setMatrixAt(bn++, m);
    }
  }
  bars.instanceMatrix.needsUpdate = true;
  scene.add(bars);

  // Start / finish gate: slim poles with a checkered banner
  const gate = new THREE.Group();
  const poleGeo = new THREE.CylinderGeometry(0.12, 0.12, 5, 6);
  for (const s of [-1, 1]) { const pl = new THREE.Mesh(poleGeo, flat(0xF05A4A)); pl.position.set(s * (ROAD_WIDTH / 2 + 0.8), 2.5, 0); gate.add(pl); }
  const c = document.createElement('canvas'); c.width = 128; c.height = 16;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#222' : '#fff'; g.fillRect(i * 8, j * 8, 8, 8); }
  const tex = new THREE.CanvasTexture(c); tex.magFilter = THREE.NearestFilter;
  const banner = new THREE.Mesh(new THREE.BoxGeometry(ROAD_WIDTH + 1.6, 0.7, 0.1), new THREE.MeshBasicMaterial({ map: tex }));
  banner.position.y = 4.6; gate.add(banner);
  const fp = trackAt(0);
  gate.position.set(fp.x, 0, fp.z); gate.rotation.y = fp.h;
  scene.add(gate);

  // Trees
  const trunkM = flat(0x8A5A3C), leafMs = [flat(0x5FA84A), flat(0x7BB84E), flat(0xE0A040)];
  for (let i = 0; i < 90; i++) {
    const p = trackAt(rand() * ROAD_LENGTH);
    const side = rand() < 0.5 ? -1 : 1, off = WALL_HALF + 3 + rand() * 45;
    const x = p.x + Math.cos(p.h) * side * off, z = p.z - Math.sin(p.h) * side * off;
    const t = new THREE.Group(), sc = 0.8 + rand() * 0.9;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 2, 5), trunkM); trunk.position.y = 1;
    const l1 = new THREE.Mesh(new THREE.ConeGeometry(2.0, 3.5, 6), leafMs[i % 3]); l1.position.y = 3.6;
    const l2 = new THREE.Mesh(new THREE.ConeGeometry(1.4, 2.8, 6), leafMs[i % 3]); l2.position.y = 5.3;
    t.add(trunk, l1, l2); t.scale.setScalar(sc); t.position.set(x, 0, z);
    scene.add(t);
  }

  // Balloons
  const balloonCols = [0xF05A4A, 0xFFB84A, 0x3DA5FF, 0xB65CFF, 0xFFFFFF];
  const balloons: THREE.Object3D[] = [];
  for (let i = 0; i < 12; i++) {
    const p = trackAt(rand() * ROAD_LENGTH);
    const side = rand() < 0.5 ? -1 : 1, off = 20 + rand() * 60;
    const b = new THREE.Group();
    const body = new THREE.Mesh(new THREE.IcosahedronGeometry(3.5, 0), flat(balloonCols[i % 5])); body.scale.y = 1.2;
    const basket = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1, 1.2), flat(0x8A5A3C)); basket.position.y = -5.5;
    b.add(body, basket);
    b.position.set(p.x + Math.cos(p.h) * side * off, 30 + rand() * 40, p.z - Math.sin(p.h) * side * off);
    b.userData.phase = rand() * 6; b.userData.base = b.position.y;
    scene.add(b); balloons.push(b);
  }
  scene.userData.update = (t: number) => { for (const b of balloons) b.position.y = b.userData.base + Math.sin(t * 0.6 + b.userData.phase) * 1.5; };
}
