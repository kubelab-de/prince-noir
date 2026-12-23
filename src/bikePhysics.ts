/**
 * 1989 1100cc Superbike Physics (Suzuki GSX-R 1100 inspired):
 * - 6-speed transmission with automatic upshift/downshift
 * - Realistic high-speed acceleration up to ~258 km/h upright, ~274 km/h aero-tucked
 * - Smooth counter-steer lean inertia & cornering centrifugal feel
 * - Road boundary guardrails + crash impact recovery
 */

export interface BikeInput {
  throttle: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  tuck: boolean;
  /** Optional analog steering axis (-1 left .. +1 right), e.g. from mobile tilt steering */
  steerAxis?: number;
}

export class BikePhysics {
  // Position along OSM spline (meters)
  public s = 25;
  // Lateral offset from carriageway center (-7.8m left barrier .. +7.8m right barrier)
  public lateral = 0.0;
  public lateralVel = 0;
  // True free-heading yaw angle relative to road tangent (radians: + = angled right, - = angled left)
  public headingOffset = 0;

  // Longitudinal speed in m/s (1 m/s = 3.6 km/h)
  public speed = 0;
  public gear = 1;
  public rpm = 1250;

  // Dynamic visual posture
  public leanAngle = 0;      // radians (+ = leaning right)
  public pitchAngle = 0;     // radians (+ = nose up under hard throttle, - = nose dive braking)
  public tuckAmount = 0;     // 0..1 smooth aero tuck
  public steerSmooth = 0;    // -1..1 progressive steering input
  public throttleSmooth = 0; // 0..1 progressive throttle roll-on
  public brakeSmooth = 0;    // 0..1 progressive brake squeeze

  // Crash / recovery timer & quickshifter telemetry events
  public crashTimer = 0;
  public invulnTimer = 0;
  public topSpeedKmh = 0;
  public justUpshifted = false;
  public justDownshifted = false;
  public onRevLimiter = false;

  // Road usable half-width inside barriers (4 lanes = 14m, shoulders = 15.6m total -> ±6.9m bike center)
  public readonly maxLateral = 6.85;

  // Close-ratio 6-speed quickshifter gearbox ceilings (km/h at 11,400 RPM redline)
  private readonly gearTopKmh = [118, 162, 202, 240, 274, 304];

  public reset(): void {
    this.s = 25;
    this.lateral = -1.75; // Start in fast left-middle lane (lane 2)
    this.lateralVel = 0;
    this.headingOffset = 0;
    this.speed = 28; // Rolling start at ~100 km/h on the Périphérique!
    this.gear = 1;
    this.rpm = 7200;
    this.leanAngle = 0;
    this.pitchAngle = 0;
    this.tuckAmount = 0;
    this.steerSmooth = 0;
    this.throttleSmooth = 0;
    this.brakeSmooth = 0;
    this.crashTimer = 0;
    this.invulnTimer = 0;
    this.topSpeedKmh = 0;
    this.justUpshifted = false;
    this.justDownshifted = false;
    this.onRevLimiter = false;
  }

  public get speedKmh(): number {
    return this.speed * 3.6;
  }

  public triggerCrash(pushDir: number): void {
    this.speed = Math.max(14, this.speed * 0.38);
    this.lateralVel = pushDir * 3.5;
    this.headingOffset = pushDir * 0.08;
    this.crashTimer = 0.85;
    this.invulnTimer = 2.0;
  }

  public update(dt: number, input: BikeInput, roadCurvature: number): void {
    if (this.crashTimer > 0) this.crashTimer = Math.max(0, this.crashTimer - dt);
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);

    const speedKmh = this.speed * 3.6;
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;

    // Smooth aero tuck when holding Space/Shift (gives real ~+20 km/h high-speed top-end surge!)
    const wantTuck = input.tuck ? 1 : 0;
    this.tuckAmount += (wantTuck - this.tuckAmount) * Math.min(1, dt * 7);

    // --- Longitudinal Forces (1989 Suzuki GSX-R 1100: progressive throttle roll-on & brake squeeze) ---
    const wantThrottle = input.throttle && this.crashTimer <= 0.3 ? 1 : 0;
    const wantBrake = input.brake ? 1 : 0;

    // Smooth roll-on (prevents binary jerk on short taps) with crisp release
    const thrRate = wantThrottle > this.throttleSmooth ? 4.2 : 9.0;
    this.throttleSmooth += (wantThrottle - this.throttleSmooth) * Math.min(1, dt * thrRate);
    const brkRate = wantBrake > this.brakeSmooth ? 4.8 : 10.0;
    this.brakeSmooth += (wantBrake - this.brakeSmooth) * Math.min(1, dt * brkRate);

    const throttleVal = this.throttleSmooth;
    const brakeVal = this.brakeSmooth;

    const dragCoeff = 0.00141 * (1 - this.tuckAmount * 0.16);
    const aeroDrag = dragCoeff * this.speed * this.speed;
    const rollingDrag = 0.24 + 0.003 * this.speed;

    // Authentic 1127cc inline-4 pull: 0-100 ~2.6s, 0-200 ~7.2s, 276 km/h upright, ~298 km/h aero-tucked
    const torqueFactor = Math.max(0.68, 1.0 - (speedKmh / 360) * 0.34);
    const driveAccel = throttleVal * 12.9 * torqueFactor;
    const brakeDecel = brakeVal * 26.0;

    let accel = driveAccel - brakeDecel - aeroDrag - rollingDrag;
    if (throttleVal < 0.05 && brakeVal < 0.05) {
      accel -= 2.0;
    }

    this.speed = Math.max(0, Math.min(83.5, this.speed + accel * dt));

    // --- 6-Speed Quickshifter Gearbox & RPM ---
    this.justUpshifted = false;
    this.justDownshifted = false;
    const prevGear = this.gear;
    const curKmh = this.speed * 3.6;
    while (this.gear < 6 && curKmh > this.gearTopKmh[this.gear - 1] * 0.96) {
      this.gear++;
    }
    while (this.gear > 1 && curKmh < this.gearTopKmh[this.gear - 2] * 0.72) {
      this.gear--;
    }

    if (this.gear > prevGear) this.justUpshifted = true;
    else if (this.gear < prevGear) this.justDownshifted = true;

    const gearCeil = this.gearTopKmh[this.gear - 1];
    const targetRpm = Math.max(
      1280,
      Math.min(11600, (curKmh / gearCeil) * 11400 + (throttleVal > 0.1 ? 260 * throttleVal : -180))
    );
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * (this.justUpshifted ? 24 : 13));
    this.onRevLimiter = this.rpm > 11250;

    // --- True Free-Heading Motorcycle Steering (Progressive Precision, ZERO Autosteering!) ---
    const digitalSteer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const analogSteer = Math.max(-1, Math.min(1, input.steerAxis ?? 0));

    if (digitalSteer !== 0) {
      // Digital key / touch button: progressive ramp-in so quick taps give fine micro-adjustments
      // while holding leans crisply into corners (no all-or-nothing snap!).
      const reversing = Math.sign(this.steerSmooth) !== 0 && Math.sign(this.steerSmooth) !== digitalSteer;
      const rampSpeed = reversing ? 5.8 : 3.15; // ~0.32s from neutral to full lock; fast counter-steer
      const step = digitalSteer * rampSpeed * dt;
      this.steerSmooth = Math.max(-1, Math.min(1, this.steerSmooth + step));
    } else if (Math.abs(analogSteer) > 0.001) {
      // Analog mobile tilt steering: follow crisply without digital ramp delay
      this.steerSmooth += (analogSteer - this.steerSmooth) * Math.min(1, dt * 10.5);
    } else {
      // Crisp return to upright neutral when released so bike stops turning immediately
      const decay = 8.2 * dt;
      if (Math.abs(this.steerSmooth) <= decay) {
        this.steerSmooth = 0;
      } else {
        this.steerSmooth -= Math.sign(this.steerSmooth) * decay;
      }
    }

    const speedFactor = Math.min(1, this.speed / 10);
    const speedNorm = Math.min(1, this.speed / 80);

    // Progressive steering curve: responsive right off center with full carving authority at max lean
    const sAbs = Math.abs(this.steerSmooth);
    const shapedSteer = Math.sign(this.steerSmooth) * (0.48 * sAbs + 0.52 * sAbs * sAbs);

    // Bike's real world yaw rate from player lean/steering (+ = turning right, - = turning left)
    const maxTurnRate = (0.88 - speedNorm * 0.28) * speedFactor;
    const bikeYawRate = shapedSteer * maxTurnRate;

    // Advance along OSM road using the bike's true world velocity vector (cos/sin of headingOffset)
    const ds = this.speed * Math.cos(this.headingOffset) * dt;
    this.lateralVel = this.speed * Math.sin(this.headingOffset);
    this.lateral += this.lateralVel * dt;

    // Road bends beneath the bike without dragging the bike's heading!
    const roadYawDelta = ds * roadCurvature;
    this.headingOffset += bikeYawRate * dt + roadYawDelta;

    // Prevent turning backwards against motorway traffic (max ±34° relative to road)
    const maxHeading = 0.59;
    if (this.headingOffset < -maxHeading) this.headingOffset = -maxHeading;
    if (this.headingOffset > maxHeading) this.headingOffset = maxHeading;

    // Guardrail / Jersey barrier scrape & glancing deflection (prevents getting wedged in walls)
    if (this.lateral < -this.maxLateral) {
      this.lateral = -this.maxLateral;
      if (this.headingOffset < 0) {
        this.headingOffset = Math.max(0.025, -this.headingOffset * 0.22);
      }
      this.speed *= 1 - 0.75 * dt;
    } else if (this.lateral > this.maxLateral) {
      this.lateral = this.maxLateral;
      if (this.headingOffset > 0) {
        this.headingOffset = Math.min(-0.025, -this.headingOffset * 0.22);
      }
      this.speed *= 1 - 0.75 * dt;
    }

    // Roll/lean strictly driven by player steering (smooth & proportional to shaped lean!)
    const targetLean = Math.max(
      -0.52,
      Math.min(0.52, this.steerSmooth * 0.44 * speedFactor)
    );
    this.leanAngle += (targetLean - this.leanAngle) * Math.min(1, dt * 8.0);

    // Pitch: front fork extends slightly on hard acceleration, dives on braking
    const targetPitch = Math.max(-0.075, Math.min(0.055, accel * 0.0045));
    this.pitchAngle += (targetPitch - this.pitchAngle) * Math.min(1, dt * 9.0);

    // Advance along OSM track
    this.s += Math.max(0, ds);
  }
}
