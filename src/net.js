// Online races with real players.
// A room is a broadcast channel named by a short code. Every client announces itself
// once a second ('hi'); the player who joined first is the host and starts the race.
// During a race each client sends its own car state ~10 times a second ('s').
// Transports: Supabase Realtime (CONFIG.supabase set; for the public website) or
// BroadcastChannel (?net=local; tabs of one browser, for testing).
import { CONFIG } from './config.js';
import { supabase } from './account.js';

const SEND_HZ = 10;
const PEER_TIMEOUT = 5000;

export const netAvailable = () => !!(CONFIG.supabase?.url && CONFIG.supabase?.anonKey) || new URLSearchParams(location.search).get('net') === 'local';

export function randomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = ''; for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}
const uid = () => Math.random().toString(36).slice(2, 10);

async function openTransport(code, onMsg) {
  if (CONFIG.supabase?.url && CONFIG.supabase?.anonKey) {
    const c = await supabase();
    const ch = c.channel(`shahim-race-${code}`, { config: { broadcast: { self: false, ack: false } } });
    ch.on('broadcast', { event: 'm' }, ({ payload }) => onMsg(payload));
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 10000);
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') { clearTimeout(t); resolve(); }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { clearTimeout(t); reject(new Error(status)); }
      });
    });
    return { send: (m) => ch.send({ type: 'broadcast', event: 'm', payload: m }), close: () => c.removeChannel(ch) };
  }
  const bc = new BroadcastChannel(`shahim-race-${code}`);
  bc.onmessage = (e) => onMsg(e.data);
  return { send: (m) => bc.postMessage(m), close: () => bc.close() };
}

export class NetRoom {
  constructor(code, me) {
    this.code = code;
    this.me = { id: uid(), joined: Date.now(), ...me };
    this.peers = new Map(); // id -> { ...hi, seen, buf: [] }
    this.handlers = {};
    this.sendAcc = 0;
  }
  async open() {
    this.tr = await openTransport(this.code, (m) => this.recv(m));
    this.hello();
    // timers keep running when the tab is in the background (animation frames do not)
    this.timer = setInterval(() => { this.hello(); this.prune(); }, 1000);
    return this;
  }
  on(t, fn) { (this.handlers[t] ||= []).push(fn); }
  emit(t, a) { (this.handlers[t] || []).forEach((fn) => fn(a)); }
  send(m) { try { this.tr?.send({ ...m, from: this.me.id }); } catch {} }
  hello() { this.send({ t: 'hi', ...this.me }); }
  update(patch) { Object.assign(this.me, patch); this.hello(); }
  close() { clearInterval(this.timer); this.send({ t: 'bye' }); this.tr?.close(); this.tr = null; this.peers.clear(); }

  // everyone in the room including me, host first
  list() {
    return [this.me, ...[...this.peers.values()]].sort((a, b) => a.joined - b.joined || (a.id < b.id ? -1 : 1));
  }
  get host() { return this.list()[0]; }
  get isHost() { return this.host.id === this.me.id; }

  recv(m) {
    if (!m || m.from === this.me.id) return;
    const now = performance.now();
    if (m.t === 'bye') { if (this.peers.delete(m.from)) this.emit('peers'); return; }
    let p = this.peers.get(m.from);
    if (m.t === 'hi') {
      const isNew = !p;
      p = Object.assign(p || { buf: [] }, m, { id: m.from, seen: now });
      this.peers.set(m.from, p);
      if (isNew) this.hello(); // let the newcomer see us right away
      this.emit('peers');
      return;
    }
    if (!p) return; // ignore state from someone we have not met yet
    p.seen = now;
    if (m.t === 's') { p.buf.push({ ...m, at: now }); if (p.buf.length > 30) p.buf.shift(); p.last = m; }
    else this.emit(m.t, { ...m, peer: p });
  }

  // call every frame; state() gives this client's car state while racing
  tick(dt, state) {
    if (!state) return;
    this.sendAcc += dt;
    if (this.sendAcc >= 1 / SEND_HZ) { this.sendAcc = 0; this.send({ t: 's', ...state() }); }
  }
  prune() {
    const now = performance.now(); let gone = false;
    for (const [id, p] of this.peers) if (now - p.seen > PEER_TIMEOUT) { this.peers.delete(id); gone = true; }
    if (gone) this.emit('peers');
  }
}

// Smoothly plays back a peer's car between the snapshots we received (~120 ms behind).
export function sampleRemote(p, out) {
  const buf = p.buf; if (!buf.length) return null;
  const t = performance.now() - 120;
  let a = buf[0], b = null;
  for (let i = buf.length - 1; i >= 0; i--) if (buf[i].at <= t) { a = buf[i]; b = buf[i + 1] || null; break; }
  if (b) {
    const k = (t - a.at) / Math.max(1, b.at - a.at);
    out.d = a.d + (b.d - a.d) * k; out.x = a.x + (b.x - a.x) * k; out.yaw = a.yaw + (b.yaw - a.yaw) * k;
  } else {
    // nothing newer yet: carry on at the last known speed for a short while
    const ex = Math.min(0.4, Math.max(0, (t - a.at) / 1000));
    out.d = a.d + a.v * ex; out.x = a.x; out.yaw = a.yaw;
  }
  out.v = a.v; out.steer = a.st; out.drift = !!a.dr; out.boost = a.bo ? 1 : 0; out.boostTier = a.bo || 1; out.lap = a.lap; out.fin = a.fin; out.driftDir = 0;
  return out;
}
