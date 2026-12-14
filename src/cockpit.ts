/**
 * High-performance photorealistic 1989 Suzuki GSX-R 1100 Tank-Cam Cockpit Overlay:
 * - Zero ctx.filter stalls (uses CSS filter ONLY when tunnel state changes!)
 * - Crisp alpha-cutout photograph (/textures/cockpit-gsxr.png) with ZERO windshield
 * - Live 60fps sweeping analog Tachometer & Speedometer needles aligned to exact dial centers
 */
export class BikeCockpit {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: HTMLImageElement;
  private loaded = false;
  private tunnelDim = 0;
  private lastCssBrightness = -1;

  // Measured exact dial centers in normalized coordinates of public/textures/cockpit-gsxr.png (1344x756)
  private readonly TACH = { nx: 0.4386, ny: 0.6772, nr: 0.0398 };
  private readonly SPEEDO = { nx: 0.5521, ny: 0.6561, nr: 0.0408 };
  private readonly SHIFT_LAMP = { nx: 0.4932, ny: 0.6035, nr: 0.0068 };

  // Pre-rendered static dial faces (drawn once on resize/tunnel change so per-frame only draws 2 needles!)
  private dialCacheCanvas: HTMLCanvasElement;
  private dialCacheReady = false;
  private dialCacheTunnel = false;
  private dialCacheMobile = false;
  private cachedDrawW = 0;
  private cachedDrawH = 0;
  private cachedMobileR = 0;

  constructor() {
    this.canvas = document.getElementById('cockpit-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d', { alpha: true })!;
    this.dialCacheCanvas = document.createElement('canvas');
    this.resize();

    this.img = new Image();
    this.img.src = './textures/cockpit-gsxr.png';
    this.img.onload = () => {
      this.loaded = true;
      this.dialCacheReady = false;
    };

    window.addEventListener('resize', () => this.resize());
  }

  public resize(): void {
    // Cap cockpit canvas DPR at 1.25 for crisp Retina visuals at negligible fill cost
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    this.canvas.width = Math.floor(window.innerWidth * dpr);
    this.canvas.height = Math.floor(window.innerHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dialCacheReady = false;
  }

  private rebuildStaticCache(drawW: number, drawH: number, inTunnel: boolean): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    // Only cache the lower 55% of the cockpit image (upper 45% is completely transparent!)
    const cropTop = Math.floor(drawH * 0.45);
    const cacheH = Math.ceil(drawH - cropTop);
    this.dialCacheCanvas.width = Math.ceil(drawW * dpr);
    this.dialCacheCanvas.height = Math.ceil(cacheH * dpr);

    const cctx = this.dialCacheCanvas.getContext('2d')!;
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cctx.clearRect(0, 0, drawW, cacheH);

    // Draw base cockpit photo offset upward by cropTop
    cctx.drawImage(this.img, 0, -cropTop, drawW, drawH);

    // Paint clean static dial faces directly into cache (done ONCE, not 60x/sec!)
    this.drawStaticDialFace(
      cctx,
      this.TACH.nx * drawW,
      this.TACH.ny * drawH - cropTop,
      this.TACH.nr * drawW,
      0,
      13,
      1,
      10.5,
      'x1000 r/min',
      true,
      inTunnel
    );
    this.drawStaticDialFace(
      cctx,
      this.SPEEDO.nx * drawW,
      this.SPEEDO.ny * drawH - cropTop,
      this.SPEEDO.nr * drawW,
      0,
      300,
      20,
      999,
      'km/h',
      false,
      inTunnel
    );

    this.cachedDrawW = drawW;
    this.cachedDrawH = drawH;
    this.dialCacheTunnel = inTunnel;
    this.dialCacheMobile = false;
    this.dialCacheReady = true;
  }

  private rebuildMobileCache(r: number, inTunnel: boolean): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const pad = Math.ceil(r * 0.28);
    const spacing = r * 2.16;
    const podW = Math.ceil(spacing + r * 2 + pad * 2);
    const podH = Math.ceil(r * 2 + pad * 2);

    this.dialCacheCanvas.width = Math.ceil(podW * dpr);
    this.dialCacheCanvas.height = Math.ceil(podH * dpr);

    const cctx = this.dialCacheCanvas.getContext('2d')!;
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cctx.clearRect(0, 0, podW, podH);

    const cy = pad + r;
    const tachX = podW * 0.5 - spacing * 0.5;
    const speedoX = podW * 0.5 + spacing * 0.5;

    // Sleek minimal dark GSX-R twin-bezel backing (tight around the two dials, open road everywhere else)
    cctx.save();
    cctx.fillStyle = 'rgba(10, 13, 18, 0.88)';
    cctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    cctx.lineWidth = 1.5;
    cctx.beginPath();
    cctx.arc(tachX, cy, r * 1.12, Math.PI * 0.5, Math.PI * 1.5);
    cctx.arc(speedoX, cy, r * 1.12, -Math.PI * 0.5, Math.PI * 0.5);
    cctx.closePath();
    cctx.fill();
    cctx.stroke();
    cctx.restore();

    this.drawStaticDialFace(cctx, tachX, cy, r, 0, 13, 1, 10.5, 'x1000', true, inTunnel);
    this.drawStaticDialFace(cctx, speedoX, cy, r, 0, 300, 20, 999, 'km/h', false, inTunnel);

    this.cachedDrawW = podW;
    this.cachedDrawH = podH;
    this.cachedMobileR = r;
    this.dialCacheTunnel = inTunnel;
    this.dialCacheMobile = true;
    this.dialCacheReady = true;
  }

  public update(
    dt: number,
    rpm: number,
    speedKmh: number,
    gear: number,
    steerInput: number,
    leanAngle: number,
    tuck: number,
    pitchOffset: number,
    inTunnel: boolean,
    nowMs: number
  ): void {
    const ctx = this.ctx;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    ctx.clearRect(0, 0, vw, vh);

    this.tunnelDim += ((inTunnel ? 1 : 0) - this.tunnelDim) * Math.min(1, dt * 6);

    const isMobile =
      window.matchMedia('(pointer: coarse)').matches || vw <= 760 || vh <= 500;
    const wantTunnelDial = this.tunnelDim > 0.4;

    if (isMobile) {
      // Compact mobile twin-gauge cluster tucked at bottom center & cropped cleanly at bottom edge
      if (this.lastCssBrightness !== 1) {
        this.lastCssBrightness = 1;
        this.canvas.style.filter = '';
      }

      const r = Math.round(Math.max(28, Math.min(44, Math.min(vw * 0.095, vh * 0.105))));
      if (
        !this.dialCacheReady ||
        !this.dialCacheMobile ||
        Math.abs(r - this.cachedMobileR) > 1 ||
        wantTunnelDial !== this.dialCacheTunnel
      ) {
        this.rebuildMobileCache(r, wantTunnelDial);
      }

      const podW = this.cachedDrawW;
      const podH = this.cachedDrawH;
      const spacing = r * 2.16;
      const pad = Math.ceil(r * 0.28);
      const cy = pad + r;
      const tachX = podW * 0.5 - spacing * 0.5;
      const speedoX = podW * 0.5 + spacing * 0.5;

      const speedNorm = Math.min(1, speedKmh / 250);
      const vibX = Math.sin(nowMs * 0.068) * 0.8 * speedNorm;
      const vibY = Math.cos(nowMs * 0.091) * 0.8 * speedNorm;
      const roll = steerInput * 0.02 + leanAngle * 0.035;

      // Anchor so the bottom ~22% of the gauge pod is cut off cleanly at the bottom edge of the screen!
      const anchorX = vw * 0.5 - steerInput * 6 + vibX;
      const anchorY = vh - r * 0.78 + tuck * 8 + vibY;

      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.rotate(roll);
      ctx.translate(-podW * 0.5, -cy);

      ctx.drawImage(this.dialCacheCanvas, 0, 0, podW, podH);

      // Digital Gear indicator inside tachometer
      ctx.fillStyle = '#090a0c';
      ctx.fillRect(tachX - r * 0.17, cy + r * 0.28, r * 0.34, r * 0.30);
      ctx.fillStyle = '#ff6a2b';
      ctx.font = `900 ${Math.max(9, Math.round(r * 0.27))}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(gear), tachX, cy + r * 0.44);

      this.drawNeedle(ctx, tachX, cy, r, 0, 13, rpm / 1000);
      this.drawNeedle(ctx, speedoX, cy, r, 0, 300, speedKmh);

      // Red shift lamp centered between top of the two gauges
      if (rpm > 10300) {
        ctx.beginPath();
        ctx.arc(podW * 0.5, cy - r * 0.72, Math.max(3.5, r * 0.11), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 50, 24, 0.95)';
        ctx.fill();
      }

      ctx.restore();
      return;
    }

    if (!this.loaded) return;

    // Use lightweight GPU CSS filter ONLY when brightness actually changes noticeably
    const bVal = Math.round((0.96 - this.tunnelDim * 0.34) * 20) / 20;
    if (bVal !== this.lastCssBrightness) {
      this.lastCssBrightness = bVal;
      this.canvas.style.filter = bVal < 0.95 ? `brightness(${bVal})` : '';
    }

    const aspect = this.img.naturalWidth / this.img.naturalHeight;
    const drawW = Math.max(vw * 0.96, vh * aspect * 0.86);
    const drawH = drawW / aspect;

    if (
      !this.dialCacheReady ||
      this.dialCacheMobile ||
      Math.abs(drawW - this.cachedDrawW) > 2 ||
      wantTunnelDial !== this.dialCacheTunnel
    ) {
      this.rebuildStaticCache(drawW, drawH, wantTunnelDial);
    }

    const speedNorm = Math.min(1, speedKmh / 250);
    const vibX = Math.sin(nowMs * 0.068) * 1.4 * speedNorm;
    const vibY = Math.cos(nowMs * 0.091) * 1.6 * speedNorm;
    const scale = 1.0 + tuck * 0.075;
    const shiftX = -steerInput * 14 + vibX;
    const baseY = vh - drawH * 0.90;
    const shiftY = baseY + tuck * 28 + pitchOffset * 240 + vibY;
    const roll = steerInput * 0.025 + leanAngle * 0.04;

    const cropTop = Math.floor(drawH * 0.45);
    const cacheH = Math.ceil(drawH - cropTop);

    ctx.save();
    ctx.translate(vw * 0.5 + shiftX, shiftY + drawH * 0.78);
    ctx.rotate(roll);
    ctx.scale(scale, scale);
    ctx.translate(-drawW * 0.5, -drawH * 0.78);

    // Single fast blit of pre-rendered cockpit + static dial faces!
    ctx.drawImage(this.dialCacheCanvas, 0, cropTop, drawW, cacheH);

    // Draw dynamic Gear digit + 2 sweeping needles + shift lamp (microsecond cost!)
    const tachX = this.TACH.nx * drawW;
    const tachY = this.TACH.ny * drawH;
    const tachR = this.TACH.nr * drawW;

    ctx.fillStyle = '#090a0c';
    ctx.fillRect(tachX - tachR * 0.15, tachY + tachR * 0.30, tachR * 0.30, tachR * 0.28);
    ctx.fillStyle = '#ff6a2b';
    ctx.font = `900 ${Math.max(8, Math.round(tachR * 0.23))}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(gear), tachX, tachY + tachR * 0.445);

    this.drawNeedle(ctx, tachX, tachY, tachR, 0, 13, rpm / 1000);
    this.drawNeedle(
      ctx,
      this.SPEEDO.nx * drawW,
      this.SPEEDO.ny * drawH,
      this.SPEEDO.nr * drawW,
      0,
      300,
      speedKmh
    );

    if (rpm > 10300) {
      const lampX = this.SHIFT_LAMP.nx * drawW;
      const lampY = this.SHIFT_LAMP.ny * drawH;
      const lampR = this.SHIFT_LAMP.nr * drawW;
      ctx.beginPath();
      ctx.arc(lampX, lampY, lampR * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 50, 24, 0.92)';
      ctx.fill();
    }

    ctx.restore();
  }

  private drawNeedle(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    minVal: number,
    maxVal: number,
    value: number
  ): void {
    const startAng = Math.PI * 0.72;
    const span = Math.PI * 1.52;
    const clamped = Math.max(minVal, Math.min(maxVal, value));
    const nAng = startAng + ((clamped - minVal) / (maxVal - minVal)) * span;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(nAng);
    ctx.fillStyle = '#ff4b1f';
    ctx.beginPath();
    ctx.moveTo(-r * 0.22, -r * 0.042);
    ctx.lineTo(r * 0.84, -r * 0.016);
    ctx.lineTo(r * 0.84, r * 0.016);
    ctx.lineTo(-r * 0.22, r * 0.042);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.14, 0, Math.PI * 2);
    ctx.fillStyle = '#181b20';
    ctx.fill();
  }

  private drawStaticDialFace(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    minVal: number,
    maxVal: number,
    majorStep: number,
    redlineStart: number,
    unitLabel: string,
    isTach: boolean,
    inTunnel: boolean
  ): void {
    const bgGrad = ctx.createRadialGradient(cx - r * 0.2, cy - r * 0.2, r * 0.1, cx, cy, r);
    bgGrad.addColorStop(0, inTunnel ? '#1e2128' : '#262a31');
    bgGrad.addColorStop(1, '#101216');

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
    ctx.lineWidth = Math.max(1.5, r * 0.05);
    ctx.stroke();

    const numColor = inTunnel ? '#ffdca8' : '#eceff3';
    const startAng = Math.PI * 0.72;
    const span = Math.PI * 1.52;

    if (isTach) {
      const a0 = startAng + ((redlineStart - minVal) / (maxVal - minVal)) * span;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.85, a0, startAng + span);
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = r * 0.11;
      ctx.stroke();
    }

    const minorCount = isTach ? (maxVal - minVal) * 2 : (maxVal - minVal) / 10;
    for (let i = 0; i <= minorCount; i++) {
      const frac = i / minorCount;
      const v = minVal + frac * (maxVal - minVal);
      const isMajor = Math.abs(v % majorStep) < 0.01;
      const ang = startAng + frac * span;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);

      const inner = r * (isMajor ? 0.76 : 0.83);
      const outer = r * 0.93;
      ctx.beginPath();
      ctx.moveTo(cx + cos * inner, cy + sin * inner);
      ctx.lineTo(cx + cos * outer, cy + sin * outer);
      ctx.strokeStyle = v >= redlineStart ? '#ff4438' : numColor;
      ctx.lineWidth = isMajor ? Math.max(1.4, r * 0.032) : Math.max(0.8, r * 0.016);
      ctx.stroke();

      if (isMajor && (isTach || v % 40 === 0 || v === 20)) {
        ctx.fillStyle = v >= redlineStart ? '#ff4e42' : numColor;
        const fontPx = Math.max(7, Math.round(r * (isTach ? 0.21 : 0.17)));
        ctx.font = `700 ${fontPx}px -apple-system, Helvetica, Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(Math.round(v)), cx + cos * (r * 0.60), cy + sin * (r * 0.60));
      }
    }

    if (!isTach) {
      const ow = r * 0.62;
      const oh = r * 0.21;
      ctx.fillStyle = '#07080a';
      ctx.fillRect(cx - ow / 2, cy + r * 0.25, ow, oh);
      ctx.fillStyle = '#d4d8de';
      ctx.font = `700 ${Math.max(7, Math.round(r * 0.15))}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('019894', cx, cy + r * 0.355);
    }

    ctx.fillStyle = 'rgba(215, 222, 232, 0.72)';
    ctx.font = `600 ${Math.max(6, Math.round(r * 0.13))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(unitLabel, cx, cy - r * 0.22);

    const glare = ctx.createLinearGradient(cx - r, cy - r, cx + r * 0.5, cy + r * 0.5);
    glare.addColorStop(0, 'rgba(255,255,255,0.14)');
    glare.addColorStop(0.42, 'rgba(255,255,255,0.02)');
    glare.addColorStop(0.45, 'rgba(255,255,255,0)');
    ctx.fillStyle = glare;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.96, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }
}
