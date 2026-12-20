# Shahim Rush — 3D arcade time trial

Browser racer built with Three.js + Vite. Race 5 AI rivals (SAQR, LAYLA, FAHAD, NOOR, ZAID) over 3 laps for 1st/2nd/3rd. The car follows a curved spline track; you steer, accelerate, brake and drift. Six worlds: **Sunset Beach**, **Lunar Loop**, **Coral Abyss**, **Night City**, **Wadi Canyon**, **Snow Peaks**.

## Run
```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static build in dist/
```

## Controls
| Action | Keyboard | Touch | Gamepad |
|---|---|---|---|
| Steer | ← → / A D | ◀ ▶ | left stick |
| Gas | ↑ / W | GAS (or Auto-accelerate) | RT / A |
| Brake | ↓ / S | BRAKE | LT / B |
| Drift | Space / Shift (hold while steering, release to boost) | DRIFT | RB / X |
| Pause | Esc / P | ❚❚ | |

Pick one of 4 cars in the lobby (SHAHIM GT, THUNDER, VOLT X, DUNE RALLY), each with its own speed, acceleration, handling and tire wear. Tires wear as you drive (faster when drifting or hitting walls) and worn tires cost grip and top speed. Pull into the yellow PIT lane just before the finish line under 110 km/h to get fresh tires; rivals make one stop too.

Drift charge tiers: blue → orange → purple; longer drifts give longer boosts. Orange chevron pads give a boost too. Best lap/total and your best run's ghost are saved per world in localStorage.

## Code map
- `src/config.js` — brand name, title, laps, car tuning
- `src/worlds.js` — per-world track shape, sky, fog, lighting, colours, bloom
- `src/track.js` — spline track, road/curb/rail meshes, start gate, boost pads, billboards
- `src/environment.js` — sky, ground, ocean, props, particles per world
- `src/car.js` — car mesh + arcade physics (lateral offset, centrifugal push, drift/boost)
- `src/main.js` — renderer, post-processing, camera, game states, HUD
- `src/input.js`, `src/audio.js` (synthesized, no audio files), `src/ghost.js`, `src/effects.js`

## Art
Everything is currently procedural placeholder art. Put the art pack in `public/assets/` and it will be wired in (car model, props, textures) replacing the placeholders.

## Build and deploy

```bash
npm install
npm run build      # outputs a static site to dist/
```

Upload the contents of `dist/` to any static web host (for example the public web root of a Cloudways app). No server code is needed. `npm run dev` runs it locally at http://localhost:5173.

Credits: the HDR light probes in `public/assets/hdr/` come from Poly Haven (CC0), packed as RGBE PNGs.
