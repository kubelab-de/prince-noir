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
}

export class BikePhysics {
  // Position along OSM spline (meters)
  public s = 25;
  // Lateral offset from carriageway center (-7.8m left barrier .. +7.8m right barrier)
  public lateral = 0.0;
  public lateralVel = 0;

  // Longitudinal speed in m/s (1 m/s = 3.6 km/h)
  public speed = 0;
  public gear = 1;
  public rpm = 1250;

  // Dynamic visual posture
  public leanAngle = 0;      // radians (+ = leaning right)
  public pitchAngle = 0;     // radians (+ = nose up under hard throttle, - = nose dive braking)
  public tuckAmount = 0;     // 0..1 smooth aero tuck
  public steerSmooth = 0;    // -1..1

  // Crash / recovery timer
  public crashTimer = 0;
  public invulnTimer = 0;
  public topSpeedKmh = 0;

  // Road usable half-width inside barriers (4 lanes = 14m, shoulders = 15.6m total -> ±6.9m bike center)
  public readonly maxLateral = 6.85;

  // Authentic 1989 Suzuki GSX-R 1100 (GV73A, 1127cc, 145ch) 5-speed gearbox ceilings (km/h at 11,000 RPM)
  private readonly gearTopKmh = [122, 174, 222, 266, 304];

  public reset(): void {
    this.s = 25;
    this.lateral = -1.75; // Start in fast left-middle lane (lane 2)
    this.lateralVel = 0;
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
  }

  public get speedKmh(): number {
    return this.speed * 3.6;
  }

  public triggerCrash(pushDir: number): void {
    this.speed = Math.max(14, this.speed * 0.38);
    this.lateralVel = pushDir * 3.5;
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

    // --- 5-Speed Gearbox & RPM ---
    const curKmh = this.speed * 3.6;
    while (this.gear < 5 && curKmh > this.gearTopKmh[this.gear - 1] * 0.96) {
      this.gear++;
    }
    while (this.gear > 1 && curKmh < this.gearTopKmh[this.gear - 2] * 0.72) {
      this.gear--;
    }

    const gearCeil = this.gearTopKmh[this.gear - 1];
    const targetRpm = Math.max(
      1250,
      Math.min(11500, (curKmh / gearCeil) * 11000 + (throttleVal ? 280 : -150))
    );
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * 11);

    // --- Steering & Lean Dynamics ---
    const rawSteer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    this.steerSmooth += (rawSteer - this.steerSmooth) * Math.min(1, dt * 9.5);

    // Speed-responsive lateral agility (planted at 250 km/h, nimble enough to split lanes!)
    const speedFactor = Math.min(1, this.speed / 16);
    const lateralAuthority = (6.8 + Math.min(6.2, this.speed * 0.095)) * speedFactor;

    // Gentle centrifugal pull in real OSM curves so corners feel genuinely physical!
    // curvature > 0 = road curves right -> centrifugal pushes bike left (-lateral)
    const centrifugal = -roadCurvature * this.speed * this.speed * 0.12;
    const targetLatVel = this.steerSmooth * lateralAuthority + centrifugal;
    this.lateralVel += (targetLatVel - this.lateralVel) * Math.min(1, dt * 7.5);
    this.lateral += this.lateralVel * dt;

    // Clamp to Jersey barriers / guardrails with scrape feedback
    if (this.lateral < -this.maxLateral) {
      this.lateral = -this.maxLateral;
      this.lateralVel = Math.max(0, this.lateralVel * -0.25);
      this.speed *= 1 - 0.65 * dt; // scraping barrier scrubs speed
    } else if (this.lateral > this.maxLateral) {
      this.lateral = this.maxLateral;
      this.lateralVel = Math.min(0, this.lateralVel * -0.25);
      this.speed *= 1 - 0.65 * dt;
    }

    // Roll/lean strictly driven by player steering (zero uncommanded wobble on straights or road bends!)
    const targetLean = Math.max(
      -0.52,
      Math.min(0.52, this.steerSmooth * 0.44 * speedFactor)
    );
    this.leanAngle += (targetLean - this.leanAngle) * Math.min(1, dt * 8.5);

    // Pitch: front fork extends slightly on hard acceleration, dives on braking
    const targetPitch = Math.max(-0.075, Math.min(0.055, accel * 0.0045));
    this.pitchAngle += (targetPitch - this.pitchAngle) * Math.min(1, dt * 9.0);

    // Advance along OSM track
    this.s += this.speed * dt;
  }
}
