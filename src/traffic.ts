import * as THREE from 'three';
import { TrackSpline } from './track';
import { TrafficDensity } from './types';
import {
  createCarFrontTexture,
  createCarSideDetailTexture,
  createContactShadowTexture,
  createLightGlowTexture,
  createPhotoCarRearTexture,
  createTruckSideTexture,
} from './textures';

type VehicleKind = 'hatch' | 'sedan' | 'van' | 'truck';

interface TrafficCar {
  mesh: THREE.Group;
  s: number;
  lane: number;
  lateral: number;
  speed: number;
  halfLength: number;
  halfWidth: number;
  oncoming: boolean;
  passedByPlayer: boolean;
}

export interface TrafficStepResult {
  crashed: boolean;
  pushDir: number;
  nearMiss: { relSpeedKmh: number; pan: number } | null;
}

const FORWARD_LANES = [-5.25, -1.75, 1.75, 5.25];
const OPP_OFFSET = -17.6;
const ONCOMING_LANES = [
  OPP_OFFSET - 5.25,
  OPP_OFFSET - 1.75,
  OPP_OFFSET + 1.75,
  OPP_OFFSET + 5.25,
];

// Authentic late-1980s French automotive paint palette
const CAR_COLORS = [
  0xe4e6e1, // pearl white
  0xb2b9c0, // metallic silver
  0x243854, // French navy
  0x7e2228, // bordeaux metallic
  0x2b4a3a, // forest green
  0xc0b294, // champagne metallic
  0x404650, // anthracite metallic
  0xcc2d24, // 205 GTI red
  0x4d6b88, // steel blue metallic
];

/**
 * Builds a realistic tapered 3D automotive greenhouse (narrower roof than beltline = true tumblehome!)
 * with separate material groups:
 *   Group 0 = glass (front windshield, rear glass, sloped side windows)
 *   Group 1 = painted roof cap
 */
function buildTaperedCabin(
  botW: number,
  topW: number,
  frontBotZ: number,
  frontTopZ: number,
  rearBotZ: number,
  rearTopZ: number,
  botY: number,
  topY: number
): THREE.BufferGeometry {
  const bw = botW * 0.5;
  const tw = topW * 0.5;

  // 8 corner points
  const blf = [-bw, botY, frontBotZ];
  const brf = [bw, botY, frontBotZ];
  const blr = [-bw, botY, rearBotZ];
  const brr = [bw, botY, rearBotZ];

  const tlf = [-tw, topY, frontTopZ];
  const trf = [tw, topY, frontTopZ];
  const tlr = [-tw, topY, rearTopZ];
  const trr = [tw, topY, rearTopZ];

  const pos: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  };

  // Group 0: 4 sloped glass faces (outward CCW winding!)
  // Front windshield (+Z)
  pushQuad(blf, brf, trf, tlf);
  // Rear window (-Z)
  pushQuad(brr, blr, tlr, trr);
  // Right side window (+X)
  pushQuad(brf, brr, trr, trf);
  // Left side window (-X)
  pushQuad(blr, blf, tlf, tlr);

  // Group 1: Painted roof top (+Y)
  pushQuad(tlf, trf, trr, tlr);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  geo.addGroup(0, 24, 0); // glass faces
  geo.addGroup(24, 6, 1); // roof cap
  return geo;
}

/**
 * Extrudes a sculpted lower car body profile (hood, fender shoulders, trunk) with smooth bevels.
 */
function buildLowerBody(profileZY: [number, number][], width: number, bevel = 0.055): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(profileZY[0][0], profileZY[0][1]);
  for (let i = 1; i < profileZY.length; i++) {
    shape.lineTo(profileZY[i][0], profileZY[i][1]);
  }
  shape.closePath();

  const innerW = Math.max(0.2, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: innerW,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, -innerW / 2);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export class TrafficManager {
  private readonly scene: THREE.Scene;
  private readonly spline: TrackSpline;
  private readonly group: THREE.Group;
  private vehicles: TrafficCar[] = [];
  private density: TrafficDensity = 'medium';

  // Shared sculpted 3D vehicle geometries
  private readonly hatchLowerGeo: THREE.BufferGeometry;
  private readonly hatchCabinGeo: THREE.BufferGeometry;
  private readonly sedanLowerGeo: THREE.BufferGeometry;
  private readonly sedanCabinGeo: THREE.BufferGeometry;
  private readonly vanLowerGeo: THREE.BufferGeometry;
  private readonly vanCabinGeo: THREE.BufferGeometry;
  private readonly truckCabGeo: THREE.BufferGeometry;
  private readonly truckDeflectorGeo: THREE.BufferGeometry;

  // Shared realistic materials
  private readonly glassMat: THREE.MeshStandardMaterial;
  private readonly tireTreadMat: THREE.MeshLambertMaterial;
  private readonly wheelFaceMat: THREE.MeshLambertMaterial;
  private readonly bumperMat: THREE.MeshStandardMaterial;
  private readonly darkUnderbodyMat: THREE.MeshLambertMaterial;
  private readonly chromeMat: THREE.MeshStandardMaterial;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly truckRearMat: THREE.MeshLambertMaterial;
  private readonly truckSideMat: THREE.MeshLambertMaterial;
  private readonly truckRoofMat: THREE.MeshLambertMaterial;
  private readonly tailGlowMat: THREE.MeshBasicMaterial;
  private readonly headGlowMat: THREE.MeshBasicMaterial;

  private readonly paintMatCache = new Map<number, THREE.MeshStandardMaterial>();
  private readonly hatchRearCache = new Map<number, THREE.MeshLambertMaterial>();
  private readonly sedanRearCache = new Map<number, THREE.MeshLambertMaterial>();
  private readonly frontMatCache = new Map<number, THREE.MeshLambertMaterial>();
  private readonly sideDetailCache = new Map<string, THREE.MeshStandardMaterial>();
  private readonly wheelGeoCache = new Map<string, THREE.BufferGeometry>();
  private readonly tmpFrame;

  constructor(scene: THREE.Scene, spline: TrackSpline) {
    this.scene = scene;
    this.spline = spline;
    this.group = new THREE.Group();
    this.scene.add(this.group);

    const texLoader = new THREE.TextureLoader();

    // --- 1989 French Hatchback (Peugeot 205 / Renault 5 proportions, L=3.95m, W=1.66m) ---
    this.hatchLowerGeo = buildLowerBody(
      [
        [-1.92, 0.25],
        [-1.96, 0.84],
        [-1.60, 0.90],
        [0.52, 0.90],
        [1.76, 0.74],
        [1.92, 0.56],
        [1.90, 0.25],
      ],
      1.66,
      0.055
    );
    this.hatchCabinGeo = buildTaperedCabin(1.56, 1.24, 0.54, -0.18, -1.86, -1.46, 0.88, 1.40);

    // --- 1989 French Sedan (Peugeot 405 / Renault 21 proportions, L=4.48m, W=1.74m) ---
    this.sedanLowerGeo = buildLowerBody(
      [
        [-2.20, 0.25],
        [-2.24, 0.85],
        [-1.44, 0.91],
        [0.86, 0.91],
        [2.04, 0.75],
        [2.20, 0.55],
        [2.18, 0.25],
      ],
      1.74,
      0.06
    );
    this.sedanCabinGeo = buildTaperedCabin(1.62, 1.28, 0.88, 0.16, -1.46, -0.96, 0.89, 1.42);

    // --- 1989 French Utility Van (Renault Trafic, L=4.95m, W=1.92m) ---
    this.vanLowerGeo = buildLowerBody(
      [
        [-2.42, 0.30],
        [-2.44, 1.26],
        [1.68, 1.24],
        [2.38, 1.04],
        [2.44, 0.54],
        [2.40, 0.30],
      ],
      1.92,
      0.06
    );
    this.vanCabinGeo = buildTaperedCabin(1.88, 1.66, 1.66, 0.96, -2.42, -2.26, 1.22, 2.16);

    // --- Commercial Box Truck Cab + Aero Roof Wind Deflector (Renault Midliner) ---
    this.truckCabGeo = buildLowerBody(
      [
        [-0.92, 0.54],
        [-0.92, 2.52],
        [0.52, 2.52],
        [0.90, 1.50],
        [0.95, 0.62],
      ],
      2.22,
      0.065
    );
    this.truckDeflectorGeo = buildTaperedCabin(2.14, 1.98, 0.45, -0.82, -0.92, -0.92, 2.52, 3.22);

    // Sky-reflective automotive tinted glass
    this.glassMat = new THREE.MeshStandardMaterial({
      color: 0x0d1520,
      roughness: 0.08,
      metalness: 0.78,
    });

    this.tireTreadMat = new THREE.MeshLambertMaterial({ color: 0x16171a });
    const wheelTex = texLoader.load('./textures/car-wheel.jpg');
    wheelTex.colorSpace = THREE.SRGBColorSpace;
    this.wheelFaceMat = new THREE.MeshLambertMaterial({ map: wheelTex });

    this.bumperMat = new THREE.MeshStandardMaterial({
      color: 0x1c1e23,
      roughness: 0.78,
      metalness: 0.08,
    });

    this.darkUnderbodyMat = new THREE.MeshLambertMaterial({ color: 0x101114 });

    this.chromeMat = new THREE.MeshStandardMaterial({
      color: 0xcfd6de,
      roughness: 0.22,
      metalness: 0.88,
    });

    this.shadowMat = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.88,
    });

    const truckRearTex = texLoader.load('./textures/truck-rear.jpg');
    truckRearTex.colorSpace = THREE.SRGBColorSpace;
    truckRearTex.anisotropy = 4;
    this.truckRearMat = new THREE.MeshLambertMaterial({ map: truckRearTex });
    this.truckSideMat = new THREE.MeshLambertMaterial({ map: createTruckSideTexture() });
    this.truckRoofMat = new THREE.MeshLambertMaterial({ color: 0xd8dad6 });

    // Soft additive brake/taillight glow & French selective-yellow headlight glow
    this.tailGlowMat = new THREE.MeshBasicMaterial({
      map: createLightGlowTexture('#ff4a2a', 'rgba(255, 24, 10, 0.65)'),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    this.headGlowMat = new THREE.MeshBasicMaterial({
      map: createLightGlowTexture('#fff8c4', 'rgba(255, 212, 64, 0.62)'),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    this.tmpFrame = this.spline.getFrameAt(0);
  }

  public setDensity(density: TrafficDensity): void {
    this.density = density;
  }

  public reset(playerS: number): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    this.vehicles = [];

    const fwdCount = this.density === 'light' ? 24 : this.density === 'heavy' ? 48 : 34;
    const oppCount = 16;

    let cursorS = playerS + 65;
    for (let i = 0; i < fwdCount; i++) {
      const gap =
        this.density === 'heavy'
          ? 16 + Math.random() * 22
          : this.density === 'light'
            ? 28 + Math.random() * 34
            : 20 + Math.random() * 26;
      cursorS += gap;
      const lane = this.pickLane(cursorS);
      const car = this.createVehicle(cursorS, lane, false);
      this.vehicles.push(car);
      this.group.add(car.mesh);
    }

    for (let i = 0; i < oppCount; i++) {
      const s = playerS + 30 + i * 44 + Math.random() * 20;
      const lane = Math.floor(Math.random() * 4);
      const car = this.createVehicle(s, lane, true);
      this.vehicles.push(car);
      this.group.add(car.mesh);
    }
  }

  private pickLane(s: number): number {
    const occupiedNear = new Set<number>();
    for (const v of this.vehicles) {
      if (!v.oncoming && Math.abs(v.s - s) < 22) {
        occupiedNear.add(v.lane);
      }
    }
    const free = [0, 1, 2, 3].filter((l) => !occupiedNear.has(l));
    if (free.length > 0) {
      return free[Math.floor(Math.random() * free.length)];
    }
    return Math.floor(Math.random() * 4);
  }

  private getPaintMat(colorHex: number): THREE.MeshStandardMaterial {
    if (!this.paintMatCache.has(colorHex)) {
      this.paintMatCache.set(
        colorHex,
        new THREE.MeshStandardMaterial({
          color: colorHex,
          roughness: 0.22,
          metalness: 0.52,
        })
      );
    }
    return this.paintMatCache.get(colorHex)!;
  }

  private getHatchRearMat(colorHex: number): THREE.MeshLambertMaterial {
    if (!this.hatchRearCache.has(colorHex)) {
      this.hatchRearCache.set(
        colorHex,
        new THREE.MeshLambertMaterial({
          map: createPhotoCarRearTexture('./textures/car-hatch-rear.jpg', colorHex),
        })
      );
    }
    return this.hatchRearCache.get(colorHex)!;
  }

  private getSedanRearMat(colorHex: number): THREE.MeshLambertMaterial {
    if (!this.sedanRearCache.has(colorHex)) {
      this.sedanRearCache.set(
        colorHex,
        new THREE.MeshLambertMaterial({
          map: createPhotoCarRearTexture('./textures/car-sedan-rear.jpg', colorHex),
        })
      );
    }
    return this.sedanRearCache.get(colorHex)!;
  }

  private getSideDetailMat(colorHex: number, isSedan: boolean): THREE.MeshStandardMaterial {
    const key = `${colorHex}_${isSedan ? 1 : 0}`;
    if (!this.sideDetailCache.has(key)) {
      this.sideDetailCache.set(
        key,
        new THREE.MeshStandardMaterial({
          map: createCarSideDetailTexture(colorHex, isSedan),
          roughness: 0.26,
          metalness: 0.45,
        })
      );
    }
    return this.sideDetailCache.get(key)!;
  }

  private getFrontMat(colorHex: number): THREE.MeshLambertMaterial {
    if (!this.frontMatCache.has(colorHex)) {
      this.frontMatCache.set(
        colorHex,
        new THREE.MeshLambertMaterial({
          map: createCarFrontTexture(colorHex),
        })
      );
    }
    return this.frontMatCache.get(colorHex)!;
  }

  private createVehicle(s: number, lane: number, oncoming: boolean): TrafficCar {
    const r = Math.random();
    let kind: VehicleKind = 'sedan';
    if (!oncoming && lane >= 2 && r < 0.24) kind = 'truck';
    else if (lane >= 1 && r < 0.42) kind = 'van';
    else if (r < 0.74) kind = 'hatch';

    const dims = {
      hatch: { w: 1.66, h: 1.40, l: 3.96 },
      sedan: { w: 1.74, h: 1.42, l: 4.50 },
      van: { w: 1.92, h: 2.16, l: 4.98 },
      truck: { w: 2.38, h: 3.30, l: 7.45 },
    }[kind];

    const mesh = this.buildVehicleMesh(kind, dims.w, dims.h, dims.l, oncoming);

    const baseKmh = oncoming
      ? 80 + Math.random() * 25
      : 104 - lane * 9 + (Math.random() - 0.5) * 14 - (kind === 'truck' ? 10 : 0);

    const lateral = oncoming
      ? ONCOMING_LANES[lane]
      : FORWARD_LANES[lane] + (Math.random() - 0.5) * 0.28;

    return {
      mesh,
      s,
      lane,
      lateral,
      speed: (oncoming ? -1 : 1) * (baseKmh / 3.6),
      halfLength: dims.l * 0.5,
      halfWidth: dims.w * 0.5,
      oncoming,
      passedByPlayer: false,
    };
  }

  private buildVehicleMesh(
    kind: VehicleKind,
    w: number,
    h: number,
    l: number,
    oncoming: boolean
  ): THREE.Group {
    const g = new THREE.Group();

    const color =
      kind === 'truck' || kind === 'van'
        ? Math.random() < 0.68
          ? 0xe4e6e4
          : 0x355375
        : CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)];

    const paintMat = this.getPaintMat(color);

    // Soft grounded contact shadow right above tarmac
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.24, l * 1.12), this.shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.032;
    g.add(shadow);

    if (kind === 'truck') {
      // Cargo box with real photographic French rear doors + corrugated aluminum sides!
      const cargoH = h - 0.72;
      const cargoL = l * 0.72;
      const cargo = new THREE.Mesh(
        new THREE.BoxGeometry(w, cargoH, cargoL),
        [
          this.truckSideMat,
          this.truckSideMat,
          this.truckRoofMat,
          this.darkUnderbodyMat,
          this.truckRoofMat,
          this.truckRearMat,
        ]
      );
      cargo.position.set(0, 0.72 + cargoH * 0.5, -l * 0.14);
      g.add(cargo);

      // Dark chassis beam, fuel tank & rear rubber mudflaps
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(w * 0.86, 0.26, l * 0.90), this.darkUnderbodyMat);
      chassis.position.set(0, 0.58, 0);
      g.add(chassis);

      for (const side of [-1, 1]) {
        const flap = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.44, 0.04), this.bumperMat);
        flap.position.set(side * (w * 0.37), 0.34, -l * 0.48);
        g.add(flap);
      }

      // Forward cab + tapered aerodynamic roof wind deflector fairing
      const cabColor = CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)];
      const cabMat = this.getPaintMat(cabColor);
      const cab = new THREE.Mesh(this.truckCabGeo, cabMat);
      cab.position.set(0, 0, l * 0.37);
      g.add(cab);

      const deflector = new THREE.Mesh(this.truckDeflectorGeo, [cabMat, cabMat]);
      deflector.position.set(0, 0, l * 0.37);
      g.add(deflector);

      // Cab windshield
      const wind = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.84, 0.84), this.glassMat);
      wind.position.set(0, 2.02, l * 0.37 + 0.81);
      wind.rotation.x = -0.36;
      g.add(wind);

      // Front grille + French selective-yellow headlights
      const frontPlate = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.88, 0.68),
        this.getFrontMat(cabColor)
      );
      frontPlate.position.set(0, 1.02, l * 0.37 + 1.02);
      g.add(frontPlate);

      // Tall vertical commercial truck side mirrors
      for (const side of [-1, 1]) {
        const mir = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.42, 0.10), this.bumperMat);
        mir.position.set(side * (w * 0.54), 2.05, l * 0.37 + 0.55);
        g.add(mir);
      }

      this.addLightHalos(g, w * 0.42, 0.80, -l * 0.5 - 0.04, 0.92, l * 0.37 + 1.04, oncoming);
      this.addWheels(g, w, [-l * 0.36, -l * 0.16, l * 0.34], 0.45, 0.28);
    } else if (kind === 'van') {
      const lower = new THREE.Mesh(this.vanLowerGeo, paintMat);
      g.add(lower);

      // Tapered upper van body (side panels painted, front/rear windows dark glass)
      const cabin = new THREE.Mesh(this.vanCabinGeo, [paintMat, paintMat]);
      g.add(cabin);

      // Sloped van windshield
      const fWind = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.80, 0.82), this.glassMat);
      fWind.position.set(0, 1.72, 1.38);
      fWind.rotation.x = -0.66;
      g.add(fWind);

      // Side front door windows + dark side rubbing strip
      for (const side of [-1, 1]) {
        const sw = new THREE.Mesh(new THREE.PlaneGeometry(1.05, 0.60), this.glassMat);
        sw.position.set(side * (w * 0.48), 1.62, 0.72);
        sw.rotation.y = side * (Math.PI / 2);
        sw.rotation.z = side * 0.11;
        g.add(sw);

        const rub = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.11, l * 0.82), this.bumperMat);
        rub.position.set(side * (w * 0.505), 0.62, -0.05);
        g.add(rub);
      }

      // Rear van windows + photographic rear tailgate/bumper
      const rWin = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.76, 0.56), this.glassMat);
      rWin.position.set(0, 1.68, -2.44);
      rWin.rotation.y = Math.PI;
      g.add(rWin);

      const rearPanel = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.90, 0.80),
        this.getHatchRearMat(color)
      );
      rearPanel.position.set(0, 0.74, -2.51);
      rearPanel.rotation.y = Math.PI;
      g.add(rearPanel);

      const frontPanel = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.90, 0.56),
        this.getFrontMat(color)
      );
      frontPanel.position.set(0, 0.68, 2.51);
      g.add(frontPanel);

      this.addBumpers(g, w, 2.50, -2.50, 0.44);
      this.addLightHalos(g, w * 0.37, 0.82, -2.54, 0.74, 2.54, oncoming);
      this.addMirrors(g, w, 1.48, 1.12);
      this.addWheels(g, w, [-l * 0.32, l * 0.31], 0.36, 0.23);
    } else {
      // --- Sculpted 1989 French Hatchback or Sedan with true tapered 3D cabin & photo rear fascia! ---
      const isSedan = kind === 'sedan';
      const lower = new THREE.Mesh(isSedan ? this.sedanLowerGeo : this.hatchLowerGeo, paintMat);
      g.add(lower);

      // Tapered 3D tumblehome greenhouse (Group 0 = sky-reflective glass, Group 1 = painted roof!)
      const cabin = new THREE.Mesh(
        isSedan ? this.sedanCabinGeo : this.hatchCabinGeo,
        [this.glassMat, paintMat]
      );
      g.add(cabin);

      // Painted B-pillar & C-pillar body trim framing the side windows for authentic realism!
      const bPillarZ = isSedan ? -0.34 : -0.68;
      const pillarMat = this.bumperMat;
      for (const side of [-1, 1]) {
        const bp = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.52, 0.09), pillarMat);
        bp.position.set(side * (w * 0.42), 1.14, bPillarZ);
        bp.rotation.z = side * 0.28;
        g.add(bp);
      }

      // Realistic door seams, flush black door handles & rubbing strip along left & right flanks!
      const sideMat = this.getSideDetailMat(color, isSedan);
      const sideLen = isSedan ? 3.92 : 3.44;
      for (const side of [-1, 1]) {
        const flank = new THREE.Mesh(new THREE.PlaneGeometry(sideLen, 0.58), sideMat);
        flank.position.set(side * (w * 0.504), 0.58, 0);
        flank.rotation.y = side * (Math.PI / 2);
        g.add(flank);
      }

      const rearZ = isSedan ? -2.31 : -2.025;
      const frontZ = isSedan ? 2.27 : 1.985;

      // Photorealistic 1989 French rear tailgate/trunk + multi-chamber taillights + black "75" Paris plate!
      const rearPanel = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.94, 0.60),
        isSedan ? this.getSedanRearMat(color) : this.getHatchRearMat(color)
      );
      rearPanel.position.set(0, 0.57, rearZ);
      rearPanel.rotation.y = Math.PI;
      g.add(rearPanel);

      // Front grille + French selective-yellow headlights
      const frontPanel = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.92, 0.44),
        this.getFrontMat(color)
      );
      frontPanel.position.set(0, 0.50, frontZ);
      g.add(frontPanel);

      // 3D wrap-around matte dark 1980s front & rear bumpers + dark lower chassis pan
      this.addBumpers(g, w, frontZ - 0.03, rearZ + 0.03, 0.36);

      // Rear windscreen wiper on hatchbacks + thin black roof antenna
      if (!isSedan) {
        const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.018, 0.018), this.bumperMat);
        wiper.position.set(0.06, 0.94, -1.86);
        wiper.rotation.z = 0.14;
        g.add(wiper);
      }

      // Chrome exhaust tailpipe peeking beneath left rear bumper
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.18, 8), this.chromeMat);
      pipe.rotation.x = Math.PI / 2;
      pipe.position.set(-w * 0.34, 0.24, rearZ - 0.04);
      g.add(pipe);

      // Glowing red taillight halos (and yellow headlight halos for oncoming traffic!)
      const tailY = isSedan ? 0.63 : 0.64;
      this.addLightHalos(g, w * 0.38, tailY, rearZ - 0.02, 0.56, frontZ + 0.03, oncoming);
      this.addMirrors(g, w, 0.96, isSedan ? 0.62 : 0.32);
      this.addWheels(g, w, [-l * 0.31, l * 0.31], 0.315, 0.205);
    }

    return g;
  }

  private addBumpers(g: THREE.Group, w: number, frontZ: number, rearZ: number, y: number): void {
    const bGeo = new THREE.BoxGeometry(w * 1.01, 0.17, 0.14);
    const rearB = new THREE.Mesh(bGeo, this.bumperMat);
    rearB.position.set(0, y, rearZ);
    g.add(rearB);

    const frontB = new THREE.Mesh(bGeo, this.bumperMat);
    frontB.position.set(0, y, frontZ);
    g.add(frontB);
  }

  private addLightHalos(
    g: THREE.Group,
    xOff: number,
    tailY: number,
    tailZ: number,
    headY: number,
    headZ: number,
    oncoming: boolean
  ): void {
    if (!oncoming) {
      // Soft realistic red brake/taillight glow on cars ahead of our bike!
      const haloGeo = new THREE.PlaneGeometry(0.56, 0.34);
      for (const side of [-1, 1]) {
        const h = new THREE.Mesh(haloGeo, this.tailGlowMat);
        h.position.set(side * xOff, tailY, tailZ);
        h.rotation.y = Math.PI;
        g.add(h);
      }
    } else {
      // Iconic 1989 French selective-yellow headlight glow streaming toward us on Périphérique Extérieur!
      const haloGeo = new THREE.PlaneGeometry(0.72, 0.44);
      for (const side of [-1, 1]) {
        const h = new THREE.Mesh(haloGeo, this.headGlowMat);
        h.position.set(side * xOff, headY, headZ);
        g.add(h);
      }
    }
  }

  private addMirrors(g: THREE.Group, w: number, y: number, z: number): void {
    for (const side of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.085, 0.075), this.bumperMat);
      m.position.set(side * (w * 0.53), y, z);
      g.add(m);
    }
  }

  private addWheels(
    g: THREE.Group,
    w: number,
    zPositions: number[],
    radius: number,
    tireWidth: number
  ): void {
    const key = `${radius}_${tireWidth}`;
    let wheelGeo = this.wheelGeoCache.get(key);
    if (!wheelGeo) {
      wheelGeo = new THREE.CylinderGeometry(radius, radius, tireWidth, 14);
      wheelGeo.rotateZ(Math.PI / 2);
      this.wheelGeoCache.set(key, wheelGeo);
    }

    // Single mesh per wheel using photographic 1980s European steel rim & rubber tire texture!
    const wheelMats = [this.tireTreadMat, this.wheelFaceMat, this.wheelFaceMat];

    for (const sx of [-1, 1]) {
      for (const sz of zPositions) {
        const x = sx * (w * 0.465);
        const wheel = new THREE.Mesh(wheelGeo, wheelMats);
        wheel.position.set(x, radius, sz);
        g.add(wheel);
      }
    }
  }

  public update(
    dt: number,
    playerS: number,
    playerLat: number,
    playerSpeedMs: number,
    invulnerable: boolean
  ): TrafficStepResult {
    const result: TrafficStepResult = { crashed: false, pushDir: 0, nearMiss: null };

    let maxFwdS = playerS + 280;
    for (const v of this.vehicles) {
      if (!v.oncoming && v.s > maxFwdS) maxFwdS = v.s;
    }

    const totalLen = this.spline.totalLength;
    const frame = this.tmpFrame;
    const bikeHalfW = 0.38;
    const bikeHalfL = 1.05;

    for (const v of this.vehicles) {
      v.s += v.speed * dt;

      if (!v.oncoming && v.s < playerS - 45) {
        const gap =
          this.density === 'heavy'
            ? 16 + Math.random() * 22
            : this.density === 'light'
              ? 28 + Math.random() * 38
              : 20 + Math.random() * 28;
        v.s = Math.min(totalLen - 30, Math.max(playerS + 340, maxFwdS + gap));
        maxFwdS = v.s;
        v.lane = this.pickLane(v.s);
        v.lateral = FORWARD_LANES[v.lane] + (Math.random() - 0.5) * 0.28;
        v.passedByPlayer = false;
      }

      if (v.oncoming && v.s < playerS - 60) {
        v.s = Math.min(totalLen - 20, playerS + 480 + Math.random() * 260);
        v.lane = Math.floor(Math.random() * 4);
        v.lateral = ONCOMING_LANES[v.lane];
      }

      const relS = v.s - playerS;
      if (v.s >= totalLen - 5 || v.s <= 5 || relS < -18 || relS > 580) {
        v.mesh.visible = false;
        continue;
      }
      v.mesh.visible = true;

      this.spline.getFrameAt(v.s, frame);
      v.mesh.position.copy(frame.position).addScaledVector(frame.right, v.lateral);

      const yaw = Math.atan2(frame.tangent.x, frame.tangent.z) + (v.oncoming ? Math.PI : 0);
      v.mesh.rotation.set(0, yaw, 0);

      if (!v.oncoming) {
        const ds = Math.abs(v.s - playerS);
        const dLat = Math.abs(v.lateral - playerLat);

        if (!invulnerable && ds < v.halfLength + bikeHalfL && dLat < v.halfWidth + bikeHalfW) {
          result.crashed = true;
          result.pushDir = playerLat >= v.lateral ? 1 : -1;
          v.s += 12;
        } else if (
          !v.passedByPlayer &&
          playerS > v.s + v.halfLength * 0.4 &&
          playerS < v.s + v.halfLength + 6.0 &&
          playerSpeedMs > v.speed + 10
        ) {
          v.passedByPlayer = true;
          if (dLat < v.halfWidth + 1.55) {
            const relSpeedKmh = (playerSpeedMs - v.speed) * 3.6;
            const pan = Math.max(-0.85, Math.min(0.85, (v.lateral - playerLat) * 0.4));
            result.nearMiss = { relSpeedKmh, pan };
          }
        }
      }
    }

    return result;
  }
}
