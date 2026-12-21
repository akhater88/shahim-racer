import { CarController } from './car.js';
import { CONFIG } from './config.js';
import { clamp, mulberry32 } from './util.js';

export const RIVALS = [
  { name: 'SAQR', body: '#2f6bff', accent: '#ffffff', skill: 1.0, model: 'proto' },
  { name: 'LAYLA', body: '#ffd23f', accent: '#1a1a1a', skill: 0.975, model: 'wedge' },
  { name: 'FAHAD', body: '#1fc77a', accent: '#0b2e1d', skill: 0.955, model: 'coupe' },
  { name: 'NOOR', body: '#a24bff', accent: '#ffffff', skill: 0.935, model: 'hatch' },
  { name: 'ZAID', body: '#ff7b2f', accent: '#1a1a1a', skill: 0.915, model: 'sedan' },
];
// Extra drivers for the 20-car elimination race
const EXTRA = [
  ['KHALED', '#e8263b', 'wedge'], ['HANA', '#ff5fb0', 'roadster'], ['OMAR', '#2fd17a', 'suv'], ['SARA', '#f4f4f0', 'coupe'],
  ['YOUSEF', '#ffb000', 'muscle'], ['MAYA', '#7b5cff', 'hatch'], ['TAREQ', '#00d0ff', 'hyper'], ['LINA', '#ff7b2f', 'proto'],
  ['HADI', '#9aa0ab', 'sedan'], ['REEM', '#0f5c3a', 'gt'], ['NASSER', '#15161c', 'rally'], ['DANA', '#d9a531', 'wedge'],
  ['RAMI', '#1d3f8f', 'coupe'], ['ADAM', '#c8402e', 'roadster'],
];
export const ELIM_RIVALS = [...RIVALS, ...EXTRA.map(([name, body, model], i) => ({ name, body, accent: i % 2 ? '#ffffff' : '#15161c', model, skill: 0.985 - i * 0.006 }))];

// AI driver: steers toward a racing line and modulates speed; uses the same physics as the player.
export class Rival extends CarController {
  constructor(track, def, seed) {
    super(track);
    this.def = def; this.name = def.name; this.rng = mulberry32(seed);
    this.lookF = track.newFrame();
  }
  reset() {
    super.reset();
    this.lane = 0; this.boostTimer = 5; this.finishTime = null; this.laneTimer = 0;
    this.pitAt = 0.5 + (this.rng ? this.rng() : 0.5) * 0.15;
  }
  start() {
    this.lane = (this.rng() - 0.5) * 6;
    this.boostTimer = 4 + this.rng() * 8;
  }
  think(dt, leaderD, playerD, others) {
    const tr = this.track, half = tr.half;
    const look = tr.frame(this.d + 18 + this.v * 0.5, this.lookF);
    // racing line: lean towards the inside of upcoming bends
    let xt = this.lane + clamp(look.curv * 160, -1, 1) * 3.5;
    // overtaking: if someone is just ahead in our lane, pick the other side
    this.laneTimer -= dt;
    for (const o of others) {
      if (o === this) continue;
      const dd = o.d - this.d;
      if (dd > 0 && dd < 14 && Math.abs(o.x - this.x) < 2.6 && this.v > o.v - 1 && this.laneTimer <= 0) {
        this.lane = o.x > 0 ? -half * 0.55 : half * 0.55; this.laneTimer = 2.5;
      }
    }
    // pit strategy: stop once when tires are worn
    const L = tr.length, dm = ((this.d % L) + L) % L, pz = tr.pitZone;
    const wantPit = this.tire < this.pitAt && Math.floor(this.d / L) < (this.laps ?? CONFIG.laps) - 1 && this.lastPitLap !== Math.floor(this.d / L) && dm > pz.from - 220 && dm < pz.to;
    xt = wantPit ? pz.stopX : clamp(xt, -half + 1.3, half - 1.3);
    const auth = Math.max(0.3, clamp(this.v / 14, 0, 1));
    const steer = clamp(((xt - this.x) * 1.6 - this.push - this.latV * 0.2) / (CONFIG.car.steerSpeed * auth), -1, 1);
    // rubber band: keep the pack close to the player so the race stays tight
    const gap = playerD - this.d;
    const rubber = clamp(1 + gap / 1400, this.rubberLo ?? 0.9, this.rubberHi ?? 1.1);
    const vt = this.stats.maxSpeed * this.def.skill * rubber;
    const throttle = wantPit ? this.v < 24 : this.v < vt;
    const brake = wantPit ? this.v > 28 : this.v > vt + 6;
    // occasional "drift boost" so rivals feel alive
    this.boostTimer -= dt;
    if (this.boostTimer <= 0) {
      this.boost = 0.7 + this.rng() * 0.6; this.boostTier = 1 + Math.floor(this.rng() * 2);
      this.boostTimer = (8 + this.rng() * 8) / this.def.skill * (gap < -120 ? 1.6 : 1);
      if (this.rng() < 0.5) this.lane = (this.rng() - 0.5) * 6;
    }
    return { steer, throttle, brake, drift: false };
  }
}

// Simple side-by-side / nose-to-tail contact between cars sharing the track.
export function resolveContacts(cars, onPlayerHit) {
  for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
    const a = cars[i], b = cars[j];
    const dd = b.d - a.d, dx = b.x - a.x;
    if ((a.noContact || b.noContact) && !(a.pit && b.pit)) continue; // cars in the pit box queue up instead of overlapping
    if (Math.abs(dd) > 4.4 || Math.abs(dx) > 2.0) continue;
    const overlapX = 2.0 - Math.abs(dx), overlapD = 4.4 - Math.abs(dd);
    if (overlapX < overlapD * 0.9 || Math.abs(dd) < 2.2) {
      // side contact: push apart sideways
      const s = Math.sign(dx) || 1;
      a.x -= s * overlapX / 2; b.x += s * overlapX / 2;
      a.latV = -s * 3; b.latV = s * 3;
    } else {
      // rear contact: the car behind loses speed, the one in front gets a nudge
      const [front, back] = dd > 0 ? [b, a] : [a, b];
      back.d = front.d - 4.4;
      const v = back.v; back.v = Math.min(back.v, front.v * 0.97); front.v = Math.max(front.v, v * 0.9);
    }
    if (a.isPlayer || b.isPlayer) onPlayerHit?.();
  }
}
