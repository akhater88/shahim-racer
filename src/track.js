import * as THREE from 'three';
import { canvasTexture, mulberry32, noise2, grainNormal } from './util.js';
import { CONFIG } from './config.js';

const UP = new THREE.Vector3(0, 1, 0);

export class Track {
  constructor(world) {
    const T = world.track;
    this.world = world;
    const S = CONFIG.trackScale;
    this.width = CONFIG.trackWidth;
    this.half = this.width / 2;
    const pts = [];
    const CP = 56;
    for (let i = 0; i < CP; i++) {
      const th = (i / CP) * Math.PI * 2;
      let r = 1;
      for (const [k, a, ph] of T.radial) r += a * Math.sin(k * th + ph);
      let y = T.base;
      for (const [k, h, ph] of T.height) y += h * 1.25 * Math.sin(k * th + ph);
      pts.push(new THREE.Vector3(Math.cos(th) * T.R * S * r, Math.max(0.6, y), Math.sin(th) * T.R * S * r));
    }
    // Clockwise when seen from above is fine either way; reverse for a left-handed feel
    pts.reverse();
    this.curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
    this.length = this.curve.getLength();
    const N = (this.N = Math.round(this.length / 1.25));
    this.pos = new Float32Array(N * 3);
    this.tan = new Float32Array(N * 3);
    this.side = new Float32Array(N * 3);
    this.up = new Float32Array(N * 3);
    this.curv = new Float32Array(N);
    const p = new THREE.Vector3(), t = new THREE.Vector3(), s = new THREE.Vector3(), u = new THREE.Vector3();
    const heads = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const f = i / N;
      this.curve.getPointAt(f, p);
      this.curve.getTangentAt(f, t).normalize();
      s.crossVectors(t, UP).normalize();
      u.crossVectors(s, t).normalize();
      p.toArray(this.pos, i * 3); t.toArray(this.tan, i * 3); s.toArray(this.side, i * 3); u.toArray(this.up, i * 3);
      heads[i] = Math.atan2(t.x, t.z);
    }
    // signed curvature: + means the track bends to the right (towards +side)
    const ds = this.length / N;
    for (let i = 0; i < N; i++) {
      let d = heads[(i + 1) % N] - heads[(i - 1 + N) % N];
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.curv[i] = -d / (2 * ds);
    }
    // smooth curvature
    const tmp = new Float32Array(N);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < N; i++) {
        let a = 0; for (let k = -4; k <= 4; k++) a += this.curv[(i + k + N) % N];
        tmp[i] = a / 9;
      }
      this.curv.set(tmp);
    }
    this.group = new THREE.Group();
    this.pads = [];
    this._buildRoad();
    this._buildGate();
    this._buildPads();
    this._buildBanners();
    this._buildPit();
  }

  // Interpolated frame at distance d along the track
  frame(d, out) {
    const L = this.length, N = this.N;
    d = ((d % L) + L) % L;
    const fi = (d / L) * N;
    const i0 = Math.floor(fi) % N, i1 = (i0 + 1) % N, a = fi - Math.floor(fi);
    const lerp3 = (arr, v) => v.set(
      arr[i0 * 3] + (arr[i1 * 3] - arr[i0 * 3]) * a,
      arr[i0 * 3 + 1] + (arr[i1 * 3 + 1] - arr[i0 * 3 + 1]) * a,
      arr[i0 * 3 + 2] + (arr[i1 * 3 + 2] - arr[i0 * 3 + 2]) * a);
    lerp3(this.pos, out.pos); lerp3(this.tan, out.tan).normalize(); lerp3(this.side, out.side).normalize(); lerp3(this.up, out.up).normalize();
    out.curv = this.curv[i0] + (this.curv[i1] - this.curv[i0]) * a;
    return out;
  }
  newFrame() { return { pos: new THREE.Vector3(), tan: new THREE.Vector3(), side: new THREE.Vector3(), up: new THREE.Vector3(), curv: 0 }; }

  // 2D distance from (x,z) to the track centre line (coarse)
  distTo(x, z) {
    let best = Infinity;
    for (let i = 0; i < this.N; i += 3) {
      const dx = this.pos[i * 3] - x, dz = this.pos[i * 3 + 2] - z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  _strip(offA, offB, hA, hB, vScale, { flipNormals = false } = {}) {
    // Builds a ribbon between lateral offsets offA..offB at heights hA..hB (relative to road)
    const N = this.N, pos = [], uv = [], idx = [];
    const ds = this.length / N;
    for (let i = 0; i <= N; i++) {
      const k = i % N;
      const px = this.pos[k * 3], py = this.pos[k * 3 + 1], pz = this.pos[k * 3 + 2];
      const sx = this.side[k * 3], sz = this.side[k * 3 + 2];
      pos.push(px + sx * offA, py + hA, pz + sz * offA, px + sx * offB, py + hB, pz + sz * offB);
      const v = (i * ds) / vScale;
      uv.push(0, v, 1, v);
      if (i < N) {
        const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
        if (flipNormals) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  _stripRange(offA, offB, hA, d0, d1, vScale) {
    const N = this.N, ds = this.length / N;
    const i0 = Math.floor(d0 / ds), i1 = Math.ceil(d1 / ds);
    const pos = [], uv = [], idx = [];
    for (let i = i0, n = 0; i <= i1; i++, n++) {
      const k = ((i % N) + N) % N;
      const px = this.pos[k * 3], py = this.pos[k * 3 + 1] + hA, pz = this.pos[k * 3 + 2];
      const sx = this.side[k * 3], sz = this.side[k * 3 + 2];
      pos.push(px + sx * offA, py, pz + sz * offA, px + sx * offB, py, pz + sz * offB);
      const v = ((i - i0) * ds) / vScale; uv.push(0, v, 1, v);
      if (i < i1) { const a = n * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }

  // Pit lane: painted box on the right edge before the finish line, plus a garage
  _buildPit() {
    const h = this.half, L = this.length;
    this.pitZone = { from: L - 300, to: L - 90, inner: h - 5.2, stopX: h - 2.6 };
    const pz = this.pitZone;
    const tex = canvasTexture(128, 512, (g, w, hh) => {
      g.clearRect(0, 0, w, hh);
      g.fillStyle = 'rgba(255,200,0,0.22)'; g.fillRect(0, 0, w, hh);
      g.strokeStyle = 'rgba(255,210,0,0.9)'; g.lineWidth = 6;
      for (let y = -w; y < hh + w; y += 48) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y + w * 0.6); g.stroke(); }
      g.fillStyle = '#ffd200'; g.fillRect(0, 0, 8, hh); g.fillRect(w - 8, 0, 8, hh);
      g.save(); g.translate(w / 2, hh / 2); g.rotate(Math.PI / 2);
      g.font = '900 86px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#fff'; g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 6; g.strokeText('PIT', 0, 0); g.fillText('PIT', 0, 0); g.restore();
    }, { repeat: [1, 1] });
    tex.wrapS = THREE.ClampToEdgeWrapping;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, color: new THREE.Color(0.85, 0.85, 0.85) });
    this.group.add(new THREE.Mesh(this._stripRange(pz.inner, h, 0.05, pz.from, pz.to, 26), mat));
    // garage beside the pit box
    const mid = (pz.from + pz.to) / 2;
    const grp = new THREE.Group();
    const wall = new THREE.MeshStandardMaterial({ color: '#c9ced8', roughness: 0.6 });
    const dark = new THREE.MeshStandardMaterial({ color: '#1b1d24', roughness: 0.6 });
    const red = new THREE.MeshStandardMaterial({ color: '#ff2f6d', roughness: 0.4 });
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; o.receiveShadow = true; grp.add(o); return o; };
    // local +x points back toward the track, so the building sits at negative x
    add(new THREE.BoxGeometry(14, 8, 90), wall, -7, 4, 0);
    for (let k = -3; k <= 3; k++) add(new THREE.BoxGeometry(0.4, 6, 10), dark, 0.05, 3, k * 12.5); // open bays
    add(new THREE.BoxGeometry(16, 0.6, 94), red, -6, 8.3, 0);                                   // roof canopy
    const signTex = canvasTexture(512, 128, (g, w, hh) => { g.fillStyle = '#ff2f6d'; g.fillRect(0, 0, w, hh); g.font = '900 84px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText('PIT STOP', w / 2, hh / 2 + 4); });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(26, 6.5), new THREE.MeshBasicMaterial({ map: signTex, toneMapped: false }));
    sign.position.set(0.4, 11.6, 0); sign.rotation.y = Math.PI / 2; grp.add(sign);
    add(new THREE.BoxGeometry(0.6, 7, 27), dark, -0.2, 11.6, 0);
    // tire stacks
    const tireGeo = new THREE.TorusGeometry(0.42, 0.2, 8, 16); tireGeo.rotateX(Math.PI / 2);
    const tireMat = new THREE.MeshStandardMaterial({ color: '#16161a', roughness: 0.8 });
    for (let k = -3; k <= 3; k++) for (let j = 0; j < 4; j++) add(tireGeo, tireMat, 1.2, 0.22 + j * 0.4, k * 12.5 + 4);
    this.group.add(this._place(grp, mid, h + 4.2, 0));
    // entry sign
    const eTex = canvasTexture(256, 128, (g, w, hh) => { g.fillStyle = '#ffd200'; g.fillRect(0, 0, w, hh); g.fillStyle = '#111'; g.font = '900 64px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('PIT ➜', w / 2, hh / 2 - 8); g.font = '700 22px system-ui'; g.fillText('SLOW < 110 KM/H', w / 2, hh - 18); });
    const eg = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(5, 2.5), new THREE.MeshBasicMaterial({ map: eTex, toneMapped: false })); board.position.y = 3.6; board.rotation.y = Math.PI - 0.5; eg.add(board);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 3.6), dark); post.position.y = 1.8; eg.add(post);
    this.group.add(this._place(eg, pz.from - 60, h + 3.5, 0));
  }

  _buildRoad() {
    const R = this.world.road, h = this.half;
    const neon = !!R.neon;
    const roadTex = canvasTexture(256, 512, (g, w, hh) => {
      g.fillStyle = R.base; g.fillRect(0, 0, w, hh);
      const r = mulberry32(3);
      for (let i = 0; i < 9000; i++) {
        const v = r() * 40 - 20;
        g.fillStyle = `rgba(${128 + v},${128 + v},${135 + v},${0.05 + r() * 0.07})`;
        g.fillRect(r() * w, r() * hh, 1 + r() * 2, 1 + r() * 2);
      }
      g.fillStyle = R.edge; g.globalAlpha = 0.9;
      g.fillRect(8, 0, 6, hh); g.fillRect(w - 14, 0, 6, hh);
      g.fillStyle = R.line;
      g.fillRect(w / 2 - 3, 0, 6, hh * 0.45);
      g.globalAlpha = 1;
    }, { repeat: [1, 1] });
    roadTex.wrapS = THREE.ClampToEdgeWrapping;
    const roadEm = neon ? canvasTexture(256, 512, (g, w, hh) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, w, hh); g.fillStyle = '#fff';
      g.fillRect(8, 0, 6, hh); g.fillRect(w - 14, 0, 6, hh); g.fillRect(w / 2 - 3, 0, 6, hh * 0.45);
    }, { repeat: [1, 1] }) : null;
    if (roadEm) roadEm.wrapS = THREE.ClampToEdgeWrapping;
    const roadMat = new THREE.MeshPhysicalMaterial({
      map: roadTex, roughness: R.wet ? 0.3 : neon ? 0.75 : 0.55, metalness: R.wet ? 0.25 : 0.0, clearcoat: neon ? 0 : 0.25, clearcoatRoughness: 0.45, specularIntensity: neon ? 0.35 : 1,
      emissive: neon ? new THREE.Color(R.edge) : new THREE.Color(0), emissiveMap: roadEm, emissiveIntensity: neon ? 1.6 : 0,
    });
    const gn = grainNormal(256, R.wet ? 1.2 : 2.4);
    gn.repeat.set(5, (roadTex.repeat?.y || 1) * 5);
    roadMat.normalMap = gn; roadMat.normalScale.setScalar(R.wet ? 0.3 : 0.2);
    this.roadMat = roadMat;
    const road = new THREE.Mesh(this._strip(-h, h, 0.02, 0.02, 24), roadMat);
    road.receiveShadow = true;
    this.group.add(road);

    const curbTex = canvasTexture(64, 128, (g, w, hh) => {
      g.fillStyle = R.curbA; g.fillRect(0, 0, w, hh / 2);
      g.fillStyle = R.curbB; g.fillRect(0, hh / 2, w, hh / 2);
    }, { repeat: [1, 1] });
    const curbEm = neon ? canvasTexture(64, 128, (g, w, hh) => { g.fillStyle = '#000'; g.fillRect(0, 0, w, hh); g.fillStyle = '#fff'; g.fillRect(0, 0, w, hh / 2); }, { repeat: [1, 1] }) : null;
    const curbMat = new THREE.MeshStandardMaterial({ map: curbTex, roughness: 0.6, emissive: neon ? R.curbA : '#000', emissiveMap: curbEm, emissiveIntensity: neon ? 0.9 : 0 });
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(this._strip(s * h, s * (h + 1.4), 0.05, 0.12, 5, { flipNormals: s < 0 }), curbMat);
      m.receiveShadow = true; this.group.add(m);
    }
    // Rails: glossy panel + glowing top strip
    const railMat = new THREE.MeshPhysicalMaterial({ color: R.rail, roughness: 0.3, metalness: 0.2, clearcoat: 1, side: THREE.DoubleSide, transparent: neon, opacity: neon ? 0.3 : 1, emissive: R.railGlow, emissiveIntensity: neon ? 0.08 : 0 });
    const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(R.railGlow).multiplyScalar(neon ? 1.8 : 1.0), side: THREE.DoubleSide, toneMapped: false });
    const rh = 1.0;
    for (const s of [-1, 1]) {
      const o = s * (h + 1.6);
      this.group.add(new THREE.Mesh(this._strip(o, o, 0.1, rh, 10), railMat));
      this.group.add(new THREE.Mesh(this._strip(o - s * 0.12, o + s * 0.12, rh + 0.02, rh + 0.02, 10), glowMat));
    }
    // Skirt down to ground so elevated sections look solid
    const skirtMat = new THREE.MeshStandardMaterial({ color: R.skirt, roughness: 0.9, side: THREE.DoubleSide });
    for (const s of [-1, 1]) {
      const g = this._strip(s * (h + 1.6), s * (h + 1.6), 0.1, 0, 10);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i += 2) p.setY(i + 1, -8);
      g.computeVertexNormals();
      this.group.add(new THREE.Mesh(g, skirtMat));
    }
    // Support pillars where the road is high
    const pil = [];
    const pg = new THREE.CylinderGeometry(0.9, 1.3, 1, 10);
    for (let i = 0; i < this.N; i += 28) {
      const y = this.pos[i * 3 + 1];
      if (y < 3.5) continue;
      pil.push([this.pos[i * 3], y, this.pos[i * 3 + 2]]);
    }
    if (pil.length) {
      const im = new THREE.InstancedMesh(pg, new THREE.MeshStandardMaterial({ color: R.skirt, roughness: 0.8 }), pil.length);
      const m = new THREE.Matrix4();
      pil.forEach(([x, y, z], i) => { m.makeScale(1, y + 8, 1).setPosition(x, (y - 8) / 2, z); im.setMatrixAt(i, m); });
      im.castShadow = true;
      this.group.add(im);
    }
  }

  _place(obj, d, lateral, lift = 0, yaw = 0) {
    const f = this.frame(d, this.newFrame());
    obj.position.copy(f.pos).addScaledVector(f.side, lateral).addScaledVector(f.up, lift);
    const m = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(f.up, f.tan), f.up, f.tan);
    obj.quaternion.setFromRotationMatrix(m);
    obj.rotateY(yaw);
    return obj;
  }

  _buildGate() {
    const R = this.world.road, h = this.half;
    const checker = canvasTexture(256, 32, (g, w, hh) => {
      const n = 32;
      for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) {
        g.fillStyle = (i + j) % 2 ? '#111' : '#fff';
        g.fillRect((i * w) / n, (j * hh) / 4, w / n, hh / 4);
      }
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(this.width, 2.2), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.5 }));
    line.rotation.x = -Math.PI / 2;
    const lg = new THREE.Group(); lg.add(line);
    this.group.add(this._place(lg, 0, 0, 0.04));

    const gate = new THREE.Group();
    const pillarMat = new THREE.MeshPhysicalMaterial({ color: '#16161c', metalness: 0.6, roughness: 0.25, clearcoat: 1 });
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(1.2, 9, 1.2), pillarMat);
      p.position.set(s * (h + 2.6), 4.5, 0); p.castShadow = true; gate.add(p);
      const glow = new THREE.Mesh(new THREE.BoxGeometry(0.25, 8.6, 1.25), new THREE.MeshBasicMaterial({ color: new THREE.Color(R.railGlow).multiplyScalar(1.25), toneMapped: false }));
      glow.position.set(s * (h + 2.6) - s * 0.5, 4.5, 0); gate.add(glow);
    }
    const bannerTex = canvasTexture(1024, 160, (g, w, hh) => {
      const gr = g.createLinearGradient(0, 0, w, 0);
      gr.addColorStop(0, '#0d0d14'); gr.addColorStop(0.5, '#1c1c2a'); gr.addColorStop(1, '#0d0d14');
      g.fillStyle = gr; g.fillRect(0, 0, w, hh);
      for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? '#fff' : '#111'; g.fillRect(i * 20, 0, 20, 20); g.fillRect(w - 320 + i * 20, hh - 20, 20, 20); }
      g.font = '900 96px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = R.railGlow; g.shadowColor = R.railGlow; g.shadowBlur = 24;
      g.fillText(CONFIG.brand, w / 2, hh / 2 + 6);
    });
    const banner = new THREE.Mesh(new THREE.BoxGeometry(this.width + 6.4, 2.6, 0.6), [pillarMat, pillarMat, pillarMat, pillarMat,
      new THREE.MeshBasicMaterial({ map: bannerTex, toneMapped: false }), new THREE.MeshBasicMaterial({ map: bannerTex, toneMapped: false })]);
    banner.position.y = 8.2; gate.add(banner);
    this.group.add(this._place(gate, 0, 0, 0));
  }

  _buildPads() {
    const tex = canvasTexture(128, 256, (g, w, hh) => {
      g.fillStyle = 'rgba(0,0,0,0)'; g.clearRect(0, 0, w, hh);
      g.strokeStyle = '#fff'; g.lineWidth = 18; g.lineCap = 'round'; g.lineJoin = 'round';
      for (let k = 0; k < 2; k++) {
        const y = 40 + k * 128;
        g.beginPath(); g.moveTo(20, y + 60); g.lineTo(w / 2, y); g.lineTo(w - 20, y + 60); g.stroke();
      }
    }, { repeat: [1, 1] });
    tex.wrapS = THREE.ClampToEdgeWrapping;
    this.padTex = tex;
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color('#ffb000').multiplyScalar(2.2), transparent: true, toneMapped: false, depthWrite: false });
    const base = new THREE.MeshBasicMaterial({ color: '#ff5a00', transparent: true, opacity: 0.35, depthWrite: false });
    const fr = [0.17, 0.36, 0.55, 0.74, 0.9];
    fr.forEach((f, i) => {
      const lateral = [0, -4, 4, -3, 3][i];
      const d = f * this.length;
      const grp = new THREE.Group();
      const b = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 7), base); b.rotation.x = -Math.PI / 2; b.rotation.z = Math.PI; grp.add(b);
      const a = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 6.4), mat); a.rotation.x = -Math.PI / 2; a.rotation.z = Math.PI; a.position.y = 0.01; grp.add(a);
      this.group.add(this._place(grp, d, lateral, 0.06));
      this.pads.push({ d, x: lateral, len: 7, w: 4.2 });
    });
  }

  _buildBanners() {
    const R = this.world.road;
    const tex = canvasTexture(512, 192, (g, w, hh) => {
      const gr = g.createLinearGradient(0, 0, w, hh);
      gr.addColorStop(0, R.railGlow); gr.addColorStop(1, R.curbA);
      g.fillStyle = gr; g.fillRect(0, 0, w, hh);
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, hh - 36, w, 36);
      g.font = '900 92px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff';
      g.fillText(CONFIG.brand, w / 2, hh / 2 - 12);
      g.font = '700 22px system-ui, sans-serif'; g.fillText('TIME  TRIAL  •  ' + this.world.name.toUpperCase(), w / 2, hh - 18);
    });
    const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: new THREE.Color(1.1, 1.1, 1.1) });
    const postMat = new THREE.MeshStandardMaterial({ color: '#22222a', metalness: 0.5, roughness: 0.4 });
    const n = Math.floor(this.length / 140);
    for (let i = 1; i < n; i++) {
      const s = i % 2 ? 1 : -1;
      const grp = new THREE.Group();
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(8, 3), mat);
      panel.position.y = 3.6; panel.rotation.y = s * (Math.PI - 0.55); grp.add(panel);
      const back = new THREE.Mesh(new THREE.BoxGeometry(8.2, 3.2, 0.2), postMat); back.position.copy(panel.position); back.rotation.copy(panel.rotation); back.translateZ(-0.12); grp.add(back);
      for (const k of [-3, 3]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 3.6), postMat);
        post.position.set(0, 1.8, 0); post.position.add(new THREE.Vector3(k, 0, 0).applyEuler(panel.rotation)); grp.add(post);
      }
      this.group.add(this._place(grp, i * 140 + 40, s * (this.half + 5.5), 0));
    }
  }
}
