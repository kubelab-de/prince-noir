# Le Prince Noir

A first-person browser motorcycle game recreating the 1989 lap of the Paris Boulevard Périphérique by [Le Prince Noir](https://fr.wikipedia.org/wiki/Prince_noir_(motard)) — 35 km around the Périphérique Intérieur on a [Suzuki GSX-R 1100](https://fr.wikipedia.org/wiki/Suzuki_GSX-R#GSX-R_1100) in 11 minutes and 4 seconds (around 190 km/h average). If you haven't seen it, the [original 1989 tank-cam footage](https://www.youtube.com/watch?v=bIXFsnB62To) is still on YouTube. It's more a monument to the actual event than an actual fun game :)

You can play it directly in the browser via GitHub Pages: **https://kubelab-de.github.io/prince-noir/**

![Gameplay inside the Périphérique tunnel](gameplay.png)

## What's in it

The track is built from real [OpenStreetMap](https://www.openstreetmap.org/) geometry covering the full 34.97 km clockwise loop starting and finishing at Porte de Vincennes, with all 37 Portes, the Seine crossings (Pont Amont and Pont Aval), and the tunnels along the ring — including the one running directly underneath the Parc des Princes stadium.

Out of the box the game runs completely offline using baked OSM road/building data, a stitched aerial orthophoto of Paris, and Three.js procedural/photographic textures. It is not Google Earth, obviously, so there is also an input field on the start screen to switch to Google Photorealistic 3D Tiles using your own Google Maps Platform API key (with the Map Tiles API enabled; stored only in your browser's `localStorage`).

In practice, pasting an API key into the hosted GitHub Pages version will probably fail with a `403` unless you specifically configure your key's Website/HTTP referrer restrictions in Google Cloud to allow `https://kubelab-de.github.io/*` (IP-restricted keys won't work from the browser at all). On top of that, Google currently blocks Photorealistic 3D Tiles for standard EU/EEA Google Cloud billing accounts ([details](https://developers.google.com/maps/comms/eea/map-tiles)), so if you're in the EEA you'll get a `403` regardless of key settings. If you do have an eligible key and want to try the Google 3D Tiles mode, running the project locally with the key in `.env.local` is usually the easier route.

## Controls

**Desktop:**
- `W` / `↑` — Throttle
- `S` / `↓` — Brake
- `A` `D` / `←` `→` — Lean & steer
- `Space` / `Shift` — Aero tuck (needed to push past ~285 km/h toward 300 km/h)
- `V` — Toggle 1989 VHS overlay
- `M` — Mute / unmute audio
- `R` — Restart run
- `Q` / `E` — Nudge Google 3D Tiles height (±1 m) when 3D Tiles are active

**Mobile:**
- Tilt the phone to lean and steer (or tap `TILT ON` to switch to `◀` / `▶` buttons)
- Hold `GAS` / `BRAKE` and tap `AERO TUCK` to toggle tuck

## Running locally

Built with TypeScript, Vite, Three.js, and `3d-tiles-renderer`.

```bash
npm install
npm run dev
```

If you want Google 3D Tiles enabled automatically in local dev without pasting the key every time, put it in `.env.local` (which is gitignored):

```bash
VITE_GMAPS_API_KEY=your_api_key_here
```

To build a clean public bundle for static hosting (strips `VITE_GMAPS_API_KEY` and runs `scripts/verify-no-secrets.mjs` against `dist/` to make sure nothing leaked):

```bash
npm run build:public
```

Pushes to `main` automatically build and deploy to GitHub Pages via [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

## Credits & Data

- Road geometry, tunnels, bridges, Portes, and building footprints: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
- Inline-4 engine audio loops derived from *Lextek XP13C Exhaust Sound - Kawasaki ZX-6R 2014* on Wikimedia Commons, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
- Optional 3D city imagery: Google Maps Platform Photorealistic 3D Tiles (when enabled with your own API key).
