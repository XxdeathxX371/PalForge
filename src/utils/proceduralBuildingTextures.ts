/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { BlueprintItemCategory } from '../types/blueprint';
import {
  classifyBuildingSubCategory,
  getBuildingCatalogEntry,
  type BuildingCatalogEntry,
  type BuildingSubCategory,
} from './buildingCatalog';
import { createGhostFresnelMaterial } from './plannerAssetRegistry';

export type BuildingTextureKey =
  | 'wood_dark'
  | 'wood'
  | 'wood_crate'
  | 'stone'
  | 'metal'
  | 'slate_metal'
  | 'ancient'
  | 'glass'
  | 'thatch'
  | 'soil'
  | 'fabric'
  | 'velvet_crimson'
  | 'gold_trim'
  | 'porcelain'
  | 'circuit_pad'
  | 'molten_core'
  | 'palbox';

export type BuildingPartKind =
  | 'foundation'
  | 'foundation_tri'
  | 'wall'
  | 'window_wall'
  | 'door_wall'
  | 'triangle_wall'
  | 'fence'
  | 'roof_flat'
  | 'roof_slanted'
  | 'roof_pyramid'
  | 'stair'
  | 'pillar'
  | 'storage'
  | 'refrigerator'
  | 'shelf'
  | 'display_case'
  | 'palbox'
  | 'farm'
  | 'workstation'
  | 'bed'
  | 'pal_bed'
  | 'pal_pod'
  | 'generator'
  | 'quarry_pit'
  | 'logging_site'
  | 'hot_spring'
  | 'furnace'
  | 'stove'
  | 'assembly_line'
  | 'radar_dish'
  | 'statue'
  | 'table'
  | 'campfire'
  | 'egg_incubator'
  | 'feed_box'
  | 'turret'
  | 'lamp'
  | 'decor';

export interface BuildingVisualProfile {
  texKey: BuildingTextureKey;
  partKind: BuildingPartKind;
  subCategory: BuildingSubCategory;
  displayName: string;
}

// ---------------------------------------------------------------------------
// Friendly Palworld Material Display Names (covers all buildings.json recipes)
// ---------------------------------------------------------------------------
const MATERIAL_DISPLAY_NAMES: Record<string, string> = {
  aicore: 'Ancient Civilization Core',
  ancientparts2: 'Ancient Civilization Parts',
  berries: 'Red Berries',
  berryseeds: 'Berry Seeds',
  bio_battery: 'Bio Battery',
  bio_coolant: 'Bio Coolant',
  carbonfiber: 'Carbon Fiber',
  carrotseeds: 'Carrot Seeds',
  cement: 'Cement',
  charcoal: 'Charcoal',
  cloth: 'Cloth',
  cloth2: 'High Quality Cloth',
  coal: 'Coal',
  computer: 'Circuit Board',
  copperingot: 'Ingot',
  corrosive_solvent: 'Corrosive Solvent',
  egg: 'Egg',
  electricorgan: 'Electric Organ',
  fiber: 'Fiber',
  fireorgan: 'Flame Organ',
  highgrade_processed_wood: 'High Grade Wooden Board',
  iceorgan: 'Ice Organ',
  ironingot: 'Pal Metal Ingot',
  leather: 'Leather',
  lettuceseeds: 'Lettuce Seeds',
  machineparts: 'Nail',
  machineparts2: 'Machine Parts',
  manganeseingot: 'Manganese Ingot',
  manganeseore: 'Manganese Ore',
  onionseeds: 'Onion Seeds',
  palcrystal_ex: 'Hexolite',
  palfluid: 'Pal Fluids',
  paloil: 'High Quality Pal Oil',
  pal_crystal_s: 'Paldium Fragment',
  plastic: 'Plasteel',
  poisonmushroom: 'Mushroom',
  polymer: 'Polymer',
  poppy: 'Beautiful Flower',
  potatoseeds: 'Potato Seeds',
  processed_wood: 'Wooden Board',
  quartz: 'Pure Quartz',
  rainbowcrystal: 'Rainbow Crystal',
  skyislandore: 'Chromite',
  skyislandingot: 'Skyisland Ingot',
  stainlesssteel: 'Stainless Steel',
  stealingot: 'Refined Ingot',
  stone: 'Stone',
  sulfur: 'Sulfur',
  thermal_core: 'Thermal Core',
  tomatoseeds: 'Tomato Seeds',
  venom: 'Venom Gland',
  wheatseeds: 'Wheat Seeds',
  wood: 'Wood',
  wood_fine: 'Fine Wood',
  wood_worldtree: 'World Tree Wood',
  wool: 'Wool',
  worldtreeholywater: 'World Tree Water',
  worldtreeingot: 'World Tree Ingot',
  yakushimaingot001: 'Coralum Ingot',
};

export function formatMaterialDisplayName(id: string): string {
  const mapped = MATERIAL_DISPLAY_NAMES[id.trim().toLowerCase()];
  if (mapped) return mapped;
  return formatBuildableDisplayName(id);
}

// ---------------------------------------------------------------------------
// Deterministic seeded PRNG so textures look crisp & identical every render
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

interface ProceduralPbrCanvases {
  albedo: HTMLCanvasElement;
  bump: HTMLCanvasElement;
  roughness: HTMLCanvasElement;
  emissiveMap?: HTMLCanvasElement;
  metalness: number;
  roughnessScalar: number;
  bumpScale: number;
  envMapIntensity?: number;
  transparent?: boolean;
  opacity?: number;
  emissive?: number;
  emissiveIntensity?: number;
}

function buildWoodPlankPbr(
  size: number,
  seed: number,
  baseColors: string[],
  seamColor: string,
  grainStrength: number,
  roughBase: number,
): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);

  const plankCount = 9;
  const plankH = size / plankCount;

  actx.fillStyle = seamColor;
  actx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#141414';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#f2f2f2';
  rctx.fillRect(0, 0, size, size);

  for (let p = 0; p < plankCount; p++) {
    const y0 = p * plankH;
    const baseHex = baseColors[Math.floor(rand() * baseColors.length)];
    const [br, bg, bb] = hexToRgb(baseHex);
    const toneShift = (rand() - 0.5) * 30;
    const r0 = clampByte(br + toneShift);
    const g0 = clampByte(bg + toneShift * 0.9);
    const b0 = clampByte(bb + toneShift * 0.78);

    const seamPad = Math.max(3, Math.round(size / 220));
    const py = y0 + seamPad;
    const ph = plankH - seamPad * 2;
    const grad = actx.createLinearGradient(0, py, 0, py + ph);
    grad.addColorStop(0, `rgb(${clampByte(r0 + 12)},${clampByte(g0 + 10)},${clampByte(b0 + 8)})`);
    grad.addColorStop(0.5, `rgb(${r0},${g0},${b0})`);
    grad.addColorStop(1, `rgb(${clampByte(r0 - 14)},${clampByte(g0 - 12)},${clampByte(b0 - 10)})`);
    actx.fillStyle = grad;
    actx.fillRect(0, py, size, ph);

    const bBase = clampByte(162 + (rand() - 0.5) * 32);
    bctx.fillStyle = `rgb(${bBase},${bBase},${bBase})`;
    bctx.fillRect(0, py, size, ph);

    const rBase = clampByte(roughBase + (rand() - 0.5) * 28);
    rctx.fillStyle = `rgb(${rBase},${rBase},${rBase})`;
    rctx.fillRect(0, py, size, ph);

    for (let s = 0; s < 26; s++) {
      const sy = py + rand() * ph;
      const freq = 0.012 + rand() * 0.02;
      const amp = 1.2 + rand() * 3.8;
      const phase = rand() * Math.PI * 2;
      const dark = rand() < 0.65;
      const delta = (dark ? -1 : 1) * (8 + rand() * grainStrength);
      const lineW = 0.9 + rand() * 2.4;

      actx.strokeStyle = `rgba(${clampByte(r0 + delta)},${clampByte(g0 + delta * 0.9)},${clampByte(b0 + delta * 0.8)},${dark ? 0.55 : 0.3})`;
      actx.lineWidth = lineW;
      actx.beginPath();
      for (let x = 0; x <= size; x += 8) {
        const wy = Math.max(py + 1, Math.min(py + ph - 1, sy + Math.sin(x * freq + phase) * amp));
        if (x === 0) actx.moveTo(x, wy);
        else actx.lineTo(x, wy);
      }
      actx.stroke();

      const bd = dark ? -24 : 18;
      bctx.strokeStyle = `rgba(${clampByte(bBase + bd)},${clampByte(bBase + bd)},${clampByte(bBase + bd)},0.45)`;
      bctx.lineWidth = lineW * 0.9;
      bctx.beginPath();
      for (let x = 0; x <= size; x += 12) {
        const wy = Math.max(py + 1, Math.min(py + ph - 1, sy + Math.sin(x * freq + phase) * amp));
        if (x === 0) bctx.moveTo(x, wy);
        else bctx.lineTo(x, wy);
      }
      bctx.stroke();

      const rd = dark ? 22 : -18;
      rctx.strokeStyle = `rgba(${clampByte(rBase + rd)},${clampByte(rBase + rd)},${clampByte(rBase + rd)},0.4)`;
      rctx.lineWidth = lineW;
      rctx.beginPath();
      for (let x = 0; x <= size; x += 16) {
        const wy = Math.max(py + 1, Math.min(py + ph - 1, sy + Math.sin(x * freq + phase) * amp));
        if (x === 0) rctx.moveTo(x, wy);
        else rctx.lineTo(x, wy);
      }
      rctx.stroke();
    }

    // Subtle weathered plank edge highlight / wear
    for (let pt = 0; pt < 5; pt++) {
      const px = rand() * size;
      const ppy = py + rand() * ph;
      const rx = 22 + rand() * 54;
      const ry = 4 + rand() * 12;
      const grad = actx.createRadialGradient(px, ppy, 1, px, ppy, rx);
      const lift = rand() < 0.5 ? 24 : -22;
      grad.addColorStop(0, `rgba(${clampByte(r0 + lift)},${clampByte(g0 + lift * 0.85)},${clampByte(b0 + lift * 0.7)},0.22)`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      actx.save();
      actx.translate(px, ppy);
      actx.scale(1, ry / rx);
      actx.translate(-px, -ppy);
      actx.fillStyle = grad;
      actx.fillRect(px - rx, ppy - rx, rx * 2, rx * 2);
      actx.restore();
    }

    if (rand() < 0.45) {
      const kx = 28 + rand() * (size - 56);
      const ky = py + 10 + rand() * Math.max(4, ph - 20);
      const krx = 7 + rand() * 8;
      const kry = 3.5 + rand() * 4;
      for (let ring = 3; ring >= 1; ring--) {
        actx.fillStyle = `rgba(${clampByte(r0 - 24 - ring * 5)},${clampByte(g0 - 20 - ring * 4)},${clampByte(b0 - 16 - ring * 3)},0.55)`;
        actx.beginPath();
        actx.ellipse(kx, ky, (krx * ring) / 2.2, (kry * ring) / 2.2, 0, 0, Math.PI * 2);
        actx.fill();
      }
      bctx.fillStyle = 'rgba(40,40,40,0.6)';
      bctx.beginPath();
      bctx.ellipse(kx, ky, krx * 0.6, kry * 0.6, 0, 0, Math.PI * 2);
      bctx.fill();
    }

    const jointX = Math.floor((((p % 3) * 0.34 + 0.14 + rand() * 0.18) % 1) * size);
    actx.fillStyle = seamColor;
    actx.fillRect(jointX, y0, seamPad * 1.4, plankH);
    bctx.fillStyle = '#181818';
    bctx.fillRect(jointX, y0, seamPad * 1.4, plankH);

    actx.fillStyle = 'rgba(255,235,210,0.08)';
    actx.fillRect(0, py, size, 2);
    actx.fillStyle = 'rgba(0,0,0,0.28)';
    actx.fillRect(0, py + ph - 3, size, 3);

    const nailOffsets = [
      [jointX - 7, py + 8],
      [jointX - 7, py + ph - 8],
      [jointX + 9, py + 8],
      [jointX + 9, py + ph - 8],
    ];
    for (const [nx, ny] of nailOffsets) {
      actx.fillStyle = 'rgba(30,28,26,0.75)';
      actx.beginPath();
      actx.arc((nx + size) % size, ny, 1.8, 0, Math.PI * 2);
      actx.fill();
      bctx.fillStyle = '#505050';
      bctx.beginPath();
      bctx.arc((nx + size) % size, ny, 1.8, 0, Math.PI * 2);
      bctx.fill();
    }
  }

  return {
    albedo,
    bump,
    roughness: rough,
    metalness: 0.03,
    roughnessScalar: 0.92,
    bumpScale: 0.09,
  };
}

function buildStonePbr(size: number, seed: number): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);

  actx.fillStyle = '#40454d';
  actx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#242424';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#f2f2f2';
  rctx.fillRect(0, 0, size, size);

  const rows = 6;
  const cols = 4;
  const rowH = size / rows;
  const colW = size / cols;
  const gap = 4;

  for (let r = 0; r < rows; r++) {
    const offset = r % 2 === 1 ? colW * 0.5 : 0;
    for (let c = -1; c <= cols; c++) {
      const x = c * colW + offset + gap;
      const y = r * rowH + gap;
      const w = colW - gap * 2;
      const h = rowH - gap * 2;
      const v = 112 + (rand() - 0.5) * 32;
      const warm = (rand() - 0.5) * 14;
      const cr = clampByte(v + warm);
      const cg = clampByte(v + warm * 0.5);
      const cb = clampByte(v - warm * 0.35 + 4);

      actx.fillStyle = `rgb(${cr},${cg},${cb})`;
      actx.fillRect(x, y, w, h);

      const bv = clampByte(160 + (rand() - 0.5) * 40);
      bctx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bctx.fillRect(x, y, w, h);

      const rv = clampByte(198 + (rand() - 0.5) * 30);
      rctx.fillStyle = `rgb(${rv},${rv},${rv})`;
      rctx.fillRect(x, y, w, h);

      for (let sp = 0; sp < 48; sp++) {
        const sx = x + rand() * w;
        const sy = y + rand() * h;
        const sr = 2 + rand() * 8;
        const d = (rand() - 0.5) * 36;
        actx.fillStyle = `rgba(${clampByte(cr + d)},${clampByte(cg + d)},${clampByte(cb + d)},0.32)`;
        actx.fillRect(sx, sy, sr, sr * 0.7);
        bctx.fillStyle = `rgba(${clampByte(bv + d * 1.4)},${clampByte(bv + d * 1.4)},${clampByte(bv + d * 1.4)},0.32)`;
        bctx.fillRect(sx, sy, sr, sr * 0.7);
      }

      actx.fillStyle = 'rgba(255,255,255,0.1)';
      actx.fillRect(x, y, w, 3);
      actx.fillStyle = 'rgba(0,0,0,0.22)';
      actx.fillRect(x, y + h - 4, w, 4);
    }
  }

  return {
    albedo,
    bump,
    roughness: rough,
    metalness: 0.04,
    roughnessScalar: 0.94,
    bumpScale: 0.11,
  };
}

function buildMetalPbr(size: number, seed: number, baseHex = '#6c7785', metalness = 0.72): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);

  const [br, bg, bb] = hexToRgb(baseHex);
  actx.fillStyle = `rgb(${br},${bg},${bb})`;
  actx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#a0a0a0';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#707070';
  rctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 420; i++) {
    const y = rand() * size;
    const d = (rand() - 0.5) * 24;
    actx.fillStyle = `rgba(${clampByte(br + d)},${clampByte(bg + d)},${clampByte(bb + d)},0.22)`;
    actx.fillRect(0, y, size, 1.5);
    const rd = clampByte(112 - d);
    rctx.fillStyle = `rgba(${rd},${rd},${rd},0.22)`;
    rctx.fillRect(0, y, size, 1.5);
  }

  const half = size / 2;
  const drawSeam = (x: number, y: number, w: number, h: number) => {
    actx.fillStyle = 'rgba(20,25,34,0.68)';
    actx.fillRect(x, y, w, h);
    bctx.fillStyle = '#282828';
    bctx.fillRect(x, y, w, h);
    rctx.fillStyle = '#b8b8b8';
    rctx.fillRect(x, y, w, h);
  };
  drawSeam(0, 0, size, 4);
  drawSeam(0, half - 2, size, 4);
  drawSeam(0, 0, 4, size);
  drawSeam(half - 2, 0, 4, size);

  const rivetInset = 18;
  for (let qx = 0; qx < 2; qx++) {
    for (let qy = 0; qy < 2; qy++) {
      const x0 = qx * half;
      const y0 = qy * half;
      const pts = [
        [x0 + rivetInset, y0 + rivetInset],
        [x0 + half - rivetInset, y0 + rivetInset],
        [x0 + rivetInset, y0 + half - rivetInset],
        [x0 + half - rivetInset, y0 + half - rivetInset],
        [x0 + half * 0.5, y0 + rivetInset],
        [x0 + half * 0.5, y0 + half - rivetInset],
      ];
      for (const [rx, ry] of pts) {
        actx.fillStyle = `rgba(${clampByte(br + 34)},${clampByte(bg + 34)},${clampByte(bb + 34)},0.9)`;
        actx.beginPath();
        actx.arc(rx, ry, 4.2, 0, Math.PI * 2);
        actx.fill();
        actx.strokeStyle = 'rgba(15,18,24,0.75)';
        actx.lineWidth = 1.5;
        actx.stroke();

        bctx.fillStyle = '#f0f0f0';
        bctx.beginPath();
        bctx.arc(rx, ry, 4.2, 0, Math.PI * 2);
        bctx.fill();
      }
    }
  }

  return {
    albedo,
    bump,
    roughness: rough,
    metalness,
    roughnessScalar: 0.48,
    bumpScale: 0.05,
  };
}

function buildGlassPbr(size: number): ProceduralPbrCanvases {
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);

  const grad = actx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#9bd8f5');
  grad.addColorStop(0.5, '#5ca8d1');
  grad.addColorStop(1, '#3b7ea3');
  actx.fillStyle = grad;
  actx.fillRect(0, 0, size, size);

  actx.fillStyle = 'rgba(255,255,255,0.28)';
  actx.beginPath();
  actx.moveTo(size * 0.1, 0);
  actx.lineTo(size * 0.34, 0);
  actx.lineTo(0, size * 0.34);
  actx.lineTo(0, size * 0.1);
  actx.closePath();
  actx.fill();

  actx.strokeStyle = '#364152';
  actx.lineWidth = 14;
  actx.strokeRect(7, 7, size - 14, size - 14);

  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);
  bctx.strokeStyle = '#f0f0f0';
  bctx.lineWidth = 14;
  bctx.strokeRect(7, 7, size - 14, size - 14);

  rctx.fillStyle = '#1f1f1f';
  rctx.fillRect(0, 0, size, size);
  rctx.strokeStyle = '#a0a0a0';
  rctx.lineWidth = 14;
  rctx.strokeRect(7, 7, size - 14, size - 14);

  return {
    albedo,
    bump,
    roughness: rough,
    metalness: 0.25,
    roughnessScalar: 0.16,
    bumpScale: 0.03,
    transparent: true,
    opacity: 0.56,
  };
}

function buildNoiseBandPbr(
  size: number,
  seed: number,
  baseHex: string,
  streakHex: string,
  mode: 'thatch' | 'soil' | 'fabric',
): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);

  actx.fillStyle = baseHex;
  actx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#e0e0e0';
  rctx.fillRect(0, 0, size, size);

  if (mode === 'thatch') {
    for (let i = 0; i < 650; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const len = 18 + rand() * 38;
      actx.strokeStyle = i % 3 === 0 ? '#7c5d36' : streakHex;
      actx.lineWidth = 1.5 + rand() * 2;
      actx.beginPath();
      actx.moveTo(x, y);
      actx.lineTo(x + (rand() - 0.5) * 8, y + len);
      actx.stroke();

      const bv = 100 + Math.floor(rand() * 120);
      bctx.strokeStyle = `rgb(${bv},${bv},${bv})`;
      bctx.lineWidth = 2;
      bctx.beginPath();
      bctx.moveTo(x, y);
      bctx.lineTo(x + (rand() - 0.5) * 8, y + len);
      bctx.stroke();
    }
  } else if (mode === 'soil') {
    for (let r = 0; r < 10; r++) {
      const y = (r + 0.5) * (size / 10);
      actx.fillStyle = 'rgba(20,14,10,0.45)';
      actx.fillRect(0, y - 8, size, 16);
      bctx.fillStyle = '#404040';
      bctx.fillRect(0, y - 8, size, 16);
    }
    for (let i = 0; i < 520; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rad = 2 + rand() * 6;
      actx.fillStyle = rand() < 0.5 ? '#5b4331' : '#312319';
      actx.fillRect(x, y, rad, rad);
      const bv = rand() < 0.5 ? 190 : 75;
      bctx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bctx.fillRect(x, y, rad, rad);
    }
  } else {
    for (let i = 0; i < size; i += 8) {
      actx.fillStyle = i % 16 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
      actx.fillRect(i, 0, 4, size);
      actx.fillStyle = i % 16 === 0 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.07)';
      actx.fillRect(0, i, size, 4);
      bctx.fillStyle = i % 16 === 0 ? '#a8a8a8' : '#6e6e6e';
      bctx.fillRect(i, 0, 4, size);
      bctx.fillRect(0, i, size, 4);
    }
  }

  return {
    albedo,
    bump,
    roughness: rough,
    metalness: 0.02,
    roughnessScalar: 0.94,
    bumpScale: mode === 'soil' ? 0.14 : 0.08,
  };
}

function buildPalboxPbr(size: number): ProceduralPbrCanvases {
  const base = buildMetalPbr(size, 991, '#26394f', 0.68);
  const actx = base.albedo.getContext('2d')!;
  const [emissive, ectx] = makeCanvas(size);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, size, size);

  const drawGlow = (stroke: string, lw: number, fn: (c: CanvasRenderingContext2D) => void) => {
    actx.strokeStyle = stroke;
    actx.lineWidth = lw;
    fn(actx);
    ectx.strokeStyle = stroke;
    ectx.lineWidth = lw;
    fn(ectx);
  };

  drawGlow('#38bdf8', Math.max(4, size * 0.008), (c) => {
    c.strokeRect(size * 0.04, size * 0.04, size * 0.92, size * 0.92);
  });
  drawGlow('rgba(103,232,249,0.72)', Math.max(2, size * 0.004), (c) => {
    c.beginPath();
    c.arc(size / 2, size / 2, size * 0.25, 0, Math.PI * 2);
    c.stroke();
    c.beginPath();
    c.arc(size / 2, size / 2, size * 0.16, 0, Math.PI * 2);
    c.stroke();
  });

  return {
    ...base,
    emissiveMap: emissive,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.72,
    envMapIntensity: 1.15,
  };
}

function buildWoodCratePbr(size: number, seed: number): ProceduralPbrCanvases {
  const base = buildWoodPlankPbr(
    size,
    seed,
    ['#8d5e37', '#7b512f', '#97663e', '#6f482a'],
    '#28180c',
    28,
    208,
  );
  const actx = base.albedo.getContext('2d')!;
  const bctx = base.bump.getContext('2d')!;
  const rctx = base.roughness.getContext('2d')!;
  const border = Math.round(size * 0.11);

  // Dark mitered outer frame border + beveled shadow lip matching wooden crates in planner screenshot
  actx.strokeStyle = '#53351d';
  actx.lineWidth = border;
  actx.strokeRect(border / 2, border / 2, size - border, size - border);

  actx.strokeStyle = 'rgba(12,8,4,0.65)';
  actx.lineWidth = Math.max(3, size * 0.012);
  actx.strokeRect(border, border, size - border * 2, size - border * 2);

  actx.strokeStyle = 'rgba(255,218,175,0.14)';
  actx.lineWidth = Math.max(2, size * 0.006);
  actx.strokeRect(border + 4, border + 4, size - border * 2 - 8, size - border * 2 - 8);

  bctx.strokeStyle = '#dcdcdc';
  bctx.lineWidth = border;
  bctx.strokeRect(border / 2, border / 2, size - border, size - border);
  bctx.strokeStyle = '#202020';
  bctx.lineWidth = Math.max(4, size * 0.012);
  bctx.strokeRect(border, border, size - border * 2, size - border * 2);

  // Small iron corner studs
  const inset = Math.round(border * 0.45);
  for (const [cx, cy] of [
    [inset, inset],
    [size - inset, inset],
    [inset, size - inset],
    [size - inset, size - inset],
  ]) {
    actx.fillStyle = '#333b44';
    actx.beginPath();
    actx.arc(cx, cy, Math.max(4, size * 0.012), 0, Math.PI * 2);
    actx.fill();
    bctx.fillStyle = '#f8f8f8';
    bctx.beginPath();
    bctx.arc(cx, cy, Math.max(4, size * 0.012), 0, Math.PI * 2);
    bctx.fill();
    rctx.fillStyle = '#555555';
    rctx.beginPath();
    rctx.arc(cx, cy, Math.max(4, size * 0.012), 0, Math.PI * 2);
    rctx.fill();
  }

  return {
    ...base,
    bumpScale: 0.12,
  };
}

function buildCircuitPadPbr(size: number, seed: number): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);
  const [emissive, ectx] = makeCanvas(size);

  // Dark tactical olive-slate stone/alloy pad (matches Expedition platform in screenshot)
  actx.fillStyle = '#283029';
  actx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#929292';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#a8a8a8';
  rctx.fillRect(0, 0, size, size);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, size, size);

  // Subtle metallic grit & tile seam joints
  for (let i = 0; i < 600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 4 + rand() * 24;
    const h = 4 + rand() * 20;
    const d = (rand() - 0.5) * 18;
    actx.fillStyle = `rgba(${clampByte(42 + d)},${clampByte(50 + d)},${clampByte(43 + d)},0.35)`;
    actx.fillRect(x, y, w, h);
    bctx.fillStyle = `rgba(${clampByte(146 + d * 1.5)},${clampByte(146 + d * 1.5)},${clampByte(146 + d * 1.5)},0.3)`;
    bctx.fillRect(x, y, w, h);
  }

  const drawBevelFrame = (ctx: CanvasRenderingContext2D, c: string, lw: number, pad: number) => {
    ctx.strokeStyle = c;
    ctx.lineWidth = lw;
    ctx.strokeRect(pad, pad, size - pad * 2, size - pad * 2);
  };
  drawBevelFrame(actx, '#151916', Math.max(8, size * 0.025), size * 0.025);
  drawBevelFrame(bctx, '#282828', Math.max(8, size * 0.025), size * 0.025);

  // Crisp glowing cyan circuit traces matching Expedition pad
  const strokeTrace = (pts: Array<[number, number]>, width: number, bright = true) => {
    for (const [ctx, col] of [
      [actx, bright ? '#22d3ee' : '#0891b2'],
      [ectx, bright ? '#22d3ee' : '#06b6d4'],
    ] as const) {
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      pts.forEach(([px, py], i) => {
        if (i === 0) ctx.moveTo(px * size, py * size);
        else ctx.lineTo(px * size, py * size);
      });
      ctx.stroke();
    }
    bctx.strokeStyle = '#383838';
    bctx.lineWidth = width * 1.25;
    bctx.beginPath();
    pts.forEach(([px, py], i) => {
      if (i === 0) bctx.moveTo(px * size, py * size);
      else bctx.lineTo(px * size, py * size);
    });
    bctx.stroke();
  };

  const lw = Math.max(3, size * 0.008);
  const traces: Array<Array<[number, number]>> = [
    [[0.08, 0.22], [0.26, 0.22], [0.34, 0.3], [0.66, 0.3], [0.74, 0.22], [0.92, 0.22]],
    [[0.08, 0.78], [0.26, 0.78], [0.34, 0.7], [0.66, 0.7], [0.74, 0.78], [0.92, 0.78]],
    [[0.22, 0.08], [0.22, 0.28], [0.3, 0.36], [0.3, 0.64], [0.22, 0.72], [0.22, 0.92]],
    [[0.78, 0.08], [0.78, 0.28], [0.7, 0.36], [0.7, 0.64], [0.78, 0.72], [0.78, 0.92]],
    [[0.12, 0.5], [0.34, 0.5]],
    [[0.66, 0.5], [0.88, 0.5]],
    [[0.5, 0.12], [0.5, 0.32]],
    [[0.5, 0.68], [0.5, 0.88]],
  ];
  traces.forEach((tr) => strokeTrace(tr, lw, true));

  // Center ring & glowing nodes
  for (const ctx of [actx, ectx]) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = lw;
    ctx.strokeRect(size * 0.33, size * 0.33, size * 0.34, size * 0.34);
  }

  return {
    albedo,
    bump,
    roughness: rough,
    emissiveMap: emissive,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.95,
    metalness: 0.42,
    roughnessScalar: 0.62,
    bumpScale: 0.08,
    envMapIntensity: 1.1,
  };
}

function buildMoltenCorePbr(size: number, seed: number): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);
  const [emissive, ectx] = makeCanvas(size);

  // Incandescent magma glow + cooled dark slag chunks (for Gigantic Furnace top!)
  const rad = actx.createRadialGradient(size / 2, size / 2, size * 0.06, size / 2, size / 2, size * 0.52);
  rad.addColorStop(0, '#fff7cc');
  rad.addColorStop(0.32, '#fb923c');
  rad.addColorStop(0.75, '#ea580c');
  rad.addColorStop(1, '#7c2d12');
  actx.fillStyle = rad;
  actx.fillRect(0, 0, size, size);

  ectx.fillStyle = rad;
  ectx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#707070';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#606060';
  rctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 240; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const r = 6 + rand() * 24;
    const hot = rand() < 0.42;
    actx.fillStyle = hot ? 'rgba(255,244,180,0.68)' : 'rgba(52,20,10,0.62)';
    actx.beginPath();
    actx.arc(cx, cy, r, 0, Math.PI * 2);
    actx.fill();

    ectx.fillStyle = hot ? 'rgba(255,236,155,0.8)' : 'rgba(25,8,4,0.68)';
    ectx.beginPath();
    ectx.arc(cx, cy, r, 0, Math.PI * 2);
    ectx.fill();

    bctx.fillStyle = hot ? '#454545' : '#d5d5d5';
    bctx.beginPath();
    bctx.arc(cx, cy, r, 0, Math.PI * 2);
    bctx.fill();
  }

  return {
    albedo,
    bump,
    roughness: rough,
    emissiveMap: emissive,
    emissive: 0xff9f3a,
    emissiveIntensity: 1.35,
    metalness: 0.05,
    roughnessScalar: 0.52,
    bumpScale: 0.14,
  };
}

function buildVelvetTuftedPbr(size: number, seed: number, baseHex = '#6e101c'): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);
  const [br, bg, bb] = hexToRgb(baseHex);

  const grad = actx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.65);
  grad.addColorStop(0, `rgb(${clampByte(br + 26)},${clampByte(bg + 8)},${clampByte(bb + 12)})`);
  grad.addColorStop(1, `rgb(${clampByte(br - 18)},${clampByte(bg - 4)},${clampByte(bb - 4)})`);
  actx.fillStyle = grad;
  actx.fillRect(0, 0, size, size);

  bctx.fillStyle = '#c4c4c4';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#b4b4b4';
  rctx.fillRect(0, 0, size, size);

  // Subtle fabric micro-nap
  for (let i = 0; i < 900; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const d = (rand() - 0.5) * 18;
    actx.fillStyle = `rgba(${clampByte(br + d)},${clampByte(bg + d * 0.4)},${clampByte(bb + d * 0.4)},0.2)`;
    actx.fillRect(x, y, 6, 3);
  }

  // Tufted diamond grid & button dimples
  const step = size / 6;
  actx.strokeStyle = 'rgba(28,2,6,0.45)';
  actx.lineWidth = Math.max(2, size * 0.004);
  bctx.strokeStyle = '#505050';
  bctx.lineWidth = Math.max(3, size * 0.006);

  for (let i = -size; i < size * 2; i += step) {
    actx.beginPath();
    actx.moveTo(i, 0);
    actx.lineTo(i + size, size);
    actx.stroke();
    actx.beginPath();
    actx.moveTo(i + size, 0);
    actx.lineTo(i, size);
    actx.stroke();

    bctx.beginPath();
    bctx.moveTo(i, 0);
    bctx.lineTo(i + size, size);
    bctx.stroke();
    bctx.beginPath();
    bctx.moveTo(i + size, 0);
    bctx.lineTo(i, size);
    bctx.stroke();
  }

  for (let gx = 0; gx <= 6; gx++) {
    for (let gy = 0; gy <= 6; gy++) {
      const px = gx * step;
      const py = gy * step;
      actx.fillStyle = 'rgba(38,4,8,0.72)';
      actx.beginPath();
      actx.arc(px, py, Math.max(4, size * 0.011), 0, Math.PI * 2);
      actx.fill();
      bctx.fillStyle = '#202020';
      bctx.beginPath();
      bctx.arc(px, py, Math.max(5, size * 0.013), 0, Math.PI * 2);
      bctx.fill();
    }
  }

  return {
    albedo,
    bump,
    roughness: rough,
    metalness: 0.04,
    roughnessScalar: 0.84,
    bumpScale: 0.1,
  };
}

function buildGoldFiligreePbr(size: number, seed: number): ProceduralPbrCanvases {
  const base = buildMetalPbr(size, seed, '#c89b44', 0.86);
  const actx = base.albedo.getContext('2d')!;
  actx.strokeStyle = 'rgba(255,235,165,0.28)';
  actx.lineWidth = Math.max(2, size * 0.005);
  actx.strokeRect(size * 0.06, size * 0.06, size * 0.88, size * 0.88);
  return {
    ...base,
    roughnessScalar: 0.26,
    metalness: 0.86,
    envMapIntensity: 1.35,
  };
}

function buildPorcelainPbr(size: number, seed: number): ProceduralPbrCanvases {
  const rand = mulberry32(seed);
  const [albedo, actx] = makeCanvas(size);
  const [bump, bctx] = makeCanvas(size);
  const [rough, rctx] = makeCanvas(size);
  actx.fillStyle = '#e7edf4';
  actx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#b0b0b0';
  bctx.fillRect(0, 0, size, size);
  rctx.fillStyle = '#404040';
  rctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += Math.round(size / 8)) {
    actx.fillStyle = 'rgba(148,163,184,0.22)';
    actx.fillRect(0, y, size, 4);
    bctx.fillStyle = '#707070';
    bctx.fillRect(0, y, size, 4);
  }
  for (let i = 0; i < 120; i++) {
    actx.fillStyle = 'rgba(255,255,255,0.22)';
    actx.fillRect(rand() * size, rand() * size, 12, 3);
  }

  return {
    albedo,
    bump,
    roughness: rough,
    metalness: 0.14,
    roughnessScalar: 0.24,
    bumpScale: 0.03,
    envMapIntensity: 1.2,
  };
}

export interface BuildingMaterialLibrary {
  materials: Record<BuildingTextureKey, THREE.MeshStandardMaterial>;
  collisionMat: THREE.MeshStandardMaterial;
  collisionFillMat: THREE.MeshBasicMaterial;
  collisionLineMat: THREE.LineBasicMaterial;
  outOfRangeLineMat: THREE.LineBasicMaterial;
  selectedLineMat: THREE.LineBasicMaterial;
  ghostLineOkMat: THREE.LineBasicMaterial;
  ghostLineBadMat: THREE.LineBasicMaterial;
  ghostTintOkMat: THREE.MeshStandardMaterial;
  ghostTintWarnMat: THREE.MeshStandardMaterial;
  ghostTintBadMat: THREE.MeshStandardMaterial;
  upperFloorGhostMat: THREE.MeshStandardMaterial;
  accentDarkWoodMat: THREE.MeshStandardMaterial;
  accentMetalMat: THREE.MeshStandardMaterial;
  accentGlowCyanMat: THREE.MeshStandardMaterial;
  accentWarmLightMat: THREE.MeshStandardMaterial;
  soilMat: THREE.MeshStandardMaterial;
  glassPaneMat: THREE.MeshStandardMaterial;
  createObject: (
    partKind: BuildingPartKind,
    texKey: BuildingTextureKey,
    dimM: { sx: number; sy: number; sz: number },
    overrideMat?: THREE.Material,
    buildingIdHint?: string,
  ) => THREE.Group;
  dispose: () => void;
}

function createCrossedBoxWireframe(w: number, h: number, d: number, mat: THREE.LineBasicMaterial): THREE.LineSegments {
  const hw = w / 2;
  const hh = h / 2;
  const hd = d / 2;
  const verts = [
    -hw, -hh, -hd,  hw, -hh, -hd,
     hw, -hh, -hd,  hw, -hh,  hd,
     hw, -hh,  hd, -hw, -hh,  hd,
    -hw, -hh,  hd, -hw, -hh, -hd,
    -hw,  hh, -hd,  hw,  hh, -hd,
     hw,  hh, -hd,  hw,  hh,  hd,
     hw,  hh,  hd, -hw,  hh,  hd,
    -hw,  hh,  hd, -hw,  hh, -hd,
    -hw, -hh, -hd, -hw,  hh, -hd,
     hw, -hh, -hd,  hw,  hh, -hd,
     hw, -hh,  hd,  hw,  hh,  hd,
    -hw, -hh,  hd, -hw,  hh,  hd,
    -hw,  hh, -hd,  hw,  hh,  hd,
    -hw, -hh,  hd,  hw,  hh,  hd,
     hw, -hh,  hd,  hw,  hh, -hd,
     hw, -hh, -hd, -hw,  hh, -hd,
    -hw, -hh, -hd, -hw,  hh,  hd,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return new THREE.LineSegments(geo, mat);
}

export function createOutlineCage(
  w: number,
  h: number,
  d: number,
  mat: THREE.LineBasicMaterial,
  withCrossDiagonals = false,
): THREE.LineSegments {
  if (withCrossDiagonals) return createCrossedBoxWireframe(w, h, d, mat);
  const box = new THREE.BoxGeometry(w, h, d);
  const edges = new THREE.EdgesGeometry(box);
  box.dispose();
  return new THREE.LineSegments(edges, mat);
}

function makeTriangularPrismGeo(w: number, h: number, d: number, mode: 'slanted' | 'gable' | 'tri_floor'): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  if (mode === 'slanted') {
    shape.moveTo(-w / 2, -h / 2);
    shape.lineTo(w / 2, -h / 2);
    shape.lineTo(-w / 2, h / 2);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false });
    geo.translate(0, 0, -d / 2);
    geo.computeVertexNormals();
    return geo;
  }
  if (mode === 'gable') {
    shape.moveTo(-w / 2, -h / 2);
    shape.lineTo(w / 2, -h / 2);
    shape.lineTo(0, h / 2);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false });
    geo.translate(0, 0, -d / 2);
    geo.computeVertexNormals();
    return geo;
  }
  shape.moveTo(-w / 2, -d / 2);
  shape.lineTo(w / 2, -d / 2);
  shape.lineTo(-w / 2, d / 2);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -h / 2, 0);
  geo.computeVertexNormals();
  return geo;
}

function makePyramidRoofGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(Math.max(w, d) * 0.7071, h, 4);
  geo.rotateY(Math.PI / 4);
  geo.computeVertexNormals();
  return geo;
}

function buildContactShadowCanvas(size = 256): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0, 'rgba(3, 5, 10, 0.58)');
  grad.addColorStop(0.55, 'rgba(3, 5, 10, 0.28)');
  grad.addColorStop(1, 'rgba(3, 5, 10, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

export function createBuildingMaterialLibrary(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl = false,
): BuildingMaterialLibrary {
  const maxAniso = Math.min(8, Math.max(1, renderer.capabilities.getMaxAnisotropy?.() ?? 4));
  const texSize = 1024;
  const smallTexSize = 512;
  const textures: THREE.Texture[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const allMats: THREE.Material[] = [];

  const registerTex = (canvas: HTMLCanvasElement, isColor: boolean, repeatX = 1, repeatY = 1) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeatX, repeatY);
    t.anisotropy = maxAniso;
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.userData.sharedRegistry = true;
    t.needsUpdate = true;
    textures.push(t);
    return t;
  };

  const buildMat = (pbr: ProceduralPbrCanvases): THREE.MeshStandardMaterial => {
    const mat = new THREE.MeshStandardMaterial({
      map: registerTex(pbr.albedo, true),
      bumpMap: registerTex(pbr.bump, false),
      bumpScale: pbr.bumpScale,
      roughnessMap: registerTex(pbr.roughness, false),
      roughness: pbr.roughnessScalar,
      metalness: pbr.metalness,
      envMapIntensity: pbr.envMapIntensity ?? 0.9,
      transparent: Boolean(pbr.transparent),
      opacity: pbr.opacity ?? 1,
      emissive: pbr.emissive !== undefined ? new THREE.Color(pbr.emissive) : new THREE.Color(0x000000),
      emissiveMap: pbr.emissiveMap ? registerTex(pbr.emissiveMap, true) : null,
      emissiveIntensity: pbr.emissiveIntensity ?? 0,
    });
    mat.userData.sharedRegistry = true;
    allMats.push(mat);
    return mat;
  };

  const glassPbr = buildGlassPbr(smallTexSize);
  const glassMaterial: THREE.MeshStandardMaterial = isSoftwareGl
    ? buildMat(glassPbr)
    : (() => {
        const phys = new THREE.MeshPhysicalMaterial({
          map: registerTex(glassPbr.albedo, true),
          roughnessMap: registerTex(glassPbr.roughness, false),
          roughness: 0.08,
          metalness: 0.02,
          transmission: 0.72,
          ior: 1.5,
          thickness: 0.14,
          clearcoat: 0.85,
          envMapIntensity: 1.35,
          transparent: true,
          opacity: 0.92,
          depthWrite: false,
        });
        phys.userData.sharedRegistry = true;
        allMats.push(phys);
        return phys;
      })();

  const materials: Record<BuildingTextureKey, THREE.MeshStandardMaterial> = {
    wood_dark: buildMat(
      buildWoodPlankPbr(texSize, 101, ['#67513d', '#5c4734', '#705841', '#53402f', '#614c39'], '#22170e', 28, 210),
    ),
    wood: buildMat(
      buildWoodPlankPbr(texSize, 202, ['#98704a', '#8b6541', '#a57c54', '#7e5b3a', '#916945'], '#312113', 26, 202),
    ),
    wood_crate: buildMat(buildWoodCratePbr(texSize, 255)),
    stone: buildMat(buildStonePbr(texSize, 303)),
    metal: buildMat(buildMetalPbr(texSize, 404, '#88929e', 0.78)),
    slate_metal: buildMat(buildMetalPbr(texSize, 444, '#50646e', 0.62)),
    ancient: buildMat(buildMetalPbr(texSize, 505, '#4c6573', 0.64)),
    glass: glassMaterial,
    thatch: buildMat(buildNoiseBandPbr(smallTexSize, 606, '#a08249', '#b8985a', 'thatch')),
    soil: buildMat(buildNoiseBandPbr(smallTexSize, 707, '#453123', '#5c4331', 'soil')),
    fabric: buildMat(buildNoiseBandPbr(smallTexSize, 808, '#9f7968', '#b8917d', 'fabric')),
    velvet_crimson: buildMat(buildVelvetTuftedPbr(smallTexSize, 855, '#6b101d')),
    gold_trim: buildMat(buildGoldFiligreePbr(smallTexSize, 888)),
    porcelain: buildMat(buildPorcelainPbr(smallTexSize, 912)),
    circuit_pad: buildMat(buildCircuitPadPbr(texSize, 945)),
    molten_core: buildMat(buildMoltenCorePbr(smallTexSize, 968)),
    palbox: buildMat(buildPalboxPbr(texSize)),
  };

  // Soft translucent crimson box (matches screenshot clarity so interior models stay clearly visible!)
  const collisionMat = new THREE.MeshStandardMaterial({
    color: 0xe24b4b,
    emissive: 0x991b1b,
    emissiveIntensity: 0.25,
    roughness: 0.65,
    metalness: 0.05,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const collisionFillMat = new THREE.MeshBasicMaterial({
    color: 0xef4444,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const collisionLineMat = new THREE.LineBasicMaterial({ color: 0xf87171, transparent: true, opacity: 0.88 });
  const outOfRangeLineMat = new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.92 });
  const selectedLineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 });
  const ghostLineOkMat = new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.94 });
  const ghostLineBadMat = new THREE.LineBasicMaterial({ color: 0xff6b6b, transparent: true, opacity: 0.96 });
  const ghostTintOkMat = createGhostFresnelMaterial({ state: 'valid', isSoftwareGl, sharedRegistry: true });
  const ghostTintWarnMat = createGhostFresnelMaterial({ state: 'out_of_range', isSoftwareGl, sharedRegistry: true });
  const ghostTintBadMat = createGhostFresnelMaterial({ state: 'colliding', isSoftwareGl, sharedRegistry: true });
  const upperFloorGhostMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.72,
    metalness: 0.1,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
  });

  const contactShadowTex = new THREE.CanvasTexture(buildContactShadowCanvas(256));
  contactShadowTex.colorSpace = THREE.SRGBColorSpace;
  contactShadowTex.userData.sharedRegistry = true;
  textures.push(contactShadowTex);
  const contactShadowMat = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const accentDarkWoodMat = new THREE.MeshStandardMaterial({ color: 0x453122, roughness: 0.9, metalness: 0.04 });
  const accentMetalMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.4, metalness: 0.75 });
  const accentGlowCyanMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.9,
    roughness: 0.25,
    metalness: 0.2,
  });
  const accentWarmLightMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.85,
    roughness: 0.3,
    metalness: 0.1,
  });
  const accentYellowMat = new THREE.MeshStandardMaterial({ color: 0xdab642, roughness: 0.55, metalness: 0.15 });
  const accentCopperMat = new THREE.MeshStandardMaterial({ color: 0xb4693a, roughness: 0.4, metalness: 0.7 });
  const accentWaterMat = new THREE.MeshStandardMaterial({
    color: 0x52b8c9,
    emissive: 0x0e7490,
    emissiveIntensity: 0.28,
    roughness: 0.14,
    metalness: 0.12,
    transparent: true,
    opacity: 0.82,
  });
  const accentEmberMat = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    emissive: 0xea580c,
    emissiveIntensity: 0.95,
    roughness: 0.4,
    metalness: 0.05,
  });
  const accentLeafMat = new THREE.MeshStandardMaterial({ color: 0x4d7c3f, roughness: 0.82, metalness: 0.02 });
  const accentBerryMat = new THREE.MeshStandardMaterial({ color: 0xdc4c3e, roughness: 0.55, metalness: 0.05 });
  const accentPlushMat = new THREE.MeshStandardMaterial({ color: 0xb99d8b, roughness: 0.92, metalness: 0.02 });
  const accentStoneDarkMat = new THREE.MeshStandardMaterial({ color: 0x575d66, roughness: 0.92, metalness: 0.04 });
  const accentWhiteMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.75, metalness: 0.06 });
  const accentOreGoldMat = new THREE.MeshStandardMaterial({ color: 0xc08a52, roughness: 0.6, metalness: 0.45 });
  const accentOreCoalMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.85, metalness: 0.25 });
  const accentOreSulfurMat = new THREE.MeshStandardMaterial({ color: 0xc9b44a, roughness: 0.72, metalness: 0.1 });
  const accentOreQuartzMat = new THREE.MeshStandardMaterial({ color: 0x7ec0d9, roughness: 0.22, metalness: 0.2 });

  const nonRegistryMats: THREE.Material[] = [
    collisionMat,
    collisionFillMat,
    collisionLineMat,
    outOfRangeLineMat,
    selectedLineMat,
    ghostLineOkMat,
    ghostLineBadMat,
    ghostTintOkMat,
    ghostTintWarnMat,
    ghostTintBadMat,
    upperFloorGhostMat,
    contactShadowMat,
    accentDarkWoodMat,
    accentMetalMat,
    accentGlowCyanMat,
    accentWarmLightMat,
    accentYellowMat,
    accentCopperMat,
    accentWaterMat,
    accentEmberMat,
    accentLeafMat,
    accentBerryMat,
    accentPlushMat,
    accentStoneDarkMat,
    accentWhiteMat,
    accentOreGoldMat,
    accentOreCoalMat,
    accentOreSulfurMat,
    accentOreQuartzMat,
  ];
  nonRegistryMats.forEach((m) => {
    m.userData.sharedRegistry = true;
    allMats.push(m);
  });

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const unitShadowQuad = new THREE.PlaneGeometry(1, 1);
  unitShadowQuad.rotateX(-Math.PI / 2);
  const unitCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
  const unitOctCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
  const unitFrustum = new THREE.CylinderGeometry(0.36, 0.52, 1, 16);
  const unitCone = new THREE.ConeGeometry(0.5, 1, 12);
  const unitSphere = new THREE.SphereGeometry(0.5, 18, 14);
  const unitTorus = new THREE.TorusGeometry(0.5, 0.13, 12, 28);
  unitTorus.rotateX(Math.PI / 2);
  const unitThinTorus = new THREE.TorusGeometry(0.5, 0.045, 10, 32);
  unitThinTorus.rotateX(Math.PI / 2);
  const unitArch = new THREE.TorusGeometry(0.5, 0.04, 10, 28, Math.PI);
  const unitRock = new THREE.DodecahedronGeometry(0.5, 0);
  const triFloorGeo = makeTriangularPrismGeo(1, 1, 1, 'tri_floor');
  const slantedRoofGeo = makeTriangularPrismGeo(1, 1, 1, 'slanted');
  const gableGeo = makeTriangularPrismGeo(1, 1, 1, 'gable');
  const pyramidGeo = makePyramidRoofGeo(1, 1, 1);
  // Concave parabolic satellite dish shell (LatheGeometry with thickness lip)
  const dishPts = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.18, 0.025),
    new THREE.Vector2(0.34, 0.095),
    new THREE.Vector2(0.46, 0.2),
    new THREE.Vector2(0.5, 0.255),
    new THREE.Vector2(0.485, 0.265),
    new THREE.Vector2(0.44, 0.21),
    new THREE.Vector2(0.32, 0.11),
    new THREE.Vector2(0.16, 0.04),
    new THREE.Vector2(0.0, 0.015),
  ];
  const dishGeo = new THREE.LatheGeometry(dishPts, 28);
  dishGeo.computeVertexNormals();

  geometries.push(
    unitBox,
    unitShadowQuad,
    unitCyl,
    unitOctCyl,
    unitFrustum,
    unitCone,
    unitSphere,
    unitTorus,
    unitThinTorus,
    unitArch,
    unitRock,
    triFloorGeo,
    slantedRoofGeo,
    gableGeo,
    pyramidGeo,
    dishGeo,
  );
  geometries.forEach((g) => {
    g.userData.sharedRegistry = true;
  });

  const addMesh = (
    parent: THREE.Group,
    geo: THREE.BufferGeometry,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    const opaque = !(mat as THREE.Material).transparent;
    m.castShadow = opaque;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  const addBox = (
    parent: THREE.Group,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
  ) => addMesh(parent, unitBox, w, h, d, x, y, z, mat);

  const addShapeMesh = (
    parent: THREE.Group,
    geo: THREE.BufferGeometry,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    const opaque = !(mat as THREE.Material).transparent;
    m.castShadow = opaque;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  const addContactShadow = (parent: THREE.Group, sx: number, sy: number, sz: number) => {
    const shadow = new THREE.Mesh(unitShadowQuad, contactShadowMat);
    shadow.scale.set(sx * 1.18, 1, sz * 1.18);
    shadow.position.set(0, -sy / 2 + 0.012, 0);
    shadow.userData.raycastSkip = true;
    parent.add(shadow);
  };

  const STATION_SHADOW_KINDS = new Set<BuildingPartKind>([
    'palbox',
    'furnace',
    'radar_dish',
    'generator',
    'display_case',
    'refrigerator',
    'storage',
    'workstation',
    'pal_pod',
    'pal_bed',
    'bed',
    'table',
    'statue',
    'quarry_pit',
    'logging_site',
    'hot_spring',
    'assembly_line',
    'stove',
    'shelf',
  ]);

  const createObject = (
    partKind: BuildingPartKind,
    texKey: BuildingTextureKey,
    dimM: { sx: number; sy: number; sz: number },
    overrideMat?: THREE.Material,
    buildingIdHint?: string,
  ): THREE.Group => {
    const grp = new THREE.Group();
    const { sx, sy, sz } = dimM;
    const idL = (buildingIdHint || '').toLowerCase();
    const primary = overrideMat ?? materials[texKey];
    const trim = overrideMat ?? (texKey === 'stone' || texKey === 'metal' || texKey === 'ancient' ? accentMetalMat : accentDarkWoodMat);
    const glass = overrideMat ?? materials.glass;

    if (!overrideMat && STATION_SHADOW_KINDS.has(partKind)) {
      addContactShadow(grp, sx, sy, sz);
    }

    if (partKind === 'foundation') {
      const deckH = Math.min(0.32, sy * 0.18);
      const legH = Math.max(0.24, sy - deckH);
      const legW = Math.min(0.22, sx * 0.06);
      const deckY = sy / 2 - deckH / 2;
      // Top planked floor deck + perimeter trim fascia beams
      addBox(grp, sx * 0.99, deckH, sz * 0.99, 0, deckY, 0, primary);
      addBox(grp, sx, deckH * 1.18, 0.14, 0, deckY - 0.02, sz / 2 - 0.07, trim);
      addBox(grp, sx, deckH * 1.18, 0.14, 0, deckY - 0.02, -sz / 2 + 0.07, trim);
      addBox(grp, 0.14, deckH * 1.18, sz, sx / 2 - 0.07, deckY - 0.02, 0, trim);
      addBox(grp, 0.14, deckH * 1.18, sz, -sx / 2 + 0.07, deckY - 0.02, 0, trim);
      // Sub-deck cross-joists
      addBox(grp, sx * 0.94, Math.min(0.18, legH * 0.3), 0.14, 0, deckY - deckH * 0.68, 0, trim);
      addBox(grp, 0.14, Math.min(0.18, legH * 0.3), sz * 0.94, 0, deckY - deckH * 0.68, 0, trim);
      // Dense perimeter colonnade pilings matching multi-tile deck elevation in planner screenshot
      const insetX = sx / 2 - legW * 0.85;
      const insetZ = sz / 2 - legW * 0.85;
      const legY = -sy / 2 + legH / 2;
      const posts = [-1, -0.34, 0.34, 1];
      for (const px of posts) {
        for (const pz of posts) {
          const isEdge = Math.abs(px) > 0.95 || Math.abs(pz) > 0.95;
          if (!isEdge) continue;
          const lx = px * insetX;
          const lz = pz * insetZ;
          addBox(grp, legW, legH, legW, lx, legY, lz, primary);
          addBox(grp, legW * 1.28, 0.14, legW * 1.28, lx, -sy / 2 + 0.07, lz, trim);
        }
      }
      return grp;
    }

    if (partKind === 'foundation_tri') {
      const deckH = Math.min(0.42, sy * 0.25);
      addShapeMesh(grp, triFloorGeo, sx, deckH, sz, 0, sy / 2 - deckH / 2, 0, primary);
      return grp;
    }

    if (partKind === 'wall') {
      addBox(grp, sx * 0.98, sy, sz * 0.72, 0, 0, 0, primary);
      const postW = Math.min(0.2, sx * 0.06);
      const railH = Math.min(0.18, sy * 0.065);
      // End & center timber studs + wainscot horizontal rails
      addBox(grp, postW, sy, sz * 1.22, -sx / 2 + postW / 2, 0, 0, trim);
      addBox(grp, postW, sy, sz * 1.22, sx / 2 - postW / 2, 0, 0, trim);
      addBox(grp, postW * 0.72, sy, sz * 1.1, 0, 0, 0, trim);
      addBox(grp, sx, railH, sz * 1.2, 0, sy / 2 - railH / 2, 0, trim);
      addBox(grp, sx, railH, sz * 1.2, 0, -sy / 2 + railH / 2, 0, trim);
      addBox(grp, sx * 0.96, railH * 0.8, sz * 1.08, 0, -sy * 0.12, 0, trim);
      return grp;
    }

    if (partKind === 'window_wall') {
      const sideW = sx * 0.28;
      const bottomH = sy * 0.34;
      const topH = sy * 0.23;
      const midH = sy - bottomH - topH;
      const midY = -sy / 2 + bottomH + midH / 2;
      addBox(grp, sx * 0.98, bottomH, sz * 0.78, 0, -sy / 2 + bottomH / 2, 0, primary);
      addBox(grp, sx * 0.98, topH, sz * 0.78, 0, sy / 2 - topH / 2, 0, primary);
      addBox(grp, sideW, midH, sz * 0.78, -sx / 2 + sideW / 2, midY, 0, primary);
      addBox(grp, sideW, midH, sz * 0.78, sx / 2 - sideW / 2, midY, 0, primary);
      const openW = sx - sideW * 2;
      // Glass pane + cross muntins + deep sill & header
      addBox(grp, openW, midH, sz * 0.24, 0, midY, 0, glass);
      addBox(grp, openW + 0.22, 0.12, sz * 1.45, 0, -sy / 2 + bottomH, 0, trim);
      addBox(grp, openW + 0.22, 0.12, sz * 1.35, 0, sy / 2 - topH, 0, trim);
      addBox(grp, openW, 0.08, sz * 0.8, 0, midY, 0, trim);
      addBox(grp, 0.08, midH, sz * 0.8, 0, midY, 0, trim);
      addBox(grp, 0.16, sy, sz * 1.2, -sx / 2 + 0.08, 0, 0, trim);
      addBox(grp, 0.16, sy, sz * 1.2, sx / 2 - 0.08, 0, 0, trim);
      return grp;
    }

    if (partKind === 'door_wall') {
      const sideW = sx * 0.31;
      const topH = sy * 0.24;
      const doorH = sy - topH;
      const doorW = sx - sideW * 2;
      addBox(grp, sideW, doorH, sz * 0.8, -sx / 2 + sideW / 2, -sy / 2 + doorH / 2, 0, primary);
      addBox(grp, sideW, doorH, sz * 0.8, sx / 2 - sideW / 2, -sy / 2 + doorH / 2, 0, primary);
      addBox(grp, sx * 0.98, topH, sz * 0.8, 0, sy / 2 - topH / 2, 0, primary);
      // Heavy jamb pillars + recessed plank door + iron hinge bands + brass handle
      addBox(grp, 0.14, doorH + 0.08, sz * 1.32, -doorW / 2, -sy / 2 + doorH / 2, 0, trim);
      addBox(grp, 0.14, doorH + 0.08, sz * 1.32, doorW / 2, -sy / 2 + doorH / 2, 0, trim);
      addBox(grp, doorW + 0.28, 0.14, sz * 1.34, 0, -sy / 2 + doorH, 0, trim);
      addBox(grp, doorW * 0.92, doorH * 0.96, sz * 0.48, 0, -sy / 2 + doorH / 2, 0, overrideMat ?? materials.wood);
      addBox(grp, doorW * 0.72, 0.09, sz * 0.62, -doorW * 0.06, -sy / 2 + doorH * 0.72, 0, overrideMat ?? accentMetalMat);
      addBox(grp, doorW * 0.72, 0.09, sz * 0.62, -doorW * 0.06, -sy / 2 + doorH * 0.26, 0, overrideMat ?? accentMetalMat);
      addBox(grp, 0.1, 0.14, sz * 0.85, doorW * 0.28, -sy / 2 + doorH * 0.48, sz * 0.08, overrideMat ?? accentCopperMat);
      return grp;
    }

    if (partKind === 'triangle_wall') {
      addShapeMesh(grp, gableGeo, sx, sy, sz, 0, 0, 0, primary);
      return grp;
    }

    if (partKind === 'fence') {
      const railH = Math.min(0.14, sy * 0.11);
      const postW = Math.min(0.16, sx * 0.055);
      addBox(grp, sx, railH, sz * 0.68, 0, sy * 0.3, 0, primary);
      addBox(grp, sx, railH, sz * 0.68, 0, -sy * 0.08, 0, primary);
      for (let i = 0; i < 4; i++) {
        const px = -sx / 2 + postW / 2 + (i * (sx - postW)) / 3;
        addBox(grp, postW, sy, sz, px, 0, 0, trim);
        addMesh(grp, unitCone, postW * 1.35, 0.14, postW * 1.35, px, sy / 2 + 0.06, 0, trim);
      }
      return grp;
    }

    if (partKind === 'roof_flat') {
      // Top shingle/plank layer + outer fascia frame + underside support beams
      addBox(grp, sx * 0.99, sy * 0.65, sz * 0.99, 0, sy * 0.18, 0, primary);
      addBox(grp, sx, sy * 0.55, 0.14, 0, -sy * 0.12, sz / 2 - 0.07, trim);
      addBox(grp, sx, sy * 0.55, 0.14, 0, -sy * 0.12, -sz / 2 + 0.07, trim);
      addBox(grp, 0.14, sy * 0.55, sz, sx / 2 - 0.07, -sy * 0.12, 0, trim);
      addBox(grp, 0.14, sy * 0.55, sz, -sx / 2 + 0.07, -sy * 0.12, 0, trim);
      addBox(grp, sx * 0.94, sy * 0.4, 0.12, 0, -sy * 0.25, 0, trim);
      return grp;
    }

    if (partKind === 'roof_slanted') {
      addShapeMesh(grp, slantedRoofGeo, sx, sy, sz, 0, 0, 0, primary);
      return grp;
    }

    if (partKind === 'roof_pyramid') {
      addShapeMesh(grp, pyramidGeo, sx, sy, sz, 0, 0, 0, primary);
      return grp;
    }

    if (partKind === 'stair') {
      const steps = 10;
      const stepH = sy / steps;
      const stepD = sz / steps;
      for (let i = 0; i < steps; i++) {
        const h = stepH * (i + 1);
        const z = -sz / 2 + stepD * (i + 0.5);
        addBox(grp, sx * 0.88, h * 0.22 + stepH * 0.9, stepD * 1.05, 0, -sy / 2 + h - stepH * 0.4, z, primary);
      }
      // Diagonal side stringers + posts
      addBox(grp, 0.12, sy * 0.96, sz * 0.16, -sx * 0.46, 0, sz * 0.4, trim);
      addBox(grp, 0.12, sy * 0.96, sz * 0.16, sx * 0.46, 0, sz * 0.4, trim);
      addBox(grp, 0.12, sy * 0.36, 0.16, -sx * 0.46, -sy * 0.32, -sz * 0.4, trim);
      addBox(grp, 0.12, sy * 0.36, 0.16, sx * 0.46, -sy * 0.32, -sz * 0.4, trim);
      return grp;
    }

    if (partKind === 'pillar') {
      addBox(grp, sx * 0.72, sy * 0.88, sz * 0.72, 0, 0, 0, primary);
      addBox(grp, sx, sy * 0.08, sz, 0, -sy / 2 + sy * 0.04, 0, trim);
      addBox(grp, sx, sy * 0.08, sz, 0, sy / 2 - sy * 0.04, 0, trim);
      return grp;
    }

    if (partKind === 'generator') {
      const bootMat = overrideMat ?? accentStoneDarkMat;
      const dynamoMat = overrideMat ?? accentYellowMat;
      const ceramicMat = overrideMat ?? materials.porcelain;
      const tipMat = overrideMat ?? accentMetalMat;
      // 3 dark tripod stabilizer legs gripping a bright yellow spherical dynamo core
      for (let i = 0; i < 3; i++) {
        const ang = (i / 3) * Math.PI * 2 + Math.PI / 6;
        const leg = addBox(
          grp,
          sx * 0.16,
          sy * 0.32,
          sz * 0.24,
          Math.cos(ang) * sx * 0.28,
          -sy / 2 + sy * 0.15,
          Math.sin(ang) * sz * 0.28,
          bootMat,
        );
        leg.rotation.y = -ang;
        const foot = addMesh(
          grp,
          unitCyl,
          sx * 0.2,
          sy * 0.07,
          sz * 0.2,
          Math.cos(ang) * sx * 0.35,
          -sy / 2 + sy * 0.035,
          Math.sin(ang) * sz * 0.35,
          bootMat,
        );
        void foot;
      }
      addMesh(grp, unitCyl, sx * 0.56, sy * 0.06, sz * 0.56, 0, -sy / 2 + sy * 0.18, 0, tipMat);
      // Yellow spherical generator dynamo + equatorial dark band + side vent hubs
      addMesh(grp, unitSphere, sx * 0.68, sy * 0.36, sz * 0.68, 0, -sy / 2 + sy * 0.32, 0, dynamoMat);
      addMesh(grp, unitThinTorus, sx * 0.69, sy * 0.2, sz * 0.69, 0, -sy / 2 + sy * 0.32, 0, bootMat);
      addMesh(grp, unitCyl, sx * 0.2, sy * 0.22, sz * 0.74, 0, -sy / 2 + sy * 0.32, 0, tipMat).rotation.x = Math.PI / 2;
      // Neck collar + 6 crisp porcelain ribbed insulator rings + chrome dome cap
      addMesh(grp, unitCyl, sx * 0.3, sy * 0.12, sz * 0.3, 0, -sy / 2 + sy * 0.52, 0, tipMat);
      addMesh(grp, unitCyl, sx * 0.14, sy * 0.42, sz * 0.14, 0, sy * 0.22, 0, tipMat);
      for (let i = 0; i < 6; i++) {
        const ry = -sy / 2 + sy * (0.58 + i * 0.06);
        const rw = sx * (0.38 - i * 0.015);
        addMesh(grp, unitTorus, rw, sy * 0.16, rw, 0, ry, 0, ceramicMat);
      }
      addMesh(grp, unitCyl, sx * 0.24, sy * 0.08, sz * 0.24, 0, sy * 0.44, 0, overrideMat ?? accentWhiteMat);
      addMesh(grp, unitSphere, sx * 0.22, sy * 0.1, sz * 0.22, 0, sy * 0.47, 0, overrideMat ?? materials.metal);
      return grp;
    }

    if (partKind === 'quarry_pit') {
      const oreMat = overrideMat
        ?? (idL.includes('copper') || idL.includes('ore')
          ? accentOreGoldMat
          : idL.includes('coal')
            ? accentOreCoalMat
            : idL.includes('sulfur')
              ? accentOreSulfurMat
              : idL.includes('quartz') || idL.includes('crystal')
                ? accentOreQuartzMat
                : accentStoneDarkMat);
      const frameMat = overrideMat ?? materials.wood_dark;
      const rimH = sy * 0.36;
      addBox(grp, sx * 0.94, rimH * 0.42, sz * 0.94, 0, -sy / 2 + rimH * 0.21, 0, overrideMat ?? materials.soil);
      // Perimeter crib walls + corner posts
      addBox(grp, sx, rimH, 0.24, 0, -sy / 2 + rimH * 0.5, sz / 2 - 0.12, frameMat);
      addBox(grp, sx, rimH, 0.24, 0, -sy / 2 + rimH * 0.5, -sz / 2 + 0.12, frameMat);
      addBox(grp, 0.24, rimH, sz, sx / 2 - 0.12, -sy / 2 + rimH * 0.5, 0, frameMat);
      addBox(grp, 0.24, rimH, sz, -sx / 2 + 0.12, -sy / 2 + rimH * 0.5, 0, frameMat);
      for (const px of [-sx / 2 + 0.16, sx / 2 - 0.16]) {
        for (const pz of [-sz / 2 + 0.16, sz / 2 - 0.16]) {
          addBox(grp, 0.28, rimH * 1.45, 0.28, px, -sy / 2 + rimH * 0.72, pz, frameMat);
        }
      }
      // Small wooden tool crate at corner
      addBox(grp, sx * 0.16, sy * 0.24, sz * 0.14, -sx * 0.32, -sy / 2 + rimH + sy * 0.08, sz * 0.3, overrideMat ?? materials.wood);
      // Sculpted jagged mineral mound
      const stones: Array<[number, number, number, number, number, number, number]> = [
        [0, 0.08, 0, 0.4, 0.62, 0.38, 0.3],
        [-0.22, -0.02, 0.12, 0.28, 0.48, 0.28, 1.1],
        [0.2, -0.04, -0.1, 0.3, 0.5, 0.26, 2.0],
        [0.14, -0.08, 0.18, 0.22, 0.38, 0.22, 0.8],
        [-0.16, -0.08, -0.18, 0.25, 0.4, 0.24, 1.7],
        [0.02, -0.1, -0.24, 0.24, 0.34, 0.22, 2.5],
        [-0.28, -0.12, -0.04, 0.2, 0.32, 0.2, 0.5],
      ];
      for (const [ox, oy, oz, rw, rh, rd, rotY] of stones) {
        const rock = addMesh(grp, unitRock, sx * rw, sy * rh, sz * rd, sx * ox, -sy / 2 + sy * (0.3 + oy), sz * oz, oreMat);
        rock.rotation.set(rotY * 0.5, rotY, rotY * 0.3);
      }
      return grp;
    }

    if (partKind === 'logging_site') {
      const logMat = overrideMat ?? materials.wood;
      const frameMat = overrideMat ?? materials.wood_dark;
      addBox(grp, sx, sy * 0.16, sz, 0, -sy / 2 + sy * 0.08, 0, frameMat);
      for (const bx of [-sx * 0.3, sx * 0.3]) {
        addBox(grp, 0.22, sy * 0.55, sz * 0.88, bx, -sy / 2 + sy * 0.34, 0, frameMat);
      }
      for (let row = 0; row < 2; row++) {
        for (let i = 0; i < 4 - row; i++) {
          const lz = -sz * 0.28 + i * sz * 0.19 + row * sz * 0.095;
          const m = addMesh(grp, unitCyl, sz * 0.17, sx * 0.78, sz * 0.17, 0, -sy / 2 + sy * (0.28 + row * 0.17), lz, logMat);
          m.rotation.z = Math.PI / 2;
        }
      }
      return grp;
    }

    if (partKind === 'hot_spring') {
      const rimMat = overrideMat ?? (idL.includes('spa3') || idL.includes('ancient') ? materials.wood : accentStoneDarkMat);
      const waterMat = overrideMat ?? accentWaterMat;
      // Ring of 10 fitted perimeter stones + inner stone basin + glowing steaming pool + lantern post
      for (let i = 0; i < 10; i++) {
        const ang = (i / 10) * Math.PI * 2;
        const r = Math.min(sx, sz) * 0.42;
        const boulder = addMesh(
          grp,
          unitRock,
          sx * 0.28,
          sy * (0.52 + (i % 3) * 0.08),
          sz * 0.26,
          Math.cos(ang) * r,
          -sy / 2 + sy * 0.26,
          Math.sin(ang) * r,
          rimMat,
        );
        boulder.rotation.y = ang;
      }
      addMesh(grp, unitCyl, sx * 0.82, sy * 0.32, sz * 0.82, 0, -sy / 2 + sy * 0.16, 0, rimMat);
      addMesh(grp, unitCyl, sx * 0.74, sy * 0.28, sz * 0.74, 0, -sy / 2 + sy * 0.32, 0, waterMat);
      addBox(grp, 0.16, sy * 0.96, 0.16, sx * 0.36, 0, -sz * 0.34, overrideMat ?? accentDarkWoodMat);
      addBox(grp, 0.3, sy * 0.24, 0.3, sx * 0.36, sy * 0.36, -sz * 0.34, overrideMat ?? accentWarmLightMat);
      addMesh(grp, unitCone, 0.44, sy * 0.16, 0.44, sx * 0.36, sy * 0.54, -sz * 0.34, overrideMat ?? accentDarkWoodMat);
      return grp;
    }

    if (partKind === 'pal_pod') {
      const goldMat = overrideMat ?? materials.gold_trim;
      const velvetMat = overrideMat ?? materials.velvet_crimson;
      const ivoryMat = overrideMat ?? materials.porcelain;
      // Curved cream & antique-gold bed cradle
      addBox(grp, sx * 0.88, sy * 0.14, sz * 0.9, 0, -sy / 2 + sy * 0.09, 0, ivoryMat);
      addBox(grp, sx * 0.94, sy * 0.08, sz * 0.95, 0, -sy / 2 + sy * 0.04, 0, goldMat);
      // Tufted crimson royal velvet mattress + headrest bolster
      addBox(grp, sx * 0.78, sy * 0.16, sz * 0.82, 0, -sy / 2 + sy * 0.2, 0, velvetMat);
      addMesh(grp, unitCyl, sx * 0.2, sx * 0.68, sx * 0.2, 0, -sy / 2 + sy * 0.28, -sz * 0.3, velvetMat).rotation.z =
        Math.PI / 2;
      // Sculpted brass headboard & curved footboard posts
      addBox(grp, sx * 0.88, sy * 0.28, sz * 0.06, 0, -sy / 2 + sy * 0.26, -sz * 0.44, goldMat);
      addBox(grp, sx * 0.88, sy * 0.2, sz * 0.06, 0, -sy / 2 + sy * 0.2, sz * 0.44, goldMat);
      for (const lx of [-sx * 0.42, sx * 0.42]) {
        for (const lz of [-sz * 0.44, sz * 0.44]) {
          addMesh(grp, unitCyl, sx * 0.07, sy * 0.36, sx * 0.07, lx, -sy / 2 + sy * 0.2, lz, goldMat);
        }
      }
      // Twin intersecting arched golden filigree canopy hoops + ornamental spire finial
      const archA = addMesh(grp, unitArch, sx * 0.88, sy * 0.82, sx * 0.88, 0, -sy / 2 + sy * 0.3, 0, goldMat);
      archA.rotation.y = Math.PI / 4;
      const archB = addMesh(grp, unitArch, sx * 0.88, sy * 0.82, sx * 0.88, 0, -sy / 2 + sy * 0.3, 0, goldMat);
      archB.rotation.y = -Math.PI / 4;
      // Top gold crown orb & spire
      addMesh(grp, unitCyl, sx * 0.14, sy * 0.08, sx * 0.14, 0, sy * 0.26, 0, goldMat);
      addMesh(grp, unitSphere, sx * 0.14, sy * 0.14, sx * 0.14, 0, sy * 0.34, 0, goldMat);
      addMesh(grp, unitCone, sx * 0.09, sy * 0.14, sx * 0.09, 0, sy * 0.43, 0, goldMat);
      return grp;
    }

    if (partKind === 'pal_bed') {
      const rimMat = overrideMat ?? (idL.includes('straw') || idL.includes('02') ? materials.thatch : accentPlushMat);
      const cushionMat =
        overrideMat ?? (idL.includes('fluffy') || idL.includes('large') ? materials.porcelain : materials.fabric);
      addMesh(grp, unitTorus, sx * 0.9, sy * 1.45, sz * 0.9, 0, -sy * 0.08, 0, rimMat);
      addMesh(grp, unitCyl, sx * 0.74, sy * 0.45, sz * 0.74, 0, -sy * 0.18, 0, cushionMat);
      return grp;
    }

    if (partKind === 'bed') {
      const frameMat = overrideMat ?? materials.wood_dark;
      const mattressMat = overrideMat ?? accentWhiteMat;
      const blanketMat = overrideMat ?? materials.fabric;
      addBox(grp, sx * 0.94, sy * 0.22, sz * 0.96, 0, -sy * 0.24, 0, frameMat);
      // 4 corner bedposts + headboard & footboard
      for (const lx of [-sx * 0.44, sx * 0.44]) {
        addBox(grp, 0.11, sy * 0.94, 0.11, lx, sy * 0.02, -sz * 0.45, frameMat);
        addBox(grp, 0.11, sy * 0.62, 0.11, lx, -sy * 0.14, sz * 0.45, frameMat);
      }
      addBox(grp, sx * 0.9, sy * 0.74, sz * 0.06, 0, sy * 0.04, -sz * 0.45, frameMat);
      addBox(grp, sx * 0.9, sy * 0.4, sz * 0.06, 0, -sy * 0.15, sz * 0.45, frameMat);
      addBox(grp, sx * 0.84, sy * 0.26, sz * 0.84, 0, -sy * 0.02, 0, mattressMat);
      addBox(grp, sx * 0.86, sy * 0.16, sz * 0.56, 0, sy * 0.09, sz * 0.13, blanketMat);
      addBox(grp, sx * 0.54, sy * 0.16, sz * 0.2, 0, sy * 0.14, -sz * 0.28, mattressMat);
      return grp;
    }

    if (partKind === 'furnace') {
      const isGigantic = idL.includes('blastfurnace4') || idL.includes('ancientblastfurnace') || idL.includes('blastfurnace3');
      if (isGigantic) {
        const steelMat = overrideMat ?? materials.metal;
        const darkMat = overrideMat ?? accentStoneDarkMat;
        const copperMat = overrideMat ?? accentCopperMat;
        const emberMat = overrideMat ?? materials.molten_core;
        // Heavy octagonal/cylindrical base pedestal with twin flared intake vents
        addMesh(grp, unitOctCyl, sx * 0.92, sy * 0.14, sz * 0.92, 0, -sy / 2 + sy * 0.07, 0, darkMat);
        addMesh(grp, unitCyl, sx * 0.82, sy * 0.16, sz * 0.82, 0, -sy / 2 + sy * 0.2, 0, steelMat);
        // Bottom glowing furnace exhaust ports on four sides
        for (const ang of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
          const vent = addBox(
            grp,
            sx * 0.34,
            sy * 0.12,
            sz * 0.16,
            Math.cos(ang) * sx * 0.38,
            -sy / 2 + sy * 0.16,
            Math.sin(ang) * sz * 0.38,
            copperMat,
          );
          vent.rotation.y = -ang;
        }
        // Twin protruding side pipe ducts
        for (const side of [-1, 1]) {
          addMesh(grp, unitCyl, sx * 0.18, sy * 0.52, sx * 0.18, side * sx * 0.41, -sy * 0.04, 0, darkMat);
          addBox(grp, sx * 0.14, sy * 0.14, sz * 0.28, side * sx * 0.36, -sy * 0.24, 0, copperMat);
        }
        // Tall main steel cylinder body + copper hazard ring + upper dark crown collar
        addMesh(grp, unitCyl, sx * 0.72, sy * 0.62, sz * 0.72, 0, sy * 0.05, 0, steelMat);
        addMesh(grp, unitTorus, sx * 0.74, sy * 0.08, sz * 0.74, 0, -sy * 0.18, 0, copperMat);
        addMesh(grp, unitTorus, sx * 0.75, sy * 0.09, sz * 0.75, 0, sy * 0.08, 0, darkMat);
        addMesh(grp, unitCyl, sx * 0.8, sy * 0.16, sz * 0.8, 0, sy * 0.38, 0, darkMat);
        addMesh(grp, unitTorus, sx * 0.82, sy * 0.12, sz * 0.82, 0, sy * 0.45, 0, darkMat);
        // Incandescent molten core disc nested in the furnace throat + iron cross-grate bars
        addMesh(grp, unitCyl, sx * 0.62, sy * 0.05, sz * 0.62, 0, sy * 0.43, 0, emberMat);
        for (const off of [-0.16, 0, 0.16]) {
          addBox(grp, sx * 0.6, sy * 0.025, 0.07, 0, sy * 0.465, sz * off, darkMat);
          addBox(grp, 0.07, sy * 0.025, sz * 0.6, sx * off, sy * 0.465, 0, darkMat);
        }
        return grp;
      }

      const bodyMat = overrideMat ?? (idL.includes('electric') || idL.includes('ancient') ? materials.metal : materials.stone);
      addBox(grp, sx * 0.88, sy * 0.54, sz * 0.82, 0, -sy * 0.22, 0, bodyMat);
      addMesh(grp, unitCyl, sx * 0.42, sy * 0.52, sz * 0.42, 0, sy * 0.26, -sz * 0.12, overrideMat ?? accentMetalMat);
      addMesh(grp, unitTorus, sx * 0.45, sy * 0.16, sz * 0.45, 0, sy * 0.48, -sz * 0.12, overrideMat ?? accentMetalMat);
      addBox(grp, sx * 0.36, sy * 0.26, sz * 0.14, 0, -sy * 0.28, sz * 0.38, overrideMat ?? materials.molten_core);
      return grp;
    }

    if (partKind === 'radar_dish') {
      const padMat = overrideMat ?? materials.circuit_pad;
      const pylonMat = overrideMat ?? materials.slate_metal;
      const dishMat = overrideMat ?? accentStoneDarkMat;
      const glowCyan = overrideMat ?? accentGlowCyanMat;
      // Stepped armored tech base pad etched with glowing cyan circuits
      addBox(grp, sx, sy * 0.07, sz, 0, -sy / 2 + sy * 0.035, 0, trim);
      addBox(grp, sx * 0.94, sy * 0.08, sz * 0.94, 0, -sy / 2 + sy * 0.095, 0, padMat);
      // Heavy tapered slate-metal support tower
      addMesh(grp, unitFrustum, sx * 0.42, sy * 0.42, sz * 0.38, 0, -sy / 2 + sy * 0.33, -sz * 0.08, pylonMat);
      addBox(grp, sx * 0.14, sy * 0.24, sz * 0.26, -sx * 0.12, -sy / 2 + sy * 0.24, sz * 0.02, glowCyan);
      addBox(grp, sx * 0.14, sy * 0.24, sz * 0.26, sx * 0.12, -sy / 2 + sy * 0.24, sz * 0.02, glowCyan);
      // Tilted concave parabolic radar dish + glowing cyan rim + tripod feed horn
      const dishMount = new THREE.Group();
      dishMount.position.set(0, sy * 0.08, 0);
      dishMount.rotation.x = 0.72;
      dishMount.rotation.z = -0.18;
      const dishScale = Math.min(sx, sz) * 0.78;
      addShapeMesh(dishMount, dishGeo, dishScale, dishScale, dishScale, 0, 0, 0, dishMat);
      addMesh(dishMount, unitThinTorus, dishScale * 0.98, dishScale * 0.55, dishScale * 0.98, 0, dishScale * 0.25, 0, glowCyan);
      addMesh(dishMount, unitThinTorus, dishScale * 0.6, dishScale * 0.4, dishScale * 0.6, 0, dishScale * 0.11, 0, glowCyan);
      // Central feed horn + 3 tripod support struts
      addMesh(dishMount, unitCone, dishScale * 0.14, dishScale * 0.22, dishScale * 0.14, 0, dishScale * 0.42, 0, pylonMat).rotation.x =
        Math.PI;
      for (let i = 0; i < 3; i++) {
        const ang = (i / 3) * Math.PI * 2;
        const strut = addBox(
          dishMount,
          0.06,
          dishScale * 0.36,
          0.06,
          Math.cos(ang) * dishScale * 0.22,
          dishScale * 0.27,
          Math.sin(ang) * dishScale * 0.22,
          pylonMat,
        );
        strut.rotation.z = Math.cos(ang) * 0.68;
        strut.rotation.x = -Math.sin(ang) * 0.68;
      }
      grp.add(dishMount);
      return grp;
    }

    if (partKind === 'display_case') {
      const darkBase = overrideMat ?? accentStoneDarkMat;
      const glowCyan = overrideMat ?? accentGlowCyanMat;
      // Sleek obsidian chamfered pedestal base with cyan under-glow & holographic platform ring
      addBox(grp, sx * 0.96, sy * 0.09, sz * 0.96, 0, -sy / 2 + sy * 0.045, 0, darkBase);
      addBox(grp, sx * 0.98, sy * 0.025, sz * 0.98, 0, -sy / 2 + sy * 0.095, 0, glowCyan);
      addBox(grp, sx * 0.86, sy * 0.14, sz * 0.86, 0, -sy / 2 + sy * 0.17, 0, overrideMat ?? materials.slate_metal);
      addMesh(grp, unitThinTorus, sx * 0.62, sy * 0.06, sz * 0.62, 0, -sy / 2 + sy * 0.25, 0, glowCyan);
      // Clear tinted glass vitrine enclosure with slim metallic edge trim
      addBox(grp, sx * 0.78, sy * 0.66, sz * 0.78, 0, sy * 0.1, 0, glass);
      addBox(grp, sx * 0.8, sy * 0.03, sz * 0.8, 0, sy * 0.44, 0, overrideMat ?? materials.metal);
      return grp;
    }

    if (partKind === 'shelf') {
      const frameMat = overrideMat ?? materials.wood_dark;
      const shelfMat = overrideMat ?? materials.wood;
      // Vertical bookcase frame, back panel & 4 shelves with colorful props
      addBox(grp, sx, sy, sz * 0.14, 0, 0, -sz * 0.42, frameMat);
      addBox(grp, sx * 0.08, sy, sz * 0.96, -sx * 0.46, 0, 0, frameMat);
      addBox(grp, sx * 0.08, sy, sz * 0.96, sx * 0.46, 0, 0, frameMat);
      for (let i = 0; i < 4; i++) {
        const y = -sy / 2 + sy * (0.06 + i * 0.29);
        addBox(grp, sx * 0.92, sy * 0.06, sz * 0.94, 0, y, 0, shelfMat);
      }
      addBox(grp, sx, sy * 0.07, sz, 0, sy / 2 - sy * 0.035, 0, frameMat);
      // Small tucked books / storage pots on inner shelves
      addBox(grp, sx * 0.18, sy * 0.18, sz * 0.56, -sx * 0.22, -sy * 0.27, 0.02, overrideMat ?? accentBerryMat);
      addBox(grp, sx * 0.14, sy * 0.2, sz * 0.52, -sx * 0.02, -sy * 0.26, 0.02, overrideMat ?? materials.slate_metal);
      addBox(grp, sx * 0.24, sy * 0.14, sz * 0.54, sx * 0.2, sy * 0.04, 0.02, overrideMat ?? materials.wood_crate);
      return grp;
    }

    if (partKind === 'stove') {
      addBox(grp, sx, sy * 0.56, sz, 0, -sy * 0.22, 0, overrideMat ?? materials.stone);
      addMesh(grp, unitCyl, sx * 0.34, sy * 0.28, sz * 0.34, -sx * 0.18, sy * 0.16, 0, overrideMat ?? accentMetalMat);
      addMesh(grp, unitCyl, sx * 0.24, sy * 0.2, sz * 0.24, sx * 0.2, sy * 0.12, 0, overrideMat ?? accentEmberMat);
      addMesh(grp, unitCyl, sx * 0.18, sy * 0.46, sx * 0.18, sx * 0.26, sy * 0.28, -sz * 0.22, overrideMat ?? accentMetalMat);
      return grp;
    }

    if (partKind === 'assembly_line') {
      addBox(grp, sx, sy * 0.34, sz * 0.74, 0, -sy * 0.12, 0, overrideMat ?? materials.metal);
      addBox(grp, sx * 0.94, sy * 0.1, sz * 0.54, 0, sy * 0.08, 0, overrideMat ?? accentStoneDarkMat);
      for (const lx of [-sx * 0.32, sx * 0.32]) {
        addBox(grp, 0.14, sy * 0.62, sz * 0.86, lx, sy * 0.14, 0, overrideMat ?? accentMetalMat);
      }
      addBox(grp, sx * 0.74, 0.14, sz * 0.86, 0, sy * 0.44, 0, overrideMat ?? accentYellowMat);
      addBox(grp, sx * 0.16, sy * 0.44, sz * 0.28, sx * 0.44, 0, sz * 0.42, overrideMat ?? accentGlowCyanMat);
      return grp;
    }

    if (partKind === 'statue') {
      const mat = overrideMat ?? materials.stone;
      addBox(grp, sx * 0.92, sy * 0.18, sz * 0.92, 0, -sy / 2 + sy * 0.09, 0, mat);
      addBox(grp, sx * 0.68, sy * 0.16, sz * 0.68, 0, -sy / 2 + sy * 0.26, 0, mat);
      addMesh(grp, unitCone, sx * 0.5, sy * 0.64, sz * 0.42, 0, sy * 0.08, 0, mat);
      addBox(grp, sx * 0.98, sy * 0.14, sz * 0.18, 0, sy * 0.18, 0, mat);
      addMesh(grp, unitSphere, sx * 0.22, sx * 0.22, sx * 0.22, 0, sy * 0.42, 0, overrideMat ?? accentGlowCyanMat);
      return grp;
    }

    if (partKind === 'table') {
      const mat = overrideMat ?? materials.wood;
      const topH = sy * 0.14;
      addMesh(grp, unitCyl, sx * 0.98, topH, sz * 0.98, 0, sy * 0.24, 0, mat);
      addMesh(grp, unitCyl, sx * 0.2, sy * 0.68, sz * 0.2, 0, -sy * 0.12, 0, trim);
      addMesh(grp, unitCyl, sx * 0.58, sy * 0.1, sz * 0.58, 0, -sy * 0.44, 0, trim);
      // Tableware & berries (matching bottom center of screenshot!)
      addMesh(grp, unitCyl, sx * 0.22, sy * 0.16, sz * 0.22, -sx * 0.16, sy * 0.36, sz * 0.1, mat);
      addMesh(grp, unitSphere, sx * 0.14, sx * 0.14, sx * 0.14, -sx * 0.16, sy * 0.42, sz * 0.1, overrideMat ?? accentBerryMat);
      addMesh(grp, unitCyl, sx * 0.14, sy * 0.28, sz * 0.14, sx * 0.18, sy * 0.42, -sz * 0.08, overrideMat ?? accentCopperMat);
      addMesh(grp, unitCyl, sx * 0.18, sy * 0.06, sz * 0.18, sx * 0.12, sy * 0.33, sz * 0.2, overrideMat ?? accentWhiteMat);
      return grp;
    }

    if (partKind === 'campfire') {
      const stoneMat = overrideMat ?? accentStoneDarkMat;
      for (let i = 0; i < 7; i++) {
        const ang = (i / 7) * Math.PI * 2;
        addMesh(grp, unitRock, sx * 0.24, sy * 0.34, sz * 0.24, Math.cos(ang) * sx * 0.34, -sy * 0.3, Math.sin(ang) * sz * 0.34, stoneMat);
      }
      addBox(grp, sx * 0.52, sy * 0.14, sz * 0.14, 0, -sy * 0.22, 0, overrideMat ?? materials.wood_dark);
      addMesh(grp, unitCone, sx * 0.38, sy * 0.84, sz * 0.38, 0, sy * 0.05, 0, overrideMat ?? accentEmberMat);
      return grp;
    }

    if (partKind === 'egg_incubator') {
      addMesh(grp, unitCyl, sx * 0.8, sy * 0.28, sz * 0.8, 0, -sy / 2 + sy * 0.14, 0, overrideMat ?? materials.stone);
      addMesh(grp, unitCyl, sx * 0.62, sy * 0.62, sz * 0.62, 0, sy * 0.1, 0, glass);
      addMesh(grp, unitSphere, sx * 0.36, sy * 0.44, sz * 0.36, 0, sy * 0.06, 0, overrideMat ?? accentWarmLightMat);
      return grp;
    }

    if (partKind === 'feed_box') {
      addBox(grp, sx, sy * 0.72, sz, 0, -sy * 0.14, 0, overrideMat ?? materials.wood);
      addBox(grp, sx * 0.86, sy * 0.28, sz * 0.76, 0, sy * 0.2, 0, overrideMat ?? accentBerryMat);
      return grp;
    }

    if (partKind === 'turret') {
      addMesh(grp, unitCyl, sx * 0.76, sy * 0.2, sz * 0.76, 0, -sy / 2 + sy * 0.1, 0, overrideMat ?? accentStoneDarkMat);
      addBox(grp, sx * 0.86, sy * 0.36, sz * 0.26, 0, -sy * 0.18, sz * 0.24, overrideMat ?? materials.wood);
      addBox(grp, sx * 0.22, sy * 0.56, sz * 0.22, 0, -sy * 0.04, 0, overrideMat ?? accentMetalMat);
      addBox(grp, sx * 0.36, sy * 0.26, sz * 0.74, 0, sy * 0.24, sz * 0.1, overrideMat ?? materials.metal);
      return grp;
    }

    if (partKind === 'storage') {
      const isIronSafe =
        idL.includes('box01_iron') ||
        idL.includes('box02_iron') ||
        idL.includes('toolbox') ||
        idL.includes('locker') ||
        idL.includes('safe');
      const isGuildChest = idL.includes('guildchest');

      if (isIronSafe) {
        const safeMat = overrideMat ?? materials.slate_metal;
        const darkTrim = overrideMat ?? accentStoneDarkMat;
        // Heavy industrial slate-blue safe / locker with beveled door frame & chrome handle
        addBox(grp, sx, sy * 0.96, sz * 0.96, 0, -sy * 0.02, 0, safeMat);
        addBox(grp, sx * 1.03, sy * 0.08, sz * 1.02, 0, sy * 0.46, 0, safeMat);
        addBox(grp, sx * 1.02, sy * 0.06, sz * 1.02, 0, -sy * 0.47, 0, darkTrim);
        // Door recessed reveal + bezel bars
        addBox(grp, sx * 0.84, sy * 0.78, sz * 0.1, 0, 0, sz * 0.46, safeMat);
        addBox(grp, sx * 0.08, sy * 0.22, sz * 0.12, sx * 0.28, sy * 0.05, sz * 0.5, overrideMat ?? materials.metal);
        addMesh(grp, unitCyl, sx * 0.12, sz * 0.1, sx * 0.12, -sx * 0.12, sy * 0.14, sz * 0.5, overrideMat ?? materials.metal).rotation.x =
          Math.PI / 2;
        return grp;
      }

      if (isGuildChest) {
        const chestMat = overrideMat ?? materials.slate_metal;
        const brassMat = overrideMat ?? materials.gold_trim;
        addBox(grp, sx * 0.96, sy * 0.62, sz * 0.92, 0, -sy * 0.19, 0, chestMat);
        addBox(grp, sx * 1.02, sy * 0.34, sz * 0.98, 0, sy * 0.27, 0, chestMat);
        addBox(grp, sx * 0.09, sy * 0.94, sz * 1.02, -sx * 0.34, 0, 0, brassMat);
        addBox(grp, sx * 0.09, sy * 0.94, sz * 1.02, sx * 0.34, 0, 0, brassMat);
        addBox(grp, sx * 0.18, sy * 0.22, sz * 0.14, 0, sy * 0.08, sz * 0.48, overrideMat ?? accentGlowCyanMat);
        return grp;
      }

      // Framed hardwood crate (Box_Wood, ItemChest*) matching oak crates in screenshot
      const crateMat = overrideMat ?? materials.wood_crate;
      const frameMat = overrideMat ?? materials.wood_dark;
      addBox(grp, sx * 0.92, sy * 0.92, sz * 0.92, 0, 0, 0, crateMat);
      // Raised corner posts & top/bottom frame battens
      for (const lx of [-sx * 0.44, sx * 0.44]) {
        for (const lz of [-sz * 0.44, sz * 0.44]) {
          addBox(grp, sx * 0.11, sy, sz * 0.11, lx, 0, lz, frameMat);
        }
      }
      addBox(grp, sx, sy * 0.11, sz, 0, sy * 0.445, 0, frameMat);
      addBox(grp, sx, sy * 0.11, sz, 0, -sy * 0.445, 0, frameMat);
      addBox(grp, sx * 0.14, sy * 0.16, sz * 0.12, 0, sy * 0.14, sz * 0.47, overrideMat ?? accentMetalMat);
      return grp;
    }

    if (partKind === 'refrigerator') {
      addBox(grp, sx, sy, sz, 0, 0, 0, overrideMat ?? materials.porcelain);
      addBox(grp, sx * 0.92, sy * 0.03, sz * 1.05, 0, sy * 0.16, 0, trim);
      addBox(grp, sx * 0.07, sy * 0.24, sz * 0.12, sx * 0.32, sy * 0.32, sz * 0.5, overrideMat ?? accentMetalMat);
      addBox(grp, sx * 0.07, sy * 0.32, sz * 0.12, sx * 0.32, -sy * 0.08, sz * 0.5, overrideMat ?? accentMetalMat);
      return grp;
    }

    if (partKind === 'palbox') {
      const chMat = overrideMat ?? materials.slate_metal;
      const glowCyan = overrideMat ?? accentGlowCyanMat;
      // Sleek console chassis + radiator vents + holographic cyan vertical display panel
      addBox(grp, sx * 0.86, sy * 0.14, sz * 0.72, 0, -sy / 2 + sy * 0.07, 0, overrideMat ?? accentStoneDarkMat);
      addBox(grp, sx * 0.68, sy * 0.38, sz * 0.44, 0, -sy / 2 + sy * 0.32, 0, chMat);
      addBox(grp, sx * 0.74, sy * 0.06, sz * 0.32, 0, -sy / 2 + sy * 0.46, 0, glowCyan);
      // Tall angled holographic glass screen bordered in brushed silver
      const screenFrame = new THREE.Group();
      screenFrame.position.set(0, sy * 0.16, 0);
      addBox(screenFrame, sx * 0.74, sy * 0.48, sz * 0.06, 0, 0, 0, overrideMat ?? glass);
      addBox(screenFrame, sx * 0.78, sy * 0.04, sz * 0.09, 0, sy * 0.24, 0, overrideMat ?? materials.metal);
      addBox(screenFrame, sx * 0.78, sy * 0.04, sz * 0.09, 0, -sy * 0.24, 0, overrideMat ?? materials.metal);
      addBox(screenFrame, sx * 0.04, sy * 0.48, sz * 0.09, -sx * 0.37, 0, 0, overrideMat ?? materials.metal);
      addBox(screenFrame, sx * 0.04, sy * 0.48, sz * 0.09, sx * 0.37, 0, 0, overrideMat ?? materials.metal);
      addMesh(screenFrame, unitThinTorus, sx * 0.26, sy * 0.12, sx * 0.26, 0, 0, 0, glowCyan).rotation.x = Math.PI / 2;
      grp.add(screenFrame);
      return grp;
    }

    if (partKind === 'farm') {
      const borderH = sy * 0.72;
      addBox(grp, sx, borderH, sz, 0, -sy / 2 + borderH / 2, 0, primary);
      addBox(grp, sx * 0.9, sy * 0.45, sz * 0.9, 0, -sy * 0.08, 0, overrideMat ?? materials.soil);
      const cropMat = overrideMat ?? accentLeafMat;
      for (let r = -1; r <= 1; r++) {
        addBox(grp, sx * 0.78, sy * 0.26, sz * 0.14, 0, sy * 0.16, r * sz * 0.24, cropMat);
      }
      if (idL.includes('berr') || idL.includes('tomato')) {
        for (let r = -1; r <= 1; r++) {
          addMesh(grp, unitSphere, 0.24, 0.24, 0.24, r * sx * 0.22, sy * 0.32, 0, overrideMat ?? accentBerryMat);
        }
      }
      return grp;
    }

    if (partKind === 'lamp') {
      addMesh(grp, unitCyl, Math.min(0.18, sx * 0.24), sy * 0.78, Math.min(0.18, sz * 0.24), 0, -sy * 0.11, 0, trim);
      addBox(grp, sx * 0.65, sy * 0.08, sz * 0.65, 0, -sy / 2 + sy * 0.04, 0, trim);
      addMesh(grp, unitSphere, sx * 0.55, sx * 0.55, sx * 0.55, 0, sy * 0.34, 0, overrideMat ?? accentWarmLightMat);
      return grp;
    }

    if (partKind === 'workstation') {
      const legH = sy * 0.48;
      const topH = sy * 0.14;
      const legW = Math.min(0.18, sx * 0.09);
      for (const lx of [-sx * 0.42, sx * 0.42]) {
        for (const lz of [-sz * 0.38, sz * 0.38]) {
          addBox(grp, legW, legH, legW, lx, -sy / 2 + legH / 2, lz, trim);
        }
      }
      addBox(grp, sx, topH, sz, 0, -sy / 2 + legH + topH / 2, 0, primary);
      addBox(grp, sx * 0.88, sy * 0.34, sz * 0.26, 0, sy * 0.24, -sz * 0.32, primary);
      addBox(grp, sx * 0.24, sy * 0.14, sz * 0.22, -sx * 0.24, sy * 0.12, sz * 0.12, overrideMat ?? accentMetalMat);
      addMesh(grp, unitCyl, sx * 0.14, sy * 0.2, sx * 0.14, sx * 0.22, sy * 0.15, sz * 0.14, overrideMat ?? accentCopperMat);
      return grp;
    }

    addBox(grp, sx * 0.96, sy * 0.88, sz * 0.96, 0, sy * 0.06, 0, primary);
    addBox(grp, sx, sy * 0.14, sz, 0, -sy / 2 + sy * 0.07, 0, trim);
    return grp;
  };

  const dispose = () => {
    textures.forEach((t) => t.dispose());
    geometries.forEach((g) => g.dispose());
    allMats.forEach((m) => m.dispose());
  };

  return {
    materials,
    collisionMat,
    collisionFillMat,
    collisionLineMat,
    outOfRangeLineMat,
    selectedLineMat,
    ghostLineOkMat,
    ghostLineBadMat,
    ghostTintOkMat,
    ghostTintWarnMat,
    ghostTintBadMat,
    upperFloorGhostMat,
    accentDarkWoodMat,
    accentMetalMat,
    accentGlowCyanMat,
    accentWarmLightMat,
    soilMat: materials.soil,
    glassPaneMat: materials.glass,
    createObject,
    dispose,
  };
}

export function formatBuildableDisplayName(id: string): string {
  return id
    .replace(/^EPalMapObject\w*::/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function resolveBuildingVisualProfile(
  buildingId: string | undefined | null,
  fallbackCategory: BlueprintItemCategory,
  label: string,
  catalog?: Map<string, BuildingCatalogEntry> | null,
): BuildingVisualProfile {
  const id = (buildingId || label || 'Structure').trim();
  const idLower = id.toLowerCase();
  const entry = getBuildingCatalogEntry(id, catalog);
  const subCategory = classifyBuildingSubCategory(id, fallbackCategory, label, catalog);
  const matType = (entry?.material_type || '').toLowerCase();
  const matSub = (entry?.material_sub_type || '').toLowerCase();

  let texKey: BuildingTextureKey = 'wood_dark';
  if (idLower.includes('palbox') || idLower.includes('pal_box')) {
    texKey = 'palbox';
  } else if (idLower.includes('expedition') || idLower.includes('monitor') || idLower === 'lab') {
    texKey = 'circuit_pad';
  } else if (idLower.includes('box01_iron') || idLower.includes('box02_iron') || idLower.includes('toolbox') || idLower.includes('guildchest')) {
    texKey = 'slate_metal';
  } else if (idLower.includes('box_wood') || idLower.includes('itemchest')) {
    texKey = 'wood_crate';
  } else if (idLower.includes('medicalpalbed_05') || idLower.includes('palpod') || idLower.includes('medicalpalbed_04') || idLower.includes('ancient_medicalpalbed')) {
    texKey = 'velvet_crimson';
  } else if (idLower.includes('glass') || matSub.includes('glass')) {
    texKey = 'glass';
  } else if (idLower.includes('ancient') || idLower.includes('sf_') || matSub.includes('cyber')) {
    texKey = 'ancient';
  } else if (
    idLower.includes('iron') ||
    idLower.includes('metal') ||
    idLower.includes('steel') ||
    idLower.includes('electric') ||
    idLower.includes('conveyor') ||
    idLower.includes('generator') ||
    idLower.includes('cooler') ||
    idLower.includes('refrigerator') ||
    idLower.includes('factory') ||
    idLower.includes('furnace') ||
    matType.includes('iron') ||
    matType.includes('metal')
  ) {
    texKey = 'metal';
  } else if (
    idLower.includes('stone') ||
    idLower.includes('brick') ||
    idLower.includes('concrete') ||
    idLower.includes('castle') ||
    idLower.includes('quarry') ||
    idLower.includes('statue') ||
    matType.includes('stone')
  ) {
    texKey = 'stone';
  } else if (idLower.includes('straw') || idLower.includes('thatch') || idLower.includes('hay')) {
    texKey = 'thatch';
  } else if (idLower.includes('bed') || idLower.includes('rug') || idLower.includes('carpet') || idLower.includes('sofa')) {
    texKey = 'fabric';
  } else if (subCategory === 'farm') {
    texKey = 'wood';
  } else if (idLower.includes('wood') || matType.includes('wood')) {
    texKey = subCategory === 'foundation' || subCategory === 'roof' || subCategory === 'stair' ? 'wood_dark' : 'wood';
  } else if (subCategory === 'storage') {
    texKey = 'wood_crate';
  } else if (subCategory === 'workstation') {
    texKey = 'metal';
  }

  let partKind: BuildingPartKind = 'decor';
  if (idLower.includes('palbox') || idLower.includes('pal_box')) {
    partKind = 'palbox';
  } else if (idLower.includes('expedition') || idLower.includes('monitor') || idLower === 'lab') {
    partKind = 'radar_dish';
  } else if (idLower.includes('displaycharacter') || idLower.includes('weapondisplay')) {
    partKind = 'display_case';
  } else if (idLower.includes('shelf')) {
    partKind = 'shelf';
  } else if (idLower.includes('electricgenerator') || idLower.includes('generator')) {
    partKind = 'generator';
  } else if (idLower.includes('deforest') || idLower.includes('logging')) {
    partKind = 'logging_site';
  } else if (
    idLower.includes('stonepit') ||
    idLower.includes('copperpit') ||
    idLower.includes('coalpit') ||
    idLower.includes('sulfurpit') ||
    idLower.includes('crystalpit') ||
    idLower.includes('manganesepit') ||
    idLower.includes('quartzpit') ||
    idLower.includes('orepit') ||
    idLower.includes('quarry')
  ) {
    partKind = 'quarry_pit';
  } else if (idLower.includes('spa') || idLower.includes('hotspring')) {
    partKind = 'hot_spring';
  } else if (idLower.includes('hatchingpalegg') || idLower.includes('incubator')) {
    partKind = 'egg_incubator';
  } else if (idLower.includes('palfoodbox') || idLower.includes('feedbox')) {
    partKind = 'feed_box';
  } else if (idLower.includes('campfire') || idLower.includes('firestand')) {
    partKind = 'campfire';
  } else if (idLower.includes('blastfurnace') || idLower.includes('furnace')) {
    partKind = 'furnace';
  } else if (idLower.includes('cookingstove') || idLower.includes('kitchen')) {
    partKind = 'stove';
  } else if (idLower.includes('factory_') || idLower.includes('conveyor') || idLower.includes('assembly')) {
    partKind = 'assembly_line';
  } else if (idLower.includes('statue')) {
    partKind = 'statue';
  } else if (idLower.includes('defense') && (idLower.includes('gun') || idLower.includes('bow') || idLower.includes('missile') || idLower.includes('turret') || idLower.includes('wait'))) {
    partKind = 'turret';
  } else if (idLower.includes('refrigerator') || idLower.includes('coolerbox') || idLower.includes('electriccooler')) {
    partKind = 'refrigerator';
  } else if (subCategory === 'storage') {
    partKind = 'storage';
  } else if (idLower.includes('stair') || idLower.includes('ramp') || idLower.includes('ladder')) {
    partKind = 'stair';
  } else if (idLower.includes('pillar') || idLower.includes('column')) {
    partKind = 'pillar';
  } else if (idLower.includes('fence') || idLower.includes('barricade')) {
    partKind = 'fence';
  } else if (idLower.includes('window') && idLower.includes('wall')) {
    partKind = 'window_wall';
  } else if ((idLower.includes('door') || idLower.includes('gate')) && (idLower.includes('wall') || idLower.includes('gate'))) {
    partKind = 'door_wall';
  } else if (idLower.includes('triangle') && idLower.includes('wall')) {
    partKind = 'triangle_wall';
  } else if (idLower.includes('triangle') && (idLower.includes('foundation') || idLower.includes('floor'))) {
    partKind = 'foundation_tri';
  } else if (idLower.includes('pyramid') && idLower.includes('roof')) {
    partKind = 'roof_pyramid';
  } else if ((idLower.includes('slanted') || idLower.includes('sloped')) && idLower.includes('roof')) {
    partKind = 'roof_slanted';
  } else if (subCategory === 'roof') {
    partKind = 'roof_flat';
  } else if (subCategory === 'foundation') {
    partKind = 'foundation';
  } else if (subCategory === 'wall') {
    partKind = 'wall';
  } else if (subCategory === 'farm') {
    partKind = 'farm';
  } else if (idLower.includes('medicalpalbed_05') || idLower.includes('palpod') || idLower.includes('medicalpalbed_04') || idLower.includes('ancient_medicalpalbed')) {
    partKind = 'pal_pod';
  } else if (idLower.includes('medicalpalbed') || idLower.includes('palbed') || (idLower.includes('bed') && idLower.includes('pal'))) {
    partKind = 'pal_bed';
  } else if (idLower.includes('bed')) {
    partKind = 'bed';
  } else if (idLower.includes('table') || idLower.includes('desk')) {
    partKind = 'table';
  } else if (idLower.includes('lamp') || idLower.includes('lantern') || idLower.includes('torch') || idLower.includes('light') || idLower.includes('candle')) {
    partKind = 'lamp';
  } else if (subCategory === 'workstation') {
    partKind = 'workstation';
  }

  return {
    texKey,
    partKind,
    subCategory,
    displayName: formatBuildableDisplayName(id),
  };
}
