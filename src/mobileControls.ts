import { BikeInput } from './bikePhysics';

export interface MobileControlCallbacks {
  onMute: () => void;
  onVhs: () => void;
  onReset: () => void;
  onToast: (msg: string, durationSec?: number) => void;
  onUnlockAudio?: () => void;
}

interface MotionPermissionCtor {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

/**
 * Mobile touch & gimbal-lock-free gravity tilt-steering controller:
 * - Primary: DeviceMotionEvent.accelerationIncludingGravity (true 3D gravity vector -> ZERO gimbal lock
 *   even when holding the phone upright at 60–90°, ZERO pitch coupling, auto-detects iOS vs Android sign!)
 * - Fallback: DeviceOrientationEvent if a browser lacks devicemotion
 * - Requests iOS 13+ sensor permission synchronously inside the Start tap gesture
 * - Shows a live center tilt bar so the rider gets instant visual lean feedback
 * - Automatic fallback to on-screen ◀ / ▶ buttons when tilt is toggled off or sensor is unavailable
 */
export class MobileControls {
  private readonly rootEl = document.getElementById('mobile-controls')!;
  private readonly steerFallbackEl = document.getElementById('mob-steer-pad')!;
  private readonly tiltBarEl = document.getElementById('mob-tilt-bar')!;
  private readonly tiltDotEl = document.getElementById('mob-tilt-dot')!;
  private readonly gasBtn = document.getElementById('mob-gas')!;
  private readonly brakeBtn = document.getElementById('mob-brake')!;
  private readonly tuckBtn = document.getElementById('mob-tuck')!;
  private readonly leftBtn = document.getElementById('mob-left')!;
  private readonly rightBtn = document.getElementById('mob-right')!;
  private readonly tiltBtn = document.getElementById('mob-tilt-toggle')!;
  private readonly muteBtn = document.getElementById('mob-mute')!;
  private readonly vhsBtn = document.getElementById('mob-vhs')!;
  private readonly resetBtn = document.getElementById('mob-reset')!;

  private readonly callbacks: MobileControlCallbacks;
  public isTouchDevice: boolean;
  private isPlaying = false;

  // Touch pedal states
  private gasActive = false;
  private brakeActive = false;
  private tuckToggled = false;
  private leftActive = false;
  private rightActive = false;

  // Tilt steering state
  private tiltEnabled = true;
  private tiltListening = false;
  private gotMotionEvent = false;
  private gotOrientEvent = false;
  private tiltSmoothAxis = 0;

  constructor(callbacks: MobileControlCallbacks) {
    this.callbacks = callbacks;
    this.isTouchDevice =
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        'ontouchstart' in window ||
        navigator.maxTouchPoints > 0);

    window.addEventListener(
      'touchstart',
      () => {
        if (!this.isTouchDevice) {
          this.isTouchDevice = true;
          this.syncVisibility();
        }
      },
      { passive: true },
    );

    this.bindHoldButton(this.gasBtn, (down) => {
      this.gasActive = down;
    });
    this.bindHoldButton(this.brakeBtn, (down) => {
      this.brakeActive = down;
    });
    this.bindHoldButton(this.leftBtn, (down) => {
      this.leftActive = down;
    });
    this.bindHoldButton(this.rightBtn, (down) => {
      this.rightActive = down;
    });

    // TUCK works as an easy tap-toggle on mobile so thumb stays comfortably on GAS
    this.tuckBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onUnlockAudio?.();
      this.tuckToggled = !this.tuckToggled;
      this.tuckBtn.classList.toggle('active', this.tuckToggled);
    });

    // TILT button toggles between Tilt Steering and Touch ◀/▶ Buttons
    this.tiltBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onUnlockAudio?.();
      if (!this.tiltEnabled) {
        this.tiltEnabled = true;
        this.tiltSmoothAxis = 0;
        void this.enableTiltFromGesture(true);
      } else {
        this.tiltEnabled = false;
        this.tiltSmoothAxis = 0;
        this.updateTiltUi();
        this.callbacks.onToast('TOUCH STEER BUTTONS', 1.1);
      }
    });

    this.muteBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onMute();
    });
    this.vhsBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onVhs();
    });
    this.resetBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onUnlockAudio?.();
      this.callbacks.onReset();
    });

    window.addEventListener('orientationchange', () => {
      this.tiltSmoothAxis = 0;
    });

    this.updateTiltUi();
  }

  private bindHoldButton(el: HTMLElement, onChange: (down: boolean) => void): void {
    const activePointers = new Set<number>();

    const setDown = (down: boolean) => {
      el.classList.toggle('active', down);
      onChange(down);
    };

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onUnlockAudio?.();
      activePointers.add(e.pointerId);
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture not supported
      }
      setDown(true);
    });

    const release = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) setDown(false);
    };

    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  /**
   * Call synchronously inside the Start button click/tap handler so iOS 13+ Safari
   * permits DeviceMotionEvent / DeviceOrientationEvent tilt steering!
   */
  public requestTiltFromGesture(): void {
    if (!this.isTouchDevice || !this.tiltEnabled) return;
    this.tiltSmoothAxis = 0;
    void this.enableTiltFromGesture(false);
  }

  private async enableTiltFromGesture(showToastOnEnable: boolean): Promise<void> {
    const DME = (window as unknown as { DeviceMotionEvent?: MotionPermissionCtor }).DeviceMotionEvent;
    const DOE = (window as unknown as { DeviceOrientationEvent?: MotionPermissionCtor })
      .DeviceOrientationEvent;

    if (!DME && !DOE) {
      this.tiltEnabled = false;
      this.updateTiltUi();
      if (showToastOnEnable) this.callbacks.onToast('TILT SENSOR UNAVAILABLE', 1.2);
      return;
    }

    // Request iOS 13+ Motion & Orientation permission synchronously while inside tap gesture!
    let granted = true;
    try {
      if (typeof DME?.requestPermission === 'function') {
        const res = await DME.requestPermission();
        if (res !== 'granted') granted = false;
      } else if (typeof DOE?.requestPermission === 'function') {
        const res = await DOE.requestPermission();
        if (res !== 'granted') granted = false;
      }
    } catch {
      granted = false;
    } finally {
      // iOS system permission dialog suspends Web Audio; immediately resume it!
      this.callbacks.onUnlockAudio?.();
    }

    if (!granted) {
      this.tiltEnabled = false;
      this.updateTiltUi();
      this.callbacks.onToast('TILT DENIED · USING BUTTONS', 1.4);
      return;
    }

    if (!this.tiltListening) {
      if (DME) window.addEventListener('devicemotion', this.onDeviceMotion, true);
      if (DOE) window.addEventListener('deviceorientation', this.onDeviceOrientation, true);
      this.tiltListening = true;
    }

    this.updateTiltUi();
    if (showToastOnEnable) {
      this.callbacks.onToast('TILT STEERING ON', 1.1);
    }

    // If after 1.5s no sensor readings arrive, reveal fallback ◀ / ▶ buttons automatically
    window.setTimeout(() => {
      if (this.tiltEnabled && !this.hasSensorData()) {
        this.updateTiltUi();
      }
    }, 1500);
  }

  private hasSensorData(): boolean {
    return this.gotMotionEvent || this.gotOrientEvent;
  }

  /**
   * Primary gimbal-lock-free tilt steering using the 3D gravity vector!
   * Works identically at 0° flat, 45° handheld, or 90° vertical — portrait OR landscape,
   * and auto-detects Android W3C vs iOS Safari accelerationIncludingGravity sign!
   */
  private readonly onDeviceMotion = (e: DeviceMotionEvent): void => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null || a.z === null) return;

    const gMag = Math.hypot(a.x, a.y, a.z);
    if (gMag < 2.0) return;

    const wasReady = this.gotMotionEvent;
    this.gotMotionEvent = true;

    const angle = this.getScreenAngle();
    let sx = a.x;
    let sy = a.y;
    const sz = a.z;

    if (angle === 90) {
      // Landscape Left (top of phone is left -> screen-right is -Y_dev, screen-up is +X_dev)
      sx = -a.y;
      sy = a.x;
    } else if (angle === 270 || angle === -90) {
      // Landscape Right (top of phone is right -> screen-right is +Y_dev, screen-up is -X_dev)
      sx = a.y;
      sy = -a.x;
    } else if (angle === 180) {
      sx = -a.x;
      sy = -a.y;
    }

    // Auto-detect W3C Android (sy + sz > 0 when screen faces user) vs iOS Safari (sy + sz < 0)
    const upSign = sy + sz >= 0 ? 1 : -1;
    // Normalized lateral gravity component: +1 = tilted 90° right, -1 = tilted 90° left
    const rightRatio = Math.max(-1, Math.min(1, (-upSign * sx) / gMag));
    const tiltDeg = (Math.asin(rightRatio) * 180) / Math.PI;

    this.applyTiltDegrees(tiltDeg);
    if (!wasReady) this.updateTiltUi();
  };

  /**
   * Fallback only used if a device fires deviceorientation without devicemotion.
   */
  private readonly onDeviceOrientation = (e: DeviceOrientationEvent): void => {
    if (this.gotMotionEvent) return; // Prefer gimbal-lock-free gravity vector!
    if (e.gamma === null && e.beta === null) return;

    const wasReady = this.gotOrientEvent;
    this.gotOrientEvent = true;

    const angle = this.getScreenAngle();
    let tiltDeg = 0;
    if (angle === 90) {
      tiltDeg = e.beta ?? 0;
    } else if (angle === 270 || angle === -90) {
      tiltDeg = -(e.beta ?? 0);
    } else if (angle === 180) {
      tiltDeg = -(e.gamma ?? 0);
    } else {
      tiltDeg = e.gamma ?? 0;
    }

    this.applyTiltDegrees(tiltDeg);
    if (!wasReady) this.updateTiltUi();
  };

  private applyTiltDegrees(tiltDeg: number): void {
    const deadzoneDeg = 1.6;
    const maxTiltDeg = 17.5;

    let targetAxis = 0;
    if (Math.abs(tiltDeg) > deadzoneDeg) {
      const sign = Math.sign(tiltDeg);
      const norm = Math.min(1, (Math.abs(tiltDeg) - deadzoneDeg) / (maxTiltDeg - deadzoneDeg));
      // Balanced progressive curve: crisp response on small wrist tilts, full lean at 17.5°
      targetAxis = sign * Math.pow(norm, 1.2);
    }

    // Filter hand jitter while keeping lean transitions snappy
    this.tiltSmoothAxis += (targetAxis - this.tiltSmoothAxis) * 0.38;
  }

  private getScreenAngle(): number {
    if (window.screen?.orientation && typeof window.screen.orientation.angle === 'number') {
      return window.screen.orientation.angle;
    }
    const legacy = (window as unknown as { orientation?: number }).orientation;
    return typeof legacy === 'number' ? legacy : 0;
  }

  public setPlaying(playing: boolean): void {
    this.isPlaying = playing;
    if (!playing) {
      this.gasActive = false;
      this.brakeActive = false;
      this.leftActive = false;
      this.rightActive = false;
      this.tuckToggled = false;
      this.gasBtn.classList.remove('active');
      this.brakeBtn.classList.remove('active');
      this.leftBtn.classList.remove('active');
      this.rightBtn.classList.remove('active');
      this.tuckBtn.classList.remove('active');
    }
    this.syncVisibility();
  }

  private syncVisibility(): void {
    this.rootEl.classList.toggle('hidden', !(this.isPlaying && this.isTouchDevice));
    this.updateTiltUi();
  }

  private updateTiltUi(): void {
    const sensorLive = this.hasSensorData();
    this.tiltBtn.textContent = this.tiltEnabled ? 'TILT ON' : 'BTN STEER';
    this.tiltBtn.classList.toggle('active', this.tiltEnabled);

    const showTiltBar = this.isPlaying && this.isTouchDevice && this.tiltEnabled && sensorLive;
    this.tiltBarEl.classList.toggle('hidden', !showTiltBar);

    // Show fallback ◀/▶ buttons whenever tilt is OFF or no sensor events arrived
    const showFallbackButtons = !this.tiltEnabled || (this.tiltListening && !sensorLive);
    this.steerFallbackEl.classList.toggle('hidden', !showFallbackButtons);
  }

  public applyToInput(base: BikeInput): BikeInput {
    if (!this.isTouchDevice || !this.isPlaying) return base;
    const tiltAxis = this.tiltEnabled && this.hasSensorData() ? this.tiltSmoothAxis : 0;

    if (this.tiltEnabled && this.hasSensorData()) {
      // Update live visual tilt dot (-1 -> 6%, 0 -> 50%, +1 -> 94%)
      const pct = 50 + tiltAxis * 44;
      this.tiltDotEl.style.left = `${pct.toFixed(1)}%`;
    }

    return {
      throttle: base.throttle || this.gasActive,
      brake: base.brake || this.brakeActive,
      left: base.left || this.leftActive,
      right: base.right || this.rightActive,
      tuck: base.tuck || this.tuckToggled,
      steerAxis: tiltAxis,
    };
  }
}
