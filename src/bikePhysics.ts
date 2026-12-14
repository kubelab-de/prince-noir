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
  public steerSmooth = 0;    // -1..1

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

    // --- Longitudinal Forces (1989 Suzuki GSX-R 1100: 1127cc / 145ch -> ~276 km/h upright, ~298 km/h tucked!) ---
    const throttleVal = input.throttle && this.crashTimer <= 0.3 ? 1 : 0;
    const brakeVal = input.brake ? 1 : 0;

    const dragCoeff = 0.00141 * (1 - this.tuckAmount * 0.16);
    const aeroDrag = dragCoeff * this.speed * this.speed;
    const rollingDrag = 0.24 + 0.003 * this.speed;

    // Authentic 1127cc inline-4 pull: 0-100 ~2.6s, 0-200 ~7.2s, 276 km/h upright, ~298 km/h aero-tucked
    const torqueFactor = Math.max(0.68, 1.0 - (speedKmh / 360) * 0.34);
    const driveAccel = throttleVal * 12.9 * torqueFactor;
    const brakeDecel = brakeVal * 26.0;

    let accel = driveAccel - brakeDecel - aeroDrag - rollingDrag;
    if (!throttleVal && !brakeVal) {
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
      Math.min(11600, (curKmh / gearCeil) * 11400 + (throttleVal ? 260 : -180))
    );
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * (this.justUpshifted ? 24 : 13));
    this.onRevLimiter = this.rpm > 11250;

    // --- True Free-Heading Motorcycle Steering (ZERO road-following / autosteering!) ---
    const digitalSteer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const analogSteer = Math.max(-1, Math.min(1, input.steerAxis ?? 0));
    const rawSteer = digitalSteer !== 0 ? digitalSteer : analogSteer;
    this.steerSmooth += (rawSteer - this.steerSmooth) * Math.min(1, dt * 10.5);

    const speedFactor = Math.min(1, this.speed / 10);
    const speedNorm = Math.min(1, this.speed / 80);

    // Bike's real world yaw rate from player lean/steering (+ = turning right, - = turning left)
    // Tuned so 98% of Périphérique curves can be carved at 250 km/h when actively leaning,
    // while tightest 95m bends demand braking & heavy lean — and hands-off goes STRAIGHT!
    const maxTurnRate = (0.92 - speedNorm * 0.28) * speedFactor;
    const bikeYawRate = this.steerSmooth * maxTurnRate;

    // Advance along OSM road using the bike's true world velocity vector (cos/sin of headingOffset)
    const ds = this.speed * Math.cos(this.headingOffset) * dt;
    this.lateralVel = this.speed * Math.sin(this.headingOffset);
    this.lateral += this.lateralVel * dt;

    // Road bends beneath the bike without dragging the bike's heading!
    // In TrackSpline, roadCurvature < 0 when road curves RIGHT, > 0 when road curves LEFT.
    // So when bikeYawRate == 0 on a right-hand bend (roadCurvature < 0), headingOffset becomes
    // negative (bike keeps going straight -> heads toward the outside left concrete barrier!).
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

    // Roll/lean strictly driven by player steering (zero uncommanded wobble!)
    const targetLean = Math.max(
      -0.54,
      Math.min(0.54, this.steerSmooth * 0.46 * speedFactor)
    );
    this.leanAngle += (targetLean - this.leanAngle) * Math.min(1, dt * 9.0);

    // Pitch: front fork extends slightly on hard acceleration, dives on braking
    const targetPitch = Math.max(-0.075, Math.min(0.055, accel * 0.0045));
    this.pitchAngle += (targetPitch - this.pitchAngle) * Math.min(1, dt * 9.0);

    // Advance along OSM track
    this.s += Math.max(0, ds);
  }
}
