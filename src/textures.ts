import * as THREE from 'three';
import { BuildingStyle } from './types';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  isColor = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 16;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

function seededRand(seedInit: number): () => number {
  let seed = seedInit;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/**
 * High-detail 4-lane Parisian motorway asphalt + roughness + bump maps.
 * Includes aggregate texture, worn tire tracks, tar repair patches, and French T1 lane lines.
 */
export function createAsphaltTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const W = 1024;
  const H = 1024;
  const [c, ctx] = makeCanvas(W, H);
  const [rc, rctx] = makeCanvas(W, H);
  const [bc, bctx] = makeCanvas(W, H);

  ctx.fillStyle = '#31343a';
  ctx.fillRect(0, 0, W, H);
  rctx.fillStyle = '#cfcfcf';
  rctx.fillRect(0, 0, W, H);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, W, H);

  const img = ctx.getImageData(0, 0, W, H);
  const rimg = rctx.getImageData(0, 0, W, H);
  const bimg = bctx.getImageData(0, 0, W, H);
  const d = img.data;
  const rd = rimg.data;
  const bd = bimg.data;
  const rand = seededRand(1337);

  for (let i = 0; i < d.length; i += 4) {
    const grain = (rand() - 0.5) * 34;
    const fine = (rand() - 0.5) * 14;
    d[i] = Math.max(0, Math.min(255, d[i] + grain));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + grain));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + grain + 1));

    const rn = Math.max(95, Math.min(250, 208 + grain * 1.1));
    rd[i] = rd[i + 1] = rd[i + 2] = rn;
    rd[i + 3] = 255;

    const bn = Math.max(0, Math.min(255, 128 + grain * 2.2 + fine));
    bd[i] = bd[i + 1] = bd[i + 2] = bn;
    bd[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  bctx.putImageData(bimg, 0, 0);

  // Subtle darker asphalt resurfacing patches (authentic Paris Périphérique wear)
  for (let p = 0; p < 5; p++) {
    const px = 80 + rand() * 760;
    const py = rand() * 880;
    const pw = 65 + rand() * 140;
    const ph = 90 + rand() * 220;
    ctx.fillStyle = 'rgba(22, 24, 28, 0.24)';
    ctx.fillRect(px, py, pw, ph);
    rctx.fillStyle = 'rgba(130, 130, 130, 0.35)';
    rctx.fillRect(px, py, pw, ph);
  }

  const leftShoulder = 0.052;
  const rightShoulder = 0.948;
  const laneSpan = (rightShoulder - leftShoulder) / 4;

  // Tire wear dark polished tracks + subtle oil center strip in each lane
  for (let lane = 0; lane < 4; lane++) {
    const laneCenter = (leftShoulder + (lane + 0.5) * laneSpan) * W;

    const oilGrad = ctx.createLinearGradient(laneCenter - 26, 0, laneCenter + 26, 0);
    oilGrad.addColorStop(0, 'rgba(12,13,15,0)');
    oilGrad.addColorStop(0.5, 'rgba(12,13,15,0.16)');
    oilGrad.addColorStop(1, 'rgba(12,13,15,0)');
    ctx.fillStyle = oilGrad;
    ctx.fillRect(laneCenter - 26, 0, 52, H);

    for (const wheelOffset of [-laneSpan * 0.25 * W, laneSpan * 0.25 * W]) {
      const wx = laneCenter + wheelOffset;
      const grad = ctx.createLinearGradient(wx - 28, 0, wx + 28, 0);
      grad.addColorStop(0, 'rgba(16,18,22,0)');
      grad.addColorStop(0.5, 'rgba(16,18,22,0.34)');
      grad.addColorStop(1, 'rgba(16,18,22,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(wx - 28, 0, 56, H);

      const rgrad = rctx.createLinearGradient(wx - 24, 0, wx + 24, 0);
      rgrad.addColorStop(0, 'rgba(95,95,95,0)');
      rgrad.addColorStop(0.5, 'rgba(95,95,95,0.62)');
      rgrad.addColorStop(1, 'rgba(95,95,95,0)');
      rctx.fillStyle = rgrad;
      rctx.fillRect(wx - 24, 0, 48, H);
    }
  }

  // Tar crack seams
  ctx.strokeStyle = 'rgba(12, 13, 16, 0.65)';
  ctx.lineWidth = 2.5;
  for (let k = 0; k < 6; k++) {
    const sx = (0.08 + rand() * 0.84) * W;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    for (let y = 0; y <= H; y += 64) {
      ctx.lineTo(sx + (rand() - 0.5) * 16, y);
    }
    ctx.stroke();
  }

  // Shoulder gutter darkening near barriers
  const leftGutter = ctx.createLinearGradient(0, 0, leftShoulder * W, 0);
  leftGutter.addColorStop(0, 'rgba(15,16,18,0.55)');
  leftGutter.addColorStop(1, 'rgba(15,16,18,0)');
  ctx.fillStyle = leftGutter;
  ctx.fillRect(0, 0, leftShoulder * W, H);

  const rightGutter = ctx.createLinearGradient(rightShoulder * W, 0, W, 0);
  rightGutter.addColorStop(0, 'rgba(15,16,18,0)');
  rightGutter.addColorStop(1, 'rgba(15,16,18,0.55)');
  ctx.fillStyle = rightGutter;
  ctx.fillRect(rightShoulder * W, 0, W - rightShoulder * W, H);

  // Solid edge lines
  ctx.fillStyle = 'rgba(232, 234, 228, 0.86)';
  ctx.fillRect(leftShoulder * W - 6, 0, 11, H);
  ctx.fillRect(rightShoulder * W - 5, 0, 11, H);

  // Dashed lane dividers (French T1 motorway paint with slight tire scuffing)
  for (let div = 1; div <= 3; div++) {
    const dx = (leftShoulder + div * laneSpan) * W;
    for (let rep = 0; rep < 2; rep++) {
      const yStart = rep * (H / 2) + 80;
      const dashLen = 190;
      ctx.fillStyle = 'rgba(238, 240, 234, 0.88)';
      ctx.fillRect(dx - 5, yStart, 10, dashLen);
      // Paint is slightly smoother than tarmac
      rctx.fillStyle = 'rgba(110,110,110,0.5)';
      rctx.fillRect(dx - 5, yStart, 10, dashLen);
    }
  }

  const mapTex = finalizeTexture(c, 1, 1, true);

  // Upgrade base asphalt seamlessly with real photographic motorway tarmac (/textures/asphalt-photo.jpg)!
  const photo = new Image();
  photo.src = './textures/asphalt-photo.jpg';
  photo.onload = () => {
    // Draw tiled real photographic asphalt (2x2 across 4 lanes) then overlay French lane markings
    ctx.drawImage(photo, 0, 0, W / 2, H / 2);
    ctx.drawImage(photo, W / 2, 0, W / 2, H / 2);
    ctx.drawImage(photo, 0, H / 2, W / 2, H / 2);
    ctx.drawImage(photo, W / 2, H / 2, W / 2, H / 2);

    // Subtle darkening so white French lane lines & sunny sky contrast realistically
    ctx.fillStyle = 'rgba(18, 20, 24, 0.24)';
    ctx.fillRect(0, 0, W, H);

    // Re-apply worn rubber tracks + shoulder shadows
    for (let lane = 0; lane < 4; lane++) {
      const laneCenter = (leftShoulder + (lane + 0.5) * laneSpan) * W;
      for (const wheelOffset of [-laneSpan * 0.25 * W, laneSpan * 0.25 * W]) {
        const wx = laneCenter + wheelOffset;
        const grad = ctx.createLinearGradient(wx - 28, 0, wx + 28, 0);
        grad.addColorStop(0, 'rgba(10,12,15,0)');
        grad.addColorStop(0.5, 'rgba(10,12,15,0.28)');
        grad.addColorStop(1, 'rgba(10,12,15,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(wx - 28, 0, 56, H);
      }
    }

    ctx.fillStyle = leftGutter;
    ctx.fillRect(0, 0, leftShoulder * W, H);
    ctx.fillStyle = rightGutter;
    ctx.fillRect(rightShoulder * W, 0, W - rightShoulder * W, H);

    // Crisp French motorway white shoulder & dashed T1 lane lines
    ctx.fillStyle = 'rgba(235, 237, 232, 0.88)';
    ctx.fillRect(leftShoulder * W - 6, 0, 11, H);
    ctx.fillRect(rightShoulder * W - 5, 0, 11, H);
    for (let div = 1; div <= 3; div++) {
      const dx = (leftShoulder + div * laneSpan) * W;
      for (let rep = 0; rep < 2; rep++) {
        const yStart = rep * (H / 2) + 80;
        ctx.fillRect(dx - 5, yStart, 10, 190);
      }
    }

    mapTex.needsUpdate = true;
  };

  return {
    map: mapTex,
    roughnessMap: finalizeTexture(rc, 1, 1, false),
    bumpMap: finalizeTexture(bc, 1, 1, false),
  };
}

/**
 * Weathered concrete Jersey barrier with French red/white highway delineator bands.
 */
export function createBarrierTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = '#8b8d89';
  ctx.fillRect(0, 0, 512, 256);

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(255,255,255,0.16)');
  grad.addColorStop(0.5, 'rgba(0,0,0,0.05)');
  grad.addColorStop(1, 'rgba(20,22,25,0.58)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  const rand = seededRand(881);
  for (let i = 0; i < 4000; i++) {
    const x = rand() * 512;
    const y = rand() * 256;
    const v = 95 + rand() * 70;
    ctx.fillStyle = `rgba(${v},${v},${v - 4},0.26)`;
    ctx.fillRect(x, y, 3, 2);
  }

  // Rubber tire scuff marks from close calls!
  ctx.fillStyle = 'rgba(18, 19, 22, 0.25)';
  ctx.fillRect(40, 140, 160, 26);
  ctx.fillRect(300, 155, 140, 22);

  // Concrete segment expansion joints
  ctx.fillStyle = 'rgba(26,28,32,0.55)';
  ctx.fillRect(0, 0, 5, 256);
  ctx.fillRect(256, 0, 5, 256);

  // French red/white reflective delineator plate
  ctx.fillStyle = '#eeeeea';
  ctx.fillRect(110, 42, 36, 22);
  ctx.fillStyle = '#d62828';
  ctx.fillRect(128, 42, 18, 22);

  return finalizeTexture(c, 1, 1, true);
}

/**
 * Iconic Parisian Périphérique tunnel interior wall (tiled upper + exhaust soot + curb + orange refuge markers).
 */
export function createTunnelWallTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);

  // Warm 1989 Paris Périphérique sodium-lit ceramic tile base (golden-amber top -> deep orange-red lower wall)
  const wallWash = ctx.createLinearGradient(0, 0, 0, 380);
  wallWash.addColorStop(0.0, '#ffbf47');   // Bright golden-yellow sodium cove spill near ceiling
  wallWash.addColorStop(0.24, '#e07a24');  // Saturated warm sodium orange
  wallWash.addColorStop(0.62, '#a83c18');  // Rich burnt orange-red mid-wall bounce
  wallWash.addColorStop(1.0, '#5c1d10');   // Deep warm reddish shadow near barrier
  ctx.fillStyle = wallWash;
  ctx.fillRect(0, 0, 512, 380);

  // Ceramic tunnel tile grid (classic 1970s/80s Paris Périphérique rectangular tiles)
  ctx.strokeStyle = 'rgba(42, 14, 6, 0.42)';
  ctx.lineWidth = 2;
  for (let y = 0; y < 376; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }
  for (let x = 0; x < 512; x += 44) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 376);
    ctx.stroke();
  }

  // Subtle exhaust soot streaks (warm dark brown, never cold grey)
  const soot = ctx.createLinearGradient(0, 130, 0, 380);
  soot.addColorStop(0, 'rgba(35, 10, 4, 0.05)');
  soot.addColorStop(0.6, 'rgba(30, 9, 4, 0.36)');
  soot.addColorStop(1, 'rgba(22, 7, 4, 0.58)');
  ctx.fillStyle = soot;
  ctx.fillRect(0, 130, 512, 250);

  // Overhead sodium light cone scallops along top of wall (matches ceiling fixture spacing)
  for (const lx of [128, 384]) {
    const cone = ctx.createRadialGradient(lx, 12, 10, lx, 60, 155);
    cone.addColorStop(0, 'rgba(255, 232, 120, 0.65)');
    cone.addColorStop(0.45, 'rgba(255, 136, 24, 0.28)');
    cone.addColorStop(1, 'rgba(255, 60, 10, 0)');
    ctx.fillStyle = cone;
    ctx.fillRect(0, 0, 512, 240);
  }

  // Concrete Jersey wall base bathed in warm red-orange reflection
  ctx.fillStyle = '#472116';
  ctx.fillRect(0, 376, 512, 136);
  ctx.fillStyle = '#240f0a';
  ctx.fillRect(0, 372, 512, 9);

  // Glowing red-orange safety wall beacon + amber/red roadside reflectors
  const redGlow = ctx.createRadialGradient(242, 232, 4, 242, 232, 46);
  redGlow.addColorStop(0, 'rgba(255, 65, 25, 0.95)');
  redGlow.addColorStop(0.45, 'rgba(255, 35, 10, 0.42)');
  redGlow.addColorStop(1, 'rgba(255, 20, 0, 0)');
  ctx.fillStyle = redGlow;
  ctx.fillRect(190, 180, 104, 104);
  ctx.fillStyle = '#ff4018';
  ctx.fillRect(228, 224, 28, 16);
  ctx.fillStyle = '#ffd296';
  ctx.fillRect(234, 228, 16, 8);

  // Bright yellow-amber / red-orange wall reflectors along the lower rail
  for (const rx of [64, 420]) {
    const refGlow = ctx.createRadialGradient(rx + 9, 348, 2, rx + 9, 348, 28);
    refGlow.addColorStop(0, 'rgba(255, 200, 45, 0.9)');
    refGlow.addColorStop(0.5, 'rgba(255, 90, 15, 0.35)');
    refGlow.addColorStop(1, 'rgba(255, 50, 0, 0)');
    ctx.fillStyle = refGlow;
    ctx.fillRect(rx - 20, 320, 58, 56);
    ctx.fillStyle = '#ffbe26';
    ctx.fillRect(rx, 342, 18, 12);
  }

  return finalizeTexture(c, 1, 1, true);
}

/**
 * Dark soot-stained poured-concrete tunnel ceiling texture (real 3D sodium fixtures are mounted below it).
 */
export function createTunnelCeilingTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  const rand = seededRand(8919);

  // Dark diesel-soot concrete base (stays realistically dark between ceiling lamps!)
  ctx.fillStyle = '#181615';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle poured-concrete board-formwork variation & exhaust grime streaks
  for (let i = 0; i < 600; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const w = 12 + rand() * 48;
    const h = 3 + rand() * 14;
    const v = 16 + Math.floor(rand() * 20);
    ctx.fillStyle = `rgba(${v + 4}, ${v + 1}, ${v}, 0.25)`;
    ctx.fillRect(x, y, w, h);
  }

  // Dark longitudinal cable trays & expansion joints
  ctx.fillStyle = 'rgba(8, 7, 7, 0.65)';
  for (let y = 0; y < 512; y += 64) {
    ctx.fillRect(0, y, 512, 5);
  }
  ctx.fillRect(248, 0, 16, 512);

  // Very subtle warm sodium cove bounce only along the extreme outer edges
  const leftSpill = ctx.createLinearGradient(0, 0, 120, 0);
  leftSpill.addColorStop(0, 'rgba(255, 130, 28, 0.22)');
  leftSpill.addColorStop(1, 'rgba(255, 130, 28, 0)');
  ctx.fillStyle = leftSpill;
  ctx.fillRect(0, 0, 120, 512);

  const rightSpill = ctx.createLinearGradient(512, 0, 392, 0);
  rightSpill.addColorStop(0, 'rgba(255, 130, 28, 0.22)');
  rightSpill.addColorStop(1, 'rgba(255, 130, 28, 0)');
  ctx.fillStyle = rightSpill;
  ctx.fillRect(392, 0, 120, 512);

  return finalizeTexture(c, 1, 1, true);
}

export interface FacadeMaterialMaps {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

/**
 * High-detail Parisian building facade PBR maps (albedo + roughness + bump).
 * Glass windows are smooth/reflective while Parisian limestone & concrete stay matte with recessed relief!
 */
export function createFacadeMaps(style: BuildingStyle): FacadeMaterialMaps {
  const W = 1024;
  const H = 1024;
  const [c, ctx] = makeCanvas(W, H);
  const [rc, rctx] = makeCanvas(W, H);
  const [bc, bctx] = makeCanvas(W, H);
  const rand = seededRand(style.length * 997 + 17);

  // Default matte roughness + flat bump
  rctx.fillStyle = '#e0e0e0';
  rctx.fillRect(0, 0, W, H);
  bctx.fillStyle = '#909090';
  bctx.fillRect(0, 0, W, H);

  if (style === 'haussmann') {
    // Classic Parisian Pierre de Taille cream limestone
    ctx.fillStyle = '#dcd0ba';
    ctx.fillRect(0, 0, W, H);

    // Dressed stone ashlar courses (horizontal + staggered vertical joints)
    for (let y = 0; y < H; y += 32) {
      const shade = (rand() - 0.5) * 14;
      ctx.fillStyle = `rgb(${218 + shade}, ${206 + shade}, ${184 + shade})`;
      ctx.fillRect(0, y, W, 31);
      ctx.fillStyle = 'rgba(95, 84, 68, 0.28)';
      ctx.fillRect(0, y + 31, W, 2);
      bctx.fillStyle = '#606060';
      bctx.fillRect(0, y + 31, W, 2);

      const offset = (y / 32) % 2 === 0 ? 0 : 48;
      for (let x = offset; x < W; x += 96) {
        ctx.fillStyle = 'rgba(95, 84, 68, 0.16)';
        ctx.fillRect(x, y, 2, 32);
      }
    }

    // 4 stories x 4 tall French windows with deep reveals, mullions, curtains & wrought iron balconies
    const rows = 4;
    const cols = 4;
    const rowH = H / rows;
    const colW = W / cols;

    for (let r = 0; r < rows; r++) {
      const ry = r * rowH;

      // Sculpted limestone cornice + drop shadow
      ctx.fillStyle = '#e8dfd0';
      ctx.fillRect(0, ry, W, 16);
      ctx.fillStyle = '#b9ab94';
      ctx.fillRect(0, ry + 16, W, 8);
      ctx.fillStyle = 'rgba(42, 35, 26, 0.34)';
      ctx.fillRect(0, ry + 24, W, 10);

      bctx.fillStyle = '#ffffff';
      bctx.fillRect(0, ry, W, 20);
      bctx.fillStyle = '#404040';
      bctx.fillRect(0, ry + 22, W, 10);

      for (let col = 0; col < cols; col++) {
        const wx = col * colW + 52;
        const wy = ry + 48;
        const ww = colW - 104;
        const wh = rowH - 68;

        // Deep stone window reveal shadow
        ctx.fillStyle = '#7c7160';
        ctx.fillRect(wx - 8, wy - 8, ww + 16, wh + 14);
        bctx.fillStyle = '#282828';
        bctx.fillRect(wx, wy, ww, wh);

        // Glass interior gradient (sky reflection + occasional warm curtain/lamp)
        const warmRoom = rand() < 0.28;
        const gGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        if (warmRoom) {
          gGrad.addColorStop(0, '#5a5a58');
          gGrad.addColorStop(0.5, '#9d8258');
          gGrad.addColorStop(1, '#4a3d2d');
        } else {
          gGrad.addColorStop(0, '#445a73');
          gGrad.addColorStop(0.45, '#263445');
          gGrad.addColorStop(1, '#1a232e');
        }
        ctx.fillStyle = gGrad;
        ctx.fillRect(wx, wy, ww, wh);

        // Smooth glossy window glass on roughness map!
        rctx.fillStyle = '#1c1c1c';
        rctx.fillRect(wx, wy, ww, wh);

        // Classic Parisian painted grey-blue shutters flanking the window
        ctx.fillStyle = '#737d87';
        ctx.fillRect(wx - 22, wy, 18, wh);
        ctx.fillRect(wx + ww + 4, wy, 18, wh);
        ctx.fillStyle = 'rgba(20,25,30,0.28)';
        for (let sy = wy + 6; sy < wy + wh - 4; sy += 9) {
          ctx.fillRect(wx - 20, sy, 14, 3);
          ctx.fillRect(wx + ww + 6, sy, 14, 3);
        }

        // Cream French casement wood mullions
        ctx.strokeStyle = '#ece6d8';
        ctx.lineWidth = 6;
        ctx.strokeRect(wx + 3, wy + 3, ww - 6, wh - 6);
        ctx.beginPath();
        ctx.moveTo(wx + ww / 2, wy);
        ctx.lineTo(wx + ww / 2, wy + wh);
        ctx.moveTo(wx, wy + wh * 0.34);
        ctx.lineTo(wx + ww, wy + wh * 0.34);
        ctx.moveTo(wx, wy + wh * 0.68);
        ctx.lineTo(wx + ww, wy + wh * 0.68);
        ctx.stroke();

        // Ornate black wrought-iron balconette railing
        ctx.fillStyle = '#1b1f24';
        ctx.fillRect(wx - 16, wy + wh - 52, ww + 32, 7);
        ctx.fillRect(wx - 16, wy + wh - 8, ww + 32, 8);
        for (let bx = wx - 12; bx <= wx + ww + 12; bx += 14) {
          ctx.fillRect(bx, wy + wh - 52, 4, 48);
        }
        bctx.fillStyle = '#d8d8d8';
        bctx.fillRect(wx - 16, wy + wh - 52, ww + 32, 8);
      }
    }
  } else if (style === 'paris70s') {
    // Classic 1970s/80s Paris outer-ring concrete apartment slabs (Boulogne / 15e / Porte de St-Cloud)
    ctx.fillStyle = '#c4c0b6';
    ctx.fillRect(0, 0, W, H);

    // Subtle concrete weathering noise
    for (let i = 0; i < 6000; i++) {
      const x = rand() * W;
      const y = rand() * H;
      const v = 160 + rand() * 55;
      ctx.fillStyle = `rgba(${v},${v - 2},${v - 6},0.16)`;
      ctx.fillRect(x, y, 4, 4);
    }

    const rows = 5;
    const rowH = H / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rowH;

      // Deep balcony shadow alcove
      ctx.fillStyle = '#29303a';
      ctx.fillRect(0, y + 12, W, rowH * 0.56);
      bctx.fillStyle = '#202020';
      bctx.fillRect(0, y + 12, W, rowH * 0.56);

      // Glazed apartment sliding windows inside loggia
      for (let x = 24; x < W - 24; x += 124) {
        const lit = rand() < 0.22;
        const gGrad = ctx.createLinearGradient(x, y + 18, x, y + rowH * 0.64);
        gGrad.addColorStop(0, lit ? '#8e7d5f' : '#3a4e64');
        gGrad.addColorStop(1, lit ? '#473e30' : '#1b2430');
        ctx.fillStyle = gGrad;
        ctx.fillRect(x, y + 18, 108, rowH * 0.48);

        rctx.fillStyle = '#222222';
        rctx.fillRect(x, y + 18, 108, rowH * 0.48);

        // Aluminum window divider
        ctx.fillStyle = '#8b9199';
        ctx.fillRect(x + 52, y + 18, 5, rowH * 0.48);
      }

      // Vertical concrete party walls separating balconies
      ctx.fillStyle = '#b4b0a5';
      for (let x = 0; x < W; x += 256) {
        ctx.fillRect(x, y, 22, rowH);
        bctx.fillStyle = '#e0e0e0';
        bctx.fillRect(x, y, 22, rowH);
      }

      // Horizontal projecting concrete balcony fascia + dark drip shadow
      ctx.fillStyle = '#d8d5cb';
      ctx.fillRect(0, y + rowH * 0.62, W, rowH * 0.32);
      ctx.fillStyle = '#6c7075';
      ctx.fillRect(0, y + rowH * 0.62, W, 6);
      ctx.fillStyle = 'rgba(22,24,28,0.42)';
      ctx.fillRect(0, y + rowH * 0.94, W, 12);

      bctx.fillStyle = '#ffffff';
      bctx.fillRect(0, y + rowH * 0.62, W, rowH * 0.3);
    }
  } else if (style === 'modern') {
    // Sleek 1980s Parisian office glass curtain wall (Palais des Congrès / Boulogne / Balard)
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#5a7896');
    g.addColorStop(0.4, '#36506b');
    g.addColorStop(1, '#25384b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // Smooth reflective glass
    rctx.fillStyle = '#202020';
    rctx.fillRect(0, 0, W, H);

    const rows = 8;
    const rowH = H / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rowH;
      // Interior office ceiling blinds / warm fluorescent strips on some floors
      for (let col = 0; col < 16; col++) {
        const x = col * 64;
        if (rand() < 0.35) {
          ctx.fillStyle = 'rgba(255, 228, 178, 0.24)';
          ctx.fillRect(x + 6, y + 26, 52, rowH - 42);
        } else if (rand() < 0.3) {
          ctx.fillStyle = 'rgba(18, 28, 40, 0.35)';
          ctx.fillRect(x + 6, y + 26, 52, rowH - 42);
        }
      }

      // Dark anodized spandrel panel between floors
      ctx.fillStyle = '#1c2632';
      ctx.fillRect(0, y, W, 24);
      rctx.fillStyle = '#909090';
      rctx.fillRect(0, y, W, 24);
      bctx.fillStyle = '#d8d8d8';
      bctx.fillRect(0, y, W, 24);

      // Brushed aluminum horizontal mullion
      ctx.fillStyle = '#7c8b99';
      ctx.fillRect(0, y + 24, W, 5);
    }

    // Vertical aluminum mullions
    for (let x = 0; x < W; x += 64) {
      ctx.fillStyle = '#222e3c';
      ctx.fillRect(x, 0, 7, H);
      ctx.fillStyle = '#758594';
      ctx.fillRect(x + 7, 0, 3, H);
      rctx.fillStyle = '#707070';
      rctx.fillRect(x, 0, 10, H);
      bctx.fillStyle = '#e0e0e0';
      bctx.fillRect(x, 0, 10, H);
    }
  } else if (style === 'stadium') {
    ctx.fillStyle = '#aba89e';
    ctx.fillRect(0, 0, W, H);
    for (let x = 0; x < W; x += 64) {
      ctx.fillStyle = '#d4d1c7';
      ctx.fillRect(x, 0, 24, H);
      ctx.fillStyle = '#5c5b56';
      ctx.fillRect(x + 24, 0, 22, H);
      bctx.fillStyle = '#ffffff';
      bctx.fillRect(x, 0, 24, H);
      bctx.fillStyle = '#303030';
      bctx.fillRect(x + 24, 0, 22, H);
    }
  } else {
    // Low Parisian stone & dark commercial frontage
    ctx.fillStyle = '#b4aa9a';
    ctx.fillRect(0, 0, W, H);
    for (let x = 32; x < W - 32; x += 180) {
      ctx.fillStyle = '#26303c';
      ctx.fillRect(x, 220, 130, 540);
      rctx.fillStyle = '#222222';
      rctx.fillRect(x, 220, 130, 540);
      ctx.strokeStyle = '#d8d1c4';
      ctx.lineWidth = 8;
      ctx.strokeRect(x, 220, 130, 540);
    }
  }

  const mapTex = finalizeTexture(c, 1, 1, true);

  // Swap in genuine photorealistic Parisian architectural facade photography!
  const photoUrls: Partial<Record<BuildingStyle, string>> = {
    haussmann: './textures/facade-haussmann.jpg',
    paris70s: './textures/facade-paris70s.jpg',
    modern: './textures/facade-modern.jpg',
  };
  const photoUrl = photoUrls[style];
  if (photoUrl) {
    const img = new Image();
    img.src = photoUrl;
    img.onload = () => {
      ctx.drawImage(img, 0, 0, W, H);
      mapTex.needsUpdate = true;
    };
  }

  return {
    map: mapTex,
    roughnessMap: finalizeTexture(rc, 1, 1, false),
    bumpMap: finalizeTexture(bc, 1, 1, false),
  };
}

/**
 * Parisian slate mansard roof texture with standing zinc seams & attic dormer windows!
 */
export function createMansardRoofTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#3c4552';
  ctx.fillRect(0, 0, 512, 512);

  // Standing-seam Parisian zinc roof ribs
  for (let x = 0; x < 512; x += 32) {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(x, 0, 3, 512);
    ctx.fillStyle = 'rgba(10,14,20,0.28)';
    ctx.fillRect(x + 3, 0, 3, 512);
  }

  // Occasional attic dormer window (œil-de-bœuf / lucarne)
  for (const dx of [96, 352]) {
    ctx.fillStyle = '#626c7a';
    ctx.fillRect(dx - 34, 175, 68, 120);
    ctx.fillStyle = '#1e2835';
    ctx.fillRect(dx - 24, 190, 48, 92);
    ctx.strokeStyle = '#d5d0c5';
    ctx.lineWidth = 4;
    ctx.strokeRect(dx - 24, 190, 48, 92);
  }

  return finalizeTexture(c, 1, 1, true);
}

/**
 * High-res 1989 French car rear fascia texture:
 * multi-chamber taillights (red brake + amber indicator + reverse), black 75 Paris license plate, trim strip!
 */
export function createCarRearTexture(bodyHex: number, plateSeed: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  const color = new THREE.Color(bodyHex);
  ctx.fillStyle = `#${color.getHexString()}`;
  ctx.fillRect(0, 0, 512, 256);

  // Subtle horizontal tailgate crease & shading
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(255,255,255,0.16)');
  grad.addColorStop(0.65, 'rgba(0,0,0,0.06)');
  grad.addColorStop(1, 'rgba(0,0,0,0.38)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  // Dark horizontal 1980s French trim panel between taillights
  ctx.fillStyle = '#1d2026';
  ctx.fillRect(26, 62, 460, 74);

  // Left & right detailed multi-lens taillight housings
  for (const x of [30, 368]) {
    ctx.fillStyle = '#111317';
    ctx.fillRect(x - 4, 58, 122, 82);
    // Bright red brake/tail lens
    ctx.fillStyle = '#ff2418';
    ctx.fillRect(x, 62, 72, 74);
    // Amber turn signal
    ctx.fillStyle = '#ff9800';
    ctx.fillRect(x + 74, 62, 38, 36);
    // White reverse light
    ctx.fillStyle = '#e8eaee';
    ctx.fillRect(x + 74, 100, 38, 36);
    // Horizontal lens ribs
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    for (let ly = 72; ly < 134; ly += 14) {
      ctx.fillRect(x, ly, 112, 2);
    }
  }

  // Authentic 1989 French BLACK license plate with silver lettering (Departement 75 = Paris!)
  ctx.fillStyle = '#101215';
  ctx.fillRect(178, 76, 156, 46);
  ctx.strokeStyle = '#aeb4bd';
  ctx.lineWidth = 3;
  ctx.strokeRect(180, 78, 152, 42);

  const digits = 1000 + ((plateSeed * 1733) % 8999);
  const letters = 'ABCDEFGHJKLMNPQRSTVWXYZ';
  const l1 = letters[plateSeed % letters.length];
  const l2 = letters[(plateSeed * 7 + 3) % letters.length];
  ctx.fillStyle = '#e5e8ec';
  ctx.font = 'bold 24px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${digits} ${l1}${l2} 75`, 256, 100);

  // Chunky matte black 1980s plastic rear bumper
  ctx.fillStyle = '#1b1d22';
  ctx.fillRect(0, 162, 512, 94);
  ctx.fillStyle = '#2d3138';
  ctx.fillRect(0, 162, 512, 10);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * 1989 French car front fascia: black slatted grille + iconic selective YELLOW headlights!
 */
export function createCarFrontTexture(bodyHex: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  const color = new THREE.Color(bodyHex);
  ctx.fillStyle = `#${color.getHexString()}`;
  ctx.fillRect(0, 0, 512, 256);

  // Black 1980s radiator grille slats
  ctx.fillStyle = '#14161a';
  ctx.fillRect(146, 62, 220, 72);
  ctx.fillStyle = '#2e333c';
  for (let y = 72; y < 130; y += 12) {
    ctx.fillRect(150, y, 212, 4);
  }

  // Subtle chrome center badge
  ctx.fillStyle = '#d0d5dc';
  ctx.fillRect(246, 86, 20, 22);

  // Iconic 1989 French selective-yellow headlights
  for (const x of [34, 372]) {
    ctx.fillStyle = '#16181c';
    ctx.fillRect(x - 4, 58, 114, 78);
    const hlGrad = ctx.createRadialGradient(x + 53, 97, 8, x + 53, 97, 60);
    hlGrad.addColorStop(0, '#fff7bd');
    hlGrad.addColorStop(0.55, '#ffd84d');
    hlGrad.addColorStop(1, '#c99616');
    ctx.fillStyle = hlGrad;
    ctx.fillRect(x, 62, 106, 70);
  }

  // Front black bumper + license plate
  ctx.fillStyle = '#1b1d22';
  ctx.fillRect(0, 158, 512, 98);
  ctx.fillStyle = '#101215';
  ctx.fillRect(190, 180, 132, 34);
  ctx.strokeStyle = '#aeb4bd';
  ctx.lineWidth = 2;
  ctx.strokeRect(192, 182, 128, 30);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Rear doors of a French box truck with red/white diagonal safety chevrons & speed discs (80 / 90).
 */
export function createTruckRearTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#d8dad6';
  ctx.fillRect(0, 0, 512, 512);

  // Center vertical door split + vertical locking bars
  ctx.fillStyle = '#60656d';
  ctx.fillRect(253, 18, 6, 420);
  ctx.fillStyle = '#8b929c';
  ctx.fillRect(216, 18, 8, 420);
  ctx.fillRect(288, 18, 8, 420);

  // Road grime gradient toward bottom
  const grime = ctx.createLinearGradient(0, 260, 0, 460);
  grime.addColorStop(0, 'rgba(30,28,25,0)');
  grime.addColorStop(1, 'rgba(30,28,25,0.42)');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 260, 512, 200);

  // Classic French truck speed discs "80" & "90"
  for (const [cx, txt] of [
    [95, '80'],
    [168, '90'],
  ] as const) {
    ctx.beginPath();
    ctx.arc(cx, 355, 28, 0, Math.PI * 2);
    ctx.fillStyle = '#f2f2ee';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#1c1e22';
    ctx.stroke();
    ctx.fillStyle = '#1c1e22';
    ctx.font = '900 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, cx, 357);
  }

  // Red/white reflective safety chevron bar
  ctx.fillStyle = '#e8e8e6';
  ctx.fillRect(24, 412, 464, 34);
  ctx.fillStyle = '#d62828';
  for (let x = 24; x < 488; x += 56) {
    ctx.beginPath();
    ctx.moveTo(x, 412);
    ctx.lineTo(x + 28, 412);
    ctx.lineTo(x + 12, 446);
    ctx.lineTo(x - 16, 446);
    ctx.closePath();
    ctx.fill();
  }

  // Lower steel underrun bumper + bright red taillights
  ctx.fillStyle = '#202227';
  ctx.fillRect(0, 446, 512, 66);
  ctx.fillStyle = '#ff2218';
  ctx.fillRect(28, 462, 68, 28);
  ctx.fillRect(416, 462, 68, 28);
  ctx.fillStyle = '#ff9800';
  ctx.fillRect(98, 462, 28, 28);
  ctx.fillRect(386, 462, 28, 28);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Soft radial contact shadow texture placed beneath vehicles to ground them on the asphalt.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 256);
  const grad = ctx.createRadialGradient(64, 128, 12, 64, 128, 64);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.78)');
  grad.addColorStop(0.65, 'rgba(0, 0, 0, 0.45)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.scale(1, 2);
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(c);
  return tex;
}

/**
 * Paint-selective photorealistic 1989 French car rear texture:
 * Loads the real silver-grey photographic rear fascia (/textures/car-hatch-rear.jpg or car-sedan-rear.jpg)
 * and tints ONLY the metallic silver body-paint pixels to match `bodyHex`, preserving vibrant
 * red/amber taillights, black French 75 license plate, chrome trim, and matte black bumper!
 */
export function createPhotoCarRearTexture(
  photoUrl: string,
  bodyHex: number
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 288);
  // Instant fallback while photo loads
  const col = new THREE.Color(bodyHex);
  ctx.fillStyle = `#${col.getHexString()}`;
  ctx.fillRect(0, 0, 512, 288);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;

  const img = new Image();
  img.src = photoUrl;
  img.onload = () => {
    ctx.drawImage(img, 0, 0, 512, 288);
    const imgData = ctx.getImageData(0, 0, 512, 288);
    const d = imgData.data;

    // Target paint multiplier normalized against neutral silver (~0.78 luminance)
    const tr = Math.min(1.25, col.r / 0.78);
    const tg = Math.min(1.25, col.g / 0.78);
    const tb = Math.min(1.25, col.b / 0.78);

    for (let y = 0; y < 288; y++) {
      // Bottom 30% is the matte dark bumper; leave untouched!
      if (y > 202) continue;
      for (let x = 0; x < 512; x++) {
        // Leave center recessed black license plate box untouched!
        if (x > 158 && x < 354 && y > 118 && y < 194) continue;
        const i = (y * 512 + x) * 4;
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];

        // Detect neutral silver-grey metallic paint (low saturation & bright enough to not be black trim/plate)
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC - minC;
        const lum = 0.3 * r + 0.59 * g + 0.11 * b;

        if (sat < 26 && lum > 118) {
          // Smooth blend weight so panel seam edges tint cleanly with zero harsh halo
          const w = Math.min(1, (lum - 118) / 38) * Math.min(1, (26 - sat) / 14);
          d[i] = Math.min(255, r * (1 - w) + r * tr * w);
          d[i + 1] = Math.min(255, g * (1 - w) + g * tg * w);
          d[i + 2] = Math.min(255, b * (1 - w) + b * tb * w);
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    tex.needsUpdate = true;
  };

  return tex;
}

/**
 * Realistic side-body overlay texture (door seam lines, 1980s flush black door handles,
 * protective matte black rubbing strip, and dark wheel arch shadows).
 */
export function createCarSideDetailTexture(bodyHex: number, isSedan: boolean): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 128);
  const col = new THREE.Color(bodyHex);

  // Subtle vertical metallic body reflection gradient (bright upper shoulder, darker lower rocker!)
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  const lighter = col.clone().lerp(new THREE.Color(0xffffff), 0.18);
  const darker = col.clone().multiplyScalar(0.55);
  grad.addColorStop(0, `#${lighter.getHexString()}`);
  grad.addColorStop(0.32, `#${col.getHexString()}`);
  grad.addColorStop(0.58, `#${col.clone().multiplyScalar(0.84).getHexString()}`);
  grad.addColorStop(1, `#${darker.getHexString()}`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 128);

  // Subtle shoulder character crease line
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(0, 14, 512, 3);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(0, 17, 512, 3);

  // Classic 1980s French matte black protective side rubbing molding
  ctx.fillStyle = '#1b1d22';
  ctx.fillRect(36, 72, 440, 15);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(36, 72, 440, 2);

  // Crisp vertical door panel seams
  ctx.strokeStyle = 'rgba(10, 12, 15, 0.55)';
  ctx.lineWidth = 2.5;
  const seams = isSedan ? [148, 258, 366] : [156, 296, 390];
  for (const sx of seams) {
    ctx.beginPath();
    ctx.moveTo(sx, 2);
    ctx.lineTo(sx, 118);
    ctx.stroke();
  }

  // Black 1980s recessed door handles
  ctx.fillStyle = '#14161a';
  ctx.fillRect(seams[1] - 32, 26, 22, 9);
  if (isSedan) {
    ctx.fillRect(seams[0] + 12, 26, 22, 9);
  }

  // Small amber front fender side repeater indicator
  ctx.fillStyle = '#e88b18';
  ctx.fillRect(422, 36, 12, 7);

  // Dark lower sill / rocker strip
  ctx.fillStyle = '#15171b';
  ctx.fillRect(0, 114, 512, 14);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Corrugated aluminum cargo box side texture for French commercial trucks.
 */
export function createTruckSideTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = '#dfe1dd';
  ctx.fillRect(0, 0, 512, 256);

  // Subtle vertical riveted aluminum panel seams
  for (let x = 0; x < 512; x += 64) {
    ctx.fillStyle = 'rgba(30,32,36,0.18)';
    ctx.fillRect(x, 0, 2, 256);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(x + 2, 0, 2, 256);
  }

  // Subtle vintage French logistics blue stripe along side
  ctx.fillStyle = '#254a78';
  ctx.fillRect(0, 134, 512, 26);
  ctx.fillStyle = '#c83428';
  ctx.fillRect(0, 162, 512, 7);

  // Lower Parisian road splash grime
  const grime = ctx.createLinearGradient(0, 180, 0, 256);
  grime.addColorStop(0, 'rgba(30,28,24,0)');
  grime.addColorStop(1, 'rgba(30,28,24,0.36)');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 180, 512, 76);

  // Extruded aluminum top & bottom box frame rail
  ctx.fillStyle = '#9aa0a8';
  ctx.fillRect(0, 0, 512, 12);
  ctx.fillRect(0, 242, 512, 14);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Soft radial additive glow texture for realistic red brake/tail lights & French yellow headlights.
 */
export function createLightGlowTexture(innerHex: string, midRgba: string): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(64, 64);
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, innerHex);
  grad.addColorStop(0.32, midRgba);
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Authentic French Boulevard Périphérique overhead gantry sign texture.
 */
export function createGantrySignTexture(porteName: string): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 256);

  ctx.fillStyle = '#0d6839';
  ctx.fillRect(0, 0, 1024, 256);

  ctx.strokeStyle = '#f2f4f0';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 1004, 236);

  ctx.fillStyle = '#f5f6f2';
  ctx.font = 'bold 42px -apple-system, Helvetica, Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('PÉRIPHÉRIQUE NORD', 46, 82);

  ctx.font = 'bold 34px -apple-system, Helvetica, Arial, sans-serif';
  ctx.fillStyle = '#e5ede7';
  ctx.fillText('PORTE MAILLOT · A1', 46, 138);

  const drawArrow = (cx: number, cy: number) => {
    ctx.fillStyle = '#f5f6f2';
    ctx.fillRect(cx - 8, cy - 30, 16, 36);
    ctx.beginPath();
    ctx.moveTo(cx - 24, cy + 4);
    ctx.lineTo(cx + 24, cy + 4);
    ctx.lineTo(cx, cy + 32);
    ctx.closePath();
    ctx.fill();
  };
  drawArrow(160, 198);
  drawArrow(370, 198);
  drawArrow(540, 198);

  ctx.fillStyle = '#f5f6f2';
  ctx.fillRect(625, 22, 6, 212);

  ctx.fillStyle = '#f5f5f2';
  ctx.fillRect(652, 32, 340, 126);

  ctx.fillStyle = '#14171c';
  ctx.font = 'bold 20px -apple-system, Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('SORTIE · PARIS', 822, 66);

  const upper = porteName.toUpperCase();
  const fontSize = upper.length > 20 ? 24 : upper.length > 14 ? 28 : 34;
  ctx.font = `900 ${fontSize}px -apple-system, Helvetica, Arial, sans-serif`;
  ctx.fillText(upper, 822, 118, 320);

  drawArrow(870, 198);

  ctx.beginPath();
  ctx.arc(715, 200, 32, 0, Math.PI * 2);
  ctx.fillStyle = '#f5f5f2';
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#d62828';
  ctx.stroke();
  ctx.fillStyle = '#14171c';
  ctx.font = '900 28px -apple-system, Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('80', 715, 210);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
