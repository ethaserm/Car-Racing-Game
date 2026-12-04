import { svg } from './dom';

// Golden-hour menu backdrop: animated gradient, blurred glows, low-poly clouds, balloons and hills. Pure CSS/SVG.
const CLOUD = `<svg viewBox="0 0 200 90" xmlns="http://www.w3.org/2000/svg">
  <polygon points="6,82 26,58 52,60 70,34 104,22 136,38 158,32 184,56 196,82" fill="#FFF3E2"/>
  <polygon points="26,58 70,34 58,62" fill="#FFFFFF"/>
  <polygon points="70,34 104,22 96,52" fill="#FFFFFF"/>
  <polygon points="104,22 136,38 96,52" fill="#FFF9F0"/>
  <polygon points="136,38 158,32 150,58" fill="#FFFFFF"/>
  <polygon points="158,32 184,56 150,58" fill="#FFF1DE"/>
  <polygon points="6,82 52,60 96,52 150,58 196,82" fill="#F9D3BE"/>
  <polygon points="52,60 96,52 76,74" fill="#FBDCC8"/>
  <polygon points="96,52 150,58 128,76" fill="#F6C6B0"/>
</svg>`;

const balloon = (a: string, b: string, c: string) => `<svg viewBox="0 0 60 92" xmlns="http://www.w3.org/2000/svg">
  <line x1="21" y1="60" x2="25" y2="76" stroke="#6B4A3A" stroke-width="1.4"/>
  <line x1="39" y1="60" x2="35" y2="76" stroke="#6B4A3A" stroke-width="1.4"/>
  <polygon points="30,2 12,10 4,28 10,48 22,62 30,62" fill="${b}"/>
  <polygon points="30,2 48,10 56,28 50,48 38,62 30,62" fill="${a}"/>
  <polygon points="30,2 22,10 19,30 22,50 27,62 33,62 38,50 41,30 38,10" fill="${c}"/>
  <polygon points="30,2 38,10 41,30 30,32" fill="#FFFFFF" opacity=".25"/>
  <polygon points="12,10 4,28 19,30 22,10" fill="#000" opacity=".08"/>
  <rect x="23" y="76" width="14" height="10" rx="2" fill="#8A5A3C"/>
  <rect x="23" y="76" width="14" height="3" rx="1.5" fill="#B07A52"/>
</svg>`;

const HILLS = `<svg viewBox="0 0 1600 300" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
  <polygon points="0,170 120,110 230,150 360,80 500,140 620,95 760,150 900,70 1040,130 1180,90 1320,150 1460,100 1600,140 1600,300 0,300" fill="#E9A07E" opacity=".75"/>
  <polygon points="0,210 150,150 260,190 420,130 560,200 700,150 860,210 1000,140 1150,200 1300,150 1450,200 1600,160 1600,300 0,300" fill="#C46F86" opacity=".85"/>
  <polygon points="420,130 500,165 560,200" fill="#B05F79" opacity=".8"/>
  <polygon points="1000,140 1080,175 1150,200" fill="#B05F79" opacity=".8"/>
  <polygon points="0,250 180,205 330,240 520,200 700,250 880,215 1060,255 1240,210 1420,245 1600,215 1600,300 0,300" fill="#6E4C8E"/>
  <polygon points="180,205 260,230 330,240" fill="#5E3F7D"/>
  <polygon points="880,215 980,240 1060,255" fill="#5E3F7D"/>
  <polygon points="0,280 260,262 560,282 900,264 1240,284 1600,266 1600,300 0,300" fill="#3E7B5E"/>
</svg>`;

export function createBackground(): HTMLElement {
  const bg = document.createElement('div');
  bg.className = 'mbg';
  bg.setAttribute('aria-hidden', 'true');
  bg.innerHTML = `<div class="mbg-sky"></div><div class="mbg-sun"></div>
    <div class="mbg-glow mbg-glow-a"></div><div class="mbg-glow mbg-glow-b"></div>`;
  const clouds = [
    { top: 8, scale: 1.2, dur: 140, delay: -30, op: 0.95 },
    { top: 22, scale: 0.8, dur: 110, delay: -80, op: 0.85 },
    { top: 4, scale: 0.6, dur: 170, delay: -120, op: 0.7 },
    { top: 34, scale: 1.0, dur: 125, delay: -10, op: 0.9 },
    { top: 15, scale: 0.7, dur: 155, delay: -60, op: 0.8 },
  ];
  for (const c of clouds) {
    const e = svg(CLOUD, 'mbg-cloud');
    e.style.cssText = `--x:${(clouds.indexOf(c) * 23) % 90}vw;top:${c.top}%;--s:${c.scale};--dur:${c.dur}s;animation-delay:${c.delay}s;opacity:${c.op}`;
    bg.append(e);
  }
  const balloons = [
    { left: 12, top: 28, s: 1, cols: ['#F2543D', '#C8402C', '#FFF6E3'], d: 0 },
    { left: 80, top: 16, s: 0.8, cols: ['#7B4DFF', '#5A33D1', '#FFC43D'], d: -3 },
    { left: 66, top: 46, s: 0.5, cols: ['#3DA5FF', '#2A82D1', '#FF9F1C'], d: -6 },
  ];
  for (const b of balloons) {
    const e = svg(balloon(b.cols[0], b.cols[1], b.cols[2]), 'mbg-balloon');
    e.style.cssText = `left:${b.left}%;top:${b.top}%;--s:${b.s};animation-delay:${b.d}s`;
    bg.append(e);
  }
  bg.append(svg(HILLS, 'mbg-hills'));
  return bg;
}
