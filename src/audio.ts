/**
 * Procedural Web Audio synthesizer for an 1100cc inline-4 superbike (1989 GSX-R style):
 * - Multi-harmonic inline-4 engine scream mapped to live RPM + throttle load
 * - Speed-scaled aerodynamic wind rush (muffles when tucked behind windscreen)
 * - Tunnel acoustic resonance/reverb automatically engaged inside OSM tunnels
 * - Doppler passing whoosh when lane-splitting close past traffic
 * - Crash impact sound
 */
export class BikeAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscHarmonic: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;

  private tunnelWetGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private started = false;

  public init(): void {
    if (this.started) {
      if (this.ctx?.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.42;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Create shared white/pink noise buffer for wind & passing whooshes
    const bufLen = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.18) * 1.4;
    }
    this.noiseBuffer = noiseBuf;

    // --- Inline-4 Engine Synth ---
    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 420;
    engineFilter.Q.value = 3.2;

    // Warm exhaust saturation waveshaper
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = Math.tanh(x * 2.4);
    }
    shaper.curve = curve;

    const engineGain = ctx.createGain();
    engineGain.gain.value = 0.18;

    const oscPrimary = ctx.createOscillator();
    oscPrimary.type = 'sawtooth';
    oscPrimary.frequency.value = 55;

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = 'triangle';
    oscHarmonic.frequency.value = 110;

    const oscSub = ctx.createOscillator();
    oscSub.type = 'sawtooth';
    oscSub.frequency.value = 27.5;

    const subGain = ctx.createGain();
    subGain.gain.value = 0.45;
    const harmGain = ctx.createGain();
    harmGain.gain.value = 0.55;

    oscPrimary.connect(shaper);
    oscHarmonic.connect(harmGain);
    harmGain.connect(shaper);
    oscSub.connect(subGain);
    subGain.connect(shaper);

    shaper.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(master);

    // --- Tunnel Acoustic Delay/Reverb Feedback Loop ---
    const delay1 = ctx.createDelay(0.4);
    delay1.delayTime.value = 0.068;
    const delay2 = ctx.createDelay(0.4);
    delay2.delayTime.value = 0.115;
    const tunnelBand = ctx.createBiquadFilter();
    tunnelBand.type = 'bandpass';
    tunnelBand.frequency.value = 680;
    tunnelBand.Q.value = 1.1;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.46;
    const tunnelWet = ctx.createGain();
    tunnelWet.gain.value = 0.0;

    engineGain.connect(delay1);
    delay1.connect(tunnelBand);
    tunnelBand.connect(delay2);
    delay2.connect(feedback);
    feedback.connect(delay1);
    tunnelBand.connect(tunnelWet);
    tunnelWet.connect(master);

    // --- Aerodynamic Wind Rush ---
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = noiseBuf;
    windSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 450;
    windFilter.Q.value = 0.85;

    const windGain = ctx.createGain();
    windGain.gain.value = 0.0;

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);

    oscPrimary.start();
    oscHarmonic.start();
    oscSub.start();
    windSrc.start();

    this.oscPrimary = oscPrimary;
    this.oscHarmonic = oscHarmonic;
    this.oscSub = oscSub;
    this.engineFilter = engineFilter;
    this.engineGain = engineGain;
    this.windFilter = windFilter;
    this.windGain = windGain;
    this.tunnelWetGain = tunnelWet;
    this.started = true;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
    return this.muted;
  }

  public update(
    rpm: number,
    speedKmh: number,
    throttle: number,
    tuck: number,
    inTunnel: boolean
  ): void {
    if (!this.started || !this.ctx || !this.oscPrimary || !this.oscHarmonic || !this.oscSub) return;

    const now = this.ctx.currentTime;
    // Inline-4 firing frequency: 2 firing events per revolution -> rpm / 30 Hz
    const firingHz = Math.max(32, (rpm / 60) * 2.0);
    this.oscPrimary.frequency.setTargetAtTime(firingHz, now, 0.025);
    this.oscHarmonic.frequency.setTargetAtTime(firingHz * 2.01, now, 0.025);
    this.oscSub.frequency.setTargetAtTime(firingHz * 0.5, now, 0.025);

    // Open up exhaust filter aggressively under throttle & high RPM
    const cutoff = 260 + (rpm / 12000) * 1950 + throttle * 750;
    this.engineFilter!.frequency.setTargetAtTime(cutoff, now, 0.03);

    const engVol = 0.11 + (rpm / 12000) * 0.16 + throttle * 0.09;
    this.engineGain!.gain.setTargetAtTime(engVol, now, 0.03);

    // Wind noise grows quadratically above 60 km/h, softens when tucked behind windscreen
    const normSpeed = Math.max(0, (speedKmh - 45) / 220);
    const windVol = Math.min(0.45, normSpeed * normSpeed * 0.42 * (1 - tuck * 0.32));
    this.windGain!.gain.setTargetAtTime(windVol, now, 0.05);
    this.windFilter!.frequency.setTargetAtTime(280 + normSpeed * 980 * (1 - tuck * 0.25), now, 0.05);

    // Tunnel echo swell!
    this.tunnelWetGain!.gain.setTargetAtTime(inTunnel ? 0.55 : 0.0, now, 0.12);
  }

  /**
   * Short crisp Doppler "whoosh" when blasting past a car closely.
   */
  public playPassWhoosh(relativeSpeedKmh: number, pan = 0): void {
    if (!this.started || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.6;
    const peakFreq = 350 + Math.min(900, relativeSpeedKmh * 3.5);
    filter.frequency.setValueAtTime(peakFreq * 1.4, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.24);

    const gain = this.ctx.createGain();
    const amp = Math.min(0.48, 0.14 + (relativeSpeedKmh / 200) * 0.34);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-0.85, Math.min(0.85, pan));

    src.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain);

    src.start(now);
    src.stop(now + 0.3);
  }

  public playCrash(): void {
    if (!this.started || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    // Low thud
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.35);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(0.65, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(og);
    og.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.4);

    // Metallic scrape noise
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 900;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.5, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.48);
  }
}
