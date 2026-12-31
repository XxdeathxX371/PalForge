/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Grid3x3,
  HelpCircle,
  Layers,
  Move,
  Redo2,
  Repeat,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  BaseBlueprint,
  BlueprintItemCategory,
  BlueprintStorageGroup,
  BlueprintStructure,
  BlueprintWorkstation,
} from '../types/blueprint';
import {
  checkObbCollision3D,
  DEFAULT_BASE_RADIUS_CM,
  getBuildingCollisionRole,
  getBuildingFootprintCm,
  PALWORLD_FLOOR_HEIGHT_CM,
  PALWORLD_TILE_SIZE_CM,
  type FootprintObb3D,
} from '../utils/blueprintEngine';
import {
  loadBuildingCatalog,
  unrealToThreeRotationRad,
  type BuildingCatalogEntry,
} from '../utils/buildingCatalog';
import {
  clampFloorIndex,
  GhostPreviewController,
  PlannerAssetRegistry,
  sanitizeFiniteNumber,
  sanitizeTransform,
} from '../utils/plannerAssetRegistry';
import {
  createBuildingMaterialLibrary,
  createOutlineCage,
  formatBuildableDisplayName,
  formatMaterialDisplayName,
  resolveBuildingVisualProfile,
  type BuildingMaterialLibrary,
} from '../utils/proceduralBuildingTextures';

export interface BasePlannerModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  initialBlueprint: BaseBlueprint | null;
  baseRadiusCm?: number;
  onSave: (updated: BaseBlueprint) => void;
}

interface PlannerItem {
  uid: string;
  kind: BlueprintItemCategory;
  buildingId: string;
  label: string;
  localX: number;
  localY: number;
  localZ: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  scale?: { x: number; y: number; z: number };
  /** Tracks whether transform changed so save clears stale connector GUIDs safely. */
  dirty: boolean;
  origStructure?: BlueprintStructure;
  origWorkstation?: BlueprintWorkstation;
  origStorage?: BlueprintStorageGroup;
}

interface PaletteEntry {
  id: string;
  displayName: string;
  categoryKey: string;
  kind: BlueprintItemCategory;
  entry: BuildingCatalogEntry;
}

type CutawayMode = 'all' | 'ghost_above' | 'active';

const SCALE = 0.01; // 100 cm = 1 m
const MAX_HISTORY = 60;
const OBJECT_SOFT_LIMIT = 500;
const SPATIAL_BUCKET_CM = 720;

const PALETTE_CATEGORY_ORDER = [
  'Product',
  'Pal',
  'Storage',
  'Food',
  'Infrastructure',
  'Light',
  'Foundation',
  'Defense',
  'Furniture',
  'Other',
];

const PALETTE_CATEGORY_LABELS: Record<string, string> = {
  Product: 'Production',
  Pal: 'Pal',
  Storage: 'Storage',
  Food: 'Food',
  Infrastructure: 'Infrastructure',
  Light: 'Lighting',
  Foundation: 'Foundations',
  Defense: 'Defense',
  Furniture: 'Furniture',
  Other: 'Other',
};

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function makeUid(): string {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function inferKindFromCatalog(entry: BuildingCatalogEntry, id: string): BlueprintItemCategory {
  const ta = (entry.type_a || '').toLowerCase();
  const idLower = id.toLowerCase();
  if (ta === 'storage' || (!idLower.includes('palbox') && (idLower.includes('chest') || idLower.includes('box_wood') || idLower.includes('refrigerator')))) {
    return 'storage';
  }
  if (ta === 'product' || ta === 'food' || idLower.includes('workbench') || idLower.includes('furnace') || idLower.includes('pit')) {
    return 'workstation';
  }
  return 'structure';
}

function blueprintToPlannerItems(bp: BaseBlueprint | null): PlannerItem[] {
  if (!bp) return [];
  const out: PlannerItem[] = [];
  bp.structures.forEach((s) => {
    const bid = s.structureId || s.objectType || 'Structure';
    const clean = sanitizeTransform({
      x: s.localX,
      y: s.localY,
      z: s.localZ,
      yawDeg: s.yawRotation,
      pitchDeg: s.pitchRotation,
      rollDeg: s.rollRotation,
      scale: s.scale,
    });
    out.push({
      uid: makeUid(),
      kind: s.category ?? 'structure',
      buildingId: bid,
      label: bid,
      localX: clean.x,
      localY: clean.y,
      localZ: clean.z,
      yawDeg: clean.yawDeg,
      pitchDeg: clean.pitchDeg,
      rollDeg: clean.rollDeg,
      scale: clean.scale,
      dirty: clean.hadInvalid,
      origStructure: s,
    });
  });
  bp.workstations.forEach((w) => {
    const bid = w.workstationId || 'Workstation';
    const clean = sanitizeTransform({
      x: w.localX,
      y: w.localY,
      z: w.localZ,
      yawDeg: w.yawRotation,
      pitchDeg: w.pitchRotation,
      rollDeg: w.rollRotation,
      scale: w.scale,
    });
    out.push({
      uid: makeUid(),
      kind: 'workstation',
      buildingId: bid,
      label: bid,
      localX: clean.x,
      localY: clean.y,
      localZ: clean.z,
      yawDeg: clean.yawDeg,
      pitchDeg: clean.pitchDeg,
      rollDeg: clean.rollDeg,
      scale: clean.scale,
      dirty: clean.hadInvalid,
      origWorkstation: w,
    });
  });
  (bp.storageGroups ?? []).forEach((st) => {
    const bid = st.containerKey || st.label || 'Box_Wood';
    const clean = sanitizeTransform({
      x: st.localX,
      y: st.localY,
      z: st.localZ,
      yawDeg: st.yawRotation,
      pitchDeg: st.pitchRotation,
      rollDeg: st.rollRotation,
      scale: st.scale,
    });
    out.push({
      uid: makeUid(),
      kind: 'storage',
      buildingId: bid,
      label: st.label || bid,
      localX: clean.x,
      localY: clean.y,
      localZ: clean.z,
      yawDeg: clean.yawDeg,
      pitchDeg: clean.pitchDeg,
      rollDeg: clean.rollDeg,
      scale: clean.scale,
      dirty: clean.hadInvalid,
      origStorage: st,
    });
  });
  return out;
}

/**
 * Rebuild a crash-safe BaseBlueprint preserving `origInstanceId`, `connectorHex`,
 * `slotCount`, and contents on untouched pieces, while detaching moved/new pieces
 * so pasting regenerates valid connectors without dangling GUIDs.
 */
function plannerItemsToBlueprint(
  items: PlannerItem[],
  base: BaseBlueprint | null,
  title: string,
  baseRadiusCm: number,
): BaseBlueprint {
  const structures: BlueprintStructure[] = [];
  const workstations: BlueprintWorkstation[] = [];
  const storageGroups: BlueprintStorageGroup[] = [];

  for (const it of items) {
    const clean = sanitizeTransform({
      x: it.localX,
      y: it.localY,
      z: it.localZ,
      yawDeg: it.yawDeg,
      pitchDeg: it.pitchDeg,
      rollDeg: it.rollDeg,
      scale: it.scale,
    });
    if (it.kind === 'workstation') {
      if (it.origWorkstation && !it.dirty) {
        workstations.push({ ...it.origWorkstation });
      } else {
        const baseWs = it.origWorkstation;
        workstations.push({
          localX: Math.round(clean.x * 10) / 10,
          localY: Math.round(clean.y * 10) / 10,
          localZ: Math.round(clean.z * 10) / 10,
          yawRotation: clean.yawDeg,
          pitchRotation: clean.pitchDeg || undefined,
          rollRotation: clean.rollDeg || undefined,
          scale: clean.scale,
          workstationId: it.buildingId,
          assignedPalTemplateId: baseWs?.assignedPalTemplateId,
          slotCount: baseWs?.slotCount,
          properties: baseWs?.properties ? { ...baseWs.properties } : undefined,
        });
      }
    } else if (it.kind === 'storage') {
      if (it.origStorage && !it.dirty) {
        storageGroups.push({
          ...it.origStorage,
          items: it.origStorage.items ? it.origStorage.items.map((x) => ({ ...x })) : undefined,
        });
      } else {
        const baseSt = it.origStorage;
        storageGroups.push({
          localX: Math.round(clean.x * 10) / 10,
          localY: Math.round(clean.y * 10) / 10,
          localZ: Math.round(clean.z * 10) / 10,
          yawRotation: clean.yawDeg,
          pitchRotation: clean.pitchDeg || undefined,
          rollRotation: clean.rollDeg || undefined,
          scale: clean.scale,
          containerKey: baseSt?.containerKey || it.buildingId,
          label: baseSt?.label || formatBuildableDisplayName(it.buildingId),
          slotCount: baseSt?.slotCount ?? 10,
          items: baseSt?.items ? baseSt.items.map((x) => ({ ...x })) : undefined,
          properties: baseSt?.properties ? { ...baseSt.properties } : undefined,
        });
      }
    } else {
      if (it.origStructure && !it.dirty) {
        structures.push({
          ...it.origStructure,
          properties: { ...(it.origStructure.properties ?? {}) },
        });
      } else {
        const baseS = it.origStructure;
        structures.push({
          localX: Math.round(clean.x * 10) / 10,
          localY: Math.round(clean.y * 10) / 10,
          localZ: Math.round(clean.z * 10) / 10,
          yawRotation: clean.yawDeg,
          pitchRotation: clean.pitchDeg || undefined,
          rollRotation: clean.rollDeg || undefined,
          scale: clean.scale,
          structureId: it.buildingId,
          objectType: baseS?.objectType || it.buildingId,
          category: 'structure',
          properties: baseS?.properties ? { ...baseS.properties } : {},
        });
      }
    }
  }

  return {
    ...(base ?? {
      version: 2,
      blueprintName: title || 'Custom Base',
      author: 'PalForge Planner',
      createdTimestamp: Date.now(),
      originOffset: { x: 0, y: 0, z: 0 },
      ownershipStripped: true,
    }),
    blueprintName: base?.blueprintName || title || 'Custom Base',
    structures,
    workstations,
    storageGroups,
    baseRadiusCm: base?.baseRadiusCm ?? baseRadiusCm,
  };
}

function itemToObb(it: PlannerItem): FootprintObb3D {
  const clean = sanitizeTransform({
    x: it.localX,
    y: it.localY,
    z: it.localZ,
    yawDeg: it.yawDeg,
    scale: it.scale,
  });
  const fp = getBuildingFootprintCm(it.buildingId, it.kind, clean.scale);
  return {
    x: clean.x,
    y: clean.y,
    z: clean.z,
    sx: fp.sx,
    sy: fp.sy,
    sz: fp.sz,
    oz: fp.oz,
    yawDeg: clean.yawDeg,
    role: getBuildingCollisionRole(it.buildingId, it.kind),
  };
}

function computeAllCollisions(items: PlannerItem[]) {
  const obbs = items.map(itemToObb);
  const buckets = new Map<string, number[]>();
  const key = (bx: number, by: number) => `${bx}:${by}`;
  for (let i = 0; i < items.length; i++) {
    const cx = sanitizeFiniteNumber(items[i].localX, 0);
    const cy = sanitizeFiniteNumber(items[i].localY, 0);
    const k = key(Math.floor(cx / SPATIAL_BUCKET_CM), Math.floor(cy / SPATIAL_BUCKET_CM));
    const arr = buckets.get(k);
    if (arr) arr.push(i);
    else buckets.set(k, [i]);
  }
  const collidingIds = new Set<string>();
  const pairs: Array<{ aUid: string; bUid: string; aLabel: string; bLabel: string }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const cx = sanitizeFiniteNumber(items[i].localX, 0);
    const cy = sanitizeFiniteNumber(items[i].localY, 0);
    const bx = Math.floor(cx / SPATIAL_BUCKET_CM);
    const by = Math.floor(cy / SPATIAL_BUCKET_CM);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(key(bx + dx, by + dy));
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          if (checkObbCollision3D(obbs[i], obbs[j], 14)) {
            collidingIds.add(items[i].uid);
            collidingIds.add(items[j].uid);
            const pk = `${i}:${j}`;
            if (!seen.has(pk)) {
              seen.add(pk);
              pairs.push({
                aUid: items[i].uid,
                bUid: items[j].uid,
                aLabel: formatBuildableDisplayName(items[i].buildingId),
                bLabel: formatBuildableDisplayName(items[j].buildingId),
              });
            }
          }
        }
      }
    }
  }
  return { collidingIds, pairs, obbs };
}

function buildPlannerGrid(sizeM: number, stepM: number): THREE.Group {
  const grp = new THREE.Group();
  const half = sizeM / 2;
  const minorPts: number[] = [];
  const majorPts: number[] = [];

  for (let p = -half; p <= half + 0.001; p += stepM) {
    const isMajor = Math.abs(Math.round(p / (stepM * 4)) * (stepM * 4) - p) < 0.05;
    const dst = isMajor ? majorPts : minorPts;
    dst.push(-half, -0.02, p, half, -0.02, p);
    dst.push(p, -0.02, -half, p, -0.02, half);
  }

  const minorGeo = new THREE.BufferGeometry();
  minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorPts, 3));
  grp.add(
    new THREE.LineSegments(
      minorGeo,
      new THREE.LineBasicMaterial({ color: 0x1e2533, transparent: true, opacity: 0.78 }),
    ),
  );

  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
  grp.add(
    new THREE.LineSegments(
      majorGeo,
      new THREE.LineBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.85 }),
    ),
  );

  const axisGeo = new THREE.BufferGeometry();
  axisGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-half, -0.01, 0, half, -0.01, 0, 0, -0.01, -half, 0, -0.01, half], 3),
  );
  grp.add(
    new THREE.LineSegments(
      axisGeo,
      new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 1 }),
    ),
  );

  return grp;
}

function snapValue(val: number, gridSize: number): number {
  return Math.round(val / gridSize) * gridSize;
}

function getSnapStepCm(buildingId: string): number {
  const l = buildingId.toLowerCase();
  if (l.includes('foundation') || l.includes('roof') || l.includes('stair')) return PALWORLD_TILE_SIZE_CM;
  if (l.includes('wall') || l.includes('fence') || l.includes('door') || l.includes('window') || l.includes('pillar')) {
    return PALWORLD_TILE_SIZE_CM / 2;
  }
  return 50;
}

export function BasePlannerModal({
  open,
  onClose,
  title,
  initialBlueprint,
  baseRadiusCm = DEFAULT_BASE_RADIUS_CM,
  onSave,
}: BasePlannerModalProps) {
  const [catalog, setCatalog] = useState<Map<string, BuildingCatalogEntry> | null>(null);
  const [paletteRaw, setPaletteRaw] = useState<PaletteEntry[]>([]);
  const [paletteSearch, setPaletteSearch] = useState('');
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({ Foundation: true });

  const [items, setItems] = useState<PlannerItem[]>([]);
  const [history, setHistory] = useState<{ past: PlannerItem[][]; future: PlannerItem[][] }>({
    past: [],
    future: [],
  });
  const [dirtyCount, setDirtyCount] = useState(0);

  const [activeBrush, setActiveBrush] = useState<PaletteEntry | null>(null);
  const [brushYaw, setBrushYaw] = useState(0);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [selectedUids, setSelectedUids] = useState<Set<string>>(() => new Set());
  const [movingUid, setMovingUid] = useState<string | null>(null);

  const [gridSnap, setGridSnap] = useState(true);
  const [repeatMode, setRepeatMode] = useState(true);
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('3d');
  const [floor, setFloor] = useState(0);
  const [customZCm, setCustomZCm] = useState<number>(0);
  const [cutawayMode, setCutawayMode] = useState<CutawayMode>('ghost_above');
  const [showControlsHelp, setShowControlsHelp] = useState(false);
  const [showCollisionsList, setShowCollisionsList] = useState(false);
  const [collisionFocusIdx, setCollisionFocusIdx] = useState(0);
  const [rangeFocusIdx, setRangeFocusIdx] = useState(0);
  const [webglError, setWebglError] = useState<string | null>(null);

  const [ghostState, setGhostState] = useState<{
    x: number;
    y: number;
    z: number;
    colliding: boolean;
    outOfRange: boolean;
  } | null>(null);

  const mountRef = useRef<HTMLDivElement>(null);
  const activeBrushRef = useRef<PaletteEntry | null>(null);
  const movingUidRef = useRef<string | null>(null);
  const itemsRef = useRef<PlannerItem[]>([]);
  const obbsRef = useRef<FootprintObb3D[]>([]);
  const gridSnapRef = useRef(true);
  const repeatModeRef = useRef(true);
  const brushYawRef = useRef(0);
  const floorZRef = useRef(0);
  const palboxCenterRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const catalogRef = useRef<Map<string, BuildingCatalogEntry> | null>(null);
  const ghostCtrlRef = useRef<GhostPreviewController>(new GhostPreviewController());
  const commitItemsRef = useRef<(next: PlannerItem[]) => void>(() => {});

  activeBrushRef.current = activeBrush;
  movingUidRef.current = movingUid;
  itemsRef.current = items;
  gridSnapRef.current = gridSnap;
  repeatModeRef.current = repeatMode;
  brushYawRef.current = brushYaw;
  floorZRef.current = customZCm;
  catalogRef.current = catalog;

  const cameraApiRef = useRef<{
    setViewMode: (m: '2d' | '3d') => void;
    focusPoint: (xCm: number, yCm: number, zCm: number, radiusM?: number) => void;
    updateFloorPlane: (zCm: number) => void;
    requestRender: () => void;
  } | null>(null);

  // Sync elevation whenever user changes floor button
  const setFloorLevel = useCallback((nextFloor: number) => {
    const clamped = clampFloorIndex(nextFloor, 0);
    setFloor(clamped);
    setCustomZCm(Math.round(clamped * PALWORLD_FLOOR_HEIGHT_CM * 10) / 10);
  }, []);

  // Load full buildings.json preserving original casing for palette
  useEffect(() => {
    if (!open) return;
    let active = true;
    void (async () => {
      const catMap = await loadBuildingCatalog();
      if (!active) return;
      setCatalog(catMap);
      try {
        const res = await fetch('/assets/data/buildings.json');
        if (!res.ok) return;
        const raw = (await res.json()) as Record<string, BuildingCatalogEntry>;
        const entries: PaletteEntry[] = [];
        for (const [id, entry] of Object.entries(raw)) {
          if (!entry || typeof entry !== 'object') continue;
          const catKey = PALETTE_CATEGORY_ORDER.includes(entry.type_a || '')
            ? (entry.type_a as string)
            : 'Other';
          entries.push({
            id,
            displayName: formatBuildableDisplayName(id),
            categoryKey: catKey,
            kind: inferKindFromCatalog(entry, id),
            entry,
          });
        }
        entries.sort((a, b) => a.displayName.localeCompare(b.displayName));
        if (!active) return;
        setPaletteRaw(entries);
        // Default brush matches screenshot (`Wooden_foundation`)
        const defaultBrush =
          entries.find((e) => e.id.toLowerCase() === 'wooden_foundation') ??
          entries.find((e) => e.categoryKey === 'Foundation') ??
          null;
        setActiveBrush((prev) => prev ?? defaultBrush);
      } catch {
        // Ignore gracefully
      }
    })();
    return () => {
      active = false;
    };
  }, [open]);

  // Reset planner state when opened with a blueprint
  useEffect(() => {
    if (!open) return;
    const loaded = blueprintToPlannerItems(initialBlueprint);
    setItems(loaded);
    setHistory({ past: [], future: [] });
    setDirtyCount(0);
    setSelectedUid(null);
    setSelectedUids(new Set());
    setMovingUid(null);
    setFloor(0);
    setCustomZCm(0);
    setViewMode('3d');
    cameraApiRef.current?.setViewMode('3d');
    setShowCollisionsList(false);
    setCollisionFocusIdx(0);

    if (loaded.length > 0 && cameraApiRef.current) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const it of loaded) {
        if (it.localX < minX) minX = it.localX;
        if (it.localX > maxX) maxX = it.localX;
        if (it.localY < minY) minY = it.localY;
        if (it.localY > maxY) maxY = it.localY;
        if (it.localZ < minZ) minZ = it.localZ;
        if (it.localZ > maxZ) maxZ = it.localZ;
      }
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const diagM = Math.hypot((maxX - minX) * SCALE, (maxY - minY) * SCALE, (maxZ - minZ) * SCALE);
      cameraApiRef.current.focusPoint(cx, cy, cz, Math.max(18, Math.min(90, diagM * 1.15)));
    }
  }, [open, initialBlueprint]);

  const commitItems = useCallback((next: PlannerItem[]) => {
    setHistory((h) => ({
      past: [...h.past.slice(-MAX_HISTORY + 1), itemsRef.current],
      future: [],
    }));
    setItems(next);
    setDirtyCount((c) => c + 1);
  }, []);
  commitItemsRef.current = commitItems;

  const undo = useCallback(() => {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1];
      setItems(prev);
      setDirtyCount((c) => c + 1);
      return { past: h.past.slice(0, -1), future: [itemsRef.current, ...h.future.slice(0, MAX_HISTORY - 1)] };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      setItems(next);
      setDirtyCount((c) => c + 1);
      return { past: [...h.past.slice(-MAX_HISTORY + 1), itemsRef.current], future: h.future.slice(1) };
    });
  }, []);

  const deleteSelected = useCallback(() => {
    const targets = new Set(selectedUids);
    if (selectedUid) targets.add(selectedUid);
    if (targets.size === 0) return;
    commitItems(itemsRef.current.filter((it) => !targets.has(it.uid)));
    setSelectedUid(null);
    setSelectedUids(new Set());
    setMovingUid(null);
  }, [selectedUid, selectedUids, commitItems]);

  const rotateActive = useCallback(
    (deltaDeg: number) => {
      if (activeBrushRef.current && !movingUidRef.current) {
        setBrushYaw((y) => (((y + deltaDeg) % 360) + 360) % 360);
        return;
      }
      const targetUids = new Set<string>();
      if (movingUidRef.current) targetUids.add(movingUidRef.current);
      else {
        selectedUids.forEach((u) => targetUids.add(u));
        if (selectedUid) targetUids.add(selectedUid);
      }
      if (targetUids.size === 0) return;
      commitItems(
        itemsRef.current.map((it) =>
          targetUids.has(it.uid)
            ? { ...it, yawDeg: (((it.yawDeg + deltaDeg) % 360) + 360) % 360, dirty: true }
            : it,
        ),
      );
    },
    [selectedUid, selectedUids, commitItems],
  );

  const duplicateSelected = useCallback(() => {
    const targets = new Set(selectedUids);
    if (selectedUid) targets.add(selectedUid);
    const sources = itemsRef.current.filter((i) => targets.has(i.uid));
    if (sources.length === 0) return;
    const copies: PlannerItem[] = sources.map((src) => {
      const step = getSnapStepCm(src.buildingId);
      const clean = sanitizeTransform({
        x: src.localX + step,
        y: src.localY,
        z: src.localZ,
        yawDeg: src.yawDeg,
        pitchDeg: src.pitchDeg,
        rollDeg: src.rollDeg,
        scale: src.scale,
      });
      return {
        uid: makeUid(),
        kind: src.kind,
        buildingId: src.buildingId,
        label: src.label,
        localX: clean.x,
        localY: clean.y,
        localZ: clean.z,
        yawDeg: clean.yawDeg,
        pitchDeg: clean.pitchDeg,
        rollDeg: clean.rollDeg,
        scale: clean.scale,
        dirty: true,
      };
    });
    commitItems([...itemsRef.current, ...copies]);
    setSelectedUids(new Set(copies.map((c) => c.uid)));
    setSelectedUid(copies[copies.length - 1]?.uid ?? null);
  }, [selectedUid, selectedUids, commitItems]);

  // Live collision analysis across every placed item
  const collisionAnalysis = useMemo(() => computeAllCollisions(items), [items]);
  obbsRef.current = collisionAnalysis.obbs;

  // Live aggregated material costs from buildings.json (case-insensitive dedup + real display names)
  const costSummary = useMemo(() => {
    const totals = new Map<string, { rawId: string; count: number }>();
    let hasPalbox = false;
    let palboxCenter: { x: number; y: number } = { x: 0, y: 0 };
    for (const it of items) {
      const idL = it.buildingId.toLowerCase();
      if (!hasPalbox && (idL.includes('palbox') || idL.includes('pal_box'))) {
        hasPalbox = true;
        palboxCenter = { x: it.localX, y: it.localY };
      }
      const entry = catalog?.get(idL);
      if (entry?.materials) {
        for (const m of entry.materials) {
          const key = m.id.toLowerCase();
          const prev = totals.get(key);
          const qty = Number(m.count) || 0;
          if (prev) prev.count += qty;
          else totals.set(key, { rawId: m.id, count: qty });
        }
      }
    }
    const rows = Array.from(totals.entries())
      .map(([key, val]) => ({ id: key, label: formatMaterialDisplayName(val.rawId), count: val.count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return { rows, hasPalbox, palboxCenter };
  }, [items, catalog]);
  palboxCenterRef.current = costSummary.palboxCenter;

  // Live out-of-range detection against the violet Palbox base radius ring
  const outOfRangeIds = useMemo(() => {
    const set = new Set<string>();
    const cx = costSummary.palboxCenter.x;
    const cy = costSummary.palboxCenter.y;
    for (const it of items) {
      if (Math.hypot(it.localX - cx, it.localY - cy) > baseRadiusCm) {
        set.add(it.uid);
      }
    }
    return set;
  }, [items, costSummary.palboxCenter, baseRadiusCm]);

  // Filtered palette groups
  const paletteGroups = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    const map = new Map<string, PaletteEntry[]>();
    for (const k of PALETTE_CATEGORY_ORDER) map.set(k, []);
    for (const e of paletteRaw) {
      if (q && !e.displayName.toLowerCase().includes(q) && !e.id.toLowerCase().includes(q)) continue;
      map.get(e.categoryKey)?.push(e);
    }
    return PALETTE_CATEGORY_ORDER.map((k) => ({
      key: k,
      label: PALETTE_CATEGORY_LABELS[k] || k,
      items: map.get(k) ?? [],
    })).filter((g) => (q ? g.items.length > 0 : g.items.length > 0));
  }, [paletteRaw, paletteSearch]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === 'Escape') {
        if (movingUidRef.current) setMovingUid(null);
        else if (activeBrushRef.current) setActiveBrush(null);
        else if (selectedUid || selectedUids.size > 0) {
          setSelectedUid(null);
          setSelectedUids(new Set());
        } else onClose();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedUid || selectedUids.size > 0) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      if (e.key.toLowerCase() === 'r') {
        rotateActive(90);
        return;
      }
      if (e.key.toLowerCase() === 'q') {
        rotateActive(-15);
        return;
      }
      if (e.key.toLowerCase() === 'e') {
        rotateActive(15);
        return;
      }
      if (e.key === '[' || e.key === 'PageDown') {
        e.preventDefault();
        setFloorLevel(floor - 1);
        return;
      }
      if (e.key === ']' || e.key === 'PageUp') {
        e.preventDefault();
        setFloorLevel(floor + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, undo, redo, deleteSelected, rotateActive, selectedUid, selectedUids, floor, setFloorLevel, onClose]);

  const sceneRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    itemsGroup: THREE.Group;
    ghostGroup: THREE.Group;
    rangeRing: THREE.Mesh;
    floorHighlight: THREE.Mesh;
    lib: BuildingMaterialLibrary;
    meshByUid: Map<string, THREE.Object3D>;
    target: THREE.Vector3;
    azimuth: number;
    polar: number;
    radius: number;
    requestRender: () => void;
    rebuildGhost: () => void;
  } | null>(null);

  // Initialize Three.js WebGL Viewport
  useEffect(() => {
    if (!open) return;
    const el = mountRef.current;
    if (!el) return;

    const isSoftwareGl = detectSoftwareGl();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#07080c');
    scene.fog = new THREE.Fog('#07080c', 180, 950);

    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.4, 4000);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
      setWebglError(null);
    } catch {
      setWebglError('WebGL unavailable in this browser context.');
      return;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.24;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(w, h);
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    let envTex: THREE.Texture | null = null;
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = envTex;
      pmrem.dispose();
    } catch {
      envTex = null;
    }

    // Studio lights tuned to make weathered wood planks, molten embers & metallic trims read crisply
    scene.add(new THREE.HemisphereLight(0xf3f7ff, 0x161b24, 0.86));
    const key = new THREE.DirectionalLight(0xfff5e4, 1.56);
    key.position.set(28, 48, 24);
    if (!isSoftwareGl) {
      key.castShadow = true;
      key.shadow.mapSize.width = 2048;
      key.shadow.mapSize.height = 2048;
      key.shadow.camera.near = 2;
      key.shadow.camera.far = 200;
      key.shadow.camera.left = -64;
      key.shadow.camera.right = 64;
      key.shadow.camera.top = 64;
      key.shadow.camera.bottom = -64;
      key.shadow.bias = -0.0004;
      key.shadow.normalBias = 0.025;
      key.shadow.radius = 3;
    }
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x9ac8ff, 0.62);
    fill.position.set(-28, 22, -22);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xe0f2fe, 0.34);
    rim.position.set(-18, 26, 36);
    scene.add(rim);

    const grid = buildPlannerGrid(128, 4);
    scene.add(grid);

    const shadowPlaneGeo = new THREE.PlaneGeometry(160, 160);
    shadowPlaneGeo.rotateX(-Math.PI / 2);
    const shadowPlaneMat = new THREE.ShadowMaterial({ opacity: 0.42 });
    const shadowPlane = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
    shadowPlane.position.y = -0.015;
    shadowPlane.receiveShadow = true;
    scene.add(shadowPlane);

    const ringGeo = new THREE.RingGeometry(baseRadiusCm * SCALE - 0.14, baseRadiusCm * SCALE + 0.14, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xa855f7,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
    });
    const rangeRing = new THREE.Mesh(ringGeo, ringMat);
    rangeRing.position.y = 0.02;
    scene.add(rangeRing);

    // Subtle elevated floor plane indicator when floor != 0
    const floorGeo = new THREE.PlaneGeometry(48, 48);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.06,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const floorHighlight = new THREE.Mesh(floorGeo, floorMat);
    floorHighlight.visible = false;
    scene.add(floorHighlight);

    const lib = createBuildingMaterialLibrary(renderer, isSoftwareGl);
    const itemsGroup = new THREE.Group();
    const ghostGroup = new THREE.Group();
    scene.add(itemsGroup);
    scene.add(ghostGroup);

    const meshByUid = new Map<string, THREE.Object3D>();
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const hitPoint = new THREE.Vector3();
    const workPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let cancelled = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush?.();
      const poll = () => {
        if (cancelled) {
          if (sync) gl.deleteSync?.(sync);
          return;
        }
        const status = sync && gl.getSyncParameter?.(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync?.(sync);
          frameId = window.setTimeout(cb, 70);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (cancelled) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (cancelled) return;
        renderDirty = false;
        renderer.render(scene, camera);
        const done = () => {
          renderBusy = false;
          if (renderDirty && !cancelled) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    const state = {
      renderer,
      scene,
      camera,
      itemsGroup,
      ghostGroup,
      rangeRing,
      floorHighlight,
      lib,
      meshByUid,
      target: new THREE.Vector3(0, 0.5, 0),
      azimuth: 0.62,
      polar: 0.86,
      radius: 22,
      requestRender,
      rebuildGhost: () => {},
    };
    sceneRef.current = state;

    const updateCamera = () => {
      const sinP = Math.sin(state.polar);
      camera.position.set(
        state.target.x + state.radius * sinP * Math.cos(state.azimuth),
        state.target.y + state.radius * Math.cos(state.polar),
        state.target.z + state.radius * sinP * Math.sin(state.azimuth),
      );
      camera.lookAt(state.target);
    };
    updateCamera();
    requestRender();

    cameraApiRef.current = {
      setViewMode: (m) => {
        if (m === '2d') {
          if (camera.fov !== 14) {
            state.radius = Math.max(38, Math.min(480, state.radius * (42 / 14)));
            camera.fov = 14;
            camera.updateProjectionMatrix();
          }
          state.azimuth = Math.PI / 2;
          state.polar = 0.002;
        } else {
          if (camera.fov !== 42) {
            state.radius = Math.max(14, Math.min(120, state.radius * (14 / 42)));
            camera.fov = 42;
            camera.updateProjectionMatrix();
          }
          state.azimuth = 0.62;
          state.polar = 0.86;
        }
        updateCamera();
        requestRender();
      },
      focusPoint: (xCm, yCm, zCm, radiusM = 16) => {
        const clean = sanitizeTransform({ x: xCm, y: yCm, z: zCm });
        const fovScale = camera.fov < 25 ? 42 / camera.fov : 1;
        state.target.set(clean.x * SCALE, clean.z * SCALE + 0.5, clean.y * SCALE);
        state.radius = sanitizeFiniteNumber(radiusM, 16, 6, 300) * fovScale;
        updateCamera();
        requestRender();
      },
      updateFloorPlane: (zCm) => {
        const cleanZ = sanitizeFiniteNumber(zCm, 0, -2000, 10000);
        const ym = cleanZ * SCALE;
        floorHighlight.position.y = ym - 0.01;
        floorHighlight.visible = Math.abs(cleanZ) > 1;
        workPlane.constant = -ym;
        requestRender();
      },
      requestRender,
    };

    // Helper: update ghost mesh at world hit point
    let lastGhostPos: { x: number; y: number; z: number; colliding: boolean; outOfRange: boolean } | null = null;
    const clearGhost = () => {
      PlannerAssetRegistry.disposeInstanceSafely(ghostGroup);
      ghostGroup.clear();
    };

    const getPlacementSpec = () => {
      if (movingUidRef.current) {
        const item = itemsRef.current.find((i) => i.uid === movingUidRef.current);
        if (item) {
          return {
            buildingId: item.buildingId,
            kind: item.kind,
            yawDeg: item.yawDeg,
            scale: item.scale,
            excludeUid: item.uid,
          };
        }
      }
      if (activeBrushRef.current) {
        return {
          buildingId: activeBrushRef.current.id,
          kind: activeBrushRef.current.kind,
          yawDeg: brushYawRef.current,
          scale: undefined,
          excludeUid: null,
        };
      }
      return null;
    };

    const placeGhostAtRay = (clientX: number, clientY: number) => {
      const spec = getPlacementSpec();
      if (!spec) {
        clearGhost();
        ghostCtrlRef.current.hide();
        lastGhostPos = null;
        setGhostState(null);
        requestRender();
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      workPlane.constant = -(sanitizeFiniteNumber(floorZRef.current, 0) * SCALE);
      raycaster.setFromCamera(pointerNdc, camera);
      if (!raycaster.ray.intersectPlane(workPlane, hitPoint)) return;

      let xCm = sanitizeFiniteNumber(hitPoint.x / SCALE, 0);
      let yCm = sanitizeFiniteNumber(hitPoint.z / SCALE, 0);
      const zCm = sanitizeFiniteNumber(floorZRef.current, 0);

      if (gridSnapRef.current) {
        const step = getSnapStepCm(spec.buildingId);
        xCm = snapValue(xCm, step);
        yCm = snapValue(yCm, step);
      } else {
        xCm = Math.round(xCm);
        yCm = Math.round(yCm);
      }

      const cleanGhost = sanitizeTransform({
        x: xCm,
        y: yCm,
        z: zCm,
        yawDeg: spec.yawDeg,
        scale: spec.scale,
      });
      xCm = cleanGhost.x;
      yCm = cleanGhost.y;

      const fp = getBuildingFootprintCm(spec.buildingId, spec.kind, cleanGhost.scale);
      const testObb: FootprintObb3D = {
        x: xCm,
        y: yCm,
        z: cleanGhost.z,
        sx: fp.sx,
        sy: fp.sy,
        sz: fp.sz,
        oz: fp.oz,
        yawDeg: cleanGhost.yawDeg,
        role: getBuildingCollisionRole(spec.buildingId, spec.kind),
      };
      let colliding = false;
      for (let i = 0; i < itemsRef.current.length; i++) {
        if (spec.excludeUid && itemsRef.current[i].uid === spec.excludeUid) continue;
        if (checkObbCollision3D(testObb, obbsRef.current[i], 14)) {
          colliding = true;
          break;
        }
      }
      const pc = palboxCenterRef.current;
      const outOfRange = Math.hypot(xCm - pc.x, yCm - pc.y) > baseRadiusCm;

      clearGhost();
      const profile = resolveBuildingVisualProfile(
        spec.buildingId,
        spec.kind,
        spec.buildingId,
        catalogRef.current,
      );
      const dimM = { sx: fp.sx * SCALE, sy: fp.sz * SCALE, sz: fp.sy * SCALE };
      const tintMat = colliding
        ? lib.ghostTintBadMat
        : outOfRange
          ? lib.ghostTintWarnMat
          : lib.ghostTintOkMat;
      const obj = lib.createObject(profile.partKind, profile.texKey, dimM, tintMat, spec.buildingId);
      obj.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          (child as THREE.Mesh).castShadow = false;
        }
      });
      const cage = createOutlineCage(
        dimM.sx + 0.04,
        dimM.sy + 0.04,
        dimM.sz + 0.04,
        colliding ? lib.ghostLineBadMat : outOfRange ? lib.outOfRangeLineMat : lib.ghostLineOkMat,
        true,
      );
      obj.add(cage);
      obj.position.set(xCm * SCALE, cleanGhost.z * SCALE + fp.oz * SCALE, yCm * SCALE);
      const rot = unrealToThreeRotationRad(0, 0, cleanGhost.yawDeg);
      obj.rotation.set(rot.rx, rot.ry, rot.rz);
      ghostGroup.add(obj);

      ghostCtrlRef.current.setHover(cleanGhost, { colliding, outOfRange });
      lastGhostPos = { x: xCm, y: yCm, z: cleanGhost.z, colliding, outOfRange };
      setGhostState(lastGhostPos);
      requestRender();
    };

    let lastClientX = 0;
    let lastClientY = 0;
    state.rebuildGhost = () => {
      if (lastClientX || lastClientY) placeGhostAtRay(lastClientX, lastClientY);
    };

    // Pointer interaction (Right/Middle drag orbit, Shift+drag pan, Left click place/select)
    let draggingCamera = false;
    let panning = false;
    let downX = 0;
    let downY = 0;
    let dragMoved = false;

    const onDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      dragMoved = false;
      if (e.button === 2 || e.button === 1 || e.shiftKey) {
        draggingCamera = true;
        panning = e.button === 1 || e.shiftKey;
      } else if (!activeBrushRef.current && !movingUidRef.current) {
        // In select mode, dragging orbits the camera smoothly
        draggingCamera = true;
        panning = false;
      }
    };

    const onMove = (e: PointerEvent) => {
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      if (draggingCamera) {
        const dx = e.clientX - downX;
        const dy = e.clientY - downY;
        if (Math.hypot(dx, dy) > 4) dragMoved = true;
        downX = e.clientX;
        downY = e.clientY;
        if (panning) {
          const panScale = state.radius * 0.0018;
          const forward = new THREE.Vector3();
          const right = new THREE.Vector3();
          camera.getWorldDirection(forward);
          forward.y = 0;
          forward.normalize();
          right.crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
          state.target.addScaledVector(right, -dx * panScale);
          state.target.addScaledVector(forward, dy * panScale);
        } else {
          state.azimuth += dx * 0.008;
          state.polar = Math.max(0.03, Math.min(1.52, state.polar - dy * 0.007));
        }
        updateCamera();
        requestRender();
        return;
      }
      placeGhostAtRay(e.clientX, e.clientY);
    };

    const onUp = (e: PointerEvent) => {
      const wasDragging = draggingCamera;
      draggingCamera = false;
      panning = false;

      if (e.button !== 0 || (wasDragging && dragMoved)) return;

      // Finish moving an existing item
      if (movingUidRef.current && lastGhostPos) {
        const uid = movingUidRef.current;
        const { x, y, z } = lastGhostPos;
        commitItemsRef.current(
          itemsRef.current.map((it) =>
            it.uid === uid ? { ...it, localX: x, localY: y, localZ: z, dirty: true } : it,
          ),
        );
        setMovingUid(null);
        clearGhost();
        return;
      }

      // Place new item from active brush
      if (activeBrushRef.current) {
        placeGhostAtRay(e.clientX, e.clientY);
        if (!lastGhostPos) return;
        const brush = activeBrushRef.current;
        const clean = sanitizeTransform({
          x: lastGhostPos.x,
          y: lastGhostPos.y,
          z: lastGhostPos.z,
          yawDeg: brushYawRef.current,
        });
        const nextItem: PlannerItem = {
          uid: makeUid(),
          kind: brush.kind,
          buildingId: brush.id,
          label: brush.displayName,
          localX: clean.x,
          localY: clean.y,
          localZ: clean.z,
          yawDeg: clean.yawDeg,
          pitchDeg: 0,
          rollDeg: 0,
          dirty: true,
        };
        commitItemsRef.current([...itemsRef.current, nextItem]);
        if (!repeatModeRef.current) {
          setActiveBrush(null);
          setSelectedUid(nextItem.uid);
          setSelectedUids(new Set([nextItem.uid]));
          clearGhost();
        }
        return;
      }

      // Select existing placed object (skip cutaway ghost upper floors; Shift toggles multi-select)
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster
        .intersectObjects(itemsGroup.children, true)
        .filter((h) => !h.object.userData?.raycastSkip);
      if (hits.length > 0) {
        let cur: THREE.Object3D | null = hits[0].object;
        while (cur && !cur.userData.plannerUid) cur = cur.parent;
        if (cur?.userData.plannerUid) {
          const hitUid = String(cur.userData.plannerUid);
          if (e.shiftKey) {
            setSelectedUids((prev) => {
              const next = new Set(prev);
              if (next.has(hitUid)) next.delete(hitUid);
              else next.add(hitUid);
              setSelectedUid(next.has(hitUid) ? hitUid : Array.from(next).pop() ?? null);
              return next;
            });
          } else {
            setSelectedUids(new Set([hitUid]));
            setSelectedUid(hitUid);
          }
          return;
        }
      }
      if (!e.shiftKey) {
        setSelectedUid(null);
        setSelectedUids(new Set());
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const maxZoom = camera.fov < 25 ? 520 : 260;
      const stepScale = camera.fov < 25 ? 0.08 : 0.035;
      state.radius = Math.max(5, Math.min(maxZoom, state.radius + e.deltaY * stepScale));
      updateCamera();
      requestRender();
    };
    const onContext = (e: MouseEvent) => e.preventDefault();
    const onContextLost = (e: Event) => e.preventDefault();

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onDown);
    dom.addEventListener('contextmenu', onContext);
    dom.addEventListener('webglcontextlost', onContextLost);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dom.addEventListener('wheel', onWheel, { passive: false });

    const ro = new ResizeObserver(() => {
      const nw = Math.max(1, el.clientWidth);
      const nh = Math.max(1, el.clientHeight);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
      requestRender();
    });
    ro.observe(el);

    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('contextmenu', onContext);
      dom.removeEventListener('webglcontextlost', onContextLost);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dom.removeEventListener('wheel', onWheel);
      clearGhost();
      PlannerAssetRegistry.disposeInstanceSafely(itemsGroup);
      itemsGroup.clear();
      grid.traverse((obj) => {
        if ((obj as THREE.LineSegments).isLineSegments) {
          (obj as THREE.LineSegments).geometry.dispose();
          const m = (obj as THREE.LineSegments).material;
          if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
          else m.dispose();
        }
      });
      ringGeo.dispose();
      ringMat.dispose();
      shadowPlaneGeo.dispose();
      shadowPlaneMat.dispose();
      floorGeo.dispose();
      floorMat.dispose();
      lib.dispose();
      envTex?.dispose();
      renderer.dispose();
      sceneRef.current = null;
      cameraApiRef.current = null;
    };
  }, [open, baseRadiusCm]);

  // Update floor indicator height when floor/elevation changes
  useEffect(() => {
    cameraApiRef.current?.updateFloorPlane(customZCm);
    sceneRef.current?.rebuildGhost();
  }, [customZCm]);

  // Rebuild placed items, cutaway layers & collision overlays safely
  useEffect(() => {
    const st = sceneRef.current;
    if (!st || !open) return;

    PlannerAssetRegistry.disposeInstanceSafely(st.itemsGroup);
    st.itemsGroup.clear();
    st.meshByUid.clear();

    // Reposition violet base range ring to follow placed Palbox
    st.rangeRing.position.set(
      sanitizeFiniteNumber(costSummary.palboxCenter.x, 0) * SCALE,
      0.02,
      sanitizeFiniteNumber(costSummary.palboxCenter.y, 0) * SCALE,
    );

    for (const it of items) {
      const clean = sanitizeTransform({
        x: it.localX,
        y: it.localY,
        z: it.localZ,
        yawDeg: it.yawDeg,
        pitchDeg: it.pitchDeg,
        rollDeg: it.rollDeg,
        scale: it.scale,
      });
      const itemFloor = clampFloorIndex(Math.round(clean.z / PALWORLD_FLOOR_HEIGHT_CM), 0);
      const isUpperCutaway = itemFloor > floor;
      if (cutawayMode === 'active' && isUpperCutaway) continue;
      const ghostUpper = cutawayMode === 'ghost_above' && isUpperCutaway;

      const fp = getBuildingFootprintCm(it.buildingId, it.kind, clean.scale);
      const profile = resolveBuildingVisualProfile(it.buildingId, it.kind, it.label, catalog);
      const dimM = { sx: fp.sx * SCALE, sy: fp.sz * SCALE, sz: fp.sy * SCALE };
      const obj = st.lib.createObject(
        profile.partKind,
        profile.texKey,
        dimM,
        ghostUpper ? st.lib.upperFloorGhostMat : undefined,
        it.buildingId,
      );
      obj.userData.plannerUid = it.uid;
      obj.traverse((child) => {
        child.userData.plannerUid = it.uid;
        if (ghostUpper) {
          child.userData.raycastSkip = true;
          if ((child as THREE.Mesh).isMesh) {
            (child as THREE.Mesh).castShadow = false;
          }
        }
      });
      obj.position.set(clean.x * SCALE, clean.z * SCALE + fp.oz * SCALE, clean.y * SCALE);
      const rot = unrealToThreeRotationRad(clean.pitchDeg, clean.rollDeg, clean.yawDeg);
      obj.rotation.set(rot.rx, rot.ry, rot.rz);

      const isColliding = !ghostUpper && collisionAnalysis.collidingIds.has(it.uid);
      const isOutOfRange = !ghostUpper && outOfRangeIds.has(it.uid);
      if (isColliding) {
        const overGeo = new THREE.BoxGeometry(dimM.sx + 0.04, dimM.sy + 0.04, dimM.sz + 0.04);
        const overMesh = new THREE.Mesh(overGeo, st.lib.collisionMat);
        overMesh.userData.transientGeo = true;
        overMesh.userData.plannerUid = it.uid;
        obj.add(overMesh);
        obj.add(createOutlineCage(dimM.sx + 0.06, dimM.sy + 0.06, dimM.sz + 0.06, st.lib.collisionLineMat));

        const footGeo = new THREE.PlaneGeometry(dimM.sx + 0.28, dimM.sz + 0.28);
        footGeo.rotateX(-Math.PI / 2);
        const footMesh = new THREE.Mesh(footGeo, st.lib.collisionFillMat);
        footMesh.position.y = -dimM.sy / 2 + 0.02;
        footMesh.userData.transientGeo = true;
        footMesh.userData.raycastSkip = true;
        obj.add(footMesh);
      } else if (isOutOfRange) {
        obj.add(createOutlineCage(dimM.sx + 0.08, dimM.sy + 0.08, dimM.sz + 0.08, st.lib.outOfRangeLineMat));
      }

      if (it.uid === selectedUid || selectedUids.has(it.uid)) {
        obj.add(createOutlineCage(dimM.sx + 0.14, dimM.sy + 0.14, dimM.sz + 0.14, st.lib.selectedLineMat, true));
      }

      st.itemsGroup.add(obj);
      st.meshByUid.set(it.uid, obj);
    }

    st.rebuildGhost();
    st.requestRender();
  }, [open, items, collisionAnalysis, outOfRangeIds, costSummary.palboxCenter, selectedUid, selectedUids, floor, cutawayMode, catalog]);

  // Rebuild ghost when brush or rotation changes
  useEffect(() => {
    sceneRef.current?.rebuildGhost();
  }, [activeBrush, brushYaw, movingUid, gridSnap]);

  const handleToggleView = (m: '2d' | '3d') => {
    setViewMode(m);
    cameraApiRef.current?.setViewMode(m);
  };

  const handleSave = () => {
    const updated = plannerItemsToBlueprint(items, initialBlueprint, title, baseRadiusCm);
    onSave(updated);
    setDirtyCount(0);
    onClose();
  };

  const handleFocusCollision = () => {
    const collidingArr = items.filter((it) => collisionAnalysis.collidingIds.has(it.uid));
    if (collidingArr.length === 0) return;
    const idx = collisionFocusIdx % collidingArr.length;
    const target = collidingArr[idx];
    setCollisionFocusIdx(idx + 1);
    setSelectedUid(target.uid);
    cameraApiRef.current?.focusPoint(target.localX, target.localY, target.localZ, 15);
    setShowCollisionsList((v) => !v);
  };

  const handleFocusOutOfRange = () => {
    const outsideArr = items.filter((it) => outOfRangeIds.has(it.uid));
    if (outsideArr.length === 0) return;
    const idx = rangeFocusIdx % outsideArr.length;
    const target = outsideArr[idx];
    setRangeFocusIdx(idx + 1);
    setSelectedUid(target.uid);
    cameraApiRef.current?.focusPoint(target.localX, target.localY, target.localZ, 18);
  };

  if (!open) return null;

  const selectedItem = items.find((i) => i.uid === selectedUid) ?? null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${title} Base Planner`}
      className="fixed inset-0 z-[80] flex flex-col bg-[#07080c] text-slate-100 select-none"
    >
      {/* Top Planner Toolbar (matching palworldbases.com/planner layout) */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#1c2333] bg-[#0c111a] px-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded border border-amber-500/40 bg-amber-500/10 text-xs font-black text-amber-300">
              PF
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-bold text-white">{title} — Base Planner</div>
              <div className="truncate font-mono text-[10px] text-slate-400">
                {paletteRaw.length} buildables ·{' '}
                {movingUid
                  ? 'Moving object — click to place'
                  : activeBrush
                    ? `Placing: ${activeBrush.id}`
                    : selectedItem
                      ? `Selected: ${selectedItem.buildingId}`
                      : 'Select / Orbit Mode'}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => setGridSnap((v) => !v)}
            className={`inline-flex h-7 items-center gap-1 rounded border px-2 font-mono font-semibold transition-colors ${
              gridSnap
                ? 'border-blue-500/70 bg-blue-500/20 text-blue-200'
                : 'border-[#273145] bg-[#141a26] text-slate-400 hover:text-white'
            }`}
            title="Toggle grid snapping"
          >
            <Grid3x3 className="h-3.5 w-3.5" />
            GRID
          </button>

          <button
            type="button"
            onClick={() => setRepeatMode((v) => !v)}
            className={`inline-flex h-7 items-center gap-1 rounded border px-2.5 font-semibold transition-colors ${
              repeatMode
                ? 'border-blue-500 bg-blue-600/30 text-blue-100'
                : 'border-[#273145] bg-[#141a26] text-slate-300 hover:text-white'
            }`}
            title="Keep placing same piece after click"
          >
            <Repeat className="h-3.5 w-3.5" />
            Repeat
          </button>

          <div className="flex items-center overflow-hidden rounded border border-[#273145] bg-[#141a26]">
            <button
              type="button"
              disabled={history.past.length === 0}
              onClick={undo}
              title="Undo (Ctrl+Z)"
              className="flex h-7 w-7 items-center justify-center text-slate-300 hover:bg-[#1f293d] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={history.future.length === 0}
              onClick={redo}
              title="Redo (Ctrl+Y)"
              className="flex h-7 w-7 items-center justify-center border-l border-[#273145] text-slate-300 hover:bg-[#1f293d] disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowControlsHelp((v) => !v)}
            className={`inline-flex h-7 items-center gap-1 rounded border px-2 font-semibold ${
              showControlsHelp
                ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                : 'border-[#273145] bg-[#141a26] text-slate-300 hover:text-white'
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5" />
            Controls
          </button>

          {/* 2D | 3D Segmented Toggle */}
          <div className="flex items-center rounded border border-[#273145] bg-[#090d14] p-0.5 font-semibold">
            {(['2d', '3d'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => handleToggleView(m)}
                className={`h-6 rounded px-2.5 text-[11px] uppercase transition-colors ${
                  viewMode === m ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleSave}
            className="inline-flex h-7 items-center gap-1.5 rounded bg-blue-600 px-3 font-semibold text-white transition-colors hover:bg-blue-500"
          >
            <Save className="h-3.5 w-3.5" />
            Save{dirtyCount > 0 ? '*' : ''}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close planner"
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#273145] bg-[#141a26] text-slate-300 hover:bg-rose-500/20 hover:text-rose-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main 3-Pane Workspace */}
      <div className="flex min-h-0 flex-1">
        {/* Left PALETTE Sidebar */}
        <aside className="flex w-[252px] shrink-0 flex-col border-r border-[#1c2333] bg-[#0e131d]">
          <div className="border-b border-[#1c2333] p-2.5">
            <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
              Palette
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={paletteSearch}
                onChange={(e) => setPaletteSearch(e.target.value)}
                placeholder="Search buildables…"
                className="h-8 w-full rounded border border-[#263147] bg-[#090d14] pl-7 pr-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-1.5 py-2 text-xs">
            {paletteGroups.map((group) => {
              const isOpen = Boolean(paletteSearch.trim()) || Boolean(expandedCats[group.key]);
              return (
                <div key={group.key} className="mb-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCats((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                    }
                    className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left font-semibold text-slate-200 hover:bg-[#172030]"
                  >
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                    <span className="truncate">{group.label}</span>
                    <span className="ml-auto font-mono text-[10px] tabular-nums text-slate-500">
                      ({group.items.length})
                    </span>
                  </button>
                  {isOpen && (
                    <div className="space-y-0.5 pb-1 pl-2 pr-1">
                      {group.items.map((entry) => {
                        const active = activeBrush?.id === entry.id && !movingUid;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => {
                              setMovingUid(null);
                              setActiveBrush(active ? null : entry);
                            }}
                            title={entry.id}
                            className={`flex w-full items-center truncate rounded px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                              active
                                ? 'border border-blue-400/80 bg-blue-600/25 font-semibold text-white'
                                : 'border border-transparent text-slate-300 hover:bg-[#161f2e] hover:text-white'
                            }`}
                          >
                            <span className="truncate">{entry.displayName}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            {paletteRaw.length === 0 && (
              <div className="px-3 py-6 text-center text-[11px] text-slate-500">
                Loading buildables catalog…
              </div>
            )}
          </div>
        </aside>

        {/* Center 3D/2D Viewport */}
        <div className="relative min-w-0 flex-1 bg-[#07080c]">
          <div ref={mountRef} className="h-full w-full" />

          {webglError && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#07080c] text-xs text-slate-400">
              {webglError}
            </div>
          )}

          {/* Controls help popover */}
          {showControlsHelp && (
            <div className="absolute right-3 top-3 z-20 w-64 rounded-lg border border-[#2a364e] bg-[#0e1523] p-3 text-[11px] text-slate-200 shadow-xl">
              <div className="mb-1.5 flex items-center justify-between font-bold text-white">
                <span>Planner Controls</span>
                <button
                  type="button"
                  onClick={() => setShowControlsHelp(false)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="space-y-1 font-mono text-[10px] text-slate-300">
                <div>Left-Click: Place / Select</div>
                <div>Shift+Click: Multi-select pieces</div>
                <div>Right-Drag: Orbit camera</div>
                <div>Shift / Middle-Drag: Pan</div>
                <div>Scroll: Zoom in / out</div>
                <div>R: Rotate +90° · Q / E: ±15°</div>
                <div>PgUp / PgDn or [ / ]: Floor</div>
                <div>Del / Backspace: Delete selected</div>
                <div>Ctrl+Z / Ctrl+Y: Undo / Redo</div>
                <div>Esc: Exit placement / deselect</div>
              </div>
            </div>
          )}

          {/* Placement / Collision HUD badge */}
          {ghostState && (activeBrush || movingUid) && (
            <div
              className={`pointer-events-none absolute left-3 top-3 rounded border px-2.5 py-1 font-mono text-[10px] tabular-nums ${
                ghostState.colliding
                  ? 'border-red-500/70 bg-[#2a0c0e] text-red-200'
                  : ghostState.outOfRange
                    ? 'border-amber-500/70 bg-[#231707] text-amber-200'
                    : 'border-[#25324a] bg-[#0d1422] text-slate-300'
              }`}
            >
              X {Math.round(ghostState.x)} · Y {Math.round(ghostState.y)} · Z {Math.round(ghostState.z)} cm · Yaw{' '}
              {brushYaw}°{ghostState.colliding ? ' · COLLISION' : ''}
              {ghostState.outOfRange ? ' · OUT OF RANGE' : ''}
            </div>
          )}

          {/* Bottom-left FLOOR & Cutaway elevation widget */}
          <div className="absolute bottom-3 left-3 z-10 flex w-[136px] flex-col items-center gap-1 rounded-lg border border-[#24324d] bg-[#0d1320] p-2 shadow-xl">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-300">Floor</div>
            <button
              type="button"
              onClick={() => setFloorLevel(floor + 1)}
              className="flex h-6 w-full items-center justify-center rounded bg-[#162033] text-slate-200 hover:bg-[#1f2e47]"
              title="Go up a floor (PgUp)"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setFloorLevel(floor + 1)}
              className="flex h-6 w-full items-center justify-center rounded font-mono text-[11px] tabular-nums text-slate-400 hover:bg-[#162033]"
            >
              {floor + 1}
            </button>
            <div className="flex h-7 w-full items-center justify-center rounded bg-blue-500 font-mono text-xs font-bold tabular-nums text-white shadow-inner">
              {floor}
            </div>
            <button
              type="button"
              onClick={() => setFloorLevel(floor - 1)}
              className="flex h-6 w-full items-center justify-center rounded bg-[#162033] text-slate-200 hover:bg-[#1f2e47]"
              title="Go down a floor (PgDn)"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
            <input
              type="number"
              step={10}
              value={customZCm}
              onChange={(e) => setCustomZCm(sanitizeFiniteNumber(e.target.value, 0, -2000, 10000))}
              title="Floor elevation in cm"
              className="mt-0.5 h-6 w-full rounded border border-[#24324d] bg-[#080c14] px-1.5 text-center font-mono text-[10px] tabular-nums text-slate-300 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                setCutawayMode((m) => (m === 'ghost_above' ? 'active' : m === 'active' ? 'all' : 'ghost_above'))
              }
              title="Cycle upper-floor cutaway visibility so interior stations remain clickable"
              className={`mt-0.5 inline-flex h-6 w-full items-center justify-center gap-1 rounded border text-[10px] font-semibold transition-colors ${
                cutawayMode === 'all'
                  ? 'border-[#273145] bg-[#141a26] text-slate-400 hover:text-white'
                  : 'border-sky-500/60 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
              }`}
            >
              <Layers className="h-3 w-3 shrink-0" />
              {cutawayMode === 'ghost_above'
                ? 'Ghost Above'
                : cutawayMode === 'active'
                  ? 'Hide Above'
                  : 'Show All'}
            </button>
          </div>
        </div>

        {/* Right COST & Status Sidebar (matching screenshot!) */}
        <aside className="flex w-[224px] shrink-0 flex-col border-l border-[#1c2333] bg-[#0e131d] p-3 text-xs">
          <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-300">
            Cost
          </div>

          <div className="max-h-52 space-y-1 overflow-y-auto border-b border-[#1c2333] pb-2.5 pr-1">
            {costSummary.rows.length === 0 ? (
              <div className="text-[11px] text-slate-500">No materials yet</div>
            ) : (
              costSummary.rows.map((row) => (
                <div key={row.id} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-slate-300">{row.label}</span>
                  <span className="shrink-0 font-mono tabular-nums text-white">{row.count.toLocaleString()}</span>
                </div>
              ))
            )}
          </div>

          {/* Objects counter card */}
          <div className="mt-3 rounded-md border border-[#253147] bg-[#0a0f18] px-2.5 py-2 font-mono text-[11px] tabular-nums text-slate-200">
            Objects: <span className={items.length > OBJECT_SOFT_LIMIT ? 'text-amber-300' : 'text-white'}>{items.length}</span> / {OBJECT_SOFT_LIMIT}
          </div>

          {/* Amber-bordered Collisions card (matching screenshot!) */}
          <button
            type="button"
            onClick={handleFocusCollision}
            disabled={collisionAnalysis.pairs.length === 0}
            className={`mt-2 flex w-full items-center justify-between rounded-md border px-2.5 py-2 text-left font-mono text-[11px] tabular-nums transition-colors ${
              collisionAnalysis.pairs.length > 0
                ? 'border-amber-500/80 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                : 'border-[#253147] bg-[#0a0f18] text-emerald-300'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              {collisionAnalysis.pairs.length > 0 && <AlertTriangle className="h-3.5 w-3.5" />}
              Collisions: {collisionAnalysis.pairs.length}
            </span>
          </button>

          {showCollisionsList && collisionAnalysis.pairs.length > 0 && (
            <div className="mt-1.5 max-h-32 space-y-1 overflow-y-auto rounded border border-amber-500/35 bg-[#191308] p-1.5 font-mono text-[9px] text-amber-200">
              {collisionAnalysis.pairs.slice(0, 20).map((p, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    const it = items.find((x) => x.uid === p.aUid);
                    if (it) {
                      setSelectedUid(it.uid);
                      cameraApiRef.current?.focusPoint(it.localX, it.localY, it.localZ, 15);
                    }
                  }}
                  className="block w-full truncate rounded px-1 py-0.5 text-left hover:bg-amber-500/20"
                >
                  {p.aLabel} × {p.bLabel}
                </button>
              ))}
            </div>
          )}

          {/* Amber-bordered Outside base range card (matching screenshot!) */}
          <button
            type="button"
            onClick={handleFocusOutOfRange}
            disabled={outOfRangeIds.size === 0}
            className={`mt-2 flex w-full items-center justify-between rounded-md border px-2.5 py-2 text-left font-mono text-[11px] tabular-nums transition-colors ${
              outOfRangeIds.size > 0
                ? 'border-amber-500/80 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                : 'border-[#253147] bg-[#0a0f18] text-slate-400'
            }`}
          >
            <span>Outside base range: {outOfRangeIds.size}</span>
          </button>

          {/* Palbox status card */}
          <div
            className={`mt-2 rounded-md border px-2.5 py-2 text-[11px] ${
              costSummary.hasPalbox
                ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-200'
                : 'border-[#253147] bg-[#0a0f18] text-slate-400'
            }`}
          >
            {costSummary.hasPalbox ? 'Palbox placed' : 'No Palbox placed'}
          </div>

          {/* Selected Object(s) Quick Actions */}
          {selectedItem && (
            <div className="mt-auto rounded-lg border border-[#28344c] bg-[#0b111c] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="truncate text-[11px] font-bold text-white">
                  {selectedUids.size > 1
                    ? `${selectedUids.size} Pieces Selected`
                    : formatBuildableDisplayName(selectedItem.buildingId)}
                </div>
                {selectedUids.size > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedUid(null);
                      setSelectedUids(new Set());
                    }}
                    className="shrink-0 font-mono text-[9px] text-slate-400 hover:text-white"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400">
                X {Math.round(selectedItem.localX)} · Y {Math.round(selectedItem.localY)} · Z{' '}
                {Math.round(selectedItem.localZ)} · {Math.round(selectedItem.yawDeg)}°
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px]">
                <button
                  type="button"
                  disabled={selectedUids.size > 1}
                  onClick={() => {
                    setActiveBrush(null);
                    setMovingUid(selectedItem.uid);
                  }}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded border border-[#2e3c57] bg-[#162033] font-semibold text-slate-200 hover:bg-[#1f2e47] disabled:opacity-40"
                >
                  <Move className="h-3 w-3" />
                  Move
                </button>
                <button
                  type="button"
                  onClick={duplicateSelected}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded border border-[#2e3c57] bg-[#162033] font-semibold text-slate-200 hover:bg-[#1f2e47]"
                >
                  <Copy className="h-3 w-3" />
                  Copy{selectedUids.size > 1 ? ` (${selectedUids.size})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => rotateActive(-90)}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded border border-[#2e3c57] bg-[#162033] font-semibold text-slate-200 hover:bg-[#1f2e47]"
                >
                  <RotateCcw className="h-3 w-3" />
                  −90°
                </button>
                <button
                  type="button"
                  onClick={() => rotateActive(90)}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded border border-[#2e3c57] bg-[#162033] font-semibold text-slate-200 hover:bg-[#1f2e47]"
                >
                  <RotateCw className="h-3 w-3" />
                  +90°
                </button>
              </div>
              <button
                type="button"
                onClick={deleteSelected}
                className="mt-1.5 inline-flex h-7 w-full items-center justify-center gap-1 rounded border border-red-500/50 bg-red-500/15 text-[10px] font-semibold text-red-200 hover:bg-red-500/25"
              >
                <Trash2 className="h-3 w-3" />
                {selectedUids.size > 1 ? `Delete ${selectedUids.size} Selected` : 'Delete Piece'}
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
