// Selectable cars: look + handling. Stat values feed CarController.stats.
export const CARS = [
  { id: 'sedan', name: 'AUTOBAHN', desc: 'German-style sport sedan, NEW', model: 'sedan', body: '#1d3f8f', accent: '#e8e8ec', rim: '#202228',
    stats: { maxSpeed: 60, accel: 37, steerSpeed: 16.4, centrifugal: 0.1, wearRate: 0.9, driftCharge: 1.05 } },
  { id: 'gt', name: 'SHAHIM GT', desc: 'Balanced all-rounder', model: 'gt', body: '#ff2f6d', accent: '#ffffff',
    stats: { maxSpeed: 58, accel: 34, steerSpeed: 15, centrifugal: 0.11, wearRate: 1, driftCharge: 1 } },
  { id: 'muscle', name: 'THUNDER', desc: 'Highest top speed, loose grip', model: 'muscle', body: '#15161c', accent: '#ff8a00',
    stats: { maxSpeed: 62, accel: 30, steerSpeed: 13.5, centrifugal: 0.125, wearRate: 1.15, driftCharge: 1 } },
  { id: 'hyper', name: 'VOLT X', desc: 'Explosive acceleration, eats tires', model: 'hyper', body: '#00d0ff', accent: '#101114',
    stats: { maxSpeed: 59.5, accel: 42, steerSpeed: 15.5, centrifugal: 0.105, wearRate: 1.35, driftCharge: 0.95 } },
  { id: 'rally', name: 'DUNE RALLY', desc: 'Grippy drifter, tires last longest', model: 'rally', body: '#f4f4f0', accent: '#e8263b',
    stats: { maxSpeed: 56, accel: 35, steerSpeed: 17, centrifugal: 0.095, wearRate: 0.6, driftCharge: 1.25 } },
  { id: 'falcon', name: 'FALCON', desc: 'Wedge supercar, huge top speed', model: 'wedge', body: '#ffd23f', accent: '#15161c', rim: '#202228',
    stats: { maxSpeed: 64, accel: 38, steerSpeed: 15.2, centrifugal: 0.112, wearRate: 1.2, driftCharge: 1 } },
  { id: 'phantom', name: 'PHANTOM', desc: 'Endurance prototype, fastest in corners', model: 'proto', body: '#f4f4f0', accent: '#e8263b',
    stats: { maxSpeed: 63, accel: 40, steerSpeed: 17.5, centrifugal: 0.092, wearRate: 1.25, driftCharge: 0.9 } },
  { id: 'monarch', name: 'MONARCH', desc: 'Long-hood grand tourer', model: 'coupe', body: '#0f5c3a', accent: '#d9a531', rim: '#d9a531',
    stats: { maxSpeed: 62.5, accel: 35, steerSpeed: 15.5, centrifugal: 0.105, wearRate: 0.85, driftCharge: 1.05 } },
  { id: 'spyder', name: 'SPYDER', desc: 'Open-top roadster, nimble', model: 'roadster', body: '#e8263b', accent: '#f4f4f0',
    stats: { maxSpeed: 60.5, accel: 39, steerSpeed: 18, centrifugal: 0.098, wearRate: 0.9, driftCharge: 1.15 } },
  { id: 'zipper', name: 'ZIPPER', desc: 'Hot hatch, quick off the line', model: 'hatch', body: '#00d0ff', accent: '#15161c', rim: '#202228',
    stats: { maxSpeed: 59.5, accel: 43, steerSpeed: 17.2, centrifugal: 0.1, wearRate: 0.8, driftCharge: 1.2 } },
  { id: 'atlas', name: 'ATLAS', desc: 'Super SUV, tough tires', model: 'suv', body: '#2b2d36', accent: '#ff8a00',
    stats: { maxSpeed: 61, accel: 37, steerSpeed: 15, centrifugal: 0.108, wearRate: 0.55, driftCharge: 1 } },
];
// Garage options the player can mix on any car
export const PAINTS = ['#ff2f6d', '#e8263b', '#ff8a00', '#ffd23f', '#2fd17a', '#00d0ff', '#1d3f8f', '#7b5cff', '#f4f4f0', '#9aa0ab', '#15161c'];
export const ACCENTS = ['#ffffff', '#15161c', '#e8263b', '#ffd23f', '#00d0ff', '#ff2fd6'];
export const RIMS = [['SILVER', '#d8dbe3'], ['BLACK', '#202228'], ['GOLD', '#d9a531'], ['NEON', '#00e5ff']];
export const WINGS = [['NONE', 'none'], ['STOCK', 'std'], ['RACE', 'high']];
const KEY = (id) => `shahim.custom.${id}`;
export function loadCustom(car) {
  let c = {}; try { c = JSON.parse(localStorage.getItem(KEY(car.id)) || '{}'); } catch {}
  return { paint: car.body, accent: car.accent, rim: car.rim || RIMS[0][1], wing: 'std', ...c };
}
export function saveCustom(car, c) { localStorage.setItem(KEY(car.id), JSON.stringify(c)); }
// 0..1 bars for the lobby
export function carBars(c) {
  const s = c.stats;
  const n = (v, a, b) => Math.max(0.08, Math.min(1, (v - a) / (b - a)));
  return [['SPEED', n(s.maxSpeed, 54, 64.5)], ['ACCEL', n(s.accel, 26, 44)], ['HANDLING', n(s.steerSpeed / s.centrifugal, 100, 185)], ['TIRES', n(1 / s.wearRate, 0.5, 1.75)]];
}
