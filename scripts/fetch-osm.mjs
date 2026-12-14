#!/usr/bin/env node
/**
 * Fetches real OpenStreetMap data for the Western stretch of the
 * Boulevard Périphérique of Paris (Porte de Versailles -> Pont Aval ->
 * Parc des Princes -> Porte d'Auteuil -> Bois de Boulogne -> Porte Maillot)
 * and bakes it into public/data/peripherique-west.json for 60fps 3D rendering.
 */

import fs from 'node:fs';
import path from 'node:path';

const OVERPASS_ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

// Bounding box covering Porte de Sèvres / Porte de Versailles -> Pont Aval ->
// Porte de Saint-Cloud -> Parc des Princes -> Porte d'Auteuil -> Porte Dauphine -> Porte Maillot
const BBOX = {
  south: 48.8285,
  west: 2.2480,
  north: 48.8825,
  east: 2.2885,
};

// Local tangent plane origin near the center of the stretch (Parc des Princes / Auteuil area)
const ORIGIN_LAT = 48.855;
const ORIGIN_LON = 2.268;
const EARTH_R = 6378137;
const DEG2RAD = Math.PI / 180;
const COS_LAT0 = Math.cos(ORIGIN_LAT * DEG2RAD);

function project(lat, lon) {
  const x = (lon - ORIGIN_LON) * DEG2RAD * EARTH_R * COS_LAT0;
  // In Three.js: +X = East, -Z = North (so +Z = South)
  const z = -(lat - ORIGIN_LAT) * DEG2RAD * EARTH_R;
  return [round2(x), round2(z)];
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

async function queryOverpass(ql, label) {
  let lastErr = null;
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      console.log(`[OSM] Fetching ${label} from ${url}...`);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'ParisBlackPrinceGame/0.1 (OSM Track Builder)',
        },
        body: 'data=' + encodeURIComponent(ql),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      const json = await res.json();
      console.log(`[OSM] ${label}: received ${json.elements?.length ?? 0} elements`);
      return json;
    } catch (err) {
      console.warn(`[OSM] Endpoint ${url} failed for ${label}: ${err.message}`);
      lastErr = err;
    }
  }
  throw lastErr;
}

function dist2D(a, b) {
  const dx = a[0] - b[0];
  const dz = a[1] - b[1];
  return Math.hypot(dx, dz);
}

/**
 * Stitches OSM directed motorway ways (from Boulevard Périphérique Intérieur)
 * into a single continuous polyline from South-East (Porte de Versailles) to North (Porte Maillot).
 */
function stitchWays(ways, nodesMap) {
  // Filter to motorway ways with at least 2 nodes
  const validWays = ways.filter((w) => w.nodes && w.nodes.length >= 2);
  if (validWays.length === 0) throw new Error('No motorway ways found!');

  // Build startNode -> ways map
  const byStart = new Map();
  const inDegree = new Map();
  for (const w of validWays) {
    const s = w.nodes[0];
    const e = w.nodes[w.nodes.length - 1];
    if (!byStart.has(s)) byStart.set(s, []);
    byStart.get(s).push(w);
    inDegree.set(e, (inDegree.get(e) || 0) + 1);
  }

  // Pick starting way: among ways with inDegree == 0 (or southernmost), pick the southernmost one
  let candidates = validWays.filter((w) => !inDegree.has(w.nodes[0]));
  if (candidates.length === 0) candidates = validWays;

  candidates.sort((a, b) => {
    const na = nodesMap.get(a.nodes[0]);
    const nb = nodesMap.get(b.nodes[0]);
    return na.lat - nb.lat; // southernmost first (Porte de Versailles / Sèvres)
  });

  const visited = new Set();
  const chain = [];
  let current = candidates[0];

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    chain.push(current);

    const endNodeId = current.nodes[current.nodes.length - 1];
    const nextList = (byStart.get(endNodeId) || []).filter((w) => !visited.has(w.id));

    if (nextList.length > 0) {
      // If multiple branches, prefer one explicitly named Intérieur or staying on motorway
      nextList.sort((a, b) => {
        const scoreA = (a.tags?.name || '').includes('Intérieur') ? 0 : 1;
        const scoreB = (b.tags?.name || '').includes('Intérieur') ? 0 : 1;
        return scoreA - scoreB;
      });
      current = nextList[0];
    } else {
      // Check if there is a tiny disconnected gap (< 45m) ahead
      const endNode = nodesMap.get(endNodeId);
      const endPt = project(endNode.lat, endNode.lon);
      let best = null;
      let bestD = 45;
      for (const w of validWays) {
        if (visited.has(w.id)) continue;
        const sn = nodesMap.get(w.nodes[0]);
        if (!sn) continue;
        const d = dist2D(endPt, project(sn.lat, sn.lon));
        if (d < bestD) {
          bestD = d;
          best = w;
        }
      }
      current = best;
    }
  }

  console.log(`[OSM] Stitched ${chain.length} / ${validWays.length} motorway ways into continuous track.`);

  // Flatten into ordered raw points with metadata from each way
  const rawPoints = [];
  for (const w of chain) {
    const tags = w.tags || {};
    const isTunnel = tags.tunnel === 'yes' || tags.covered === 'yes' || tags.tunnel === 'building_passage';
    const isBridge = tags.bridge === 'yes' || tags.bridge === 'viaduct';
    const lanes = Math.max(2, Math.min(5, parseInt(tags.lanes, 10) || 4));
    const layer = parseInt(tags.layer, 10) || 0;
    const wayName = tags.name || '';

    for (let i = 0; i < w.nodes.length; i++) {
      const n = nodesMap.get(w.nodes[i]);
      if (!n) continue;
      const [x, z] = project(n.lat, n.lon);
      if (rawPoints.length > 0) {
        const prev = rawPoints[rawPoints.length - 1];
        if (dist2D([prev.x, prev.z], [x, z]) < 0.5) {
          // Merge tunnel/bridge flags if boundary node
          continue;
        }
      }
      rawPoints.push({
        x,
        z,
        lat: n.lat,
        lon: n.lon,
        tunnel: isTunnel,
        bridge: isBridge,
        lanes,
        layer,
        wayName,
      });
    }
  }

  return rawPoints;
}

/**
 * Overshoot-proof monotonic arc-length resampling + gentle Laplacian curve smoothing
 * (avoids uniform Catmull-Rom loopback cusps between short and long OSM segments).
 */
function resampleSpline(rawPoints, stepMeters = 4.0) {
  const cum = [0];
  for (let i = 1; i < rawPoints.length; i++) {
    const d = dist2D([rawPoints[i - 1].x, rawPoints[i - 1].z], [rawPoints[i].x, rawPoints[i].z]);
    cum.push(cum[i - 1] + d);
  }
  const totalRaw = cum[cum.length - 1];
  const samples = [];

  let seg = 0;
  for (let s = 0; s <= totalRaw; s += stepMeters) {
    while (seg < cum.length - 2 && cum[seg + 1] < s) seg++;
    const segLen = Math.max(0.001, cum[seg + 1] - cum[seg]);
    const t = Math.max(0, Math.min(1, (s - cum[seg]) / segLen));

    const p1 = rawPoints[seg];
    const p2 = rawPoints[Math.min(rawPoints.length - 1, seg + 1)];
    const x = p1.x + (p2.x - p1.x) * t;
    const z = p1.z + (p2.z - p1.z) * t;
    const meta = t < 0.5 ? p1 : p2;

    samples.push({
      s: round2(s),
      x,
      y: 0,
      z,
      tunnel: meta.tunnel ? 1 : 0,
      bridge: meta.bridge ? 1 : 0,
      lanes: meta.lanes,
    });
  }

  // 4 gentle smoothing passes on (x, z) for fluid motorway curvature without any loopback overshoots
  for (let pass = 0; pass < 4; pass++) {
    const prev = samples.map((pt) => ({ x: pt.x, z: pt.z }));
    for (let i = 1; i < samples.length - 1; i++) {
      samples[i].x = prev[i - 1].x * 0.25 + prev[i].x * 0.5 + prev[i + 1].x * 0.25;
      samples[i].z = prev[i - 1].z * 0.25 + prev[i].z * 0.5 + prev[i + 1].z * 0.25;
    }
  }

  // Recompute exact arc length after smoothing & round coordinates
  samples[0].s = 0;
  samples[0].x = round2(samples[0].x);
  samples[0].z = round2(samples[0].z);
  for (let i = 1; i < samples.length; i++) {
    const d = dist2D([samples[i - 1].x, samples[i - 1].z], [samples[i].x, samples[i].z]);
    samples[i].s = round2(samples[i - 1].s + d);
    samples[i].x = round2(samples[i].x);
    samples[i].z = round2(samples[i].z);
  }

  // Compute smooth elevation profile y:
  // - Bridges rise cleanly to +6.0m (especially Pont Aval over the Seine)
  // - Tunnels dip slightly to -1.2m so you dive down into covered trenches
  const rawY = samples.map((pt) => {
    if (pt.bridge) return 5.8;
    if (pt.tunnel) return -1.2;
    return 0;
  });

  // Multi-pass box blur over 35 samples (~140m) for realistic highway vertical grades
  let smoothY = rawY.slice();
  for (let pass = 0; pass < 4; pass++) {
    const next = new Array(smoothY.length);
    const radius = 16;
    for (let i = 0; i < smoothY.length; i++) {
      let sum = 0;
      let count = 0;
      for (let j = Math.max(0, i - radius); j <= Math.min(smoothY.length - 1, i + radius); j++) {
        sum += smoothY[j];
        count++;
      }
      next[i] = sum / count;
    }
    smoothY = next;
  }

  // Filter out micro-tunnel glitches (< 16m long) so tunnels feel solid and intentional
  let runStart = -1;
  for (let i = 0; i <= samples.length; i++) {
    const inT = i < samples.length && samples[i].tunnel === 1;
    if (inT && runStart === -1) runStart = i;
    if (!inT && runStart !== -1) {
      if (i - runStart < 5) {
        for (let k = runStart; k < i; k++) samples[k].tunnel = 0;
      }
      runStart = -1;
    }
  }

  for (let i = 0; i < samples.length; i++) {
    samples[i].y = round2(smoothY[i]);
  }

  return samples;
}

/**
 * Find closest spline sample index & lateral distance to a 2D point
 */
function nearestTrackSample(samples, x, z) {
  let bestIdx = 0;
  let bestD2 = Infinity;
  // Coarse step first
  for (let i = 0; i < samples.length; i += 4) {
    const dx = samples[i].x - x;
    const dz = samples[i].z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  // Fine refine
  const lo = Math.max(0, bestIdx - 6);
  const hi = Math.min(samples.length - 1, bestIdx + 6);
  for (let i = lo; i <= hi; i++) {
    const dx = samples[i].x - x;
    const dz = samples[i].z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  return { idx: bestIdx, dist: Math.sqrt(bestD2) };
}

/**
 * Estimate building height in meters from real OSM tags
 */
function estimateHeight(tags) {
  if (tags.height) {
    const h = parseFloat(tags.height);
    if (!Number.isNaN(h) && h >= 3 && h <= 220) return round2(h);
  }
  if (tags['building:levels']) {
    const lvls = parseFloat(tags['building:levels']);
    if (!Number.isNaN(lvls) && lvls >= 1 && lvls <= 60) return round2(lvls * 3.3 + 2.0);
  }
  const type = tags.building || 'yes';
  if (type === 'stadium') return 26;
  if (type === 'office' || type === 'commercial') return 24;
  if (type === 'apartments' || type === 'residential') return 20;
  if (type === 'school' || type === 'university' || type === 'hospital') return 16;
  if (type === 'garage' || type === 'shed' || type === 'kiosk') return 4.5;
  return 16; // typical Parisian 5-story Haussmannian/16e block
}

/**
 * Classify building architectural style for semi-realistic Parisian facades
 */
function classifyStyle(tags, height, lat) {
  const type = (tags.building || '').toLowerCase();
  const name = (tags.name || '').toLowerCase();
  if (type === 'stadium' || name.includes('parc des princes')) return 'stadium';
  if (height >= 34 || type === 'office' || type === 'hotel' || name.includes('congrès')) return 'modern';
  if (height <= 8) return 'low';
  // 16th arrondissement (north of Seine) has lots of cream Haussmann stone blocks
  if (lat > 48.844 && height >= 14 && height <= 30) return 'haussmann';
  return 'paris70s';
}

/**
 * Simplify a closed polygon (remove near-duplicate vertices)
 */
function cleanPolygon(pts, minEdge = 1.5) {
  if (pts.length < 3) return null;
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1];
    if (dist2D(prev, pts[i]) >= minEdge) {
      out.push(pts[i]);
    }
  }
  // Remove closing duplicate if same as first
  if (out.length > 2 && dist2D(out[0], out[out.length - 1]) < minEdge) {
    out.pop();
  }
  if (out.length < 3) return null;
  // Cap super-dense curves for fast client triangulation
  if (out.length > 28) {
    const stride = Math.ceil(out.length / 24);
    const reduced = [];
    for (let i = 0; i < out.length; i += stride) reduced.push(out[i]);
    return reduced.length >= 3 ? reduced : null;
  }
  return out;
}

function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return Math.abs(a) * 0.5;
}

async function main() {
  const bboxStr = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;

  // 1. Fetch Boulevard Périphérique Intérieur ways (bbox-scoped so Overpass responds in <2s!)
  const roadQL = `
[out:json][timeout:45];
(
  relation["type"="route"]["name"~"Périphérique.*Intérieur",i](${bboxStr});
  way["highway"="trunk"]["name"~"Périphérique Intérieur",i](${bboxStr});
  way["highway"="trunk"]["name"~"Pont Aval",i](${bboxStr});
  node["highway"="motorway_junction"](${bboxStr});
);
(._;>;);
out body;
`;

  const roadData = await queryOverpass(roadQL, 'Périphérique Intérieur trunk + junctions');

  const roadNodes = new Map();
  const waysById = new Map();
  const relWayIds = new Set();
  const junctionNodes = [];

  for (const el of roadData.elements) {
    if (el.type === 'node') {
      roadNodes.set(el.id, el);
      if (el.tags?.highway === 'motorway_junction' && el.tags?.name) {
        junctionNodes.push(el);
      }
    } else if (el.type === 'way') {
      waysById.set(el.id, el);
    } else if (el.type === 'relation') {
      for (const m of el.members || []) {
        if (m.type === 'way') relWayIds.add(m.ref);
      }
    }
  }

  // Keep only trunk/motorway ways inside our bbox belonging to Périphérique Intérieur
  const interiorWays = [];
  for (const [id, w] of waysById.entries()) {
    const hw = w.tags?.highway;
    if (hw !== 'trunk' && hw !== 'motorway') continue;
    const name = (w.tags?.name || '').toLowerCase();
    const inRel = relWayIds.has(id);
    const isIntName = name.includes('intérieur');
    if (!inRel && !isIntName) continue;

    // Ensure at least one node is inside our stretch bbox
    const inside = (w.nodes || []).some((nid) => {
      const n = roadNodes.get(nid);
      return (
        n &&
        n.lat >= BBOX.south &&
        n.lat <= BBOX.north &&
        n.lon >= BBOX.west &&
        n.lon <= BBOX.east
      );
    });
    if (inside) interiorWays.push(w);
  }

  const rawPoints = stitchWays(interiorWays, roadNodes);
  const trackSamples = resampleSpline(rawPoints, 4.0);
  const totalLength = trackSamples[trackSamples.length - 1].s;
  console.log(`[OSM] Resampled track: ${trackSamples.length} samples, total length ${(totalLength / 1000).toFixed(2)} km`);

  // Count tunnels and bridges
  const tunnelSamples = trackSamples.filter((p) => p.tunnel).length;
  const bridgeSamples = trackSamples.filter((p) => p.bridge).length;
  console.log(`[OSM] Tunnel samples: ${tunnelSamples} (~${tunnelSamples * 4}m), Bridge samples: ${bridgeSamples} (~${bridgeSamples * 4}m)`);

  // Match OSM motorway junctions to track distance `s`
  const portesMap = new Map();
  for (const jn of junctionNodes) {
    const [x, z] = project(jn.lat, jn.lon);
    const near = nearestTrackSample(trackSamples, x, z);
    if (near.dist < 90) {
      const cleanName = jn.tags.name.trim();
      const s = trackSamples[near.idx].s;
      if (!portesMap.has(cleanName) || Math.abs(portesMap.get(cleanName).dist) > near.dist) {
        portesMap.set(cleanName, {
          name: cleanName,
          s: round2(s),
          x,
          z,
          dist: near.dist,
        });
      }
    }
  }

  // Ensure canonical iconic Paris Périphérique Portes are present even if OSM node lacks name
  const canonicalPortes = [
    { name: 'Porte de Sèvres', lat: 48.8318, lon: 2.2770 },
    { name: 'Pont Aval · La Seine', lat: 48.8364, lon: 2.2636 },
    { name: 'Porte de Saint-Cloud', lat: 48.8388, lon: 2.2564 },
    { name: 'Parc des Princes', lat: 48.8422, lon: 2.2540 },
    { name: 'Porte Molitor', lat: 48.8453, lon: 2.2545 },
    { name: "Porte d'Auteuil · A13", lat: 48.8489, lon: 2.2568 },
    { name: 'Porte de Passy', lat: 48.8568, lon: 2.2623 },
    { name: 'Porte de la Muette', lat: 48.8620, lon: 2.2654 },
    { name: 'Porte Dauphine', lat: 48.8705, lon: 2.2738 },
    { name: 'Porte Maillot', lat: 48.8778, lon: 2.2814 },
  ];

  const portes = [];
  for (const cp of canonicalPortes) {
    const [x, z] = project(cp.lat, cp.lon);
    const near = nearestTrackSample(trackSamples, x, z);
    if (near.dist < 320 && trackSamples[near.idx].s > 80 && trackSamples[near.idx].s < totalLength - 60) {
      portes.push({
        name: cp.name,
        s: round2(trackSamples[near.idx].s),
      });
    }
  }
  // Merge any extra real OSM junction names that aren't duplicates within 250m
  for (const osmP of portesMap.values()) {
    const dup = portes.some((p) => Math.abs(p.s - osmP.s) < 260);
    if (!dup && osmP.s > 80 && osmP.s < totalLength - 60) {
      portes.push({ name: osmP.name, s: osmP.s });
    }
  }
  portes.sort((a, b) => a.s - b.s);
  console.log(`[OSM] Mapped ${portes.length} Portes/interchanges:`, portes.map((p) => `${p.name} (${Math.round(p.s)}m)`).join(', '));

  // 2. Fetch nearby buildings, Seine river, and Bois de Boulogne greenery along the Périphérique
  const envQL = `
[out:json][timeout:60];
way["highway"="trunk"]["name"~"Périphérique Intérieur",i](${bboxStr})->.bp;
(
  way["building"](around.bp:160);
  way["natural"="water"](around.bp:360);
  way["waterway"="riverbank"](around.bp:360);
  way["landuse"="forest"](around.bp:200);
  way["leisure"="park"](around.bp:170);
);
(._;>;);
out body;
`;

  const envData = await queryOverpass(envQL, 'Surrounding Paris buildings, Seine water, Bois de Boulogne');

  const envNodes = new Map();
  for (const el of envData.elements) {
    if (el.type === 'node') envNodes.set(el.id, el);
  }

  const buildings = [];
  const waterPolys = [];
  const parkPolys = [];

  for (const el of envData.elements) {
    if (el.type !== 'way' || !el.nodes || el.nodes.length < 4) continue;
    const tags = el.tags || {};

    const pts = [];
    let latSum = 0;
    let lonSum = 0;
    for (const nid of el.nodes) {
      const n = envNodes.get(nid);
      if (!n) continue;
      latSum += n.lat;
      lonSum += n.lon;
      pts.push(project(n.lat, n.lon));
    }
    const clean = cleanPolygon(pts, 1.8);
    if (!clean) continue;

    const area = polygonArea(clean);

    if (tags.building) {
      if (area < 28 || area > 65000) continue; // skip tiny sheds or giant broken polygons
      const avgLat = latSum / el.nodes.length;
      // Compute centroid
      let cx = 0;
      let cz = 0;
      for (const [px, pz] of clean) {
        cx += px;
        cz += pz;
      }
      cx /= clean.length;
      cz /= clean.length;

      const near = nearestTrackSample(trackSamples, cx, cz);
      const sample = trackSamples[near.idx];

      // Also check min vertex distance to the road so buildings don't clip into open-air lanes!
      let minVertDist = near.dist;
      for (const [px, pz] of clean) {
        const nd = nearestTrackSample(trackSamples, px, pz);
        if (nd.dist < minVertDist) minVertDist = nd.dist;
      }

      // Road half-width + opposite carriageway clearance:
      // Interior road width is ~16m (+8m right, -8m left) and Exterior sits ~18m to the left/right.
      // Let's keep a generous 21m clearance from open-air centerline, unless it sits over a tunnel!
      let baseY = 0;
      if (minVertDist < 22) {
        if (sample.tunnel === 1) {
          // Paris signature: buildings built directly above the covered Périphérique tunnel!
          baseY = round2(sample.y + 6.4);
        } else {
          // Skip buildings that encroach onto open-air carriageway
          continue;
        }
      }

      const height = estimateHeight(tags);
      const style = classifyStyle(tags, height, avgLat);

      buildings.push({
        p: clean,
        h: height,
        b: baseY,
        s: style,
      });
    } else if (tags.natural === 'water' || tags.waterway === 'riverbank') {
      if (area > 400) {
        waterPolys.push(clean);
      }
    } else if (tags.landuse === 'forest' || tags.leisure === 'park') {
      if (area > 600) {
        parkPolys.push(clean);
      }
    }
  }

  console.log(`[OSM] Baked ${buildings.length} real buildings, ${waterPolys.length} water polygons, ${parkPolys.length} park/forest polygons.`);

  // Iconic real-world Paris landmarks projected into the exact same ENU frame
  const landmarks = [
    { id: 'eiffel_tower', name: 'Tour Eiffel', ...vecObj(project(48.85837, 2.29448)), height: 324 },
    { id: 'montparnasse', name: 'Tour Montparnasse', ...vecObj(project(48.84214, 2.32195)), height: 210 },
    { id: 'parc_des_princes', name: 'Parc des Princes', ...vecObj(project(48.84144, 2.25305)), height: 28 },
    { id: 'grande_arche', name: 'La Défense · Grande Arche', ...vecObj(project(48.8925, 2.2361)), height: 110 },
    { id: 'radio_france', name: 'Maison de la Radio', ...vecObj(project(48.8525, 2.2782)), height: 68 },
  ];

  const output = {
    meta: {
      source: 'OpenStreetMap (ODbL) via Overpass API',
      generatedAt: new Date().toISOString(),
      origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
      stretchName: 'Boulevard Périphérique Intérieur (Ouest)',
      totalLengthMeters: round2(totalLength),
      buildingCount: buildings.length,
    },
    track: trackSamples,
    portes,
    buildings,
    water: waterPolys,
    parks: parkPolys,
    landmarks,
  };

  const outDir = path.resolve('public/data');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'peripherique-west.json');
  fs.writeFileSync(outPath, JSON.stringify(output));
  const sizeKB = Math.round(fs.statSync(outPath).size / 1024);
  console.log(`[OSM] Wrote ${outPath} (${sizeKB} KB)`);
}

function vecObj([x, z]) {
  return { x, z };
}

main().catch((err) => {
  console.error('[OSM] Fatal error:', err);
  process.exit(1);
});
