// Brand + tuning knobs. Change BRAND to re-skin banners and the title.
export const CONFIG = {
  brand: 'SHAHIM',
  title: 'SHAHIM RUSH',
  laps: 3,
  // Email sign-in (for the game's own website). Fill both from Supabase → Project Settings → API.
  supabase: { url: '', anonKey: '' },
  trackScale: 1.6,     // bigger loops
  trackWidth: 26,     // wide enough for three cars side by side
  car: {
    maxSpeed: 58,        // m/s (~209 km/h)
    boostSpeed: 80,
    accel: 34,
    brake: 52,
    drag: 5,
    steerSpeed: 15,      // lateral m/s at full lock
    centrifugal: 0.11,   // how hard curves push the car outward
  },
};
