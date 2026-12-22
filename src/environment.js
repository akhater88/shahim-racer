import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from './config.js';
import { mulberry32, fbm, noiseTexture, colorize, canvasTexture, addCaustics, timeUniform, clamp } from './util.js';

const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function makeSky(S) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: { value: new THREE.Color(S.top) }, horizon: { value: new THREE.Color(S.horizon) }, bottom: { value: new THREE.Color(S.bottom) },
      sunColor: { value: new THREE.Color(S.sun) }, sunDir: { value: new THREE.Vector3(...S.sunDir).normalize() }, sunSize: { value: S.sunSize },
      glow: { value: S.glow ?? 0.08 }, sunI: { value: S.sunI ?? 2.5 }, haze: { value: new THREE.Color(S.haze || S.horizon) },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform vec3 top, horizon, bottom, sunColor, sunDir, haze; uniform float sunSize, glow, sunI; varying vec3 vDir;
      void main(){ vec3 d = normalize(vDir); float h = d.y;
        vec3 col = h > 0.0 ? mix(horizon, top, pow(clamp(h,0.0,1.0), 0.38)) : mix(horizon, bottom, pow(clamp(-h,0.0,1.0), 0.35));
        float s = dot(d, normalize(sunDir));
        col = mix(col, haze, glow * 0.6 * pow(max(s, 0.0), 3.0) * (1.0 - smoothstep(0.0, 0.5, h)));
        col += sunColor * (smoothstep(1.0 - sunSize, 1.0 - sunSize * 0.55, s) * sunI + pow(max(s, 0.0), 24.0) * 0.35 * sunI / 2.5 + pow(max(s,0.0), 6.0) * glow);
        gl_FragColor = vec4(col, 1.0); }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), mat);
  m.renderOrder = -10; m.frustumCulled = false;
  return m;
}

export function buildEnvironment(world, track, scene, quality) {
  const W = world, rng = mulberry32(W.track.seed);
  const S = CONFIG.trackScale;
  const env = { updaters: [], group: new THREE.Group() };
  const G = env.group;
  scene.background = new THREE.Color(W.sky.bottom);
  scene.fog = new THREE.Fog(W.fog.color, W.fog.near, W.fog.far * (W.id === 'underwater' ? 1 : 1.3));
  const sky = makeSky(W.sky); G.add(sky);
  env.sky = sky;
  env.updaters.push((dt, t, cam) => sky.position.copy(cam.position));

  // Lights
  const L = W.light;
  G.add(new THREE.HemisphereLight(L.hemiSky, L.hemiGround, L.hemi));
  G.add(new THREE.AmbientLight('#ffffff', L.ambient));
  const sun = new THREE.DirectionalLight(L.sun, L.sunI);
  const sunDir = new THREE.Vector3(...W.sky.sunDir).normalize();
  if (W.id === 'underwater') sunDir.set(0.25, 1, 0.15).normalize();
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(quality.shadowSize, quality.shadowSize);
  const sc = sun.shadow.camera; sc.left = -36; sc.right = 36; sc.top = 36; sc.bottom = -36; sc.near = 1; sc.far = 260;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
  G.add(sun, sun.target);
  env.sun = sun;
  env.follow = (p) => { sun.target.position.copy(p); sun.position.copy(p).addScaledVector(sunDir.y < 0.25 ? new THREE.Vector3(sunDir.x, 0.6, sunDir.z).normalize() : sunDir, 120); };

  // Ground heightfield
  const half = track.half;
  let heightAt;
  if (W.ground.kind === 'island') {
    heightAt = (x, z) => {
      const r = Math.hypot(x, z), a = Math.atan2(z, x);
      const edge = (450 + 60 * (fbm(Math.cos(a) * 2 + 5, Math.sin(a) * 2 + 5, 3) - 0.5) * 2) * S;
      const dune = (fbm(x * 0.01, z * 0.01, 3) - 0.4) * 5;
      return dune * smooth(edge, edge - 60, r) - 9 * smooth(edge - 40, edge + 90, r);
    };
  } else if (W.ground.kind === 'craters') {
    const craters = [];
    for (let i = 0; i < 110; i++) craters.push([(rng() - 0.5) * 1800 * S, (rng() - 0.5) * 1800 * S, 10 + rng() * rng() * 70, 0]);
    craters.forEach((c) => (c[3] = c[2] * (0.18 + rng() * 0.12)));
    heightAt = (x, z) => {
      let h = (fbm(x * 0.006, z * 0.006, 4) - 0.45) * 22;
      for (const [cx, cz, R, D] of craters) {
        const d = Math.hypot(x - cx, z - cz) / R;
        if (d < 1.6) h += d < 1 ? -D * (1 - d * d) + D * 0.35 * d ** 6 : D * 0.35 * Math.exp(-((d - 1) ** 2) * 18);
      }
      return h;
    };
  } else if (W.ground.kind === 'flat') {
    heightAt = (x, z) => (fbm(x * 0.01, z * 0.01, 2) - 0.5) * 0.6;
  } else if (W.ground.kind === 'canyon') {
    heightAt = (x, z) => {
      const r = Math.hypot(x, z);
      return (fbm(x * 0.006, z * 0.006, 4) - 0.42) * 14 + Math.sin(x * 0.03 + z * 0.02) * 1.2 + 40 * smooth(700 * S, 1300 * S, r) * fbm(x * 0.003 + 7, z * 0.003, 3);
    };
  } else if (W.ground.kind === 'mountains') {
    heightAt = (x, z) => {
      const r = Math.hypot(x, z);
      const ridge = 1 - Math.abs(fbm(x * 0.0022 + 3, z * 0.0022 - 4, 5) * 2 - 1);
      return (fbm(x * 0.007, z * 0.007, 4) - 0.42) * 18 + smooth(560 * S, 1150 * S, r) * (ridge * ridge * 330 + 40);
    };
  } else {
    heightAt = (x, z) => (fbm(x * 0.008, z * 0.008, 4) - 0.45) * 16 + Math.sin(x * 0.09 + z * 0.04) * 0.5;
  }
  const SZ = 2600 * S, SEG = quality.groundSeg;
  const gg = new THREE.PlaneGeometry(SZ, SZ, SEG, SEG); gg.rotateX(-Math.PI / 2);
  const gp = gg.attributes.position;
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i), z = gp.getZ(i);
    const dist = track.distTo(x, z);
    const w = smooth(half + 4, half + 32, dist);
    let h = heightAt(x, z);
    gp.setY(i, h * w + Math.min(h, -0.2) * (1 - w) * (W.ground.kind === 'island' ? 0 : 1) - (1 - w) * 0.1);
  }
  gg.computeVertexNormals();
  if (W.ground.rock) {
    const nrm = gg.attributes.normal, cols = new Float32Array(gp.count * 3), rc = new THREE.Color(W.ground.rock), wc = new THREE.Color('#ffffff'), c = new THREE.Color();
    for (let i = 0; i < gp.count; i++) { c.copy(wc).lerp(rc, smooth(0.86, 0.62, nrm.getY(i))); cols.set([c.r, c.g, c.b], i * 3); }
    gg.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  env.groundY = (x, z) => { const d = track.distTo(x, z); const w = smooth(half + 4, half + 32, d); return heightAt(x, z) * w; };
  const gmat = new THREE.MeshStandardMaterial({ map: noiseTexture(256, W.ground.color, W.ground.vary, { scale: 6, repeat: [90, 90], speck: 0.15 }), roughness: 0.95, vertexColors: !!W.ground.rock });
  if (W.id === 'underwater') addCaustics(gmat, 0.32);
  const ground = new THREE.Mesh(gg, gmat); ground.receiveShadow = true; G.add(ground);
  if (W.id === 'underwater') addCaustics(track.roadMat, 0.1);

  // Prop scatter helper
  const scatter = (n, { rMin = 0, rMax = 900, clear = half + 8, maxClear = Infinity, minY = -Infinity, maxY = Infinity } = {}) => {
    const out = []; let tries = 0;
    n = Math.round(n * (n > 12 ? S : 1)); rMin *= S; rMax *= S;
    while (out.length < n && tries++ < n * 40) {
      const a = rng() * Math.PI * 2, r = rMin + Math.sqrt(rng()) * (rMax - rMin);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const d = track.distTo(x, z);
      if (d < clear || d > maxClear) continue;
      const y = env.groundY(x, z);
      if (y < minY || y > maxY) continue;
      out.push(new THREE.Vector3(x, y, z));
    }
    return out;
  };
  const instance = (geo, mat, pts, { scale = [1, 1], tilt = 0, shadow = true, yOff = 0 } = {}) => {
    const im = new THREE.InstancedMesh(geo, mat, pts.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3();
    pts.forEach((p, i) => {
      const k = scale[0] + rng() * (scale[1] - scale[0]);
      e.set((rng() - 0.5) * tilt, rng() * Math.PI * 2, (rng() - 0.5) * tilt); q.setFromEuler(e); s.set(k, k, k);
      m.compose(new THREE.Vector3(p.x, p.y + yOff, p.z), q, s); im.setMatrixAt(i, m);
    });
    im.castShadow = shadow && quality.shadows; im.receiveShadow = true;
    G.add(im); return im;
  };
  const vc = (o = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, ...o });

  const B = { beach: buildBeach, moon: buildMoon, underwater: buildUnderwater, city: buildCity, desert: buildDesert, snow: buildSnow }[W.id];
  B({ W, G, env, track, rng, scatter, instance, vc, quality, scene, sunDir });
  scene.add(G);
  env.update = (dt, t, cam) => env.updaters.forEach((u) => u(dt, t, cam));
  env.dispose = () => {
    scene.remove(G);
    G.traverse((o) => { o.geometry?.dispose?.(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((mm) => { mm.map?.dispose?.(); mm.dispose?.(); }); });
  };
  return env;
}

/* ---------------- Beach ---------------- */
function palmGeometry(rng) {
  const parts = [];
  let x = 0, y = 0, ang = 0;
  const bend = 0.06 + rng() * 0.08;
  for (let i = 0; i < 7; i++) {
    const seg = new THREE.CylinderGeometry(0.32 - i * 0.025, 0.38 - i * 0.025, 1.6, 7);
    seg.rotateZ(-ang); seg.translate(x + Math.sin(ang) * 0.8, y + Math.cos(ang) * 0.8, 0);
    parts.push(colorize(seg, i % 2 ? '#8a6338' : '#9c7243'));
    x += Math.sin(ang) * 1.6; y += Math.cos(ang) * 1.6; ang += bend;
  }
  for (let k = 0; k < 8; k++) {
    const leaf = new THREE.PlaneGeometry(1.3, 5.5, 1, 6);
    const p = leaf.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const ly = p.getY(i) + 2.75; // 0..5.5
      p.setXYZ(i, p.getX(i) * (1 - ly / 6.5), ly, -0.12 * ly * ly);
    }
    leaf.rotateX(-0.5 - (k % 2) * 0.25);
    leaf.rotateY((k / 8) * Math.PI * 2 + rng() * 0.3);
    leaf.translate(x, y, 0);
    parts.push(colorize(leaf, k % 2 ? '#2f9e4a' : '#3cb85a'));
  }
  const coco = new THREE.SphereGeometry(0.3, 6, 5); coco.translate(x + 0.3, y - 0.3, 0.2);
  parts.push(colorize(coco, '#5a3b1d'));
  return mergeGeometries(parts.map((g) => g.toNonIndexed()));
}

function buildBeach({ G, env, track, rng, scatter, instance, vc, quality, scene }) {
  const S = CONFIG.trackScale;
  // Ocean
  const oceanMat = new THREE.ShaderMaterial({
    fog: true, transparent: false,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uS: { value: CONFIG.trackScale }, uTime: { value: 0 }, deep: { value: new THREE.Color('#3a4fa8') }, shallow: { value: new THREE.Color('#47d8cf') }, sunDir: { value: new THREE.Vector3(0.42, 0.075, -0.9).normalize() } }]),
    vertexShader: `uniform float uTime; varying vec3 vW; varying vec3 vN;
      #include <fog_pars_vertex>
      void main(){ vec3 p = position; vec4 w = modelMatrix * vec4(p,1.0);
        float a = sin(w.x*0.04 + uTime*1.1)*0.5 + cos(w.z*0.05 + uTime*0.9)*0.4 + sin((w.x+w.z)*0.11 + uTime*1.7)*0.15;
        w.y += a;
        vN = normalize(vec3(-cos(w.x*0.04+uTime*1.1)*0.02 - cos((w.x+w.z)*0.11+uTime*1.7)*0.016, 1.0, sin(w.z*0.05+uTime*0.9)*0.02 - cos((w.x+w.z)*0.11+uTime*1.7)*0.016));
        vW = w.xyz; vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uTime, uS; uniform vec3 deep, shallow, sunDir; varying vec3 vW; varying vec3 vN;
      #include <fog_pars_fragment>
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
      void main(){ float r = length(vW.xz) / uS;
        float sh = smoothstep(620.0, 450.0, r);
        vec3 col = mix(deep, shallow, sh);
        vec3 v = normalize(cameraPosition - vW); vec3 n = normalize(vN + vec3(sin(vW.x*0.9+uTime*2.0), 0.0, cos(vW.z*0.8+uTime*1.7))*0.05);
        float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
        col = mix(col, vec3(1.0,0.72,0.62), fres*0.65);
        float spec = pow(max(dot(reflect(-sunDir, n), v), 0.0), 120.0);
        col += vec3(1.0,0.95,0.8) * spec * 2.5;
        float foam = smoothstep(0.55, 1.0, sin(r*0.35 - uTime*1.8)*0.5+0.5) * smoothstep(560.0, 470.0, r) * smoothstep(420.0, 470.0, r);
        col = mix(col, vec3(1.0), foam*0.6);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(6000 * CONFIG.trackScale, 6000 * CONFIG.trackScale, 1, 1).rotateX(-Math.PI / 2), oceanMat);
  ocean.position.y = -1.2; G.add(ocean);
  env.updaters.push((dt, t) => (oceanMat.uniforms.uTime.value = t));

  // Palms: two variants
  const palmMat = vc({ roughness: 0.75, side: THREE.DoubleSide });
  const pts = scatter(quality.props * 2.0, { rMax: 470, clear: track.half + 7, minY: -0.5 });
  const near = scatter(quality.props * 1.1, { rMax: 470, clear: track.half + 4.5, maxClear: track.half + 14, minY: -0.5 });
  const all = pts.concat(near);
  const a = all.filter((_, i) => i % 2), b = all.filter((_, i) => !(i % 2));
  instance(palmGeometry(rng), palmMat, a, { scale: [0.9, 1.4] });
  instance(palmGeometry(rng), palmMat, b, { scale: [0.8, 1.3] });

  // Umbrellas
  const umb = [];
  const cone = new THREE.ConeGeometry(2.2, 0.9, 10, 1, true).toNonIndexed();
  const col = new Float32Array(cone.attributes.position.count * 3);
  const c1 = new THREE.Color('#ff3b4e'), c2 = new THREE.Color('#ffffff');
  for (let i = 0; i < cone.attributes.position.count; i++) { const c = Math.floor(i / 6) % 2 ? c1 : c2; col.set([c.r, c.g, c.b], i * 3); }
  cone.setAttribute('color', new THREE.BufferAttribute(col, 3)); cone.translate(0, 2.7, 0);
  umb.push(cone, colorize(new THREE.CylinderGeometry(0.06, 0.06, 2.8, 5).translate(0, 1.4, 0).toNonIndexed(), '#eeeeee'));
  const towel = new THREE.BoxGeometry(1, 0.04, 2).translate(1.4, 0.02, 0.3).toNonIndexed();
  umb.push(colorize(towel, '#36c5f0'));
  instance(mergeGeometries(umb), vc({ side: THREE.DoubleSide }), scatter(quality.props * 0.4, { rMax: 460, clear: track.half + 6, minY: -0.6 }), { scale: [0.9, 1.1] });

  // Rocks near water
  const rockGeo = new THREE.DodecahedronGeometry(1.5, 0);
  instance(rockGeo, new THREE.MeshStandardMaterial({ color: '#8b7d6b', roughness: 0.9, flatShading: true }), scatter(70, { rMin: 380, rMax: 560, clear: track.half + 6 }), { scale: [0.8, 3.2], tilt: 0.6, yOff: -0.3 });

  // Sailboats
  const boatParts = [colorize(new THREE.BoxGeometry(2.2, 1, 7).translate(0, 0.5, 0).toNonIndexed(), '#ffffff'), colorize(new THREE.CylinderGeometry(0.1, 0.1, 9).translate(0, 5, 0).toNonIndexed(), '#888888')];
  const sail = new THREE.BufferGeometry(); sail.setAttribute('position', new THREE.Float32BufferAttribute([0, 1.6, -2.8, 0, 9.2, 0, 0, 1.6, 2.4], 3)); sail.computeVertexNormals();
  boatParts.push(colorize(sail.toNonIndexed(), '#ff6f91'));
  boatParts.forEach((g) => { if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); });
  const boatGeo = mergeGeometries(boatParts);
  const boats = [];
  for (let i = 0; i < 22; i++) {
    const m = new THREE.Mesh(boatGeo, vc({ side: THREE.DoubleSide }));
    const ang = rng() * Math.PI * 2, r = (500 + rng() * 380) * S;
    m.position.set(Math.cos(ang) * r, -1.2, Math.sin(ang) * r); m.rotation.y = rng() * 6; m.scale.setScalar(2.2);
    boats.push(m); G.add(m);
  }
  env.updaters.push((dt, t) => boats.forEach((b, i) => { b.rotation.z = Math.sin(t * 0.9 + i) * 0.06; b.position.y = -1.2 + Math.sin(t * 1.1 + i * 2) * 0.3; }));

  // Pastel beachfront hotels with lit windows
  const pastel = ['#ffd1e8', '#ffe3c2', '#c9f0ff', '#e7d4ff', '#fff3d1', '#ffc9b8'];
  const towerGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  pastel.forEach((c, i) => {
    const pts = scatter(5, { rMin: 330, rMax: 430, clear: track.half + 40, minY: -1 });
    const im = new THREE.InstancedMesh(towerGeo, windowMaterial(c), pts.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3();
    pts.forEach((p, k) => { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(p.x, p.z)); sv.set(14 + rng() * 14, 22 + rng() * 46, 12 + rng() * 10); m4.compose(p.clone().setY(p.y - 1), q, sv); im.setMatrixAt(k, m4); });
    im.castShadow = quality.shadows; G.add(im);
  });

  // Hot-air balloons drifting over the coast
  const balloons = [];
  ['#ff4fd8', '#ffb000', '#38b6ff', '#ff3b4e', '#7b5cff', '#3dff9a', '#ff8a00', '#ffffff', '#ff6f91', '#00e5ff', '#ffd23f', '#c64bff'].forEach((col) => {
    const b = new THREE.Mesh(balloonGeometry(col), vc({ roughness: 0.6 }));
    const f = track.frame(rng() * track.length, track.newFrame());
    b.position.copy(f.pos).addScaledVector(f.side, (rng() > 0.5 ? 1 : -1) * (60 + rng() * 260)).setY(45 + rng() * 90);
    b.scale.setScalar(1.6 + rng() * 1.2);
    b.userData = { y: b.position.y, ph: rng() * 6 }; G.add(b); balloons.push(b);
  });
  env.updaters.push((dt, t) => balloons.forEach((b) => { b.position.y = b.userData.y + Math.sin(t * 0.4 + b.userData.ph) * 4; b.rotation.y += dt * 0.05; }));

  // Clouds
  const cloudTex = canvasTexture(256, 128, (g, w, h) => {
    for (let i = 0; i < 14; i++) {
      const x = 40 + Math.random() * (w - 80), y = 50 + Math.random() * 40, r = 22 + Math.random() * 30;
      const gr = g.createRadialGradient(x, y, 2, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
  });
  for (let i = 0; i < 14; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: false, color: '#ffc6d8', opacity: 0.8 }));
    const ang = rng() * Math.PI * 2, r = (900 + rng() * 900) * S;
    s.position.set(Math.cos(ang) * r, 220 + rng() * 260, Math.sin(ang) * r); s.scale.set(260 + rng() * 220, 90 + rng() * 60, 1);
    G.add(s);
  }
}

/* ---------------- Moon ---------------- */
function earthTexture() {
  return canvasTexture(512, 256, (g, w, h) => {
    const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = x / w, v = y / h;
      const n = fbm(Math.cos(u * Math.PI * 2) * 2 + 10, v * 5 + Math.sin(u * Math.PI * 2) * 2, 5);
      const cl = fbm(u * 14 + 30, v * 9, 4);
      let c = n > 0.52 ? [60 + n * 90, 130 + n * 40, 60] : [20, 70 + n * 60, 160 + n * 60];
      if (Math.abs(v - 0.5) > 0.42) c = [235, 240, 250];
      if (cl > 0.55) { const k = (cl - 0.55) * 4; c = c.map((q) => q + (255 - q) * Math.min(1, k)); }
      const i = (y * w + x) * 4; img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
}

function buildMoon({ G, env, track, rng, scatter, instance, quality, sunDir }) {
  // Stars
  const n = 3500, sp = new Float32Array(n * 3), sc = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3(rng() - 0.5, rng() * 0.9 - 0.05, rng() - 0.5).normalize().multiplyScalar(2600);
    sp.set([v.x, v.y, v.z], i * 3);
    const k = 0.5 + rng() * 0.8; const tint = rng();
    sc.set([k * (tint > 0.8 ? 0.8 : 1), k * 0.95, k * (tint < 0.2 ? 0.75 : 1.1)], i * 3);
  }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3)); sg.setAttribute('color', new THREE.BufferAttribute(sc, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, vertexColors: true, fog: false, toneMapped: false }));
  G.add(stars);
  env.updaters.push((dt, t, cam) => stars.position.copy(cam.position));
  // Earth
  const earth = new THREE.Mesh(new THREE.SphereGeometry(240, 48, 32), new THREE.MeshStandardMaterial({ map: earthTexture(), roughness: 0.8, fog: false }));
  const eDir = new THREE.Vector3(0.35, 0.28, -0.9).normalize();
  earth.rotation.z = 0.4; G.add(earth);
  const atm = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTexture(256, 256, (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h / 2, w * 0.3, w / 2, h / 2, w / 2);
    gr.addColorStop(0, 'rgba(120,180,255,0.0)'); gr.addColorStop(0.62, 'rgba(120,180,255,0.55)'); gr.addColorStop(1, 'rgba(120,180,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
  }), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false }));
  atm.scale.set(790, 790, 1); G.add(atm);
  env.updaters.push((dt, t, cam) => { earth.position.copy(cam.position).addScaledVector(eDir, 1900); atm.position.copy(earth.position); earth.rotation.y = t * 0.02; });

  // Rocks + boulders
  const rockMat = new THREE.MeshStandardMaterial({ color: '#9a9ca6', roughness: 0.95, flatShading: true });
  instance(new THREE.IcosahedronGeometry(1.4, 0), rockMat, scatter(quality.props * 2, { rMax: 1000, clear: track.half + 6 }), { scale: [0.4, 2.6], tilt: 1, yOff: -0.2 });
  instance(new THREE.DodecahedronGeometry(5, 0), rockMat, scatter(40, { rMin: 200, rMax: 1100, clear: track.half + 25 }), { scale: [1, 3], tilt: 1, yOff: -2 });

  // Lunar base domes with glow rings
  const domeMat = new THREE.MeshPhysicalMaterial({ color: '#cfd6e6', metalness: 0.3, roughness: 0.2, clearcoat: 1 });
  const glassMat = new THREE.MeshPhysicalMaterial({ color: '#00e5ff', emissive: '#00a3ff', emissiveIntensity: 0.6, transparent: true, opacity: 0.55, roughness: 0.1 });
  const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff2fd6').multiplyScalar(2.5), toneMapped: false });
  const towers = [];
  scatter(9, { rMin: 120, rMax: 520, clear: track.half + 40 }).forEach((p, i) => {
    const b = new THREE.Group(); b.position.copy(p);
    const r = 10 + rng() * 10;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(r, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), i % 3 ? domeMat : glassMat);
    dome.castShadow = quality.shadows; b.add(dome);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.3, 0.35, 8, 48), ringMat); ring.rotation.x = Math.PI / 2; ring.position.y = 0.6; b.add(ring);
    const tw = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.6, 26, 6), domeMat); tw.position.set(r + 4, 13, 0); b.add(tw);
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.8, 8, 8), new THREE.MeshBasicMaterial({ color: '#ff2040', toneMapped: false })); light.position.set(r + 4, 26.5, 0); b.add(light);
    towers.push(light);
    G.add(b);
  });
  env.updaters.push((dt, t) => towers.forEach((l, i) => l.material.color.setScalar(0).setRGB((Math.sin(t * 3 + i) > 0.6 ? 4 : 0.3), 0.1, 0.2)));

  // Neon arches over the track
  neonArches(G, track, ['#00e5ff', '#ff2fd6'], 260, env);
}

function neonArches(G, track, colors, spacing, env, ring = false) {
  const arches = [];
  const n = Math.floor(track.length / spacing);
  for (let i = 1; i < n; i++) {
    const c = new THREE.Color(colors[i % colors.length]);
    const m = new THREE.Mesh(new THREE.TorusGeometry(track.half + 3.2, 0.32, 10, 64, ring ? Math.PI * 2 : Math.PI), new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(2.4), toneMapped: false }));
    const grp = new THREE.Group(); grp.add(m);
    if (ring) m.position.y = track.half + 1.5;
    track._place(grp, i * spacing + 70, 0, 0);
    G.add(grp); arches.push(m);
  }
  env.updaters.push((dt, t) => arches.forEach((a, i) => a.material.color.copy(new THREE.Color(colors[i % colors.length])).multiplyScalar(1.8 + Math.sin(t * 4 - i) * 0.8)));
}

/* ---------------- Underwater ---------------- */
function buildUnderwater({ G, env, track, rng, scatter, instance, vc, quality }) {
  // Kelp with sway shader
  const kelpGeo = new THREE.PlaneGeometry(1.1, 18, 1, 10); kelpGeo.translate(0, 9, 0);
  const kelpMat = new THREE.MeshStandardMaterial({ color: '#2f9e5a', roughness: 0.6, side: THREE.DoubleSide, emissive: '#0b3d24', emissiveIntensity: 0.4 });
  kelpMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = timeUniform;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec4 ip = instanceMatrix[3]; float k = position.y / 18.0;
      transformed.x += sin(uTime*1.3 + ip.x*0.1 + position.y*0.25) * k * k * 2.6;
      transformed.z += cos(uTime*1.1 + ip.z*0.1 + position.y*0.2) * k * k * 1.6;`);
  };
  const kelpPts = scatter(quality.props * 2.2, { rMax: 600, clear: track.half + 5 });
  instance(kelpGeo, kelpMat, kelpPts, { scale: [0.6, 1.5], shadow: false });
  instance(kelpGeo, kelpMat, kelpPts.map((p) => p.clone().add(new THREE.Vector3(1.2, 0, 0.6))), { scale: [0.5, 1.2], shadow: false });

  // Coral: branching, brain, fans
  const coralColors = ['#ff5a7a', '#ffb000', '#b85cff', '#ff7b3a', '#2ef3ff', '#ff4fd8'];
  const branch = [];
  for (let k = 0; k < 7; k++) {
    const c = new THREE.CylinderGeometry(0.12, 0.3, 3 + k * 0.3, 6).translate(0, 1.5, 0);
    c.rotateZ((rng() - 0.5) * 1.1); c.rotateY(k); branch.push(c.toNonIndexed());
  }
  const branchGeo = mergeGeometries(branch);
  const brainGeo = new THREE.SphereGeometry(1.6, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.6);
  coralColors.forEach((col, i) => {
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.5, emissive: col, emissiveIntensity: 0.35 });
    instance(i % 2 ? branchGeo : brainGeo, mat, scatter(Math.floor(quality.props * 0.35), { rMax: 520, clear: track.half + 4 }), { scale: [0.6, 1.6], shadow: false, yOff: -0.3 });
  });
  instance(new THREE.DodecahedronGeometry(3, 1), new THREE.MeshStandardMaterial({ color: '#3d5a6a', roughness: 0.9, flatShading: true }), scatter(60, { rMax: 900, clear: track.half + 10 }), { scale: [0.6, 3], tilt: 1, yOff: -1 });

  // Bubbles
  const nb = quality.particles * 2;
  const bp = new Float32Array(nb * 3), bs = new Float32Array(nb);
  for (let i = 0; i < nb; i++) { bp.set([(rng() - 0.5) * 160, rng() * 60, (rng() - 0.5) * 160], i * 3); bs[i] = 0.5 + rng(); }
  const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(bp, 3));
  const bubbleTex = canvasTexture(64, 64, (g, w, h) => { g.strokeStyle = 'rgba(220,255,255,0.9)'; g.lineWidth = 4; g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.stroke(); g.fillStyle = 'rgba(255,255,255,0.9)'; g.beginPath(); g.arc(22, 22, 6, 0, Math.PI * 2); g.fill(); });
  const bubbles = new THREE.Points(bg, new THREE.PointsMaterial({ map: bubbleTex, size: 1.0, transparent: true, depthWrite: false, opacity: 0.85 }));
  bubbles.frustumCulled = false; G.add(bubbles);
  env.updaters.push((dt, t, cam) => {
    const p = bg.attributes.position.array, c = cam.position;
    for (let i = 0; i < nb; i++) {
      let x = p[i * 3], y = p[i * 3 + 1] + bs[i] * 3 * dt, z = p[i * 3 + 2];
      x += Math.sin(t * 2 + i) * 0.01;
      if (x - c.x > 80) x -= 160; else if (x - c.x < -80) x += 160;
      if (z - c.z > 80) z -= 160; else if (z - c.z < -80) z += 160;
      if (y > c.y + 40) y = c.y - 15;
      p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
    }
    bg.attributes.position.needsUpdate = true;
  });

  // Fish schools
  const fishParts = [colorize(new THREE.SphereGeometry(0.5, 8, 6).scale(0.5, 0.7, 1.4).toNonIndexed(), '#ffffff')];
  const tail = new THREE.ConeGeometry(0.45, 0.7, 4).rotateX(Math.PI / 2).translate(0, 0, -0.9).scale(0.2, 1, 1).toNonIndexed();
  fishParts.push(colorize(tail, '#ffffff'));
  const fishGeo = mergeGeometries(fishParts);
  const schools = [];
  ['#ffd23f', '#38b6ff', '#ff6f61', '#c6ff4a'].forEach((col, si) => {
    const cnt = 26;
    const im = new THREE.InstancedMesh(fishGeo, new THREE.MeshStandardMaterial({ color: col, roughness: 0.4, metalness: 0.3, emissive: col, emissiveIntensity: 0.25 }), cnt);
    const f = track.frame(track.length * (0.12 + si * 0.25), track.newFrame());
    const center = f.pos.clone().addScaledVector(f.side, (si % 2 ? 1 : -1) * 26).setY(f.pos.y + 7);
    const offs = Array.from({ length: cnt }, () => new THREE.Vector3((rng() - 0.5) * 8, (rng() - 0.5) * 4, (rng() - 0.5) * 8));
    schools.push({ im, center, offs, r: 18 + rng() * 10, sp: 0.35 + rng() * 0.2, ph: rng() * 6 });
    G.add(im);
  });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(0.9, 0.9, 0.9), pos = new THREE.Vector3(), yAx = new THREE.Vector3(0, 1, 0);
  env.updaters.push((dt, t) => schools.forEach((s) => {
    const a = t * s.sp + s.ph;
    s.offs.forEach((o, i) => {
      pos.set(s.center.x + Math.cos(a) * s.r + o.x, s.center.y + o.y + Math.sin(t * 2 + i) * 0.3, s.center.z + Math.sin(a) * s.r + o.z);
      q.setFromAxisAngle(yAx, -a + Math.sin(t * 8 + i) * 0.15);
      m4.compose(pos, q, sc); s.im.setMatrixAt(i, m4);
    });
    s.im.instanceMatrix.needsUpdate = true;
  }));

  // Jellyfish
  const jellies = [];
  const jMat = new THREE.MeshStandardMaterial({ color: '#ff8ad8', emissive: '#ff4fd8', emissiveIntensity: 1.2, transparent: true, opacity: 0.75, side: THREE.DoubleSide });
  for (let i = 0; i < 16; i++) {
    const j = new THREE.Group();
    j.add(new THREE.Mesh(new THREE.SphereGeometry(1.4, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), jMat));
    for (let k = 0; k < 5; k++) { const tnt = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.02, 4), jMat); tnt.position.set(Math.cos(k * 1.3) * 0.7, -2, Math.sin(k * 1.3) * 0.7); j.add(tnt); }
    const f = track.frame(rng() * track.length, track.newFrame());
    j.position.copy(f.pos).addScaledVector(f.side, (rng() > 0.5 ? 1 : -1) * (track.half + 6 + rng() * 25)).add(new THREE.Vector3(0, 6 + rng() * 12, 0));
    j.userData.y = j.position.y; j.userData.ph = rng() * 6;
    G.add(j); jellies.push(j);
  }
  env.updaters.push((dt, t) => jellies.forEach((j) => { const s = Math.sin(t * 1.8 + j.userData.ph); j.position.y = j.userData.y + s * 1.2; j.scale.set(1 + s * 0.08, 1 - s * 0.1, 1 + s * 0.08); }));

  // Light shafts
  const shaftTex = canvasTexture(16, 256, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(200,255,255,0.0)'); gr.addColorStop(0.3, 'rgba(200,255,255,0.35)'); gr.addColorStop(1, 'rgba(200,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); });
  const shaftMat = new THREE.MeshBasicMaterial({ map: shaftTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, opacity: 0.2 });
  const shafts = [];
  for (let i = 0; i < 22; i++) {
    const s = new THREE.Mesh(new THREE.CylinderGeometry(4 + rng() * 4, 10 + rng() * 8, 120, 16, 1, true), shaftMat);
    const f = track.frame(rng() * track.length, track.newFrame());
    s.position.copy(f.pos).addScaledVector(f.side, (rng() - 0.5) * 80).setY(50); s.rotation.z = 0.25; s.rotation.y = rng();
    G.add(s); shafts.push(s);
  }
  env.updaters.push((dt, t) => shafts.forEach((s, i) => (s.material.opacity = 0.16 + Math.sin(t * 0.7 + i) * 0.06)));

  // Coral spikes lining the road
  const spike = [];
  for (let k = 0; k < 6; k++) { const c = new THREE.ConeGeometry(0.35 + rng() * 0.25, 3 + rng() * 4, 6).translate(0, 2, 0); c.rotateZ((rng() - 0.5) * 0.7); c.rotateX((rng() - 0.5) * 0.5); c.translate((rng() - 0.5) * 2, 0, (rng() - 0.5) * 2); spike.push(c.toNonIndexed()); }
  const spikeGeo = mergeGeometries(spike);
  ['#ff4fd8', '#ff7b3a', '#b85cff', '#ffd23f'].forEach((col) => {
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.45, emissive: col, emissiveIntensity: 0.55 });
    instance(spikeGeo, mat, scatter(Math.floor(quality.props * 0.45), { rMax: 560, clear: track.half + 3, maxClear: track.half + 30 }), { scale: [0.7, 1.8], shadow: false, yOff: -0.4 });
  });

  neonArches(G, track, ['#3dff6a', '#2ef3ff', '#ff4fd8'], 120, env, true);
}

/* ---------------- Shared helpers for the newer worlds ---------------- */
const ensureUV = (g) => { if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); return g; };
const merge = (parts) => mergeGeometries(parts.map((g) => ensureUV(g.index ? g.toNonIndexed() : g)));

// Particles that fall around the camera (snow flakes / rain streaks).
function precipitation(G, env, rng, n, { kind = 'snow', color = '#ffffff', speed = 3, size = 0.5, span = 140, opacity = 0.85 } = {}) {
  const half = span / 2;
  if (kind === 'rain') {
    const pos = new Float32Array(n * 6), base = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) base.set([(rng() - 0.5) * span, rng() * 50, (rng() - 0.5) * span], i * 3);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    lines.frustumCulled = false; G.add(lines);
    env.updaters.push((dt, t, cam) => {
      const c = cam.position;
      for (let i = 0; i < n; i++) {
        let x = base[i * 3], y = base[i * 3 + 1] - speed * dt, z = base[i * 3 + 2];
        if (x - c.x > half) x -= span; else if (x - c.x < -half) x += span;
        if (z - c.z > half) z -= span; else if (z - c.z < -half) z += span;
        if (y < c.y - 20) y += 60;
        base[i * 3] = x; base[i * 3 + 1] = y; base[i * 3 + 2] = z;
        pos.set([x, y, z, x + 0.15, y + 1.3, z], i * 6);
      }
      g.attributes.position.needsUpdate = true;
    });
    return;
  }
  const p = new Float32Array(n * 3), ph = new Float32Array(n);
  for (let i = 0; i < n; i++) { p.set([(rng() - 0.5) * span, rng() * 60, (rng() - 0.5) * span], i * 3); ph[i] = rng() * 6.28; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const tex = canvasTexture(64, 64, (c, w, h) => { const gr = c.createRadialGradient(32, 32, 2, 32, 32, 30); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = gr; c.fillRect(0, 0, w, h); });
  const pts = new THREE.Points(g, new THREE.PointsMaterial({ map: tex, color, size, transparent: true, opacity, depthWrite: false }));
  pts.frustumCulled = false; G.add(pts);
  env.updaters.push((dt, t, cam) => {
    const c = cam.position;
    for (let i = 0; i < n; i++) {
      let x = p[i * 3] + Math.sin(t * 0.8 + ph[i]) * 0.6 * dt, y = p[i * 3 + 1] - speed * dt * (0.7 + (ph[i] % 1) * 0.6), z = p[i * 3 + 2] + Math.cos(t * 0.6 + ph[i]) * 0.5 * dt;
      if (x - c.x > half) x -= span; else if (x - c.x < -half) x += span;
      if (z - c.z > half) z -= span; else if (z - c.z < -half) z += span;
      if (y < c.y - 20) y += 60;
      p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
    }
    g.attributes.position.needsUpdate = true;
  });
}

// Matrix that stands an object on the roadside, local +x pointing at the road.
function roadsideMatrix(track, d, lateral, f, y = null) {
  track.frame(d, f);
  const X = f.side.clone().multiplyScalar(-Math.sign(lateral)).setY(0).normalize();
  const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3().crossVectors(X, Y);
  const p = f.pos.clone().addScaledVector(f.side, lateral);
  if (y !== null) p.y = y;
  return new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(p);
}

/* ---------------- Night City ---------------- */
function windowMaterial(color) {
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.35 });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = 'varying vec3 vWP; varying vec3 vWN; varying vec2 vSeed;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
      mat4 mm = modelMatrix;
      #ifdef USE_INSTANCING
        mm = modelMatrix * instanceMatrix;
      #endif
      vWP = (mm * vec4(transformed, 1.0)).xyz; vWN = normalize(mat3(mm) * objectNormal); vSeed = floor(mm[3].xz);`);
    sh.fragmentShader = 'varying vec3 vWP; varying vec3 vWN; varying vec2 vSeed;\nfloat wh(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { vec3 n = normalize(vWN);
        if (n.y < 0.5) {
          float u = abs(n.x) > 0.5 ? vWP.z : vWP.x;
          vec2 cell = vec2(floor(u / 2.6), floor(vWP.y / 3.4));
          vec2 fr = vec2(fract(u / 2.6), fract(vWP.y / 3.4));
          float win = step(0.18, fr.x) * step(fr.x, 0.82) * step(0.25, fr.y) * step(fr.y, 0.8) * step(3.0, vWP.y);
          float r = wh(cell + vSeed * 0.031 + n.xz * 13.0);
          float lit = step(0.58, r) * win;
          vec3 wc = mix(vec3(1.0, 0.74, 0.4), vec3(0.5, 0.78, 1.0), step(0.82, r));
          totalEmissiveRadiance += wc * lit * (0.35 + wh(cell.yx + vSeed) * 0.5);
          diffuseColor.rgb *= mix(1.0, 0.3, win);
        } }`);
  };
  return mat;
}

function signTexture(text, c1, c2) {
  return canvasTexture(512, 192, (g, w, h) => {
    g.fillStyle = '#05030c'; g.fillRect(0, 0, w, h);
    g.strokeStyle = c2; g.lineWidth = 10; g.strokeRect(10, 10, w - 20, h - 20);
    g.font = '900 italic 110px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = c1; g.shadowBlur = 24; g.fillStyle = c1; g.fillText(text, w / 2, h / 2 + 6);
  });
}

function buildCity({ G, env, track, rng, scatter, instance, vc, quality }) {
  const S = CONFIG.trackScale, half = track.half;
  // Skyscraper grid
  const spacing = quality.props < 100 ? 40 : 32;
  const lim = 760 * S, mats = [];
  const buildings = [];
  for (let gx = -lim; gx <= lim; gx += spacing) for (let gz = -lim; gz <= lim; gz += spacing) {
    if (rng() < 0.12) continue;
    const x = gx + (rng() - 0.5) * 6, z = gz + (rng() - 0.5) * 6;
    const w = 12 + rng() * (spacing - 18), dd = 12 + rng() * (spacing - 18);
    const dist = track.distTo(x, z);
    if (dist < half + 10 + Math.max(w, dd) * 0.75) continue;
    const r = Math.hypot(x, z) / S;
    const tall = dist < 90 ? 0.6 : 1;
    const h = 10 + Math.pow(rng(), 2.2) * 120 * tall + (r > 500 ? rng() * 60 : 0);
    buildings.push({ x, z, w, d: dd, h, dist });
  }
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  ['#2b2d3a', '#343247', '#1f2633'].forEach((col, k) => {
    const list = buildings.filter((_, i) => i % 3 === k);
    const im = new THREE.InstancedMesh(box, windowMaterial(col), list.length);
    const m = new THREE.Matrix4();
    list.forEach((b, i) => { m.makeScale(b.w, b.h, b.d).setPosition(b.x, -0.5, b.z); im.setMatrixAt(i, m); });
    im.castShadow = false; im.receiveShadow = true; G.add(im); mats.push(im);
  });

  // Neon edge strips on buildings close to the road
  const neonCols = ['#ff2fd6', '#00e5ff', '#ffd23f', '#7b5cff'];
  const near = buildings.filter((b) => b.dist < 140);
  neonCols.forEach((col, k) => {
    const list = near.filter((_, i) => i % 4 === k);
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(0.6, 1, 0.6).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: new THREE.Color(col).multiplyScalar(1.5), toneMapped: false }), list.length * 2);
    const m = new THREE.Matrix4();
    list.forEach((b, i) => {
      m.makeScale(1, b.h * 0.92, 1).setPosition(b.x + b.w / 2, 0, b.z + b.d / 2); im.setMatrixAt(i * 2, m);
      m.makeScale(1, b.h * 0.92, 1).setPosition(b.x - b.w / 2, 0, b.z + b.d / 2); im.setMatrixAt(i * 2 + 1, m);
    });
    G.add(im);
  });
  // Rooftop red beacons that blink
  const tallest = buildings.filter((b) => b.h > 70);
  const beacon = new THREE.InstancedMesh(new THREE.SphereGeometry(0.9, 6, 4), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff2040').multiplyScalar(3), toneMapped: false }), Math.max(1, tallest.length));
  tallest.forEach((b, i) => beacon.setMatrixAt(i, new THREE.Matrix4().setPosition(b.x, b.h + 0.5, b.z)));
  beacon.count = tallest.length; G.add(beacon);
  env.updaters.push((dt, t) => { beacon.visible = Math.sin(t * 2.4) > -0.2; });

  // Rooftop signs facing the road
  const signs = [['SHAHIM', '#ff2fd6', '#00e5ff'], ['RUSH', '#00e5ff', '#ff2fd6'], ['NIGHT', '#ffd23f', '#ff2fd6'], ['24/7', '#7bff6b', '#00e5ff']].map(([t, a, b]) => signTexture(t, a, b));
  const frameMat = new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.6 });
  near.filter((b) => b.h > 18).slice(0, 40).forEach((b, i) => {
    const mat = new THREE.MeshBasicMaterial({ map: signs[i % signs.length], toneMapped: false, color: new THREE.Color(1.6, 1.6, 1.6) });
    const sw = Math.min(b.w, b.d) * 0.95;
    const sgn = new THREE.Mesh(new THREE.BoxGeometry(sw, sw * 0.375, 0.5), [frameMat, frameMat, frameMat, frameMat, mat, mat]);
    sgn.position.set(b.x, b.h + sw * 0.25, b.z);
    // face the nearest point of the track (approximate by sampling)
    let best = 0, bd = Infinity; const f = track.newFrame();
    for (let d = 0; d < track.length; d += 20) { track.frame(d, f); const q = (f.pos.x - b.x) ** 2 + (f.pos.z - b.z) ** 2; if (q < bd) { bd = q; best = d; } }
    track.frame(best, f); sgn.lookAt(f.pos.x, sgn.position.y, f.pos.z);
    G.add(sgn);
  });

  // Street lights along both sides of the road
  const f = track.newFrame();
  const poleGeo = merge([
    colorize(new THREE.CylinderGeometry(0.12, 0.18, 9, 6).translate(0, 4.5, 0), '#3a3d48'),
    colorize(new THREE.BoxGeometry(3.2, 0.14, 0.14).translate(1.5, 8.9, 0), '#3a3d48'),
  ]);
  const headGeo = new THREE.BoxGeometry(1.2, 0.2, 0.5).translate(2.9, 8.75, 0);
  const lamps = [];
  for (let d = 15; d < track.length; d += 34) for (const s of [-1, 1]) lamps.push(roadsideMatrix(track, d + (s > 0 ? 17 : 0), s * (half + 2.6), f));
  const poles = new THREE.InstancedMesh(poleGeo, vc({ roughness: 0.4, metalness: 0.6 }), lamps.length);
  const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd9a0').multiplyScalar(3), toneMapped: false }), lamps.length);
  lamps.forEach((m, i) => { poles.setMatrixAt(i, m); heads.setMatrixAt(i, m); });
  G.add(poles, heads);
  // Warm light pools on the road under each lamp (cheap additive decals)
  const poolTex = canvasTexture(128, 128, (g, w, h) => { const gr = g.createRadialGradient(64, 64, 2, 64, 64, 62); gr.addColorStop(0, 'rgba(255,200,130,0.55)'); gr.addColorStop(1, 'rgba(255,200,130,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); });
  const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2).translate(2.6, 0.08, 0), new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), lamps.length);
  lamps.forEach((m, i) => pools.setMatrixAt(i, m)); G.add(pools);

  // Night sky stars (dim, the city glow hides most of them)
  const n = 900, sp = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const v = new THREE.Vector3(rng() - 0.5, 0.15 + rng() * 0.85, rng() - 0.5).normalize().multiplyScalar(2600); sp.set([v.x, v.y, v.z], i * 3); }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, color: '#c9ccff', fog: false, transparent: true, opacity: 0.7 }));
  G.add(stars); env.updaters.push((dt, t, cam) => stars.position.copy(cam.position));

  precipitation(G, env, rng, Math.round(quality.particles * 0.8), { kind: 'rain', color: '#a9b8e8', speed: 38, opacity: 0.32, span: 120 });
  neonArches(G, track, ['#ff2fd6', '#00e5ff', '#ffd23f'], 320, env);
}

/* ---------------- Wadi Canyon (desert) ---------------- */
const STRATA = ['#b44f2c', '#d4733c', '#9c3f25', '#e0915a', '#c25e33'].map((c) => new THREE.Color(c));
function mesaGeometry(rng, rTop, rBot, H) {
  const g = new THREE.CylinderGeometry(rTop, rBot, H, 22, 9, false).translate(0, H / 2, 0);
  const p = g.attributes.position, seed = rng() * 100;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const a = Math.atan2(z, x);
    const k = 1 + (fbm(Math.cos(a) * 1.6 + seed, Math.sin(a) * 1.6 + y * 0.02, 3) - 0.5) * 0.7 + Math.sin(y * 0.7) * 0.035;
    p.setXYZ(i, x * k, y + (y >= H - 0.01 ? (fbm(x * 0.05 + seed, z * 0.05, 2) - 0.5) * 3 : 0), z * k);
    const c = STRATA[Math.floor(y / 7 + seed) % STRATA.length];
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const out = g.toNonIndexed(); out.computeVertexNormals();
  return out;
}

function camelGeometry() {
  const c = '#c7965a', d = '#a87a45';
  const parts = [
    colorize(new THREE.SphereGeometry(1, 10, 8).scale(1.5, 0.75, 0.7).translate(0, 2.4, 0), c),
    colorize(new THREE.SphereGeometry(0.7, 8, 6).scale(1, 0.9, 0.9).translate(0, 3.05, 0), d),
    colorize(new THREE.CylinderGeometry(0.22, 0.32, 1.9, 6).rotateZ(-0.6).translate(1.85, 3.0, 0), c),
    colorize(new THREE.BoxGeometry(0.85, 0.38, 0.4).translate(2.55, 3.85, 0), c),
  ];
  for (const [x, z] of [[0.9, 0.35], [0.9, -0.35], [-0.9, 0.35], [-0.9, -0.35]]) parts.push(colorize(new THREE.CylinderGeometry(0.12, 0.1, 2.0, 5).translate(x, 1.0, z), d));
  return merge(parts);
}
function tentGeometry() {
  const parts = [];
  const roof = new THREE.CylinderGeometry(0.01, 1, 1, 4, 1).rotateY(Math.PI / 4).scale(6, 2.6, 4).translate(0, 2.2, 0);
  parts.push(colorize(roof, '#2b2220'));
  parts.push(colorize(new THREE.BoxGeometry(8.4, 1.2, 5.6).translate(0, 0.6, 0), '#3b2a22'));
  parts.push(colorize(new THREE.BoxGeometry(8.6, 0.25, 5.8).translate(0, 1.25, 0), '#c8402e'));
  parts.push(colorize(new THREE.BoxGeometry(3, 0.1, 6).translate(0, 0.05, 4.5), '#9b2d2d'));
  return merge(parts);
}
function balloonGeometry(color) {
  const env = new THREE.SphereGeometry(5, 16, 12);
  const p = env.attributes.position, col = new Float32Array(p.count * 3), a = new THREE.Color(color), b = new THREE.Color('#ffffff');
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i); if (y < 0) { const k = 1 + y / 5 * 0.45; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
    const c = Math.floor((Math.atan2(p.getZ(i), p.getX(i)) + Math.PI) / (Math.PI / 4)) % 2 ? a : b; col.set([c.r, c.g, c.b], i * 3);
  }
  env.setAttribute('color', new THREE.BufferAttribute(col, 3)); env.scale(1, 1.2, 1).translate(0, 9, 0);
  return merge([env, colorize(new THREE.BoxGeometry(1.4, 1.1, 1.4).translate(0, 0.5, 0), '#6b4a2a')]);
}

function buildDesert({ G, env, track, rng, scatter, instance, vc, quality }) {
  const S = CONFIG.trackScale, half = track.half;
  // Giant sandstone mesas (Wadi Rum style)
  const mesaMat = vc({ roughness: 0.95, flatShading: true });
  scatter(30, { rMin: 120, rMax: 1050, clear: half + 45 }).forEach((p) => {
    const room = track.distTo(p.x, p.z) - half - 14;
    const rBot = Math.min(room, 30 + rng() * 70), H = 35 + rng() * 110;
    const m = new THREE.Mesh(mesaGeometry(rng, rBot * (0.7 + rng() * 0.15), rBot, H), mesaMat);
    m.position.set(p.x, p.y - 3, p.z); m.rotation.y = rng() * 6; m.castShadow = quality.shadows; m.receiveShadow = true; G.add(m);
  });
  // Slim rock towers closer to the road
  scatter(28, { rMin: 60, rMax: 750, clear: half + 16, maxClear: half + 70 }).forEach((p) => {
    const r = 3 + rng() * 6, H = 18 + rng() * 40;
    const m = new THREE.Mesh(mesaGeometry(rng, r * 0.55, r, H), mesaMat);
    m.position.set(p.x, p.y - 1, p.z); m.castShadow = quality.shadows; G.add(m);
  });
  // Rocks + desert shrubs
  instance(new THREE.DodecahedronGeometry(1.6, 0), new THREE.MeshStandardMaterial({ color: '#a2462b', roughness: 0.95, flatShading: true }), scatter(quality.props * 1.2, { rMax: 900, clear: half + 5 }), { scale: [0.4, 2.4], tilt: 1, yOff: -0.3 });
  const shrub = merge([colorize(new THREE.IcosahedronGeometry(1, 0).scale(1.3, 0.6, 1.3).translate(0, 0.4, 0), '#7d8a3a'), colorize(new THREE.IcosahedronGeometry(0.7, 0).translate(0.7, 0.5, 0.3), '#95a04a')]);
  instance(shrub, vc({ roughness: 0.9, flatShading: true }), scatter(quality.props * 1.5, { rMax: 900, clear: half + 4 }), { scale: [0.6, 1.4] });

  // Bedouin camps with a campfire glow
  const tentGeo = tentGeometry(), tentMat = vc({ roughness: 0.95 });
  const fireMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff8a20').multiplyScalar(3), toneMapped: false });
  const fires = [];
  scatter(7, { rMin: 120, rMax: 700, clear: half + 30, maxClear: half + 110 }).forEach((p) => {
    const camp = new THREE.Group(); camp.position.copy(p); camp.rotation.y = rng() * 6;
    for (let k = 0; k < 3; k++) { const t = new THREE.Mesh(tentGeo, tentMat); t.position.set(Math.cos(k * 2.1) * 12, 0, Math.sin(k * 2.1) * 12); t.rotation.y = -k * 2.1 + Math.PI / 2; t.castShadow = quality.shadows; camp.add(t); }
    const fire = new THREE.Mesh(new THREE.ConeGeometry(0.8, 1.8, 6), fireMat); fire.position.y = 0.9; camp.add(fire); fires.push(fire);
    G.add(camp);
  });
  env.updaters.push((dt, t) => fires.forEach((f, i) => f.scale.set(1, 0.8 + Math.sin(t * 13 + i) * 0.2 + Math.sin(t * 7 + i) * 0.1, 1)));

  // Camel caravans walking slowly beside the road
  const camelGeo = camelGeometry(), camelMat = vc({ roughness: 0.85 });
  const caravans = [];
  const fr = track.newFrame();
  for (let c = 0; c < 6; c++) {
    const d0 = (c / 6) * track.length + rng() * 120, side = rng() > 0.5 ? 1 : -1, lat = side * (half + 22 + rng() * 30);
    const im = new THREE.InstancedMesh(camelGeo, camelMat, 4);
    im.castShadow = quality.shadows; G.add(im);
    caravans.push({ im, d0, lat, sp: 1.2 + rng() * 0.6 });
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1), yAx = new THREE.Vector3(0, 1, 0);
  const place = (t) => caravans.forEach((cv) => {
    for (let k = 0; k < 4; k++) {
      const d = ((cv.d0 + t * cv.sp - k * 7) % track.length + track.length) % track.length;
      track.frame(d, fr);
      const p = fr.pos.clone().addScaledVector(fr.side, cv.lat); p.y = env.groundY(p.x, p.z) + Math.abs(Math.sin(t * 3 + k)) * 0.12;
      q.setFromAxisAngle(yAx, Math.atan2(-fr.tan.z, fr.tan.x));
      m4.compose(p, q, sc); cv.im.setMatrixAt(k, m4);
    }
    cv.im.instanceMatrix.needsUpdate = true;
  });
  place(0);
  let acc = 0; env.updaters.push((dt, t) => { acc += dt; if (acc > 0.1) { acc = 0; place(t); } });

  // Hot-air balloons drifting over the canyon
  const balloons = [];
  ['#ff3b4e', '#ffd23f', '#3fa9f5', '#7b5cff', '#ff7b1a', '#2fd17a'].forEach((col, i) => {
    const b = new THREE.Mesh(balloonGeometry(col), vc({ roughness: 0.6 }));
    const ang = rng() * Math.PI * 2, r = (200 + rng() * 600) * S;
    b.position.set(Math.cos(ang) * r, 90 + rng() * 120, Math.sin(ang) * r); b.scale.setScalar(2.2);
    b.userData = { y: b.position.y, ph: rng() * 6 }; G.add(b); balloons.push(b);
  });
  env.updaters.push((dt, t) => balloons.forEach((b) => { b.position.y = b.userData.y + Math.sin(t * 0.4 + b.userData.ph) * 4; b.position.x += dt * 1.5; }));
}

/* ---------------- Snow Peaks ---------------- */
function pineGeometry(rng) {
  const parts = [colorize(new THREE.CylinderGeometry(0.25, 0.35, 2.2, 6).translate(0, 1.1, 0), '#5a3b25')];
  const layers = 4;
  for (let i = 0; i < layers; i++) {
    const r = 2.6 - i * 0.55, y = 1.8 + i * 1.6;
    parts.push(colorize(new THREE.ConeGeometry(r, 2.6, 8).translate(0, y + 1.3, 0), i % 2 ? '#1f5a40' : '#24694a'));
    parts.push(colorize(new THREE.ConeGeometry(r * 0.72, 1.1, 8).translate(0, y + 2.05, 0), '#f4f8ff'));
  }
  return merge(parts);
}
function cabinGeometry() {
  const parts = [
    colorize(new THREE.BoxGeometry(7, 4, 6).translate(0, 2, 0), '#6b3f24'),
    colorize(new THREE.CylinderGeometry(0.01, 1, 1, 4, 1).rotateY(Math.PI / 4).scale(5.8, 3, 4.8).translate(0, 5.5, 0), '#f4f8ff'),
    colorize(new THREE.BoxGeometry(0.9, 3, 0.9).translate(2, 6, 1), '#555a66'),
  ];
  return merge(parts);
}

function buildSnow({ G, env, track, rng, scatter, instance, vc, quality }) {
  const half = track.half;
  const pineMat = vc({ roughness: 0.85, flatShading: true });
  const a = pineGeometry(rng);
  instance(a, pineMat, scatter(quality.props * 2.6, { rMax: 1000, clear: half + 6, maxY: 160 }), { scale: [0.8, 2.0] });
  instance(a, pineMat, scatter(quality.props * 0.9, { rMax: 800, clear: half + 4.5, maxClear: half + 18 }), { scale: [0.9, 1.6] });
  // Snowy boulders
  const rock = new THREE.DodecahedronGeometry(1.8, 0);
  instance(rock, new THREE.MeshStandardMaterial({ color: '#7c8394', roughness: 0.9, flatShading: true }), scatter(quality.props * 0.8, { rMax: 900, clear: half + 6 }), { scale: [0.5, 2.6], tilt: 1, yOff: -0.4 });
  instance(new THREE.SphereGeometry(1.7, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8 }), scatter(quality.props * 0.6, { rMax: 900, clear: half + 5 }), { scale: [0.8, 2.5], yOff: -0.2 });

  // Cabins with warm windows
  const cabGeo = cabinGeometry(), cabMat = vc({ roughness: 0.8 });
  const winMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffb860').multiplyScalar(2.2), toneMapped: false });
  scatter(10, { rMin: 80, rMax: 700, clear: half + 22, maxClear: half + 90 }).forEach((p) => {
    const c = new THREE.Group(); c.position.copy(p).setY(p.y - 0.2); c.rotation.y = rng() * 6;
    const m = new THREE.Mesh(cabGeo, cabMat); m.castShadow = quality.shadows; c.add(m);
    for (const x of [-1.8, 1.8]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.2), winMat); w.position.set(x, 2.2, 3.01); c.add(w); }
    G.add(c);
  });

  // Ski-lift pylons climbing toward the peaks
  const pylonGeo = merge([colorize(new THREE.CylinderGeometry(0.35, 0.5, 16, 6).translate(0, 8, 0), '#d0d4dc'), colorize(new THREE.BoxGeometry(6, 0.4, 0.4).translate(0, 16, 0), '#d0d4dc')]);
  const pylons = [];
  const ang = rng() * Math.PI * 2;
  for (let i = 0; i < 14; i++) {
    const r = (350 + i * 70) * CONFIG.trackScale, x = Math.cos(ang) * r, z = Math.sin(ang) * r;
    if (track.distTo(x, z) < half + 12) continue;
    pylons.push(new THREE.Vector3(x, env.groundY(x, z), z));
  }
  instance(pylonGeo, vc({ roughness: 0.4, metalness: 0.5 }), pylons, { scale: [1, 1] });

  precipitation(G, env, rng, quality.particles, { kind: 'snow', color: '#ffffff', speed: 3.2, size: 0.45, span: 130, opacity: 0.9 });
}
