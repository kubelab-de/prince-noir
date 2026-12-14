import * as THREE from 'three';
import { TrackSample } from './types';

export interface TrackFrame {
  s: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  curvature: number; // rad/m (positive = turning right, negative = turning left)
  tunnel: boolean;
  bridge: boolean;
  lanes: number;
}

/**
 * Provides fast O(1) interpolated frames along the real OpenStreetMap spline
 * of the Boulevard Périphérique.
 */
export class TrackSpline {
  public readonly samples: TrackSample[];
  public readonly totalLength: number;
  private readonly tangents: THREE.Vector3[];
  private readonly rights: THREE.Vector3[];
  private readonly curvatures: number[];
  private readonly avgStep: number;

  constructor(samples: TrackSample[]) {
    this.samples = samples;
    this.totalLength = samples[samples.length - 1].s;
    this.avgStep = this.totalLength / Math.max(1, samples.length - 1);

    const n = samples.length;
    this.tangents = new Array(n);
    this.rights = new Array(n);
    this.curvatures = new Array(n).fill(0);

    const worldUp = new THREE.Vector3(0, 1, 0);

    // Compute smooth tangents and right vectors
    for (let i = 0; i < n; i++) {
      const prev = samples[Math.max(0, i - 1)];
      const next = samples[Math.min(n - 1, i + 1)];
      const t = new THREE.Vector3(next.x - prev.x, next.y - prev.y, next.z - prev.z).normalize();
      this.tangents[i] = t;
      // Right = tangent x up (so when heading North (0,0,-1), right is East (+1,0,0) = Paris center!)
      const r = new THREE.Vector3().crossVectors(t, worldUp).normalize();
      this.rights[i] = r;
    }

    // Compute signed horizontal curvature (rad/m)
    for (let i = 1; i < n - 1; i++) {
      const t0 = this.tangents[i - 1];
      const t1 = this.tangents[i + 1];
      const ds = Math.max(0.1, samples[i + 1].s - samples[i - 1].s);
      // Cross product y component: t0.z * t1.x - t0.x * t1.z
      const crossY = t0.z * t1.x - t0.x * t1.z;
      const dot = Math.max(-1, Math.min(1, t0.x * t1.x + t0.z * t1.z));
      const angle = Math.atan2(crossY, dot);
      this.curvatures[i] = angle / ds;
    }
  }

  private findIndex(s: number): number {
    if (s <= 0) return 0;
    if (s >= this.totalLength) return this.samples.length - 2;

    let idx = Math.min(this.samples.length - 2, Math.max(0, Math.floor(s / this.avgStep)));
    while (idx < this.samples.length - 2 && this.samples[idx + 1].s < s) idx++;
    while (idx > 0 && this.samples[idx].s > s) idx--;
    return idx;
  }

  public getFrameAt(s: number, target?: TrackFrame): TrackFrame {
    const clampedS = Math.max(0, Math.min(this.totalLength, s));
    const idx = this.findIndex(clampedS);
    const a = this.samples[idx];
    const b = this.samples[idx + 1];
    const span = Math.max(0.0001, b.s - a.s);
    const t = Math.max(0, Math.min(1, (clampedS - a.s) / span));

    const out: TrackFrame = target ?? {
      s: clampedS,
      position: new THREE.Vector3(),
      tangent: new THREE.Vector3(),
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      curvature: 0,
      tunnel: false,
      bridge: false,
      lanes: 4,
    };

    out.s = clampedS;
    out.position.set(
      a.x + (b.x - a.x) * t,
      a.y + (b.y - a.y) * t,
      a.z + (b.z - a.z) * t
    );
    out.tangent.lerpVectors(this.tangents[idx], this.tangents[idx + 1], t).normalize();
    out.right.lerpVectors(this.rights[idx], this.rights[idx + 1], t).normalize();
    out.up.crossVectors(out.right, out.tangent).normalize();
    out.curvature = this.curvatures[idx] + (this.curvatures[idx + 1] - this.curvatures[idx]) * t;
    out.tunnel = t < 0.5 ? a.tunnel === 1 : b.tunnel === 1;
    out.bridge = t < 0.5 ? a.bridge === 1 : b.bridge === 1;
    out.lanes = a.lanes;

    return out;
  }

  /**
   * Returns world position at track distance `s`, lateral offset `lateral` (+right / -left), and height offset `height`.
   */
  public getWorldPosition(s: number, lateral = 0, height = 0, out = new THREE.Vector3()): THREE.Vector3 {
    const f = this.getFrameAt(s);
    out.copy(f.position)
      .addScaledVector(f.right, lateral)
      .addScaledVector(f.up, height);
    return out;
  }
}
