import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export type Quality = 'high' | 'low';
const QUALITY_KEY = 'racer.quality';

/** Quality flag: `?quality=low|high` (persisted) or localStorage `racer.quality`; defaults to high. */
export function getQuality(): Quality {
  try {
    const q = new URLSearchParams(location.search).get('quality');
    if (q === 'low' || q === 'high') { localStorage.setItem(QUALITY_KEY, q); return q; }
    return localStorage.getItem(QUALITY_KEY) === 'low' ? 'low' : 'high';
  } catch { return 'high'; }
}

export interface Post {
  readonly enabled: boolean;
  render(): void;
  setSize(w: number, h: number): void;
  /** Free the composer's render targets and pass materials. */
  dispose(): void;
}

/**
 * High quality: MSAA HDR target -> RenderPass -> subtle UnrealBloom (only the sun disc and
 * bright highlights exceed the threshold) -> OutputPass (ACES tone mapping + sRGB).
 * Low quality: plain renderer.render (tone mapping applied in-material).
 */
export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, quality: Quality): Post {
  if (quality === 'low') {
    return { enabled: false, render: () => renderer.render(scene, camera), setSize: () => {}, dispose: () => {} };
  }
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.32, 0.55, 0.92);
  composer.addPass(bloom);
  const output = new OutputPass();
  composer.addPass(output);
  return {
    enabled: true,
    render: () => composer.render(),
    setSize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    },
    dispose() {
      bloom.dispose();
      output.dispose();
      composer.dispose();
    },
  };
}
