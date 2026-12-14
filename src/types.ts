export interface TrackSample {
  s: number;       // Cumulative distance along track in meters
  x: number;       // East (+X) in meters
  y: number;       // Elevation (+Y) in meters
  z: number;       // South (+Z), North (-Z) in meters
  tunnel: number;  // 1 if inside OSM tunnel/covered section
  bridge: number;  // 1 if on OSM bridge/viaduct (e.g. Pont Aval)
  lanes: number;   // Lane count from OSM (typically 4)
}

export interface Porte {
  name: string;
  s: number;
}

export type BuildingStyle = 'haussmann' | 'paris70s' | 'modern' | 'low' | 'stadium';

export interface BuildingData {
  p: [number, number][]; // 2D footprint polygon [x, z] in meters
  h: number;             // Height in meters
  b: number;             // Base Y elevation in meters (>0 if built over a tunnel!)
  s: BuildingStyle;
}

export interface LandmarkData {
  id: string;
  name: string;
  x: number;
  z: number;
  height: number;
}

export interface OsmWorldData {
  meta: {
    source: string;
    generatedAt: string;
    origin: { lat: number; lon: number };
    stretchName: string;
    totalLengthMeters: number;
    buildingCount: number;
  };
  track: TrackSample[];
  portes: Porte[];
  buildings: BuildingData[];
  water: [number, number][][];
  parks: [number, number][][];
  landmarks: LandmarkData[];
}

export type TrafficDensity = 'light' | 'medium' | 'heavy';

export interface OrthoBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface OrthoManifest {
  source: string;
  zoom: number;
  enu: OrthoBounds;
}
