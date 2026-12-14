#!/usr/bin/env node
/**
 * Fetches full-Paris aerial orthophoto tiles covering the entire 35 km
 * Boulevard Périphérique ring (48.806..48.914 N, 2.226..2.438 E) at Zoom 14,
 * preferring official open-licensed IGN France Géoplateforme WMTS (Licence Ouverte 2.0),
 * aligned to ORIGIN_LAT = 48.8566, ORIGIN_LON = 2.3350!
 */

import fs from 'node:fs';
import path from 'node:path';

const ORIGIN_LAT = 48.8566;
const ORIGIN_LON = 2.3350;
const EARTH_R = 6378137;
const DEG2RAD = Math.PI / 180;
const COS_LAT0 = Math.cos(ORIGIN_LAT * DEG2RAD);

function project(lat, lon) {
  const x = (lon - ORIGIN_LON) * DEG2RAD * EARTH_R * COS_LAT0;
  const z = -(lat - ORIGIN_LAT) * DEG2RAD * EARTH_R;
  return [Math.round(x * 100) / 100, Math.round(z * 100) / 100];
}

function lon2tile(lon, z) {
  return Math.floor(((lon + 180) / 360) * Math.pow(2, z));
}
function lat2tile(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, z)
  );
}
function tile2lon(x, z) {
  return (x / Math.pow(2, z)) * 360 - 180;
}
function tile2lat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

const BBOX = {
  south: 48.806,
  west: 2.226,
  north: 48.914,
  east: 2.438,
};

const ZOOM = 14;

async function fetchTile(z, x, y) {
  const urls = [
    // Official IGN France Géoplateforme WMTS (Licence Ouverte v2.0 — 100% open & free to host offline!)
    `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`,
    // Fallback: Esri World Imagery
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  ];
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'ParisBlackPrinceGame/1.0' },
      });
      clearTimeout(t);
      if (!res.ok) continue;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('image')) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 500) {
        return {
          buf,
          source: url.includes('geopf') ? 'IGN France Géoplateforme (Licence Ouverte 2.0)' : 'Esri World Imagery',
        };
      }
    } catch {
      // try next mirror
    }
  }
  throw new Error(`Failed tile ${z}/${x}/${y}`);
}

async function main() {
  const xMin = lon2tile(BBOX.west, ZOOM);
  const xMax = lon2tile(BBOX.east, ZOOM);
  const yMin = lat2tile(BBOX.north, ZOOM);
  const yMax = lat2tile(BBOX.south, ZOOM);

  const cols = xMax - xMin + 1;
  const rows = yMax - yMin + 1;
  console.log(`[GEO] Fetching ${cols}x${rows} = ${cols * rows} full-Paris aerial tiles at Z=${ZOOM}...`);

  const outDir = path.resolve('public/data/ortho');
  fs.mkdirSync(outDir, { recursive: true });

  const jobs = [];
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) jobs.push({ x, y });
  }

  let sourceUsed = '';
  let done = 0;
  async function worker() {
    while (jobs.length > 0) {
      const job = jobs.shift();
      const { buf, source } = await fetchTile(ZOOM, job.x, job.y);
      sourceUsed = source;
      fs.writeFileSync(path.join(outDir, `${ZOOM}_${job.x}_${job.y}.jpg`), buf);
      done++;
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));

  const westLon = tile2lon(xMin, ZOOM);
  const eastLon = tile2lon(xMax + 1, ZOOM);
  const northLat = tile2lat(yMin, ZOOM);
  const southLat = tile2lat(yMax + 1, ZOOM);

  const [minX, maxZ] = project(southLat, westLon);
  const [maxX, minZ] = project(northLat, eastLon);

  const manifest = {
    source: sourceUsed,
    zoom: ZOOM,
    xMin,
    xMax,
    yMin,
    yMax,
    cols,
    rows,
    enu: { minX, maxX, minZ, maxZ },
  };
  fs.writeFileSync(path.resolve('public/data/ortho-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`[GEO] Downloaded ${done} full-Paris tiles from ${sourceUsed}! ENU bounds:`, manifest.enu);
}

main().catch((err) => {
  console.error('[GEO] Fatal error:', err);
  process.exit(1);
});
