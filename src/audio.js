// Fully synthesized audio (no files needed): engine, drift screech, boost, beeps.
export class Sfx {
  constructor() { this.ctx = null; this.muted = localStorage.getItem('muted') === '1'; }
  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    const c = (this.ctx = new AC());
    this.master = c.createGain(); this.master.gain.value = this.muted ? 0 : 0.5; this.master.connect(c.destination);
    // engine: two detuned oscillators through a lowpass
    this.eng = c.createGain(); this.eng.gain.value = 0;
    this.lp = c.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 900; this.lp.Q.value = 4;
    this.o1 = c.createOscillator(); this.o1.type = 'sawtooth';
    this.o2 = c.createOscillator(); this.o2.type = 'square'; this.o2.detune.value = 12;
    const g2 = c.createGain(); g2.gain.value = 0.35;
    this.o3 = c.createOscillator(); this.o3.type = 'sawtooth';
    const g3 = c.createGain(); g3.gain.value = 0.18;
    // soft saturation gives the exhaust some grit
    this.shaper = c.createWaveShaper(); const cv = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; cv[i] = Math.tanh(x * 2.2); } this.shaper.curve = cv;
    this.o1.connect(this.lp); this.o2.connect(g2).connect(this.lp); this.o3.connect(g3).connect(this.lp);
    this.lp.connect(this.shaper).connect(this.eng).connect(this.master);
    this.o1.start(); this.o2.start(); this.o3.start();
    // noise for screech/whoosh
    const buf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate); const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    const n = c.createBufferSource(); n.buffer = buf; n.loop = true;
    this.bp = c.createBiquadFilter(); this.bp.type = 'bandpass'; this.bp.frequency.value = 2400; this.bp.Q.value = 6;
    this.scr = c.createGain(); this.scr.gain.value = 0;
    n.connect(this.bp).connect(this.scr).connect(this.master); n.start();
  }
  setMuted(m) { this.muted = m; localStorage.setItem('muted', m ? '1' : '0'); if (this.master) this.master.gain.value = m ? 0 : 0.5; }
  // rpm01: 0 idle .. 1 redline; load: throttle 0..1
  engine(rpm01, on, drifting, boost, load = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = 48 + rpm01 * 310 + (boost ? 18 : 0);
    this.o1.frequency.setTargetAtTime(f, t, 0.03); this.o2.frequency.setTargetAtTime(f * 0.5, t, 0.03); this.o3.frequency.setTargetAtTime(f * 1.5, t, 0.03);
    this.lp.frequency.setTargetAtTime(380 + rpm01 * 1900 * (0.55 + load * 0.45) + (boost ? 700 : 0), t, 0.05);
    this.eng.gain.setTargetAtTime(on ? (0.08 + rpm01 * 0.08) * (0.6 + load * 0.4) : 0, t, 0.06);
    this.scr.gain.setTargetAtTime(drifting && on ? 0.08 : 0, t, 0.05);
    this.bp.frequency.setTargetAtTime(2000 + Math.random() * 600, t, 0.03);
  }
  shift() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.eng.gain.cancelScheduledValues(t); this.eng.gain.setValueAtTime(this.eng.gain.value * 0.35, t);
    this.tone(160, 0.07, 'square', 0.08, 0.6);
  }
  tone(freq, dur = 0.15, type = 'sine', vol = 0.3, slide = 0) {
    if (!this.ctx) return;
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
    o.type = type; o.frequency.setValueAtTime(freq, t); if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }
  whoosh(vol = 0.4) {
    if (!this.ctx) return;
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime;
    s.buffer = this.noiseBuf; f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(3000, t + 0.5);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    s.connect(f).connect(g).connect(this.master); s.start(t); s.stop(t + 0.75);
  }
  thud() { this.tone(90, 0.25, 'triangle', 0.5, 0.5); }
}
