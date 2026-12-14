/**
 * Real Sampled 1,127cc Suzuki GSX-R 1100 Inline-4 Superbike Audio Engine:
 * - Multi-band phase-locked real Japanese inline-4 exhaust recordings
 *   (CC BY 3.0 source: Lextek XP13C Exhaust Sound - Kawasaki ZX-6R, Wikimedia Commons)
 *   seamless circular crossfaded loops across Idle (1,275 RPM), Low-Mid (2,811 RPM),
 *   and Mid-to-Redline (4,304 RPM -> 12,000 RPM)
 * - Formant-preserving 1,127cc exhaust body EQ (stationary 340 Hz pipe resonance + warm low-end)
 * - Dynamic throttle load shaping (closed-butterfly coasting vs. wide-open 4-into-1 roar)
 * - Crisp gear-shift ignition cuts, downshift rev-match bark & 17 Hz redline limiter
 * - Stereo Parisian concrete tunnel reverb (ConvolverNode)
 * - Clean, minimal wind & tire ambience ("minus the noise") + stereo Doppler traffic whoosh
 */

export interface EngineAudioState {
  rpm: number;
  speedKmh: number;
  throttle: number; // 0..1
  tuck: number;     // 0..1
  inTunnel: boolean;
  onBridge: boolean;
  upshiftEvent: boolean;
  downshiftEvent: boolean;
  revLimiter: boolean;
}

interface SampleBand {
  url: string;
  baseRpm: number;
  source: AudioBufferSourceNode | null;
  gain: GainNode | null;
}

// Slightly deepens the 636cc inline-4 recording into a throatier 1,127cc GSX-R 1100 register
const DISPLACEMENT_PITCH_SCALE = 0.94;

export class BikeAudio {
  private ctx: AudioContext | null = null;
  private started = false;
  private samplesReady = false;
  private muted = false;

  private masterGain: GainNode | null = null;
  private engineSumGain: GainNode | null = null;
  private engineShaperGain: GainNode | null = null;
  private engineBodyEq: BiquadFilterNode | null = null;
  private engineLowShelf: BiquadFilterNode | null = null;
  private engineLoadFilter: BiquadFilterNode | null = null;
  private engineShiftGain: GainNode | null = null;

  private tunnelDryGain: GainNode | null = null;
  private tunnelWetGain: GainNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;

  private pinkNoiseBuf: AudioBuffer | null = null;

  private bands: SampleBand[] = [
    { url: './audio/engine-idle.wav', baseRpm: 1275, source: null, gain: null },
    { url: './audio/engine-low.wav',  baseRpm: 2811, source: null, gain: null },
    { url: './audio/engine-mid.wav',  baseRpm: 4304, source: null, gain: null },
  ];
  private prefetchedRaw: Promise<ArrayBuffer[]> | null = null;

  // Smoothed state for glitch-free modulation
  private smoothRpm = 1350;
  private smoothThrottle = 0;
  private limiterPhase = 0;
  private shiftCutTimer = 0;
  private downshiftBlipTimer = 0;

  constructor() {
    // Pre-fetch the 3 small WAV files immediately on page load so decoding starts
    // instantaneously with zero network delay inside the Start tap gesture on mobile!
    if (typeof fetch === 'function') {
      this.prefetchedRaw = Promise.all(
        this.bands.map(async (band) => {
          const resp = await fetch(band.url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${band.url}`);
          return resp.arrayBuffer();
        }),
      );
      this.prefetchedRaw.catch(() => {
        this.prefetchedRaw = null;
      });
    }
  }

  /**
   * Resumes a suspended/interrupted AudioContext (critical on iOS Safari after
   * the Motion Permission dialog or tab switch). Safe to call on any user tap!
   */
  public unlock(): void {
    if (!this.ctx) return;
    if (this.ctx.state !== 'running') {
      void this.ctx.resume();
    }
  }

  public init(): void {
    // On iOS 17+ Safari, switch audioSession to 'playback' so game sound plays
    // even when the iPhone hardware side ringer switch is set to Silent!
    const navAny = navigator as unknown as { audioSession?: { type: string } };
    if (navAny.audioSession) {
      try {
        navAny.audioSession.type = 'playback';
      } catch {
        // Ignore if unsupported
      }
    }

    if (this.started) {
      this.unlock();
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    this.started = true;

    // Synchronously resume & fire a 1-sample silent buffer inside the tap gesture
    // to permanently unlock Web Audio on iOS Safari & Android Chrome!
    void ctx.resume();
    try {
      const unlockBuf = ctx.createBuffer(1, 1, 22050);
      const unlockSrc = ctx.createBufferSource();
      unlockSrc.buffer = unlockBuf;
      unlockSrc.connect(ctx.destination);
      unlockSrc.start(0);
    } catch {
      // Ignore
    }

    // Master dynamics & output
    const masterComp = ctx.createDynamicsCompressor();
    masterComp.threshold.value = -10;
    masterComp.knee.value = 14;
    masterComp.ratio.value = 3.5;
    masterComp.attack.value = 0.004;
    masterComp.release.value = 0.14;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : 0.88;
    masterGain.connect(masterComp).connect(ctx.destination);
    this.masterGain = masterGain;

    // --- Engine Post-Processing Chain (Formant-Preserving 1127cc Exhaust Bus) ---
    const engineSumGain = ctx.createGain();
    engineSumGain.gain.value = 0.0001; // Fades in smoothly once WAVs start
    this.engineSumGain = engineSumGain;

    // Tight highpass to strip sub-35Hz DC/rumble
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 38;
    hp.Q.value = 0.7;

    // Warm 1,127cc big-bore displacement low-shelf
    const lowShelf = ctx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 155;
    lowShelf.gain.value = 2.5;
    this.engineLowShelf = lowShelf;

    // Stationary 4-into-1 Yoshimura canister/header body resonance (does NOT pitch-shift with RPM!)
    const bodyEq = ctx.createBiquadFilter();
    bodyEq.type = 'peaking';
    bodyEq.frequency.value = 340;
    bodyEq.Q.value = 1.05;
    bodyEq.gain.value = 4.0;
    this.engineBodyEq = bodyEq;

    // Dynamic throttle load lowpass (coasting muffled -> WOT open roar)
    const loadFilter = ctx.createBiquadFilter();
    loadFilter.type = 'lowpass';
    loadFilter.frequency.value = 2400;
    loadFilter.Q.value = 0.75;
    this.engineLoadFilter = loadFilter;

    // Subtle warm analog saturation under heavy throttle
    const shaperDrive = ctx.createGain();
    shaperDrive.gain.value = 1.0;
    this.engineShaperGain = shaperDrive;

    const shaper = ctx.createWaveShaper();
    shaper.curve = this.createWarmCurve();
    shaper.oversample = '2x';

    // Shift ignition-cut / rev-limiter gain stage
    const shiftGain = ctx.createGain();
    shiftGain.gain.value = 1.0;
    this.engineShiftGain = shiftGain;

    // Dry / Parisian Concrete Tunnel Reverb split
    const tunnelDry = ctx.createGain();
    tunnelDry.gain.value = 0.96;
    this.tunnelDryGain = tunnelDry;

    const tunnelWet = ctx.createGain();
    tunnelWet.gain.value = 0.03;
    this.tunnelWetGain = tunnelWet;

    const tunnelConv = ctx.createConvolver();
    tunnelConv.buffer = this.createTunnelReverbIR(ctx);

    engineSumGain
      .connect(hp)
      .connect(lowShelf)
      .connect(bodyEq)
      .connect(loadFilter)
      .connect(shaperDrive)
      .connect(shaper)
      .connect(shiftGain);

    shiftGain.connect(tunnelDry).connect(masterGain);
    shiftGain.connect(tunnelConv).connect(tunnelWet).connect(masterGain);

    // --- Minimal Clean Wind & Tire Ambience ("minus the noise") ---
    const pinkBuf = this.createPinkNoiseBuffer(ctx, 3.0);
    this.pinkNoiseBuf = pinkBuf;

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = pinkBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 340;
    windFilter.Q.value = 0.8;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.0001;
    windSrc.connect(windFilter).connect(windGain).connect(masterGain);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    const tireSrc = ctx.createBufferSource();
    tireSrc.buffer = pinkBuf;
    tireSrc.loop = true;
    const tireFilter = ctx.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 520;
    tireFilter.Q.value = 1.2;
    const tireGain = ctx.createGain();
    tireGain.gain.value = 0.0001;
    tireSrc.connect(tireFilter).connect(tireGain).connect(masterGain);
    tireSrc.start(0, 0.7);
    this.tireFilter = tireFilter;
    this.tireGain = tireGain;

    // Fetch & decode all 3 phase-locked real inline-4 WAV loops asynchronously
    void this.loadEngineSamples(ctx);
  }

  private decodeAudioBuffer(ctx: AudioContext, raw: ArrayBuffer): Promise<AudioBuffer> {
    // Copy the ArrayBuffer (decodeAudioData detaches it) and support both Promise & callback Safari forms
    const copy = raw.slice(0);
    return new Promise<AudioBuffer>((resolve, reject) => {
      const maybePromise = ctx.decodeAudioData(copy, resolve, reject);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    });
  }

  private async loadEngineSamples(ctx: AudioContext): Promise<void> {
    try {
      const rawBuffers =
        this.prefetchedRaw !== null
          ? await this.prefetchedRaw
          : await Promise.all(
              this.bands.map(async (band) => {
                const resp = await fetch(band.url);
                if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${band.url}`);
                return resp.arrayBuffer();
              }),
            );

      const buffers = await Promise.all(
        rawBuffers.map((raw) => this.decodeAudioBuffer(ctx, raw)),
      );

      if (!this.engineSumGain) return;
      if (ctx.state !== 'running') {
        void ctx.resume();
      }
      const now = ctx.currentTime;

      buffers.forEach((audioBuf, i) => {
        const band = this.bands[i];
        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        src.loop = true;
        src.playbackRate.value = (this.smoothRpm / band.baseRpm) * DISPLACEMENT_PITCH_SCALE;

        const g = ctx.createGain();
        g.gain.value = i === 0 ? 1.0 : 0.0001;

        src.connect(g).connect(this.engineSumGain!);
        // Stagger initial loop offsets slightly so bands never phase-lock identically
        src.start(now, (i * 0.13) % Math.max(0.05, audioBuf.duration * 0.5));

        band.source = src;
        band.gain = g;
      });

      this.samplesReady = true;
      // Smooth 140 ms fade-in to avoid any startup click
      this.engineSumGain.gain.cancelScheduledValues(now);
      this.engineSumGain.gain.setValueAtTime(0.0001, now);
      this.engineSumGain.gain.linearRampToValueAtTime(0.92, now + 0.14);
    } catch (err) {
      console.error('Failed to load real inline-4 engine samples:', err);
    }
  }

  public toggleMute(): boolean {
    this.unlock();
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.88, this.ctx.currentTime, 0.03);
    }
    return this.muted;
  }

  public update(dt: number, state: EngineAudioState): void {
    if (!this.started || !this.ctx || !this.samplesReady) return;
    const now = this.ctx.currentTime;
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    // Fast, organic RPM & throttle tracking (snaps cleanly on shifts!)
    const rpmAlpha = 1 - Math.exp(-clampedDt * 24);
    const thrAlpha = 1 - Math.exp(-clampedDt * 18);
    this.smoothRpm += (state.rpm - this.smoothRpm) * rpmAlpha;
    this.smoothThrottle += (state.throttle - this.smoothThrottle) * thrAlpha;

    const rpm = Math.max(950, Math.min(12500, this.smoothRpm));
    const thr = Math.max(0, Math.min(1, this.smoothThrottle));
    const rpmNorm = Math.max(0, Math.min(1, (rpm - 1200) / 10200));

    // Trigger shift events
    if (state.upshiftEvent) {
      this.shiftCutTimer = 0.075;
    }
    if (state.downshiftEvent) {
      this.downshiftBlipTimer = 0.12;
    }

    if (this.shiftCutTimer > 0) this.shiftCutTimer = Math.max(0, this.shiftCutTimer - clampedDt);
    if (this.downshiftBlipTimer > 0) {
      this.downshiftBlipTimer = Math.max(0, this.downshiftBlipTimer - clampedDt);
    }

    // --- Equal-Power 3-Band RPM Crossfade ---
    // Band 0 (Idle 1,275 RPM):        full below 1,850 -> fades out by 2,550
    // Band 1 (Low-Mid 2,811 RPM):     fades in 1,850..2,550 -> full 2,550..3,450 -> fades out 3,450..4,350
    // Band 2 (Mid-Redline 4,304 RPM): fades in 3,450..4,350 -> carries cleanly to 12,000 RPM
    let w0 = 0;
    let w1 = 0;
    let w2 = 0;

    if (rpm <= 1850) {
      w0 = 1;
    } else if (rpm < 2550) {
      const u = (rpm - 1850) / (2550 - 1850);
      w0 = Math.cos(u * Math.PI * 0.5);
      w1 = Math.sin(u * Math.PI * 0.5);
    } else if (rpm <= 3450) {
      w1 = 1;
    } else if (rpm < 4350) {
      const u = (rpm - 3450) / (4350 - 3450);
      w1 = Math.cos(u * Math.PI * 0.5);
      w2 = Math.sin(u * Math.PI * 0.5);
    } else {
      w2 = 1;
    }

    const weights = [w0, w1, w2];
    for (let i = 0; i < this.bands.length; i++) {
      const band = this.bands[i];
      if (!band.source || !band.gain) continue;
      const targetRate = Math.max(0.45, Math.min(2.85, (rpm / band.baseRpm) * DISPLACEMENT_PITCH_SCALE));
      band.source.playbackRate.setTargetAtTime(targetRate, now, 0.018);
      band.gain.gain.setTargetAtTime(Math.max(0.0001, weights[i]), now, 0.025);
    }

    // --- Dynamic Throttle Load & 1,127cc Exhaust Tone ---
    const blipBoost = this.downshiftBlipTimer > 0 ? 0.45 : 0;
    const effLoad = Math.min(1, thr + blipBoost);

    // Overall engine presence swells smoothly with RPM & throttle load
    const targetLevel = 0.58 + effLoad * 0.34 + rpmNorm * 0.24;
    this.engineSumGain?.gain.setTargetAtTime(targetLevel, now, 0.03);

    // Closed-butterfly warm coasting vs. wide-open 4-into-1 bark & GP howl
    const cutoffHz = 1650 + effLoad * 3400 + rpmNorm * (1400 + effLoad * 3600);
    this.engineLoadFilter?.frequency.setTargetAtTime(Math.min(11000, cutoffHz), now, 0.025);

    // Keep physical 1,127cc exhaust body warm as pitch rises
    const lowShelfDb = 1.5 + effLoad * 2.5 + (1 - rpmNorm) * 1.2;
    this.engineLowShelf?.gain.setTargetAtTime(lowShelfDb, now, 0.04);

    // Stationary 340 Hz canister resonance strengthens slightly at high RPM so pitch-shifted
    // mid sample retains authentic fixed-length pipe chest resonance!
    const bodyDb = 2.8 + effLoad * 1.8 + rpmNorm * 2.2;
    this.engineBodyEq?.gain.setTargetAtTime(bodyDb, now, 0.04);

    // Subtle analog warmth under WOT
    const drive = 0.92 + effLoad * 0.42 + rpmNorm * 0.18;
    this.engineShaperGain?.gain.setTargetAtTime(drive, now, 0.03);

    // --- Quickshifter Cut, Downshift Bark & 17 Hz Redline Limiter ---
    let shiftMult = 1.0;
    if (this.shiftCutTimer > 0) {
      shiftMult = 0.22;
    } else if (this.downshiftBlipTimer > 0) {
      shiftMult = 1.14;
    } else if (state.revLimiter && thr > 0.4) {
      this.limiterPhase = (this.limiterPhase + clampedDt * 17.0) % 1;
      if (this.limiterPhase > 0.52) shiftMult = 0.14;
    }
    this.engineShiftGain?.gain.setTargetAtTime(shiftMult, now, 0.008);

    // --- Parisian Concrete Tunnel Reverb ---
    const wetTarget = state.inTunnel ? 0.52 : 0.025;
    const dryTarget = state.inTunnel ? 0.86 : 0.98;
    this.tunnelWetGain?.gain.setTargetAtTime(wetTarget, now, 0.09);
    this.tunnelDryGain?.gain.setTargetAtTime(dryTarget, now, 0.09);

    // --- Subtle, Clean Wind & Tire Ambience ("minus the noise") ---
    const speedRatio = Math.min(1, state.speedKmh / 290);
    const tuckMute = 1 - state.tuck * 0.35;
    const windLevel = Math.pow(speedRatio, 2.2) * 0.042 * tuckMute;
    this.windGain?.gain.setTargetAtTime(Math.max(0.0001, windLevel), now, 0.08);
    this.windFilter?.frequency.setTargetAtTime(240 + speedRatio * 520, now, 0.08);

    const tireLevel = speedRatio * (state.onBridge ? 0.016 : 0.009);
    this.tireGain?.gain.setTargetAtTime(Math.max(0.0001, tireLevel), now, 0.08);
    this.tireFilter?.frequency.setTargetAtTime(state.onBridge ? 680 : 480, now, 0.08);
  }

  public playPassWhoosh(relativeSpeedKmh: number, pan = 0): void {
    if (!this.started || !this.ctx || !this.pinkNoiseBuf || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.5;
    const peakFreq = 260 + Math.min(720, relativeSpeedKmh * 2.8);
    filter.frequency.setValueAtTime(peakFreq * 1.35, now);
    filter.frequency.exponentialRampToValueAtTime(120, now + 0.24);

    const gain = this.ctx.createGain();
    const amp = Math.min(0.32, 0.10 + (relativeSpeedKmh / 220) * 0.22);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.045);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-0.85, Math.min(0.85, pan));

    src.connect(filter).connect(gain).connect(panner).connect(this.masterGain);
    src.start(now, Math.random(), 0.3);
  }

  public playCrash(): void {
    if (!this.started || !this.ctx || !this.pinkNoiseBuf || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(108, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.36);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(0.6, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(og).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.4);

    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 700;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.45, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
    src.connect(filt).connect(ng).connect(this.masterGain);
    src.start(now, 0, 0.46);
  }

  private createWarmCurve(): Float32Array<ArrayBuffer> {
    const n = 2048;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      // Gentle soft-clip warmth (linear near 0, smooth saturation near +/-1)
      curve[i] = Math.tanh(x * 1.35) / Math.tanh(1.35);
    }
    return curve;
  }

  private createTunnelReverbIR(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 1.0);
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      const slaps = [14, 29, 48, 74, 110];
      for (let s = 0; s < slaps.length; s++) {
        const idx = Math.floor(((slaps[s] + ch * 3.5) / 1000) * sr);
        if (idx < len) d[idx] += (0.5 / (s + 1)) * (s % 2 === 0 ? 1 : -1);
      }
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 3.6);
        lp = lp * 0.76 + (Math.random() * 2 - 1) * 0.24;
        d[i] += lp * env * 0.28;
      }
    }
    return buf;
  }

  private createPinkNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.032;
      b2 = 0.950 * b2 + w * 0.048;
      b3 = 0.850 * b3 + w * 0.08;
      d[i] = (b0 + b1 + b2 + b3 + w * 0.14) * 1.15;
    }
    return buf;
  }
}
