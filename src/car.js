import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from './config.js';
import { canvasTexture, clamp, damp } from './util.js';

function extrudeProfile(points, depth, bevel = 0.12) {
  const s = new THREE.Shape();
  s.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) s.lineTo(points[i][0], points[i][1]);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 8 });
  g.rotateY(-Math.PI / 2);
  g.translate(depth / 2, 0, 0);
  g.computeVertexNormals();
  return g;
}

// Give an extruded slab a car-like cross-section: tumblehome toward the top, pinched nose/tail, smooth normals.
function sculpt(g, top = 0.18, ends = 0.12, belt = 0) {
  g.computeBoundingBox();
  const b = g.boundingBox, p = g.attributes.position;
  const zMax = Math.max(-b.min.z, b.max.z), yR = b.max.y - b.min.y;
  for (let i = 0; i < p.count; i++) {
    const y = (p.getY(i) - b.min.y) / yR, z = Math.abs(p.getZ(i)) / zMax;
    const k = (1 - top * Math.max(0, y - belt) ** 2 / (1 - belt) ** 2) * (1 - ends * z ** 3);
    p.setX(i, p.getX(i) * k);
  }
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  const m = mergeVertices(g, 1e-3); m.computeVertexNormals();
  return m;
}

const blobTex = () => canvasTexture(128, 128, (g, w, h) => {
  const gr = g.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
  gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(0.6, 'rgba(0,0,0,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
});
const glowTex = () => canvasTexture(128, 128, (g, w, h) => {
  const gr = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
});

export const BOOST_COLORS = ['#ffffff', '#38b6ff', '#ff8a00', '#c64bff', '#3df2ff']; // [4] = nitro

// Body shapes for the selectable cars (side profiles are [z, y] points, nose at +z)
export const MODELS = {
  gt: {
    body: [[-2.15, 0.32], [2.1, 0.3], [2.28, 0.48], [2.05, 0.7], [0.9, 0.86], [-1.75, 0.94], [-2.22, 0.92]], bodyW: 1.72,
    cabin: [[0.85, 0.86], [-0.1, 1.34], [-1.0, 1.33], [-1.6, 0.94]], cabinW: 1.32,
    wheelR: 0.4, wheelX: 0.96, wheelZ: [1.38, -1.42], head: [2.17, 0.66], tail: [-2.37, 0.82],
    wing: { y: 1.32, z: -2.0, w: 2.1 }, stripe: [[0.87, 1.55, 0.14, 1.4], [1.06, -1.6, 0, 1.2]],
  },
  muscle: {
    body: [[-2.35, 0.34], [2.3, 0.32], [2.42, 0.56], [2.32, 0.88], [0.8, 0.97], [-2.1, 1.0], [-2.4, 0.96]], bodyW: 1.9,
    cabin: [[0.55, 0.97], [-0.25, 1.46], [-1.2, 1.45], [-1.75, 1.0]], cabinW: 1.42,
    wheelR: 0.43, wheelX: 1.04, wheelZ: [1.5, -1.55], head: [2.44, 0.72], tail: [-2.48, 0.86],
    wing: { y: 1.1, z: -2.2, w: 1.8, low: true }, stripe: [[1.0, 1.4, 0.05, 1.7, 0.28], [1.03, -1.7, 0, 1.2, 0.28]], scoop: [0, 1.06, 1.3],
  },
  hyper: {
    body: [[-2.3, 0.26], [2.3, 0.24], [2.48, 0.36], [2.05, 0.56], [0.6, 0.78], [-1.9, 0.82], [-2.38, 0.68]], bodyW: 1.86,
    cabin: [[1.0, 0.76], [0.05, 1.16], [-0.9, 1.1], [-1.5, 0.8]], cabinW: 1.18,
    wheelR: 0.39, wheelX: 1.0, wheelZ: [1.45, -1.5], head: [2.36, 0.48], tail: [-2.46, 0.66],
    wing: { y: 1.38, z: -2.1, w: 2.3 }, stripe: [[0.68, 1.5, 0.18, 1.5]], intakes: true,
  },
  rally: {
    body: [[-2.1, 0.52], [2.05, 0.5], [2.22, 0.72], [2.02, 0.94], [0.8, 1.04], [-1.9, 1.07], [-2.16, 1.04]], bodyW: 1.8,
    cabin: [[0.75, 1.04], [-0.05, 1.62], [-1.4, 1.62], [-1.85, 1.07]], cabinW: 1.5,
    wheelR: 0.5, wheelX: 0.98, wheelZ: [1.35, -1.4], head: [2.22, 0.86], tail: [-2.2, 0.96],
    wing: { y: 1.7, z: -1.75, w: 1.7 }, stripe: [[1.09, -1.0, 0, 2.6, 0.5]], lightbar: true, flaps: true,
  },
  sedan: {
    body: [[-2.4, 0.3], [2.3, 0.28], [2.46, 0.44], [2.36, 0.66], [1.05, 0.82], [-1.7, 0.9], [-2.42, 0.86]], bodyW: 1.9,
    cabin: [[1.0, 0.82], [0.1, 1.3], [-1.15, 1.3], [-1.85, 0.9]], cabinW: 1.46,
    wheelR: 0.44, wheelX: 1.02, wheelZ: [1.52, -1.5], head: [2.38, 0.6], tail: [-2.54, 0.78],
    wing: { y: 0.93, z: -2.28, w: 1.5, low: true }, stripe: [[0.83, 1.7, 0.1, 1.1]], sedanFace: true, quad: true,
  },
  wedge: {
    body: [[-2.3, 0.26], [2.4, 0.22], [2.55, 0.32], [1.9, 0.52], [0.5, 0.74], [-1.9, 0.8], [-2.35, 0.7]], bodyW: 1.95,
    cabin: [[0.7, 0.72], [-0.1, 1.08], [-0.9, 1.06], [-1.6, 0.78]], cabinW: 1.2,
    wheelR: 0.4, wheelX: 1.03, wheelZ: [1.5, -1.5], head: [2.45, 0.4], tail: [-2.42, 0.68],
    wing: { y: 1.3, z: -2.05, w: 2.2 }, stripe: [[0.75, 1.4, 0.2, 1.3]], intakes: true,
  },
  roadster: {
    body: [[-2.1, 0.3], [2.1, 0.28], [2.25, 0.45], [2.0, 0.68], [0.6, 0.8], [-1.9, 0.86], [-2.15, 0.8]], bodyW: 1.8,
    cabin: [[0.62, 0.8], [0.22, 1.12], [0.05, 1.12], [-0.12, 0.82]], cabinW: 1.34,
    wheelR: 0.39, wheelX: 0.96, wheelZ: [1.38, -1.36], head: [2.2, 0.6], tail: [-2.22, 0.76],
    wing: { y: 0.92, z: -2.0, w: 1.4, low: true }, stripe: [[0.82, 1.4, 0.12, 1.2, 0.28]], roadster: true,
  },
  hatch: {
    body: [[-1.9, 0.36], [1.95, 0.34], [2.08, 0.54], [1.9, 0.78], [1.0, 0.9], [-1.85, 0.96], [-1.95, 0.92]], bodyW: 1.8,
    cabin: [[1.0, 0.9], [0.2, 1.42], [-1.6, 1.42], [-1.9, 0.96]], cabinW: 1.5,
    wheelR: 0.41, wheelX: 0.98, wheelZ: [1.3, -1.3], head: [2.02, 0.7], tail: [-2.0, 0.9],
    wing: { y: 1.47, z: -1.72, w: 1.4, low: true }, stripe: [[1.43, -0.6, 0, 1.6, 0.28]],
  },
  suv: {
    body: [[-2.3, 0.5], [2.25, 0.48], [2.4, 0.72], [2.25, 1.02], [1.1, 1.12], [-2.1, 1.18], [-2.32, 1.14]], bodyW: 1.98,
    cabin: [[1.1, 1.12], [0.3, 1.7], [-1.8, 1.7], [-2.15, 1.18]], cabinW: 1.62,
    wheelR: 0.52, wheelX: 1.06, wheelZ: [1.45, -1.45], head: [2.36, 0.95], tail: [-2.38, 1.05],
    wing: { y: 1.75, z: -1.95, w: 1.5, low: true }, stripe: [[1.15, -1.0, 0, 2.4, 0.5]], quad: true,
  },
  proto: {
    body: [[-2.5, 0.22], [2.5, 0.2], [2.62, 0.3], [1.6, 0.5], [0.6, 0.62], [-2.0, 0.7], [-2.5, 0.62]], bodyW: 2.0,
    cabin: [[0.8, 0.6], [0.0, 1.0], [-0.7, 0.98], [-1.3, 0.66]], cabinW: 1.0,
    wheelR: 0.4, wheelX: 1.0, wheelZ: [1.62, -1.62], head: [2.52, 0.34], tail: [-2.55, 0.6],
    wing: { y: 1.18, z: -2.25, w: 2.3 }, stripe: [[0.64, 1.6, 0.16, 1.6]], intakes: true, fin: true,
  },
  coupe: {
    body: [[-2.35, 0.34], [2.4, 0.32], [2.52, 0.5], [2.35, 0.72], [0.3, 0.88], [-1.9, 0.92], [-2.38, 0.86]], bodyW: 1.88,
    cabin: [[0.25, 0.88], [-0.45, 1.3], [-1.2, 1.28], [-1.95, 0.92]], cabinW: 1.36,
    wheelR: 0.43, wheelX: 1.0, wheelZ: [1.55, -1.5], head: [2.46, 0.62], tail: [-2.5, 0.8],
    wing: { y: 0.96, z: -2.2, w: 1.6, low: true }, stripe: [[0.9, 1.4, 0.05, 2.0, 0.28]], quad: true,
  },
};

export function buildCar({ body = '#ff2f6d', accent = '#ffffff', ghost = false, underglow = null, model = 'gt', rim = '#d8dbe3', wing = 'std', lite = false } = {}) {
  const P = MODELS[model] || MODELS.gt;
  const car = new THREE.Group();
  const root = new THREE.Group(); // receives roll/pitch
  car.add(root);
  const paint = ghost
    ? new THREE.MeshBasicMaterial({ color: '#9fe8ff', transparent: true, opacity: 0.28, depthWrite: false })
    : new THREE.MeshPhysicalMaterial({ color: body, metalness: 0.55, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.12 });
  const bodyMesh = new THREE.Mesh(sculpt(extrudeProfile(P.body, P.bodyW - 0.08, 0.18), 0.16, 0.14, 0.35), paint);
  bodyMesh.castShadow = !ghost;
  root.add(bodyMesh);
  const glass = ghost ? paint : new THREE.MeshPhysicalMaterial({ color: '#0b0e16', metalness: 0.2, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.12, transmission: 0, envMapIntensity: 2.2 });
  const cabin = new THREE.Mesh(sculpt(extrudeProfile(P.cabin, P.cabinW, 0.1), 0.3, 0.05), glass);
  cabin.castShadow = !ghost;
  root.add(cabin);
  const accentMat = ghost ? paint : new THREE.MeshPhysicalMaterial({ color: accent, metalness: 0.3, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.15 });
  const dark = ghost ? paint : new THREE.MeshPhysicalMaterial({ color: '#15161c', metalness: 0.6, roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const box = (w, h, d, m, x, y, z, rx = 0) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.rotation.x = rx; o.castShadow = !ghost; root.add(o); return o; };
  for (const [y, z, rx, len, wd = 0.34] of P.stripe) {
    if (wd === 0.28) { box(wd, 0.03, len, accentMat, -0.3, y, z, rx); box(wd, 0.03, len, accentMat, 0.3, y, z, rx); }
    else box(wd, 0.03, len, accentMat, 0, y, z, rx);
  }
  // spoiler
  const W = P.wing;
  if (wing === 'high') {
    const base = P.body[P.body.length - 1][1];
    box(W.w + 0.25, 0.08, 0.55, accentMat, 0, base + 0.62, P.tail[0] + 0.45, -0.14);
    for (const sx of [-0.62, 0.62]) box(0.08, 0.6, 0.22, dark, sx, base + 0.3, P.tail[0] + 0.5);
    for (const sx of [-1, 1]) box(0.05, 0.32, 0.6, dark, sx * (W.w + 0.25) / 2, base + 0.62, P.tail[0] + 0.45);
  } else if (wing !== 'none') {
    box(W.w, 0.07, W.low ? 0.35 : 0.5, W.low ? paint : accentMat, 0, W.y, W.z, -0.12);
    if (!W.low) for (const sx of [-0.6, 0.6]) box(0.08, 0.32, 0.25, dark, sx, W.y - 0.2, W.z + 0.05);
  }
  if (P.sedanFace && !ghost) {
    // wide horizontal-slat grille, lower intake and splitter, angular LED brows, side vents
    const z = P.head[0] + 0.1, y = P.head[1] - 0.1;
    box(0.78, 0.2, 0.06, dark, 0, y, z, -0.5);
    const slat = new THREE.MeshPhysicalMaterial({ color: '#c9ccd3', metalness: 1, roughness: 0.2 });
    for (let k = 0; k < 4; k++) box(0.74, 0.012, 0.03, slat, 0, y - 0.07 + k * 0.045, z + 0.04 - k * 0.02, -0.5);
    box(0.8, 0.012, 0.02, slat, 0, y + 0.11, z - 0.06, -0.5);
    box(1.5, 0.16, 0.06, dark, 0, P.body[0][1] + 0.12, P.head[0] + 0.12);
    box(1.8, 0.04, 0.22, dark, 0, P.body[0][1] - 0.02, P.head[0] + 0.05);
    const led = new THREE.MeshBasicMaterial({ color: new THREE.Color('#e8f4ff').multiplyScalar(2.6), toneMapped: false });
    for (const sx of [-1, 1]) {
      const b = box(0.46, 0.025, 0.04, led, sx * 0.62, P.head[1] + 0.07, P.head[0] - 0.02, -0.6); b.rotation.z = sx * 0.12;
      box(0.05, 0.16, 0.36, dark, sx * (P.bodyW / 2 + 0.05), 0.5, P.wheelZ[0] - 0.65);
    }
  }
  if (P.fin) box(0.06, 0.45, 1.3, paint, 0, 0.95, -1.7);
  if (P.roadster && !ghost) { const seat = new THREE.MeshStandardMaterial({ color: '#2a1d18', roughness: 0.7 }); for (const sx of [-0.38, 0.38]) { box(0.5, 0.12, 0.6, seat, sx, 0.9, -0.55); box(0.46, 0.42, 0.12, seat, sx, 1.1, -0.85); } box(0.9, 0.18, 0.12, dark, 0, 0.98, 0.05); }
  if (P.scoop) box(0.7, 0.18, 0.9, dark, P.scoop[0], P.scoop[1], P.scoop[2]);
  if (P.intakes) for (const sx of [-1, 1]) box(0.12, 0.28, 0.9, dark, sx * (P.bodyW / 2 + 0.1), 0.48, -0.6);
  if (P.lightbar) {
    box(1.3, 0.1, 0.18, dark, 0, 1.72, 0.2);
    const lb = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff6d0').multiplyScalar(ghost ? 0.5 : 3), toneMapped: false });
    for (const sx of [-0.45, -0.15, 0.15, 0.45]) box(0.2, 0.16, 0.08, lb, sx, 1.72, 0.32);
  }
  if (P.flaps) for (const sx of [-1, 1]) box(0.36, 0.4, 0.04, dark, sx * P.wheelX, 0.36, P.wheelZ[1] - 0.6);
  // --- realism details: roof + pillars, mirrors, door seams, handles, plate, exhausts ---
  const chrome = ghost ? paint : new THREE.MeshPhysicalMaterial({ color: '#e9ecf2', metalness: 1, roughness: 0.12 });
  const seamMat = ghost ? paint : new THREE.MeshStandardMaterial({ color: '#07080b', roughness: 0.6 });
  const seg = (z0, y0, z1, y1, w, t, m, x) => { const len = Math.hypot(z1 - z0, y1 - y0); const o = box(w, t, len, m, x, (y0 + y1) / 2, (z0 + z1) / 2); o.rotation.x = -Math.atan2(y1 - y0, z1 - z0); return o; };
  const Cb = P.cabin, half = P.cabinW / 2 + 0.1;
  if (!ghost && !lite) {
    seg(Cb[1][0] - 0.02, Cb[1][1] + 0.09, Cb[2][0] + 0.02, Cb[2][1] + 0.09, P.cabinW * 0.72, 0.04, paint, 0);
    for (const sx of [-1, 1]) {
      const bz = (Cb[1][0] + Cb[2][0]) / 2;
      // mirror
      const mz = Cb[0][0] - 0.2, my = Cb[0][1] + 0.16;
      box(0.1, 0.04, 0.1, dark, sx * (half - 0.02), my - 0.06, mz);
      box(0.2, 0.13, 0.1, paint, sx * (half + 0.06), my, mz);
      box(0.16, 0.09, 0.02, chrome, sx * (half + 0.06), my, mz - 0.06);
      // door seams + handles
      const bw = P.bodyW / 2 + 0.11, by0 = P.body[0][1] + 0.12, by1 = Cb[0][1] - 0.04;
      for (const z of [Cb[0][0] + 0.05, bz - 0.02]) seg(z, by0, z - 0.04, by1, 0.012, 0.025, seamMat, sx * bw);
      box(0.03, 0.04, 0.22, chrome, sx * (bw + 0.01), by1 - 0.12, bz + 0.3);
    }
    // plate
    const plateTex = canvasTexture(256, 64, (g, w, h) => { g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, w, h); g.strokeStyle = '#222'; g.lineWidth = 4; g.strokeRect(3, 3, w - 6, h - 6); g.fillStyle = '#111'; g.font = 'bold 40px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('SHAHIM', w / 2, h / 2 + 2); });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.16), new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.5 }));
    plate.position.set(0, P.body[0][1] + 0.3, P.tail[0] - 0.03); plate.rotation.y = Math.PI; root.add(plate);
    // exhaust tips
    const exGeo = new THREE.CylinderGeometry(0.075, 0.085, 0.24, 14, 1, true); exGeo.rotateX(Math.PI / 2);
    for (const sx of P.quad ? [-0.62, -0.42, 0.42, 0.62] : [-0.45, 0.45]) { const e = new THREE.Mesh(exGeo, new THREE.MeshPhysicalMaterial({ color: '#6f737b', metalness: 1, roughness: 0.35, side: THREE.DoubleSide })); e.position.set(sx, P.body[0][1] + 0.16, P.tail[0] - 0.02); root.add(e); }
  }
  // side skirts + diffuser
  for (const sx of [-1, 1]) box(0.1, 0.16, 2.6, dark, sx * (P.bodyW / 2 + 0.14), P.body[0][1] + 0.02, 0);
  box(1.6, 0.2, 0.25, dark, 0, P.body[0][1] + 0.04, P.tail[0] + 0.12);
  // lights
  const head = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffffff').multiplyScalar(ghost ? 0.5 : 3), toneMapped: false, transparent: ghost, opacity: ghost ? 0.4 : 1 });
  for (const sx of [-0.62, 0.62]) { box(0.56, 0.14, 0.08, seamMat || dark, sx, P.head[1] - 0.01, P.head[0] - 0.02, -0.6); box(0.42, 0.06, 0.1, head, sx, P.head[1] + 0.01, P.head[0], -0.6); }
  const tail = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff1030').multiplyScalar(1.5), toneMapped: false, transparent: ghost, opacity: ghost ? 0.4 : 1 });
  box(1.7, 0.035, 0.05, tail, 0, P.tail[1] + 0.02, P.tail[0]);
  for (const sx of [-0.62, 0.62]) { box(0.42, 0.14, 0.05, ghost ? paint : new THREE.MeshPhysicalMaterial({ color: '#5a0610', roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.12 }), sx, P.tail[1] - 0.06, P.tail[0] + 0.01); }
  // wheels
  const tire = ghost ? paint : new THREE.MeshStandardMaterial({ color: '#121214', roughness: 0.85 });
  const neonRim = rim === '#00e5ff';
  const rimMat = ghost ? paint : neonRim ? new THREE.MeshStandardMaterial({ color: '#0a2a30', emissive: rim, emissiveIntensity: 1.4, roughness: 0.4 })
    : new THREE.MeshPhysicalMaterial({ color: rim, metalness: rim === '#202228' ? 0.6 : 1, roughness: rim === '#202228' ? 0.35 : 0.22 });
  // tire: lathe profile with rounded shoulders + sidewall
  const R = P.wheelR, TW = 0.36, tp = [];
  for (let i = 0; i <= 10; i++) { const a = -Math.PI / 2 + (i / 10) * Math.PI; tp.push(new THREE.Vector2(R - 0.06 + Math.cos(a) * 0.06, Math.sin(a) * TW / 2)); }
  tp.unshift(new THREE.Vector2(R * 0.66, -TW / 2)); tp.push(new THREE.Vector2(R * 0.66, TW / 2));
  const wheelGeo = new THREE.LatheGeometry(tp, 28); wheelGeo.rotateZ(Math.PI / 2);
  const rimParts = [];
  const barrel = new THREE.CylinderGeometry(R * 0.67, R * 0.67, TW * 0.9, 24, 1, true); barrel.rotateZ(Math.PI / 2); rimParts.push(barrel);
  const lip = new THREE.TorusGeometry(R * 0.65, 0.022, 6, 28); lip.rotateY(Math.PI / 2); rimParts.push(lip.clone().translate(TW * 0.42, 0, 0), lip.translate(-TW * 0.42, 0, 0));
  for (let k = 0; k < 5; k++) for (const sx of [-1, 1]) {
    const sp = new THREE.BoxGeometry(0.035, R * 0.56, 0.07).translate(0, R * 0.33, 0); sp.rotateX((k / 5) * Math.PI * 2); sp.translate(sx * TW * 0.36, 0, 0); rimParts.push(sp);
  }
  for (const sx of [-1, 1]) { const hub = new THREE.CylinderGeometry(R * 0.14, R * 0.14, 0.06, 12); hub.rotateZ(Math.PI / 2); hub.translate(sx * TW * 0.37, 0, 0); rimParts.push(hub); }
  const rimGeo = mergeGeometries(rimParts.map((g) => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; }));
  const discGeo = new THREE.CylinderGeometry(R * 0.55, R * 0.55, 0.05, 24); discGeo.rotateZ(Math.PI / 2);
  const discMat = ghost ? paint : new THREE.MeshStandardMaterial({ color: '#7d8088', metalness: 0.9, roughness: 0.45 });
  const caliperMat = ghost ? paint : new THREE.MeshStandardMaterial({ color: '#d4141e', roughness: 0.4 });
  const wheels = [], steerPivots = [];
  for (const [sx, sz] of [[-P.wheelX, P.wheelZ[0]], [P.wheelX, P.wheelZ[0]], [-P.wheelX, P.wheelZ[1]], [P.wheelX, P.wheelZ[1]]]) {
    const pivot = new THREE.Group(); pivot.position.set(sx, P.wheelR, sz);
    const w = new THREE.Group();
    const t = new THREE.Mesh(wheelGeo, tire); t.castShadow = !ghost; w.add(t);
    w.add(new THREE.Mesh(rimGeo, rimMat));
    if (!ghost && !lite) {
      const disc = new THREE.Mesh(discGeo, discMat); w.add(disc);
      const cal = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.24), caliperMat); cal.position.set(-Math.sign(sx) * 0.02, P.wheelR * 0.38, -0.08); pivot.add(cal);
    }
    pivot.add(w); root.add(pivot);
    wheels.push(w); if (sz > 0) steerPivots.push(pivot);
  }
  // exhaust flames (boost)
  const gTex = glowTex();
  const flames = [];
  for (const sx of [-0.45, 0.45]) {
    const fl = new THREE.Sprite(new THREE.SpriteMaterial({ map: gTex, color: '#38b6ff', blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, transparent: true }));
    fl.position.set(sx, P.body[0][1] + 0.16, P.tail[0] - 0.18); fl.scale.set(0.01, 0.01, 1);
    root.add(fl); flames.push(fl);
  }
  // underglow + blob shadow
  let glow = null;
  if (underglow && !ghost) {
    glow = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 5.6), new THREE.MeshBasicMaterial({ map: gTex, color: new THREE.Color(underglow).multiplyScalar(0.5), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false }));
    glow.rotation.x = -Math.PI / 2; glow.position.y = 0.07; car.add(glow);
  }
  if (!ghost) {
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 5.4), new THREE.MeshBasicMaterial({ map: blobTex(), transparent: true, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.06; blob.renderOrder = 1; car.add(blob);
  }
  car.userData = { root, wheels, steerPivots, flames, tail, glow, bodyMesh, cabin, wheelR: P.wheelR };
  return car;
}

// Arcade physics: the car rides the track spline; we simulate speed + lateral offset.
export class CarController {
  constructor(track) {
    this.track = track;
    this.f = track.newFrame();
    this.listeners = {};
    this.stats = { ...CONFIG.car, wearRate: 1, driftCharge: 1 };
    this.wears = false; // tire wear is on for the player
    this.reset();
  }
  on(t, fn) { (this.listeners[t] ||= []).push(fn); }
  emit(t, a) { (this.listeners[t] || []).forEach((fn) => fn(a)); }
  reset() {
    this.d = 0; this.x = 0; this.v = 0; this.latV = 0; this.push = 0;
    this.steer = 0; this.yaw = 0; this.roll = 0; this.pitch = 0; this.hop = 0; this.hopV = 0;
    this.drift = false; this.driftDir = 0; this.charge = 0; this.tier = 0;
    this.boost = 0; this.boostTier = 0; this.wallCd = 0; this.padCd = 0;
    this.out = false; this.outPlace = null;
    this.nitro = 0.5; this.nitroOn = false; // nitro tank 0..1, refilled by drifting
    this.tire = 1; this.pit = null; this.lastPitLap = -1; this.noContact = false; this.pitWarned = false;
  }
  get grip() { return this.wears ? 0.45 + 0.55 * this.tire : 1; }
  get speedKmh() { return this.v * 3.6; }
  get driftTier() { const c = this.charge; return c > 2.4 ? 3 : c > 1.3 ? 2 : c > 0.55 ? 1 : 0; }

  update(dt, inp, enabled = true) {
    const C = this.stats, tr = this.track;
    const grip = this.grip;
    const steerIn = enabled ? inp.steer : 0;
    this.steer = damp(this.steer, steerIn, 12, dt);
    this.wallCd -= dt; this.padCd -= dt;
    // drift start / release
    if (enabled && inp.drift && !this.drift && Math.abs(steerIn) > 0.25 && this.v > 18) {
      this.drift = true; this.driftDir = Math.sign(steerIn); this.charge = 0; this.hopV = 3.2; this.emit('driftStart');
    }
    if (this.drift && (!inp.drift || this.v < 12 || !enabled)) this.endDrift(true);
    const prevTier = this.driftTier;
    if (this.drift) {
      this.charge += dt * (0.7 + 0.9 * Math.max(0, this.steer * this.driftDir)) * C.driftCharge;
      this.nitro = Math.min(1, this.nitro + dt * 0.09);
      if (this.driftTier > prevTier) this.emit('tier', this.driftTier);
    }
    // nitro: hold the button to burn the tank
    const wasNitro = this.nitroOn;
    this.nitroOn = enabled && !!inp.nitro && this.nitro > 0.02 && this.v > 5 && !this.drift;
    if (this.nitroOn) { this.nitro = Math.max(0, this.nitro - dt * 0.24); if (!wasNitro) this.emit('nitro'); }
    else if (enabled) this.nitro = Math.min(1, this.nitro + dt * 0.012);
    // longitudinal
    const boosting = this.boost > 0 || this.nitroOn;
    const vmax = (boosting ? C.boostSpeed + (this.nitroOn ? 6 : 0) : C.maxSpeed) * (this.wears ? 0.82 + 0.18 * this.tire : 1);
    if (enabled && inp.throttle) this.v += C.accel * Math.max(0, 1 - this.v / vmax) * dt;
    if (this.nitroOn) this.v += 16 * dt;
    if (this.boost > 0) { this.v += 30 * dt; this.boost -= dt; }
    if (this.v > vmax) this.v = damp(this.v, vmax, boosting ? 8 : 1.2, dt);
    if (enabled && inp.brake) this.v -= C.brake * dt;
    this.v -= (C.drag + (this.drift ? 2.5 : 0)) * dt;
    this.v = clamp(this.v, 0, C.boostSpeed + 6);
    // lateral
    const f = tr.frame(this.d, this.f);
    const auth = clamp(this.v / 14, 0, 1);
    let target = this.steer * C.steerSpeed * grip * auth;
    if (this.drift) target = (this.steer * 0.8 + this.driftDir * 0.4) * C.steerSpeed * grip * 1.1 * auth;
    this.latV = damp(this.latV, target, this.drift ? 4 : 9, dt);
    this.push = -f.curv * this.v * this.v * C.centrifugal * (this.drift ? 0.4 : 1) / grip;
    this.x += (this.latV + this.push) * dt;
    // walls
    const lim = tr.half + 0.35;
    if (Math.abs(this.x) > lim) {
      const s = Math.sign(this.x);
      const impact = Math.abs(this.latV + this.push);
      this.x = s * lim;
      this.latV = -s * Math.min(impact, 8) * 0.35;
      if (impact > 2.5 && this.wallCd <= 0) {
        this.v *= this.drift ? 0.9 : 0.84; this.wallCd = 0.45;
        this.emit('wall', { side: s, impact });
        if (this.wears) this.tire = Math.max(0, this.tire - 0.03);
        if (this.drift) this.endDrift(false);
      }
    }
    // boost pads
    const L = tr.length;
    if (this.padCd <= 0) for (const p of tr.pads) {
      let rel = (((this.d - p.d) % L) + L) % L; if (rel > L / 2) rel -= L;
      if (Math.abs(rel) < p.len / 2 && Math.abs(this.x - p.x) < p.w / 2 + 0.8) {
        this.boost = Math.max(this.boost, 1.3); this.boostTier = 2; this.padCd = 0.6; this.emit('pad'); break;
      }
    }
    this.d += this.v * dt;
    if (this.wears && enabled) this.tire = Math.max(0, this.tire - ((this.v * dt) / tr.length) * 0.3 * C.wearRate - (this.drift ? dt * 0.025 * C.wearRate : 0));
    // visual attitude
    const slip = Math.atan2(this.latV + this.push, Math.max(this.v, 6));
    const yawT = this.drift ? this.driftDir * 0.42 + this.steer * 0.16 : slip * 0.8;
    this.yaw = damp(this.yaw, yawT, this.drift ? 6 : 10, dt);
    this.roll = damp(this.roll, -(this.drift ? this.driftDir * 0.07 : this.steer * 0.05) * clamp(this.v / 40, 0, 1), 8, dt);
    const acc = (enabled && inp.brake ? 0.04 : 0) - (enabled && inp.throttle && this.v < vmax * 0.9 ? 0.025 : 0) - (boosting ? 0.03 : 0);
    this.pitch = damp(this.pitch, acc, 6, dt);
    this.hopV -= 22 * dt; this.hop = Math.max(0, this.hop + this.hopV * dt); if (this.hop === 0) this.hopV = 0;
  }

  endDrift(reward) {
    if (!this.drift) return;
    const tier = this.driftTier;
    this.drift = false; this.charge = 0;
    if (reward && tier > 0) {
      this.boost = Math.max(this.boost, [0, 0.7, 1.2, 1.9][tier]);
      this.boostTier = tier;
      this.nitro = Math.min(1, this.nitro + 0.06 * tier);
      this.emit('boost', tier);
    }
    this.emit('driftEnd');
  }

  applyTo(obj, time, dt = 1 / 60) {
    const f = this.track.frame(this.d, this.f);
    obj.position.copy(f.pos).addScaledVector(f.side, this.x).addScaledVector(f.up, this.hop);
    const xAxis = new THREE.Vector3().crossVectors(f.up, f.tan);
    obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, f.up, f.tan));
    obj.rotateY(-this.yaw);
    const u = obj.userData;
    if (!u.root) return;
    u.root.rotation.set(this.pitch, 0, this.roll);
    const spin = (this.v / 0.4) * dt;
    u.wheels.forEach((w) => (w.rotation.x += spin));
    u.steerPivots.forEach((p) => (p.rotation.y = -this.steer * 0.35 + (this.drift ? this.driftDir * 0.25 : 0)));
    const showFlame = this.boost > 0 || this.nitroOn;
    const col = this.nitroOn ? BOOST_COLORS[4] : BOOST_COLORS[this.boostTier] || BOOST_COLORS[1];
    u.flames.forEach((fl, i) => {
      const s = showFlame ? 0.9 + Math.sin(time * 60 + i) * 0.25 : 0.01;
      fl.scale.set(s, s * 1.4, 1); fl.material.color.set(col);
    });
    if (u.glow) u.glow.material.opacity = 0.45 + Math.sin(time * 6) * 0.1;
  }
}
