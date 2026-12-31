/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  EyeOff,
  Layers,
  Maximize2,
  Minimize2,
  Package,
  Pencil,
  Search,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { BaseBlueprint, TransformedBlueprintItem } from '../types/blueprint';
import { DEFAULT_BASE_RADIUS_CM, getBuildingFootprintCm } from '../utils/blueprintEngine';
import {
  BUILDING_SUB_CATEGORIES,
  BUILDING_SUB_CAT_META,
  classifyBuildingSubCategory,
  getBuildingCatalogEntry,
  loadBuildingCatalog,
  unrealToThreeRotationRad,
  type BuildingCatalogEntry,
  type BuildingSubCategory,
} from '../utils/buildingCatalog';
import {
  PlannerAssetRegistry,
  sanitizeFiniteNumber,
  sanitizeTransform,
} from '../utils/plannerAssetRegistry';
import {
  createBuildingMaterialLibrary,
  createOutlineCage,
  resolveBuildingVisualProfile,
  type BuildingMaterialLibrary,
  type BuildingPartKind,
  type BuildingTextureKey,
} from '../utils/proceduralBuildingTextures';

type ColorMode = 'textured' | 'category' | 'validation';

interface EnrichedPreviewItem extends TransformedBlueprintItem {
  subCategory: BuildingSubCategory;
  partKind: BuildingPartKind;
  texKey: BuildingTextureKey;
  displayName: string;
  stackCount?: number;
  slotCount?: number;
  sampleItems?: Array<{ itemId: string; quantity: number; durability?: number }>;
  dimensions: { sx: number; sy: number; sz: number; oz: number };
  materialLabel?: string;
  hp?: number;
  defense?: number;
  isColliding: boolean;
}

interface ChestTagPosition {
  id: string;
  label: string;
  stacks: number;
  x: number;
  y: number;
  visible: boolean;
}

interface BasePreview3DModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  blueprint: BaseBlueprint | null;
  items: TransformedBlueprintItem[];
  loading?: boolean;
  error?: string | null;
  yawDeg?: number;
  nudgeZ?: number;
  baseRadiusCm?: number;
  onEditManually?: () => void;
}

const SCALE = 0.01; // 100cm = 1m
const INSPECTOR_ROW_HEIGHT = 46;
const INSPECTOR_OVERSCAN = 8;

const _projVec = new THREE.Vector3();
const _right = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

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

function buildBlueprintGrid(sizeM: number, stepM: number): THREE.Group {
  const grp = new THREE.Group();
  const half = sizeM / 2;
  const minorPts: number[] = [];
  const majorPts: number[] = [];

  for (let p = -half; p <= half + 0.001; p += stepM) {
    const isMajor = Math.abs(Math.round(p / (stepM * 4)) * (stepM * 4) - p) < 0.05;
    const target = isMajor ? majorPts : minorPts;
    target.push(-half, -0.02, p, half, -0.02, p);
    target.push(p, -0.02, -half, p, -0.02, half);
  }

  const minorGeo = new THREE.BufferGeometry();
  minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorPts, 3));
  const minorMat = new THREE.LineBasicMaterial({ color: 0x1d2638, transparent: true, opacity: 0.72 });
  grp.add(new THREE.LineSegments(minorGeo, minorMat));

  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
  const majorMat = new THREE.LineBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.78 });
  grp.add(new THREE.LineSegments(majorGeo, majorMat));

  // Highlighted X/Z primary blueprint axes
  const axisGeo = new THREE.BufferGeometry();
  axisGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-half, -0.01, 0, half, -0.01, 0, 0, -0.01, -half, 0, -0.01, half], 3),
  );
  const axisMat = new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.95 });
  grp.add(new THREE.LineSegments(axisGeo, axisMat));

  return grp;
}

export function BasePreview3DModal({
  open,
  onClose,
  title,
  blueprint,
  items,
  loading = false,
  error = null,
  yawDeg = 0,
  nudgeZ = 0,
  baseRadiusCm = DEFAULT_BASE_RADIUS_CM,
  onEditManually,
}: BasePreview3DModalProps) {
  const [catalog, setCatalog] = useState<Map<string, BuildingCatalogEntry> | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>('textured');
  const [highlightChests, setHighlightChests] = useState(false);
  const [showChestTags, setShowChestTags] = useState(true);
  const [hideRoofs, setHideRoofs] = useState(false);
  const [slicePct, setSlicePct] = useState(100);
  const [filterCat, setFilterCat] = useState<'all' | BuildingSubCategory>('all');
  const [inspectorQuery, setInspectorQuery] = useState('');
  const [inspectorScrollTop, setInspectorScrollTop] = useState(0);
  const [inspectorViewportH, setInspectorViewportH] = useState(460);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredItem, setHoveredItem] = useState<EnrichedPreviewItem | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [chestTags, setChestTags] = useState<ChestTagPosition[]>([]);

  const containerRef = useRef<HTMLDivElement>(null);
  const inspectorScrollRef = useRef<HTMLDivElement>(null);
  const cameraApiRef = useRef<{
    setPreset: (preset: 'iso' | 'top' | 'front' | 'reset') => void;
    focusItem: (item: EnrichedPreviewItem) => void;
    triggerRender: () => void;
  } | null>(null);

  useEffect(() => {
    if (!open || catalog) return;
    let active = true;
    void loadBuildingCatalog().then((loaded) => {
      if (active) setCatalog(loaded);
    });
    return () => {
      active = false;
    };
  }, [open, catalog]);

  const effectiveRadiusCm = blueprint?.baseRadiusCm ?? baseRadiusCm;

  const enrichedItems = useMemo<EnrichedPreviewItem[]>(() => {
    const storageList = blueprint?.storageGroups ?? [];
    return items.map((item) => {
      const clean = sanitizeTransform({
        x: item.localX,
        y: item.localY,
        z: item.localZ,
        yawDeg: item.yawRotation,
        pitchDeg: item.pitchRotation,
        rollDeg: item.rollRotation,
        scale: item.scale,
      });
      const lookupId = item.buildingId || item.label;
      const subCategory = classifyBuildingSubCategory(lookupId, item.category, item.label, catalog);
      const profile = resolveBuildingVisualProfile(lookupId, item.category, item.label, catalog);
      const entry = getBuildingCatalogEntry(lookupId, catalog);
      const fp = getBuildingFootprintCm(lookupId, item.category, clean.scale, item.radiusCm);

      let stackCount: number | undefined;
      let slotCount: number | undefined;
      let sampleItems: Array<{ itemId: string; quantity: number; durability?: number }> | undefined;

      if (item.category === 'storage') {
        const idx =
          typeof item.storageIndex === 'number'
            ? item.storageIndex
            : item.id.startsWith('st-')
              ? Number(item.id.slice(3))
              : -1;
        const matched = idx >= 0 && idx < storageList.length ? storageList[idx] : undefined;
        if (matched) {
          stackCount = matched.items?.length ?? 0;
          slotCount = matched.slotCount;
          sampleItems = matched.items?.slice(0, 8).map((it) => ({
            itemId: it.itemId,
            quantity: it.quantity,
            durability: it.durability,
          }));
        } else {
          stackCount = 0;
        }
      } else if (subCategory === 'storage') {
        stackCount = 0;
      }

      const rawMat = entry?.material_type?.split('::').pop();
      const isColliding = Boolean(item.collision?.overlappingWith?.length);

      return {
        ...item,
        localX: clean.x,
        localY: clean.y,
        localZ: clean.z,
        yawRotation: clean.yawDeg,
        pitchRotation: clean.pitchDeg,
        rollRotation: clean.rollDeg,
        scale: clean.scale,
        subCategory,
        partKind: profile.partKind,
        texKey: profile.texKey,
        displayName: profile.displayName,
        stackCount,
        slotCount,
        sampleItems,
        dimensions: {
          sx: sanitizeFiniteNumber(fp.sx * SCALE, 1, 0.05, 500),
          sy: sanitizeFiniteNumber(fp.sz * SCALE, 1, 0.05, 500),
          sz: sanitizeFiniteNumber(fp.sy * SCALE, 1, 0.05, 500),
          oz: sanitizeFiniteNumber(fp.oz * SCALE, 0, -500, 500),
        },
        materialLabel: rawMat,
        hp: entry?.hp,
        defense: entry?.defense,
        isColliding,
      };
    });
  }, [items, blueprint, catalog]);

  const counts = useMemo(() => {
    const bySub: Record<BuildingSubCategory, number> = {
      foundation: 0,
      wall: 0,
      roof: 0,
      stair: 0,
      workstation: 0,
      farm: 0,
      storage: 0,
      decor: 0,
    };
    let totalStacks = 0;
    let proximityCount = 0;
    let collisionCount = 0;
    for (const it of enrichedItems) {
      bySub[it.subCategory] += 1;
      if (typeof it.stackCount === 'number') totalStacks += it.stackCount;
      if (it.inclusionSource === 'proximity_fallback') proximityCount += 1;
      if (it.isColliding) collisionCount += 1;
    }
    return {
      bySub,
      structures:
        blueprint?.structures.length ?? enrichedItems.filter((i) => i.category === 'structure').length,
      workstations:
        blueprint?.workstations.length ??
        enrichedItems.filter((i) => i.category === 'workstation').length,
      chests: blueprint?.storageGroups?.length ?? bySub.storage,
      totalStacks,
      proximityCount: blueprint?.proximityIncludedCount ?? proximityCount,
      collisionCount,
    };
  }, [enrichedItems, blueprint]);

  const zBounds = useMemo(() => {
    if (enrichedItems.length === 0) return { min: 0, max: 1000 };
    let min = Infinity;
    let max = -Infinity;
    for (const it of enrichedItems) {
      if (it.localZ < min) min = it.localZ;
      if (it.localZ > max) max = it.localZ;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
      return { min: 0, max: 1000 };
    }
    return { min, max };
  }, [enrichedItems]);

  const visibleItems = useMemo(() => {
    const zThreshold = zBounds.min + (zBounds.max - zBounds.min) * (slicePct / 100);
    return enrichedItems.filter((it) => {
      if (hideRoofs && it.subCategory === 'roof') return false;
      if (filterCat !== 'all' && it.subCategory !== filterCat) return false;
      if (slicePct < 100 && it.localZ > zThreshold + 10) return false;
      return true;
    });
  }, [enrichedItems, hideRoofs, filterCat, slicePct, zBounds]);

  const spatialBounds = useMemo(() => {
    if (enrichedItems.length === 0) {
      return { cx: 0, cy: 0, cz: 0, span: effectiveRadiusCm * SCALE * 1.4, farFromOrigin: false, originDistCm: 0 };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (const it of enrichedItems) {
      const tx = it.localX * SCALE;
      const ty = it.localZ * SCALE;
      const tz = it.localY * SCALE;
      if (tx < minX) minX = tx;
      if (tx > maxX) maxX = tx;
      if (ty < minY) minY = ty;
      if (ty > maxY) maxY = ty;
      if (tz < minZ) minZ = tz;
      if (tz > maxZ) maxZ = tz;
      sumX += tx;
      sumY += ty;
      sumZ += tz;
    }
    const n = enrichedItems.length;
    const avgX = sumX / n;
    const avgY = sumY / n;
    const avgZ = sumZ / n;
    const originDistCm = Math.hypot(avgX / SCALE, avgZ / SCALE);
    const farFromOrigin = originDistCm > effectiveRadiusCm * 1.8;
    const boxDiag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    const span = Math.max(24, Math.min(220, boxDiag * 1.35));
    return {
      cx: farFromOrigin ? avgX : (minX + maxX) * 0.5,
      cy: farFromOrigin ? avgY + 1.0 : (minY + maxY) * 0.5,
      cz: farFromOrigin ? avgZ : (minZ + maxZ) * 0.5,
      span,
      farFromOrigin,
      originDistCm: Math.round(originDistCm),
    };
  }, [enrichedItems, effectiveRadiusCm]);

  const spatialBoundsRef = useRef(spatialBounds);
  spatialBoundsRef.current = spatialBounds;

  const inspectorItems = useMemo(() => {
    const q = inspectorQuery.trim().toLowerCase();
    return visibleItems.filter((it) =>
      !q
        ? true
        : `${it.displayName} ${it.label} ${it.buildingId ?? ''} ${it.subCategory} ${it.materialLabel ?? ''} ${
            it.sampleItems?.map((s) => s.itemId).join(' ') ?? ''
          }`
            .toLowerCase()
            .includes(q),
    );
  }, [visibleItems, inspectorQuery]);

  useEffect(() => {
    setInspectorScrollTop(0);
    if (inspectorScrollRef.current) inspectorScrollRef.current.scrollTop = 0;
  }, [inspectorQuery, filterCat]);

  useEffect(() => {
    if (!inspectorOpen || !inspectorScrollRef.current) return;
    const el = inspectorScrollRef.current;
    const ro = new ResizeObserver(() => setInspectorViewportH(Math.max(120, el.clientHeight)));
    ro.observe(el);
    setInspectorViewportH(Math.max(120, el.clientHeight));
    return () => ro.disconnect();
  }, [inspectorOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const visibleItemsRef = useRef<EnrichedPreviewItem[]>([]);
  visibleItemsRef.current = visibleItems;
  const showChestTagsRef = useRef(showChestTags);
  showChestTagsRef.current = showChestTags;

  const sceneStateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    itemsGroup: THREE.Group;
    ring: THREE.Mesh;
    lib: BuildingMaterialLibrary;
    overrideMats: THREE.Material[];
    target: THREE.Vector3;
    azimuth: number;
    polar: number;
    radius: number;
    dragging: boolean;
    panning: boolean;
    lastX: number;
    lastY: number;
    requestRender: () => void;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    const el = containerRef.current;
    if (!el) return;

    const isSoftwareGl = detectSoftwareGl();
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#07090e');
    scene.fog = new THREE.Fog('#07090e', 240, 1200);

    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 5000);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
      setWebglError(null);
    } catch {
      setWebglError('3D preview unavailable in this browser context.');
      return;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.16;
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

    // Balanced 3-point studio lighting + soft cast shadows so planks, roofs & beds have real depth
    const hemi = new THREE.HemisphereLight(0xf3f7ff, 0x161b24, 0.85);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff5e4, 1.58);
    sun.position.set(36, 58, 32);
    if (!isSoftwareGl) {
      sun.castShadow = true;
      sun.shadow.mapSize.width = 2048;
      sun.shadow.mapSize.height = 2048;
      sun.shadow.camera.near = 2;
      sun.shadow.camera.far = 220;
      sun.shadow.camera.left = -64;
      sun.shadow.camera.right = 64;
      sun.shadow.camera.top = 64;
      sun.shadow.camera.bottom = -64;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.025;
      sun.shadow.radius = 3;
    }
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0x9ac8ff, 0.62);
    rim.position.set(-34, 24, -28);
    scene.add(rim);

    // 4m blueprint grid matching Palworld's 400cm foundation/roof modular span
    const gridSpan = Math.max(96, Math.ceil((effectiveRadiusCm * SCALE * 2.8) / 16) * 16);
    const grid = buildBlueprintGrid(gridSpan, 4);
    scene.add(grid);

    const shadowPlaneGeo = new THREE.PlaneGeometry(gridSpan * 1.4, gridSpan * 1.4);
    shadowPlaneGeo.rotateX(-Math.PI / 2);
    const shadowPlaneMat = new THREE.ShadowMaterial({ opacity: 0.42 });
    const shadowPlane = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
    shadowPlane.position.y = -0.015;
    shadowPlane.receiveShadow = true;
    scene.add(shadowPlane);

    const ringGeo = new THREE.RingGeometry(
      effectiveRadiusCm * SCALE - 0.16,
      effectiveRadiusCm * SCALE + 0.16,
      96,
    );
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xa855f7,
      transparent: true,
      opacity: 0.62,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.025;
    scene.add(ring);

    const lib = createBuildingMaterialLibrary(renderer, isSoftwareGl);
    const itemsGroup = new THREE.Group();
    scene.add(itemsGroup);

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let cancelled = false;

    const updateChestTags = () => {
      if (!showChestTagsRef.current) {
        setChestTags([]);
        return;
      }
      const cw = Math.max(1, el.clientWidth);
      const ch = Math.max(1, el.clientHeight);
      const tags: ChestTagPosition[] = [];
      for (const it of visibleItemsRef.current) {
        if (it.subCategory !== 'storage') continue;
        _projVec.set(
          it.localX * SCALE,
          it.localZ * SCALE + it.dimensions.oz + it.dimensions.sy * 0.5 + 0.85,
          it.localY * SCALE,
        );
        _projVec.project(camera);
        if (_projVec.z < -1 || _projVec.z > 1) continue;
        const sx = (_projVec.x * 0.5 + 0.5) * cw;
        const sy = (-_projVec.y * 0.5 + 0.5) * ch;
        if (sx < -40 || sx > cw + 40 || sy < -30 || sy > ch + 30) continue;
        tags.push({ id: it.id, label: it.displayName, stacks: it.stackCount ?? 0, x: sx, y: sy, visible: true });
      }
      setChestTags(tags);
    };

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush?.();
      const poll = () => {
        if (cancelled) {
          if (sync) gl.deleteSync?.(sync);
          return;
        }
        const state = sync && gl.getSyncParameter?.(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync?.(sync);
          frameId = window.setTimeout(cb, 80);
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
        updateChestTags();
        const done = () => {
          renderBusy = false;
          if (renderDirty && !cancelled) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    const sbInit = spatialBoundsRef.current;
    const st = {
      renderer,
      scene,
      camera,
      itemsGroup,
      ring,
      lib,
      overrideMats: [] as THREE.Material[],
      target: new THREE.Vector3(sbInit.cx, sbInit.cy, sbInit.cz),
      azimuth: 0.72,
      polar: 0.88,
      radius: Math.max(20, sbInit.span),
      dragging: false,
      panning: false,
      lastX: 0,
      lastY: 0,
      requestRender,
    };
    sceneStateRef.current = st;

    const updateCamera = () => {
      const sinP = Math.sin(st.polar);
      camera.position.set(
        st.target.x + st.radius * sinP * Math.cos(st.azimuth),
        st.target.y + st.radius * Math.cos(st.polar),
        st.target.z + st.radius * sinP * Math.sin(st.azimuth),
      );
      camera.lookAt(st.target);
    };
    updateCamera();
    requestRender();

    cameraApiRef.current = {
      setPreset: (preset) => {
        const sb = spatialBoundsRef.current;
        const baseR = Math.max(18, sb.span);
        if (preset === 'iso' || preset === 'reset') {
          st.target.set(sb.cx, sb.cy, sb.cz);
          st.azimuth = 0.72;
          st.polar = 0.88;
          st.radius = baseR;
        } else if (preset === 'top') {
          st.target.set(sb.cx, 0, sb.cz);
          st.azimuth = Math.PI / 2;
          st.polar = 0.06;
          st.radius = baseR * 1.15;
        } else if (preset === 'front') {
          st.target.set(sb.cx, sb.cy + 0.5, sb.cz);
          st.azimuth = Math.PI / 2;
          st.polar = 1.32;
          st.radius = baseR * 0.92;
        }
        updateCamera();
        requestRender();
      },
      focusItem: (item) => {
        st.target.set(item.localX * SCALE, item.localZ * SCALE + item.dimensions.oz, item.localY * SCALE);
        st.radius = Math.max(10, Math.min(22, st.radius));
        updateCamera();
        requestRender();
      },
      triggerRender: requestRender,
    };

    const onDown = (e: PointerEvent) => {
      st.dragging = true;
      st.panning = e.button === 2 || e.shiftKey;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!st.dragging) return;
      const dx = e.clientX - st.lastX;
      const dy = e.clientY - st.lastY;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
      if (st.panning) {
        const panScale = st.radius * 0.0018;
        camera.getWorldDirection(_forward);
        _forward.y = 0;
        _forward.normalize();
        _right.crossVectors(_forward, _up).normalize();
        st.target.addScaledVector(_right, -dx * panScale);
        st.target.addScaledVector(_forward, dy * panScale);
      } else {
        st.azimuth += dx * 0.008;
        st.polar = Math.max(0.05, Math.min(1.52, st.polar - dy * 0.007));
      }
      updateCamera();
      requestRender();
    };
    const onUp = () => {
      st.dragging = false;
      st.panning = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      st.radius = Math.max(6, Math.min(420, st.radius + e.deltaY * 0.045));
      updateCamera();
      requestRender();
    };
    const onContext = (e: MouseEvent) => e.preventDefault();
    const onContextLost = (e: Event) => e.preventDefault();

    const dom = renderer.domElement;
    dom.style.cursor = 'grab';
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
      st.overrideMats.forEach((m) => m.dispose());
      PlannerAssetRegistry.disposeInstanceSafely(itemsGroup);
      itemsGroup.clear();
      grid.traverse((obj) => {
        if ((obj as THREE.LineSegments).isLineSegments) {
          (obj as THREE.LineSegments).geometry.dispose();
          const mat = (obj as THREE.LineSegments).material;
          if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
          else mat.dispose();
        }
      });
      ringGeo.dispose();
      ringMat.dispose();
      shadowPlaneGeo.dispose();
      shadowPlaneMat.dispose();
      lib.dispose();
      envTex?.dispose();
      renderer.dispose();
      sceneStateRef.current = null;
      cameraApiRef.current = null;
    };
  }, [open, effectiveRadiusCm]);

  // Rebuild textured composite meshes + crimson collision overlays
  useEffect(() => {
    const st = sceneStateRef.current;
    if (!st || !open) return;

    // Clear old items & dispose transient line geometries and color-mode mats safely
    PlannerAssetRegistry.disposeInstanceSafely(st.itemsGroup);
    st.itemsGroup.clear();
    st.overrideMats.forEach((m) => m.dispose());
    st.overrideMats = [];

    if (visibleItems.length === 0) {
      setChestTags([]);
      st.requestRender();
      return;
    }

    const catMatCache = new Map<string, THREE.MeshStandardMaterial>();
    const getSolidMat = (hex: string, opacity = 1) => {
      const key = `${hex}:${opacity}`;
      const existing = catMatCache.get(key);
      if (existing) return existing;
      const mat = new THREE.MeshStandardMaterial({
        color: hex,
        roughness: 0.65,
        metalness: 0.12,
        transparent: opacity < 1,
        opacity,
      });
      catMatCache.set(key, mat);
      st.overrideMats.push(mat);
      return mat;
    };

    // Center the violet base-range ring on the Palbox if one exists in the blueprint
    const palboxItem = enrichedItems.find((it) => {
      const l = (it.buildingId || it.label || '').toLowerCase();
      return l.includes('palbox') || l.includes('pal_box');
    });
    if (palboxItem) {
      st.ring.position.set(palboxItem.localX * SCALE, 0.025, palboxItem.localY * SCALE);
    } else {
      st.ring.position.set(0, 0.025, 0);
    }

    for (const item of visibleItems) {
      const { sx, sy, sz, oz } = item.dimensions;
      const hasWarn = Boolean(item.collision?.outOfBounds || item.isColliding);
      const hasHeight = Boolean(item.collision?.heightWarning);

      let overrideMat: THREE.Material | undefined;
      if (highlightChests && item.subCategory !== 'storage') {
        overrideMat = getSolidMat('#1f2937', 0.35);
      } else if (highlightChests && item.subCategory === 'storage') {
        overrideMat = getSolidMat('#10b981', 1);
      } else if (colorMode === 'validation') {
        overrideMat = getSolidMat(hasWarn ? '#dc2626' : hasHeight ? '#eab308' : '#10b981', 0.92);
      } else if (colorMode === 'category') {
        overrideMat = getSolidMat(BUILDING_SUB_CAT_META[item.subCategory].dot, 0.96);
      }

      const obj = st.lib.createObject(item.partKind, item.texKey, { sx, sy, sz }, overrideMat, item.buildingId || item.label);
      obj.position.set(item.localX * SCALE, item.localZ * SCALE + oz, item.localY * SCALE);
      const rot = unrealToThreeRotationRad(
        item.pitchRotation ?? 0,
        item.rollRotation ?? 0,
        item.yawRotation,
      );
      obj.rotation.set(rot.rx, rot.ry, rot.rz);

      // Crimson translucent collision volume + footprint outline (matches planner screenshot!)
      if (item.isColliding && colorMode === 'textured' && !highlightChests) {
        const boxGeo = new THREE.BoxGeometry(sx + 0.04, sy + 0.04, sz + 0.04);
        const overlay = new THREE.Mesh(boxGeo, st.lib.collisionMat);
        overlay.userData.transientGeo = true;
        obj.add(overlay);
        obj.add(createOutlineCage(sx + 0.06, sy + 0.06, sz + 0.06, st.lib.collisionLineMat));
      } else if (item.collision?.outOfBounds && colorMode === 'textured' && !highlightChests) {
        obj.add(createOutlineCage(sx + 0.08, sy + 0.08, sz + 0.08, st.lib.outOfRangeLineMat));
      }

      if (item.id === selectedId) {
        obj.add(createOutlineCage(sx + 0.14, sy + 0.14, sz + 0.14, st.lib.selectedLineMat, true));
      }

      st.itemsGroup.add(obj);
    }

    if (spatialBounds.farFromOrigin) {
      cameraApiRef.current?.setPreset('reset');
    } else {
      st.requestRender();
    }
  }, [open, visibleItems, colorMode, highlightChests, selectedId, showChestTags, catalog, spatialBounds]);

  if (!open) return null;

  const totalInspectorCount = inspectorItems.length;
  const totalScrollHeight = totalInspectorCount * INSPECTOR_ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(inspectorScrollTop / INSPECTOR_ROW_HEIGHT) - INSPECTOR_OVERSCAN);
  const endIdx = Math.min(
    totalInspectorCount,
    Math.ceil((inspectorScrollTop + inspectorViewportH) / INSPECTOR_ROW_HEIGHT) + INSPECTOR_OVERSCAN,
  );
  const windowedItems = inspectorItems.slice(startIdx, endIdx);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${title} 3D Placement Preview`}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex flex-col overflow-hidden rounded-xl border border-[#2a3347] bg-[#0b101b] text-slate-100 shadow-2xl ${
          fullscreen ? 'h-full w-full max-w-none' : 'h-[min(88vh,760px)] w-full max-w-[1220px]'
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1e2638] bg-[#0d1320] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-sky-500/15 text-sky-400">
              <Box className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-white sm:text-base">
                {title} — 3D Placement Preview
              </h2>
              <p className="truncate font-mono text-[11px] tabular-nums text-slate-400">
                Yaw {yawDeg}° · Z Offset {nudgeZ} cm · {enrichedItems.length} objects · {counts.structures}{' '}
                structures · {counts.workstations} workstations · {counts.chests} chests ({counts.totalStacks}{' '}
                stacks)
                {counts.collisionCount > 0 ? ` · ${counts.collisionCount} colliding` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onEditManually && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEditManually();
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-blue-500/60 bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-500"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>Edit Manually</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors ${
                inspectorOpen
                  ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                  : 'border-[#2c3549] bg-[#141b2a] text-slate-200 hover:bg-[#1b2438]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Inspector ({enrichedItems.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2c3549] bg-[#141b2a] px-2.5 text-xs font-semibold text-slate-200 hover:bg-[#1b2438]"
            >
              {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{fullscreen ? 'Exit Full' : 'Fullscreen'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close 3D preview"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#2c3549] bg-[#141b2a] text-slate-300 hover:bg-rose-500/20 hover:text-rose-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Toolbar Row 1 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1c2435] bg-[#0f1625] px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['iso', 'top', 'front', 'reset'] as const).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => cameraApiRef.current?.setPreset(preset)}
                className="h-7 rounded border border-[#283247] bg-[#141c2c] px-2.5 font-semibold capitalize text-slate-200 hover:border-sky-500/60 hover:text-white"
              >
                {preset}
              </button>
            ))}

            <button
              type="button"
              onClick={() =>
                setColorMode((prev) =>
                  prev === 'textured' ? 'category' : prev === 'category' ? 'validation' : 'textured',
                )
              }
              className="h-7 rounded border border-sky-500/45 bg-sky-500/15 px-2.5 font-semibold capitalize text-sky-200 hover:bg-sky-500/25"
            >
              View: {colorMode}
            </button>

            <button
              type="button"
              onClick={() => setHighlightChests((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2.5 font-semibold transition-colors ${
                highlightChests
                  ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100'
                  : 'border-[#283247] bg-[#141c2c] text-slate-300 hover:text-white'
              }`}
            >
              <Sparkles className="h-3 w-3" />
              Highlight Chests
            </button>

            <button
              type="button"
              onClick={() => setShowChestTags((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2.5 font-semibold transition-colors ${
                showChestTags
                  ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
                  : 'border-[#283247] bg-[#141c2c] text-slate-300 hover:text-white'
              }`}
            >
              <Tag className="h-3 w-3" />
              Chest Tags
            </button>

            <button
              type="button"
              onClick={() => setHideRoofs((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2.5 font-semibold transition-colors ${
                hideRoofs
                  ? 'border-purple-400 bg-purple-500/25 text-purple-100'
                  : 'border-[#283247] bg-[#141c2c] text-slate-300 hover:text-white'
              }`}
            >
              <EyeOff className="h-3 w-3" />
              {hideRoofs ? 'Roofs Hidden' : 'Hide Roofs'}
            </button>

            {counts.collisionCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  const first = visibleItems.find((i) => i.isColliding);
                  if (first) {
                    setSelectedId(first.id);
                    setHoveredItem(first);
                    cameraApiRef.current?.focusItem(first);
                  }
                }}
                className="inline-flex h-7 items-center gap-1 rounded border border-amber-500/70 bg-amber-500/15 px-2.5 font-semibold tabular-nums text-amber-200 hover:bg-amber-500/25"
              >
                <AlertTriangle className="h-3 w-3" />
                Collisions: {counts.collisionCount}
              </button>
            )}
          </div>

          <label className="flex items-center gap-2 font-mono text-[11px] text-slate-300">
            <Layers className="h-3.5 w-3.5 text-sky-400" />
            <span className="tabular-nums">Slice {slicePct}%</span>
            <input
              type="range"
              min={5}
              max={100}
              value={slicePct}
              onChange={(e) => setSlicePct(Number(e.target.value))}
              className="h-1.5 w-24 accent-sky-400"
            />
          </label>
        </div>

        {/* Toolbar Row 2: Filters */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[#1c2435] bg-[#0c121e] px-4 py-1.5 text-[11px]">
          <span className="mr-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-sky-400">
            Filter:
          </span>
          <button
            type="button"
            onClick={() => setFilterCat('all')}
            className={`rounded-md px-2.5 py-1 font-semibold tabular-nums transition-colors ${
              filterCat === 'all' ? 'bg-sky-500 text-slate-950' : 'text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            All ({enrichedItems.length})
          </button>
          {BUILDING_SUB_CATEGORIES.map((cat) => {
            const active = filterCat === cat.id;
            const c = counts.bySub[cat.id];
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setFilterCat((prev) => (prev === cat.id ? 'all' : cat.id))}
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium tabular-nums transition-colors ${
                  active ? 'bg-white/15 text-white ring-1 ring-white/30' : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: cat.dot }} />
                <span>{cat.label}</span>
                <span className="font-mono text-[10px] text-slate-400">{c}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1">
          <div className="relative min-w-0 flex-1 bg-[#07090e]">
            <div ref={containerRef} className="h-full w-full" />

            {loading && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#07090e]/90 text-xs text-slate-300">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                <span>Loading base structures into 3D preview…</span>
              </div>
            )}

            {!loading && error && items.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#07090e]/95 px-6 text-center">
                <div className="max-w-md rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
                  <div className="font-semibold text-red-100">Could not load base structures</div>
                  <div className="mt-1 text-red-200/90">{error}</div>
                </div>
              </div>
            )}

            {!loading && error && items.length > 0 && (
              <div className="absolute left-3 top-3 z-20 max-w-md rounded-md border border-amber-500/50 bg-[#1a1608] px-2.5 py-1.5 text-[11px] text-amber-200 shadow-lg">
                {error}
              </div>
            )}

            {webglError && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#07090e] px-6 text-center text-xs text-slate-400">
                {webglError}
              </div>
            )}

            {/* Projected Chest Stack Tags */}
            {showChestTags && !loading && !webglError && (
              <div className="pointer-events-none absolute inset-0 overflow-hidden">
                {chestTags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => {
                      const found = enrichedItems.find((i) => i.id === tag.id);
                      if (found) {
                        setSelectedId(found.id);
                        setHoveredItem(found);
                        cameraApiRef.current?.focusItem(found);
                      }
                    }}
                    style={{ left: tag.x, top: tag.y, transform: 'translate(-50%, -100%)' }}
                    title={`${tag.label} (${tag.stacks} stacks)`}
                    className={`pointer-events-auto absolute inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold shadow-lg transition-transform hover:scale-110 ${
                      selectedId === tag.id
                        ? 'border-white bg-emerald-500 text-slate-950'
                        : 'border-emerald-400/70 bg-[#062e22] text-emerald-200'
                    }`}
                  >
                    <Package className="h-2.5 w-2.5" />
                    <span>{tag.stacks}</span>
                  </button>
                ))}
              </div>
            )}

            {hoveredItem && (
              <div className="absolute left-3 top-3 max-w-[290px] rounded-lg border border-[#2a364e] bg-[#0d1422] p-2.5 text-[11px] shadow-xl">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-white">{hoveredItem.displayName}</div>
                    <div className="font-mono text-[10px] text-slate-400">
                      {hoveredItem.label} · {BUILDING_SUB_CAT_META[hoveredItem.subCategory].label}
                    </div>
                    <div className="font-mono text-[10px] text-slate-400">
                      X {Math.round(hoveredItem.localX)} · Y {Math.round(hoveredItem.localY)} · Z{' '}
                      {Math.round(hoveredItem.localZ)} · Yaw {Math.round(hoveredItem.yawRotation)}°
                    </div>
                    {hoveredItem.isColliding && (
                      <div className="mt-1 rounded border border-red-500/40 bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] text-red-200">
                        Collides with: {hoveredItem.collision?.overlappingWith?.slice(0, 3).join(', ')}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setHoveredItem(null);
                      setSelectedId(null);
                    }}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                {typeof hoveredItem.stackCount === 'number' && (
                  <div className="mt-1.5 border-t border-[#1e2a40] pt-1.5 font-mono text-[10px] text-emerald-300">
                    Stacks: {hoveredItem.stackCount}
                    {hoveredItem.slotCount ? ` / ${hoveredItem.slotCount} slots` : ''}
                    {hoveredItem.sampleItems && hoveredItem.sampleItems.length > 0 && (
                      <div className="mt-1 space-y-0.5 text-slate-300">
                        {hoveredItem.sampleItems.map((si, idx) => (
                          <div key={idx} className="truncate">
                            {si.itemId} ×{si.quantity}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="pointer-events-none absolute bottom-2.5 left-3 rounded border border-[#1f293d] bg-[#090f1a] px-2.5 py-1 font-mono text-[10px] text-slate-400">
              Drag to orbit · Right-drag/Shift to pan · Scroll to zoom · Esc to close · Showing{' '}
              {visibleItems.length}/{enrichedItems.length}
            </div>
          </div>

          {inspectorOpen && (
            <aside className="flex w-72 shrink-0 flex-col border-l border-[#1e2638] bg-[#0c121f]">
              <div className="border-b border-[#1c2435] p-2.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={inspectorQuery}
                    onChange={(e) => setInspectorQuery(e.target.value)}
                    placeholder="Search objects, materials, items…"
                    className="h-7 w-full rounded border border-[#2a3348] bg-[#080d17] pl-7 pr-2 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>
                <div className="mt-1.5 font-mono text-[10px] text-slate-400">
                  {totalInspectorCount.toLocaleString()} matches
                </div>
              </div>
              <div
                ref={inspectorScrollRef}
                onScroll={(e) => setInspectorScrollTop(e.currentTarget.scrollTop)}
                className="relative flex-1 overflow-y-auto px-2 py-1 text-[11px]"
              >
                <div style={{ height: totalScrollHeight, position: 'relative' }}>
                  {windowedItems.map((it, offsetIdx) => {
                    const rowIdx = startIdx + offsetIdx;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(it.id);
                          setHoveredItem(it);
                          cameraApiRef.current?.focusItem(it);
                        }}
                        style={{
                          position: 'absolute',
                          top: rowIdx * INSPECTOR_ROW_HEIGHT,
                          left: 0,
                          right: 0,
                          height: INSPECTOR_ROW_HEIGHT - 2,
                        }}
                        className={`flex flex-col justify-center rounded border px-2 text-left transition-colors ${
                          selectedId === it.id
                            ? 'border-sky-500 bg-sky-500/15 text-white'
                            : it.isColliding
                              ? 'border-red-500/45 bg-red-500/10 text-red-100 hover:bg-red-500/20'
                              : 'border-transparent bg-transparent text-slate-300 hover:border-[#253046] hover:bg-[#131b2c]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{it.displayName}</span>
                          {it.isColliding && (
                            <span className="shrink-0 font-mono text-[9px] font-bold text-red-300">COLLIDE</span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-slate-500">
                          {it.label} · Z {Math.round(it.localZ)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
