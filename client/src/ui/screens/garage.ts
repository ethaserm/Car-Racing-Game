// @ts-ignore -- CSS side-effect import is resolved by Vite (no ambient types needed)
import './garage.css';
import * as THREE from 'three';
import { btn, h, type Screen } from './dom';
import {
  buildCarMesh, CARS, carById, DEFAULT_CAR_ID, GARAGE_KEY, isCarId, preloadCarModel, SELECTED_CAR_KEY,
  selectedCarId, type CarMesh,
} from '../../game/carMesh';

/**
 * Garage: pick a car and its paint. Cosmetic only: every car drives with the same shared sim.
 *
 * Storage
 *   racer.car     selected car id (read by game/carMesh.ts buildCarMesh() for the player and ghost car)
 *   racer.garage  { paint: { [carId]: '#rrggbb' }, unlocked: string[], seen: string[], online: number }
 *
 * Unlocks are local and read what the rest of the game already stores:
 *   runs   = tracks with a saved best (racer.best.<id> or racer.medals.<id>) + online races finished
 *   medals = time-trial medals in racer.medals.<trackId> ({ medal: 'gold' | 'silver' | 'bronze' })
 * Once a car is unlocked it stays unlocked (listed in racer.garage.unlocked).
 */

export const PAINTS: readonly { c: string; name: string }[] = [
  { c: '#F2543D', name: 'Sunset red' }, { c: '#FF7A2F', name: 'Tangerine' }, { c: '#FFC43D', name: 'Butter' },
  { c: '#3FA34D', name: 'Fern' }, { c: '#2EC4B6', name: 'Lagoon' }, { c: '#2F7DE1', name: 'Rally blue' },
  { c: '#7B4DFF', name: 'Grape' }, { c: '#F06BA8', name: 'Bubblegum' }, { c: '#FFF6E3', name: 'Cream' }, { c: '#34343C', name: 'Graphite' },
];

type Medal = 'gold' | 'silver' | 'bronze';
export interface GarageProgress { runs: number; medals: number; silverPlus: number; golds: number }
interface Rule { text: string; met(p: GarageProgress): boolean; progress(p: GarageProgress): [number, number] }

const RULES: Record<string, Rule | null> = {
  jeep: null,
  hatch: { text: 'Finish 1 race', met: (p) => p.runs >= 1, progress: (p) => [p.runs, 1] },
  pickup: { text: 'Finish races on 3 tracks or online', met: (p) => p.runs >= 3, progress: (p) => [p.runs, 3] },
  muscle: { text: 'Earn 2 time-trial medals', met: (p) => p.medals >= 2, progress: (p) => [p.medals, 2] },
  buggy: {
    text: 'Win a gold medal, or silver on 3 tracks',
    met: (p) => p.golds >= 1 || p.silverPlus >= 3,
    progress: (p) => (p.golds >= 1 ? [1, 1] : [p.silverPlus, 3]),
  },
};

// ---------------------------------------------------------------- storage
interface GarageStore { paint: Record<string, string>; unlocked: string[]; seen: string[]; online: number }

const lsGet = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* private mode / quota */ } };
const lsKeys = (): string[] => {
  try { return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? ''); } catch { return []; }
};

function loadStore(): GarageStore {
  let o: Partial<GarageStore> = {};
  try { o = JSON.parse(lsGet(GARAGE_KEY) ?? '{}') ?? {}; } catch { /* corrupt: start over */ }
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter(isCarId) : []);
  const paint: Record<string, string> = {};
  if (o.paint && typeof o.paint === 'object') {
    for (const [k, v] of Object.entries(o.paint)) if (isCarId(k) && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) paint[k] = v;
  }
  const online = Number(o.online);
  return { paint, unlocked: ids(o.unlocked), seen: ids(o.seen), online: Number.isFinite(online) && online > 0 ? Math.floor(online) : 0 };
}
const saveStore = (s: GarageStore) => lsSet(GARAGE_KEY, JSON.stringify(s));

/** Counts what unlocks cars from the existing local records. */
export function garageProgress(store = loadStore()): GarageProgress {
  const tracks = new Set<string>();
  let medals = 0, silverPlus = 0, golds = 0;
  for (const k of lsKeys()) {
    if (k.startsWith('racer.best.')) {
      const v = parseFloat(lsGet(k) ?? '');
      if (Number.isFinite(v) && v > 0) tracks.add(k.slice('racer.best.'.length));
    } else if (k.startsWith('racer.medals.')) {
      try {
        const o = JSON.parse(lsGet(k) ?? '{}') as { medal?: Medal | null; bestTotalMs?: number | null };
        if (typeof o.bestTotalMs === 'number' && o.bestTotalMs > 0) tracks.add(k.slice('racer.medals.'.length));
        if (o.medal === 'gold' || o.medal === 'silver' || o.medal === 'bronze') {
          medals++;
          if (o.medal !== 'bronze') silverPlus++;
          if (o.medal === 'gold') golds++;
        }
      } catch { /* ignore */ }
    }
  }
  return { runs: tracks.size + store.online, medals, silverPlus, golds };
}

/** Is `carId` unlocked? Also records newly met rules so an unlock never goes away. */
export function isCarUnlocked(carId: string, store = loadStore(), progress = garageProgress(store)): boolean {
  const rule = RULES[carId];
  return !rule || store.unlocked.includes(carId) || rule.met(progress);
}

/** Call when the local player finishes an online race (counts towards unlocks). */
export function recordOnlineFinish(): void {
  const s = loadStore();
  s.online++;
  saveStore(s);
}

/** Car id to announce in an online room: the selected car if it is unlocked, else the default. */
export function garageCarForOnline(): string {
  const id = selectedCarId();
  return isCarUnlocked(id) ? id : DEFAULT_CAR_ID;
}

// ---------------------------------------------------------------- preview
const LOCKED_TINT = new THREE.Color('#3A3552');

interface Preview {
  canvas: HTMLCanvasElement;
  show(carId: string, paint: string | null, locked: boolean): void;
  start(): void;
  stop(): void;
}

function createPreview(): Preview {
  const canvas = document.createElement('canvas');
  canvas.className = 'mgar-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.set(0, 3.4, 8.7);
  camera.lookAt(0, 0.3, 0);
  scene.add(new THREE.HemisphereLight(0xfff2dc, 0xc88a6a, 1.35));
  const sun = new THREE.DirectionalLight(0xffe0b8, 2.4);
  sun.position.set(4, 7, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 20 });
  sun.shadow.bias = -0.0015;
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0xffa98a, 0.8);
  rim.position.set(-5, 3, -4);
  scene.add(rim);

  // turntable: cream disc with a darker lip, receives the car's shadow
  const table = new THREE.Group();
  const lip = new THREE.Mesh(new THREE.CylinderGeometry(3.25, 3.35, 0.18, 48), new THREE.MeshLambertMaterial({ color: 0xd6c39b }));
  lip.position.y = -0.1;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(3.1, 3.1, 0.02, 48), new THREE.MeshLambertMaterial({ color: 0xfff6e3 }));
  top.receiveShadow = true;
  for (let i = 0; i < 12; i++) { // dashed ring like the track markings
    const d = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.012, 0.09), new THREE.MeshLambertMaterial({ color: 0xe8d9ae }));
    const a = (i / 12) * Math.PI * 2;
    d.position.set(Math.cos(a) * 2.8, 0.016, Math.sin(a) * 2.8);
    d.rotation.y = -a + Math.PI / 2;
    table.add(d);
  }
  table.add(lip, top);
  scene.add(table);

  const cars = new Map<string, CarMesh>();
  let current: CarMesh | null = null;
  let want = { id: '', paint: null as string | null, locked: false };
  let raf = 0;
  let yaw = -0.6;
  let last = 0;
  let drag: { x: number; yaw: number } | null = null;
  let idleUntil = 0;

  const tint = (car: CarMesh) => {
    const def = carById(car.carId);
    car.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      for (const mat of (Array.isArray(m.material) ? m.material : [m.material]) as THREE.MeshLambertMaterial[]) {
        if (!mat.userData.base) { mat.userData.base = mat.color.clone(); mat.userData.emit = mat.emissiveIntensity; }
        if (want.locked) mat.color.copy(LOCKED_TINT);
        else if (mat.name === 'Body') mat.color.set(want.paint ?? def.factory);
        else mat.color.copy(mat.userData.base as THREE.Color);
        mat.emissiveIntensity = want.locked ? 0 : (mat.userData.emit as number);
      }
      m.castShadow = true;
    });
  };

  const show = (id: string, paint: string | null, locked: boolean) => {
    want = { id, paint, locked };
    let car = cars.get(id);
    if (!car) {
      car = buildCarMesh(id);
      cars.set(id, car);
      car.onReady(() => { if (current === car) tint(car!); });
    }
    if (current !== car) {
      if (current) table.remove(current.group);
      table.add(car.group);
      current = car;
      yaw = 0.45; // every car is introduced from its front three-quarter
    }
    tint(car);
  };

  const resize = () => {
    if (!renderer) return;
    const w = canvas.clientWidth, hgt = canvas.clientHeight;
    if (!w || !hgt) return;
    const s = renderer.getSize(new THREE.Vector2());
    if (s.x !== w || s.y !== hgt) {
      renderer.setSize(w, hgt, false);
      camera.aspect = w / hgt;
      // keep the whole turntable in frame on narrow screens
      camera.fov = camera.aspect < 1 ? 30 / Math.max(0.55, camera.aspect) : 30;
      camera.updateProjectionMatrix();
    }
  };

  const frame = (t: number) => {
    raf = requestAnimationFrame(frame);
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
    last = t;
    if (!drag && t > idleUntil) yaw += dt * 0.45;
    table.rotation.y = yaw;
    if (current) for (const w of current.wheels) w.rotation.x = 0;
    current?.setSteer(Math.sin(t / 1400) * 0.6);
    resize();
    renderer?.render(scene, camera);
  };

  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, yaw }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (drag) yaw = drag.yaw + (e.clientX - drag.x) * 0.012; });
  const end = () => { drag = null; idleUntil = performance.now() + 1500; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  return {
    canvas,
    show,
    start() {
      if (!renderer) {
        try {
          renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
          renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
          renderer.shadowMap.enabled = true;
          renderer.shadowMap.type = THREE.PCFSoftShadowMap;
          renderer.setClearColor(0x000000, 0);
        } catch (err) {
          console.warn('[garage] no WebGL preview', err);
          canvas.classList.add('is-off');
          return;
        }
      }
      if (!raf) { last = 0; raf = requestAnimationFrame(frame); }
    },
    stop() { if (raf) cancelAnimationFrame(raf); raf = 0; },
  };
}

// ---------------------------------------------------------------- screen
const LOCK_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 10 0v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zm2 0h6V7a3 3 0 0 0-6 0z" fill="currentColor"/></svg>';

export function createGarage(a: { onBack(): void }): Screen & { selected(): string } {
  const el = h('section', 'mscreen mgarage', { 'aria-label': 'Garage' });
  const back = btn('Back', 'mbtn-sm mbtn-back', () => a.onBack(), 0);
  back.prepend(h('span', 'mbtn-ico', { 'aria-hidden': 'true' }, '‹'));
  const head = h('header', 'mtracks-head mgar-head', {}, back, h('h2', 'mh2', {}, 'Garage'));

  const preview = createPreview();
  const stage = h('div', 'mgar-stage', {}, preview.canvas);
  const lockBadge = h('div', 'mgar-lockbadge');
  lockBadge.innerHTML = `${LOCK_SVG}<span>Locked</span>`;
  stage.append(lockBadge, h('p', 'mgar-drag', { 'aria-hidden': 'true' }, 'Drag to spin'));

  // info panel
  const name = h('h3', 'mgar-name');
  const blurb = h('p', 'mgar-blurb');
  const req = h('div', 'mgar-req');
  const reqText = h('span', 'mgar-req-text');
  const bar = h('div', 'mgar-bar', { role: 'progressbar', 'aria-valuemin': '0' });
  const barFill = h('span', 'mgar-bar-fill');
  const barText = h('span', 'mgar-bar-text');
  bar.append(barFill);
  req.append(h('span', 'mgar-req-ico', {}, ''), reqText, bar, barText);
  (req.firstChild as HTMLElement).innerHTML = LOCK_SVG;
  const swLabel = h('span', 'mgar-label', { id: 'mgar-paint-l' }, 'Paint');
  const swatches = h('div', 'mswatches mgar-swatches', { role: 'radiogroup', 'aria-labelledby': 'mgar-paint-l' });
  const factoryBtn = h('button', 'mswatch mgar-factory', { type: 'button', role: 'radio', 'aria-label': 'Factory paint' });
  const swBtns = [factoryBtn, ...PAINTS.map((p) => {
    const b = h('button', 'mswatch', { type: 'button', role: 'radio', 'aria-label': p.name, title: p.name, 'data-c': p.c });
    b.style.setProperty('--c', p.c);
    return b;
  })];
  swatches.append(...swBtns);
  const paintWrap = h('div', 'mgar-paint', {}, swLabel, swatches);
  const useBtn = btn('Drive this car', 'mbtn-primary mgar-use', () => choose(), 6);
  const note = h('p', 'mgar-note', {}, 'Looks only: every car handles the same.');
  const panel = h('div', 'mgar-panel', {}, name, blurb, req, paintWrap, useBtn, note);

  // car strip
  const strip = h('div', 'mgar-strip', { role: 'radiogroup', 'aria-label': 'Cars' });
  const cards = CARS.map((c, i) => {
    const card = h('button', 'mgar-card', { type: 'button', role: 'radio', 'data-id': c.id });
    card.style.setProperty('--i', String(i + 1));
    const dot = h('span', 'mgar-card-dot');
    const lock = h('span', 'mgar-card-lock');
    lock.innerHTML = LOCK_SVG;
    const fresh = h('span', 'mchip mgar-new', {}, 'New');
    const using = h('span', 'mgar-card-using', {}, 'Driving');
    card.append(dot, h('span', 'mgar-card-name', {}, c.name), lock, fresh, using);
    card.addEventListener('click', () => select(c.id));
    card.addEventListener('focus', () => select(c.id));
    strip.append(card);
    return { c, card, dot, lock, fresh, using };
  });

  el.append(head, h('div', 'mgar-main', {}, stage, panel), strip);

  let store = loadStore();
  let progress = garageProgress(store);
  let sel = selectedCarId();

  const unlocked = (id: string) => isCarUnlocked(id, store, progress);
  const paintOf = (id: string) => store.paint[id] ?? null;

  function refreshUnlocks(): void {
    store = loadStore();
    progress = garageProgress(store);
    let changed = false;
    for (const c of CARS) {
      if (RULES[c.id] && !store.unlocked.includes(c.id) && RULES[c.id]!.met(progress)) { store.unlocked.push(c.id); changed = true; }
    }
    if (changed) saveStore(store);
  }

  function render(): void {
    const def = carById(sel);
    const open = unlocked(sel);
    const driving = selectedCarId();
    for (const k of cards) {
      const on = k.c.id === sel;
      const ok = unlocked(k.c.id);
      k.card.classList.toggle('is-selected', on);
      k.card.classList.toggle('is-locked', !ok);
      k.card.setAttribute('aria-checked', String(on));
      k.card.tabIndex = on ? 0 : -1;
      k.dot.style.setProperty('--c', ok ? (paintOf(k.c.id) ?? k.c.factory) : '#6A6580');
      k.lock.hidden = ok;
      k.fresh.hidden = !ok || !RULES[k.c.id] || store.seen.includes(k.c.id);
      k.using.hidden = k.c.id !== driving;
      k.card.setAttribute('aria-label', `${k.c.name}${ok ? '' : ', locked'}${k.c.id === driving ? ', driving' : ''}`);
    }
    name.textContent = def.name;
    blurb.textContent = def.blurb;
    const rule = RULES[sel];
    req.hidden = open || !rule;
    if (!open && rule) {
      const [n, of] = rule.progress(progress);
      reqText.textContent = rule.text;
      barFill.style.width = `${Math.min(100, (n / of) * 100)}%`;
      barText.textContent = `${Math.min(n, of)} / ${of}`;
      bar.setAttribute('aria-valuemax', String(of));
      bar.setAttribute('aria-valuenow', String(Math.min(n, of)));
      bar.setAttribute('aria-label', rule.text);
    }
    paintWrap.classList.toggle('is-disabled', !open);
    const p = paintOf(sel);
    factoryBtn.style.setProperty('--c', def.factory);
    for (const b of swBtns) {
      const on = b === factoryBtn ? p === null : b.dataset.c?.toLowerCase() === p?.toLowerCase();
      b.setAttribute('aria-checked', String(on));
      b.disabled = !open;
    }
    useBtn.disabled = !open || driving === sel;
    (useBtn.querySelector('.mbtn-label') as HTMLElement).textContent = !open ? 'Locked' : driving === sel ? 'Driving this car' : 'Drive this car';
    lockBadge.hidden = open;
    stage.classList.toggle('is-locked', !open);
    preview.show(sel, p, !open);
  }

  function select(id: string): void {
    if (!isCarId(id)) return;
    sel = id;
    if (unlocked(id) && RULES[id] && !store.seen.includes(id)) { store.seen.push(id); saveStore(store); }
    render();
    // warm the neighbours so browsing feels instant
    const i = CARS.findIndex((c) => c.id === id);
    for (const j of [i - 1, i + 1]) if (CARS[j]) void preloadCarModel(CARS[j].id).catch(() => undefined);
  }

  function choose(): void {
    if (!unlocked(sel)) return;
    lsSet(SELECTED_CAR_KEY, sel);
    render();
    useBtn.classList.remove('is-pop'); void useBtn.offsetWidth; useBtn.classList.add('is-pop');
  }

  swBtns.forEach((b) => b.addEventListener('click', () => {
    if (!unlocked(sel)) return;
    store = loadStore();
    if (b === factoryBtn) delete store.paint[sel]; else store.paint[sel] = b.dataset.c!;
    saveStore(store);
    render();
  }));

  // pause the WebGL loop whenever another screen is showing
  new MutationObserver(() => { if (!el.classList.contains('is-active')) preview.stop(); })
    .observe(el, { attributes: true, attributeFilter: ['class'] });

  return {
    el,
    onShow() {
      refreshUnlocks();
      sel = selectedCarId();
      if (!unlocked(sel)) sel = DEFAULT_CAR_ID;
      preview.start();
      select(sel);
      cards.find((k) => k.c.id === sel)?.card.focus({ preventScroll: true });
    },
    selected: () => sel,
  };
}
