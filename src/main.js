import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';
import { CONFIG } from './config.js';
import { WORLDS, WORLD_ORDER } from './worlds.js';
import { Track } from './track.js';
import { buildEnvironment } from './environment.js';
import { buildCar, CarController, BOOST_COLORS } from './car.js';
import { Particles } from './effects.js';
import { Input } from './input.js';
import { Sfx } from './audio.js';
import { GhostRecorder, ghostSample, store } from './ghost.js';
import { Rival, RIVALS, ELIM_RIVALS, resolveContacts } from './rivals.js';
import { account, cloud, signIn, playGuest, signOut, saveProfile, emailEnabled, sendEmailCode, verifyEmailCode, emailSession } from './account.js';
import { CARS, carBars, PAINTS, ACCENTS, RIMS, WINGS, loadCustom, saveCustom } from './cars.js';
import { damp, clamp, formatTime, isTouch, timeUniform } from './util.js';
import '@fontsource/orbitron/700.css';
import '@fontsource/orbitron/900.css';
import { NetRoom, netAvailable, randomCode, sampleRemote } from './net.js';

const $ = (id) => document.getElementById(id);
const touch = isTouch();
const mobile = touch || Math.min(innerWidth, innerHeight) < 600;
const quality = {
  pixelRatio: Math.min(devicePixelRatio, mobile ? 1.5 : 2),
  shadows: !mobile, shadowSize: 2048,
  groundSeg: mobile ? 140 : 220, props: mobile ? 60 : 110, particles: mobile ? 500 : 1200,
  bloom: true,
};

/* ---------- renderer ---------- */
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !mobile, powerPreference: 'high-performance' });
renderer.setPixelRatio(quality.pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = quality.shadows;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
const roomEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = roomEnv;
scene.environmentIntensity = 0.45;
// Real-world HDR light probes (Poly Haven, CC0) for reflections and image-based lighting
const hdrCache = {};
// HDR probes ship as lossless RGBE-in-PNG; decode to a half-float equirect on the GPU.
function loadRgbePng(url, done) {
  const loader = new THREE.ImageBitmapLoader();
  loader.setOptions({ premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  loader.load(url, (bmp) => {
    const tex = new THREE.Texture(bmp); tex.flipY = false; tex.premultiplyAlpha = false; tex.colorSpace = THREE.NoColorSpace;
    tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
    const rt = new THREE.WebGLRenderTarget(bmp.width, bmp.height, { type: THREE.HalfFloatType, depthBuffer: false });
    const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { t: { value: tex } }, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D t; varying vec2 vUv; void main(){ vec4 c = texture2D(t, vec2(vUv.x, 1.0 - vUv.y)); float e = floor(c.a * 255.0 + 0.5); vec3 v = e < 1.0 ? vec3(0.0) : (floor(c.rgb * 255.0 + 0.5) + 0.5) * exp2(e - 136.0); gl_FragColor = vec4(min(v, vec3(12.0)), 1.0); }',
    }));
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const prevRT = renderer.getRenderTarget();
    renderer.setRenderTarget(rt); renderer.render(q, cam); renderer.setRenderTarget(prevRT);
    rt.texture.mapping = THREE.EquirectangularReflectionMapping;
    const env = pmrem.fromEquirectangular(rt.texture).texture;
    rt.dispose(); tex.dispose(); bmp.close?.(); q.geometry.dispose(); q.material.dispose();
    done(env);
  });
}
function applyHdr(w) {
  const want = w.hdr;
  if (!want) { scene.environment = roomEnv; scene.environmentIntensity = 0.45; return; }
  const set = (tex) => { if (world !== w) return; scene.environment = tex; scene.environmentIntensity = w.hdrIntensity ?? 0.7; scene.environmentRotation.set(0, w.hdrRot || 0, 0); };
  if (hdrCache[want]) return set(hdrCache[want]);
  loadRgbePng(`./assets/hdr/${want}.rgbe.png`, (t) => { hdrCache[want] = t; set(t); });
}
const params = new URLSearchParams(location.search);
const camera = new THREE.PerspectiveCamera(64, innerWidth / innerHeight, 0.3, 6000);

const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth * quality.pixelRatio, innerHeight * quality.pixelRatio, { type: THREE.HalfFloatType, samples: mobile ? 0 : 4 }));
composer.addPass(new RenderPass(scene, camera));
// Guard against Inf/NaN pixels from very sharp highlights: bloom would smear one bad pixel over the whole frame
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0, 0.0, 0.0, 1.0); gl_FragColor = vec4(min(c.rgb, vec3(32.0)), c.a); }',
}));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.5, 0.5, 0.8);
if (!params.has('nobloom')) composer.addPass(bloom);
composer.addPass(new OutputPass());
if (mobile && params.has('fxaa')) composer.addPass(new FXAAPass());

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  composer.setPixelRatio(renderer.getPixelRatio());
  bloom.resolution.set(innerWidth / 2, innerHeight / 2);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  $('rotate').classList.toggle('hidden', !(touch && innerHeight > innerWidth && state !== 'menu' && state !== 'splash'));
}
addEventListener('resize', resize);

/* ---------- game state ---------- */
const input = new Input();
const sfx = new Sfx();
const sparks = new Particles(mobile ? 400 : 800, true);
const puffs = new Particles(mobile ? 250 : 500, false, 0.4);
scene.add(sparks.points, puffs.points);

let state = 'loading';
let worldId = 'beach'; // the start screen always opens on the sunset beach
if (!WORLDS[worldId]) worldId = 'beach';
let world, track, env, car, carMesh, ghostMesh, ghostFrames = null;
let playerTotal = null;
if (localStorage.getItem('shahim.carv') !== '2') { localStorage.setItem('shahim.car', 'sedan'); localStorage.setItem('shahim.carv', '2'); }
let carChoice = CARS.find((c) => c.id === localStorage.getItem('shahim.car')) || CARS[0];
let rivals = [], rivalMeshes = [], finishOrder = [], playerPlace = 0, contactCd = 0;
// race mode: 'race' = 3 laps vs 5 rivals; 'elim' = 20 cars, last place knocked out on a timer
let mode = ['elim', 'online'].includes(localStorage.getItem('shahim.racemode')) ? localStorage.getItem('shahim.racemode') : 'race';
if (mode === 'online' && !netAvailable()) mode = 'race';
const online = () => mode === 'online';
let net = null, netGrid = null, remotes = new Map(), netPaused = false;
const ELIM_FIRST = 25, ELIM_EVERY = 15;
let elimTimer = ELIM_FIRST, elimOut = [];
const raceLaps = () => (mode === 'elim' ? Infinity : CONFIG.laps);
const rivalDefs = () => (mode === 'elim' ? ELIM_RIVALS : online() ? [] : RIVALS);
const alive = () => [car, ...rivals].filter((c) => !c.out);
let raceTime = 0, lapStart = 0, lapTimes = [], countdown = 0, lastCount = -1, finishTimer = 0;
let shake = 0, camOffset = new THREE.Vector3(), camInit = false;
const recorder = new GhostRecorder();
let showGhost = true;

function loadWorld(id) {
  worldId = id; localStorage.setItem('shahim.world', id);
  world = WORLDS[id];
  if (env) env.dispose();
  if (track) scene.remove(track.group);
  if (carMesh) scene.remove(carMesh);
  if (ghostMesh) scene.remove(ghostMesh);
  rivalMeshes.forEach((m) => scene.remove(m));
  clearRemotes();
  track = new Track(world);
  scene.add(track.group);
  env = buildEnvironment(world, track, scene, quality);
  renderer.toneMappingExposure = world.exposure;
  applyHdr(world);
  bloom.strength = world.bloom.strength; bloom.radius = world.bloom.radius; bloom.threshold = world.bloom.threshold;
  buildPlayerMesh();
  ghostMesh = buildCar({ ghost: true }); ghostMesh.visible = false; scene.add(ghostMesh);
  car = new CarController(track);
  car.isPlayer = true; car.wears = true; car.stats = { ...car.stats, ...carChoice.stats };
  buildRivals();
  car.on('boost', (tier) => { toast(['', 'BOOST', 'SUPER BOOST', 'ULTRA BOOST'][tier], BOOST_COLORS[tier]); sfx.whoosh(0.3 + tier * 0.1); burst(carMesh, BOOST_COLORS[tier], 30); });
  car.on('nitro', () => { toast('NITRO', BOOST_COLORS[4]); sfx.whoosh(0.5); burst(carMesh, BOOST_COLORS[4], 24); });
  car.on('pad', () => { toast('BOOST PAD', '#ffb000'); sfx.whoosh(0.45); burst(carMesh, '#ffb000', 30); });
  car.on('wall', ({ impact }) => { shake = Math.min(1, impact / 10); sfx.thud(); navigator.vibrate?.(40); wallSparks(); });
  car.on('tier', (t) => sfx.tone(500 + t * 220, 0.12, 'triangle', 0.25));
  document.documentElement.style.setProperty('--accent', world.road.curbA === '#1c1e2c' ? '#ff2fd6' : world.road.curbA);
  document.documentElement.style.setProperty('--accent2', world.road.railGlow);
  sparks.clear(); puffs.clear();
  pickSplashD();
  resetRace();
}

function buildPlayerMesh() {
  if (carMesh) scene.remove(carMesh);
  const cu = loadCustom(carChoice);
  carMesh = buildCar({ model: carChoice.model, body: cu.paint, accent: cu.accent, rim: cu.rim, wing: cu.wing, underglow: world.road.neon ? world.road.railGlow : null });
  scene.add(carMesh);
}
function selectCar(id) {
  carChoice = CARS.find((c) => c.id === id) || CARS[0];
  localStorage.setItem('shahim.car', carChoice.id); syncProfile();
  buildPlayerMesh();
  if (car) car.stats = { ...CONFIG.car, wearRate: 1, driftCharge: 1, ...carChoice.stats };
  buildMenu();
}
function buildRivals() {
  rivalMeshes.forEach((m) => scene.remove(m));
  const defs = rivalDefs(), lite = defs.length > 6;
  rivals = defs.map((def, i) => new Rival(track, def, 100 + i));
  rivals.forEach((r) => { r.wears = true; r.stats.wearRate = 0.85; r.stats.maxSpeed = 61; r.stats.accel = 37; r.laps = raceLaps(); if (mode === 'elim') { r.rubberLo = 0.95; r.rubberHi = 1.02; r.stats.maxSpeed = 59.5; } });
  rivalMeshes = defs.map((def) => { const m = buildCar({ model: def.model, body: def.body, accent: def.accent, lite, underglow: world.road.neon && !lite ? def.body : null }); scene.add(m); return m; });
}
function setMode(m) {
  if (m === mode) return;
  if (mode === 'online' && net) leaveRoom();
  mode = m; localStorage.setItem('shahim.racemode', m);
  buildRivals(); resetRace(); buildMenu();
}
const gridSlot = (i) => ({ d: -6 - Math.floor(i / 3) * 9, x: [-6.5, 0, 6.5][i % 3] });
function resetRace() {
  car.reset();
  skids.count = 0; skidIdx = 0;
  // elimination: start mid-pack; normal race: start at the back
  const me = mode === 'elim' ? Math.floor(rivals.length / 2) : online() ? Math.max(0, (netGrid || []).indexOf(net?.me.id)) : rivals.length;
  const ps = gridSlot(me); car.d = ps.d; car.x = ps.x;
  rivals.forEach((r, i) => { r.reset(); const g = gridSlot(i >= me ? i + 1 : i); r.d = g.d; r.x = g.x; });
  elimTimer = ELIM_FIRST; elimOut = [];
  show('elim', mode === 'elim');
  finishOrder = []; playerPlace = 0; playerTotal = null;
  raceTime = 0; lapStart = 0; lapTimes = []; finishTimer = 0; camInit = false;
  recorder.reset();
  const rec = store.get(worldId);
  ghostFrames = mode === 'race' ? rec.ghost || null : null;
  netPaused = false; show('pause', false);
  ghostMesh.visible = false;
  updateBestLabel();
  $('split').textContent = '';
}

/* ---------- effects helpers ---------- */
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpC = new THREE.Color();
const puffColor = { sand: '#e8d2a8', dust: '#b9bccb', bubbles: '#d9fbff', spray: '#aab4c8', redsand: '#d98a5c', snow: '#f4f8ff' };
function burst(obj, color, n) {
  tmpC.set(color).multiplyScalar(2);
  for (let i = 0; i < n; i++) {
    obj.localToWorld(tmpV.set((Math.random() - 0.5) * 1.2, 0.5, -2.4));
    sparks.emit(tmpV, tmpV2.set((Math.random() - 0.5) * 10, Math.random() * 5, (Math.random() - 0.5) * 10), tmpC, 0.35, 0.5, { grav: 8 });
  }
}
function wallSparks() {
  tmpC.set('#ffd27a').multiplyScalar(2.5);
  const s = Math.sign(car.x);
  for (let i = 0; i < 26; i++) {
    carMesh.localToWorld(tmpV.set(-s * 1.0, 0.5, (Math.random() - 0.5) * 3));
    sparks.emit(tmpV, tmpV2.set((Math.random() - 0.5) * 14, Math.random() * 8, (Math.random() - 0.5) * 14), tmpC, 0.22, 0.45, { grav: 20 });
  }
}
let emitAcc = 0;
function carEffects(dt) {
  emitAcc += dt;
  if (emitAcc < 1 / 60) return; emitAcc = 0;
  const kind = world.particles;
  const pc = tmpC.set(puffColor[kind]);
  if (car.drift) {
    const tier = car.driftTier;
    for (const sx of [-0.96, 0.96]) {
      carMesh.localToWorld(tmpV.set(sx, 0.15, -1.45));
      puffs.emit(tmpV, tmpV2.set((Math.random() - 0.5) * 2, kind === 'bubbles' ? 2 + Math.random() * 2 : 1 + Math.random(), (Math.random() - 0.5) * 2), pc, kind === 'bubbles' ? 0.35 : 1.0, 0.8, { grow: kind === 'bubbles' ? 0 : 2.5 });
      if (tier > 0) {
        const c = new THREE.Color(BOOST_COLORS[tier]).multiplyScalar(2.5);
        for (let k = 0; k < 2; k++) sparks.emit(tmpV, tmpV2.set((Math.random() - 0.5) * 6, 1 + Math.random() * 4, (Math.random() - 0.5) * 6), c, 0.18 + tier * 0.04, 0.35, { grav: 14 });
      }
    }
  }
  if (car.boost > 0) {
    const c = new THREE.Color(BOOST_COLORS[car.boostTier] || BOOST_COLORS[1]).multiplyScalar(2);
    for (const sx of [-0.45, 0.45]) { carMesh.localToWorld(tmpV.set(sx, 0.48, -2.7)); sparks.emit(tmpV, tmpV2.set((Math.random() - 0.5), (Math.random() - 0.5), (Math.random() - 0.5)), c, 0.5, 0.25, { grow: -1 }); }
  }
  if (kind === 'spray' && car.v > 18 && Math.random() < 0.7) {
    for (const sx of [-0.9, 0.9]) { carMesh.localToWorld(tmpV.set(sx, 0.2, -1.6)); puffs.emit(tmpV, tmpV2.set((Math.random() - 0.5) * 2, 0.8 + Math.random(), -1), pc, 0.6, 0.45, { grow: 1.8 }); }
  }
  if (kind === 'bubbles' && car.v > 10 && Math.random() < 0.5) {
    carMesh.localToWorld(tmpV.set((Math.random() - 0.5) * 2, 0.6, -2.4));
    puffs.emit(tmpV, tmpV2.set(0, 2.5, 0), pc, 0.25, 1.2);
  }
  if ((kind === 'sand' || kind === 'redsand' || kind === 'snow') && car.v > 30 && Math.abs(car.x) > track.half - 1.2 && Math.random() < 0.6) {
    carMesh.localToWorld(tmpV.set(Math.sign(car.x) * -1, 0.2, -1.5));
    puffs.emit(tmpV, tmpV2.set(0, 1, 0), pc, 0.8, 0.6, { grow: 2 });
  }
}

/* ---------- gearbox (cosmetic: drives the rev counter + engine note) ---------- */
const GEARS = [0.2, 0.34, 0.48, 0.63, 0.8, 1.0];
const gearbox = { gear: 1, rpm: 900 };
function updateGearbox(dt, running) {
  const top = car.stats.maxSpeed * 1.14, v = car.v;
  if (!running || v < 0.5) { gearbox.gear = v < 0.5 ? 0 : 1; }
  let g = gearbox.gear || 1;
  const hi = GEARS[g - 1] * top, lo = g > 1 ? GEARS[g - 2] * top : 0;
  if (v > hi * 0.98 && g < 6) g++;
  else if (g > 1 && v < lo * 0.86) g--;
  if (v >= 0.5 && g !== gearbox.gear) { const up = g > gearbox.gear; gearbox.gear = g; if (up && running) { sfx.shift(); const el = $('gear'); el.classList.remove('shift'); void el.offsetWidth; el.classList.add('shift'); } }
  const gHi = GEARS[g - 1] * top, gLo = g > 1 ? GEARS[g - 2] * top * 0.62 : 0;
  const target = v < 0.5 ? 900 : 1500 + clamp((v - gLo) / (gHi - gLo), 0, 1.05) * 6600 + (car.drift ? 600 : 0);
  gearbox.rpm = damp(gearbox.rpm, Math.min(target, 8300), 14, dt);
}

/* ---------- skid marks ---------- */
const SKID_N = 1400;
const skidMat = new THREE.MeshBasicMaterial({ color: '#0a0a0c', transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const skids = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.26, 0.9).rotateX(-Math.PI / 2), skidMat, SKID_N);
skids.count = 0; skids.frustumCulled = false; skids.renderOrder = 1; scene.add(skids);
let skidIdx = 0, skidAcc = 0, lastInp = {};
const skidM = new THREE.Matrix4(), skidQ = new THREE.Quaternion(), skidS = new THREE.Vector3(1, 1, 1), skidP = new THREE.Vector3();
function updateSkids(dt, inp) {
  const hard = car.drift || (inp.brake && car.v > 16) || (car.v > 10 && car.v < 22 && inp.throttle && raceTime < 1.2 && state === 'race');
  skidAcc += car.v * dt;
  if (!hard || skidAcc < 0.75) { if (!hard) skidAcc = 0; return; }
  skidAcc = 0;
  carMesh.userData.root.getWorldQuaternion(skidQ);
  const P = carMesh.userData.wheels;
  for (let i = 2; i < 4; i++) {
    P[i].getWorldPosition(skidP); skidP.y -= carMesh.userData.wheelR - 0.04;
    skidM.compose(skidP, skidQ, skidS); skids.setMatrixAt(skidIdx, skidM);
    skidIdx = (skidIdx + 1) % SKID_N; skids.count = Math.min(SKID_N, skids.count + 1);
  }
  skids.instanceMatrix.needsUpdate = true;
}

/* ---------- HUD ---------- */
let toastTimer;
function toast(text, color = '#fff') {
  const t = $('toast'); t.textContent = text; t.style.color = color;
  t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1300);
}
// HUD clock: MM:SS:mmm
const hudTime = (t) => { if (t == null || !isFinite(t)) return '--:--:---'; const ms = Math.floor(t * 1000); return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}:${String(ms % 1000).padStart(3, '0')}`; };
const MPH = 0.621, GAUGE_MAX_MPH = 200;
const gaugeSegs = [...document.querySelectorAll('#gsegs i')];
let litSegs = -1;
function updateBestLabel() { const r = store.get(worldId); $('bestlap').textContent = hudTime(r.bestLap); }
let hudSpeed = -1;
function updateHud() {
  const tp = Math.round(car.tire * 100);
  $('tirepct').textContent = tp + '%';
  const tb = $('tirebar'); tb.style.width = tp + '%';
  tb.style.background = car.tire > 0.6 ? '#3dff9a' : car.tire > 0.3 ? '#ffd23f' : '#ff5a6e';
  $('tires').classList.toggle('low', car.tire < 0.3);
  const pitEl = $('pitmsg');
  pitEl.classList.toggle('hidden', !car.pit);
  if (car.pit) pitEl.textContent = car.pit.phase === 'change' ? `CHANGING TIRES… ${Math.round(car.tire * 100)}%` : 'PIT STOP';
  const lap = clamp(Math.floor(car.d / track.length) + 1, 1, raceLaps());
  $('lap').textContent = lap;
  $('lapn').textContent = mode === 'elim' ? '' : '/' + CONFIG.laps;
  if (mode === 'elim') {
    const al = alive(), last = al.length > 1 && [...al].sort((a, b) => b.d - a.d).slice(-2);
    const danger = state === 'race' && last && last.includes(car) && elimTimer < 6;
    const el = $('elim');
    el.querySelector('b').textContent = al.length > 1 ? Math.max(0, elimTimer).toFixed(1) + 's' : '—';
    el.querySelector('i').textContent = `${al.length} LEFT`;
    el.classList.toggle('danger', !!danger);
  }
  $('time').textContent = hudTime(playerTotal ?? raceTime);
  $('laptime').textContent = hudTime(playerTotal != null ? lapTimes[lapTimes.length - 1] : raceTime - lapStart);
  const gtxt = gearbox.gear ? String(gearbox.gear) : 'N';
  if ($('gear').textContent !== gtxt) $('gear').textContent = gtxt;
  const sp = Math.round(car.speedKmh * MPH); // the one speed readout, in MPH
  if (sp !== hudSpeed) {
    hudSpeed = sp; $('speed').textContent = sp;
    const lit = Math.round(clamp(sp / GAUGE_MAX_MPH, 0, 1) * gaugeSegs.length);
    if (lit !== litSegs) { litSegs = lit; gaugeSegs.forEach((el, i) => el.classList.toggle('on', i < lit)); }
  }
  $('gauge').classList.toggle('redline', gearbox.rpm > 7700);
  const db = $('driftbar'), wrap = db.parentElement;
  wrap.classList.toggle('on', car.drift);
  if (car.drift) { const c = BOOST_COLORS[car.driftTier]; db.style.width = `${clamp(car.charge / 2.4, 0, 1) * 100}%`; db.style.background = c; db.style.color = c; }
  const nb = $('nitrobar'); nb.style.width = `${Math.round(car.nitro * 100)}%`;
  $('nitrow').classList.toggle('on', car.nitroOn); $('nitrow').classList.toggle('ready', car.nitro > 0.25 && !car.nitroOn);
  const sl = $('speedlines'); sl.style.opacity = clamp((car.v - 45) / 30, 0, 1) * 0.8 + (car.boost > 0 || car.nitroOn ? 0.35 : 0);
}

/* ---------- account ---------- */
const playerName = () => (account.nick || 'YOU').toUpperCase().slice(0, 12);
const syncProfile = () => saveProfile(store, WORLD_ORDER);
function renderWho() {
  $('whoName').textContent = account.nick || 'Guest';
  const saved = account.mode === 'cloud' || account.mode === 'email';
  const m = $('whoMode'); m.textContent = saved ? 'SAVED ☁' : 'GUEST'; m.className = saved ? 'cloud' : '';
}
function afterSignIn() {
  carChoice = CARS.find((c) => c.id === localStorage.getItem('shahim.car')) || carChoice;
  buildPlayerMesh(); buildMenu(); renderWho();
}
$('nickIn').value = account.nick;
let emailStep = 'email';
if (emailEnabled) {
  show('emailBox', true);
  $('signNote').textContent = 'We email you a sign-in code. Your cars, garage and best times are saved to your account on any device.';
  $('signInBtn').textContent = 'SEND CODE';
}
$('signInBtn').onclick = async () => {
  const btn = $('signInBtn'), note = $('signNote');
  const typed = $('nickIn').value.trim(); if (typed) account.nick = typed;
  note.classList.remove('err');
  const label = btn.textContent; btn.disabled = true;
  try {
    if (emailEnabled) {
      const email = $('emailIn').value.trim();
      if (emailStep === 'email') {
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
        btn.textContent = 'SENDING…';
        await sendEmailCode(email);
        emailStep = 'code'; show('codeRow', true); $('codeIn').focus();
        note.textContent = `Code sent to ${email}. Enter it below, or tap the link in the email.`;
        btn.textContent = 'VERIFY'; return;
      }
      btn.textContent = 'CHECKING…';
      await verifyEmailCode(email, $('codeIn').value.trim(), store, WORLD_ORDER);
    } else {
      btn.textContent = 'SIGNING IN…';
      await signIn(store, WORLD_ORDER);
    }
    if (typed) { account.nick = typed.slice(0, 14); localStorage.setItem('shahim.nick', account.nick); syncProfile(); }
    afterSignIn(); setState('splash');
    btn.textContent = emailEnabled ? 'SEND CODE' : 'SIGN IN'; emailStep = 'email'; show('codeRow', false);
  } catch (e) {
    btn.textContent = label;
    note.textContent = emailEnabled ? (e?.message || 'Something went wrong. Try again.') : 'Sign-in is only available when the game is opened inside Claude while signed in. You can play as a guest.';
    note.classList.add('err');
  } finally { btn.disabled = false; }
};
$('guestBtn').onclick = () => { playGuest($('nickIn').value.trim()); renderWho(); setState('splash'); };
$('switchBtn').onclick = () => { signOut(); $('nickIn').value = account.nick; setState('login'); };
renderWho();

/* ---------- garage ---------- */
function buildGarage() {
  const cu = loadCustom(carChoice);
  const row = (label, key, opts) => `<div class="grow"><span>${label}</span><div>${opts.map(([name, val, sw]) =>
    `<button class="gopt${cu[key] === val ? ' sel' : ''}${sw ? ' sw' : ''}" data-k="${key}" data-v="${val}" title="${name}" style="--s:${sw || 'transparent'}">${sw ? '' : name}</button>`).join('')}</div></div>`;
  const pv = $('menu').classList.contains('preview');
  $('garage').innerHTML = `<div class="gtitle">GARAGE · ${carChoice.name}<button class="gview" id="gview">${pv ? 'DONE ✓' : 'VIEW CAR 👁'}</button></div>`
    + row('PAINT', 'paint', PAINTS.map((c) => [c, c, c]))
    + row('STRIPES', 'accent', ACCENTS.map((c) => [c, c, c]))
    + row('RIMS', 'rim', RIMS.map(([n, c]) => [n, c, c]))
    + row('WING', 'wing', WINGS.map(([n, v]) => [n, v]));
  $('garage').querySelectorAll('.gopt').forEach((b) => (b.onclick = () => {
    const c = loadCustom(carChoice); c[b.dataset.k] = b.dataset.v; saveCustom(carChoice, c); syncProfile();
    buildPlayerMesh(); buildMenu(); sfx.tone?.(700, 0.06, 'triangle', 0.15);
  }));
  $('gview').onclick = () => { $('menu').classList.toggle('preview'); buildGarage(); };
}

/* ---------- menu ---------- */
function buildMenu() {
  $('brandTitle').textContent = CONFIG.title;
  document.title = CONFIG.title;
  $('cars').innerHTML = CARS.map((c) => { const cu = loadCustom(c); return `<button class="ccard${c.id === carChoice.id ? ' sel' : ''}" data-car="${c.id}" style="--c:${cu.paint};--a:${cu.accent}">
    <span class="swatch"></span><h4>${c.name}</h4><p>${c.desc}</p>
    ${carBars(c).map(([k, v]) => `<div class="stat"><span>${k}</span><i><b style="width:${Math.round(v * 100)}%"></b></i></div>`).join('')}
  </button>`; }).join('');
  $('cars').querySelectorAll('.ccard').forEach((b) => (b.onclick = () => selectCar(b.dataset.car)));
  buildGarage();
  const selCard = $('cars').querySelector('.ccard.sel'), cw = $('cars');
  if (!cw.dataset.wired) {
    cw.dataset.wired = '1';
    cw.addEventListener('wheel', (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { cw.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    $('carsL').onclick = () => cw.scrollBy({ left: -420, behavior: 'smooth' });
    $('carsR').onclick = () => cw.scrollBy({ left: 420, behavior: 'smooth' });
  }
  if (selCard && cw.scrollWidth > cw.clientWidth) cw.scrollLeft = selCard.offsetLeft - cw.offsetLeft - 8;
  document.querySelectorAll('.mode').forEach((b) => { b.classList.toggle('sel', b.dataset.mode === mode); b.onclick = () => setMode(b.dataset.mode); });
  $('startBtn').textContent = mode === 'elim' ? 'START ELIMINATION' : 'START RACE';
  show('modeOnline', netAvailable());
  renderOnline();
  const wrap = $('worlds'); wrap.innerHTML = '';
  WORLD_ORDER.forEach((id) => {
    const w = WORLDS[id], r = store.get(id);
    const b = document.createElement('button');
    b.className = 'wcard' + (id === worldId ? ' sel' : '');
    b.style.background = w.card;
    b.innerHTML = `<h3>${w.name}</h3><p>${w.tagline}</p><div class="best">BEST ${formatTime(r.bestTotal)}</div>`;
    b.onclick = () => { if (online() && net && !net.isHost) return; if (id === worldId) return startRace(); selectWorld(id); };
    wrap.appendChild(b);
  });
}
async function selectWorld(id) {
  showLoading(`Loading ${WORLDS[id].name}…`);
  await new Promise((r) => setTimeout(r, 30));
  loadWorld(id);
  buildMenu();
  hideLoading();
  if (net) net.update({ world: id });
}
function showLoading(t) { $('loadingText').textContent = t; const l = $('loading'); l.classList.remove('hidden', 'fade'); }
function hideLoading() { const l = $('loading'); l.classList.add('fade'); setTimeout(() => l.classList.add('hidden'), 400); }

function show(id, on) { $(id).classList.toggle('hidden', !on); }
function setState(s) {
  state = s;
  show('menu', s === 'menu');
  show('splash', s === 'splash');
  if (s === 'splash') buildSplash();
  show('login', s === 'login');
  show('hud', ['countdown', 'race', 'finished', 'paused'].includes(s));
  show('touch', touch && ['countdown', 'race'].includes(s));
  show('pause', s === 'paused');
  show('results', s === 'finished-results');
  if (s === 'finished-results') show('hud', true);
  resize();
}

function startRace() {
  if (online()) return hostStart();
  $('menu').classList.remove('preview');
  sfx.init();
  resetRace();
  countdown = 3.6; lastCount = -1;
  setState('countdown');
}

function finishRace() {
  const total = raceTime;
  finishOrder.push({ name: playerName(), time: total, player: true }); playerTotal = total;
  playerPlace = online() ? 1 + [...remotes.values()].filter((r) => r.obj.fin != null && r.obj.fin <= total).length : finishOrder.length;
  const rec = store.get(worldId);
  const bestLap = Math.min(...lapTimes);
  const newTotal = !(rec.bestTotal <= total);
  const newLap = !(rec.bestLap <= bestLap);
  if (newTotal) { rec.bestTotal = total; rec.ghost = recorder.frames; }
  if (newLap) rec.bestLap = bestLap;
  store.set(worldId, rec);
  syncProfile();
  $('resWorld').textContent = world.name.toUpperCase();
  $('resTotal').textContent = formatTime(total);
  $('resLaps').innerHTML = lapTimes.map((t, i) => `<span class="${t === bestLap ? 'best' : ''}">L${i + 1} ${formatTime(t)}</span>`).join('');
  $('resBest').textContent = newTotal ? 'Your ghost will race you next time.' : `Record: ${formatTime(rec.bestTotal)}  (+${(total - rec.bestTotal).toFixed(3)}s)`;
  show('recordBadge', newTotal);
  const pl = $('resPlace');
  pl.textContent = ordinal(playerPlace) + ' PLACE';
  pl.className = 'place p' + Math.min(playerPlace, 4);
  renderStandings();
  setTimeout(() => setState('finished-results'), 1600);
  setState('finished');
  sfx.tone(660, 0.2, 'triangle', 0.3); setTimeout(() => sfx.tone(880, 0.35, 'triangle', 0.3), 180);
  toast(playerPlace <= 3 ? `${ordinal(playerPlace)} PLACE!` : 'FINISH', ['#ffd23f', '#e6e9f0', '#ff9a52'][playerPlace - 1] || '#fff');
}

/* ---------- elimination ---------- */
function updateElimination(dt) {
  if (state !== 'race') return;
  elimTimer -= dt;
  if (elimTimer > 3 && elimTimer - dt <= 3) {}
  if (elimTimer <= 3 && Math.ceil(elimTimer) !== Math.ceil(elimTimer + dt) && elimTimer > 0) sfx.tone(600, 0.08, 'square', 0.12);
  if (elimTimer > 0) return;
  elimTimer = ELIM_EVERY;
  const al = alive().sort((a, b) => b.d - a.d);
  if (al.length <= 1) return;
  const last = al[al.length - 1];
  last.out = true; last.outPlace = al.length;
  elimOut.unshift({ name: last.isPlayer ? playerName() : last.name, player: !!last.isPlayer, status: 'OUT', place: al.length });
  if (last.isPlayer) return endElimination(al.length, false);
  const i = rivals.indexOf(last);
  burst(rivalMeshes[i], '#ff3b4e', 40);
  toast(`${last.name} OUT!`, '#ff5a6e'); sfx.thud();
  if (al.length - 1 === 1) endElimination(1, true);
}
function endElimination(place, won) {
  playerPlace = place; playerTotal = raceTime;
  $('resWorld').textContent = world.name.toUpperCase() + ' · ELIMINATION';
  $('resTotal').textContent = won ? 'WINNER!' : 'ELIMINATED';
  $('resLaps').innerHTML = '';
  $('resBest').textContent = won ? `You beat all ${rivals.length} drivers in ${formatTime(raceTime)}.` : `You outlasted ${rivals.length + 1 - place} of ${rivals.length} drivers.`;
  show('recordBadge', false);
  const pl = $('resPlace'); pl.textContent = ordinal(place) + ' PLACE'; pl.className = 'place p' + Math.min(place, 4);
  renderStandings();
  setTimeout(() => setState('finished-results'), 1800);
  setState('finished');
  toast(won ? 'YOU WIN!' : 'YOU ARE OUT!', won ? '#ffd23f' : '#ff5a6e');
  if (won) { sfx.tone(660, 0.2, 'triangle', 0.3); setTimeout(() => sfx.tone(990, 0.4, 'triangle', 0.3), 180); } else sfx.tone(300, 0.4, 'sawtooth', 0.2, 0.5);
}

/* ---------- pit stop ---------- */
let pitHintLap = -1;
const PIT_TIME = 2.0;
function updatePit(dt, c = car) {
  const me = c === car;
  const L = track.length, pz = track.pitZone;
  const lap = Math.floor(c.d / L), dm = ((c.d % L) + L) % L;
  if (!c.pit) {
    if (lap >= raceLaps()) return;
    if (me && c.tire < 0.55 && dm > pz.from - 450 && dm < pz.from && pitHintLap !== lap) { pitHintLap = lap; toast('PIT LANE AHEAD ➜', '#ffd23f'); }
    const inZone = dm > pz.from && dm < pz.to && c.x > pz.inner - 0.6;
    if (inZone && c.tire < 0.92 && c.lastPitLap !== lap) {
      if (c.v < 30.5) { c.pit = { phase: 'stop', t: 0 }; c.noContact = true; c.endDrift(false); if (me) { toast('PIT STOP', '#ffd23f'); sfx.tone(520, 0.12, 'square', 0.2); } }
      else if (me && !c.pitWarned) { c.pitWarned = true; toast('TOO FAST FOR PIT!', '#ff5a6e'); }
    } else c.pitWarned = false;
    return;
  }
  const p = c.pit;
  c.v = damp(c.v, 0, 3.2, dt);
  c.x = damp(c.x, pz.stopX, 3, dt);
  if (p.phase === 'stop' && c.v < 1) { p.phase = 'change'; p.t = 0; }
  if (p.phase === 'change') {
    c.v = 0;
    const prev = p.t; p.t += dt;
    if (me && Math.floor(prev * 6) !== Math.floor(p.t * 6)) sfx.tone(1400 + Math.random() * 300, 0.05, 'square', 0.12); // air guns
    c.tire = Math.min(1, c.tire + dt / PIT_TIME);
    if (p.t >= PIT_TIME) {
      c.tire = 1; c.pit = null; c.noContact = false; c.lastPitLap = lap;
      c.boost = 0.8; c.boostTier = 1;
      if (me) { toast('NEW TIRES!', '#3dff9a'); sfx.whoosh(0.35); }
    }
  }
}

/* ---------- rivals ---------- */
const ordinal = (n) => n + (['TH', 'ST', 'ND', 'RD'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'TH');
function updateRivals(dt, on) {
  const total = track.length * raceLaps();
  const all = alive();
  const leaderD = Math.max(...all.map((c) => c.d));
  for (const r of rivals) {
    if (r.out) continue;
    const done = r.finishTime != null;
    let inp = done ? { steer: 0, throttle: false, brake: r.v > 25, drift: false } : r.think(dt, leaderD, car.d, all);
    if (r.pit) inp = { steer: 0, throttle: false, brake: false, drift: false };
    r.update(dt, inp, on && !r.pit);
    if (!done) updatePit(dt, r);
    if (!done && r.d >= total) { r.finishTime = raceTime; finishOrder.push({ name: r.name, time: raceTime }); if (state === 'finished-results') renderStandings(); }
  }
  contactCd -= dt;
  resolveContacts(all, () => { if (contactCd <= 0) { contactCd = 0.4; shake = 0.35; sfx.thud(); } });
}
function standings() {
  if (online()) {
    const rows = [{ name: playerName(), player: true, d: car.d, fin: playerTotal }];
    for (const r of remotes.values()) rows.push({ name: r.name, d: r.obj.d, fin: r.obj.fin ?? null, left: r.left });
    rows.sort((a, b) => (a.fin != null && b.fin != null ? a.fin - b.fin : a.fin != null ? -1 : b.fin != null ? 1 : b.d - a.d));
    return rows.map((r) => ({ name: r.name, player: r.player, time: r.fin, status: r.fin == null && r.left ? 'LEFT' : null }));
  }
  if (mode === 'elim') {
    const al = alive().sort((a, b) => b.d - a.d).map((c) => ({ name: c.isPlayer ? playerName() : c.name, player: !!c.isPlayer, status: alive().length === 1 ? 'WINNER' : 'racing…' }));
    return [...al, ...elimOut];
  }
  const total = track.length * CONFIG.laps;
  const racing = [car, ...rivals].filter((c) => (c.isPlayer ? !finishOrder.some((f) => f.player) : c.finishTime == null));
  racing.sort((a, b) => b.d - a.d);
  return [...finishOrder, ...racing.map((c) => ({ name: c.isPlayer ? playerName() : c.name, player: !!c.isPlayer, est: raceTime + Math.max(0, total - c.d) / Math.max(c.v, 30) }))];
}
function renderStandings() {
  $('resStand').innerHTML = standings().map((s, i) => `<div class="srow${s.player ? ' me' : ''}"><b>${i + 1}</b><span>${s.name}</span><em class="mono">${s.status || (s.time != null ? formatTime(s.time) : 'racing…')}</em></div>`).join('');
}
let lbAcc = 0;
function updatePositions(dt) {
  const st = standings();
  const pos = st.findIndex((s) => s.player) + 1;
  const n = mode === 'elim' ? alive().length : st.length;
  $('pos').textContent = pos; $('posn').textContent = n;
  lbAcc += dt; if (lbAcc < 0.25) return; lbAcc = 0;
  let rows = st.slice(0, n).map((s, i) => ({ ...s, i }));
  if (rows.length > 10) {
    const keep = new Set([0, 1, 2, 3, n - 3, n - 2, n - 1, pos - 2, pos - 1, pos]);
    rows = rows.filter((r) => keep.has(r.i));
  }
  let prev = -1, html = '';
  for (const r of rows) {
    if (r.i > prev + 1) html += '<div class="gap">···</div>';
    const risk = mode === 'elim' && n > 1 && r.i === n - 1;
    html += `<div class="${r.player ? 'me' : ''}${risk ? ' risk' : ''}"><b>${r.i + 1}</b>${r.name}</div>`;
    prev = r.i;
  }
  $('board').innerHTML = html;
}

/* ---------- online races ---------- */
function nameTag(text, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(8,8,14,0.7)'; g.beginPath(); g.roundRect(8, 10, 240, 44, 22); g.fill();
  g.fillStyle = color; g.fillRect(24, 26, 12, 12);
  g.fillStyle = '#fff'; g.font = 'italic 900 26px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText(text.slice(0, 12), 46, 33);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
  sp.scale.set(3.2, 0.8, 1); sp.position.y = 2.4; sp.renderOrder = 10;
  return sp;
}
function clearRemotes() {
  for (const r of remotes.values()) { scene.remove(r.mesh); r.tag.material.map.dispose(); }
  remotes.clear();
}
function myLook() {
  const cu = loadCustom(carChoice);
  return { name: playerName(), model: carChoice.model, body: cu.paint, accent: cu.accent, rim: cu.rim, wing: cu.wing, world: worldId };
}
async function openRoom(code) {
  const st = $('onStatus'); st.textContent = 'Connecting…';
  try {
    const room = await new NetRoom(code, myLook()).open();
    if (net) net.close();
    net = room;
    net.on('peers', () => { followHost(); renderOnline(); });
    net.on('go', (m) => { if (m.peer.id === net.host.id && (state === 'menu' || state === 'finished-results')) startOnline(m.world, m.grid); });
    localStorage.setItem('shahim.room', code);
    renderOnline();
  } catch (e) { st.textContent = 'Could not connect. Check your internet and try again.'; }
}
function createRoom() { return openRoom(randomCode()); }
function joinRoom(code) {
  code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (code.length < 4) { $('onStatus').textContent = 'Enter the 4-letter room code.'; return; }
  return openRoom(code);
}
function leaveRoom() {
  net?.close(); net = null; netGrid = null; clearRemotes();
  localStorage.removeItem('shahim.room');
  renderOnline();
}
// guests follow the track the host has picked
function followHost() {
  if (!net || net.isHost || state !== 'menu') return;
  const w = net.host.world;
  if (w && WORLDS[w] && w !== worldId) selectWorld(w);
}
function renderOnline() {
  const on = online();
  $('online').classList.toggle('hidden', !on);
  if (!on) { $('startBtn').disabled = false; return; }
  $('onJoin').classList.toggle('hidden', !!net);
  $('onRoom').classList.toggle('hidden', !net);
  const sb = $('startBtn');
  if (!net) { sb.textContent = 'CREATE OR JOIN A ROOM'; sb.disabled = true; return; }
  $('onCode').textContent = net.code;
  const list = net.list();
  $('onPlayers').innerHTML = list.map((p, i) => `<div class="${p.id === net.me.id ? 'me' : ''}"><i style="background:${/^#[0-9a-f]{6}$/i.test(p.body) ? p.body : '#888'}"></i><span></span>${i === 0 ? '<em>HOST</em>' : ''}</div>`).join('');
  $('onPlayers').querySelectorAll('span').forEach((el, i) => (el.textContent = String(list[i].name || 'Driver').slice(0, 14)));
  sb.disabled = !net.isHost;
  sb.textContent = net.isHost ? `START ONLINE RACE · ${list.length} ${list.length === 1 ? 'PLAYER' : 'PLAYERS'}` : 'WAITING FOR THE HOST…';
  $('onStatus').textContent = list.length === 1 ? 'Send the room code to your friends so they can join.' : net.isHost ? 'Pick a track, then start.' : 'The host picks the track and starts the race.';
}
function hostStart() {
  if (!net || !net.isHost) return;
  const grid = net.list().map((p) => p.id);
  net.send({ t: 'go', world: worldId, grid });
  startOnline(worldId, grid);
}
function startOnline(w, grid) {
  if (w !== worldId && WORLDS[w]) loadWorld(w);
  netGrid = grid;
  clearRemotes();
  grid.forEach((id, i) => {
    if (id === net.me.id) return;
    const p = net.peers.get(id); if (!p) return;
    const mesh = buildCar({ model: p.model, body: p.body, accent: p.accent, rim: p.rim, wing: p.wing, lite: grid.length > 6 });
    const tag = nameTag(String(p.name || 'Driver'), /^#[0-9a-f]{6}$/i.test(p.body) ? p.body : '#888'); mesh.add(tag);
    scene.add(mesh);
    const g = gridSlot(i);
    const obj = { track, f: track.newFrame(), d: g.d, x: g.x, yaw: 0, steer: 0, v: 0, roll: 0, pitch: 0, hop: 0, boost: 0, boostTier: 1, drift: false, driftDir: 0, fin: null };
    p.buf = [];
    remotes.set(id, { name: String(p.name || 'Driver').slice(0, 14), mesh, tag, obj, peer: p, left: false });
  });
  $('menu').classList.remove('preview');
  sfx.init();
  resetRace();
  countdown = 3.6; lastCount = -1;
  setState('countdown');
}
const netState = () => ({ d: +car.d.toFixed(2), x: +car.x.toFixed(2), yaw: +car.yaw.toFixed(3), v: +car.v.toFixed(1), st: +car.steer.toFixed(2), dr: car.drift ? 1 : 0, bo: car.nitroOn ? 4 : car.boost > 0 ? car.boostTier || 1 : 0, lap: lapTimes.length, fin: playerTotal });
function updateRemotes(dt, t) {
  for (const [id, r] of remotes) {
    const p = net.peers.get(id);
    if (!p) { if (!r.left) { r.left = true; toast(`${r.name} LEFT`, '#9aa0ab'); } r.mesh.visible = false; continue; }
    const before = r.obj.fin;
    if (!sampleRemote(p, r.obj)) continue;
    if (before == null && r.obj.fin != null && state !== 'menu') { toast(`${r.name} FINISHED`, '#ffd23f'); if (state === 'finished-results') renderStandings(); }
    CarController.prototype.applyTo.call(r.obj, r.mesh, t, dt);
    r.mesh.visible = r.mesh.position.distanceTo(camera.position) > 4;
    // contact: only our own car is pushed; the other player handles theirs
    if (state === 'race' && !car.pit) {
      const dd = r.obj.d - car.d, dx = r.obj.x - car.x;
      if (Math.abs(dd) < 4.4 && Math.abs(dx) < 2.0) {
        if (Math.abs(dd) < 2.4) { const s = Math.sign(dx) || 1; car.x -= s * (2.0 - Math.abs(dx)); car.latV = -s * 3; }
        else if (dd > 0) { car.d = r.obj.d - 4.4; car.v = Math.min(car.v, r.obj.v * 0.97); }
        if (contactCd <= 0) { contactCd = 0.4; shake = 0.35; sfx.thud(); }
      }
    }
  }
}
$('onCreate').onclick = () => createRoom();
$('onJoinBtn').onclick = () => joinRoom($('onCodeIn').value);
$('onCodeIn').onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') joinRoom(e.target.value); };
$('onLeave').onclick = () => leaveRoom();
$('onCopy').onclick = () => { const u = new URL(location.href); u.searchParams.set('room', net?.code || ''); navigator.clipboard?.writeText(u.toString()).then(() => toast('INVITE LINK COPIED', '#3dff9a')).catch(() => {}); };

/* ---------- start screen ---------- */
function buildSplash() {
  const [block, ...rest] = CONFIG.title.split(' ');
  $('lkBlock').textContent = block;
  $('lkScript').textContent = rest.length ? rest.join(' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : 'Racing';
  const wrap = $('spWorlds'); wrap.innerHTML = '';
  WORLD_ORDER.forEach((id) => {
    const b = document.createElement('button');
    b.className = 'spw' + (id === worldId ? ' sel' : ''); b.style.background = WORLDS[id].card; b.textContent = WORLDS[id].name;
    b.onclick = () => { if (id !== worldId) selectWorld(id).then(() => buildSplash()); };
    wrap.appendChild(b);
  });
}
function splashStart() {
  if (online()) { buildMenu(); return setState('menu'); }
  startRace();
}
$('splashStart').onclick = splashStart;
$('spMore').onclick = () => { buildMenu(); setState('menu'); };
$('homeBtn').onclick = () => { if (net) leaveRoom(); setState('splash'); };
$('ytBtn').onclick = (e) => e.preventDefault();

/* ---------- camera ---------- */
const look = new THREE.Vector3();
let splashD = null; const splashF = { }, splashF2 = { }, splashSun = new THREE.Vector3();
// the stretch of road that runs most towards the sun, on the sea side of the loop
function pickSplashD() {
  const sd = new THREE.Vector3(world.sky.sunDir[0], 0, world.sky.sunDir[2]).normalize();
  let best = -1e9, bd = 0; const f = track.newFrame();
  for (let d = 0; d < track.length; d += 10) {
    track.frame(d, f);
    const pz = track.pitZone;
    if (pz && d > pz.from - 250 && d < pz.to + 150) continue; // keep the pit building out of shot
    const score = 0.6 * f.tan.dot(sd) + f.pos.clone().setY(0).normalize().dot(sd);
    if (score > best) { best = score; bd = d; }
  }
  splashD = bd - 60;
  Object.assign(splashF, track.newFrame()); Object.assign(splashF2, track.newFrame());
  // put the painted sky-sun just left of the start-screen view so the big soft sun sits on the horizon
  if (world.id === 'beach' && env?.sky) {
    const a0 = track.frame(splashD, track.newFrame()).pos, a1 = track.frame(splashD + 240, track.newFrame()).pos;
    const v = a1.sub(a0).setY(0).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.52);
    env.sky.material.uniforms.sunDir.value.set(v.x, 0.09, v.z).normalize();
  }
}
function updateCamera(dt, t) {
  const f = track.frame(car.d, track.newFrame());
  const pos = carMesh.position;
  if (state === 'splash' || (state === 'loading' && !camInit && splashD != null)) {
    // slow idle drift high above the road, looking down the track towards the sun
    const d = splashD + Math.sin(t * 0.05) * 40;
    const fc = track.frame(d, splashF), fa = track.frame(d + 240, splashF2);
    camera.up.set(0, 1, 0);
    camera.position.copy(fc.pos).addScaledVector(fc.side, Math.sin(t * 0.07) * 6).add(tmpV2.set(0, 24 + Math.sin(t * 0.11) * 2, 0));
    camera.lookAt(look.copy(fa.pos).add(tmpV2.set(0, 14, 0)));
    camera.fov = 58; camera.updateProjectionMatrix();
    return;
  }
  if (state === 'menu' || state === 'loading') {
    const a = t * 0.18;
    const off = new THREE.Vector3().addScaledVector(f.tan, Math.cos(a) * 11).addScaledVector(f.side, Math.sin(a) * 11).addScaledVector(f.up, 3.2);
    camera.position.copy(pos).add(off);
    camera.up.set(0, 1, 0);
    const pv = $('menu').classList.contains('preview');
    if (pv) camera.position.sub(pos).multiplyScalar(0.72).add(pos);
    camera.lookAt(look.copy(pos).addScaledVector(f.up, pv ? -0.6 : 1));
    camera.fov = 50; camera.updateProjectionMatrix();
    return;
  }
  const s01 = clamp(car.v / CONFIG.car.maxSpeed, 0, 1.3);
  const yawDir = f.tan.clone().applyAxisAngle(f.up, -car.yaw * 0.3);
  // high, pulled-back chase cam: small car in the lower third, lots of road and horizon ahead
  const back = 14 + s01 * 1.2, height = 5.8 + s01 * 0.3;
  const desired = tmpV.copy(yawDir).multiplyScalar(-back).addScaledVector(f.up, height);
  if (state === 'finished' || state === 'finished-results') desired.copy(f.side).multiplyScalar(8).addScaledVector(f.tan, 6).addScaledVector(f.up, 2.5);
  if (!camInit) { camOffset.copy(desired); camInit = true; }
  camOffset.x = damp(camOffset.x, desired.x, 6, dt); camOffset.y = damp(camOffset.y, desired.y, 6, dt); camOffset.z = damp(camOffset.z, desired.z, 6, dt);
  camera.position.copy(pos).add(camOffset);
  // keep camera above the road surface
  if (shake > 0) { camera.position.x += (Math.random() - 0.5) * shake * 0.6; camera.position.y += (Math.random() - 0.5) * shake * 0.6; shake = Math.max(0, shake - dt * 3); }
  camera.up.copy(f.up);
  camera.lookAt(look.copy(pos).addScaledVector(f.tan, 18).addScaledVector(f.up, 2.2));
  const fov = 56 + s01 * 5 + (car.boost > 0 || car.nitroOn ? 3 : 0);
  camera.fov = damp(camera.fov, fov, 4, dt); camera.updateProjectionMatrix();
}

/* ---------- main loop ---------- */
const clock = new THREE.Clock();
let fpsAcc = 0, fpsFrames = 0, fpsChecks = 0;
function frame() {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  const t = clock.elapsedTime;
  timeUniform.value = t;
  if (state !== 'paused') step(dt, t);
  composer.render();
  // adaptive resolution
  fpsAcc += dt; fpsFrames++;
  if (fpsAcc > 2) {
    const fps = fpsFrames / fpsAcc; fpsAcc = 0; fpsFrames = 0;
    if (fps < 40 && renderer.getPixelRatio() > 0.75 && fpsChecks < 6) { renderer.setPixelRatio(Math.max(0.75, renderer.getPixelRatio() - 0.25)); resize(); fpsChecks++; }
  }
  requestAnimationFrame(frame);
}

function step(dt, t) {
  let inp = input.read();
  if (window.__autopilot && car) { // test-only bot: hold a line, full gas
    const lf = track.frame(car.d + 20, track.newFrame());
    let xt = clamp(lf.curv * 160, -1, 1) * 3.5, throttle = true, brake = false;
    const dm = ((car.d % track.length) + track.length) % track.length, pz = track.pitZone;
    if (car.tire < (window.__pitAt ?? 0.5) && dm > pz.from - 200 && dm < pz.to) { xt = pz.stopX; throttle = car.v < 24; brake = car.v > 28; }
    inp = { steer: clamp(((xt - car.x) * 1.6 - car.push - car.latV * 0.2) / CONFIG.car.steerSpeed, -1, 1), throttle, brake, drift: false, nitro: inp.nitro };
  }
  if (netPaused) inp = { steer: 0, throttle: false, brake: false, drift: false };
  if (state === 'countdown') {
    countdown -= dt;
    const n = Math.ceil(countdown - 0.6);
    if (n !== lastCount && n >= 0) {
      lastCount = n;
      const el = $('countdown'); el.textContent = n > 0 ? n : 'GO!'; el.style.color = n > 0 ? '#fff' : '#3dff9a';
      el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
      sfx.tone(n > 0 ? 440 : 880, n > 0 ? 0.18 : 0.4, 'square', 0.2);
      if (n === 0) { setState('race'); rivals.forEach((r) => r.start()); }
    }
    car.update(dt, inp, false);
    rivals.forEach((r) => r.update(dt, inp, false));
  } else if (state === 'race') {
    raceTime += dt;
    if (car.pit) inp = { steer: 0, throttle: false, brake: false, drift: false };
    car.update(dt, inp, !car.pit);
    updatePit(dt);
    recorder.record(dt, car);
    updateRivals(dt, true);
    if (mode === 'elim') updateElimination(dt);
    const lapsDone = Math.floor(car.d / track.length);
    if (lapsDone > lapTimes.length && lapsDone >= 1) {
      const lt = raceTime - lapStart; lapTimes.push(lt); lapStart = raceTime;
      const rec = store.get(worldId);
      if (lapTimes.length >= raceLaps()) finishRace();
      else {
        toast(lapTimes.length === raceLaps() - 1 ? 'FINAL LAP' : `LAP ${lapTimes.length + 1}`);
        const sp = $('split');
        if (rec.bestLap) { const d = lt - rec.bestLap; sp.textContent = `${d <= 0 ? '−' : '+'}${Math.abs(d).toFixed(3)}`; sp.className = 'split mono ' + (d <= 0 ? 'good' : 'bad'); }
        sfx.tone(780, 0.15, 'triangle', 0.25);
      }
    }
  } else if (state === 'finished' || state === 'finished-results') {
    car.update(dt, { steer: 0, throttle: false, brake: car.v > 20, drift: false }, false);
    raceTime += dt;
    updateRivals(dt, true);
  } else {
    car.update(dt, { steer: 0, throttle: false, brake: false, drift: false }, false);
  }
  if (netPaused) inp = { steer: 0, throttle: false, brake: false, drift: false };
  car.applyTo(carMesh, t, dt);
  rivals.forEach((r, i) => { if (!r.out) r.applyTo(rivalMeshes[i], t, dt); });
  if (net) { net.tick(dt, netGrid && state !== 'menu' ? netState : null); updateRemotes(dt, t); }
  // ghost
  ghostMesh.visible = false;
  if (showGhost && ghostFrames && (state === 'race' || state === 'countdown')) {
    const g = ghostSample(ghostFrames, state === 'race' ? raceTime : 0);
    if (g && !g.done) {
      const gc = { track, f: track.newFrame(), d: g.d, x: g.x, yaw: g.yaw, steer: 0, v: 0, roll: 0, pitch: 0, hop: 0, boost: 0, drift: false };
      CarController.prototype.applyTo.call(gc, ghostMesh, t, 0);
      ghostMesh.visible = carMesh.position.distanceTo(ghostMesh.position) > 2.5;
    }
  }
  carEffects(dt);
  if (state !== 'menu') updateSkids(dt, inp); lastInp = inp;
  sparks.update(dt); puffs.update(dt);
  env.follow(carMesh.position);
  updateCamera(dt, t);
  // don't let a rival right behind us block the chase camera
  rivalMeshes.forEach((m, i) => (m.visible = !rivals[i]?.out && (state === 'menu' || m.position.distanceTo(camera.position) > 6.5)));
  env.update(dt, t, camera);
  if (track.padTex) track.padTex.offset.y = -t * 1.5;
  const running = ['countdown', 'race', 'finished', 'finished-results'].includes(state);
  updateGearbox(dt, running);
  sfx.engine(clamp((gearbox.rpm - 900) / 7400, 0, 1), running, car.drift, car.boost > 0 || car.nitroOn, lastInp.throttle ? 1 : 0.35);
  if (running) { updateHud(); updatePositions(dt); }
}

/* ---------- wiring ---------- */
function pauseToggle() {
  if (online() && netGrid && ['race', 'countdown', 'finished'].includes(state)) { netPaused = !netPaused; show('pause', netPaused); return; }
  if (state === 'race' || state === 'countdown') { prevState = state; setState('paused'); sfx.engine(0, false); }
  else if (state === 'paused') { setState(prevState); clock.getDelta(); }
}
let prevState = 'race';
input.onPause = pauseToggle;
input.bindTouch($('touch'));
$('pauseBtn').onclick = pauseToggle;
const renderSound = () => { $('soundBtn').textContent = sfx.muted ? '🔇' : '🔊'; $('soundBtn').classList.toggle('off', sfx.muted); };
$('soundBtn').onclick = () => { sfx.init(); sfx.setMuted(!sfx.muted); $('muteChk').checked = sfx.muted; renderSound(); };
const goMenu = () => { netGrid = null; netPaused = false; clearRemotes(); resetRace(); buildMenu(); setState('menu'); sfx.engine(0, false); };
$('exitBtn').onclick = goMenu;
$('resumeBtn').onclick = pauseToggle;
$('restartBtn').onclick = () => { if (online()) return pauseToggle(); startRace(); };
$('quitBtn').onclick = () => { netGrid = null; clearRemotes(); resetRace(); buildMenu(); setState('menu'); };
$('againBtn').onclick = () => { if (online()) { netGrid = null; clearRemotes(); resetRace(); buildMenu(); return setState('menu'); } startRace(); };
$('worldsBtn').onclick = () => { netGrid = null; clearRemotes(); resetRace(); buildMenu(); setState('menu'); };
$('startBtn').onclick = () => startRace();
const ag = $('autoGas');
ag.checked = localStorage.getItem('autogas') ? localStorage.getItem('autogas') === '1' : touch;
const applyAutoGas = () => { input.autoGas = ag.checked; document.body.classList.toggle('autogas', ag.checked); localStorage.setItem('autogas', ag.checked ? '1' : '0'); };
ag.onchange = applyAutoGas; applyAutoGas();
const mc = $('muteChk'); mc.checked = sfx.muted; mc.onchange = () => { sfx.setMuted(mc.checked); renderSound(); }; renderSound();
const gc = $('ghostChk'); gc.checked = localStorage.getItem('ghost') !== '0'; showGhost = gc.checked;
gc.onchange = () => { showGhost = gc.checked; localStorage.setItem('ghost', gc.checked ? '1' : '0'); };
if (touch) $('help').classList.add('hidden');
document.body.classList.toggle('touchui', touch);
addEventListener('keydown', (e) => {
  if (state === 'splash' && (e.code === 'Enter' || e.code === 'Space')) return splashStart();
  if (state === 'menu') {
    if (e.code === 'Enter' || e.code === 'Space') startRace();
    const i = WORLD_ORDER.indexOf(worldId);
    if (e.code === 'ArrowRight') selectWorld(WORLD_ORDER[(i + 1) % WORLD_ORDER.length]);
    if (e.code === 'ArrowLeft') selectWorld(WORLD_ORDER[(i + WORLD_ORDER.length - 1) % WORLD_ORDER.length]);
  } else if (state === 'finished-results' && e.code === 'Enter') startRace();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && !online() && (state === 'race' || state === 'countdown')) pauseToggle(); });
document.addEventListener('pointerdown', () => sfx.init(), { once: true });

loadWorld(worldId);
buildMenu();
setState(account.mode || params.has('guest') ? 'splash' : 'login');
if (account.mode === 'cloud') signIn(store, WORLD_ORDER).then(afterSignIn).catch(() => { account.mode = 'guest'; renderWho(); });
if (emailEnabled) emailSession(store, WORLD_ORDER).then((a) => { if (a) { afterSignIn(); if (state === 'login') setState('splash'); } }).catch(() => {});
hideLoading();
frame();
if (params.get('room') && netAvailable()) { if (!online()) setMode('online'); joinRoom(params.get('room')); }
window.__game = { get meshes() { return { car: carMesh, ghost: ghostMesh }; }, get rivals() { return rivals; }, selectCar, get pitZone() { return track.pitZone; }, get env() { return env; }, pause: pauseToggle, fastForward(sec, inp) { if (inp) Object.assign(input.touch, inp); for (let i = 0; i < sec * 60; i++) step(1 / 60, clock.elapsedTime); }, get standings() { return standings(); }, get state() { return state; }, get car() { return car; }, get track() { return track; }, renderer, scene, camera, startRace, selectWorld, input, get raceTime() { return raceTime; }, get lapTimes() { return lapTimes; }, setMode, get mode() { return mode; }, get alive() { return alive().length; }, get elimTimer() { return elimTimer; }, createRoom, joinRoom, get net() { return net; }, get remotes() { return remotes; }, get place() { return playerPlace; } };
