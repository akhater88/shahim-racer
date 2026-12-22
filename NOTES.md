# Notes

## Look pass (reference-style HUD, camera, worlds, start screen)

The design brief for this pass named files this repo does not have. What was used instead:

| Brief asked for | Status here | Fallback used |
| --- | --- | --- |
| `reference/ref-menu.png`, `ref-beach-race.png`, `ref-underwater-race.png` | not in the repo | built from the written description in the brief |
| `assets/ui/speedometer/h_speedometer_v3_1_3.riv` (Rive gauge with a baked "250 MPH") | not in the repo | angular trapezoid gauge in HTML/CSS (`#gauge`): opaque panel, 24 coloured segments, one live number in MPH. There is no baked number, so only one speed shows |
| `assets/models/tracks/racing_game_track_69_beach.glb` | not in the repo | the procedural beach in `src/environment.js` (`buildBeach`): hotels, balloons, sailboats, dense palms |
| `assets/ui/controls/` arrow images | not in the repo | CSS keycaps (`kbd.ak`) on the start screen |
| TypeScript | the game is plain JavaScript (Vite) | kept JavaScript |
| Orbitron numerals | self-hosted from `@fontsource/orbitron` (SIL OFL), no outside font host | |
| Script word in the logo | system script font (`Segoe Script` on Windows, `cursive` fallback) | no font files shipped |

- Speed is MPH everywhere: `mph = kmh * 0.621` (`MPH` in `src/main.js`). Pit signs say `SLOW < 70 MPH`.
- HUD clock is `MM:SS:mmm` (`hudTime`); results screens keep the old `M:SS.mmm`.
- On phones the pedals sit bottom-right, so the gauge moves to the top centre (`body.touchui`).
- The start screen (`#splash`, state `splash`) always opens on Sunset Beach. The world chips on it switch the live background; "السيارات والأوضاع" opens the full menu (cars, garage, modes, online). `‹ HOME` returns.
- The beach sky draws its sun next to the start-screen view (`pickSplashD`); lighting still uses `world.sky.sunDir`.
- The YouTube pill links to `#` until there is a real channel URL.
