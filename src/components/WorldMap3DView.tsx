import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  ChevronDown,
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  Maximize2,
  Minus,
  Plus,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
  Lock,
  Unlock,
} from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { WorldSaveState } from '../types/palstudio';
import { resolveEntityAsset } from '../utils/assetResolver';
import {
  MAP_AREAS,
  TERRAIN_2D_RELIEF_SCALE,
  TERRAIN_3D_RELIEF_SCALE,
  TERRAIN_SEGMENTS,
  WORLD_SPAN,
  elevationMetersToBaseHeight,
  gameToWorld,
  getAreaMetersToScene,
  sampleDemGridHeightBilinear,
  sampleDemPixelsBilinearMeters,
  sceneXZToWorld,
  sceneYToUnrealZ,
  worldToGame,
  worldToSceneXZ,
  worldZToSceneY,
  type MapArea,
} from '../utils/worldMapCoords';
import {
  buildProceduralPal3D,
  loadMapObjectGlbClone,
  type ProceduralPalHandle,
} from '../utils/proceduralPal3D';
import {
  MapBaseBlueprintPanel,
  type BlueprintPanelTab,
  type MapBaseInfo,
  type PlacementRequest,
} from './MapBaseBlueprintPanel';

// Verified PalStudio map icon assets
const MAP_ICONS = {
  origin: '/assets/items/t_compass_icon_normal.webp',
  player: '/assets/items/t_icon_compass_11.webp',
  base: '/assets/items/t_icon_compass_camp.webp',
  labels: '/assets/items/t_icon_buildobject_signboard.webp',
  fastTravel: '/assets/items/t_icon_compass_ftunlockmap.webp',
  watchtower: '/assets/items/t_icon_compass_fttower.webp',
  towerBoss: '/assets/items/t_icon_compass_tower.webp',
  dungeon: '/assets/items/t_icon_compass_dungeon.webp',
  relic: '/assets/items/t_icon_compass_relic.webp',
  journal: '/assets/items/t_itemicon_consume_technologybook_g1.webp',
  skillFruit: '/assets/items/t_icon_compass_09.webp',
  peach: '/assets/items/t_itemicon_consume_affectionfruit_01.webp',
  alphaPal: '/assets/items/t_anubis_icon_normal.webp',
  boss: '/assets/items/t_icon_compass_06.webp',
  predator: '/assets/items/t_predator_icon_normal.webp',
  bounty: '/assets/items/t_icon_compass_bounty.webp',
  camp: '/assets/items/t_icon_camp.webp',
} as const;

function AncientRuinsChevronIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} shrink-0`} aria-hidden="true">
      <path
        d="M14.5 5.5 7 12l7.5 6.5M20 5.5 12.5 12l7.5 6.5"
        fill="none"
        stroke="#f8fafc"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14.5 5.5 7 12l7.5 6.5M20 5.5 12.5 12l7.5 6.5"
        fill="none"
        stroke="#c026d3"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function normalizeFlagId(id: string): string {
  return id.trim().toLowerCase().replace(/-/g, '');
}

interface DataSpawnerPoint {
  class: string;
  name: string;
  x: number;
  y: number;
  z: number;
  instance_id: string;
}

interface WorldPoiData {
  fastTravel: {
    key: string;
    id: string;
    name: string;
    kind: 'fast_travel' | 'watchtower';
    x: number;
    y: number;
    z: number;
  }[];
  towers: { key: string; name: string; bossType: string; x: number; y: number; z: number }[];
  bosses: {
    spawnerId: string;
    characterId: string;
    level: number;
    spawnType: string;
    x: number;
    y: number;
    z: number;
  }[];
  dungeons: { key: string; name: string; cls: string; x: number; y: number; z: number }[];
  relics: { key: string; relicType: string; name: string; x: number; y: number; z: number }[];
  camps: { key: string; name: string; x: number; y: number; z: number }[];
  ruins: { key: string; name: string; x: number; y: number; z: number }[];
  notes: { key: string; name: string; x: number; y: number; z: number }[];
}

interface MissionLocationEntry {
  id: string;
  name: string;
  description: string;
  kind: 'main' | 'sub';
  x: number;
  y: number;
  z: number;
}

interface PalCatalogMeta {
  elements: string[];
  size: string;
}

interface SelectedMarker {
  id: string;
  category:
    | 'base'
    | 'player'
    | 'base_pal'
    | 'wild_pal'
    | 'fast_travel'
    | 'watchtower'
    | 'tower'
    | 'boss'
    | 'alpha'
    | 'predator'
    | 'bounty'
    | 'dungeon'
    | 'relic'
    | 'camp'
    | 'ruin'
    | 'note'
    | 'skill_fruit'
    | 'peach'
    | 'main_mission'
    | 'sub_mission';
  title: string;
  subtitle: string;
  wx: number;
  wy: number;
  wz: number;
  gameX: number;
  gameY: number;
  iconSrc?: string;
  characterId?: string;
  level?: number;
  meta?: string;
  unlocked?: boolean;
  baseIndex?: number;
  guildName?: string;
  isApproxLocation?: boolean;
  isPal3DCandidate?: boolean;
}

interface LayerOptions {
  // General & 3D
  origin: boolean;
  players: boolean;
  bases: boolean;
  labels: boolean;
  pals3D: boolean;
  includeWildPals: boolean;
  statues3D: boolean;
  // Missions
  mainMissions: boolean;
  subMissions: boolean;
  // Locations
  fastTravel: boolean;
  watchtowers: boolean;
  towerBosses: boolean;
  dungeons: boolean;
  ancientRuins: boolean;
  // Collectibles
  relics: boolean;
  journals: boolean;
  skillFruits: boolean;
  peaches: boolean;
  // Points of Interest
  alphaPals: boolean;
  bosses: boolean;
  predatorPals: boolean;
  bountyTargets: boolean;
  camps: boolean;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

// Named Palpagos & World Tree geographical regions for crisp map typography
const MAP_REGION_LABELS: Record<
  MapArea,
  { name: string; wx: number; wy: number; tier: 1 | 2 }[]
> = {
  MainMap: [
    { name: 'Windswept Hills', wx: -348000, wy: 248000, tier: 1 },
    { name: 'Sea Breeze Archipelago', wx: -412000, wy: 84000, tier: 1 },
    { name: 'Marsh Island', wx: -272000, wy: 350000, tier: 2 },
    { name: 'Eastern Wild Island', wx: -182000, wy: 400000, tier: 2 },
    { name: 'Bamboo Groves', wx: -215000, wy: 28000, tier: 1 },
    { name: 'Verdant Brook', wx: -175000, wy: 245000, tier: 1 },
    { name: 'Mount Obsidian', wx: -355000, wy: -85000, tier: 1 },
    { name: 'Dry Sandy Beach', wx: -432000, wy: -158000, tier: 2 },
    { name: 'Astral Mountains', wx: 62000, wy: 65000, tier: 1 },
    { name: 'Dessicated Desert', wx: 28000, wy: 355000, tier: 1 },
    { name: 'Sakurajima', wx: -48000, wy: -102000, tier: 1 },
    { name: 'Feybreak Island', wx: -690000, wy: -315000, tier: 1 },
    { name: 'Emberstone Plateau', wx: -671000, wy: -172000, tier: 2 },
    { name: 'Shield Dragon Tunnel', wx: -572000, wy: -287000, tier: 2 },
    { name: 'Flying Fish Coast', wx: -252000, wy: 268000, tier: 2 },
    { name: 'Enchanted Firmament', wx: -792000, wy: -28000, tier: 1 },
  ],
  Tree: [
    { name: 'The Verdant Rootpath', wx: 512000, wy: -511000, tier: 1 },
    { name: 'Boreal Summit', wx: 602000, wy: -680000, tier: 1 },
    { name: 'Gilded City Ruins', wx: 519000, wy: -672000, tier: 1 },
    { name: 'Sealed Sanctum', wx: 501000, wy: -748000, tier: 2 },
  ],
};

// Tileable procedural stone/terrace bump texture for close-up terrain sharpness
function createTerrainDetailBumpTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  // Tileable multi-octave harmonic + mineral grain pattern
  for (let y = 0; y < size; y++) {
    const ny = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * Math.PI * 2;
      const strata =
        Math.sin(nx * 3 + Math.cos(ny * 2)) * 26 +
        Math.cos(ny * 5 - Math.sin(nx * 4)) * 20 +
        Math.sin((nx + ny) * 9) * 14 +
        Math.cos((nx * 2 - ny) * 15) * 9;
      const hash = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1;
      const val = Math.max(0, Math.min(255, Math.round(128 + strata + (hash - 0.5) * 28)));
      const o = (y * size + x) * 4;
      d[o] = val;
      d[o + 1] = val;
      d[o + 2] = val;
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(44, 44);
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// Tileable ocean swell ripple bump map
function createWaterRippleBumpTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    const ny = (y / size) * Math.PI * 2;
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * Math.PI * 2;
      const wave =
        Math.sin(nx * 4 + ny * 3) * 34 +
        Math.cos(nx * 7 - ny * 6) * 24 +
        Math.sin(nx * 13 + ny * 11) * 14;
      const val = Math.max(0, Math.min(255, Math.round(128 + wave)));
      const o = (y * size + x) * 4;
      d[o] = val;
      d[o + 1] = val;
      d[o + 2] = val;
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(56, 56);
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// Iconic regional wild Pal anchors (used in 3D when "Wild Pals" is enabled even without a save)
const ICONIC_WILD_PAL_SPAWNS: {
  id: string;
  characterId: string;
  level: number;
  wx: number;
  wy: number;
  wz: number;
}[] = [
  { id: 'wild-lamball-1', characterId: 'SheepBall', level: 3, wx: -356000, wy: 263000, wz: 7600 },
  { id: 'wild-chikipi-1', characterId: 'ChickenPal', level: 2, wx: -350500, wy: 257500, wz: 6200 },
  { id: 'wild-cattiva-1', characterId: 'PinkCat', level: 3, wx: -352000, wy: 244000, wz: 5100 },
  { id: 'wild-foxparks-1', characterId: 'Kitsunebi', level: 5, wx: -328000, wy: 220000, wz: 2200 },
  { id: 'wild-eikthyrdeer-1', characterId: 'Deer', level: 11, wx: -302000, wy: 185000, wz: 2600 },
  { id: 'wild-direhowl-1', characterId: 'Garm', level: 12, wx: -319000, wy: 158000, wz: 1600 },
  { id: 'wild-pengullet-1', characterId: 'Penguin', level: 7, wx: -381000, wy: 141000, wz: -900 },
  { id: 'wild-dinossom-1', characterId: 'FlowerDinosaur', level: 16, wx: -299000, wy: 144000, wz: 1100 },
  { id: 'wild-relaxaurus-1', characterId: 'LazyDragon', level: 18, wx: -204000, wy: 109000, wz: 3400 },
  { id: 'wild-anubis-dunes-1', characterId: 'GaleClaw', level: 24, wx: -162000, wy: 112000, wz: 2900 },
  { id: 'wild-suzaku-dunes-1', characterId: 'Suzaku', level: 39, wx: 41000, wy: 332000, wz: 2400 },
  { id: 'wild-frost-snow-1', characterId: 'Foxcicle', level: 41, wx: 52000, wy: 45000, wz: 23000 },
  { id: 'wild-sakura-1', characterId: 'SakuraSaurus', level: 43, wx: -18000, wy: -89000, wz: 3100 },
  { id: 'wild-feybreak-1', characterId: 'WhiteDeer', level: 57, wx: -690000, wy: -295000, wz: 13200 },
];

interface SceneContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  sun: THREE.DirectionalLight;
  terrainMesh: THREE.Mesh | null;
  terrainHeights: Float32Array | null;
  waterMesh: THREE.Mesh;
  pals3DGroup: THREE.Group;
  landmarks3DGroup: THREE.Group;
  hitTargetToMarker: Map<THREE.Object3D, SelectedMarker>;
  palScaleTargets: THREE.Object3D[];
  isSoftwareGl: boolean;
  sampleHeightY: (sx: number, sz: number) => number;
  requestRender: () => void;
  transitionTo: (pos: THREE.Vector3, target: THREE.Vector3, duration?: number) => void;
  setTerrainMode: (use3D: boolean) => void;
}

interface WorldMap3DViewProps {
  world: WorldSaveState | null;
  readOnlyMode?: boolean;
  allowPlzFallback?: boolean;
  focusBaseCoord?: { wx: number; wy: number; label: string } | null;
  onClearFocus?: () => void;
  onOpenGuild?: () => void;
  onUpdateWorld?: (updater: (prev: WorldSaveState) => WorldSaveState) => void;
  onNotify?: (msg: string) => void;
}

interface ResolvedPlayerEntry {
  id: string;
  name: string;
  guildId: string;
  level: number;
  hp: number;
  maxHp: number;
  palCount: number;
  wx: number;
  wy: number;
  wz: number;
  gameX: number;
  gameY: number;
  isApproxLocation: boolean;
}

interface ResolvedBaseEntry {
  id: string;
  name: string;
  guildId: string;
  guildName: string;
  wx: number;
  wy: number;
  wz: number;
  gameX: number;
  gameY: number;
  level: number;
  workerSlots: number;
  baseIndex: number;
}

function drawAncientRuinArrow(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  isActive: boolean,
) {
  const s = isActive ? 1.15 : 0.92;
  ctx.save();
  ctx.translate(px, py);
  ctx.scale(s, s);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawChevrons = (color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(2, -7);
    ctx.lineTo(-5.5, 0);
    ctx.lineTo(2, 7);
    ctx.moveTo(8, -7);
    ctx.lineTo(0.5, 0);
    ctx.lineTo(8, 7);
    ctx.stroke();
  };

  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 4;
  drawChevrons('#f8fafc', 4.6);
  ctx.shadowColor = 'transparent';
  drawChevrons('#c026d3', 2.4);
  ctx.restore();
}

function drawMissionMarker(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  kind: 'main' | 'sub',
  isActive: boolean,
) {
  const r = isActive ? 11 : 8.5;
  ctx.save();
  ctx.translate(px, py);
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(r * 0.85, 0);
  ctx.lineTo(0, r);
  ctx.lineTo(-r * 0.85, 0);
  ctx.closePath();
  ctx.fillStyle = kind === 'main' ? '#0284c7' : '#7c3aed';
  ctx.fill();
  ctx.lineWidth = isActive ? 2.4 : 1.6;
  ctx.strokeStyle = kind === 'main' ? '#bae6fd' : '#ddd6fe';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 10px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(kind === 'main' ? '!' : '•', 0, 0.5);
  ctx.restore();
}

function drawBaseMarker(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  isHoveredOrSelected: boolean,
  baseSprite: HTMLImageElement | null,
) {
  const ringR = 26;
  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, ringR, 0, Math.PI * 2);
  ctx.fillStyle = isHoveredOrSelected ? 'rgba(59, 130, 246, 0.28)' : 'rgba(37, 99, 235, 0.18)';
  ctx.fill();
  ctx.lineWidth = 2.2;
  ctx.setLineDash([7, 5]);
  ctx.strokeStyle = '#3b82f6';
  ctx.stroke();
  ctx.restore();

  if (baseSprite) {
    const sz = isHoveredOrSelected ? 32 : 28;
    ctx.save();
    ctx.shadowColor = 'rgba(37, 99, 235, 0.85)';
    ctx.shadowBlur = isHoveredOrSelected ? 10 : 5;
    ctx.drawImage(baseSprite, px - sz / 2, py - sz / 2, sz, sz);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(Math.PI / 4);
  ctx.beginPath();
  ctx.roundRect(-10, -10, 20, 20, 3);
  ctx.fillStyle = '#2563eb';
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = '#e0f2fe';
  ctx.stroke();
  ctx.restore();
}

function drawPlacementMarker(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  gameX: number,
  gameY: number,
  mode: 'locked' | 'cursor',
  label: string,
  baseSprite: HTMLImageElement | null,
) {
  const isLocked = mode === 'locked';
  const ringColor = isLocked ? '#10b981' : '#f59e0b';
  const fillTint = isLocked ? 'rgba(16, 185, 129, 0.2)' : 'rgba(245, 158, 11, 0.12)';
  const ringR = 28;

  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, ringR, 0, Math.PI * 2);
  ctx.fillStyle = fillTint;
  ctx.fill();
  ctx.lineWidth = isLocked ? 2.6 : 1.8;
  ctx.setLineDash(isLocked ? [6, 4] : [4, 4]);
  ctx.strokeStyle = ringColor;
  ctx.stroke();
  ctx.restore();

  if (baseSprite) {
    ctx.save();
    ctx.globalAlpha = isLocked ? 0.95 : 0.72;
    ctx.drawImage(baseSprite, px - 14, py - 14, 28, 28);
    ctx.restore();
  }

  ctx.save();
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px - 6, py);
  ctx.lineTo(px + 6, py);
  ctx.moveTo(px, py - 6);
  ctx.lineTo(px, py + 6);
  ctx.stroke();

  const text = `${isLocked ? label : 'Click to place'} (${gameX}, ${gameY})`;
  ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(10, 15, 29, 0.92)';
  ctx.fillRect(px - tw / 2 - 5, py + ringR + 4, tw + 10, 16);
  ctx.fillStyle = isLocked ? '#6ee7b7' : '#fcd34d';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText(text, px, py + ringR + 7);
  ctx.restore();
}

function drawPlayerPin(ctx: CanvasRenderingContext2D, px: number, py: number, isHoveredOrSelected: boolean) {
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = isHoveredOrSelected ? 10 : 6;
  ctx.shadowOffsetY = 2;

  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.bezierCurveTo(px - 8, py - 9, px - 8.5, py - 21, px, py - 21);
  ctx.bezierCurveTo(px + 8.5, py - 21, px + 8, py - 9, px, py);
  ctx.closePath();
  ctx.fillStyle = isHoveredOrSelected ? '#e0f2fe' : '#f8fafc';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = isHoveredOrSelected ? '#38bdf8' : '#0f172a';
  ctx.stroke();

  ctx.shadowColor = 'transparent';
  ctx.beginPath();
  ctx.arc(px, py - 13.5, 3, 0, Math.PI * 2);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.restore();
}

export function WorldMap3DView({
  world,
  readOnlyMode = false,
  allowPlzFallback = true,
  focusBaseCoord,
  onClearFocus,
  onOpenGuild,
  onUpdateWorld,
  onNotify,
}: WorldMap3DViewProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const canvas2dRef = useRef<HTMLCanvasElement>(null);

  const [area, setArea] = useState<MapArea>('MainMap');
  const [is3D, setIs3D] = useState(true); // Start in 3D view with sculpted relief & 3D Pals visible
  const [optionsOpen, setOptionsOpen] = useState(true);
  const [loadingTerrain, setLoadingTerrain] = useState(true);
  const [poiData, setPoiData] = useState<WorldPoiData | null>(null);
  const [missionsData, setMissionsData] = useState<MissionLocationEntry[]>([]);
  const [palCatalogMap, setPalCatalogMap] = useState<Map<string, PalCatalogMeta>>(new Map());
  const [skillFruitsData, setSkillFruitsData] = useState<DataSpawnerPoint[]>([]);
  const [peachesData, setPeachesData] = useState<DataSpawnerPoint[]>([]);
  const [mapUnlockedView, setMapUnlockedView] = useState(false);

  // Save filter states
  const [hideUnlockedFt, setHideUnlockedFt] = useState(false);
  const [hideUnlockedWatch, setHideUnlockedWatch] = useState(false);
  const [hideCollectedRelics, setHideCollectedRelics] = useState(false);

  // Selected player / guild filters when a save file is loaded
  const [loadedPlayerIds, setLoadedPlayerIds] = useState<string[]>([]);
  const [loadedGuildIds, setLoadedGuildIds] = useState<string[]>([]);

  // Accordion collapsed state for Map Options sections
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({
    general: false,
    locations: false,
    collectibles: false,
    poi: false,
    missions: true,
    quickBases: false,
    loadedPlayers: false,
  });

  // Layer toggles
  const [layers, setLayers] = useState<LayerOptions>({
    origin: false,
    players: true,
    bases: true,
    labels: true,
    pals3D: true,
    includeWildPals: true,
    statues3D: true,
    mainMissions: false,
    subMissions: false,
    fastTravel: true,
    watchtowers: true,
    towerBosses: true,
    dungeons: true,
    ancientRuins: false,
    relics: false,
    journals: false,
    skillFruits: false,
    peaches: false,
    alphaPals: true,
    bosses: true,
    predatorPals: true,
    bountyTargets: false,
    camps: false,
  });

  // Interactive UI state
  const [selectedMarker, setSelectedMarker] = useState<SelectedMarker | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<{
    marker: SelectedMarker;
    px: number;
    py: number;
  } | null>(null);
  const [hudCoords, setHudCoords] = useState<{ x: number; y: number }>({ x: 87, y: -475 });
  const [hudZoom, setHudZoom] = useState(1.85);
  const [hudPitch, setHudPitch] = useState(46.0);
  const [cameraAzimuth, setCameraAzimuth] = useState(0.0);

  // Left-side Base Blueprint panel state
  const [bpPanelOpen, setBpPanelOpen] = useState(false);
  const [bpPanelTab, setBpPanelTab] = useState<BlueprintPanelTab>('actions');
  const [selectedBaseId, setSelectedBaseId] = useState<string | null>(null);
  const [isPickingOnMap, setIsPickingOnMap] = useState(false);
  const [pickTarget, setPickTarget] = useState<PlacementRequest | null>(null);
  const [cursorPickPreview, setCursorPickPreview] = useState<{
    wx: number;
    wy: number;
    gameX: number;
    gameY: number;
  } | null>(null);

  // Cached image sprite instances for 2D canvas drawing
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const request2dRedrawRef = useRef<() => void>(() => {});
  const autoFocusedSaveRef = useRef<string | null>(null);

  // Flatten all bases across guilds
  const allBases = useMemo<ResolvedBaseEntry[]>(() => {
    const out: ResolvedBaseEntry[] = [];
    let runningBaseIndex = 0;
    for (const g of world?.guilds ?? []) {
      for (const b of g.bases) {
        runningBaseIndex += 1;
        const wx = typeof b.unrealX === 'number' ? b.unrealX : b.coordX * 100;
        const wy = typeof b.unrealY === 'number' ? b.unrealY : b.coordY * 100;
        const wz = typeof b.unrealZ === 'number' ? b.unrealZ : 2000;
        const game = worldToGame(wx, wy);
        out.push({
          id: b.baseId || b.id,
          name: b.name,
          guildId: g.id,
          guildName: g.name,
          wx,
          wy,
          wz,
          gameX: typeof b.mapX === 'number' ? b.mapX : game.x,
          gameY: typeof b.mapY === 'number' ? b.mapY : game.y,
          level: b.level,
          workerSlots: b.workerSlots,
          baseIndex: runningBaseIndex,
        });
      }
    }
    return out;
  }, [world]);

  // Richer base entries for the left-side MapBaseBlueprintPanel
  const mapBaseInfos = useMemo<MapBaseInfo[]>(() => {
    const out: MapBaseInfo[] = [];
    let runningBaseIndex = 0;
    for (const g of world?.guilds ?? []) {
      for (const b of g.bases) {
        runningBaseIndex += 1;
        const wx = typeof b.unrealX === 'number' ? b.unrealX : b.coordX * 100;
        const wy = typeof b.unrealY === 'number' ? b.unrealY : b.coordY * 100;
        const wz = typeof b.unrealZ === 'number' ? b.unrealZ : 2000;
        const game = worldToGame(wx, wy);
        out.push({
          id: b.id,
          baseId: b.baseId || b.id,
          name: b.name,
          guildId: g.id,
          guildName: g.name,
          region: b.region,
          wx,
          wy,
          wz,
          gameX: typeof b.mapX === 'number' ? b.mapX : game.x,
          gameY: typeof b.mapY === 'number' ? b.mapY : game.y,
          level: b.level,
          workerSlots: b.workerSlots,
          baseIndex: runningBaseIndex,
          storageCount: b.storageContainers?.length ?? 0,
        });
      }
    }
    return out;
  }, [world]);

  const activeBaseInfo = useMemo<MapBaseInfo | null>(
    () => mapBaseInfos.find((b) => b.baseId === selectedBaseId) ?? mapBaseInfos[0] ?? null,
    [mapBaseInfos, selectedBaseId],
  );

  // Count pals per player
  const palCountByPlayer = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pal of world?.pals ?? []) {
      if (pal.container === 'global') continue;
      if (pal.ownerPlayerId) {
        counts.set(pal.ownerPlayerId, (counts.get(pal.ownerPlayerId) ?? 0) + 1);
      }
    }
    return counts;
  }, [world]);

  // Build resolved player list with world coordinates
  const allPlayers = useMemo<ResolvedPlayerEntry[]>(() => {
    if (!world?.players) return [];
    return world.players.map((p) => {
      const hasRealCoords =
        typeof p.unrealX === 'number' &&
        typeof p.unrealY === 'number' &&
        (p.unrealX !== 0 || p.unrealY !== 0);
      const guildBase = allBases.find((b) => b.guildId === p.guildId) ?? allBases[0] ?? null;

      let wx = 0;
      let wy = 0;
      let wz = 2000;
      let isApproxLocation = false;

      if (hasRealCoords) {
        wx = p.unrealX as number;
        wy = p.unrealY as number;
        wz = typeof p.unrealZ === 'number' ? p.unrealZ : 2000;
      } else if (guildBase) {
        wx = guildBase.wx;
        wy = guildBase.wy;
        wz = guildBase.wz + 200;
        isApproxLocation = true;
      } else {
        wx = -358785;
        wy = 267940;
        wz = 7910;
        isApproxLocation = true;
      }

      const g = worldToGame(wx, wy);
      return {
        id: p.id,
        name: p.name,
        guildId: p.guildId,
        level: p.level,
        hp: p.hp,
        maxHp: p.maxHp,
        palCount: palCountByPlayer.get(p.id) ?? 0,
        wx,
        wy,
        wz,
        gameX: typeof p.mapX === 'number' && hasRealCoords ? p.mapX : g.x,
        gameY: typeof p.mapY === 'number' && hasRealCoords ? p.mapY : g.y,
        isApproxLocation,
      };
    });
  }, [world, allBases, palCountByPlayer]);

  // Auto-load primary player & guild(s) when a new save file is loaded
  useEffect(() => {
    if (!world) {
      setLoadedPlayerIds([]);
      setLoadedGuildIds([]);
      autoFocusedSaveRef.current = null;
      return;
    }

    const saveKey = `${world.worldName}:${world.players.length}:${world.guilds.length}:${allBases.length}`;
    if (autoFocusedSaveRef.current === saveKey) return;
    autoFocusedSaveRef.current = saveKey;

    const firstPlayer = world.players[0];
    const firstGuildWithBase = world.guilds.find((g) => g.bases.length > 0) ?? world.guilds[0];

    setLoadedPlayerIds(firstPlayer ? [firstPlayer.id] : []);
    setLoadedGuildIds(firstGuildWithBase ? [firstGuildWithBase.id] : []);
    setLayers((prev) => ({ ...prev, players: true, bases: true }));
  }, [world, allBases.length]);

  // Collect unlocked fast travel / collected relics / defeated towers / missions from loaded save
  const saveProgress = useMemo(() => {
    const unlockedFt = new Set<string>();
    const collectedRelics = new Set<string>();
    const defeatedTowers = new Set<string>();
    const completedMissions = new Set<string>();
    for (const p of world?.players ?? []) {
      for (const id of p.unlockedFastTravelIds ?? []) unlockedFt.add(normalizeFlagId(id));
      for (const id of p.collectedRelicIds ?? []) collectedRelics.add(normalizeFlagId(id));
      for (const id of p.defeatedTowerIds ?? []) defeatedTowers.add(normalizeFlagId(id));
      for (const id of p.completedMissionIds ?? []) completedMissions.add(normalizeFlagId(id));
    }
    return { unlockedFt, collectedRelics, defeatedTowers, completedMissions };
  }, [world]);

  // Load POI, Mission, Pal catalog metadata, and Collectible datasets once
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/assets/map/world_pois.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/assets/data/skill_fruits.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/assets/data/kinship_peach.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/assets/data/missions.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('/assets/data/l10n/en/missions.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('/assets/data/pals.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]).then(([pois, fruits, peaches, missionsRaw, missionsEn, palsRaw]) => {
      if (cancelled) return;
      setPoiData(
        pois ?? {
          fastTravel: [],
          towers: [],
          bosses: [],
          dungeons: [],
          relics: [],
          camps: [],
          ruins: [],
          notes: [],
        },
      );
      setSkillFruitsData(Array.isArray(fruits) ? fruits : []);
      setPeachesData(Array.isArray(peaches) ? peaches : []);

      // Extract missions with world coordinates
      const parsedMissions: MissionLocationEntry[] = [];
      if (missionsRaw && typeof missionsRaw === 'object') {
        for (const [mId, raw] of Object.entries(missionsRaw as Record<string, any>)) {
          if (!raw || raw.disabled || !raw.location) continue;
          const loc = raw.location;
          if (typeof loc.x !== 'number' || typeof loc.y !== 'number') continue;
          const en = (missionsEn as Record<string, any>)?.[mId];
          parsedMissions.push({
            id: mId,
            name: en?.localized_name || mId.replace(/^(Main|Sub)_/, '').replace(/_/g, ' '),
            description: en?.description || '',
            kind: raw.quest_type === 'EPalQuestType::Main' ? 'main' : 'sub',
            x: loc.x,
            y: loc.y,
            z: typeof loc.z === 'number' ? loc.z : 2000,
          });
        }
      }
      setMissionsData(parsedMissions);

      // Extract lightweight Pal elements + size lookup
      const metaMap = new Map<string, PalCatalogMeta>();
      if (palsRaw && typeof palsRaw === 'object') {
        for (const [key, val] of Object.entries(palsRaw as Record<string, any>)) {
          if (!val) continue;
          const meta: PalCatalogMeta = {
            elements: Array.isArray(val.element_types) ? val.element_types : ['Neutral'],
            size: typeof val.size === 'string' ? val.size : 'M',
          };
          metaMap.set(key.toLowerCase(), meta);
          if (typeof val.tribe === 'string') {
            const cleanTribe = val.tribe.toLowerCase();
            if (!metaMap.has(cleanTribe)) metaMap.set(cleanTribe, meta);
          }
        }
      }
      setPalCatalogMap(metaMap);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Build visible loaded players / bases subsets
  const visiblePlayers = useMemo(() => {
    if (!world || !layers.players) return [];
    if (loadedPlayerIds.length === 0) return [];
    return allPlayers.filter((p) => loadedPlayerIds.includes(p.id));
  }, [world, layers.players, loadedPlayerIds, allPlayers]);

  const visibleBases = useMemo(() => {
    if (!world || !layers.bases) return [];
    if (loadedGuildIds.length === 0) return [];
    return allBases.filter((b) => loadedGuildIds.includes(b.guildId));
  }, [world, layers.bases, loadedGuildIds, allBases]);

  // Visible base worker Pals (placed in ring around their guild base when "Include wild Pals" / base Pals active)
  const visibleBasePals = useMemo(() => {
    if (!world || !layers.includeWildPals || visibleBases.length === 0) return [];
    const baseByGuildAndIdx = new Map<string, ResolvedBaseEntry>();
    const basesByGuild = new Map<string, ResolvedBaseEntry[]>();
    for (const b of visibleBases) {
      baseByGuildAndIdx.set(`${b.guildId}:${b.baseIndex}`, b);
      const list = basesByGuild.get(b.guildId) ?? [];
      list.push(b);
      basesByGuild.set(b.guildId, list);
    }

    const playerGuild = new Map<string, string>();
    for (const p of world.players) {
      playerGuild.set(p.id, p.guildId);
    }

    const out: SelectedMarker[] = [];
    const perBaseCount = new Map<string, number>();

    for (const pal of world.pals) {
      if (pal.container !== 'base') continue;
      const guildId = playerGuild.get(pal.ownerPlayerId) ?? visibleBases[0]?.guildId;
      if (!guildId) continue;
      const guildBases = basesByGuild.get(guildId);
      if (!guildBases || guildBases.length === 0) continue;
      const base =
        (typeof pal.baseIndex === 'number'
          ? guildBases[Math.max(0, Math.min(guildBases.length - 1, pal.baseIndex - 1))]
          : undefined) ?? guildBases[0];

      const idxInBase = perBaseCount.get(base.id) ?? 0;
      if (idxInBase >= 12) continue; // cap 12 3D workers per base to keep FPS crisp
      perBaseCount.set(base.id, idxInBase + 1);

      const angle = (idxInBase / 12) * Math.PI * 2;
      const ringRadiusCm = 1400 + (idxInBase % 2) * 550;
      const wx = base.wx + Math.cos(angle) * ringRadiusCm;
      const wy = base.wy + Math.sin(angle) * ringRadiusCm;
      const g = worldToGame(wx, wy);
      const resolved = resolveEntityAsset(pal.entityId);

      out.push({
        id: `basepal-${pal.uid}`,
        category: 'base_pal',
        title: pal.nickname?.trim() || resolved.friendlyName,
        subtitle: `Base Worker · ${base.name} · Lv. ${pal.level}`,
        wx,
        wy,
        wz: base.wz,
        gameX: g.x,
        gameY: g.y,
        level: pal.level,
        characterId: pal.entityId,
        iconSrc: resolved.src,
        meta: `Hp ${pal.hp}/${pal.maxHp} · SAN ${Math.round(pal.san)}`,
        isPal3DCandidate: true,
      });
    }
    return out;
  }, [world, layers.includeWildPals, visibleBases]);

  // Build marker list for active area
  const markers = useMemo<SelectedMarker[]>(() => {
    const list: SelectedMarker[] = [];
    const { min, max } = MAP_AREAS[area];
    const inBounds = (wx: number, wy: number) =>
      wx >= min.x && wx <= max.x && wy >= min.y && wy <= max.y;

    if (poiData) {
      for (const ft of poiData.fastTravel) {
        if (!inBounds(ft.x, ft.y)) continue;
        const isWatch = ft.kind === 'watchtower';
        if (isWatch && !layers.watchtowers) continue;
        if (!isWatch && !layers.fastTravel) continue;
        const unlocked =
          mapUnlockedView ||
          saveProgress.unlockedFt.has(normalizeFlagId(ft.key)) ||
          saveProgress.unlockedFt.has(normalizeFlagId(ft.id));
        if (isWatch && hideUnlockedWatch && unlocked) continue;
        if (!isWatch && hideUnlockedFt && unlocked) continue;
        const g = worldToGame(ft.x, ft.y);
        list.push({
          id: `ft-${ft.key}`,
          category: isWatch ? 'watchtower' : 'fast_travel',
          title: ft.name,
          subtitle: isWatch ? 'Watchtower' : 'Fast Travel Statue',
          wx: ft.x,
          wy: ft.y,
          wz: ft.z,
          gameX: g.x,
          gameY: g.y,
          unlocked,
          iconSrc: isWatch ? MAP_ICONS.watchtower : MAP_ICONS.fastTravel,
          meta: unlocked ? 'Unlocked' : ft.id,
        });
      }

      if (layers.towerBosses) {
        for (const t of poiData.towers) {
          if (!inBounds(t.x, t.y)) continue;
          const g = worldToGame(t.x, t.y);
          const defeated = saveProgress.defeatedTowers.has(normalizeFlagId(t.bossType));
          list.push({
            id: `tower-${t.key}`,
            category: 'tower',
            title: t.name,
            subtitle: 'Tower Boss',
            wx: t.x,
            wy: t.y,
            wz: t.z,
            gameX: g.x,
            gameY: g.y,
            unlocked: defeated,
            iconSrc: MAP_ICONS.towerBoss,
            meta: defeated ? 'Cleared in save' : t.bossType,
          });
        }
      }

      if (layers.dungeons) {
        for (const d of poiData.dungeons) {
          if (!inBounds(d.x, d.y)) continue;
          const g = worldToGame(d.x, d.y);
          list.push({
            id: `dungeon-${d.key}`,
            category: 'dungeon',
            title: d.name,
            subtitle: 'Dungeon Entrance',
            wx: d.x,
            wy: d.y,
            wz: d.z,
            gameX: g.x,
            gameY: g.y,
            iconSrc: MAP_ICONS.dungeon,
          });
        }
      }

      if (layers.relics) {
        for (const r of poiData.relics) {
          if (!inBounds(r.x, r.y)) continue;
          const collected =
            mapUnlockedView || saveProgress.collectedRelics.has(normalizeFlagId(r.key));
          if (hideCollectedRelics && collected) continue;
          const g = worldToGame(r.x, r.y);
          list.push({
            id: `relic-${r.key}`,
            category: 'relic',
            title: r.name,
            subtitle: 'Lifmunk Effigy',
            wx: r.x,
            wy: r.y,
            wz: r.z,
            gameX: g.x,
            gameY: g.y,
            unlocked: collected,
            iconSrc: MAP_ICONS.relic,
            meta: collected ? 'Collected' : r.relicType,
          });
        }
      }

      if (layers.camps) {
        for (const c of poiData.camps) {
          if (!inBounds(c.x, c.y)) continue;
          const g = worldToGame(c.x, c.y);
          list.push({
            id: `camp-${c.key}`,
            category: 'camp',
            title: c.name
              .replace(/BP_NPCCampSpawner_/i, '')
              .replace(/_UAID_.*/i, '')
              .replace(/_/g, ' '),
            subtitle: 'Enemy Camp',
            wx: c.x,
            wy: c.y,
            wz: c.z,
            gameX: g.x,
            gameY: g.y,
            iconSrc: MAP_ICONS.camp,
          });
        }
      }

      if (layers.ancientRuins) {
        for (const r of poiData.ruins) {
          if (!inBounds(r.x, r.y)) continue;
          const g = worldToGame(r.x, r.y);
          list.push({
            id: `ruin-${r.key}`,
            category: 'ruin',
            title: r.name,
            subtitle: 'Ancient Ruin',
            wx: r.x,
            wy: r.y,
            wz: r.z,
            gameX: g.x,
            gameY: g.y,
          });
        }
      }

      if (layers.journals) {
        for (const n of poiData.notes) {
          if (!inBounds(n.x, n.y)) continue;
          const g = worldToGame(n.x, n.y);
          list.push({
            id: `note-${n.key}`,
            category: 'note',
            title: `Journal: ${n.key}`,
            subtitle: 'World Memo',
            wx: n.x,
            wy: n.y,
            wz: n.z,
            gameX: g.x,
            gameY: g.y,
            iconSrc: MAP_ICONS.journal,
          });
        }
      }

      // Bosses, Alpha Pals, Predator Pals, Bounty Targets
      for (const b of poiData.bosses) {
        if (!inBounds(b.x, b.y)) continue;
        const st = b.spawnType;
        const isAlpha = st === 'alpha';
        const isPredator = st === 'predator';
        const isBounty = st === 'bounty';
        const isBoss = st === 'boss' || (!isAlpha && !isPredator && !isBounty);

        if (isAlpha && !layers.alphaPals) continue;
        if (isBoss && !layers.bosses) continue;
        if (isPredator && !layers.predatorPals) continue;
        if (isBounty && !layers.bountyTargets) continue;

        const g = worldToGame(b.x, b.y);
        const cat = isAlpha ? 'alpha' : isPredator ? 'predator' : isBounty ? 'bounty' : 'boss';

        let palIcon = '/assets/items/t_unknown_icon_normal.webp';
        let titleName = b.characterId;

        if (b.characterId && b.characterId !== 'None') {
          const resolved = resolveEntityAsset(b.characterId);
          palIcon = resolved.src;
          titleName = resolved.friendlyName;
        } else if (isBounty) {
          titleName = 'Bounty Target';
          palIcon = MAP_ICONS.bounty;
        } else if (isPredator) {
          titleName = 'Predator Pal';
          palIcon = MAP_ICONS.predator;
        } else if (isBoss) {
          palIcon = MAP_ICONS.boss;
        }

        list.push({
          id: `boss-${b.spawnerId}-${b.x}`,
          category: cat,
          title: titleName,
          subtitle: isAlpha
            ? `Alpha Pal · Lv. ${b.level}`
            : isPredator
              ? `Predator Pal · Lv. ${b.level || '?'}`
              : isBounty
                ? `Bounty Target · Lv. ${b.level || '?'}`
                : `Field Boss · Lv. ${b.level}`,
          wx: b.x,
          wy: b.y,
          wz: b.z,
          gameX: g.x,
          gameY: g.y,
          level: b.level,
          characterId: b.characterId,
          iconSrc: palIcon,
          isPal3DCandidate: Boolean(b.characterId && b.characterId !== 'None'),
        });
      }
    }

    // Main & Sub Missions
    for (const m of missionsData) {
      if (!inBounds(m.x, m.y)) continue;
      if (m.kind === 'main' && !layers.mainMissions) continue;
      if (m.kind === 'sub' && !layers.subMissions) continue;
      const g = worldToGame(m.x, m.y);
      const completed = saveProgress.completedMissions.has(normalizeFlagId(m.id));
      list.push({
        id: `mission-${m.id}`,
        category: m.kind === 'main' ? 'main_mission' : 'sub_mission',
        title: m.name,
        subtitle: m.kind === 'main' ? 'Main Mission' : 'Sub Mission',
        wx: m.x,
        wy: m.y,
        wz: m.z,
        gameX: g.x,
        gameY: g.y,
        unlocked: completed,
        meta: completed ? 'Completed in save' : m.description.slice(0, 120),
      });
    }

    // Skill Fruits
    if (layers.skillFruits) {
      for (const sf of skillFruitsData) {
        if (!inBounds(sf.x, sf.y)) continue;
        const g = worldToGame(sf.x, sf.y);
        const variant = sf.class
          .replace(/BP_PalMapObjectSpawner_SkillFruits_?/i, '')
          .replace(/_C$/i, '')
          .replace(/_/g, ' ')
          .trim();
        list.push({
          id: `skillfruit-${sf.instance_id}`,
          category: 'skill_fruit',
          title: variant ? `Skill Fruit Tree (${variant})` : 'Skill Fruit Tree',
          subtitle: 'Skill Fruit',
          wx: sf.x,
          wy: sf.y,
          wz: sf.z,
          gameX: g.x,
          gameY: g.y,
          iconSrc: MAP_ICONS.skillFruit,
          meta: sf.instance_id,
        });
      }
    }

    // Kinship Peaches
    if (layers.peaches) {
      for (const peach of peachesData) {
        if (!inBounds(peach.x, peach.y)) continue;
        const g = worldToGame(peach.x, peach.y);
        list.push({
          id: `peach-${peach.instance_id}`,
          category: 'peach',
          title: 'Kinship Peach',
          subtitle: 'Affection Fruit',
          wx: peach.x,
          wy: peach.y,
          wz: peach.z,
          gameX: g.x,
          gameY: g.y,
          iconSrc: MAP_ICONS.peach,
          meta: peach.instance_id,
        });
      }
    }

    // Wild Pals (regional anchors when Include Wild Pals is toggled ON)
    if (layers.includeWildPals && area === 'MainMap') {
      for (const wp of ICONIC_WILD_PAL_SPAWNS) {
        if (!inBounds(wp.wx, wp.wy)) continue;
        const g = worldToGame(wp.wx, wp.wy);
        const resolved = resolveEntityAsset(wp.characterId);
        list.push({
          id: wp.id,
          category: 'wild_pal',
          title: resolved.friendlyName,
          subtitle: `Wild Pal · Lv. ${wp.level}`,
          wx: wp.wx,
          wy: wp.wy,
          wz: wp.wz,
          gameX: g.x,
          gameY: g.y,
          level: wp.level,
          characterId: wp.characterId,
          iconSrc: resolved.src,
          isPal3DCandidate: true,
        });
      }
    }

    // Base Worker Pals
    for (const bp of visibleBasePals) {
      if (inBounds(bp.wx, bp.wy)) list.push(bp);
    }

    // Guild Bases
    for (const b of visibleBases) {
      if (!inBounds(b.wx, b.wy)) continue;
      list.push({
        id: `base-${b.id}`,
        category: 'base',
        title: b.name,
        subtitle: `Guild Base · ${b.guildName}`,
        wx: b.wx,
        wy: b.wy,
        wz: b.wz,
        gameX: b.gameX,
        gameY: b.gameY,
        meta: `Lv. ${b.level} · ${b.workerSlots} worker slots`,
        baseIndex: b.baseIndex,
        guildName: b.guildName,
      });
    }

    // Loaded Players
    for (const p of visiblePlayers) {
      if (!inBounds(p.wx, p.wy)) continue;
      list.push({
        id: `player-${p.id}`,
        category: 'player',
        title: p.name,
        subtitle: `Player · Lv. ${p.level}`,
        wx: p.wx,
        wy: p.wy,
        wz: p.wz,
        gameX: p.gameX,
        gameY: p.gameY,
        level: p.level,
        meta: `HP: ${p.hp} · ${p.palCount} pals${p.isApproxLocation ? ' · Near base' : ''}`,
        isApproxLocation: p.isApproxLocation,
      });
    }

    return list;
  }, [
    area,
    poiData,
    missionsData,
    skillFruitsData,
    peachesData,
    visibleBasePals,
    visibleBases,
    visiblePlayers,
    saveProgress,
    layers,
    hideUnlockedFt,
    hideUnlockedWatch,
    hideCollectedRelics,
    mapUnlockedView,
  ]);

  // Category counts for Map Options
  const counts = useMemo(() => {
    const { min, max } = MAP_AREAS[area];
    const inBounds = (wx: number, wy: number) =>
      wx >= min.x && wx <= max.x && wy >= min.y && wy <= max.y;

    const skillFruitsCount = skillFruitsData.filter((x) => inBounds(x.x, x.y)).length;
    const peachesCount = peachesData.filter((x) => inBounds(x.x, x.y)).length;
    const mainMissionsCount = missionsData.filter((x) => x.kind === 'main' && inBounds(x.x, x.y)).length;
    const subMissionsCount = missionsData.filter((x) => x.kind === 'sub' && inBounds(x.x, x.y)).length;

    const fallback = {
      fastTravel: 137,
      fastTravelUnlocked: 0,
      watchtowers: 20,
      watchtowersUnlocked: 0,
      towers: 13,
      dungeons: 170,
      relics: 360,
      relicsCollected: 0,
      alphaPals: 65,
      bosses: 21,
      predatorPals: 29,
      bountyTargets: 33,
      camps: 59,
      ruins: 106,
      journals: 64,
      skillFruits: skillFruitsCount,
      peaches: peachesCount,
      mainMissions: mainMissionsCount,
      subMissions: subMissionsCount,
    };
    if (!poiData) return fallback;

    const ft = poiData.fastTravel.filter((x) => inBounds(x.x, x.y));
    const ftStatuesList = ft.filter((x) => x.kind !== 'watchtower');
    const watchList = ft.filter((x) => x.kind === 'watchtower');
    const relicsList = poiData.relics.filter((x) => inBounds(x.x, x.y));

    const ftUnlocked = ftStatuesList.filter(
      (x) =>
        mapUnlockedView ||
        saveProgress.unlockedFt.has(normalizeFlagId(x.key)) ||
        saveProgress.unlockedFt.has(normalizeFlagId(x.id)),
    ).length;

    const watchUnlocked = watchList.filter(
      (x) =>
        mapUnlockedView ||
        saveProgress.unlockedFt.has(normalizeFlagId(x.key)) ||
        saveProgress.unlockedFt.has(normalizeFlagId(x.id)),
    ).length;

    const relicsCollected = relicsList.filter(
      (x) => mapUnlockedView || saveProgress.collectedRelics.has(normalizeFlagId(x.key)),
    ).length;

    let alpha = 0;
    let boss = 0;
    let predator = 0;
    let bounty = 0;
    for (const b of poiData.bosses) {
      if (!inBounds(b.x, b.y)) continue;
      if (b.spawnType === 'alpha') alpha++;
      else if (b.spawnType === 'boss') boss++;
      else if (b.spawnType === 'predator') predator++;
      else if (b.spawnType === 'bounty') bounty++;
      else boss++;
    }

    return {
      fastTravel: ftStatuesList.length,
      fastTravelUnlocked: ftUnlocked,
      watchtowers: watchList.length,
      watchtowersUnlocked: watchUnlocked,
      towers: poiData.towers.filter((x) => inBounds(x.x, x.y)).length,
      dungeons: poiData.dungeons.filter((x) => inBounds(x.x, x.y)).length,
      relics: relicsList.length,
      relicsCollected,
      alphaPals: alpha,
      bosses: boss,
      predatorPals: predator,
      bountyTargets: bounty,
      camps: poiData.camps.filter((x) => inBounds(x.x, x.y)).length,
      ruins: poiData.ruins.filter((x) => inBounds(x.x, x.y)).length,
      journals: poiData.notes.filter((x) => inBounds(x.x, x.y)).length,
      skillFruits: skillFruitsCount,
      peaches: peachesCount,
      mainMissions: mainMissionsCount,
      subMissions: subMissionsCount,
    };
  }, [poiData, skillFruitsData, peachesData, missionsData, area, saveProgress, mapUnlockedView]);

  // Helper to resolve terrain+entity elevation consistently in scene units
  const getEntitySceneY = useCallback(
    (ctx: SceneContext, sx: number, sz: number, wzCm: number, activeArea: MapArea, active3D: boolean) => {
      if (!active3D) return 0.12;
      const terrainY = ctx.sampleHeightY(sx, sz);
      const trueZ = worldZToSceneY(wzCm, activeArea, true);
      const waterFloor = -0.02;
      // Floating sky islands or elevated towers stay above terrain cleanly
      if (trueZ > terrainY + 2.5) return Math.max(waterFloor, trueZ);
      // Aquatic / coastal Pals rest visibly on water surface instead of sinking below translucent water
      return Math.max(waterFloor, terrainY);
    },
    [],
  );

  // Refs for WebGL event loop
  const sceneCtxRef = useRef<SceneContext | null>(null);
  const markersRef = useRef<SelectedMarker[]>(markers);
  const areaRef = useRef<MapArea>(area);
  const is3DRef = useRef<boolean>(is3D);
  const layersRef = useRef<LayerOptions>(layers);
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const isPickingRef = useRef<boolean>(isPickingOnMap);
  const pickTargetRef = useRef<PlacementRequest | null>(pickTarget);
  const cursorPickRef = useRef<typeof cursorPickPreview>(cursorPickPreview);
  const bpPanelTabRef = useRef<BlueprintPanelTab>(bpPanelTab);

  markersRef.current = markers;
  areaRef.current = area;
  is3DRef.current = is3D;
  layersRef.current = layers;
  hoveredIdRef.current = hoveredMarker?.marker.id ?? null;
  selectedIdRef.current = selectedMarker?.id ?? null;
  isPickingRef.current = isPickingOnMap;
  pickTargetRef.current = pickTarget;
  cursorPickRef.current = cursorPickPreview;
  bpPanelTabRef.current = bpPanelTab;

  // Helper to load and cache image for 2D canvas
  const getCanvasImage = useCallback((src: string): HTMLImageElement | null => {
    const cache = imageCacheRef.current;
    const existing = cache.get(src);
    if (existing) {
      return existing.complete && existing.naturalWidth > 0 ? existing : null;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      request2dRedrawRef.current();
    };
    img.src = src;
    cache.set(src, img);
    return null;
  }, []);

  // Synchronized 2D overlay drawing
  const draw2dOverlay = useCallback(() => {
    const canvas = canvas2dRef.current;
    const ctx = sceneCtxRef.current;
    if (!canvas || !ctx) return;

    const g = canvas.getContext('2d');
    if (!g) return;

    const dpr = ctx.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;

    g.save();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const camera = ctx.camera;
    const activeArea = areaRef.current;
    const active3D = is3DRef.current;
    const activeLayers = layersRef.current;
    const activeMarkers = markersRef.current;
    const projVec = new THREE.Vector3();

    // Screen-space occupied label boxes so floating text never overlaps
    const labelBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];
    const tryPlaceLabelBox = (x: number, y: number, bw: number, bh: number) => {
      const pad = 4;
      const x1 = x - bw / 2 - pad;
      const x2 = x + bw / 2 + pad;
      const y1 = y - pad;
      const y2 = y + bh + pad;
      for (let i = 0; i < labelBoxes.length; i++) {
        const b = labelBoxes[i];
        if (x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1) return false;
      }
      labelBoxes.push({ x1, y1, x2, y2 });
      return true;
    };

    // 1. Named Region Labels (crisp dark-outlined typography matching the 3D atlas style)
    if (activeLayers.labels) {
      const regions = MAP_REGION_LABELS[activeArea] ?? [];
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineJoin = 'round';
      g.miterLimit = 2;
      for (const reg of regions) {
        const [rx, rz] = worldToSceneXZ(reg.wx, reg.wy, activeArea);
        const ry = active3D ? Math.max(0.2, ctx.sampleHeightY(rx, rz)) + 2.4 : 0.25;
        projVec.set(rx, ry, rz).project(camera);
        if (projVec.z < -1 || projVec.z > 1) continue;
        const px = (projVec.x * 0.5 + 0.5) * w;
        const py = (-projVec.y * 0.5 + 0.5) * h;
        if (px < 40 || px > w - 40 || py < 28 || py > h - 28) continue;

        const fontSize = reg.tier === 1 ? 15 : 13;
        g.font = `700 ${fontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
        const tw = g.measureText(reg.name).width;
        if (!tryPlaceLabelBox(px, py - fontSize * 0.5, tw, fontSize + 2)) continue;

        g.lineWidth = 4.2;
        g.strokeStyle = 'rgba(4, 9, 20, 0.92)';
        g.strokeText(reg.name, px, py);
        g.fillStyle = reg.tier === 1 ? '#f8fafc' : '#e2e8f0';
        g.fillText(reg.name, px, py);
      }
    }

    // 2. Origin (0,0) compass rose
    if (activeLayers.origin) {
      const origWorld = gameToWorld(0, 0);
      const [ox, oz] = worldToSceneXZ(origWorld.wx, origWorld.wy, activeArea);
      const oy = active3D ? ctx.sampleHeightY(ox, oz) + 1 : 0;
      projVec.set(ox, oy, oz).project(camera);
      if (projVec.z > -1 && projVec.z < 1) {
        const px = (projVec.x * 0.5 + 0.5) * w;
        const py = (-projVec.y * 0.5 + 0.5) * h;

        const compassImg = getCanvasImage(MAP_ICONS.origin);
        if (compassImg) {
          g.save();
          g.shadowColor = 'rgba(0,0,0,0.7)';
          g.shadowBlur = 8;
          g.drawImage(compassImg, px - 22, py - 22, 44, 44);
          g.restore();
        }
      }
    }

    const baseSprite = getCanvasImage(MAP_ICONS.base);

    // 3. Markers (skip flat circles for Pals already rendered as 3D models in 3D view!)
    for (const m of activeMarkers) {
      const renderedAs3DPal = active3D && activeLayers.pals3D && m.isPal3DCandidate;
      if (renderedAs3DPal) {
        const isActive = m.id === hoveredIdRef.current || m.id === selectedIdRef.current;
        if (!isActive) continue;
        const [sx, sz] = worldToSceneXZ(m.wx, m.wy, activeArea);
        const sy = getEntitySceneY(ctx, sx, sz, m.wz, activeArea, active3D) + 1.5;
        projVec.set(sx, sy, sz).project(camera);
        if (projVec.z < -1 || projVec.z > 1) continue;
        const px = (projVec.x * 0.5 + 0.5) * w;
        const py = (-projVec.y * 0.5 + 0.5) * h;
        g.beginPath();
        g.arc(px, py, 16, 0, Math.PI * 2);
        g.lineWidth = 2.5;
        g.strokeStyle = '#38bdf8';
        g.stroke();
        continue;
      }

      const [sx, sz] = worldToSceneXZ(m.wx, m.wy, activeArea);
      const sy = getEntitySceneY(ctx, sx, sz, m.wz, activeArea, active3D) + (active3D ? 1.5 : 0.1);
      projVec.set(sx, sy, sz).project(camera);

      if (projVec.z < -1 || projVec.z > 1) continue;

      const px = (projVec.x * 0.5 + 0.5) * w;
      const py = (-projVec.y * 0.5 + 0.5) * h;

      if (px < -48 || px > w + 48 || py < -48 || py > h + 48) continue;

      const isActive = m.id === hoveredIdRef.current || m.id === selectedIdRef.current;

      if (m.category === 'base') {
        drawBaseMarker(g, px, py, isActive, baseSprite);
      } else if (m.category === 'ruin') {
        drawAncientRuinArrow(g, px, py, isActive);
      } else if (m.category === 'main_mission' || m.category === 'sub_mission') {
        drawMissionMarker(g, px, py, m.category === 'main_mission' ? 'main' : 'sub', isActive);
      } else if (m.category === 'player') {
        drawPlayerPin(g, px, py - (m.isApproxLocation ? 8 : 0), isActive);
      } else if (
        m.category === 'alpha' ||
        m.category === 'boss' ||
        m.category === 'predator' ||
        m.category === 'base_pal' ||
        m.category === 'wild_pal'
      ) {
        const radius = isActive ? 16 : m.category === 'base_pal' || m.category === 'wild_pal' ? 11 : 13.5;
        const ringColor =
          m.category === 'alpha'
            ? '#ef4444'
            : m.category === 'boss'
              ? '#a855f7'
              : m.category === 'base_pal'
                ? '#3b82f6'
                : m.category === 'wild_pal'
                  ? '#10b981'
                  : '#38bdf8';

        g.beginPath();
        g.arc(px, py, radius, 0, Math.PI * 2);
        g.fillStyle = '#0f172a';
        g.fill();

        if (m.iconSrc) {
          const img = getCanvasImage(m.iconSrc);
          if (img) {
            g.save();
            g.beginPath();
            g.arc(px, py, radius - 1.5, 0, Math.PI * 2);
            g.clip();
            g.drawImage(
              img,
              px - (radius - 1.5),
              py - (radius - 1.5),
              (radius - 1.5) * 2,
              (radius - 1.5) * 2,
            );
            g.restore();
          }
        }

        g.beginPath();
        g.arc(px, py, radius, 0, Math.PI * 2);
        g.lineWidth = isActive ? 3 : 2;
        g.strokeStyle = ringColor;
        g.stroke();
      } else {
        const iconSize =
          m.category === 'fast_travel'
            ? isActive
              ? 28
              : 24
            : m.category === 'note' || m.category === 'peach'
              ? isActive
                ? 26
                : 22
              : m.category === 'skill_fruit'
                ? isActive
                  ? 22
                  : 18
                : isActive
                  ? 25
                  : 21;
        if (m.iconSrc) {
          const img = getCanvasImage(m.iconSrc);
          if (img) {
            g.save();
            if (m.unlocked && (m.category === 'fast_travel' || m.category === 'watchtower')) {
              g.shadowColor = 'rgba(56, 189, 248, 0.75)';
              g.shadowBlur = 6;
            }
            g.drawImage(img, px - iconSize / 2, py - iconSize / 2, iconSize, iconSize);
            g.restore();
          } else {
            g.beginPath();
            g.arc(px, py, 4.5, 0, Math.PI * 2);
            g.fillStyle = m.unlocked ? '#34d399' : '#60a5fa';
            g.fill();
          }
        }
      }

      if (
        activeLayers.labels &&
        (m.category === 'base' ||
          m.category === 'player' ||
          m.category === 'tower' ||
          m.category === 'fast_travel' ||
          m.category === 'watchtower')
      ) {
        g.font =
          m.category === 'base' || m.category === 'player'
            ? '700 11px "Plus Jakarta Sans", sans-serif'
            : '600 10.5px "Plus Jakarta Sans", sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'top';
        g.lineJoin = 'round';
        const txt = m.title;
        const tw = g.measureText(txt).width;
        const ly = m.category === 'base' ? py + 28 : m.category === 'player' ? py + 4 : py + 14;
        if (tryPlaceLabelBox(px, ly, tw, 13)) {
          g.lineWidth = 3.5;
          g.strokeStyle = 'rgba(4, 9, 20, 0.92)';
          g.strokeText(txt, px, ly + 1);
          g.fillStyle =
            m.category === 'player' ? '#7dd3fc' : m.category === 'base' ? '#93c5fd' : '#f1f5f9';
          g.fillText(txt, px, ly + 1);
        }
      }
    }

    // 4. Placement preview markers
    const lockedPick = pickTargetRef.current;
    if (lockedPick) {
      const [sx, sz] = worldToSceneXZ(lockedPick.wx, lockedPick.wy, activeArea);
      const sy = getEntitySceneY(ctx, sx, sz, lockedPick.wz, activeArea, active3D) + 1.5;
      projVec.set(sx, sy, sz).project(camera);
      if (projVec.z >= -1 && projVec.z <= 1) {
        const px = (projVec.x * 0.5 + 0.5) * w;
        const py = (-projVec.y * 0.5 + 0.5) * h;
        drawPlacementMarker(
          g,
          px,
          py,
          lockedPick.gameX,
          lockedPick.gameY,
          'locked',
          lockedPick.label,
          baseSprite,
        );
      }
    }

    const cursorPick = cursorPickRef.current;
    if (isPickingRef.current && cursorPick) {
      const [sx, sz] = worldToSceneXZ(cursorPick.wx, cursorPick.wy, activeArea);
      const sy = active3D ? ctx.sampleHeightY(sx, sz) + 1.5 : 0.25;
      projVec.set(sx, sy, sz).project(camera);
      if (projVec.z >= -1 && projVec.z <= 1) {
        const px = (projVec.x * 0.5 + 0.5) * w;
        const py = (-projVec.y * 0.5 + 0.5) * h;
        drawPlacementMarker(
          g,
          px,
          py,
          cursorPick.gameX,
          cursorPick.gameY,
          'cursor',
          'Drop here',
          baseSprite,
        );
      }
    }

    g.restore();
  }, [getCanvasImage, getEntitySceneY]);

  const draw2dOverlayRef = useRef(draw2dOverlay);
  draw2dOverlayRef.current = draw2dOverlay;
  request2dRedrawRef.current = () => {
    sceneCtxRef.current?.requestRender();
  };

  useEffect(() => {
    sceneCtxRef.current?.requestRender();
  }, [markers, layers, hoveredMarker, selectedMarker, area, is3D]);

  // Smooth camera focus helper
  const focusWorldPoint = useCallback((wx: number, wy: number, zoomDistance?: number) => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const [sx, sz] = worldToSceneXZ(wx, wy, areaRef.current);
    if (is3DRef.current) {
      const sy = ctx.sampleHeightY(sx, sz);
      const d = zoomDistance ?? 62;
      ctx.transitionTo(new THREE.Vector3(sx, sy + d * 0.72, sz + d * 0.92), new THREE.Vector3(sx, sy + 1, sz));
    } else {
      const h = zoomDistance ?? 95;
      ctx.transitionTo(new THREE.Vector3(sx, h, sz), new THREE.Vector3(sx, 0, sz));
    }
  }, []);

  // Initialize Three.js WebGL terrain, sky dome, translucent ocean, lights, and requestRender pipeline ONCE
  useEffect(() => {
    const container = mountRef.current;
    const overlayCanvas = canvas2dRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const initialW = container.clientWidth || 1000;
    const initialH = container.clientHeight || 680;
    const syncOverlaySize = (w: number, h: number) => {
      if (!overlayCanvas) return;
      overlayCanvas.width = Math.max(1, Math.floor(w * dpr));
      overlayCanvas.height = Math.max(1, Math.floor(h * dpr));
      overlayCanvas.style.width = `${w}px`;
      overlayCanvas.style.height = `${h}px`;
    };
    syncOverlaySize(initialW, initialH);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(dpr);
    renderer.setSize(initialW, initialH);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#071322');
    scene.fog = new THREE.FogExp2('#0e243a', 0.00072);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    // Atmospheric twilight-to-horizon Sky Dome
    const skyGeo = new THREE.SphereGeometry(1450, 32, 20);
    const skyPos = skyGeo.attributes.position as THREE.BufferAttribute;
    const skyColors = new Float32Array(skyPos.count * 3);
    const cZenith = new THREE.Color('#030711');
    const cMid = new THREE.Color('#09192c');
    const cHorizon = new THREE.Color('#13324d');
    const cTmp = new THREE.Color();
    for (let i = 0; i < skyPos.count; i++) {
      const ny = THREE.MathUtils.clamp(skyPos.getY(i) / 1450, -0.2, 1);
      if (ny > 0.28) {
        cTmp.lerpColors(cMid, cZenith, (ny - 0.28) / 0.72);
      } else {
        cTmp.lerpColors(cHorizon, cMid, THREE.MathUtils.clamp(ny / 0.28, 0, 1));
      }
      skyColors[i * 3] = cTmp.r;
      skyColors[i * 3 + 1] = cTmp.g;
      skyColors[i * 3 + 2] = cTmp.b;
    }
    skyGeo.setAttribute('color', new THREE.BufferAttribute(skyColors, 3));
    const skyMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    scene.add(skyDome);

    const camera = new THREE.PerspectiveCamera(45, initialW / Math.max(1, initialH), 0.5, 2900);
    // Start framed gracefully over central Palpagos Islands in 3D view
    const startTargetXZ = worldToSceneXZ(-342000, 198000, 'MainMap');
    camera.position.set(startTargetXZ[0], 54, startTargetXZ[1] + 74);

    const controls = new OrbitControls(camera, container);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.minDistance = 12;
    controls.maxDistance = 760;
    controls.target.set(startTargetXZ[0], 2, startTargetXZ[1]);
    controls.screenSpacePanning = true;
    controls.enableRotate = true;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };

    const hemi = new THREE.HemisphereLight(0xa5d8ff, 0x16243b, 1.15);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4e0, 1.85);
    sun.position.set(165, 245, 145);
    if (!isSoftwareGl) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.near = 20;
      sun.shadow.camera.far = 740;
      const d = 195;
      sun.shadow.camera.left = -d;
      sun.shadow.camera.right = d;
      sun.shadow.camera.top = d;
      sun.shadow.camera.bottom = -d;
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.02;
    }
    scene.add(sun);

    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.55);
    rimLight.position.set(-180, 120, -160);
    scene.add(rimLight);

    // Translucent rippled ocean water + deep ocean abyss bed so shallow turquoise coastal reefs show cleanly
    const waterBumpTex = createWaterRippleBumpTexture(maxAniso);
    const waterGeo = new THREE.PlaneGeometry(WORLD_SPAN * 3.0, WORLD_SPAN * 3.0);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x0b3557,
      roughness: 0.16,
      metalness: 0.52,
      bumpMap: waterBumpTex,
      bumpScale: 0.16,
      envMapIntensity: 1.2,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.y = -0.06;
    waterMesh.renderOrder = 2;
    waterMesh.visible = is3DRef.current;
    scene.add(waterMesh);

    const abyssGeo = new THREE.PlaneGeometry(WORLD_SPAN * 3.0, WORLD_SPAN * 3.0);
    abyssGeo.rotateX(-Math.PI / 2);
    const abyssMat = new THREE.MeshBasicMaterial({ color: 0x051425 });
    const abyssMesh = new THREE.Mesh(abyssGeo, abyssMat);
    abyssMesh.position.y = -4.9;
    abyssMesh.visible = is3DRef.current;
    scene.add(abyssMesh);

    const pals3DGroup = new THREE.Group();
    scene.add(pals3DGroup);

    const landmarks3DGroup = new THREE.Group();
    scene.add(landmarks3DGroup);

    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const projVec = new THREE.Vector3();

    let frameId = 0;
    let pollTimeoutId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;

    let transitionStart: {
      fromPos: THREE.Vector3;
      toPos: THREE.Vector3;
      fromTar: THREE.Vector3;
      toTar: THREE.Vector3;
      startTime: number;
      duration: number;
    } | null = null;

    const afterDraw = (cb: () => void) => {
      if (disposed) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          pollTimeoutId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          pollTimeoutId = window.setTimeout(cb, 80);
        }
      };
      pollTimeoutId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        const now = performance.now();

        if (transitionStart) {
          const elapsed = now - transitionStart.startTime;
          const t = Math.min(1, elapsed / transitionStart.duration);
          const ease = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
          camera.position.lerpVectors(transitionStart.fromPos, transitionStart.toPos, ease);
          controls.target.lerpVectors(transitionStart.fromTar, transitionStart.toTar, ease);
          if (t >= 1) transitionStart = null;
          else renderDirty = true;
        }

        controls.update();

        // Adaptive distance-based 3D Pal sizing so bosses read crisply without crowding
        const camPos = camera.position;
        const palTargets = ctx.palScaleTargets;
        for (let i = 0; i < palTargets.length; i++) {
          const obj = palTargets[i];
          const dist = camPos.distanceTo(obj.position);
          const s = THREE.MathUtils.clamp(dist * 0.015, 1.15, 3.6);
          obj.scale.setScalar(s);
        }

        renderer.render(scene, camera);
        draw2dOverlayRef.current();

        const polar = controls.getPolarAngle();
        setHudPitch(is3DRef.current ? (polar * 180) / Math.PI : 0);
        setCameraAzimuth(controls.getAzimuthalAngle());
        const dist = Math.max(1, camPos.distanceTo(controls.target));
        setHudZoom(Math.max(0.5, Math.min(8.0, 420 / dist)));

        const done = () => {
          renderBusy = false;
          if (renderDirty && !disposed) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    const transitionTo = (toPos: THREE.Vector3, toTar: THREE.Vector3, duration = 600) => {
      transitionStart = {
        fromPos: camera.position.clone(),
        toPos: toPos.clone(),
        fromTar: controls.target.clone(),
        toTar: toTar.clone(),
        startTime: performance.now(),
        duration,
      };
      requestRender();
    };

    const ctx: SceneContext = {
      scene,
      camera,
      controls,
      renderer,
      sun,
      terrainMesh: null,
      terrainHeights: null,
      waterMesh,
      pals3DGroup,
      landmarks3DGroup,
      hitTargetToMarker: new Map(),
      palScaleTargets: [],
      isSoftwareGl,
      sampleHeightY: (sx: number, sz: number) =>
        sampleDemGridHeightBilinear(
          ctx.terrainHeights,
          sx,
          sz,
          TERRAIN_SEGMENTS,
          is3DRef.current ? TERRAIN_3D_RELIEF_SCALE : TERRAIN_2D_RELIEF_SCALE,
        ),
      requestRender,
      transitionTo,
      setTerrainMode: (use3D: boolean) => {
        waterMesh.visible = use3D;
        abyssMesh.visible = use3D;
        skyDome.visible = use3D;
        controls.enableRotate = use3D;
        controls.maxPolarAngle = use3D ? Math.PI * 0.48 : 0.0001;
        controls.mouseButtons = {
          LEFT: use3D ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: THREE.MOUSE.ROTATE,
        };
        const mesh = ctx.terrainMesh;
        if (mesh && ctx.terrainHeights) {
          const geo = mesh.geometry;
          const pos = geo.attributes.position as THREE.BufferAttribute;
          const scale = use3D ? TERRAIN_3D_RELIEF_SCALE : TERRAIN_2D_RELIEF_SCALE;
          for (let i = 0; i < pos.count; i++) {
            pos.setY(i, ctx.terrainHeights[i] * scale);
          }
          pos.needsUpdate = true;
          geo.computeVertexNormals();
        }
        pals3DGroup.visible = use3D;
        landmarks3DGroup.visible = use3D;
        requestRender();
      },
    };
    sceneCtxRef.current = ctx;

    controls.addEventListener('start', () => {
      transitionStart = null;
    });
    controls.addEventListener('change', requestRender);

    // Hit test both 3D Pal targets and 2D screen-projected markers
    const findHitMarker = (
      mouseX: number,
      mouseY: number,
      rect: DOMRect,
      radius: number,
    ): SelectedMarker | null => {
      // 1. Check 3D raycast against visible 3D Pal meshes in 3D view
      if (is3DRef.current && layersRef.current.pals3D && ctx.hitTargetToMarker.size > 0) {
        pointer.x = (mouseX / Math.max(1, rect.width)) * 2 - 1;
        pointer.y = -(mouseY / Math.max(1, rect.height)) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const targets = [...ctx.hitTargetToMarker.keys()];
        const hits = raycaster.intersectObjects(targets, false);
        if (hits.length > 0) {
          const found3D = ctx.hitTargetToMarker.get(hits[0].object);
          if (found3D) return found3D;
        }
      }

      // 2. Fallback to projected 2D marker pins
      const list = markersRef.current;
      for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i];
        const [sx, sz] = worldToSceneXZ(m.wx, m.wy, areaRef.current);
        const sy = getEntitySceneY(ctx, sx, sz, m.wz, areaRef.current, is3DRef.current) + 1.5;
        projVec.set(sx, sy, sz).project(camera);
        if (projVec.z < -1 || projVec.z > 1) continue;
        const px = (projVec.x * 0.5 + 0.5) * rect.width;
        const py = (-projVec.y * 0.5 + 0.5) * rect.height;
        const hitPy = m.category === 'player' ? py - 10 : py;
        const hitR = m.category === 'base' ? 24 : radius;
        if (Math.hypot(mouseX - px, mouseY - hitPy) <= hitR) {
          return m;
        }
      }
      return null;
    };

    let isDragging = false;
    let downPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
      isDragging = false;
      transitionStart = null;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 4) {
        isDragging = true;
      }

      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      pointer.x = (mouseX / Math.max(1, rect.width)) * 2 - 1;
      pointer.y = -(mouseY / Math.max(1, rect.height)) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hitPoint = new THREE.Vector3();
      let gotHit = false;
      if (is3DRef.current && ctx.terrainMesh) {
        const hits = raycaster.intersectObject(ctx.terrainMesh, false);
        if (hits.length > 0) {
          hitPoint.copy(hits[0].point);
          gotHit = true;
        }
      }
      if (!gotHit) {
        gotHit = Boolean(raycaster.ray.intersectPlane(groundPlane, hitPoint));
      }
      if (gotHit) {
        const wCoord = sceneXZToWorld(hitPoint.x, hitPoint.z, areaRef.current);
        const gCoord = worldToGame(wCoord.wx, wCoord.wy);
        setHudCoords(gCoord);
        if (isPickingRef.current) {
          setCursorPickPreview({ wx: wCoord.wx, wy: wCoord.wy, gameX: gCoord.x, gameY: gCoord.y });
          requestRender();
        }
      }

      if (isPickingRef.current) {
        container.style.cursor = 'crosshair';
        setHoveredMarker(null);
        return;
      }

      const found = findHitMarker(mouseX, mouseY, rect, 16);
      if (found) {
        container.style.cursor = 'pointer';
        setHoveredMarker({ marker: found, px: mouseX, py: mouseY });
      } else {
        container.style.cursor = is3DRef.current ? 'grab' : 'default';
        setHoveredMarker(null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isDragging) return;
      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      if (isPickingRef.current) {
        pointer.x = (mouseX / Math.max(1, rect.width)) * 2 - 1;
        pointer.y = -(mouseY / Math.max(1, rect.height)) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hitPoint = new THREE.Vector3();
        let gotHit = false;
        if (is3DRef.current && ctx.terrainMesh) {
          const hits = raycaster.intersectObject(ctx.terrainMesh, false);
          if (hits.length > 0) {
            hitPoint.copy(hits[0].point);
            gotHit = true;
          }
        }
        if (!gotHit) {
          gotHit = Boolean(raycaster.ray.intersectPlane(groundPlane, hitPoint));
        }
        if (gotHit) {
          const wCoord = sceneXZToWorld(hitPoint.x, hitPoint.z, areaRef.current);
          const gCoord = worldToGame(wCoord.wx, wCoord.wy);
          const elevCm = sceneYToUnrealZ(
            ctx.sampleHeightY(hitPoint.x, hitPoint.z),
            areaRef.current,
            is3DRef.current,
          );
          setPickTarget({
            wx: wCoord.wx,
            wy: wCoord.wy,
            wz: elevCm,
            gameX: gCoord.x,
            gameY: gCoord.y,
            yawDeg: 0,
            label: bpPanelTabRef.current === 'move' ? 'Move destination' : 'New base location',
          });
          requestRender();
        }
        return;
      }

      const clicked = findHitMarker(mouseX, mouseY, rect, 18);
      if (clicked && clicked.category === 'base') {
        const baseId = clicked.id.replace(/^base-/, '');
        setSelectedBaseId(baseId);
        setBpPanelTab('actions');
        setBpPanelOpen(true);
        setSelectedMarker(null);
        return;
      }
      setSelectedMarker(clicked);
    };

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth || 800;
      const h = container.clientHeight || 600;
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      syncOverlaySize(w, h);
      requestRender();
    });
    resizeObserver.observe(container);

    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(pollTimeoutId);
      resizeObserver.disconnect();
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      envTex.dispose();
      skyGeo.dispose();
      skyMat.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      waterBumpTex.dispose();
      abyssGeo.dispose();
      abyssMat.dispose();
      if (ctx.terrainMesh) {
        ctx.terrainMesh.geometry.dispose();
        const tm = ctx.terrainMesh.material as THREE.MeshStandardMaterial;
        tm.map?.dispose();
        tm.bumpMap?.dispose();
        tm.dispose();
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneCtxRef.current = null;
    };
  }, [getEntitySceneY]);

  // Load high-res 512px satellite tiles + full-precision bilinear DEM terrain + relief shading
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    let cancelled = false;
    setLoadingTerrain(true);

    const cfg = MAP_AREAS[area];
    const maxTexSize = Math.min(4096, ctx.renderer.capabilities.maxTextureSize || 2048);

    const satGrid = 1 << cfg.satZoom;
    const rawSatPx = satGrid * cfg.tileSizePx;
    const satCanvasPx = Math.min(maxTexSize, rawSatPx);
    const satDrawTilePx = satCanvasPx / satGrid;

    const demGrid = 1 << cfg.demZoom;
    const demTotalPx = Math.min(2048, demGrid * cfg.tileSizePx);
    const demDrawTilePx = demTotalPx / demGrid;

    const detailBumpTex = createTerrainDetailBumpTexture(ctx.renderer.capabilities.getMaxAnisotropy());

    (async () => {
      const colorCanvas = document.createElement('canvas');
      colorCanvas.width = satCanvasPx;
      colorCanvas.height = satCanvasPx;
      const cCtx = colorCanvas.getContext('2d')!;
      cCtx.fillStyle = '#07223a';
      cCtx.fillRect(0, 0, satCanvasPx, satCanvasPx);

      const demCanvas = document.createElement('canvas');
      demCanvas.width = demTotalPx;
      demCanvas.height = demTotalPx;
      const dCtx = demCanvas.getContext('2d', { willReadFrequently: true })!;
      dCtx.fillStyle = '#61a800';
      dCtx.fillRect(0, 0, demTotalPx, demTotalPx);

      const satJobs: Promise<void>[] = [];
      for (let x = 0; x < satGrid; x++) {
        for (let y = 0; y < satGrid; y++) {
          satJobs.push(
            loadImage(`/assets/maps/${cfg.tileDir}/${cfg.satZoom}/${x}/${y}.webp`).then((satImg) => {
              if (!satImg) return;
              cCtx.save();
              cCtx.filter = 'contrast(1.06) saturate(1.12)';
              cCtx.drawImage(satImg, x * satDrawTilePx, y * satDrawTilePx, satDrawTilePx, satDrawTilePx);
              cCtx.restore();
            }),
          );
        }
      }

      const demJobs: Promise<void>[] = [];
      for (let x = 0; x < demGrid; x++) {
        for (let y = 0; y < demGrid; y++) {
          demJobs.push(
            loadImage(`/assets/maps/dem/${cfg.tileDir}/${cfg.demZoom}/${x}/${y}.png`).then((demImg) => {
              if (demImg) dCtx.drawImage(demImg, x * demDrawTilePx, y * demDrawTilePx, demDrawTilePx, demDrawTilePx);
            }),
          );
        }
      }

      await Promise.all([...satJobs, ...demJobs]);
      if (cancelled || !sceneCtxRef.current) {
        detailBumpTex.dispose();
        return;
      }

      const demPixels = dCtx.getImageData(0, 0, demTotalPx, demTotalPx).data;

      if (ctx.terrainMesh) {
        ctx.scene.remove(ctx.terrainMesh);
        ctx.terrainMesh.geometry.dispose();
        const oldMat = ctx.terrainMesh.material as THREE.MeshStandardMaterial;
        oldMat.map?.dispose();
        oldMat.bumpMap?.dispose();
        oldMat.dispose();
        ctx.terrainMesh = null;
      }

      const geo = new THREE.PlaneGeometry(WORLD_SPAN, WORLD_SPAN, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
      geo.rotateX(-Math.PI / 2);

      const posAttr = geo.attributes.position as THREE.BufferAttribute;
      const heights = new Float32Array(posAttr.count);
      const rawElevs = new Float32Array(posAttr.count);

      for (let i = 0; i < posAttr.count; i++) {
        const u = THREE.MathUtils.clamp(posAttr.getX(i) / WORLD_SPAN + 0.5, 0, 1);
        const v = THREE.MathUtils.clamp(posAttr.getZ(i) / WORLD_SPAN + 0.5, 0, 1);
        const elevM = sampleDemPixelsBilinearMeters(demPixels, demTotalPx, u, v);
        rawElevs[i] = elevM;
        heights[i] = elevationMetersToBaseHeight(elevM, area);
      }

      const initialScale = is3DRef.current ? TERRAIN_3D_RELIEF_SCALE : TERRAIN_2D_RELIEF_SCALE;
      for (let i = 0; i < posAttr.count; i++) {
        posAttr.setY(i, heights[i] * initialScale);
      }
      posAttr.needsUpdate = true;
      geo.computeVertexNormals();

      // Compute subtle slope-ambient + shallow-reef tint vertex colors for dramatic 3D cliff relief
      const normAttr = geo.attributes.normal as THREE.BufferAttribute;
      const vertColors = new Float32Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        const elevM = rawElevs[i];
        const ny = normAttr.getY(i);
        const slopeShade = ny < 0.85 ? 0.78 + 0.22 * THREE.MathUtils.clamp(ny / 0.85, 0, 1) : 1.0;

        if (elevM < -6) {
          const depthT = THREE.MathUtils.clamp((-elevM - 6) / 24, 0, 1);
          vertColors[i * 3] = THREE.MathUtils.lerp(0.84, 0.42, depthT) * slopeShade;
          vertColors[i * 3 + 1] = THREE.MathUtils.lerp(0.98, 0.65, depthT) * slopeShade;
          vertColors[i * 3 + 2] = THREE.MathUtils.lerp(1.0, 0.84, depthT) * slopeShade;
        } else if (elevM < 0) {
          vertColors[i * 3] = 0.86 * slopeShade;
          vertColors[i * 3 + 1] = 0.98 * slopeShade;
          vertColors[i * 3 + 2] = 1.0 * slopeShade;
        } else {
          vertColors[i * 3] = slopeShade;
          vertColors[i * 3 + 1] = slopeShade;
          vertColors[i * 3 + 2] = slopeShade;
        }
      }
      geo.setAttribute('color', new THREE.BufferAttribute(vertColors, 3));

      const mapTex = new THREE.CanvasTexture(colorCanvas);
      mapTex.colorSpace = THREE.SRGBColorSpace;
      mapTex.anisotropy = ctx.renderer.capabilities.getMaxAnisotropy();
      mapTex.needsUpdate = true;

      const mat = new THREE.MeshStandardMaterial({
        map: mapTex,
        bumpMap: detailBumpTex,
        bumpScale: 0.42,
        vertexColors: true,
        roughness: 0.84,
        metalness: 0.04,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = !ctx.isSoftwareGl;
      ctx.terrainMesh = mesh;
      ctx.terrainHeights = heights;
      ctx.scene.add(mesh);

      setLoadingTerrain(false);
      ctx.requestRender();
    })();

    return () => {
      cancelled = true;
    };
  }, [area]);

  // Populate & dispose 3D Pals and 3D Landmarks (Statues, Base Beacons, Range Rings) whenever relevant state updates
  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;

    const palDisposers: (() => void)[] = [];
    const extraDisposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[] } = {
      geometries: [],
      materials: [],
    };
    let cancelled = false;

    const clearGroups = () => {
      ctx.hitTargetToMarker.clear();
      ctx.palScaleTargets = [];
      while (ctx.pals3DGroup.children.length > 0) {
        ctx.pals3DGroup.remove(ctx.pals3DGroup.children[0]);
      }
      while (ctx.landmarks3DGroup.children.length > 0) {
        ctx.landmarks3DGroup.remove(ctx.landmarks3DGroup.children[0]);
      }
    };

    clearGroups();
    ctx.pals3DGroup.visible = is3D && layers.pals3D;
    ctx.landmarks3DGroup.visible = is3D;

    if (!loadingTerrain && is3D) {
      // 1. 3D Pal models (Alpha Bosses, Field Bosses, Predators, Base Workers, Wild Pals)
      if (layers.pals3D) {
        const palMarkers = markers.filter((m) => m.isPal3DCandidate && m.characterId);
        const palettePromises: Promise<void>[] = [];

        for (const m of palMarkers) {
          const cid = (m.characterId || '').replace(/^BOSS_/i, '').toLowerCase();
          const catMeta = palCatalogMap.get(cid);
          const handle: ProceduralPalHandle = buildProceduralPal3D({
            characterId: m.characterId || 'SheepBall',
            displayName: m.title,
            level: m.level,
            elements: catMeta?.elements ?? ['Neutral'],
            size: catMeta?.size ?? 'M',
            spriteUrl: m.iconSrc,
            category:
              m.category === 'alpha' ||
              m.category === 'boss' ||
              m.category === 'predator' ||
              m.category === 'base_pal' ||
              m.category === 'wild_pal'
                ? m.category
                : 'boss',
            showLabel: layers.labels,
          });
          palDisposers.push(handle.dispose);

          const [sx, sz] = worldToSceneXZ(m.wx, m.wy, area);
          const terrainY = ctx.sampleHeightY(sx, sz);
          const groundY = getEntitySceneY(ctx, sx, sz, m.wz, area, true);
          handle.group.position.set(sx, groundY + handle.baseHeightOffset, sz);

          // Deterministic varied facing angle around center
          const yawSeed = Math.abs((m.wx * 0.0013 + m.wy * 0.0029) % (Math.PI * 2));
          handle.group.rotation.y = yawSeed;

          // Sky-Island elevation tether column when floating far above sea level DEM
          if (groundY > terrainY + 2.8) {
            const beamHeight = groundY - terrainY;
            const beamGeo = new THREE.CylinderGeometry(0.14, 0.24, beamHeight, 8);
            const beamMat = new THREE.MeshBasicMaterial({
              color: 0x38bdf8,
              transparent: true,
              opacity: 0.26,
              depthWrite: false,
            });
            extraDisposables.geometries.push(beamGeo);
            extraDisposables.materials.push(beamMat);
            const beam = new THREE.Mesh(beamGeo, beamMat);
            beam.position.set(sx, terrainY + beamHeight * 0.5, sz);
            ctx.landmarks3DGroup.add(beam);
          }

          ctx.pals3DGroup.add(handle.group);
          ctx.palScaleTargets.push(handle.group);
          ctx.hitTargetToMarker.set(handle.hitTarget, m);

          if (handle.paletteReadyPromise) {
            palettePromises.push(handle.paletteReadyPromise);
          }
        }

        if (palettePromises.length > 0) {
          Promise.allSettled(palettePromises).then(() => {
            if (!cancelled) ctx.requestRender();
          });
        }
      }

      // 2. 3D Guild Base Range Rings & Beacons
      const baseRadiusScene = 150 * getAreaMetersToScene(area);
      const ringGeo = new THREE.RingGeometry(baseRadiusScene * 0.96, baseRadiusScene, 48);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x3b82f6,
        transparent: true,
        opacity: 0.58,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beamGeo = new THREE.CylinderGeometry(0.32, 0.5, 6.5, 12);
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      extraDisposables.geometries.push(ringGeo, beamGeo);
      extraDisposables.materials.push(ringMat, beamMat);

      for (const b of visibleBases) {
        const [sx, sz] = worldToSceneXZ(b.wx, b.wy, area);
        const groundY = getEntitySceneY(ctx, sx, sz, b.wz, area, true);

        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.set(sx, groundY + 0.25, sz);
        ctx.landmarks3DGroup.add(ring);

        const pillar = new THREE.Mesh(beamGeo, beamMat);
        pillar.position.set(sx, groundY + 3.25, sz);
        ctx.landmarks3DGroup.add(pillar);
      }

      // 3. Real bundled .glb 3D Fast Travel, Watchtower & Tower Boss Landmarks (/assets/models/mapobjects)
      if (layers.statues3D && poiData) {
        const { min, max } = MAP_AREAS[area];
        const ftTargets = poiData.fastTravel
          .filter((ft) => ft.x >= min.x && ft.x <= max.x && ft.y >= min.y && ft.y <= max.y)
          .filter((ft) => (ft.kind === 'watchtower' ? layers.watchtowers : layers.fastTravel))
          .slice(0, 64);

        const towerTargets = layers.towerBosses
          ? poiData.towers.filter((t) => t.x >= min.x && t.x <= max.x && t.y >= min.y && t.y <= max.y)
          : [];

        if (ftTargets.length > 0 || towerTargets.length > 0) {
          Promise.all([
            loadMapObjectGlbClone('SM_FastTravelStatue_61071e'),
            loadMapObjectGlbClone('SM_FastTravelStatueVariant_185d80'),
            loadMapObjectGlbClone('SM_pal_b07_PaldiumCrystal_02_3e214b'),
          ]).then(([ftTemplate, watchTemplate, crystalTemplate]) => {
            if (cancelled || !sceneCtxRef.current) return;
            for (const ft of ftTargets) {
              const tpl = ft.kind === 'watchtower' ? watchTemplate ?? ftTemplate : ftTemplate;
              if (!tpl) continue;
              const clone = tpl.clone(true);
              const [sx, sz] = worldToSceneXZ(ft.x, ft.y, area);
              const gy = getEntitySceneY(ctx, sx, sz, ft.z, area, true);
              clone.position.set(sx, gy, sz);
              clone.scale.setScalar(ft.kind === 'watchtower' ? 1.2 : 0.95);
              ctx.landmarks3DGroup.add(clone);
            }
            if (crystalTemplate) {
              for (const tw of towerTargets) {
                const clone = crystalTemplate.clone(true);
                const [sx, sz] = worldToSceneXZ(tw.x, tw.y, area);
                const gy = getEntitySceneY(ctx, sx, sz, tw.z, area, true);
                clone.position.set(sx, gy, sz);
                clone.scale.setScalar(1.35);
                ctx.landmarks3DGroup.add(clone);
              }
            }
            ctx.requestRender();
          });
        }
      }
    }

    ctx.requestRender();

    return () => {
      cancelled = true;
      clearGroups();
      for (const disposePal of palDisposers) disposePal();
      for (const g of extraDisposables.geometries) g.dispose();
      for (const m of extraDisposables.materials) m.dispose();
    };
  }, [
    area,
    is3D,
    loadingTerrain,
    markers,
    layers.pals3D,
    layers.labels,
    layers.statues3D,
    layers.fastTravel,
    layers.watchtowers,
    layers.towerBosses,
    visibleBases,
    poiData,
    palCatalogMap,
    getEntitySceneY,
  ]);

  // Focus base passed from Guild view
  useEffect(() => {
    if (!focusBaseCoord) return;
    focusWorldPoint(focusBaseCoord.wx, focusBaseCoord.wy, 72);
    onClearFocus?.();
  }, [focusBaseCoord, focusWorldPoint, onClearFocus]);

  const setViewMode = (nextIs3D: boolean) => {
    if (nextIs3D === is3D) return;
    setIs3D(nextIs3D);
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    ctx.setTerrainMode(nextIs3D);
    if (nextIs3D) {
      ctx.transitionTo(
        new THREE.Vector3(ctx.controls.target.x, 115, ctx.controls.target.z + 145),
        new THREE.Vector3(ctx.controls.target.x, 2, ctx.controls.target.z),
      );
    } else {
      ctx.transitionTo(
        new THREE.Vector3(ctx.controls.target.x, 420, ctx.controls.target.z),
        new THREE.Vector3(ctx.controls.target.x, 0, ctx.controls.target.z),
      );
    }
  };

  const handleResetCompass = () => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    if (is3D) {
      ctx.transitionTo(
        new THREE.Vector3(ctx.controls.target.x, 115, ctx.controls.target.z + 145),
        new THREE.Vector3(ctx.controls.target.x, 2, ctx.controls.target.z),
      );
    } else {
      ctx.transitionTo(
        new THREE.Vector3(ctx.controls.target.x, 420, ctx.controls.target.z),
        new THREE.Vector3(ctx.controls.target.x, 0, ctx.controls.target.z),
      );
    }
  };

  const handleFitCenter = () => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    if (is3D) {
      ctx.transitionTo(new THREE.Vector3(0, 210, 235), new THREE.Vector3(0, 0, 0));
    } else {
      ctx.transitionTo(new THREE.Vector3(0, 420, 0), new THREE.Vector3(0, 0, 0));
    }
  };

  const handleZoom = (direction: 'in' | 'out') => {
    const ctx = sceneCtxRef.current;
    if (!ctx) return;
    const factor = direction === 'in' ? 0.72 : 1.38;
    const dir = new THREE.Vector3().subVectors(ctx.camera.position, ctx.controls.target);
    dir.multiplyScalar(factor);
    const len = dir.length();
    if (len >= ctx.controls.minDistance && len <= ctx.controls.maxDistance) {
      ctx.camera.position.copy(ctx.controls.target).add(dir);
      ctx.controls.update();
      ctx.requestRender();
    }
  };

  const handleShowAll = () => {
    setLayers((prev) => ({
      ...prev,
      origin: true,
      players: true,
      bases: true,
      labels: true,
      pals3D: true,
      includeWildPals: true,
      statues3D: true,
      mainMissions: true,
      subMissions: true,
      fastTravel: true,
      watchtowers: true,
      towerBosses: true,
      dungeons: true,
      ancientRuins: true,
      relics: true,
      journals: true,
      skillFruits: true,
      peaches: true,
      alphaPals: true,
      bosses: true,
      predatorPals: true,
      bountyTargets: true,
      camps: true,
    }));
    setHideUnlockedFt(false);
    setHideUnlockedWatch(false);
    setHideCollectedRelics(false);
    if (world) {
      setLoadedPlayerIds(world.players.map((p) => p.id));
      setLoadedGuildIds(world.guilds.map((g) => g.id));
    }
  };

  const handleHideAll = () => {
    setLayers((prev) => ({
      ...prev,
      origin: false,
      players: false,
      bases: false,
      labels: false,
      includeWildPals: false,
      statues3D: false,
      mainMissions: false,
      subMissions: false,
      fastTravel: false,
      watchtowers: false,
      towerBosses: false,
      dungeons: false,
      ancientRuins: false,
      relics: false,
      journals: false,
      skillFruits: false,
      peaches: false,
      alphaPals: false,
      bosses: false,
      predatorPals: false,
      bountyTargets: false,
      camps: false,
    }));
  };

  const toggleSection = (section: string) => {
    setCollapsedSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  const handleSelectPlayerDropdown = (playerId: string) => {
    if (!playerId) {
      setLoadedPlayerIds([]);
      return;
    }
    if (playerId === '__ALL__') {
      setLoadedPlayerIds(allPlayers.map((p) => p.id));
      setLayers((p) => ({ ...p, players: true }));
      const first = allPlayers[0];
      if (first) focusWorldPoint(first.wx, first.wy, 85);
      return;
    }
    setLoadedPlayerIds([playerId]);
    setLayers((p) => ({ ...p, players: true }));
    const target = allPlayers.find((p) => p.id === playerId);
    if (target) focusWorldPoint(target.wx, target.wy, 75);
  };

  const handleSelectGuildDropdown = (guildId: string) => {
    if (!guildId) {
      setLoadedGuildIds([]);
      return;
    }
    if (guildId === '__ALL__') {
      setLoadedGuildIds((world?.guilds ?? []).map((g) => g.id));
      setLayers((p) => ({ ...p, bases: true }));
      const first = allBases[0];
      if (first) focusWorldPoint(first.wx, first.wy, 95);
      return;
    }
    setLoadedGuildIds([guildId]);
    setLayers((p) => ({ ...p, bases: true }));
    const firstBase = allBases.find((b) => b.guildId === guildId);
    if (firstBase) focusWorldPoint(firstBase.wx, firstBase.wy, 78);
  };

  const loadedPlayerEntries = useMemo(
    () => allPlayers.filter((p) => loadedPlayerIds.includes(p.id)),
    [allPlayers, loadedPlayerIds],
  );

  const selectedPlayerValue =
    loadedPlayerIds.length === 0
      ? ''
      : loadedPlayerIds.length === allPlayers.length && allPlayers.length > 1
        ? '__ALL__'
        : loadedPlayerIds[0];

  const selectedGuildValue =
    loadedGuildIds.length === 0
      ? ''
      : loadedGuildIds.length === (world?.guilds.length ?? 0) && (world?.guilds.length ?? 0) > 1
        ? '__ALL__'
        : loadedGuildIds[0];

  return (
    <div className="relative h-[calc(100vh-2.75rem)] w-full select-none overflow-hidden bg-[#0a0f1d]">
      {/* Three.js WebGL Mount Container */}
      <div ref={mountRef} className="h-full w-full" />

      {/* Synchronized High-DPI 2D Canvas Overlay */}
      <canvas ref={canvas2dRef} className="pointer-events-none absolute inset-0 h-full w-full" />

      {/* Loading Overlay */}
      {loadingTerrain && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#0a0f1d]/85">
          <div className="rounded-lg border border-blue-500/30 bg-[#111827] px-5 py-3 text-center shadow-xl">
            <div className="text-xs font-semibold text-blue-300">Loading High-Res Terrain & 3D Pals…</div>
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              {area === 'MainMap' ? 'Palpagos Islands' : 'The World Tree'} · Bilinear DEM + 3D Models
            </div>
          </div>
        </div>
      )}

      {/* 1. Top Region Switcher Tabs */}
      <div className="pointer-events-auto absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-[#1e2638] bg-[#0c121e]/95 p-1 shadow-xl">
        <button
          type="button"
          onClick={() => setArea('MainMap')}
          className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
            area === 'MainMap' ? 'bg-[#582ea8] text-white' : 'text-slate-400 hover:text-white'
          }`}
        >
          Palpagos Islands
        </button>
        <button
          type="button"
          onClick={() => setArea('Tree')}
          className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
            area === 'Tree' ? 'bg-[#582ea8] text-white' : 'text-slate-400 hover:text-white'
          }`}
        >
          The World Tree
        </button>
      </div>

      {/* 2. Floating Quick-Toggle Strip (Top-Left) */}
      <div
        className="pointer-events-auto absolute top-3 z-20 flex flex-col gap-1.5 transition-all duration-200"
        style={{ left: bpPanelOpen ? '360px' : '12px' }}
      >
        <button
          type="button"
          title="Base Blueprints (Copy / Export / Import / Move)"
          aria-pressed={bpPanelOpen}
          onClick={() => {
            setBpPanelOpen((prev) => !prev);
            if (bpPanelOpen) setIsPickingOnMap(false);
          }}
          className={`flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
            bpPanelOpen
              ? 'border-sky-400/70 bg-[#0c253d] ring-1 ring-sky-400/30'
              : 'border-[#1e2738] bg-[#0c121e]/95 hover:border-sky-500/50'
          }`}
        >
          <img src={MAP_ICONS.base} alt="Base Blueprints" className="h-5 w-5 object-contain" />
        </button>

        <button
          type="button"
          title="Toggle 3D Pals"
          aria-pressed={layers.pals3D}
          onClick={() => setLayers((p) => ({ ...p, pals3D: !p.pals3D }))}
          className={`flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
            layers.pals3D && is3D
              ? 'border-amber-400/60 bg-[#251b0e] text-amber-300'
              : 'border-[#1e2738] bg-[#0c121e]/95 text-slate-400 hover:text-white'
          }`}
        >
          <Sparkles className="h-4 w-4" />
        </button>

        <button
          type="button"
          title="Toggle Journals / Notes"
          aria-pressed={layers.journals}
          onClick={() => setLayers((p) => ({ ...p, journals: !p.journals }))}
          className={`flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
            layers.journals
              ? 'border-emerald-500/60 bg-[#0f2420]'
              : 'border-[#1e2738] bg-[#0c121e]/95 hover:border-emerald-500/40'
          }`}
        >
          <img src={MAP_ICONS.journal} alt="Journals" className="h-5 w-5 object-contain" />
        </button>

        <button
          type="button"
          title="Toggle Relics / Lifmunk Effigies"
          aria-pressed={layers.relics}
          onClick={() => setLayers((p) => ({ ...p, relics: !p.relics }))}
          className={`flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
            layers.relics
              ? 'border-emerald-500/60 bg-[#0f2420]'
              : 'border-[#1e2738] bg-[#0c121e]/95 hover:border-emerald-500/40'
          }`}
        >
          <img src={MAP_ICONS.relic} alt="Relics" className="h-5 w-5 object-contain" />
        </button>

        {world && (
          <>
            <button
              type="button"
              title={hideUnlockedFt ? 'Show unlocked Fast Travel' : 'Hide unlocked Fast Travel'}
              aria-pressed={hideUnlockedFt}
              onClick={() => {
                setHideUnlockedFt((prev) => {
                  const next = !prev;
                  if (next) setLayers((p) => (p.fastTravel ? p : { ...p, fastTravel: true }));
                  return next;
                });
              }}
              className={`relative flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
                hideUnlockedFt
                  ? 'border-sky-400/70 bg-[#0c253d] text-sky-300 ring-1 ring-sky-400/30'
                  : 'border-[#1e2738] bg-[#0c121e]/95 text-slate-300 hover:text-white'
              }`}
            >
              <img
                src={MAP_ICONS.fastTravel}
                alt=""
                className={`h-4.5 w-4.5 object-contain ${hideUnlockedFt ? 'opacity-65' : 'opacity-90'}`}
              />
              {hideUnlockedFt && (
                <EyeOff className="absolute right-0.5 bottom-0.5 h-2.5 w-2.5 rounded-full bg-[#0c121e] text-sky-300" />
              )}
            </button>

            <button
              type="button"
              title={hideUnlockedWatch ? 'Show unlocked Watchtowers' : 'Hide unlocked Watchtowers'}
              aria-pressed={hideUnlockedWatch}
              onClick={() => {
                setHideUnlockedWatch((prev) => {
                  const next = !prev;
                  if (next) setLayers((p) => (p.watchtowers ? p : { ...p, watchtowers: true }));
                  return next;
                });
              }}
              className={`relative flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
                hideUnlockedWatch
                  ? 'border-sky-400/70 bg-[#0c253d] text-sky-300 ring-1 ring-sky-400/30'
                  : 'border-[#1e2738] bg-[#0c121e]/95 text-slate-300 hover:text-white'
              }`}
            >
              <img
                src={MAP_ICONS.watchtower}
                alt=""
                className={`h-4.5 w-4.5 object-contain ${hideUnlockedWatch ? 'opacity-65' : 'opacity-90'}`}
              />
              {hideUnlockedWatch && (
                <EyeOff className="absolute right-0.5 bottom-0.5 h-2.5 w-2.5 rounded-full bg-[#0c121e] text-sky-300" />
              )}
            </button>

            <button
              type="button"
              title={hideCollectedRelics ? 'Show collected Relics' : 'Hide collected Relics'}
              aria-pressed={hideCollectedRelics}
              onClick={() => {
                setHideCollectedRelics((prev) => {
                  const next = !prev;
                  if (next) setLayers((p) => (p.relics ? p : { ...p, relics: true }));
                  return next;
                });
              }}
              className={`relative flex h-8 w-8 items-center justify-center rounded-md border shadow-lg transition-colors ${
                hideCollectedRelics
                  ? 'border-emerald-400/70 bg-[#0f2420] text-emerald-300 ring-1 ring-emerald-400/30'
                  : 'border-[#1e2738] bg-[#0c121e]/95 text-slate-300 hover:text-white'
              }`}
            >
              <img
                src={MAP_ICONS.relic}
                alt=""
                className={`h-4.5 w-4.5 object-contain ${hideCollectedRelics ? 'opacity-65' : 'opacity-90'}`}
              />
              {hideCollectedRelics && (
                <EyeOff className="absolute right-0.5 bottom-0.5 h-2.5 w-2.5 rounded-full bg-[#0c121e] text-emerald-300" />
              )}
            </button>
          </>
        )}
      </div>

      {/* 3. Right "Map Options" Panel */}
      {optionsOpen && (
        <aside
          aria-label="Map Options"
          className="pointer-events-auto absolute top-3 right-14 z-20 flex max-h-[calc(100%-5.75rem)] w-72 flex-col rounded-lg border border-[#1e2738] bg-[#0c101a]/96 text-slate-200 shadow-2xl"
        >
          {/* Header */}
          <div className="border-b border-[#1a2336] p-3 pb-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold tracking-wide text-slate-100">Map Options</h2>
              <div className="flex items-center gap-1">
                {world && (
                  <button
                    type="button"
                    onClick={() => setMapUnlockedView((v) => !v)}
                    title="Preview full unlocked map flags"
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider transition-colors ${
                      mapUnlockedView
                        ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40'
                        : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    {mapUnlockedView ? <Unlock className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                    <span>{mapUnlockedView ? 'Unlocked' : 'Unlock'}</span>
                  </button>
                )}
                <button
                  type="button"
                  title="Close Map Options"
                  aria-label="Close Map Options"
                  onClick={() => setOptionsOpen(false)}
                  className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="mt-2 flex items-center justify-between text-xs text-slate-300">
              <button
                type="button"
                onClick={handleShowAll}
                className="flex items-center gap-1.5 hover:text-white"
              >
                <Eye className="h-3.5 w-3.5 text-sky-400" />
                <span>Show all</span>
              </button>
              <button
                type="button"
                onClick={handleHideAll}
                className="flex items-center gap-1.5 hover:text-white"
              >
                <EyeOff className="h-3.5 w-3.5 text-slate-400" />
                <span>Hide all</span>
              </button>
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
            {/* General */}
            <div>
              <div className="flex items-center justify-between font-semibold text-slate-200">
                <span>General</span>
                <button
                  type="button"
                  onClick={() => toggleSection('general')}
                  className="rounded p-0.5 text-slate-400 hover:text-white"
                >
                  {collapsedSections.general ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                </button>
              </div>
              {!collapsedSections.general && (
                <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, origin: !p.origin }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.origin ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <img src={MAP_ICONS.origin} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Origin</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, labels: !p.labels }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.labels ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <img src={MAP_ICONS.labels} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Labels</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, pals3D: !p.pals3D }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.pals3D ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                    <span className="truncate">3D Pals</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, includeWildPals: !p.includeWildPals }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.includeWildPals ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <Compass className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                    <span className="truncate">Wild Pals</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, statues3D: !p.statues3D }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.statues3D ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <img src={MAP_ICONS.fastTravel} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">3D Statues</span>
                  </button>

                  {world && (
                    <button
                      type="button"
                      onClick={() => setLayers((p) => ({ ...p, players: !p.players }))}
                      className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                        layers.players ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      <img src={MAP_ICONS.player} alt="" className="h-4 w-4 shrink-0 object-contain" />
                      <span className="truncate">Players</span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        {visiblePlayers.length}/{allPlayers.length}
                      </span>
                    </button>
                  )}

                  {world && (
                    <button
                      type="button"
                      onClick={() => setLayers((p) => ({ ...p, bases: !p.bases }))}
                      className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                        layers.bases ? 'text-white' : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      <img src={MAP_ICONS.base} alt="" className="h-4 w-4 shrink-0 object-contain" />
                      <span className="truncate">Bases</span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        {visibleBases.length}/{allBases.length}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="h-px bg-[#1a2336]" />

            {/* Bosses & Points of Interest */}
            <div>
              <div className="flex items-center justify-between font-semibold text-slate-200">
                <span>Bosses & Pals</span>
                <button
                  type="button"
                  onClick={() => toggleSection('poi')}
                  className="rounded p-0.5 text-slate-400 hover:text-white"
                >
                  {collapsedSections.poi ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                </button>
              </div>
              {!collapsedSections.poi && (
                <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, alphaPals: !p.alphaPals }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.alphaPals ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.alphaPal} alt="" className="h-4 w-4 shrink-0 rounded-full object-cover" />
                    <span className="truncate">Alpha Bosses</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.alphaPals}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, bosses: !p.bosses }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.bosses ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.boss} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Bosses</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.bosses}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, predatorPals: !p.predatorPals }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.predatorPals ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img
                      src={MAP_ICONS.predator}
                      alt=""
                      className="h-4 w-4 shrink-0 object-contain brightness-0 invert drop-shadow-[0_0_2px_rgba(56,189,248,0.9)]"
                    />
                    <span className="truncate">Predator Pals</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.predatorPals}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, bountyTargets: !p.bountyTargets }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.bountyTargets ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.bounty} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Bounty</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.bountyTargets}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, camps: !p.camps }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.camps ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.camp} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Camps</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.camps}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="h-px bg-[#1a2336]" />

            {/* Missions */}
            <div>
              <div className="flex items-center justify-between font-semibold text-slate-200">
                <span>Missions</span>
                <button
                  type="button"
                  onClick={() => toggleSection('missions')}
                  className="rounded p-0.5 text-slate-400 hover:text-white"
                >
                  {collapsedSections.missions ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                </button>
              </div>
              {!collapsedSections.missions && (
                <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, mainMissions: !p.mainMissions }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.mainMissions ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm bg-sky-600 text-[9px] font-bold text-white">
                      !
                    </span>
                    <span className="truncate">Main Mission</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.mainMissions}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, subMissions: !p.subMissions }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.subMissions ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm bg-violet-600 text-[9px] font-bold text-white">
                      •
                    </span>
                    <span className="truncate">Sub Mission</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.subMissions}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="h-px bg-[#1a2336]" />

            {/* Travel & Locations */}
            <div>
              <div className="flex items-center justify-between font-semibold text-slate-200">
                <span>Travel & Locations</span>
                <button
                  type="button"
                  onClick={() => toggleSection('locations')}
                  className="rounded p-0.5 text-slate-400 hover:text-white"
                >
                  {collapsedSections.locations ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                </button>
              </div>
              {!collapsedSections.locations && (
                <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, fastTravel: !p.fastTravel }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.fastTravel ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.fastTravel} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Fast Travel</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      {world ? `${counts.fastTravelUnlocked}/${counts.fastTravel}` : counts.fastTravel}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, watchtowers: !p.watchtowers }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.watchtowers ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.watchtower} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Watchtower</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      {world ? `${counts.watchtowersUnlocked}/${counts.watchtowers}` : counts.watchtowers}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, towerBosses: !p.towerBosses }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.towerBosses ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.towerBoss} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Tower Bosses</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, dungeons: !p.dungeons }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.dungeons ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.dungeon} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Dungeons</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.dungeons}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, ancientRuins: !p.ancientRuins }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.ancientRuins ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <AncientRuinsChevronIcon className="h-4 w-4" />
                    <span className="truncate">Ancient Ruins</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.ruins}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="h-px bg-[#1a2336]" />

            {/* Collectibles */}
            <div>
              <div className="flex items-center justify-between font-semibold text-slate-200">
                <span>Collectibles</span>
                <button
                  type="button"
                  onClick={() => toggleSection('collectibles')}
                  className="rounded p-0.5 text-slate-400 hover:text-white"
                >
                  {collapsedSections.collectibles ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                </button>
              </div>
              {!collapsedSections.collectibles && (
                <div className="mt-1.5 grid grid-cols-2 gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, relics: !p.relics }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.relics ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.relic} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Relics</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      {world ? `${counts.relicsCollected}/${counts.relics}` : counts.relics}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, journals: !p.journals }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.journals ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.journal} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Journals</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.journals}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, skillFruits: !p.skillFruits }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.skillFruits ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.skillFruit} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Skill Fruits</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.skillFruits}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setLayers((p) => ({ ...p, peaches: !p.peaches }))}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors ${
                      layers.peaches ? 'text-white' : 'text-slate-500'
                    }`}
                  >
                    <img src={MAP_ICONS.peach} alt="" className="h-4 w-4 shrink-0 object-contain" />
                    <span className="truncate">Peaches</span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">{counts.peaches}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Save File Controls */}
            {world && (
              <>
                <div className="grid grid-cols-2 gap-1.5 rounded-md border border-[#1e2738] bg-[#101624] p-1.5 text-[11px]">
                  <button
                    type="button"
                    aria-pressed={hideUnlockedFt && hideUnlockedWatch}
                    onClick={() => {
                      const next = !(hideUnlockedFt && hideUnlockedWatch);
                      setHideUnlockedFt(next);
                      setHideUnlockedWatch(next);
                      if (next) setLayers((p) => ({ ...p, fastTravel: true, watchtowers: true }));
                    }}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 transition-colors ${
                      hideUnlockedFt && hideUnlockedWatch
                        ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <img src={MAP_ICONS.fastTravel} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" />
                    <span className="truncate">Hide unlocked</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={hideCollectedRelics}
                    onClick={() => {
                      setHideCollectedRelics((prev) => {
                        const next = !prev;
                        if (next) setLayers((p) => (p.relics ? p : { ...p, relics: true }));
                        return next;
                      });
                    }}
                    className={`flex items-center gap-1.5 rounded px-1.5 py-1 transition-colors ${
                      hideCollectedRelics
                        ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/30'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <img src={MAP_ICONS.relic} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" />
                    <span className="truncate">Hide collected</span>
                  </button>
                </div>

                {/* Load Player Dropdown */}
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Users className="h-3.5 w-3.5 text-slate-400" />
                    <span>Load Player</span>
                  </div>
                  <div className="relative">
                    <select
                      aria-label="Load Player"
                      value={selectedPlayerValue}
                      onChange={(e) => handleSelectPlayerDropdown(e.target.value)}
                      className="w-full appearance-none rounded-md border border-[#582ea8]/70 bg-[#111726] py-1.5 pr-7 pl-2.5 text-xs text-white focus:border-purple-400 focus:outline-none"
                    >
                      <option value="">Select a player…</option>
                      {allPlayers.length > 1 && <option value="__ALL__">All players ({allPlayers.length})</option>}
                      {allPlayers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.palCount} pals)
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  </div>
                </div>

                {/* Load Guild / Bases Dropdown */}
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Building2 className="h-3.5 w-3.5 text-slate-400" />
                    <span>Load Guild/Bases</span>
                  </div>
                  <div className="relative">
                    <select
                      aria-label="Load Guild or Bases"
                      value={selectedGuildValue}
                      onChange={(e) => handleSelectGuildDropdown(e.target.value)}
                      className="w-full appearance-none rounded-md border border-[#2a364d] bg-[#111726] py-1.5 pr-7 pl-2.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                    >
                      <option value="">Select a guild…</option>
                      {world.guilds.length > 1 && <option value="__ALL__">All guilds ({allBases.length} bases)</option>}
                      {world.guilds.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} ({g.bases.length} {g.bases.length === 1 ? 'base' : 'bases'})
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  </div>
                </div>

                {/* Quick Focus Bases List */}
                {mapBaseInfos.length > 0 && (
                  <div className="space-y-1.5 pt-0.5">
                    <div className="flex items-center justify-between font-semibold text-slate-200">
                      <span className="flex items-center gap-1.5">
                        <Crosshair className="h-3.5 w-3.5 text-emerald-400" />
                        <span>Quick Focus Bases</span>
                        <span className="font-mono text-[10px] font-normal text-slate-400 tabular-nums">
                          ({mapBaseInfos.length})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleSection('quickBases')}
                        className="rounded p-0.5 text-slate-400 hover:text-white"
                      >
                        {collapsedSections.quickBases ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    {!collapsedSections.quickBases && (
                      <div className="space-y-1.5">
                        {mapBaseInfos.map((b) => {
                          const isSelected = activeBaseInfo?.baseId === b.baseId && bpPanelOpen;
                          return (
                            <button
                              key={b.baseId}
                              type="button"
                              onClick={() => {
                                setLayers((prev) => ({ ...prev, bases: true }));
                                setLoadedGuildIds((prev) => (prev.includes(b.guildId) ? prev : [...prev, b.guildId]));
                                setSelectedBaseId(b.baseId);
                                setBpPanelTab('actions');
                                setBpPanelOpen(true);
                                focusWorldPoint(b.wx, b.wy, 68);
                              }}
                              className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                                isSelected
                                  ? 'border-emerald-400/70 bg-emerald-500/12'
                                  : 'border-[#1e2738] bg-[#161c2c] hover:border-emerald-400/50 hover:bg-[#1a2235]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-bold text-white">{b.name}</span>
                                <span className="shrink-0 font-mono text-[10px] text-emerald-300">Focus</span>
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[10px] text-slate-300 tabular-nums">
                                {b.guildName} · Lv.{b.level} · {b.storageCount}{' '}
                                {b.storageCount === 1 ? 'chest' : 'chests'}
                              </div>
                              <div className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                                Location: {b.gameX}, {b.gameY}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Loaded Players List */}
                {loadedPlayerEntries.length > 0 && (
                  <div className="space-y-1.5 pt-0.5">
                    <div className="flex items-center justify-between font-semibold text-slate-200">
                      <span>Loaded Players</span>
                      <button
                        type="button"
                        onClick={() => toggleSection('loadedPlayers')}
                        className="rounded p-0.5 text-slate-400 hover:text-white"
                      >
                        {collapsedSections.loadedPlayers ? <Plus className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    {!collapsedSections.loadedPlayers && (
                      <div className="space-y-1.5">
                        {loadedPlayerEntries.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => focusWorldPoint(p.wx, p.wy, 68)}
                            className="w-full rounded-md border border-[#1e2738] bg-[#161c2c] px-2.5 py-2 text-left transition-colors hover:border-sky-500/50 hover:bg-[#1a2235]"
                          >
                            <div className="text-xs font-bold text-white">{p.name}</div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                              Level: {p.level} | HP: {p.hp}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                              Location: {p.gameX}, {p.gameY}
                              {p.isApproxLocation ? ' (near base)' : ''}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      )}

      {/* 4. Right Controls Toolbar */}
      <div className="pointer-events-auto absolute top-3 right-3 z-30 flex flex-col items-center gap-1.5 rounded-lg border border-[#1e2738] bg-[#0c121e]/95 p-1 shadow-2xl">
        <button
          type="button"
          title="Zoom in"
          onClick={() => handleZoom('in')}
          className="flex h-7 w-7 items-center justify-center rounded text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          <Plus className="h-4 w-4" />
        </button>

        <button
          type="button"
          title="Zoom out"
          onClick={() => handleZoom('out')}
          className="flex h-7 w-7 items-center justify-center rounded text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          <Minus className="h-4 w-4" />
        </button>

        <div className="h-px w-5 bg-[#1e2738]" />

        <button
          type="button"
          title="Reset compass orientation (North up)"
          onClick={handleResetCompass}
          className="relative flex h-7 w-7 items-center justify-center rounded hover:bg-slate-800"
        >
          <div
            className="flex h-5 w-5 items-center justify-center transition-transform duration-100"
            style={{ transform: `rotate(${-cameraAzimuth}rad)` }}
          >
            <div className="relative flex h-full w-full items-center justify-center">
              <div className="absolute top-0 h-2.5 w-0 border-r-[3px] border-b-[9px] border-l-[3px] border-r-transparent border-b-red-500 border-l-transparent" />
              <div className="absolute bottom-0 h-2.5 w-0 border-t-[9px] border-r-[3px] border-l-[3px] border-t-slate-400 border-r-transparent border-l-transparent" />
            </div>
          </div>
        </button>

        <button
          type="button"
          title="Fit / Center Map"
          onClick={handleFitCenter}
          className="flex h-7 w-7 items-center justify-center rounded text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>

        <div className="h-px w-5 bg-[#1e2738]" />

        <button
          type="button"
          title={is3D ? 'Switch to 2D Map' : 'Switch to 3D Map'}
          onClick={() => setViewMode(!is3D)}
          className="flex h-7 w-7 items-center justify-center rounded text-xs font-bold text-white hover:bg-slate-800"
        >
          {is3D ? '3D' : '2D'}
        </button>

        <button
          type="button"
          title="Toggle Map Options Drawer"
          onClick={() => setOptionsOpen((p) => !p)}
          className={`flex h-7 w-7 items-center justify-center rounded transition-colors ${
            optionsOpen ? 'bg-blue-600/20 text-blue-300' : 'text-slate-400 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4" />
        </button>
      </div>

      {/* 5. Bottom-Right HUD Box */}
      <div className="pointer-events-none absolute right-3 bottom-3 z-20 rounded-md border border-white/10 bg-[#0b101b]/90 px-3 py-2 text-right font-mono text-xs tabular-nums text-white/90 shadow-2xl">
        <div>
          Coords: {hudCoords.x}, {hudCoords.y}
        </div>
        <div>Zoom: {hudZoom.toFixed(2)}</div>
        <div>Pitch: {is3D ? hudPitch.toFixed(1) : '0.0'}</div>
      </div>

      {/* 7. Left-Side Docked Base Blueprint Panel */}
      {bpPanelOpen && (
        <MapBaseBlueprintPanel
          world={world}
          allBases={mapBaseInfos}
          selectedBase={activeBaseInfo}
          activeTab={bpPanelTab}
          readOnlyMode={readOnlyMode}
          allowPlzFallback={allowPlzFallback}
          pickTarget={pickTarget}
          isPickingOnMap={isPickingOnMap}
          onChangeTab={setBpPanelTab}
          onSelectBase={setSelectedBaseId}
          onTogglePickOnMap={(active) => {
            setIsPickingOnMap(active);
            if (!active) setCursorPickPreview(null);
            sceneCtxRef.current?.requestRender();
          }}
          onUpdatePickTarget={(next) => {
            setPickTarget(next);
            sceneCtxRef.current?.requestRender();
          }}
          onFocusCoords={focusWorldPoint}
          onUpdateWorld={onUpdateWorld}
          onOpenGuild={onOpenGuild}
          onNotify={onNotify}
          onClose={() => {
            setBpPanelOpen(false);
            setIsPickingOnMap(false);
            setCursorPickPreview(null);
            setPickTarget(null);
          }}
          worldToGame={worldToGame}
          gameToWorld={gameToWorld}
        />
      )}

      {/* 8. Selected Marker Inspector Card */}
      {selectedMarker && !bpPanelOpen && (
        <div className="pointer-events-auto absolute top-3 left-14 z-30 w-72 rounded-lg border border-[#2a364d] bg-[#0c101a]/96 p-3 text-white shadow-2xl">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              {selectedMarker.iconSrc && (
                <img
                  src={selectedMarker.iconSrc}
                  alt=""
                  className="h-7 w-7 rounded-full object-contain"
                />
              )}
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
                  {selectedMarker.subtitle}
                </div>
                <div className="text-sm font-bold text-white">{selectedMarker.title}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedMarker(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-[11px] text-slate-300 tabular-nums">
            <div className="rounded bg-[#162033] px-2 py-1">X: {selectedMarker.gameX}</div>
            <div className="rounded bg-[#162033] px-2 py-1">Y: {selectedMarker.gameY}</div>
          </div>

          {selectedMarker.meta && (
            <div className="mt-2 text-[11px] text-slate-300">{selectedMarker.meta}</div>
          )}

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => focusWorldPoint(selectedMarker.wx, selectedMarker.wy, 54)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Crosshair className="h-3 w-3" />
              Focus
            </button>
            {selectedMarker.category === 'base' && onOpenGuild && (
              <button
                type="button"
                onClick={onOpenGuild}
                className="flex flex-1 items-center justify-center gap-1.5 rounded border border-blue-500/40 bg-blue-600/15 px-2.5 py-1 text-xs font-semibold text-blue-200 hover:bg-blue-600/25"
              >
                <Shield className="h-3 w-3" />
                Open Guild
              </button>
            )}
          </div>
        </div>
      )}

      {/* 9. Hover Tooltip */}
      {hoveredMarker && !selectedMarker && (
        <div
          className="pointer-events-none absolute z-30 rounded-md border border-[#2a364d] bg-[#0c101a]/96 px-2.5 py-1.5 text-xs text-white shadow-xl"
          style={{
            left: hoveredMarker.px + 14,
            top: Math.max(12, hoveredMarker.py - 28),
          }}
        >
          <div className="font-semibold text-white">{hoveredMarker.marker.title}</div>
          <div className="font-mono text-[10px] text-slate-400 tabular-nums">
            {hoveredMarker.marker.subtitle} · ({hoveredMarker.marker.gameX}, {hoveredMarker.marker.gameY})
          </div>
        </div>
      )}
    </div>
  );
}
