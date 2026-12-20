import * as THREE from 'three';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Small value-noise implementation (deterministic, no deps)
const P = new Uint8Array(512);
{
  const r = mulberry32(1337);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) P[i] = p[i & 255];
}
const fade = (t) => t * t * (3 - 2 * t);
function hash2(x, y) { return P[(P[x & 255] + y) & 511] / 255; }
export function noise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = fade(xf), v = fade(yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(a, b, u), THREE.MathUtils.lerp(c, d, u), v);
}
export function fbm(x, y, oct = 4) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += a * noise2(x * f, y * f); f *= 2; a *= 0.5; }
  return s;
}

export function colorize(geo, color) {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export function canvasTexture(w, h, draw, { repeat = null, aniso = 8, srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}

export function noiseTexture(size, base, vary, { scale = 8, repeat = [40, 40], speck = 0 } = {}) {
  return canvasTexture(size, size, (g, w, h) => {
    const img = g.createImageData(w, h);
    const c = new THREE.Color(base);
    const r = mulberry32(7);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      // tileable-ish noise by wrapping coordinates
      const n = fbm((x / w) * scale, (y / h) * scale, 4);
      let k = 1 + (n - 0.5) * vary;
      if (speck && r() < speck) k *= 0.75 + r() * 0.6;
      const i = (y * w + x) * 4;
      img.data[i] = Math.min(255, c.r * 255 * k);
      img.data[i + 1] = Math.min(255, c.g * 255 * k);
      img.data[i + 2] = Math.min(255, c.b * 255 * k);
      img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, { repeat });
}

export const clamp = THREE.MathUtils.clamp;
export const lerp = THREE.MathUtils.lerp;
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

export function formatTime(t) {
  if (t == null || !isFinite(t)) return '--:--.---';
  const m = Math.floor(t / 60), s = Math.floor(t % 60), ms = Math.floor((t * 1000) % 1000);
  return `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export const isTouch = () => matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

// Shared animated time uniform for shader-based effects
export const timeUniform = { value: 0 };

// Inject a world-space caustics pattern into a standard material (underwater)
export function addCaustics(mat, strength = 0.5, color = '#9ff6ff') {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = timeUniform;
    sh.uniforms.uCausticColor = { value: new THREE.Color(color) };
    sh.uniforms.uCausticStrength = { value: strength };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWPos; uniform float uTime; uniform vec3 uCausticColor; uniform float uCausticStrength;
float cau(vec2 p){
  vec2 i = p; float c = 1.0; float inten = .005;
  for (int n = 0; n < 4; n++) {
    float t = uTime * (1.0 - (3.5 / float(n+1)));
    i = p + vec2(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));
    c += 1.0/length(vec2(p.x / (sin(i.x+t)/inten), p.y / (cos(i.y+t)/inten)));
  }
  c /= 4.0; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.0);
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += uCausticColor * clamp(cau(mod(vWPos.xz*0.12, 6.2831)), 0.0, 1.0) * uCausticStrength;`);
  };
  mat.customProgramCacheKey = () => 'caustics' + strength;
  return mat;
}

// Tileable asphalt-grain normal map generated from value noise.
export function grainNormal(size = 256, strength = 2.2, freq = 32) {
  const h = new Float32Array(size * size);
  const r = mulberry32(77);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    // tileable by sampling noise on a torus-ish wrap
    const n = noise2((Math.cos(u * 6.2832) + 2) * freq * 0.16, (Math.sin(u * 6.2832) + 2) * freq * 0.16 + v * freq) * 0.6 + r() * 0.4;
    h[y * size + x] = n;
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const L = h[y * size + ((x - 1 + size) % size)], R = h[y * size + ((x + 1) % size)], D = h[((y - 1 + size) % size) * size + x], U = h[((y + 1) % size) * size + x];
    const nx = (L - R) * strength, ny = (D - U) * strength, nz = 1, l = Math.hypot(nx, ny, nz);
    const i = (y * size + x) * 4;
    data[i] = (nx / l * 0.5 + 0.5) * 255; data[i + 1] = (ny / l * 0.5 + 0.5) * 255; data[i + 2] = (nz / l * 0.5 + 0.5) * 255; data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}
