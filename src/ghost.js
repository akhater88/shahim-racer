// Records the player's run at fixed intervals and replays the best one.
const HZ = 20;
export class GhostRecorder {
  constructor() { this.frames = []; this.acc = 0; }
  reset() { this.frames = []; this.acc = 0; }
  record(dt, car) {
    this.acc += dt;
    while (this.acc >= 1 / HZ) { this.acc -= 1 / HZ; this.frames.push(+car.d.toFixed(2), +car.x.toFixed(2), +car.yaw.toFixed(3)); }
  }
}
export function ghostSample(frames, t) {
  if (!frames || frames.length < 6) return null;
  const n = frames.length / 3, f = t * HZ, i = Math.min(Math.floor(f), n - 2), a = Math.min(1, f - i);
  if (i < 0) return { d: frames[0], x: frames[1], yaw: frames[2] };
  const k = i * 3;
  return { d: frames[k] + (frames[k + 3] - frames[k]) * a, x: frames[k + 1] + (frames[k + 4] - frames[k + 1]) * a, yaw: frames[k + 2] + (frames[k + 5] - frames[k + 2]) * a, done: f >= n - 1 };
}
export const store = {
  key: (w) => `shahim.best.v2.${w}`, // v2: bigger tracks
  get(w) { try { return JSON.parse(localStorage.getItem(this.key(w))) || {}; } catch { return {}; } },
  set(w, v) { try { localStorage.setItem(this.key(w), JSON.stringify(v)); } catch {} },
};
