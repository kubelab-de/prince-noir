import * as THREE from 'three';
import { OrthoManifest, OsmWorldData, TrafficDensity } from './types';
import { TrackSpline } from './track';
import { buildParisWorld } from './worldBuilder';
import { BikeCockpit } from './cockpit';
import { BikeInput, BikePhysics } from './bikePhysics';
import { TrafficManager } from './traffic';
import { BikeAudio } from './audio';
import { GameHud } from './hud';
import { Google3DTilesManager } from './googleTiles';
import { MobileControls } from './mobileControls';

type GameState = 'menu' | 'playing' | 'finished';
const GMAPS_KEY_STORAGE = 'paris_gmaps_api_key';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;

  // --- Renderer Setup (Hardware Early-Z enabled, crisp capped DPR for smooth 60fps!) ---
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    logarithmicDepthBuffer: false,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.35));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();

  // Tight near/far ratio (0.6..4200) keeps full hardware Early-Z with zero Z-fighting
  const camera = new THREE.PerspectiveCamera(
    64,
    window.innerWidth / window.innerHeight,
    0.6,
    4200
  );

  // Bike-frame camera rig
  const bikeRig = new THREE.Group();
  const bikeRollGroup = new THREE.Group();
  bikeRollGroup.rotation.order = 'YXZ';
  bikeRig.add(bikeRollGroup);
  bikeRollGroup.add(camera);
  scene.add(bikeRig);

  // Photorealistic 1989 Suzuki GSX-R 1100 cockpit overlay (zero windshield!)
  const cockpit = new BikeCockpit();

  // Authentic 1989 French selective-yellow superbike headlight + overhead red-amber tunnel sodium glow
  const headlight = new THREE.SpotLight(0xffcf38, 0, 125, Math.PI * 0.28, 0.55, 1.2);
  headlight.position.set(0, -0.35, -0.6);
  headlight.target.position.set(0, -1.6, -34);
  camera.add(headlight);
  camera.add(headlight.target);

  const tunnelSodiumLight = new THREE.PointLight(0xff7814, 0, 58, 1.35);
  tunnelSodiumLight.position.set(0, 3.6, -10);
  camera.add(tunnelSodiumLight);

  // --- Load Real Baked OpenStreetMap Full 35 km Paris Ring + Aerial Ortho Manifest ---
  const [res, orthoRes] = await Promise.all([
    fetch('./data/peripherique-full.json'),
    fetch('./data/ortho-manifest.json'),
  ]);
  if (!res.ok) throw new Error(`Failed to load OSM track data (${res.status})`);
  if (!orthoRes.ok) throw new Error(`Failed to load ortho manifest (${orthoRes.status})`);
  const osmData: OsmWorldData = await res.json();
  const orthoManifest: OrthoManifest = await orthoRes.json();

  const spline = new TrackSpline(osmData.track);
  const world = buildParisWorld(renderer, scene, osmData, spline, orthoManifest.enu);
  const traffic = new TrafficManager(scene, spline);
  const physics = new BikePhysics();
  const audio = new BikeAudio();
  const hud = new GameHud(osmData, spline, orthoManifest.enu);

  // --- Optional Google Maps Photorealistic 3D Tiles (real textured 3D Paris!) ---
  const gtilesKeyInput = document.getElementById('gtiles-key') as HTMLInputElement;
  const gtilesStatusEl = document.getElementById('gtiles-status')!;
  const gtilesApplyBtn = document.getElementById('btn-gtiles-apply')!;
  const gtilesClearBtn = document.getElementById('btn-gtiles-clear')!;
  const googleAttribEl = document.getElementById('google-attribution')!;

  const googleTiles = new Google3DTilesManager(
    scene,
    camera,
    renderer,
    osmData.meta.origin.lat,
    osmData.meta.origin.lon,
    (st) => {
      gtilesStatusEl.textContent = st.message;
      gtilesStatusEl.className = `gtiles-status ${st.state === 'active' ? 'active' : st.state === 'error' ? 'error' : ''}`;
      if (st.state === 'active') {
        world.setGoogleTilesMode(true);
        googleAttribEl.classList.remove('hidden');
      } else if (st.state === 'idle' || st.state === 'error') {
        world.setGoogleTilesMode(false);
        googleAttribEl.classList.add('hidden');
      }
    }
  );

  function activateGoogleTiles(key: string): void {
    const trimmed = key.trim();
    if (!trimmed) {
      localStorage.removeItem(GMAPS_KEY_STORAGE);
      googleTiles.disable();
      return;
    }
    localStorage.setItem(GMAPS_KEY_STORAGE, trimmed);
    googleTiles.enable(trimmed);
  }

  gtilesApplyBtn.addEventListener('click', () => activateGoogleTiles(gtilesKeyInput.value));
  gtilesClearBtn.addEventListener('click', () => {
    gtilesKeyInput.value = '';
    localStorage.removeItem(GMAPS_KEY_STORAGE);
    googleTiles.disable();
  });

  // Auto-restore saved API key (or local .env.local VITE_GMAPS_API_KEY)
  const envKey = (import.meta.env.VITE_GMAPS_API_KEY as string | undefined) || '';
  const savedKey = localStorage.getItem(GMAPS_KEY_STORAGE) ?? envKey;
  if (savedKey) {
    gtilesKeyInput.value = savedKey;
    googleTiles.enable(savedKey);
  }

  // --- Input Handling ---
  const input: BikeInput = {
    throttle: false,
    brake: false,
    left: false,
    right: false,
    tuck: false,
  };

  let state: GameState = 'menu';
  let elapsedSec = 0;
  let nearMisses = 0;
  let crashes = 0;
  const START_S = 25;
  const FINISH_S = spline.totalLength - 45;

  const trafficSelect = document.getElementById('traffic-select') as HTMLSelectElement;
  const startBtn = document.getElementById('btn-start')!;
  const restartBtn = document.getElementById('btn-restart')!;

  function toggleMute(): void {
    const muted = audio.toggleMute();
    hud.showToast(muted ? 'AUDIO MUTED' : 'ENGINE AUDIO ON', 1.0);
  }

  function toggleVhs(): void {
    const vhs = document.getElementById('vhs-overlay')!;
    const on = vhs.classList.toggle('hidden') === false;
    canvas.style.filter = on ? 'contrast(1.12) saturate(0.82) sepia(0.16)' : '';
    hud.showToast(on ? '1989 VHS TANK-CAM ON' : 'CLEAN HD VIEW', 1.1);
  }

  const mobileControls = new MobileControls({
    onMute: toggleMute,
    onVhs: toggleVhs,
    onReset: () => startRun(),
    onToast: (msg, dur) => hud.showToast(msg, dur),
    onUnlockAudio: () => audio.unlock(),
  });

  // Ensure any tap/touch during gameplay wakes up a suspended mobile AudioContext
  window.addEventListener(
    'touchstart',
    () => {
      if (state === 'playing') audio.unlock();
    },
    { passive: true },
  );

  function startRun(): void {
    audio.init();
    mobileControls.requestTiltFromGesture();
    traffic.setDensity(trafficSelect.value as TrafficDensity);
    physics.reset();
    physics.s = START_S;
    traffic.reset(START_S);
    elapsedSec = 0;
    nearMisses = 0;
    crashes = 0;
    state = 'playing';
    hud.showPlaying();
    mobileControls.setPlaying(true);
    hud.showToast('GAZ! · PÉRIPHÉRIQUE INTÉRIEUR', 1.6);
  }

  startBtn.addEventListener('click', startRun);
  restartBtn.addEventListener('click', startRun);

  window.addEventListener('keydown', (e) => {
    // Don't hijack keyboard typing when pasting an API key in the input box!
    if (document.activeElement === gtilesKeyInput) {
      if (e.code === 'Enter') {
        activateGoogleTiles(gtilesKeyInput.value);
        gtilesKeyInput.blur();
      }
      return;
    }

    if (e.code === 'KeyW' || e.code === 'ArrowUp') input.throttle = true;
    if (e.code === 'KeyS' || e.code === 'ArrowDown') input.brake = true;
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') input.left = true;
    if (e.code === 'KeyD' || e.code === 'ArrowRight') input.right = true;
    if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      input.tuck = true;
      if (state === 'playing') e.preventDefault();
    }
    if (e.code === 'KeyM') {
      toggleMute();
    }
    if (e.code === 'KeyV') {
      toggleVhs();
    }
    if (e.code === 'KeyQ' && googleTiles.active) {
      const h = googleTiles.nudgeHeight(-1.0);
      hud.showToast(`3D TILES ALT: ${h.toFixed(1)}m`, 0.9);
    }
    if (e.code === 'KeyE' && googleTiles.active) {
      const h = googleTiles.nudgeHeight(1.0);
      hud.showToast(`3D TILES ALT: ${h.toFixed(1)}m`, 0.9);
    }
    if (e.code === 'KeyR' && state !== 'menu') {
      startRun();
    }
    if (e.code === 'Enter' && state !== 'playing') {
      startRun();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'KeyW' || e.code === 'ArrowUp') input.throttle = false;
    if (e.code === 'KeyS' || e.code === 'ArrowDown') input.brake = false;
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') input.left = false;
    if (e.code === 'KeyD' || e.code === 'ArrowRight') input.right = false;
    if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      input.tuck = false;
    }
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    googleTiles.onResize();
  });

  // Scenic live menu preview approaching Pont Aval & the Seine!
  const pontAval = osmData.portes.find((p) => p.name.includes('Pont Aval'));
  const menuStartS = pontAval ? Math.max(100, pontAval.s - 420) : 1750;
  const menuEndS = Math.min(spline.totalLength - 100, menuStartS + 1900);
  physics.reset();
  physics.s = menuStartS;
  traffic.setDensity('medium');
  traffic.reset(physics.s);
  hud.showStart();

  const frame = spline.getFrameAt(physics.s);
  const lookTarget = new THREE.Vector3();
  const clock = new THREE.Clock();

  function animate(nowMs: number): void {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, clock.getDelta());
    const timeSec = nowMs * 0.001;

    if (state === 'menu') {
      // Live attract cruise across Pont Aval -> Parc des Princes in the background!
      physics.s += 28 * dt;
      if (physics.s > menuEndS) {
        physics.s = menuStartS;
        traffic.reset(physics.s);
      }
      physics.lateral = -1.75;
      physics.headingOffset = 0;
      physics.speed = 26;
      physics.rpm = 4800;
      physics.gear = 3;
      physics.leanAngle = 0;
      physics.pitchAngle = 0;
      physics.tuckAmount = 0;

      spline.getFrameAt(physics.s, frame);
      traffic.update(dt, physics.s, physics.lateral, physics.speed, true);
    } else if (state === 'playing') {
      elapsedSec += dt;
      spline.getFrameAt(physics.s, frame);

      const effectiveInput = mobileControls.applyToInput(input);
      physics.update(dt, effectiveInput, frame.curvature);
      spline.getFrameAt(physics.s, frame);

      const tRes = traffic.update(
        dt,
        physics.s,
        physics.lateral,
        physics.speed,
        physics.invulnTimer > 0
      );

      if (tRes.crashed) {
        crashes++;
        physics.triggerCrash(tRes.pushDir);
        audio.playCrash();
        hud.flashCrash();
        hud.showToast('CONTACT! · RECOVERING', 1.1);
      } else if (tRes.nearMiss) {
        nearMisses++;
        audio.playPassWhoosh(tRes.nearMiss.relSpeedKmh, tRes.nearMiss.pan);
        hud.showToast(`INTERFILE · ${Math.round(physics.speedKmh)} KM/H`, 0.95);
      }

      audio.update(dt, {
        rpm: physics.rpm,
        speedKmh: physics.speedKmh,
        throttle: physics.throttleSmooth,
        tuck: physics.tuckAmount,
        inTunnel: frame.tunnel,
        onBridge: frame.bridge,
        upshiftEvent: physics.justUpshifted,
        downshiftEvent: physics.justDownshifted,
        revLimiter: physics.onRevLimiter,
      });

      hud.update(
        dt,
        physics.s,
        START_S,
        elapsedSec,
        physics.speedKmh,
        physics.gear,
        physics.tuckAmount,
        nearMisses,
        frame.tunnel,
        frame.position.x + frame.right.x * physics.lateral,
        frame.position.z + frame.right.z * physics.lateral,
        frame.tangent.x,
        frame.tangent.z
      );

      if (physics.s >= FINISH_S) {
        state = 'finished';
        mobileControls.setPlaying(false);
        hud.showFinish(
          elapsedSec,
          FINISH_S - START_S,
          physics.topSpeedKmh,
          nearMisses,
          crashes
        );
      }
    } else if (state === 'finished') {
      // Gentle coast-down after finish line
      physics.speed = Math.max(0, physics.speed - 14 * dt);
      physics.s = Math.min(spline.totalLength - 5, physics.s + physics.speed * dt);
      spline.getFrameAt(physics.s, frame);
      audio.update(dt, {
        rpm: 1320,
        speedKmh: physics.speedKmh,
        throttle: 0,
        tuck: 0,
        inTunnel: frame.tunnel,
        onBridge: frame.bridge,
        upshiftEvent: false,
        downshiftEvent: false,
        revLimiter: false,
      });
    }

    // --- Position First-Person Motorcycle Camera & Cockpit on Real OSM Spline ---
    const riderEyeHeight = 1.24 - physics.tuckAmount * 0.24;

    // Subtle high-speed tarmac micro-vibration + crash camera shake
    const speedNorm = Math.min(1, physics.speedKmh / 290);
    const vibX = Math.sin(timeSec * 47) * 0.004 * speedNorm;
    const vibY = Math.cos(timeSec * 61) * 0.005 * speedNorm;
    const shake = physics.crashTimer > 0 ? (Math.random() - 0.5) * 0.14 * physics.crashTimer : 0;

    bikeRig.position
      .copy(frame.position)
      .addScaledVector(frame.right, physics.lateral + vibX + shake)
      .addScaledVector(frame.up, riderEyeHeight + vibY + shake);

    // Orient bikeRig so its -Z axis (which PerspectiveCamera looks along!) points forward along tangent
    lookTarget.copy(bikeRig.position).addScaledVector(frame.tangent, -30);
    bikeRig.lookAt(lookTarget);

    // Apply true bike yaw (heading relative to road), lean roll, and fork pitch
    bikeRollGroup.rotation.y = -physics.headingOffset;
    bikeRollGroup.rotation.z = -physics.leanAngle;
    bikeRollGroup.rotation.x = physics.pitchAngle;

    // Dynamic high-speed FOV tunnel vision (slightly wider base on narrow portrait phones)
    const portraitBoost = window.innerHeight > window.innerWidth ? 11 : 0;
    const targetFov = 63 + portraitBoost + speedNorm * speedNorm * 26 + physics.tuckAmount * 3.5;
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 6);
    camera.updateProjectionMatrix();

    // Turn on French yellow headlight & pulsing 14m-synced overhead sodium lamp inside Parisian tunnels!
    const targetLight = frame.tunnel ? 46 : 0;
    headlight.intensity += (targetLight - headlight.intensity) * Math.min(1, dt * 8);
    const lampPhase = 0.5 + 0.5 * Math.cos((physics.s / 14) * Math.PI * 2);
    const lampPulse = 0.45 + 0.55 * lampPhase * lampPhase;
    const targetSodium = frame.tunnel ? 54 * lampPulse : 0;
    tunnelSodiumLight.intensity += (targetSodium - tunnelSodiumLight.intensity) * Math.min(1, dt * 14);

    cockpit.update(
      dt,
      physics.rpm,
      physics.speedKmh,
      physics.gear,
      physics.steerSmooth,
      physics.leanAngle,
      physics.tuckAmount,
      physics.pitchAngle,
      frame.tunnel,
      nowMs
    );

    world.updateEnvironment(timeSec, frame.tunnel, dt, bikeRig.position);
    googleTiles.update();
    renderer.render(scene, camera);
  }

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Bootstrap failed:', err);
  document.body.innerHTML = `<div style="padding:32px;color:#fff;font-family:monospace">Failed to start game: ${err.message}</div>`;
});
