// Player accounts: sign in with the Claude account viewing the page (progress saved to the cloud),
// or play as a guest (progress stays on this device).
const LS = localStorage;
import { CONFIG } from './config.js';
export const emailEnabled = !!(CONFIG.supabase?.url && CONFIG.supabase?.anonKey);
export const account = {
  mode: LS.getItem('shahim.mode'),            // 'cloud' | 'email' | 'guest' | null
  nick: LS.getItem('shahim.nick') || '',
  id: null, cloud: null,
};
const PROFILE_KEYS = () => Object.keys(LS).filter((k) => k.startsWith('shahim.custom.') || k === 'shahim.car');

let cloudP = null;
// Resolves {user, db} or null. Never rejects; gives up after 12 s.
export function cloud() {
  if (cloudP) return cloudP;
  cloudP = new Promise((resolve) => {
    const api = window.claude;
    if (!api || typeof api.use !== 'function') return resolve(null);
    const timer = setTimeout(() => resolve(null), 12000);
    Promise.all([api.use('user'), api.use('db')]).then(([user, db]) => { clearTimeout(timer); resolve(user && db ? { user, db } : null); }).catch(() => { clearTimeout(timer); resolve(null); });
  });
  return cloudP;
}

const profileDoc = (c, id) => c.db.doc(`data/users/${id}/profile`);

function applyRemote(remote, store, worlds) {
  if (remote.car) LS.setItem('shahim.car', remote.car);
  for (const [carId, cu] of Object.entries(remote.customs || {})) LS.setItem(`shahim.custom.${carId}`, JSON.stringify(cu));
  for (const w of worlds) {
    const r = (remote.best || {})[w]; if (!r) continue;
    const loc = store.get(w);
    if (r.bestTotal && !(loc.bestTotal <= r.bestTotal)) { loc.bestTotal = r.bestTotal; delete loc.ghost; }
    if (r.bestLap && !(loc.bestLap <= r.bestLap)) loc.bestLap = r.bestLap;
    store.set(w, loc);
  }
}
function finishSignIn(mode, remote, fallbackNick) {
  account.mode = mode; LS.setItem('shahim.mode', mode);
  account.nick = (remote.nick || account.nick || fallbackNick || 'Driver').slice(0, 14);
  LS.setItem('shahim.nick', account.nick);
}

// Sign in with the Claude account viewing the page.
export async function signIn(store, worlds) {
  const c = await cloud();
  if (!c) throw new Error('unavailable');
  const me = await c.user.me();
  const id = await c.user.id();
  account.id = id; account.cloud = c;
  let remote = {};
  try { const snap = await profileDoc(c, id).get(); if (snap.exists) remote = { ...snap.data() }; } catch {}
  applyRemote(remote, store, worlds);
  finishSignIn('cloud', remote, me?.name);
  await saveProfile(store, worlds);
  return account;
}

/* ---- email sign-in (Supabase): one-time code or magic link ---- */
let sbP = null;
export function supabase() { return sb(); }
function sb() {
  if (!emailEnabled) return Promise.resolve(null);
  sbP ||= import('@supabase/supabase-js').then(({ createClient }) => createClient(CONFIG.supabase.url, CONFIG.supabase.anonKey, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'implicit' } }));
  return sbP;
}
export async function sendEmailCode(email) {
  const c = await sb();
  const { error } = await c.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } });
  if (error) throw error;
}
export async function verifyEmailCode(email, token, store, worlds) {
  const c = await sb();
  const { error } = await c.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
  return emailSession(store, worlds);
}
// Picks up an existing session (returning player, or arriving from the magic link).
export async function emailSession(store, worlds) {
  const c = await sb(); if (!c) return null;
  const { data } = await c.auth.getSession();
  const u = data?.session?.user; if (!u) return null;
  account.id = u.id; account.email = u.email; account.sb = c;
  let remote = {};
  const { data: row } = await c.from('profiles').select('data').eq('id', u.id).maybeSingle();
  if (row?.data) remote = row.data;
  applyRemote(remote, store, worlds);
  finishSignIn('email', remote, (u.email || '').split('@')[0]);
  await saveProfile(store, worlds);
  return account;
}

export function playGuest(nick) {
  account.mode = 'guest'; account.id = null; account.cloud = null;
  account.nick = (nick || `Guest ${Math.floor(1000 + Math.random() * 9000)}`).slice(0, 14);
  LS.setItem('shahim.mode', 'guest'); LS.setItem('shahim.nick', account.nick);
}

export function signOut() {
  if (account.mode === 'email') sb().then((c) => c?.auth.signOut()).catch(() => {});
  account.mode = null; account.id = null; account.cloud = null; account.sb = null;
  LS.removeItem('shahim.mode');
}

let saving = null, again = false;
// Push nickname, chosen car, garage setups and best times (not ghosts) to the signed-in player's private doc.
export async function saveProfile(store, worlds) {
  const ok = (account.mode === 'cloud' && account.cloud) || (account.mode === 'email' && account.sb);
  if (!ok || !account.id) return;
  if (saving) { again = true; return saving; }
  const customs = {};
  for (const k of PROFILE_KEYS()) if (k.startsWith('shahim.custom.')) { try { customs[k.slice(14)] = JSON.parse(LS.getItem(k)); } catch {} }
  const best = {};
  for (const w of worlds) { const r = store.get(w); if (r.bestTotal || r.bestLap) best[w] = { bestTotal: r.bestTotal ?? null, bestLap: r.bestLap ?? null }; }
  const data = { nick: account.nick, car: LS.getItem('shahim.car') || null, customs, best, updatedAt: Date.now() };
  const write = account.mode === 'email'
    ? account.sb.from('profiles').upsert({ id: account.id, data, updated_at: new Date().toISOString() }).then(({ error }) => { if (error) throw error; })
    : profileDoc(account.cloud, account.id).set(data);
  saving = write.catch(() => {}).finally(() => { saving = null; if (again) { again = false; saveProfile(store, worlds); } });
  return saving;
}
