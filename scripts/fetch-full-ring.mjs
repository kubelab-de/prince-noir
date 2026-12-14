#!/usr/bin/env node
/**
 * Fetches real OpenStreetMap data for the FULL ~35 km ring of the
 * Boulevard Périphérique Intérieur of Paris (starting & finishing at Porte de Vincennes,
 * clockwise — the exact 1989 Le Prince Noir 11:04 route!) and bakes it into
 * public/data/peripherique-full.json.
 */

import fs from 'node:fs';
import path from 'node:path';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

// Full Paris Boulevard Périphérique bounding box
const BBOX = {
  south: 48.812,
  west: 2.244,
  north: 48.906,
  east: 2.423,
};

// Local tangent plane origin centered in the heart of Paris (Louvre / Île de la Cité)
const ORIGIN_LAT = 48.8566;
const ORIGIN_LON = 2.3350;
const EARTH_R = 6378137;
const DEG2RAD = Math.PI / 180;
const COS_LAT0 = Math.cos(ORIGIN_LAT * DEG2RAD);

function round2(n) {
  return Math.round(n * 100) / 100;
}

function project(lat, lon) {
  const x = (lon - ORIGIN_LON) * DEG2RAD * EARTH_R * COS_LAT0;
  const z = -(lat - ORIGIN_LAT) * DEG2RAD * EARTH_R;
  return [round2(x), round2(z)];
}

function dist2D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

async function queryOverpass(ql, label) {
  let lastErr = null;
  for (const url of OVERPASS_ENDPOINTS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        console.log(`[OSM] Fetching ${label} from ${url} (try ${attempt})...`);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 75000);
        const res = await fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'ParisBlackPrinceGame/1.0 (Full Ring OSM Builder)',
          },
          body: 'data=' + encodeURIComponent(ql),
        });
        clearTimeout(timer);
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`HTTP ${res.status}: ${text.slice(0, 180)}`);
        }
        const json = await res.json();
        console.log(`[OSM] ${label}: received ${json.elements?.length ?? 0} elements`);
        return json;
      } catch (err) {
        console.warn(`[OSM] ${url} failed for ${label}: ${err.message}`);
        lastErr = err;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
  throw lastErr;
}

/**
 * Stitches ALL directed ways of Boulevard Périphérique Intérieur into a single closed clockwise loop
 * starting at Porte de Vincennes (48.8473, 2.4162) heading South!
 */
function stitchClosedRing(ways, nodesMap) {
  const validWays = ways.filter((w) => w.nodes && w.nodes.length >= 2);
  if (validWays.length === 0) throw new Error('No Boulevard Périphérique Intérieur ways found!');

  const byStart = new Map();
  for (const w of validWays) {
    const s = w.nodes[0];
    if (!byStart.has(s)) byStart.set(s, []);
    byStart.get(s).push(w);
  }

  // Pick the starting way closest to Porte de Vincennes (48.8473, 2.4162) heading South (clockwise!)
  const vincennesPt = project(48.8473, 2.4162);
  let startWay = null;
  let bestDist = Infinity;
  for (const w of validWays) {
    const n0 = nodesMap.get(w.nodes[0]);
    const n1 = nodesMap.get(w.nodes[w.nodes.length - 1]);
    if (!n0 || !n1) continue;
    const d = dist2D(project(n0.lat, n0.lon), vincennesPt);
    // Prefer southbound ways at the eastern side (n1.lat <= n0.lat)
    const dirPenalty = n1.lat <= n0.lat ? 0 : 1000;
    if (d + dirPenalty < bestDist) {
      bestDist = d + dirPenalty;
      startWay = w;
    }
  }

  const visited = new Set();
  const chain = [];
  let current = startWay;
  const startNodeId = startWay.nodes[0];

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    chain.push(current);

    const endNodeId = current.nodes[current.nodes.length - 1];
    if (chain.length > 20 && endNodeId === startNodeId) {
      console.log('[OSM] Closed exact ring loop back to starting node!');
      break;
    }

    const nextList = (byStart.get(endNodeId) || []).filter((w) => !visited.has(w.id));
    if (nextList.length > 0) {
      nextList.sort((a, b) => {
        const sA = (a.tags?.name || '').toLowerCase().includes('intérieur') ? 0 : 1;
        const sB = (b.tags?.name || '').toLowerCase().includes('intérieur') ? 0 : 1;
        return sA - sB;
      });
      current = nextList[0];
    } else {
      // Handle rare small node gap (< 60m) in forward heading
      const endNode = nodesMap.get(endNodeId);
      const prevNode = nodesMap.get(current.nodes[Math.max(0, current.nodes.length - 2)]);
      const endPt = project(endNode.lat, endNode.lon);
      const prevPt = project(prevNode.lat, prevNode.lon);
      let fx = endPt[0] - prevPt[0];
      let fz = endPt[1] - prevPt[1];
      const fl = Math.hypot(fx, fz) || 1;
      fx /= fl;
      fz /= fl;

      // Check if we're already back within 60m of start!
      const startPt = project(nodesMap.get(startNodeId).lat, nodesMap.get(startNodeId).lon);
      if (chain.length > 40 && dist2D(endPt, startPt) < 65) {
        console.log('[OSM] Closed ring within 65m of start node!');
        break;
      }

      let best = null;
      let bestScore = 65;
      for (const w of validWays) {
        if (visited.has(w.id)) continue;
        const sn = nodesMap.get(w.nodes[0]);
        if (!sn) continue;
        const sp = project(sn.lat, sn.lon);
        const d = dist2D(endPt, sp);
        if (d < bestScore) {
          // Verify forward alignment
          const en2 = nodesMap.get(w.nodes[w.nodes.length - 1]);
          const ep2 = project(en2.lat, en2.lon);
          const wx = ep2[0] - sp[0];
          const wz = ep2[1] - sp[1];
          const wl = Math.hypot(wx, wz) || 1;
          if ((fx * wx + fz * wz) / wl > 0.1) {
            bestScore = d;
            best = w;
          }
        }
      }
      current = best;
    }
  }

  console.log(`[OSM] Stitched ${chain.length} / ${validWays.length} motorway ways around the full Périphérique ring.`);

  const rawPoints = [];
  for (const w of chain) {
    const tags = w.tags || {};
    const isTunnel = tags.tunnel === 'yes' || tags.covered === 'yes' || tags.tunnel === 'building_passage';
    const isBridge = tags.bridge === 'yes' || tags.bridge === 'viaduct';
    const lanes = Math.max(2, Math.min(5, parseInt(tags.lanes, 10) || 4));

    for (let i = 0; i < w.nodes.length; i++) {
      const n = nodesMap.get(w.nodes[i]);
      if (!n) continue;
      const [x, z] = project(n.lat, n.lon);
      if (rawPoints.length > 0) {
        const prev = rawPoints[rawPoints.length - 1];
        if (dist2D([prev.x, prev.z], [x, z]) < 0.8) continue;
      }
      rawPoints.push({ x, z, lat: n.lat, lon: n.lon, tunnel: isTunnel, bridge: isBridge, lanes });
    }
  }

  // Append start point at the very end to seal the closed loop cleanly
  rawPoints.push({ ...rawPoints[0] });
  return rawPoints;
}

/**
 * Overshoot-proof monotonic arc-length resampling + closed-loop Laplacian smoothing!
 * Zero cusps, zero walls, uniform 5m step around the entire 35 km ring.
 */
function resampleClosedRing(rawPoints, stepMeters = 5.0) {
  // First strip any rare backward micro-jitter in raw OSM nodes
  const clean = [rawPoints[0]];
  let fwdX = rawPoints[1].x - rawPoints[0].x;
  let fwdZ = rawPoints[1].z - rawPoints[0].z;
  const fl0 = Math.hypot(fwdX, fwdZ) || 1;
  fwdX /= fl0;
  fwdZ /= fl0;

  for (let i = 1; i < rawPoints.length; i++) {
    const prev = clean[clean.length - 1];
    const cur = rawPoints[i];
    const dx = cur.x - prev.x;
    const dz = cur.z - prev.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.8) continue;
    const dot = (dx * fwdX + dz * fwdZ) / d;
    if (dot < 0.2 && i < rawPoints.length - 1) continue;
    clean.push(cur);
    fwdX = fwdX * 0.4 + (dx / d) * 0.6;
    fwdZ = fwdZ * 0.4 + (dz / d) * 0.6;
    const nl = Math.hypot(fwdX, fwdZ) || 1;
    fwdX /= nl;
    fwdZ /= nl;
  }

  const cum = [0];
  for (let i = 1; i < clean.length; i++) {
    cum.push(cum[i - 1] + dist2D([clean[i - 1].x, clean[i - 1].z], [clean[i].x, clean[i].z]));
  }
  const totalRaw = cum[cum.length - 1];
  const samples = [];

  let seg = 0;
  for (let s = 0; s < totalRaw; s += stepMeters) {
    while (seg < cum.length - 2 && cum[seg + 1] < s) seg++;
    const segLen = Math.max(0.001, cum[seg + 1] - cum[seg]);
    const t = Math.max(0, Math.min(1, (s - cum[seg]) / segLen));
    const p1 = clean[seg];
    const p2 = clean[Math.min(clean.length - 1, seg + 1)];
    const meta = t < 0.5 ? p1 : p2;

    samples.push({
      s: 0,
      x: p1.x + (p2.x - p1.x) * t,
      y: 0,
      z: p1.z + (p2.z - p1.z) * t,
      tunnel: meta.tunnel ? 1 : 0,
      bridge: meta.bridge ? 1 : 0,
      lanes: meta.lanes,
    });
  }

  const N = samples.length;
  // 4 gentle wrapped Laplacian smoothing passes (keeps loop seam C1 smooth!)
  for (let pass = 0; pass < 4; pass++) {
    const prev = samples.map((pt) => ({ x: pt.x, z: pt.z }));
    for (let i = 0; i < N; i++) {
      const iPrev = (i - 1 + N) % N;
      const iNext = (i + 1) % N;
      samples[i].x = prev[iPrev].x * 0.25 + prev[i].x * 0.5 + prev[iNext].x * 0.25;
      samples[i].z = prev[iPrev].z * 0.25 + prev[i].z * 0.5 + prev[iNext].z * 0.25;
    }
  }

  // Remove micro-tunnel blips (< 25m) so every tunnel is a solid deliberate structure
  let runStart = -1;
  for (let i = 0; i <= N; i++) {
    const inT = i < N && samples[i].tunnel === 1;
    if (inT && runStart === -1) runStart = i;
    if (!inT && runStart !== -1) {
      if (i - runStart < 5) {
        for (let k = runStart; k < i; k++) samples[k].tunnel = 0;
      }
      runStart = -1;
    }
  }

  // Smooth wrapped elevation profile: bridges (+6.0m over Seine/viaducts), tunnels (-1.2m)
  let smoothY = samples.map((pt) => (pt.bridge ? 6.0 : pt.tunnel ? -1.2 : 0));
  for (let pass = 0; pass < 4; pass++) {
    const next = new Array(N);
    const radius = 14;
    for (let i = 0; i < N; i++) {
      let sum = 0;
      for (let d = -radius; d <= radius; d++) {
        sum += smoothY[(i + d + N) % N];
      }
      next[i] = sum / (radius * 2 + 1);
    }
    smoothY = next;
  }

  // Seal loop by appending exact copy of sample[0] at the end
  for (let i = 0; i < N; i++) {
    samples[i].y = round2(smoothY[i]);
    samples[i].x = round2(samples[i].x);
    samples[i].z = round2(samples[i].z);
  }
  samples.push({ ...samples[0] });

  samples[0].s = 0;
  for (let i = 1; i < samples.length; i++) {
    const d = dist2D([samples[i - 1].x, samples[i - 1].z], [samples[i].x, samples[i].z]);
    samples[i].s = round2(samples[i - 1].s + d);
  }

  // Verify continuity!
  let minDot = 1;
  for (let i = 1; i < samples.length - 1; i++) {
    const a = samples[i - 1], b = samples[i], c = samples[i + 1];
    const dx1 = b.x - a.x, dz1 = b.z - a.z, dx2 = c.x - b.x, dz2 = c.z - b.z;
    const dot = (dx1 * dx2 + dz1 * dz2) / ((Math.hypot(dx1, dz1) * Math.hypot(dx2, dz2)) || 1);
    if (dot < minDot) minDot = dot;
  }
  console.log(`[OSM] Ring verified: ${samples.length} samples, total ${(samples[samples.length - 1].s / 1000).toFixed(2)} km, minDot=${minDot.toFixed(5)}`);

  return samples;
}

function nearestTrackSample(samples, x, z) {
  let bestIdx = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < samples.length; i += 8) {
    const dx = samples[i].x - x;
    const dz = samples[i].z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  const lo = Math.max(0, bestIdx - 10);
  const hi = Math.min(samples.length - 1, bestIdx + 10);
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

function ptSegDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function cleanPolygon(pts, minEdge = 2.0) {
  if (pts.length < 3) return null;
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (dist2D(out[out.length - 1], pts[i]) >= minEdge) out.push(pts[i]);
  }
  if (out.length > 2 && dist2D(out[0], out[out.length - 1]) < minEdge) out.pop();
  if (out.length < 3) return null;
  if (out.length > 22) {
    const stride = Math.ceil(out.length / 18);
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

function estimateHeight(tags) {
  if (tags.height) {
    const h = parseFloat(tags.height);
    if (!Number.isNaN(h) && h >= 4 && h <= 220) return round2(h);
  }
  if (tags['building:levels']) {
    const lvls = parseFloat(tags['building:levels']);
    if (!Number.isNaN(lvls) && lvls >= 1 && lvls <= 60) return round2(lvls * 3.3 + 2.0);
  }
  const type = tags.building || 'yes';
  if (type === 'stadium') return 26;
  if (type === 'office' || type === 'commercial') return 24;
  if (type === 'apartments' || type === 'residential') return 20;
  return 17;
}

function classifyStyle(tags, height, lat, lon) {
  const type = (tags.building || '').toLowerCase();
  const name = (tags.name || '').toLowerCase();
  if (type === 'stadium' || name.includes('parc des princes')) return 'stadium';
  if (height >= 34 || type === 'office' || type === 'hotel' || name.includes('congrès') || name.includes('mercuriales')) return 'modern';
  if (height <= 8) return 'low';
  // Classic 16e/17e/12e Haussmannian stone zones
  if ((lon < 2.31 && lat > 48.844) || (lat > 48.875 && lon < 2.35)) return 'haussmann';
  return 'paris70s';
}

async function main() {
  const bboxStr = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;

  // 1. Fetch FULL Boulevard Périphérique Intérieur ring ways
  const roadQL = `
[out:json][timeout:60];
(
  relation["type"="route"]["name"~"Périphérique.*Intérieur",i](${bboxStr});
  way["highway"="trunk"]["name"~"Périphérique Intérieur",i](${bboxStr});
  way["highway"="trunk"]["name"~"Pont Aval|Pont Amont",i](${bboxStr});
);
(._;>;);
out body;
`;

  const roadData = await queryOverpass(roadQL, 'Full 35km Boulevard Périphérique Intérieur');

  const roadNodes = new Map();
  const waysById = new Map();
  const relWayIds = new Set();

  for (const el of roadData.elements) {
    if (el.type === 'node') roadNodes.set(el.id, el);
    else if (el.type === 'way') waysById.set(el.id, el);
    else if (el.type === 'relation') {
      for (const m of el.members || []) {
        if (m.type === 'way') relWayIds.add(m.ref);
      }
    }
  }

  const interiorWays = [];
  for (const [id, w] of waysById.entries()) {
    const hw = w.tags?.highway;
    if (hw !== 'trunk' && hw !== 'motorway') continue;
    const name = (w.tags?.name || '').toLowerCase();
    if (relWayIds.has(id) || name.includes('intérieur')) {
      interiorWays.push(w);
    }
  }

  const rawPoints = stitchClosedRing(interiorWays, roadNodes);
  const trackSamples = resampleClosedRing(rawPoints, 5.0);
  const totalLength = trackSamples[trackSamples.length - 1].s;

  // Map ALL ~32 iconic Parisian Portes & bridges around the full 35 km clockwise loop!
  const canonicalPortes = [
    { name: 'Porte de Vincennes', lat: 48.8473, lon: 2.4162 },
    { name: 'Porte de Saint-Mandé', lat: 48.8424, lon: 2.4139 },
    { name: 'Porte Dorée', lat: 48.8355, lon: 2.4112 },
    { name: 'Porte de Charenton', lat: 48.8286, lon: 2.4046 },
    { name: 'Porte de Bercy · A4', lat: 48.8266, lon: 2.3910 },
    { name: 'Pont Amont · La Seine', lat: 48.8256, lon: 2.3834 },
    { name: "Porte d'Ivry", lat: 48.8205, lon: 2.3712 },
    { name: 'Porte de Choisy', lat: 48.8183, lon: 2.3646 },
    { name: "Porte d'Italie · A6B", lat: 48.8169, lon: 2.3578 },
    { name: 'Porte de Gentilly · A6A', lat: 48.8161, lon: 2.3413 },
    { name: "Porte d'Orléans", lat: 48.8206, lon: 2.3264 },
    { name: 'Porte de Châtillon', lat: 48.8226, lon: 2.3156 },
    { name: 'Porte de Vanves', lat: 48.8246, lon: 2.3065 },
    { name: 'Porte Brancion', lat: 48.8268, lon: 2.2995 },
    { name: 'Porte de Versailles', lat: 48.8295, lon: 2.2860 },
    { name: 'Porte de Sèvres', lat: 48.8330, lon: 2.2756 },
    { name: 'Pont Aval · La Seine', lat: 48.8353, lon: 2.2636 },
    { name: 'Porte de Saint-Cloud', lat: 48.8388, lon: 2.2564 },
    { name: 'Parc des Princes', lat: 48.8422, lon: 2.2540 },
    { name: "Porte d'Auteuil · A13", lat: 48.8489, lon: 2.2568 },
    { name: 'Porte de Passy', lat: 48.8568, lon: 2.2623 },
    { name: 'Porte de la Muette', lat: 48.8620, lon: 2.2654 },
    { name: 'Porte Dauphine', lat: 48.8705, lon: 2.2738 },
    { name: 'Porte Maillot', lat: 48.8778, lon: 2.2814 },
    { name: 'Porte de Champerret', lat: 48.8861, lon: 2.2882 },
    { name: "Porte d'Asnières", lat: 48.8919, lon: 2.3021 },
    { name: 'Porte de Clichy', lat: 48.8955, lon: 2.3120 },
    { name: 'Porte de Saint-Ouen', lat: 48.8990, lon: 2.3282 },
    { name: 'Porte de Clignancourt', lat: 48.9001, lon: 2.3446 },
    { name: 'Porte de la Chapelle · A1', lat: 48.9008, lon: 2.3596 },
    { name: "Porte d'Aubervilliers", lat: 48.9002, lon: 2.3712 },
    { name: 'Porte de la Villette', lat: 48.8996, lon: 2.3876 },
    { name: 'Porte de Pantin', lat: 48.8895, lon: 2.3982 },
    { name: 'Porte du Pré-Saint-Gervais', lat: 48.8825, lon: 2.4044 },
    { name: 'Porte des Lilas', lat: 48.8772, lon: 2.4114 },
    { name: 'Porte de Bagnolet · A3', lat: 48.8648, lon: 2.4158 },
    { name: 'Porte de Montreuil', lat: 48.8548, lon: 2.4152 },
  ];

  const portes = [];
  for (const cp of canonicalPortes) {
    const [x, z] = project(cp.lat, cp.lon);
    const near = nearestTrackSample(trackSamples, x, z);
    if (near.dist < 450) {
      portes.push({ name: cp.name, s: round2(trackSamples[near.idx].s) });
    }
  }
  portes.sort((a, b) => a.s - b.s);
  console.log(`[OSM] Mapped ${portes.length} Portes around the 35km ring!`);

  // 2. Fetch nearby roadside buildings & Seine water in 2 fast regional queries (North + South)
  // so Overpass stays snappy and reliable!
  const halves = [
    { label: 'South Paris buildings & Seine', box: `48.812,2.244,48.859,2.423` },
    { label: 'North Paris buildings & Canals', box: `48.859,2.244,48.906,2.423` },
  ];

  const seenBuildingIds = new Set();
  const buildings = [];
  const waterPolys = [];

  for (const half of halves) {
    const envQL = `
[out:json][timeout:65];
way["highway"="trunk"]["name"~"Périphérique Intérieur",i](${half.box})->.bp;
(
  way["building"](around.bp:95);
  way["natural"="water"](around.bp:220);
);
(._;>;);
out body;
`;
    const envData = await queryOverpass(envQL, half.label);
    const nodes = new Map();
    for (const el of envData.elements) {
      if (el.type === 'node') nodes.set(el.id, el);
    }

    for (const el of envData.elements) {
      if (el.type !== 'way' || !el.nodes || el.nodes.length < 4) continue;
      if (seenBuildingIds.has(el.id)) continue;
      seenBuildingIds.add(el.id);

      const tags = el.tags || {};
      const pts = [];
      let latSum = 0, lonSum = 0;
      for (const nid of el.nodes) {
        const n = nodes.get(nid);
        if (!n) continue;
        latSum += n.lat;
        lonSum += n.lon;
        pts.push(project(n.lat, n.lon));
      }
      const clean = cleanPolygon(pts, 2.2);
      if (!clean) continue;
      const area = polygonArea(clean);

      if (tags.building) {
        if (area < 70 || area > 55000) continue; // keep meaningful Parisian blocks for 60fps across 35km
        let cx = 0, cz = 0;
        for (const [px, pz] of clean) { cx += px; cz += pz; }
        cx /= clean.length;
        cz /= clean.length;

        const near = nearestTrackSample(trackSamples, cx, cz);
        const sample = trackSamples[near.idx];

        // Check EVERY edge against nearby track points so ZERO walls ever cross the road!
        let minEdgeDist = near.dist;
        const lo = Math.max(0, near.idx - 18);
        const hi = Math.min(trackSamples.length - 1, near.idx + 18);
        for (let i = 0; i < clean.length; i++) {
          const [ax, az] = clean[i];
          const [bx, bz] = clean[(i + 1) % clean.length];
          for (let k = lo; k <= hi; k += 2) {
            const d = ptSegDist(trackSamples[k].x, trackSamples[k].z, ax, az, bx, bz);
            if (d < minEdgeDist) minEdgeDist = d;
          }
        }

        let baseY = 0;
        if (minEdgeDist < 22) {
          if (sample.tunnel === 1) {
            baseY = round2(sample.y + 6.5);
          } else {
            continue; // skip any building encroaching on open-air lanes
          }
        }

        const avgLat = latSum / el.nodes.length;
        const avgLon = lonSum / el.nodes.length;
        const height = estimateHeight(tags);
        const style = classifyStyle(tags, height, avgLat, avgLon);

        buildings.push({ p: clean, h: height, b: baseY, s: style });
      } else if (tags.natural === 'water' && area > 600) {
        waterPolys.push(clean);
      }
    }
  }

  console.log(`[OSM] Baked ${buildings.length} real Paris buildings & ${waterPolys.length} water polygons around the full 35km loop!`);

  // Iconic Paris skyline landmarks at exact real GPS coordinates
  const landmarks = [
    { id: 'eiffel_tower', name: 'Tour Eiffel', ...vecObj(project(48.85837, 2.29448)), height: 324 },
    { id: 'montparnasse', name: 'Tour Montparnasse', ...vecObj(project(48.84214, 2.32195)), height: 210 },
    { id: 'parc_des_princes', name: 'Parc des Princes', ...vecObj(project(48.84144, 2.25305)), height: 28 },
    { id: 'grande_arche', name: 'La Défense · Grande Arche', ...vecObj(project(48.8925, 2.2361)), height: 110 },
    { id: 'sacre_coeur', name: 'Sacré-Cœur · Montmartre', ...vecObj(project(48.8867, 2.3431)), height: 130 },
    { id: 'mercuriales', name: 'Tours Mercuriales · Bagnolet', ...vecObj(project(48.8673, 2.4150)), height: 122 },
  ];

  const output = {
    meta: {
      source: 'OpenStreetMap (ODbL) via Overpass API',
      generatedAt: new Date().toISOString(),
      origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
      stretchName: 'Boulevard Périphérique Intérieur · Full 35 km Ring',
      totalLengthMeters: round2(totalLength),
      buildingCount: buildings.length,
    },
    track: trackSamples,
    portes,
    buildings,
    water: waterPolys,
    parks: [],
    landmarks,
  };

  const outDir = path.resolve('public/data');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'peripherique-full.json');
  fs.writeFileSync(outPath, JSON.stringify(output));
  console.log(`[OSM] Wrote ${outPath} (${Math.round(fs.statSync(outPath).size / 1024)} KB)`);
}

function vecObj([x, z]) {
  return { x, z };
}

main().catch((err) => {
  console.error('[OSM] Fatal error:', err);
  process.exit(1);
});
