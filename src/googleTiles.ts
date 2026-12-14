import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import {
  GLTFExtensionsPlugin,
  GoogleCloudAuthPlugin,
  ReorientationPlugin,
} from '3d-tiles-renderer/plugins';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const DEG2RAD = Math.PI / 180;

export interface GoogleTilesStatus {
  state: 'idle' | 'loading' | 'active' | 'error';
  message: string;
}

/**
 * Streams Google Maps Photorealistic 3D Tiles of Paris directly into Three.js,
 * aligned to the exact same local ENU coordinate frame (+X East, +Y Up, -Z North)
 * as our OpenStreetMap Boulevard Périphérique track!
 */
export class Google3DTilesManager {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly originLat: number;
  private readonly originLon: number;

  private tiles: TilesRenderer | null = null;
  private dracoLoader: DRACOLoader | null = null;
  private reorientPlugin: ReorientationPlugin | null = null;

  // Paris Boulevard Périphérique WGS84 ellipsoidal height (~37m MSL + ~44.5m EGM96 geoid undulation)
  public heightOffset = 81.5;
  public active = false;

  private onStatus?: (status: GoogleTilesStatus) => void;
  private loadedTileCount = 0;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
    originLat: number,
    originLon: number,
    onStatus?: (status: GoogleTilesStatus) => void
  ) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.originLat = originLat;
    this.originLon = originLon;
    this.onStatus = onStatus;
  }

  public enable(apiKey: string): void {
    const key = apiKey.trim();
    if (!key) {
      this.disable();
      return;
    }

    this.disable();
    this.loadedTileCount = 0;
    this.onStatus?.({ state: 'loading', message: 'Connecting to Google 3D Tiles…' });

    const tiles = new TilesRenderer();

    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    this.dracoLoader = draco;

    const reorient = new ReorientationPlugin({
      lat: this.originLat * DEG2RAD,
      lon: this.originLon * DEG2RAD,
      height: this.heightOffset,
      // Mode 2 ENU has +Z = North, -X = East; rotating azimuth by PI aligns +X = East, -Z = North!
      azimuth: Math.PI,
    });
    this.reorientPlugin = reorient;

    tiles.registerPlugin(
      new GoogleCloudAuthPlugin({
        apiToken: key,
        autoRefreshToken: true,
        useRecommendedSettings: true,
      })
    );
    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        dracoLoader: draco,
        rtc: true,
      })
    );
    tiles.registerPlugin(reorient);

    // Crucial: DO NOT clamp maxDepth! Google's earth-to-street octree needs depth 20-26
    // to refine down to razor-sharp textured Paris street-level buildings & facades!
    tiles.maxDepth = Infinity;
    tiles.errorTarget = 6;
    tiles.loadSiblings = true;
    tiles.displayActiveTiles = true;
    tiles.lruCache.minSize = 900;
    tiles.lruCache.maxSize = 1400;

    // Sharpen Google's photographic JPEG textures with anisotropic filtering & enable Paris horizon fog
    tiles.addEventListener('load-model', ({ scene: tileScene }: { scene: THREE.Object3D }) => {
      tileScene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if (!m) continue;
            if ('fog' in m) {
              (m as THREE.MeshBasicMaterial).fog = true;
            }
            const map = (m as THREE.MeshBasicMaterial).map;
            if (map) {
              map.anisotropy = 8;
              map.colorSpace = THREE.SRGBColorSpace;
              map.needsUpdate = true;
            }
          }
        }
      });

      this.loadedTileCount++;
      if (this.loadedTileCount === 1 || this.loadedTileCount % 15 === 0) {
        this.onStatus?.({
          state: 'active',
          message: `Google 3D Paris · Live (${this.loadedTileCount} tiles · Q/E height)`,
        });
      }
    });

    tiles.addEventListener('load-error', (ev: { error?: Error; url?: string }) => {
      const msg = ev?.error?.message || 'Map Tiles API request failed';
      if (this.loadedTileCount === 0) {
        this.onStatus?.({
          state: 'error',
          message: `Google 3D Tiles error: ${msg.slice(0, 90)}`,
        });
      }
    });

    tiles.setCamera(this.camera);
    tiles.setResolutionFromRenderer(this.camera, this.renderer);
    this.scene.add(tiles.group);

    this.tiles = tiles;
    this.active = true;
  }

  public disable(): void {
    if (this.tiles) {
      this.scene.remove(this.tiles.group);
      this.tiles.dispose();
      this.tiles = null;
    }
    if (this.dracoLoader) {
      this.dracoLoader.dispose();
      this.dracoLoader = null;
    }
    this.reorientPlugin = null;
    this.active = false;
    this.loadedTileCount = 0;
    this.onStatus?.({ state: 'idle', message: 'Offline OSM + Satellite Mode' });
  }

  public nudgeHeight(deltaMeters: number): number {
    this.heightOffset = Math.round((this.heightOffset + deltaMeters) * 10) / 10;
    if (this.reorientPlugin && this.tiles) {
      this.reorientPlugin.transformLatLonHeightToOrigin(
        this.originLat * DEG2RAD,
        this.originLon * DEG2RAD,
        this.heightOffset,
        Math.PI,
        0,
        0
      );
    }
    return this.heightOffset;
  }

  public onResize(): void {
    if (this.tiles) {
      this.tiles.setResolutionFromRenderer(this.camera, this.renderer);
    }
  }

  public update(): void {
    if (!this.tiles) return;
    // Update the full parent chain (bikeRig -> bikeRollGroup -> camera) BEFORE TilesRenderer computes LOD!
    this.camera.updateWorldMatrix(true, false);
    this.tiles.update();
  }
}
