import { OrthoBounds, OsmWorldData } from './types';
import { TrackSpline } from './track';

const BLACK_PRINCE_PACE_MS = 190 / 3.6; // Legendary 190 km/h average pace (35 km in 11:04!)

export class GameHud {
  private readonly minimapEl = document.getElementById('hud-minimap')!;
  private readonly telemetryEl = document.getElementById('hud-telemetry')!;
  private readonly speedboxEl = document.getElementById('hud-speedbox')!;
  private readonly startScreen = document.getElementById('screen-start')!;
  private readonly finishScreen = document.getElementById('screen-finish')!;
  private readonly toastEl = document.getElementById('hud-toast')!;
  private readonly vignetteEl = document.getElementById('vignette-overlay')!;

  private readonly locationEl = document.getElementById('hud-location')!;
  private readonly timeEl = document.getElementById('hud-time')!;
  private readonly avgEl = document.getElementById('hud-avg')!;
  private readonly deltaEl = document.getElementById('hud-delta')!;
  private readonly distEl = document.getElementById('hud-dist')!;
  private readonly fpsEl = document.getElementById('hud-fps')!;
  private readonly tunnelBadge = document.getElementById('hud-tunnel-badge')!;
  private readonly speedEl = document.getElementById('hud-speed')!;
  private readonly gearEl = document.getElementById('hud-gear')!;
  private readonly nearMissEl = document.getElementById('hud-nearmiss')!;
  private readonly tuckInd = document.getElementById('hud-tuck-ind')!;
  private readonly startOsmStats = document.getElementById('start-osm-stats')!;

  private readonly finHeadline = document.getElementById('finish-headline')!;
  private readonly finTime = document.getElementById('fin-time')!;
  private readonly finAvg = document.getElementById('fin-avg')!;
  private readonly finTop = document.getElementById('fin-top')!;
  private readonly finNearMiss = document.getElementById('fin-nearmiss')!;
  private readonly finCrashes = document.getElementById('fin-crashes')!;
  private readonly finDelta = document.getElementById('fin-delta')!;

  private readonly mapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  private readonly mapCtx: CanvasRenderingContext2D;
  private readonly mapBgCanvas: HTMLCanvasElement;

  private readonly data: OsmWorldData;
  private readonly spline: TrackSpline;
  private readonly orthoBounds: OrthoBounds;
  private mapBounds = { minX: 0, maxX: 1, minZ: 0, maxZ: 1, scale: 1, offX: 0, offY: 0 };

  private toastTimer = 0;
  private crashFlashTimer = 0;
  private uiAccum = 0;
  private fpsSmooth = 60;

  constructor(data: OsmWorldData, spline: TrackSpline, orthoBounds: OrthoBounds) {
    this.data = data;
    this.spline = spline;
    this.orthoBounds = orthoBounds;
    this.mapCtx = this.mapCanvas.getContext('2d')!;

    this.startOsmStats.textContent = `${(data.meta.totalLengthMeters / 1000).toFixed(2)} km Full Ring · ${data.meta.buildingCount} Buildings`;

    // Pre-render static OSM Périphérique stretch map onto offscreen canvas for fast redraw
    this.mapBgCanvas = document.createElement('canvas');
    this.mapBgCanvas.width = this.mapCanvas.width;
    this.mapBgCanvas.height = this.mapCanvas.height;
    this.prerenderMinimap();

    // Load real satellite orthophoto into minimap backdrop!
    const orthoImg = new Image();
    orthoImg.src = './data/paris-ortho.jpg';
    orthoImg.onload = () => this.prerenderMinimap(orthoImg);
  }

  private prerenderMinimap(orthoImg?: HTMLImageElement): void {
    const samples = this.spline.samples;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of samples) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }

    const W = this.mapBgCanvas.width;
    const H = this.mapBgCanvas.height;
    const pad = 22;
    const scale = Math.min((W - pad * 2) / Math.max(1, maxX - minX), (H - pad * 2) / Math.max(1, maxZ - minZ));
    const offX = (W - (maxX - minX) * scale) / 2 - minX * scale;
    const offY = (H - (maxZ - minZ) * scale) / 2 - minZ * scale;
    this.mapBounds = { minX, maxX, minZ, maxZ, scale, offX, offY };

    const ctx = this.mapBgCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);

    // Draw pixel-aligned real full-Paris satellite backdrop into minimap!
    if (orthoImg) {
      const [ox0, oy0] = this.toMap(this.orthoBounds.minX, this.orthoBounds.minZ);
      const [ox1, oy1] = this.toMap(this.orthoBounds.maxX, this.orthoBounds.maxZ);
      ctx.save();
      ctx.globalAlpha = 0.78;
      ctx.drawImage(orthoImg, ox0, oy0, ox1 - ox0, oy1 - oy0);
      ctx.fillStyle = 'rgba(6, 10, 16, 0.32)';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // Draw OSM full 35km ring colored by open road (white), tunnel (amber), bridge (cyan)
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    const stride = Math.max(2, Math.floor(samples.length / 700));
    for (let i = stride; i < samples.length; i += stride) {
      const a = samples[i - stride];
      const b = samples[i];
      const [x0, y0] = this.toMap(a.x, a.z);
      const [x1, y1] = this.toMap(b.x, b.z);
      ctx.strokeStyle = b.tunnel ? '#f59e0b' : b.bridge ? '#38bdf8' : 'rgba(235,240,248,0.85)';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Porte ticks + start/finish marker at Porte de Vincennes
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < this.data.portes.length; i += 3) {
      const porte = this.data.portes[i];
      const f = this.spline.getFrameAt(porte.s);
      const [px, py] = this.toMap(f.position.x, f.position.z);
      ctx.beginPath();
      ctx.arc(px, py, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Mini legend
    ctx.font = '700 8px sans-serif';
    ctx.fillStyle = '#f59e0b';
    ctx.fillText('■ TUNNEL', 8, H - 8);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('■ SEINE BRIDGES', 62, H - 8);
  }

  private toMap(x: number, z: number): [number, number] {
    return [x * this.mapBounds.scale + this.mapBounds.offX, z * this.mapBounds.scale + this.mapBounds.offY];
  }

  public showStart(): void {
    this.startScreen.classList.remove('hidden');
    this.finishScreen.classList.add('hidden');
    this.minimapEl.classList.add('hidden');
    this.telemetryEl.classList.add('hidden');
    this.speedboxEl.classList.add('hidden');
  }

  public showPlaying(): void {
    this.startScreen.classList.add('hidden');
    this.finishScreen.classList.add('hidden');
    this.minimapEl.classList.remove('hidden');
    this.telemetryEl.classList.remove('hidden');
    this.speedboxEl.classList.remove('hidden');
  }

  public showFinish(
    elapsedSec: number,
    distanceM: number,
    topSpeedKmh: number,
    nearMisses: number,
    crashes: number
  ): void {
    this.finishScreen.classList.remove('hidden');
    const avgKmh = elapsedSec > 0.1 ? (distanceM / elapsedSec) * 3.6 : 0;
    const targetSec = distanceM / BLACK_PRINCE_PACE_MS;
    const deltaSec = elapsedSec - targetSec;

    this.finHeadline.textContent =
      deltaSec <= 0 ? 'FASTER THAN LE PRINCE NOIR (11:04)!' : 'FULL 35 KM RING COMPLETE';
    this.finTime.textContent = formatTime(elapsedSec);
    this.finAvg.textContent = `${Math.round(avgKmh)} km/h`;
    this.finTop.textContent = `${Math.round(topSpeedKmh)} km/h`;
    this.finNearMiss.textContent = String(nearMisses);
    this.finCrashes.textContent = String(crashes);
    this.finDelta.textContent = `${deltaSec >= 0 ? '+' : ''}${deltaSec.toFixed(1)}s`;
    this.finDelta.className = `f-val mono ${deltaSec <= 0 ? 'delta-ahead' : 'delta-behind'}`;
  }

  public showToast(msg: string, duration = 1.2): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove('hidden');
    this.toastTimer = duration;
  }

  public flashCrash(): void {
    this.vignetteEl.classList.add('crash-flash');
    this.crashFlashTimer = 0.45;
  }

  public update(
    dt: number,
    s: number,
    startS: number,
    elapsedSec: number,
    speedKmh: number,
    gear: number,
    tuck: number,
    nearMisses: number,
    inTunnel: boolean,
    worldX: number,
    worldZ: number,
    headingX: number,
    headingZ: number
  ): void {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastEl.classList.add('hidden');
    }

    if (this.crashFlashTimer > 0) {
      this.crashFlashTimer -= dt;
      if (this.crashFlashTimer <= 0) this.vignetteEl.classList.remove('crash-flash');
    }

    if (dt > 0.001) {
      const instFps = 1 / dt;
      this.fpsSmooth = this.fpsSmooth * 0.9 + instFps * 0.1;
    }

    // Throttle DOM mutations & minimap redraw to ~15 Hz (zero layout thrashing!)
    this.uiAccum += dt;
    if (this.uiAccum < 0.066) return;
    this.uiAccum = 0;

    const covered = Math.max(0, s - startS);
    const remaining = Math.max(0, this.spline.totalLength - s);
    const avgKmh = elapsedSec > 0.25 ? (covered / elapsedSec) * 3.6 : speedKmh;
    const targetSec = covered / BLACK_PRINCE_PACE_MS;
    const delta = elapsedSec - targetSec;

    this.timeEl.textContent = formatTime(elapsedSec);
    this.avgEl.textContent = `${Math.round(avgKmh)} km/h`;
    this.distEl.textContent = `${(remaining / 1000).toFixed(2)} km`;
    this.fpsEl.textContent = `${Math.round(this.fpsSmooth)} FPS`;

    this.deltaEl.textContent = `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}s`;
    this.deltaEl.className = `t-value mono ${delta <= 0 ? 'delta-ahead' : 'delta-behind'}`;

    this.tunnelBadge.classList.toggle('hidden', !inTunnel);

    this.speedEl.textContent = String(Math.round(speedKmh));
    this.gearEl.textContent = String(gear);
    this.nearMissEl.textContent = String(nearMisses);
    this.tuckInd.classList.toggle('active', tuck > 0.5);

    // Current / approaching Porte name around the full 35 km ring
    let label = this.data.portes[0]?.name ?? 'PORTE DE VINCENNES';
    for (const p of this.data.portes) {
      if (s >= p.s - 280) label = p.name;
    }
    this.locationEl.textContent = label;

    // Redraw minimap with live rider chevron
    const ctx = this.mapCtx;
    ctx.clearRect(0, 0, this.mapCanvas.width, this.mapCanvas.height);
    ctx.drawImage(this.mapBgCanvas, 0, 0);

    const [mx, my] = this.toMap(worldX, worldZ);
    const ang = Math.atan2(headingZ, headingX);
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(ang);
    ctx.fillStyle = '#ff5a1f';
    ctx.beginPath();
    ctx.moveTo(7, 0);
    ctx.lineTo(-5, -4.5);
    ctx.lineTo(-2.5, 0);
    ctx.lineTo(-5, 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenth = Math.floor((sec * 10) % 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenth}`;
}
