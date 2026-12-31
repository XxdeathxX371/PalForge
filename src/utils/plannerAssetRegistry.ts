/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const PLANNER_MIN_FLOOR = -2;
export const PLANNER_MAX_FLOOR = 12;

export type GhostValidationState = 'valid' | 'out_of_range' | 'colliding';

export type AssetTierKey =
  | 'wood_dark'
  | 'wood'
  | 'wood_crate'
  | 'stone'
  | 'metal'
  | 'slate_metal'
  | 'ancient'
  | 'glass'
  | 'default';

export interface SanitizedTransformInput {
  x?: unknown;
  y?: unknown;
  z?: unknown;
  floorIndex?: unknown;
  yawDeg?: unknown;
  pitchDeg?: unknown;
  rollDeg?: unknown;
  scale?: { x?: unknown; y?: unknown; z?: unknown } | null;
}

export interface SanitizedTransformResult {
  x: number;
  y: number;
  z: number;
  floorIndex: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  scale?: { x: number; y: number; z: number };
  hadInvalid: boolean;
}

export interface FallbackMeshSpec {
  tier?: AssetTierKey;
  sx?: number;
  sy?: number;
  sz?: number;
  label?: string;
}

const MAX_COORD_CM = 1_000_000;
const MIN_SCALE = 0.05;
const MAX_SCALE = 50;

/**
 * Rejects NaN, +/-Infinity, and non-numeric values while clamping within safe world bounds.
 */
export function sanitizeFiniteNumber(
  value: unknown,
  fallback = 0,
  min = -MAX_COORD_CM,
  max = MAX_COORD_CM,
): number {
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    num = Number(value);
  } else {
    return fallback;
  }
  if (!Number.isFinite(num)) return fallback;
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

export function normalizeAngleDeg(value: unknown, fallback = 0): number {
  const num = sanitizeFiniteNumber(value, fallback, -360_000, 360_000);
  const wrapped = ((num % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

export function clampFloorIndex(value: unknown, fallback = 0): number {
  const num = sanitizeFiniteNumber(value, fallback, PLANNER_MIN_FLOOR, PLANNER_MAX_FLOOR);
  const rounded = Math.round(num);
  return Math.max(PLANNER_MIN_FLOOR, Math.min(PLANNER_MAX_FLOOR, rounded));
}

function isFiniteInput(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === 'number') return Number.isFinite(val);
  if (typeof val === 'string' && val.trim() !== '') return Number.isFinite(Number(val));
  return false;
}

/**
 * Guards every spatial field against NaN/Infinity, normalizes rotations to [0, 360),
 * and clamps floor indices cleanly.
 */
export function sanitizeTransform(input: SanitizedTransformInput): SanitizedTransformResult {
  const hadInvalid =
    !isFiniteInput(input.x) ||
    !isFiniteInput(input.y) ||
    !isFiniteInput(input.z) ||
    !isFiniteInput(input.yawDeg) ||
    !isFiniteInput(input.pitchDeg) ||
    !isFiniteInput(input.rollDeg) ||
    !isFiniteInput(input.floorIndex) ||
    (input.scale != null &&
      (!isFiniteInput(input.scale.x) ||
        !isFiniteInput(input.scale.y) ||
        !isFiniteInput(input.scale.z)));

  const scale = input.scale
    ? {
        x: sanitizeFiniteNumber(input.scale.x, 1, MIN_SCALE, MAX_SCALE),
        y: sanitizeFiniteNumber(input.scale.y, 1, MIN_SCALE, MAX_SCALE),
        z: sanitizeFiniteNumber(input.scale.z, 1, MIN_SCALE, MAX_SCALE),
      }
    : undefined;

  return {
    x: sanitizeFiniteNumber(input.x, 0),
    y: sanitizeFiniteNumber(input.y, 0),
    z: sanitizeFiniteNumber(input.z, 0),
    floorIndex: clampFloorIndex(input.floorIndex, 0),
    yawDeg: normalizeAngleDeg(input.yawDeg, 0),
    pitchDeg: normalizeAngleDeg(input.pitchDeg, 0),
    rollDeg: normalizeAngleDeg(input.rollDeg, 0),
    scale,
    hadInvalid,
  };
}

/**
 * Creates a Fresnel edge-highlighted translucent ghost material that preserves
 * silhouette, muntin, pillar, and roof read without obscuring the underlying grid.
 */
export function createGhostFresnelMaterial(options: {
  state: GhostValidationState;
  isSoftwareGl?: boolean;
  sharedRegistry?: boolean;
}): THREE.MeshStandardMaterial {
  const { state, isSoftwareGl = false, sharedRegistry = false } = options;

  const palette =
    state === 'colliding'
      ? {
          color: 0xf87171,
          emissive: 0x991b1b,
          rim: new THREE.Color(0xff5252),
          emissiveIntensity: 0.42,
          opacity: 0.56,
        }
      : state === 'out_of_range'
        ? {
            color: 0xfbbf24,
            emissive: 0x92400e,
            rim: new THREE.Color(0xf59e0b),
            emissiveIntensity: 0.36,
            opacity: 0.58,
          }
        : {
            color: 0xbae6fd,
            emissive: 0x0284c7,
            rim: new THREE.Color(0x38bdf8),
            emissiveIntensity: 0.32,
            opacity: 0.64,
          };

  const mat = new THREE.MeshStandardMaterial({
    color: palette.color,
    emissive: palette.emissive,
    emissiveIntensity: palette.emissiveIntensity,
    roughness: 0.48,
    metalness: 0.14,
    transparent: true,
    opacity: palette.opacity,
    depthWrite: false,
  });

  if (!isSoftwareGl) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGhostRimColor = { value: palette.rim };
      shader.fragmentShader =
        `uniform vec3 uGhostRimColor;\n` +
        shader.fragmentShader.replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          vec3 ghostViewDir = normalize(vViewPosition);
          float ghostRim = pow(1.0 - clamp(abs(dot(normalize(normal), ghostViewDir)), 0.0, 1.0), 2.1);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uGhostRimColor, ghostRim * 0.72);
          gl_FragColor.a = clamp(gl_FragColor.a + ghostRim * 0.24, 0.22, 0.92);`,
        );
    };
    mat.customProgramCacheKey = () => `ghost-fresnel-${state}`;
  }

  if (sharedRegistry) {
    mat.userData.sharedRegistry = true;
  }
  return mat;
}

export interface GhostPreviewSnapshot {
  visible: boolean;
  state: GhostValidationState;
  x: number;
  y: number;
  z: number;
  floorIndex: number;
  yawDeg: number;
}

export class GhostPreviewController {
  private snapshot: GhostPreviewSnapshot = {
    visible: false,
    state: 'valid',
    x: 0,
    y: 0,
    z: 0,
    floorIndex: 0,
    yawDeg: 0,
  };

  setHover(
    raw: SanitizedTransformInput,
    options: { colliding: boolean; outOfRange: boolean },
  ): GhostPreviewSnapshot {
    const clean = sanitizeTransform(raw);
    const state: GhostValidationState = options.colliding
      ? 'colliding'
      : options.outOfRange
        ? 'out_of_range'
        : 'valid';
    this.snapshot = {
      visible: true,
      state,
      x: clean.x,
      y: clean.y,
      z: clean.z,
      floorIndex: clean.floorIndex,
      yawDeg: clean.yawDeg,
    };
    return this.snapshot;
  }

  hide(): GhostPreviewSnapshot {
    this.snapshot = { ...this.snapshot, visible: false };
    return this.snapshot;
  }

  getSnapshot(): GhostPreviewSnapshot {
    return this.snapshot;
  }
}

const TIER_COLORS: Record<AssetTierKey, { color: number; roughness: number; metalness: number }> = {
  wood_dark: { color: 0x614c39, roughness: 0.88, metalness: 0.04 },
  wood: { color: 0x8d6742, roughness: 0.84, metalness: 0.04 },
  wood_crate: { color: 0x9b744b, roughness: 0.82, metalness: 0.05 },
  stone: { color: 0x8b95a3, roughness: 0.9, metalness: 0.06 },
  metal: { color: 0x88929e, roughness: 0.36, metalness: 0.78 },
  slate_metal: { color: 0x50646e, roughness: 0.42, metalness: 0.65 },
  ancient: { color: 0x4c6573, roughness: 0.34, metalness: 0.64 },
  glass: { color: 0x89d4f5, roughness: 0.14, metalness: 0.1 },
  default: { color: 0x64748b, roughness: 0.75, metalness: 0.12 },
};

function hasFiniteNonEmptyBounds(root: THREE.Object3D): boolean {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return false;
  return (
    Number.isFinite(box.min.x) &&
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.min.z) &&
    Number.isFinite(box.max.x) &&
    Number.isFinite(box.max.y) &&
    Number.isFinite(box.max.z)
  );
}

/**
 * Crash-safe model, texture, and fallback material registry with shared ownership guards
 * so scene rebuilds, floor switches, and multi-select edits never leak or double-dispose GPU memory.
 */
export class PlannerAssetRegistry {
  private readonly unitBoxGeo: THREE.BoxGeometry;
  private readonly tierMaterials = new Map<AssetTierKey, THREE.Material>();
  private readonly resolvedModels = new Map<string, THREE.Group>();
  private readonly inFlightModels = new Map<string, Promise<THREE.Group>>();
  private readonly resolvedTextures = new Map<string, THREE.Texture>();
  private readonly inFlightTextures = new Map<string, Promise<THREE.Texture | null>>();
  private readonly loader = new GLTFLoader();
  private readonly texLoader = new THREE.TextureLoader();
  private readonly isSoftwareGl: boolean;
  private disposed = false;

  constructor(options?: { isSoftwareGl?: boolean }) {
    this.isSoftwareGl = Boolean(options?.isSoftwareGl);
    this.unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.unitBoxGeo.userData.sharedRegistry = true;
  }

  getFallbackMaterial(tier: AssetTierKey = 'default'): THREE.Material {
    const existing = this.tierMaterials.get(tier);
    if (existing) return existing;

    const spec = TIER_COLORS[tier] ?? TIER_COLORS.default;
    let mat: THREE.Material;
    if (tier === 'glass') {
      mat = this.isSoftwareGl
        ? new THREE.MeshStandardMaterial({
            color: spec.color,
            roughness: 0.16,
            metalness: 0.08,
            transparent: true,
            opacity: 0.44,
            depthWrite: false,
          })
        : new THREE.MeshPhysicalMaterial({
            color: spec.color,
            roughness: 0.08,
            metalness: 0.02,
            transmission: 0.72,
            ior: 1.5,
            thickness: 0.12,
            clearcoat: 0.8,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
          });
    } else {
      mat = new THREE.MeshStandardMaterial({
        color: spec.color,
        roughness: spec.roughness,
        metalness: spec.metalness,
      });
    }
    mat.userData.sharedRegistry = true;
    this.tierMaterials.set(tier, mat);
    return mat;
  }

  createFallbackGroup(spec?: FallbackMeshSpec): THREE.Group {
    const sx = sanitizeFiniteNumber(spec?.sx, 1, 0.05, 500);
    const sy = sanitizeFiniteNumber(spec?.sy, 1, 0.05, 500);
    const sz = sanitizeFiniteNumber(spec?.sz, 1, 0.05, 500);
    const mat = this.getFallbackMaterial(spec?.tier ?? 'default');
    const grp = new THREE.Group();
    grp.userData.isFallback = true;
    const mesh = new THREE.Mesh(this.unitBoxGeo, mat);
    mesh.scale.set(sx, sy, sz);
    mesh.castShadow = spec?.tier !== 'glass';
    mesh.receiveShadow = true;
    mesh.userData.isFallback = true;
    grp.add(mesh);
    return grp;
  }

  async loadModel(
    key: string,
    url: string | null | undefined,
    fallbackSpec?: FallbackMeshSpec,
    timeoutMs = 12_000,
  ): Promise<THREE.Group> {
    if (this.disposed) return this.createFallbackGroup(fallbackSpec);
    const cached = this.resolvedModels.get(key);
    if (cached) return cached.clone(true);

    if (!url || !url.trim()) {
      const fb = this.createFallbackGroup(fallbackSpec);
      this.resolvedModels.set(key, fb);
      return fb.clone(true);
    }

    const inflight = this.inFlightModels.get(key);
    if (inflight) {
      const tpl = await inflight;
      return tpl.clone(true);
    }

    const promise = (async (): Promise<THREE.Group> => {
      try {
        const gltf = await Promise.race([
          this.loader.loadAsync(url),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Model load timed out: ${url}`)), timeoutMs),
          ),
        ]);
        if (this.disposed) return this.createFallbackGroup(fallbackSpec);
        const scene = gltf?.scene;
        if (!scene || !hasFiniteNonEmptyBounds(scene)) {
          const fb = this.createFallbackGroup(fallbackSpec);
          this.resolvedModels.set(key, fb);
          return fb;
        }
        scene.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const mesh = child as THREE.Mesh;
            mesh.geometry.userData.sharedRegistry = true;
            if (Array.isArray(mesh.material)) {
              mesh.material.forEach((m) => {
                m.userData.sharedRegistry = true;
              });
            } else if (mesh.material) {
              mesh.material.userData.sharedRegistry = true;
            }
          }
        });
        this.resolvedModels.set(key, scene);
        return scene;
      } catch {
        const fb = this.createFallbackGroup(fallbackSpec);
        this.resolvedModels.set(key, fb);
        return fb;
      } finally {
        this.inFlightModels.delete(key);
      }
    })();

    this.inFlightModels.set(key, promise);
    const template = await promise;
    return template.clone(true);
  }

  async loadTexture(
    url: string | null | undefined,
    isColor = true,
    timeoutMs = 10_000,
  ): Promise<THREE.Texture | null> {
    if (this.disposed || !url || !url.trim()) return null;
    const cached = this.resolvedTextures.get(url);
    if (cached) return cached;

    const inflight = this.inFlightTextures.get(url);
    if (inflight) return inflight;

    const promise = (async (): Promise<THREE.Texture | null> => {
      try {
        const tex = await Promise.race([
          this.texLoader.loadAsync(url),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Texture load timed out: ${url}`)), timeoutMs),
          ),
        ]);
        if (this.disposed) {
          tex.dispose();
          return null;
        }
        tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.userData.sharedRegistry = true;
        this.resolvedTextures.set(url, tex);
        return tex;
      } catch {
        return null;
      } finally {
        this.inFlightTextures.delete(url);
      }
    })();

    this.inFlightTextures.set(url, promise);
    return promise;
  }

  /**
   * Disposes transient per-instance overlays, line cages, and temporary geometries/materials
   * on an Object3D without destroying pooled geometries/materials/textures flagged `sharedRegistry`.
   */
  static disposeInstanceSafely(root: THREE.Object3D): void {
    const disposableTextures = new Set<THREE.Texture>();
    const disposableMaterials = new Set<THREE.Material>();
    const disposableGeometries = new Set<THREE.BufferGeometry>();

    const collectMat = (mat: THREE.Material | null | undefined) => {
      if (!mat || mat.userData?.sharedRegistry) return;
      disposableMaterials.add(mat);
      const record = mat as unknown as Record<string, unknown>;
      for (const prop of ['map', 'bumpMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap']) {
        const val = record[prop];
        if (val && (val as THREE.Texture).isTexture && !(val as THREE.Texture).userData?.sharedRegistry) {
          disposableTextures.add(val as THREE.Texture);
        }
      }
    };

    root.traverse((obj) => {
      const geo = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (geo && !geo.userData?.sharedRegistry) {
        disposableGeometries.add(geo);
      }
      const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) {
        mat.forEach(collectMat);
      } else {
        collectMat(mat);
      }
    });

    disposableGeometries.forEach((g) => g.dispose());
    disposableMaterials.forEach((m) => m.dispose());
    disposableTextures.forEach((t) => t.dispose());
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.resolvedModels.forEach((group) => {
      group.traverse((obj) => {
        const geo = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (geo && geo !== this.unitBoxGeo) geo.dispose();
        const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) {
          mat.forEach((m) => m.dispose());
        } else if (mat && !Array.from(this.tierMaterials.values()).includes(mat)) {
          mat.dispose();
        }
      });
    });
    this.resolvedModels.clear();
    this.inFlightModels.clear();

    this.resolvedTextures.forEach((t) => t.dispose());
    this.resolvedTextures.clear();
    this.inFlightTextures.clear();

    this.tierMaterials.forEach((m) => m.dispose());
    this.tierMaterials.clear();
    this.unitBoxGeo.dispose();
  }
}
