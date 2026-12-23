import * as THREE from 'three';
import { BuildingData, BuildingStyle, OrthoBounds, OsmWorldData } from './types';
import { TrackFrame, TrackSpline } from './track';
import {
  createAsphaltTextures,
  createBarrierTexture,
  createFacadeMaps,
  createGantrySignTexture,
  createLightGlowTexture,
  createMansardRoofTexture,
  createTunnelCeilingTexture,
} from './textures';

export interface BuiltWorld {
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  ambientLight: THREE.AmbientLight;
  fog: THREE.FogExp2;
  waterMesh: THREE.Mesh | null;
  setGoogleTilesMode: (enabled: boolean) => void;
  updateEnvironment: (
    timeSec: number,
    inTunnel: boolean,
    dt: number,
    cameraPos?: THREE.Vector3
  ) => void;
}

const ROAD_HALF_WIDTH = 7.8; // 15.6m total (4 lanes x 3.5m + shoulders)
const OPP_OFFSET = -17.6;    // Opposite carriageway (Périphérique Extérieur) center to the left (-right)

export function buildParisWorld(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  data: OsmWorldData,
  spline: TrackSpline,
  orthoBounds: OrthoBounds
): BuiltWorld {
  const texLoader = new THREE.TextureLoader();

  // --- 1. Atmospheric Golden-Hour Paris Sky, Real PMREM Reflections & Lighting ---
  const fog = new THREE.FogExp2(0xcbc2ae, 0.00048);
  scene.fog = fog;
  scene.background = new THREE.Color(0xcbc2ae);

  // Keep sky dome well inside camera.far (4200m) and centered on the camera every frame
  // so the far clipping plane can NEVER punch a black circular hole in the horizon!
  const skyMesh = createSkyDome(3200);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -100;
  scene.add(skyMesh);

  // Bake real PBR reflection environment map from our golden-hour sky
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(createSkyDome(50));
  const envGround = new THREE.Mesh(
    new THREE.PlaneGeometry(120, 120),
    new THREE.MeshBasicMaterial({ color: 0x3a3732 })
  );
  envGround.rotation.x = -Math.PI / 2;
  envGround.position.y = -2;
  envScene.add(envGround);
  const envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.85;
  pmrem.dispose();

  const hemiLight = new THREE.HemisphereLight(0xdbe8ff, 0x5c5346, 0.78);
  scene.add(hemiLight);

  const ambientLight = new THREE.AmbientLight(0xffeedd, 0.25);
  scene.add(ambientLight);

  const sunLight = new THREE.DirectionalLight(0xfff0d4, 2.25);
  sunLight.position.set(-900, 500, 420);
  scene.add(sunLight);

  // Group holding replaceable offline OSM city backdrop (hidden when Google Photorealistic 3D Tiles are active!)
  const osmBackdropGroup = new THREE.Group();
  scene.add(osmBackdropGroup);

  // --- 2. Real Satellite Orthophoto Paris Terrain (/data/paris-ortho.jpg) ---
  const orthoTex = texLoader.load('./data/paris-ortho.jpg');
  orthoTex.colorSpace = THREE.SRGBColorSpace;
  orthoTex.anisotropy = 8;

  const distantGroundGeo = new THREE.PlaneGeometry(24000, 24000);
  distantGroundGeo.rotateX(-Math.PI / 2);
  const distantGround = new THREE.Mesh(
    distantGroundGeo,
    new THREE.MeshLambertMaterial({ color: 0x575b54 })
  );
  distantGround.position.set(0, -3.2, 0);
  osmBackdropGroup.add(distantGround);

  const orthoW = orthoBounds.maxX - orthoBounds.minX;
  const orthoH = orthoBounds.maxZ - orthoBounds.minZ;
  const orthoGeo = new THREE.PlaneGeometry(orthoW, orthoH);
  orthoGeo.rotateX(-Math.PI / 2);
  const orthoGround = new THREE.Mesh(
    orthoGeo,
    new THREE.MeshLambertMaterial({
      map: orthoTex,
    })
  );
  orthoGround.position.set(
    (orthoBounds.minX + orthoBounds.maxX) * 0.5,
    -2.25,
    (orthoBounds.minZ + orthoBounds.maxZ) * 0.5
  );
  osmBackdropGroup.add(orthoGround);

  // --- 3. Real OSM Motorway Ribbons (Intérieur + Extérieur), Barriers & Bridge Piers ---
  buildMotorway(scene, spline);

  // --- 4. Real OSM Tunnels (Parc des Princes, Auteuil, Porte Maillot, Bagnolet, etc.) ---
  buildTunnels(scene, spline, texLoader);

  // --- 5. Authentic French Motorway Gantries at Real OSM Portes + Median Streetlights ---
  buildGantries(scene, spline, data);
  buildStreetlights(scene, spline);

  // --- 6. Fog-Respecting Reflective Seine River + Photorealistic Parisian Plane Trees ---
  const waterMesh = buildWater(osmBackdropGroup, data);
  buildParksAndTrees(osmBackdropGroup, spline, texLoader);

  // --- 7. Real OSM Paris Buildings (photographic facades, satellite roofs & mansard roofs) ---
  buildOsmBuildings(osmBackdropGroup, data.buildings, orthoTex, orthoBounds);

  // --- 8. Iconic Paris Skyline Landmarks & Construction Tower Cranes ---
  buildLandmarks(osmBackdropGroup, data);
  const craneJibs = buildConstructionCranes(osmBackdropGroup, spline);

  const setGoogleTilesMode = (enabled: boolean) => {
    osmBackdropGroup.visible = !enabled;
  };

  let tunnelBlend = 0;
  const outdoorFogColor = new THREE.Color(0xcbc2ae);
  const tunnelFogColor = new THREE.Color(0x130a06); // Deep dark warm-umber tunnel depth (high contrast for sodium/red lights!)
  const outdoorHemiSky = new THREE.Color(0xdbe8ff);
  const tunnelHemiSky = new THREE.Color(0xffb83c); // Warm golden-yellow overhead sodium spill
  const outdoorHemiGround = new THREE.Color(0x5c5346);
  const tunnelHemiGround = new THREE.Color(0x4a1608); // Subtle dark red-amber tarmac bounce
  const outdoorAmbient = new THREE.Color(0xffeedd);
  const tunnelAmbient = new THREE.Color(0x7d3214); // Low moody warm shadow fill (keeps ceiling dark & realistic!)
  const outdoorSun = new THREE.Color(0xfff0d4);
  const tunnelSun = new THREE.Color(0xff9220);

  const updateEnvironment = (
    timeSec: number,
    inTunnel: boolean,
    dt: number,
    cameraPos?: THREE.Vector3
  ) => {
    if (cameraPos) {
      skyMesh.position.copy(cameraPos);
    }
    if (skyMesh.material instanceof THREE.ShaderMaterial && skyMesh.material.uniforms.uTime) {
      skyMesh.material.uniforms.uTime.value = timeSec;
    }

    // Gently slew Paris construction tower cranes in the afternoon breeze
    for (let i = 0; i < craneJibs.length; i++) {
      craneJibs[i].rotation.y = craneJibs[i].userData.baseYaw + Math.sin(timeSec * 0.08 + i * 1.9) * 0.35;
    }

    const target = inTunnel ? 1 : 0;
    tunnelBlend += (target - tunnelBlend) * Math.min(1, dt * 6.5);

    sunLight.intensity = THREE.MathUtils.lerp(2.25, 0.06, tunnelBlend);
    sunLight.color.copy(outdoorSun).lerp(tunnelSun, tunnelBlend);

    hemiLight.intensity = THREE.MathUtils.lerp(0.78, 0.56, tunnelBlend);
    hemiLight.color.copy(outdoorHemiSky).lerp(tunnelHemiSky, tunnelBlend);
    hemiLight.groundColor.copy(outdoorHemiGround).lerp(tunnelHemiGround, tunnelBlend);

    ambientLight.intensity = THREE.MathUtils.lerp(0.25, 0.28, tunnelBlend);
    ambientLight.color.copy(outdoorAmbient).lerp(tunnelAmbient, tunnelBlend);

    scene.environmentIntensity = THREE.MathUtils.lerp(0.85, 0.14, tunnelBlend);
    fog.color.copy(outdoorFogColor).lerp(tunnelFogColor, tunnelBlend);
    if (scene.background instanceof THREE.Color) {
      scene.background.copy(fog.color);
    }
    fog.density = THREE.MathUtils.lerp(0.00048, 0.0017, tunnelBlend);
  };

  return {
    sunLight,
    hemiLight,
    ambientLight,
    fog,
    waterMesh,
    setGoogleTilesMode,
    updateEnvironment,
  };
}

function createSkyDome(radius = 3200): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(radius, 36, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(-0.78, 0.34, 0.36).normalize() },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec3 vWorldDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = rot * p * 2.04 + vec2(11.7, 5.3);
          a *= 0.48;
        }
        return v;
      }

      void main() {
        vec3 d = normalize(vWorldDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 horizon = vec3(0.85, 0.78, 0.69);
        vec3 midSky  = vec3(0.41, 0.58, 0.79);
        vec3 zenith  = vec3(0.16, 0.31, 0.56);

        vec3 col = mix(horizon, midSky, pow(h, 0.42));
        col = mix(col, zenith, pow(h, 1.35));

        float sunDot = max(dot(d, uSunDir), 0.0);
        col += vec3(1.0, 0.66, 0.34) * pow(sunDot, 10.0) * 0.36;
        col += vec3(1.0, 0.94, 0.82) * smoothstep(0.9985, 0.9996, sunDot) * 1.4;

        // Soft drifting Parisian afternoon cumulus clouds!
        if (d.y > 0.015) {
          vec2 cloudUV = d.xz / (d.y + 0.16) * 0.58 + vec2(uTime * 0.0045, uTime * 0.0022);
          float c1 = fbm(cloudUV);
          float c2 = fbm(cloudUV * 2.1 + vec2(3.4, -2.1));
          float density = smoothstep(0.46, 0.76, c1 * 0.78 + c2 * 0.28);

          // Perspective fade into horizon haze so clouds blend seamlessly
          float horizonFade = smoothstep(0.015, 0.22, d.y);
          density *= horizonFade * 0.86;

          // Lit warm cream tops & soft cool blue-grey undersides
          float sunEdge = smoothstep(0.42, 0.78, c1 - c2 * 0.22);
          vec3 cloudShadow = vec3(0.56, 0.60, 0.67);
          vec3 cloudLit = mix(vec3(0.97, 0.94, 0.89), vec3(1.0, 0.88, 0.72), pow(sunDot, 2.0));
          vec3 cloudCol = mix(cloudShadow, cloudLit, sunEdge);

          col = mix(col, cloudCol, density);
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return new THREE.Mesh(skyGeo, skyMat);
}

/**
 * Extrudes continuous 3D road ribbons, concrete Jersey barriers, embankments, and bridge piers.
 */
function buildMotorway(scene: THREE.Scene, spline: TrackSpline): void {
  const { map: asphaltMap, roughnessMap: asphaltRough, bumpMap: asphaltBump } = createAsphaltTextures();
  const barrierTex = createBarrierTexture();

  const samples = spline.samples;
  const n = samples.length;
  const frames = samples.map((s) => spline.getFrameAt(s.s));

  function buildRibbon(
    latLeft: number,
    latRight: number,
    yLeft: number,
    yRight: number,
    vRepeatMeters: number,
    flipUV = false
  ): THREE.BufferGeometry {
    const positions = new Float32Array(n * 2 * 3);
    const uvs = new Float32Array(n * 2 * 2);
    const indices: number[] = [];

    for (let i = 0; i < n; i++) {
      const f = frames[i];
      const v = samples[i].s / vRepeatMeters;

      const lx = f.position.x + f.right.x * latLeft;
      const ly = f.position.y + yLeft;
      const lz = f.position.z + f.right.z * latLeft;

      const rx = f.position.x + f.right.x * latRight;
      const ry = f.position.y + yRight;
      const rz = f.position.z + f.right.z * latRight;

      const pIdx = i * 6;
      positions[pIdx] = lx;
      positions[pIdx + 1] = ly;
      positions[pIdx + 2] = lz;
      positions[pIdx + 3] = rx;
      positions[pIdx + 4] = ry;
      positions[pIdx + 5] = rz;

      const uIdx = i * 4;
      uvs[uIdx] = flipUV ? 1 : 0;
      uvs[uIdx + 1] = v;
      uvs[uIdx + 2] = flipUV ? 0 : 1;
      uvs[uIdx + 3] = v;

      if (i < n - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  const roadMat = new THREE.MeshStandardMaterial({
    map: asphaltMap,
    roughnessMap: asphaltRough,
    roughness: 0.82,
    metalness: 0.06,
  });

  scene.add(new THREE.Mesh(buildRibbon(-ROAD_HALF_WIDTH, ROAD_HALF_WIDTH, 0, 0, 24, false), roadMat));
  scene.add(
    new THREE.Mesh(
      buildRibbon(OPP_OFFSET - ROAD_HALF_WIDTH, OPP_OFFSET + ROAD_HALF_WIDTH, 0, 0, 24, true),
      roadMat
    )
  );

  const barrierMat = new THREE.MeshLambertMaterial({
    map: barrierTex,
  });

  const addBarrierWall = (latCenter: number, halfThick: number, height: number) => {
    const rightFace = buildRibbon(latCenter + halfThick, latCenter + halfThick, height, 0, 12);
    const leftFace = buildRibbon(latCenter - halfThick, latCenter - halfThick, 0, height, 12);
    const topCap = buildRibbon(latCenter - halfThick, latCenter + halfThick, height, height, 12);
    scene.add(new THREE.Mesh(rightFace, barrierMat));
    scene.add(new THREE.Mesh(leftFace, barrierMat));
    scene.add(new THREE.Mesh(topCap, barrierMat));
  };

  addBarrierWall(-8.8, 0.75, 1.05);
  addBarrierWall(8.2, 0.45, 1.12);
  addBarrierWall(OPP_OFFSET - 8.2, 0.45, 1.12);

  // Metallic top rail along right parapet & median (classic Parisian highway guardrail feel!)
  const railMat = new THREE.MeshStandardMaterial({
    color: 0x9aa2aa,
    roughness: 0.35,
    metalness: 0.8,
  });
  scene.add(new THREE.Mesh(buildRibbon(8.05, 8.35, 1.24, 1.24, 16), railMat));
  scene.add(new THREE.Mesh(buildRibbon(-9.15, -8.45, 1.18, 1.18, 16), railMat));

  const skirtMat = new THREE.MeshStandardMaterial({
    color: 0x5c6064,
    roughness: 0.92,
    metalness: 0.04,
  });
  scene.add(new THREE.Mesh(buildRibbon(8.65, 8.65, 0.1, -3.2, 16), skirtMat));
  scene.add(
    new THREE.Mesh(
      buildRibbon(OPP_OFFSET - 8.65, OPP_OFFSET - 8.65, -3.2, 0.1, 16),
      skirtMat
    )
  );

  // Bridge piers under Pont Aval / viaducts
  const pierGeo = new THREE.BoxGeometry(2.6, 9, 2.2);
  const pierMat = new THREE.MeshStandardMaterial({ color: 0x767874, roughness: 0.9 });
  const pierMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';

  for (let i = 0; i < n; i += 9) {
    if (samples[i].bridge !== 1 || samples[i].y < 2.2) continue;
    const f = frames[i];
    for (const lat of [-18, -8.8, 3.5]) {
      dummy.position.set(
        f.position.x + f.right.x * lat,
        f.position.y - 4.8,
        f.position.z + f.right.z * lat
      );
      dummy.rotation.set(0, Math.atan2(f.tangent.x, f.tangent.z), 0);
      dummy.updateMatrix();
      pierMatrices.push(dummy.matrix.clone());
    }
  }

  if (pierMatrices.length > 0) {
    const inst = new THREE.InstancedMesh(pierGeo, pierMat, pierMatrices.length);
    pierMatrices.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
  }
}

/**
 * Photorealistic 1989 Paris Boulevard Périphérique tunnels for every real OSM `tunnel=1` span:
 * - Upright photographic glazed ceramic tile + diesel soot + concrete Jersey barrier walls
 * - Dark soot-stained concrete ceiling + 3D transverse structural ceiling beams
 * - 3D glowing golden-yellow sodium-vapor luminaire bars + additive orange-red optical bloom halos
 * - 3D red tunnel safety wall beacons + warm amber light pools on the dark tunnel asphalt
 */
function buildTunnels(
  scene: THREE.Scene,
  spline: TrackSpline,
  texLoader: THREE.TextureLoader
): void {
  const samples = spline.samples;
  const n = samples.length;

  const spans: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const inT = i < n && samples[i].tunnel === 1;
    if (inT && start === -1) start = i;
    if (!inT && start !== -1) {
      if (i - start >= 4) spans.push([start, i - 1]);
      start = -1;
    }
  }
  if (spans.length === 0) return;

  // Photorealistic 1980s Paris Périphérique tunnel wall (ceramic tiles, exhaust grime, concrete curb)
  const wallTex = texLoader.load('./textures/tunnel-wall.jpg');
  wallTex.colorSpace = THREE.SRGBColorSpace;
  wallTex.wrapS = THREE.RepeatWrapping;
  wallTex.wrapT = THREE.ClampToEdgeWrapping;
  wallTex.anisotropy = 8;

  const ceilTex = createTunnelCeilingTexture();

  // NON-emissive realistic glazed ceramic wall — lit strictly by real sodium lights & bike headlight!
  const wallMat = new THREE.MeshStandardMaterial({
    map: wallTex,
    roughness: 0.48,
    metalness: 0.08,
    side: THREE.DoubleSide,
  });

  // Dark soot-stained matte concrete ceiling (zero fake orange paint!)
  const ceilMat = new THREE.MeshStandardMaterial({
    map: ceilTex,
    roughness: 0.88,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });

  const roofDeckMat = new THREE.MeshLambertMaterial({
    color: 0x5d6166,
  });

  const portalMat = new THREE.MeshStandardMaterial({
    color: 0x3b3d40,
    roughness: 0.88,
  });

  const TUNNEL_H = 5.65;
  const LEFT_X = -8.4;
  const RIGHT_X = 8.4;

  // Collect 3D architectural instance transforms across all tunnel spans
  const ribMatrices: THREE.Matrix4[] = [];
  const lampMatrices: THREE.Matrix4[] = [];
  const haloMatrices: THREE.Matrix4[] = [];
  const poolMatrices: THREE.Matrix4[] = [];
  const redBeaconMatrices: THREE.Matrix4[] = [];
  const redHaloMatrices: THREE.Matrix4[] = [];

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';

  for (const [i0, i1] of spans) {
    const count = i1 - i0 + 1;
    const frames: TrackFrame[] = [];
    for (let i = i0; i <= i1; i++) frames.push(spline.getFrameAt(samples[i].s));

    // Upright wall strip: u = distance along tunnel (6.2m per square photo tile), v = 0 bottom curb -> 1 top cove
    const makeWallStrip = (xOff: number, faceInwardRight: boolean): THREE.BufferGeometry => {
      const pos = new Float32Array(count * 2 * 3);
      const uv = new Float32Array(count * 2 * 2);
      const idx: number[] = [];

      for (let k = 0; k < count; k++) {
        const f = frames[k];
        const uAlong = (samples[i0 + k].s - samples[i0].s) / 6.2;
        const pi = k * 6;
        // Bottom vertex (y = 0 -> v = 0, concrete Jersey curb)
        pos[pi] = f.position.x + f.right.x * xOff;
        pos[pi + 1] = f.position.y;
        pos[pi + 2] = f.position.z + f.right.z * xOff;
        // Top vertex (y = TUNNEL_H -> v = 1, dark concrete ceiling cove)
        pos[pi + 3] = f.position.x + f.right.x * xOff;
        pos[pi + 4] = f.position.y + TUNNEL_H;
        pos[pi + 5] = f.position.z + f.right.z * xOff;

        const ui = k * 4;
        uv[ui] = uAlong;
        uv[ui + 1] = 0;
        uv[ui + 2] = uAlong;
        uv[ui + 3] = 1;

        if (k < count - 1) {
          const a = k * 2;
          if (faceInwardRight) {
            // Left wall: normal points +right (into tunnel)
            idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
          } else {
            // Right wall: normal points -right (into tunnel)
            idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
        }
      }

      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };

    const makeHorizontalStrip = (
      x0: number,
      x1: number,
      yOff: number,
      vStep: number,
      faceDown: boolean
    ): THREE.BufferGeometry => {
      const pos = new Float32Array(count * 2 * 3);
      const uv = new Float32Array(count * 2 * 2);
      const idx: number[] = [];

      for (let k = 0; k < count; k++) {
        const f = frames[k];
        const v = (samples[i0 + k].s - samples[i0].s) / vStep;
        const pi = k * 6;
        pos[pi] = f.position.x + f.right.x * x0;
        pos[pi + 1] = f.position.y + yOff;
        pos[pi + 2] = f.position.z + f.right.z * x0;
        pos[pi + 3] = f.position.x + f.right.x * x1;
        pos[pi + 4] = f.position.y + yOff;
        pos[pi + 5] = f.position.z + f.right.z * x1;

        const ui = k * 4;
        uv[ui] = 0;
        uv[ui + 1] = v;
        uv[ui + 2] = 1;
        uv[ui + 3] = v;

        if (k < count - 1) {
          const a = k * 2;
          if (faceDown) {
            idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
          } else {
            idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
        }
      }

      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };

    scene.add(new THREE.Mesh(makeWallStrip(LEFT_X, true), wallMat));
    scene.add(new THREE.Mesh(makeWallStrip(RIGHT_X, false), wallMat));
    scene.add(new THREE.Mesh(makeHorizontalStrip(LEFT_X, RIGHT_X, TUNNEL_H, 14, true), ceilMat));
    scene.add(
      new THREE.Mesh(
        makeHorizontalStrip(OPP_OFFSET - 9.0, RIGHT_X + 0.6, TUNNEL_H + 0.7, 20, false),
        roofDeckMat
      )
    );

    // Concrete tunnel entrance & exit portals
    for (const edgeIdx of [0, count - 1]) {
      const f = frames[edgeIdx];
      const beam = new THREE.Mesh(new THREE.BoxGeometry(36, 1.6, 2.0), portalMat);
      beam.position.set(
        f.position.x + f.right.x * -8.5,
        f.position.y + TUNNEL_H + 0.35,
        f.position.z + f.right.z * -8.5
      );
      beam.rotation.y = Math.atan2(f.tangent.x, f.tangent.z);
      scene.add(beam);
    }

    // Place 3D ceiling structural ribs, twin sodium-vapor luminaires, optical halos, road pools & red beacons
    const sStart = samples[i0].s + 7;
    const sEnd = samples[i1].s - 7;
    let fixtureIdx = 0;

    for (let s = sStart; s <= sEnd; s += 14) {
      const f = spline.getFrameAt(s);
      const yaw = Math.atan2(f.tangent.x, f.tangent.z);

      // 1. Transverse concrete ceiling beam
      dummy.position.set(f.position.x, f.position.y + TUNNEL_H - 0.16, f.position.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      ribMatrices.push(dummy.matrix.clone());

      // 2. Twin upper-cove sodium-vapor light fixtures + warm yellow/orange-red bloom halos + tarmac pools
      for (const side of [-1, 1]) {
        const lx = side * 7.45;
        const ly = TUNNEL_H - 0.34;
        const wx = f.position.x + f.right.x * lx;
        const wy = f.position.y + ly;
        const wz = f.position.z + f.right.z * lx;

        // Crisp glowing yellow-amber sodium tube bar angled inward at 35°
        dummy.position.set(wx, wy, wz);
        dummy.rotation.set(0, yaw, side * 0.55);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        lampMatrices.push(dummy.matrix.clone());

        // Soft additive yellow-to-red-orange lens bloom facing oncoming rider
        dummy.position.set(wx - f.right.x * side * 0.12, wy - 0.08, wz - f.right.z * side * 0.12);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        haloMatrices.push(dummy.matrix.clone());

        // Subtle warm golden-amber pool projected onto the dark tunnel tarmac below
        const px = f.position.x + f.right.x * (side * 4.5);
        const pz = f.position.z + f.right.z * (side * 4.5);
        dummy.position.set(px, f.position.y + 0.045, pz);
        dummy.rotation.set(-Math.PI / 2, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poolMatrices.push(dummy.matrix.clone());
      }

      // 3. Red tunnel safety wall beacons every 42m (every 3rd bay) on both ceramic walls
      if (fixtureIdx % 3 === 1) {
        for (const side of [-1, 1]) {
          const rx = side * 8.22;
          const ry = 2.65;
          const bx = f.position.x + f.right.x * rx;
          const by = f.position.y + ry;
          const bz = f.position.z + f.right.z * rx;

          dummy.position.set(bx, by, bz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          redBeaconMatrices.push(dummy.matrix.clone());

          dummy.position.set(bx - f.right.x * side * 0.16, by, bz - f.right.z * side * 0.16);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          redHaloMatrices.push(dummy.matrix.clone());
        }
      }

      fixtureIdx++;
    }
  }

  // Upload all 3D tunnel fixtures as ultra-fast InstancedMeshes (6 tiny draw calls for the whole 35 km ring!)
  const addInstances = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[]
  ) => {
    if (mats.length === 0) return;
    const im = new THREE.InstancedMesh(geo, mat, mats.length);
    for (let i = 0; i < mats.length; i++) im.setMatrixAt(i, mats[i]);
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    scene.add(im);
  };

  addInstances(
    new THREE.BoxGeometry(17.1, 0.36, 0.55),
    new THREE.MeshLambertMaterial({ color: 0x1a1817 }),
    ribMatrices
  );

  addInstances(
    new THREE.BoxGeometry(0.24, 0.12, 2.35),
    new THREE.MeshBasicMaterial({ color: 0xffe57f }),
    lampMatrices
  );

  const sodiumHaloTex = createLightGlowTexture('#ffe278', 'rgba(255, 76, 12, 0.52)');
  addInstances(
    new THREE.PlaneGeometry(4.6, 3.6),
    new THREE.MeshBasicMaterial({
      map: sodiumHaloTex,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    haloMatrices
  );

  const tarmacPoolTex = createLightGlowTexture('#ffaa38', 'rgba(255, 62, 10, 0.35)');
  addInstances(
    new THREE.PlaneGeometry(6.8, 11.5),
    new THREE.MeshBasicMaterial({
      map: tarmacPoolTex,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    poolMatrices
  );

  addInstances(
    new THREE.BoxGeometry(0.14, 0.32, 0.65),
    new THREE.MeshBasicMaterial({ color: 0xff2e14 }),
    redBeaconMatrices
  );

  const redHaloTex = createLightGlowTexture('#ff441c', 'rgba(210, 14, 6, 0.45)');
  addInstances(
    new THREE.PlaneGeometry(2.6, 2.6),
    new THREE.MeshBasicMaterial({
      map: redHaloTex,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    redHaloMatrices
  );
}

function buildGantries(scene: THREE.Scene, spline: TrackSpline, data: OsmWorldData): void {
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x858d96,
    roughness: 0.4,
    metalness: 0.78,
  });

  for (const porte of data.portes) {
    const signS = Math.max(90, porte.s - 130);
    const frame = spline.getFrameAt(signS);
    if (frame.tunnel) continue;

    const gantry = new THREE.Group();
    gantry.position.copy(frame.position);
    gantry.rotation.y = Math.atan2(frame.tangent.x, frame.tangent.z);

    const pillarGeo = new THREE.BoxGeometry(0.45, 8.2, 0.45);
    const leftPillar = new THREE.Mesh(pillarGeo, steelMat);
    leftPillar.position.set(-8.6, 4.1, 0);
    gantry.add(leftPillar);

    const rightPillar = new THREE.Mesh(pillarGeo, steelMat);
    rightPillar.position.set(8.6, 4.1, 0);
    gantry.add(rightPillar);

    const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(17.8, 0.55, 0.42), steelMat);
    crossBeam.position.set(0, 7.6, 0);
    gantry.add(crossBeam);

    const signTex = createGantrySignTexture(porte.name);
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      roughness: 0.35,
      metalness: 0.15,
    });
    const signBackMat = new THREE.MeshStandardMaterial({ color: 0x5c636b, roughness: 0.7 });
    const signBoard = new THREE.Mesh(
      new THREE.BoxGeometry(13.2, 3.1, 0.16),
      [signBackMat, signBackMat, signBackMat, signBackMat, signBackMat, signMat]
    );
    signBoard.position.set(0.4, 7.1, -0.22);
    gantry.add(signBoard);

    scene.add(gantry);
  }
}

function buildStreetlights(scene: THREE.Scene, spline: TrackSpline): void {
  const poleMatrices: THREE.Matrix4[] = [];
  const lampMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';

  for (let s = 40; s < spline.totalLength - 40; s += 38) {
    const f = spline.getFrameAt(s);
    if (f.tunnel) continue;
    const yaw = Math.atan2(f.tangent.x, f.tangent.z);

    dummy.position.set(
      f.position.x + f.right.x * -8.8,
      f.position.y + 5.2,
      f.position.z + f.right.z * -8.8
    );
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    poleMatrices.push(dummy.matrix.clone());

    dummy.position.set(
      f.position.x + f.right.x * -8.8,
      f.position.y + 10.1,
      f.position.z + f.right.z * -8.8
    );
    dummy.updateMatrix();
    lampMatrices.push(dummy.matrix.clone());
  }

  if (poleMatrices.length === 0) return;

  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x8d959e,
    roughness: 0.38,
    metalness: 0.82,
  });
  const poleInst = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.11, 0.16, 10.2, 6),
    poleMat,
    poleMatrices.length
  );
  poleMatrices.forEach((m, i) => poleInst.setMatrixAt(i, m));
  poleInst.instanceMatrix.needsUpdate = true;
  scene.add(poleInst);

  const armInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(5.6, 0.16, 0.22),
    poleMat,
    lampMatrices.length
  );
  lampMatrices.forEach((m, i) => armInst.setMatrixAt(i, m));
  armInst.instanceMatrix.needsUpdate = true;
  scene.add(armInst);
}

/**
 * Subtle sky-reflective Seine river glaze strictly over the real OSM water polygons,
 * using fog-respecting MeshStandardMaterial so it blends cleanly into the Paris horizon (zero dark blob!).
 */
function buildWater(scene: THREE.Object3D, data: OsmWorldData): THREE.Mesh | null {
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x2c4b57,
    roughness: 0.14,
    metalness: 0.72,
    transparent: true,
    opacity: 0.68,
    side: THREE.DoubleSide,
  });

  let primaryWater: THREE.Mesh | null = null;
  for (const poly of data.water) {
    const geo = triangulateFlatPoly(poly, -2.02);
    if (!geo) continue;
    const m = new THREE.Mesh(geo, waterMat);
    scene.add(m);
    primaryWater = m;
  }
  return primaryWater;
}

/**
 * Instanced crossed-card photorealistic Parisian plane trees (/textures/tree-paris.png)
 * lining Bois de Boulogne, embankments, and 16th arrondissement avenues!
 */
function buildParksAndTrees(
  scene: THREE.Object3D,
  spline: TrackSpline,
  texLoader: THREE.TextureLoader
): void {
  const treePositions: { x: number; y: number; z: number; h: number; w: number }[] = [];
  let rng = 4242;
  const rand = () => {
    rng = (rng * 16807) % 2147483647;
    return (rng - 1) / 2147483646;
  };

  // Scatter realistic Parisian plane trees along the entire 35 km ring (lush at Bois de Boulogne West & Bois de Vincennes SE!)
  for (let s = 80; s < spline.totalLength - 80; s += 55) {
    const f = spline.getFrameAt(s);
    if (f.bridge) continue;

    // West side = Bois de Boulogne (x < -4200), Southeast side = Bois de Vincennes (x > 4600 && z > 800)
    const inForest = f.position.x < -4200 || (f.position.x > 4600 && f.position.z > 600);
    const leftCount = inForest ? 3 : 1;
    for (let k = 0; k < leftCount; k++) {
      const lateral = -(29 + k * 22 + rand() * (inForest ? 36 : 22));
      const jitterS = (rand() - 0.5) * 32;
      const px = f.position.x + f.right.x * lateral + f.tangent.x * jitterS;
      const pz = f.position.z + f.right.z * lateral + f.tangent.z * jitterS;
      const h = 12.0 + rand() * 7.5;
      treePositions.push({
        x: px,
        y: f.tunnel ? f.position.y + 6.0 : -2.25,
        z: pz,
        h,
        w: h * (0.9 + rand() * 0.2),
      });
    }

    if (!f.tunnel && rand() < 0.5) {
      const lateral = 14 + rand() * 14;
      const h = 9.5 + rand() * 5.0;
      treePositions.push({
        x: f.position.x + f.right.x * lateral,
        y: -2.25,
        z: f.position.z + f.right.z * lateral,
        h,
        w: h * (0.85 + rand() * 0.2),
      });
    }
  }

  if (treePositions.length === 0) return;

  const treeTex = texLoader.load('./textures/tree-paris.png');
  treeTex.colorSpace = THREE.SRGBColorSpace;
  treeTex.anisotropy = 4;

  // Crossed 3D photographic tree cards using fast MeshLambertMaterial (zero heavy PBR/IBL overdraw!)
  const treeGeo = createCrossedTreeGeometry();
  const treeMat = new THREE.MeshLambertMaterial({
    map: treeTex,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });

  const treesInst = new THREE.InstancedMesh(treeGeo, treeMat, treePositions.length);
  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  const tint = new THREE.Color();

  treePositions.forEach((tp, i) => {
    dummy.position.set(tp.x, tp.y, tp.z);
    dummy.scale.set(tp.w, tp.h, tp.w);
    dummy.rotation.set(0, rand() * Math.PI, 0);
    dummy.updateMatrix();
    treesInst.setMatrixAt(i, dummy.matrix);

    // Subtle sunlit green / warm late-summer tint variety so forest looks genuinely organic
    tint.setHSL(0.24 + (rand() - 0.5) * 0.05, 0.14, 0.88 + (rand() - 0.5) * 0.2);
    treesInst.setColorAt(i, tint);
  });

  treesInst.instanceMatrix.needsUpdate = true;
  if (treesInst.instanceColor) treesInst.instanceColor.needsUpdate = true;
  scene.add(treesInst);
}

/**
 * Builds a crossed 2-plane 3D foliage card (pivot at base y=0, height=1, width=1)
 * with upward-biased normals so both sides catch warm Parisian afternoon sunlight evenly.
 */
function createCrossedTreeGeometry(): THREE.BufferGeometry {
  const pos = new Float32Array([
    // Plane 1 (XY)
    -0.5, 0, 0,   0.5, 0, 0,   0.5, 1, 0,
    -0.5, 0, 0,   0.5, 1, 0,  -0.5, 1, 0,
    // Plane 2 (ZY, rotated 90 deg)
    0, 0, -0.5,   0, 0, 0.5,   0, 1, 0.5,
    0, 0, -0.5,   0, 1, 0.5,   0, 1, -0.5,
  ]);
  const uv = new Float32Array([
    0, 0,  1, 0,  1, 1,
    0, 0,  1, 1,  0, 1,
    0, 0,  1, 0,  1, 1,
    0, 0,  1, 1,  0, 1,
  ]);
  // Upward-tilted soft spherical normals avoid harsh flat dark-side plane cuts!
  const norm = new Float32Array([
    -0.3, 0.85, 0.4,   0.3, 0.85, 0.4,   0.2, 0.95, 0.2,
    -0.3, 0.85, 0.4,   0.2, 0.95, 0.2,  -0.2, 0.95, 0.2,
     0.4, 0.85, -0.3,  0.4, 0.85, 0.3,   0.2, 0.95, 0.2,
     0.4, 0.85, -0.3,  0.2, 0.95, 0.2,   0.2, 0.95, -0.2,
  ]);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return g;
}

/**
 * Extrudes real OpenStreetMap Paris buildings with:
 * - Correctly oriented OUTWARD normals so directional sunlight models every facade!
 * - Real photorealistic Parisian architectural textures + PBR roughness/bump maps
 * - Real Esri satellite aerial rooftops mapped by world (x, z) coordinates!
 * - Sloped 3D Parisian zinc/slate mansard roofs on Haussmann buildings & rooftop penthouses!
 */
function buildOsmBuildings(
  scene: THREE.Object3D,
  buildings: BuildingData[],
  orthoTex: THREE.Texture,
  orthoBounds: OrthoBounds
): void {
  const styles: BuildingStyle[] = ['haussmann', 'paris70s', 'modern', 'low', 'stadium'];

  interface Bucket {
    pos: number[];
    norm: number[];
    uv: number[];
    col: number[];
  }

  const wallBuckets = new Map<BuildingStyle, Bucket>();
  for (const s of styles) wallBuckets.set(s, { pos: [], norm: [], uv: [], col: [] });

  const mansardSide: { pos: number[]; norm: number[]; uv: number[] } = { pos: [], norm: [], uv: [] };
  const roofSlatePos: number[] = [];
  const roofFlatPos: number[] = [];
  const penthousePos: number[] = [];

  const tmpCol = new THREE.Color();

  for (let bi = 0; bi < buildings.length; bi++) {
    const b = buildings[bi];
    const poly = b.p;
    if (poly.length < 3) continue;

    // Ensure consistent signed area > 0 in (x, z) so outward wall normal is ALWAYS (+dz, -dx)!
    const signedArea = computeSignedAreaXZ(poly);
    const pts = signedArea < 0 ? [...poly].reverse() : poly;

    const baseY = b.b > 0.5 ? b.b : -2.5;
    const isHaussmann = b.s === 'haussmann' && b.h >= 12;
    const mansardH = isHaussmann ? Math.min(3.8, b.h * 0.2) : 0;
    const fullTopY = (b.b > 0.5 ? b.b : 0) + b.h;
    const eaveY = fullTopY - mansardH;
    const wallH = eaveY - baseY;

    // Subtle per-building architectural stone/concrete tint variation so Paris looks alive!
    const hHash = ((bi * 2654435761) >>> 0) % 1000 / 1000;
    if (b.s === 'haussmann') {
      tmpCol.setHSL(0.09 + (hHash - 0.5) * 0.03, 0.14, 0.90 + (hHash - 0.5) * 0.14);
    } else if (b.s === 'paris70s') {
      tmpCol.setHSL(0.08 + (hHash - 0.5) * 0.04, 0.08, 0.88 + (hHash - 0.5) * 0.18);
    } else if (b.s === 'modern') {
      tmpCol.setHSL(0.57 + (hHash - 0.5) * 0.06, 0.12, 0.92 + (hHash - 0.5) * 0.14);
    } else {
      tmpCol.setRGB(0.95, 0.94, 0.92);
    }

    // Centroid for tapering mansard roofs & placing rooftop penthouses
    let cx = 0;
    let cz = 0;
    for (const [px, pz] of pts) {
      cx += px;
      cz += pz;
    }
    cx /= pts.length;
    cz /= pts.length;

    const bucket = wallBuckets.get(b.s) ?? wallBuckets.get('paris70s')!;
    let uAccum = 0;
    const uvScale = b.s === 'modern' ? 18 : 13.5;

    for (let i = 0; i < pts.length; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[(i + 1) % pts.length];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 0.2) continue;

      // TRUE outward normal for signedArea > 0 in (x, z) right-handed Three.js coordinates!
      const nx = dz / edgeLen;
      const nz = -dx / edgeLen;

      const u0 = uAccum / uvScale;
      uAccum += edgeLen;
      const u1 = uAccum / uvScale;
      const vTop = wallH / uvScale;

      // Winding (v0, v3, v1) & (v1, v3, v2) faces OUTWARD along (+nx, 0, +nz)!
      bucket.pos.push(
        x0, baseY, z0,
        x0, eaveY, z0,
        x1, baseY, z1,
        x1, baseY, z1,
        x0, eaveY, z0,
        x1, eaveY, z1
      );
      for (let k = 0; k < 6; k++) {
        bucket.norm.push(nx, 0, nz);
        bucket.col.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
      bucket.uv.push(
        u0, 0,
        u0, vTop,
        u1, 0,
        u1, 0,
        u0, vTop,
        u1, vTop
      );

      // Sloped 3D Parisian Mansard Roof on Haussmann buildings!
      if (isHaussmann) {
        const inset = 0.84;
        const rx0 = cx + (x0 - cx) * inset;
        const rz0 = cz + (z0 - cz) * inset;
        const rx1 = cx + (x1 - cx) * inset;
        const rz1 = cz + (z1 - cz) * inset;

        // Sloped outward-upward normal
        const mnx = nx * 0.78;
        const mny = 0.62;
        const mnz = nz * 0.78;

        mansardSide.pos.push(
          x0, eaveY, z0,
          rx0, fullTopY, rz0,
          x1, eaveY, z1,
          x1, eaveY, z1,
          rx0, fullTopY, rz0,
          rx1, fullTopY, rz1
        );
        for (let k = 0; k < 6; k++) mansardSide.norm.push(mnx, mny, mnz);
        const mu0 = u0 * 1.4;
        const mu1 = u1 * 1.4;
        mansardSide.uv.push(
          mu0, 0,
          mu0, 1,
          mu1, 0,
          mu1, 0,
          mu0, 1,
          mu1, 1
        );
      }
    }

    // Roof cap (inset for Haussmann mansard top, full footprint for flat-roof buildings)
    const roofPts: [number, number][] = isHaussmann
      ? pts.map(([px, pz]) => [cx + (px - cx) * 0.84, cz + (pz - cz) * 0.84])
      : pts;

    const shapePts = roofPts.map(([x, z]) => new THREE.Vector2(x, z));
    const tris = THREE.ShapeUtils.triangulateShape(shapePts, []);
    const roofTarget = isHaussmann ? roofSlatePos : roofFlatPos;
    for (const [a, c, d] of tris) {
      roofTarget.push(
        roofPts[a][0], fullTopY, roofPts[a][1],
        roofPts[d][0], fullTopY, roofPts[d][1],
        roofPts[c][0], fullTopY, roofPts[c][1]
      );
    }

    // Add realistic rooftop elevator/HVAC penthouse box on taller 70s/modern towers!
    if (!isHaussmann && b.h >= 18 && hHash > 0.35) {
      const pw = 4.5 + hHash * 4.0;
      const pd = 4.0 + (1 - hHash) * 3.5;
      const ph = 2.6 + hHash * 2.2;
      appendBoxToPositions(penthousePos, cx, fullTopY, cz, pw, ph, pd);
    }
  }

  for (const style of styles) {
    const b = wallBuckets.get(style)!;
    if (b.pos.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));

    const maps = createFacadeMaps(style);
    // Use fast Lambert for matte stone/concrete facades (photo already carries rich depth/AO!)
    // and Standard PBR with sky reflection only on modern glass curtain walls!
    const mat =
      style === 'modern'
        ? new THREE.MeshStandardMaterial({
            map: maps.map,
            roughness: 0.28,
            metalness: 0.55,
            vertexColors: true,
          })
        : new THREE.MeshLambertMaterial({
            map: maps.map,
            vertexColors: true,
          });
    scene.add(new THREE.Mesh(geo, mat));
  }

  // Parisian Mansard Zinc/Slate Sloped Roofs
  if (mansardSide.pos.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(mansardSide.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(mansardSide.norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(mansardSide.uv, 2));
    const mat = new THREE.MeshStandardMaterial({
      map: createMansardRoofTexture(),
      roughness: 0.55,
      metalness: 0.32,
      side: THREE.DoubleSide,
    });
    scene.add(new THREE.Mesh(geo, mat));
  }

  if (roofSlatePos.length > 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(roofSlatePos, 3));
    g.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({ color: 0x45505e, roughness: 0.65, metalness: 0.25, side: THREE.DoubleSide })
      )
    );
  }

  if (roofFlatPos.length > 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(roofFlatPos, 3));
    const roofUvs = new Float32Array((roofFlatPos.length / 3) * 2);
    const orthoW = orthoBounds.maxX - orthoBounds.minX;
    const orthoH = orthoBounds.maxZ - orthoBounds.minZ;
    for (let i = 0, vi = 0; i < roofFlatPos.length; i += 3, vi += 2) {
      const rx = roofFlatPos[i];
      const rz = roofFlatPos[i + 2];
      roofUvs[vi] = (rx - orthoBounds.minX) / orthoW;
      roofUvs[vi + 1] = 1 - (rz - orthoBounds.minZ) / orthoH;
    }
    g.setAttribute('uv', new THREE.BufferAttribute(roofUvs, 2));
    g.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({ map: orthoTex, roughness: 0.9, side: THREE.DoubleSide })
      )
    );
  }

  if (penthousePos.length > 0) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(penthousePos, 3));
    g.computeVertexNormals();
    scene.add(
      new THREE.Mesh(
        g,
        new THREE.MeshStandardMaterial({ color: 0x7b7f84, roughness: 0.8, metalness: 0.15 })
      )
    );
  }
}

function appendBoxToPositions(
  out: number[],
  cx: number,
  baseY: number,
  cz: number,
  w: number,
  h: number,
  d: number
): void {
  const x0 = cx - w / 2, x1 = cx + w / 2;
  const y0 = baseY, y1 = baseY + h;
  const z0 = cz - d / 2, z1 = cz + d / 2;
  const quad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx2: number, cy: number, cz2: number,
    dx: number, dy: number, dz: number
  ) => {
    out.push(ax, ay, az, bx, by, bz, cx2, cy, cz2, ax, ay, az, cx2, cy, cz2, dx, dy, dz);
  };
  // 4 sides + top
  quad(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1);
  quad(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0);
  quad(x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1);
  quad(x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0);
  quad(x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0);
}

function buildLandmarks(scene: THREE.Object3D, data: OsmWorldData): void {
  for (const lm of data.landmarks) {
    if (lm.id === 'eiffel_tower') {
      const tower = createEiffelTower();
      tower.position.set(lm.x, -2, lm.z);
      scene.add(tower);
    } else if (lm.id === 'montparnasse') {
      const maps = createFacadeMaps('modern');
      const mat = new THREE.MeshStandardMaterial({
        map: maps.map,
        roughnessMap: maps.roughnessMap,
        color: 0x5c6878,
        roughness: 0.25,
        metalness: 0.65,
      });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(58, 210, 36), mat);
      mesh.position.set(lm.x, 103, lm.z);
      scene.add(mesh);
    } else if (lm.id === 'parc_des_princes') {
      const stadium = createParcDesPrinces();
      stadium.position.set(lm.x, 4, lm.z);
      scene.add(stadium);
    } else if (lm.id === 'grande_arche') {
      const defense = createLaDefenseSkyline();
      defense.position.set(lm.x, -2, lm.z);
      scene.add(defense);
    } else if (lm.id === 'sacre_coeur') {
      const sacre = createSacreCoeur();
      sacre.position.set(lm.x, 52, lm.z); // Perched high atop Butte Montmartre!
      scene.add(sacre);
    } else if (lm.id === 'mercuriales') {
      // Iconic 1975 twin Tours Mercuriales standing right beside Porte de Bagnolet!
      const maps = createFacadeMaps('modern');
      const twinMat = new THREE.MeshStandardMaterial({
        map: maps.map,
        roughness: 0.25,
        metalness: 0.65,
      });
      for (const dz of [-42, 42]) {
        const tower = new THREE.Mesh(new THREE.BoxGeometry(34, 122, 24), twinMat);
        tower.position.set(lm.x, 59, lm.z + dz);
        scene.add(tower);
      }
    }
  }
}

function createSacreCoeur(): THREE.Group {
  const g = new THREE.Group();
  const travertine = new THREE.MeshLambertMaterial({ color: 0xf0ede6 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(46, 36, 64), travertine);
  base.position.y = 18;
  g.add(base);
  const mainDome = new THREE.Mesh(new THREE.SphereGeometry(16, 16, 12), travertine);
  mainDome.scale.set(1, 1.55, 1);
  mainDome.position.y = 44;
  g.add(mainDome);
  for (const [dx, dz] of [[-18, -16], [18, -16], [-18, 16], [18, 16]]) {
    const mini = new THREE.Mesh(new THREE.SphereGeometry(7.5, 10, 8), travertine);
    mini.scale.set(1, 1.45, 1);
    mini.position.set(dx, 38, dz);
    g.add(mini);
  }
  return g;
}

function createEiffelTower(): THREE.Group {
  const g = new THREE.Group();
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x5c4b3b,
    roughness: 0.62,
    metalness: 0.5,
  });

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const legLower = new THREE.Mesh(new THREE.CylinderGeometry(5, 13, 128, 6), ironMat);
      legLower.position.set(sx * 36, 60, sz * 36);
      legLower.rotation.z = sx * 0.24;
      legLower.rotation.x = -sz * 0.24;
      g.add(legLower);
    }
  }

  const deck1 = new THREE.Mesh(new THREE.BoxGeometry(74, 9, 74), ironMat);
  deck1.position.y = 60;
  g.add(deck1);

  const deck2 = new THREE.Mesh(new THREE.BoxGeometry(44, 8, 44), ironMat);
  deck2.position.y = 120;
  g.add(deck2);

  const upper = new THREE.Mesh(new THREE.CylinderGeometry(5.5, 19, 175, 4), ironMat);
  upper.position.y = 205;
  upper.rotation.y = Math.PI / 4;
  g.add(upper);

  const topDeck = new THREE.Mesh(new THREE.BoxGeometry(16, 10, 16), ironMat);
  topDeck.position.y = 285;
  g.add(topDeck);

  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 2.2, 42, 6), ironMat);
  antenna.position.y = 310;
  g.add(antenna);

  return g;
}

function createParcDesPrinces(): THREE.Group {
  const g = new THREE.Group();
  const maps = createFacadeMaps('stadium');
  const concreteMat = new THREE.MeshStandardMaterial({
    map: maps.map,
    bumpMap: maps.bumpMap,
    bumpScale: 0.4,
    roughness: 0.85,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x263959,
    roughness: 0.6,
  });

  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(86, 74, 30, 36, 1, true), concreteMat);
  bowl.scale.set(1.0, 1, 1.24);
  bowl.position.y = 15;
  g.add(bowl);

  const roofRim = new THREE.Mesh(new THREE.TorusGeometry(80, 7, 8, 36), roofMat);
  roofRim.rotation.x = Math.PI / 2;
  roofRim.scale.set(1.0, 1.24, 1);
  roofRim.position.y = 30;
  g.add(roofRim);

  return g;
}

function createLaDefenseSkyline(): THREE.Group {
  const g = new THREE.Group();
  const marbleMat = new THREE.MeshStandardMaterial({ color: 0xe6e4de, roughness: 0.42 });
  const maps = createFacadeMaps('modern');
  const glassMat = new THREE.MeshStandardMaterial({
    map: maps.map,
    roughnessMap: maps.roughnessMap,
    roughness: 0.25,
    metalness: 0.72,
  });

  const archGroup = new THREE.Group();
  const pillarL = new THREE.Mesh(new THREE.BoxGeometry(20, 110, 105), marbleMat);
  pillarL.position.set(-45, 55, 0);
  const pillarR = new THREE.Mesh(new THREE.BoxGeometry(20, 110, 105), marbleMat);
  pillarR.position.set(45, 55, 0);
  const topSlab = new THREE.Mesh(new THREE.BoxGeometry(110, 18, 105), marbleMat);
  topSlab.position.set(0, 101, 0);
  archGroup.add(pillarL, pillarR, topSlab);
  g.add(archGroup);

  const towers: [number, number, number, number, number][] = [
    [-190, 165, 90, 42, 42],
    [-110, 185, 160, 46, 36],
    [130, 155, 110, 38, 44],
    [220, 178, 60, 48, 40],
    [160, 130, -140, 40, 36],
    [-160, 145, -130, 44, 40],
  ];
  for (const [x, h, z, w, d] of towers) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), glassMat);
    t.position.set(x, h / 2, z);
    g.add(t);
  }
  return g;
}

/**
 * Iconic Parisian yellow & red lattice construction tower cranes (grues à tour),
 * including the Porte de Versailles right-hand construction site near the start!
 */
function buildConstructionCranes(parent: THREE.Object3D, spline: TrackSpline): THREE.Group[] {
  const jibs: THREE.Group[] = [];

  const yellowMat = new THREE.MeshLambertMaterial({ color: 0xe6a817 });
  const redMat = new THREE.MeshLambertMaterial({ color: 0xc82e24 });
  const steelMat = new THREE.MeshLambertMaterial({ color: 0x3a3f46 });
  const concreteMat = new THREE.MeshLambertMaterial({ color: 0x8e9296 });
  const cabGlassMat = new THREE.MeshLambertMaterial({ color: 0x1e2c3a });

  // Place cranes at realistic urban construction zones around the full 35 km Périphérique loop!
  const L = spline.totalLength;
  const placements: { s: number; lateral: number; height: number; jibLen: number; yaw: number; red?: boolean }[] = [
    { s: L * 0.08, lateral: 75, height: 56, jibLen: 48, yaw: 0.7 },          // Bercy
    { s: L * 0.29, lateral: 66, height: 54, jibLen: 46, yaw: 1.9, red: true }, // Porte de Versailles
    { s: L * 0.30, lateral: 98, height: 66, jibLen: 52, yaw: 2.6 },          // Porte de Versailles 2
    { s: L * 0.44, lateral: -78, height: 52, jibLen: 44, yaw: 1.4, red: true }, // Boulogne / St-Cloud
    { s: L * 0.61, lateral: 86, height: 64, jibLen: 50, yaw: -1.8 },         // Porte Maillot / Clichy
    { s: L * 0.76, lateral: -82, height: 58, jibLen: 48, yaw: 0.4, red: true }, // Porte de la Chapelle
    { s: L * 0.91, lateral: -72, height: 54, jibLen: 46, yaw: -0.9 },        // Porte de Bagnolet
  ];

  for (const cfg of placements) {
    const f = spline.getFrameAt(cfg.s);
    const base = new THREE.Group();
    base.position.set(
      f.position.x + f.right.x * cfg.lateral,
      -2.2,
      f.position.z + f.right.z * cfg.lateral
    );

    const craneMat = cfg.red ? redMat : yellowMat;
    const H = cfg.height;

    // Concrete ballast foundation pad
    const pad = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.2, 6.5), concreteMat);
    pad.position.y = 1.1;
    base.add(pad);

    // 4 vertical corner mast chords (gives authentic open lattice steel tower look!)
    const chordGeo = new THREE.BoxGeometry(0.32, H, 0.32);
    for (const sx of [-1.05, 1.05]) {
      for (const sz of [-1.05, 1.05]) {
        const chord = new THREE.Mesh(chordGeo, craneMat);
        chord.position.set(sx, H * 0.5, sz);
        base.add(chord);
      }
    }

    // Horizontal lattice ring braces up the mast
    const ringGeo = new THREE.BoxGeometry(2.3, 0.24, 2.3);
    for (let y = 5; y < H; y += 5.5) {
      const ring = new THREE.Mesh(ringGeo, craneMat);
      ring.position.y = y;
      base.add(ring);
    }

    // Rotating upper jib assembly (slew ring + operator cab + jib + counterweights + cables!)
    const jibGroup = new THREE.Group();
    jibGroup.position.y = H;
    jibGroup.rotation.y = cfg.yaw;
    jibGroup.userData.baseYaw = cfg.yaw;
    base.add(jibGroup);
    jibs.push(jibGroup);

    // Slewing turntable & operator cabin
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.6, 2.6), cabGlassMat);
    cab.position.set(1.6, 1.3, 0.8);
    jibGroup.add(cab);

    // Top apex cathead tower (A-frame peak)
    const peak = new THREE.Mesh(new THREE.ConeGeometry(1.5, 8.5, 4), craneMat);
    peak.position.set(0, 5.2, 0);
    peak.rotation.y = Math.PI / 4;
    jibGroup.add(peak);

    // Main horizontal lattice jib (+X) & counter-jib (-X)
    const counterLen = cfg.jibLen * 0.32;
    const mainJib = new THREE.Mesh(new THREE.BoxGeometry(cfg.jibLen, 1.65, 1.5), craneMat);
    mainJib.position.set(cfg.jibLen * 0.5, 1.1, 0);
    jibGroup.add(mainJib);

    const counterJib = new THREE.Mesh(new THREE.BoxGeometry(counterLen, 1.35, 1.5), craneMat);
    counterJib.position.set(-counterLen * 0.5, 1.1, 0);
    jibGroup.add(counterJib);

    // Concrete counterweight blocks at tail of counter-jib
    const cw = new THREE.Mesh(new THREE.BoxGeometry(4.2, 3.2, 2.4), concreteMat);
    cw.position.set(-counterLen + 2.2, 1.4, 0);
    jibGroup.add(cw);

    // Steel tension stay cables from apex peak out to jib & counter-jib
    const fwdCableLen = Math.hypot(cfg.jibLen * 0.72, 7.6);
    const fwdCable = new THREE.Mesh(new THREE.BoxGeometry(fwdCableLen, 0.14, 0.14), steelMat);
    fwdCable.position.set(cfg.jibLen * 0.36, 5.3, 0);
    fwdCable.rotation.z = -Math.atan2(7.6, cfg.jibLen * 0.72);
    jibGroup.add(fwdCable);

    const backCableLen = Math.hypot(counterLen * 0.85, 7.6);
    const backCable = new THREE.Mesh(new THREE.BoxGeometry(backCableLen, 0.14, 0.14), steelMat);
    backCable.position.set(-counterLen * 0.42, 5.3, 0);
    backCable.rotation.z = Math.atan2(7.6, counterLen * 0.85);
    jibGroup.add(backCable);

    // Hanging hoist cable + yellow hook block midway along jib
    const trolleyX = cfg.jibLen * 0.62;
    const hoistCable = new THREE.Mesh(new THREE.BoxGeometry(0.12, 18, 0.12), steelMat);
    hoistCable.position.set(trolleyX, -8.5, 0);
    jibGroup.add(hoistCable);

    const hookBlock = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.6, 0.8), yellowMat);
    hookBlock.position.set(trolleyX, -17.5, 0);
    jibGroup.add(hookBlock);

    parent.add(base);
  }

  return jibs;
}

function computeSignedAreaXZ(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return a * 0.5;
}

function triangulateFlatPoly(poly: [number, number][], y: number): THREE.BufferGeometry | null {
  if (poly.length < 3) return null;
  const shapePts = poly.map(([x, z]) => new THREE.Vector2(x, z));
  const tris = THREE.ShapeUtils.triangulateShape(shapePts, []);
  if (tris.length === 0) return null;

  const pos: number[] = [];
  for (const [a, b, c] of tris) {
    pos.push(
      poly[a][0], y, poly[a][1],
      poly[c][0], y, poly[c][1],
      poly[b][0], y, poly[b][1]
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}
