/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { isKnownBuildingId } from '../data/knownBuildings';
import type {
  BaseBlueprint,
  BlueprintBuildOptions,
  BlueprintCollisionSummary,
  BlueprintCopyOptions,
  BlueprintItemCategory,
  BlueprintPalRecord,
  BlueprintPreset,
  BlueprintStorageItem,
  TransformedBlueprintItem,
} from '../types/blueprint';
import type { PalInstance, WorldSaveState } from '../types/palstudio';

/** Standard Palworld base camp perimeter radius in Unreal centimeters (~35m). */
export const DEFAULT_BASE_RADIUS_CM = 3500;

export const STRUCTURE_ONLY_OPTIONS: BlueprintCopyOptions = {
  structuresLayout: true,
  productionConfig: false,
  productionProgress: false,
  structureCondition: false,
  containerContents: false,
  guildChestContents: false,
  workerPals: false,
  palboxPals: false,
  viewingCagePals: false,
  dimensionPals: false,
  guildLabResearch: false,
  signTextAndPower: false,
  accessConfig: false,
  baseIdentity: false,
};

export const DEFAULT_CONFIGURED_OPTIONS: BlueprintCopyOptions = {
  structuresLayout: true,
  productionConfig: true,
  productionProgress: false,
  structureCondition: true,
  containerContents: false,
  guildChestContents: false,
  workerPals: false,
  palboxPals: false,
  viewingCagePals: false,
  dimensionPals: false,
  guildLabResearch: false,
  signTextAndPower: true,
  accessConfig: true,
  baseIdentity: true,
};

export const FULL_MIGRATION_OPTIONS: BlueprintCopyOptions = {
  structuresLayout: true,
  productionConfig: true,
  productionProgress: true,
  structureCondition: true,
  containerContents: true,
  guildChestContents: true,
  workerPals: true,
  palboxPals: true,
  viewingCagePals: true,
  dimensionPals: true,
  guildLabResearch: true,
  signTextAndPower: true,
  accessConfig: true,
  baseIdentity: true,
};

export const BLUEPRINT_PRESET_OPTIONS: Record<BlueprintPreset, BlueprintCopyOptions> = {
  blueprint: STRUCTURE_ONLY_OPTIONS,
  configured: DEFAULT_CONFIGURED_OPTIONS,
  full: FULL_MIGRATION_OPTIONS,
};

export const DEFAULT_BLUEPRINT_BUILD_OPTIONS: BlueprintBuildOptions = {
  structuresLayout: true,
  productionConfig: true,
  productionProgress: true,
  structureCondition: true,
  containerContents: true,
  guildChestContents: true,
  workerPals: true,
  palboxPals: true,
  viewingCagePals: true,
  dimensionPals: true,
  guildLabResearch: true,
  signTextAndPower: true,
  accessConfig: true,
  replaceExistingStructures: false,
  stripPasscodesOnPaste: true,
  skipUnknownStructures: true,
};

export const BLUEPRINT_COPY_OPTION_DEFS: Array<{
  key: keyof BlueprintCopyOptions;
  label: string;
  description: string;
  group: 'architecture' | 'storage' | 'pals' | 'meta';
}> = [
  {
    key: 'structuresLayout',
    label: 'Structures & layout',
    description: 'Foundations, walls, roofs, workstations, and empty container shells.',
    group: 'architecture',
  },
  {
    key: 'productionConfig',
    label: 'Production config',
    description: 'Selected crafting recipes, chest filters, and station work assignments.',
    group: 'architecture',
  },
  {
    key: 'productionProgress',
    label: 'Production progress',
    description: 'Active crafting, smelting, and breeding timers.',
    group: 'architecture',
  },
  {
    key: 'structureCondition',
    label: 'Structure condition',
    description: 'Current HP and deterioration damage state of each structure.',
    group: 'architecture',
  },
  {
    key: 'signTextAndPower',
    label: 'Sign text & power grid',
    description: 'Custom sign labels, generator charge, and wired power state.',
    group: 'architecture',
  },
  {
    key: 'accessConfig',
    label: 'Access & lock settings',
    description: 'Door/chest lock permissions (passcodes stripped unless kept on paste).',
    group: 'architecture',
  },
  {
    key: 'containerContents',
    label: 'Items inside chests & containers',
    description: 'All items, quantities, durability, and slots stored inside base chests and feed boxes.',
    group: 'storage',
  },
  {
    key: 'guildChestContents',
    label: 'Guild Chest items',
    description: 'Shared Guild Chest inventory linked to the base’s guild.',
    group: 'storage',
  },
  {
    key: 'workerPals',
    label: 'Base worker Pals',
    description: 'Pals actively deployed and assigned to work inside the base.',
    group: 'pals',
  },
  {
    key: 'palboxPals',
    label: 'Palbox Pals',
    description: 'Pals stored inside the owner/guild Palbox.',
    group: 'pals',
  },
  {
    key: 'viewingCagePals',
    label: 'Viewing Cage Pals',
    description: 'Pals displayed inside Viewing Cages at the base.',
    group: 'pals',
  },
  {
    key: 'dimensionPals',
    label: 'Dimensional Pal Storage (DPS) Pals',
    description: 'Pals stored in Dimensional Pal Storage (*_dps.sav) for cross-world migration.',
    group: 'pals',
  },
  {
    key: 'guildLabResearch',
    label: 'Guild Lab research',
    description: 'Completed and in-progress Guild Pal Research upgrades.',
    group: 'meta',
  },
  {
    key: 'baseIdentity',
    label: 'Base identity',
    description: 'Original base and world metadata (owner UIDs are always anonymized).',
    group: 'meta',
  },
];

export const BLUEPRINT_BUILD_SAFEGUARD_DEFS: Array<{
  key: 'replaceExistingStructures' | 'stripPasscodesOnPaste' | 'skipUnknownStructures';
  label: string;
  description: string;
}> = [
  {
    key: 'replaceExistingStructures',
    label: 'Replace existing target base structures',
    description: 'Clears existing structures inside the target base (keeps its Palbox) instead of merging.',
  },
  {
    key: 'stripPasscodesOnPaste',
    label: 'Strip chest & door passcodes on build',
    description: 'Removes PINs and passcode locks so all chests and doors open immediately.',
  },
  {
    key: 'skipUnknownStructures',
    label: 'Skip unrecognized / modded structures',
    description: 'Filters out structure IDs absent from the vanilla Palworld building catalog.',
  },
];

export function buildOptionsFromCopyOptions(
  bp: BaseBlueprint | null | undefined,
  prev?: BlueprintBuildOptions,
): BlueprintBuildOptions {
  const c = bp?.copyOptions;
  if (!c) {
    return {
      ...DEFAULT_BLUEPRINT_BUILD_OPTIONS,
      replaceExistingStructures: prev?.replaceExistingStructures ?? false,
      stripPasscodesOnPaste: prev?.stripPasscodesOnPaste ?? true,
      skipUnknownStructures: prev?.skipUnknownStructures ?? true,
    };
  }
  return {
    structuresLayout: c.structuresLayout,
    productionConfig: c.productionConfig,
    productionProgress: c.productionProgress,
    structureCondition: c.structureCondition,
    containerContents: c.containerContents,
    guildChestContents: c.guildChestContents,
    workerPals: c.workerPals,
    palboxPals: c.palboxPals,
    viewingCagePals: c.viewingCagePals,
    dimensionPals: c.dimensionPals,
    guildLabResearch: c.guildLabResearch,
    signTextAndPower: c.signTextAndPower,
    accessConfig: c.accessConfig,
    replaceExistingStructures: prev?.replaceExistingStructures ?? false,
    stripPasscodesOnPaste: prev?.stripPasscodesOnPaste ?? true,
    skipUnknownStructures: prev?.skipUnknownStructures ?? true,
  };
}

export function generateGuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function classifyStructureRadius(id: string, category: BlueprintItemCategory): number {
  const lower = id.toLowerCase();
  if (lower.includes('breeding') || lower.includes('ranch') || lower.includes('farm') || lower.includes('quarry') || lower.includes('pit')) {
    return 320;
  }
  if (lower.includes('assembly') || lower.includes('factory') || lower.includes('line')) {
    return 240;
  }
  if (category === 'storage') return 95;
  if (category === 'workstation') return 150;
  if (lower.includes('wall') || lower.includes('fence') || lower.includes('gate')) return 120;
  if (lower.includes('foundation') || lower.includes('floor')) return 180;
  return 135;
}

export function rotateLocalOffset(
  lx: number,
  ly: number,
  yawDeg: number,
): { rx: number; ry: number } {
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    rx: lx * c - ly * s,
    ry: lx * s + ly * c,
  };
}

/** Convert world coordinates into local offsets relative to the origin Palbox. */
export function worldToLocalOffset(
  worldPos: { x: number; y: number; z: number },
  palboxPos: { x: number; y: number; z: number },
): { localX: number; localY: number; localZ: number } {
  return {
    localX: worldPos.x - palboxPos.x,
    localY: worldPos.y - palboxPos.y,
    localZ: worldPos.z - palboxPos.z,
  };
}

/** Convert local blueprint offsets into target world coordinates with yaw rotation. */
export function localToWorldOffset(
  localPos: { x: number; y: number; z: number },
  targetPalboxPos: { x: number; y: number; z: number },
  targetYawDeg: number,
): { worldX: number; worldY: number; worldZ: number } {
  const { rx, ry } = rotateLocalOffset(localPos.x, localPos.y, targetYawDeg);
  return {
    worldX: targetPalboxPos.x + rx,
    worldY: targetPalboxPos.y + ry,
    worldZ: targetPalboxPos.z + localPos.z,
  };
}

const PROPERTY_GROUPS = {
  productionConfig: ['recipe', 'product_id', 'work_assign', 'assigned_pal', 'filter', 'item_filter'],
  productionProgress: ['progress', 'work_amount', 'current_work', 'remaining_time', 'timer', 'craft_time'],
  structureCondition: ['hp', 'current_hp', 'max_hp', 'damage', 'deterioration'],
  signTextAndPower: ['sign_text', 'custom_text', 'sign', 'text_data', 'power', 'energy', 'fuel', 'electric'],
  accessConfig: ['lock', 'is_locked', 'private_lock', 'permission', 'access'],
  passcodes: ['password', 'passcode', 'pin_code', 'lock_password'],
};

function filterStructureProperties(
  props: Record<string, unknown> | undefined,
  opts: {
    productionConfig: boolean;
    productionProgress: boolean;
    structureCondition: boolean;
    signTextAndPower: boolean;
    accessConfig: boolean;
    stripPasscodes: boolean;
  },
): Record<string, unknown> {
  if (!props) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    const lk = k.toLowerCase();
    if (opts.stripPasscodes && PROPERTY_GROUPS.passcodes.some((pat) => lk.includes(pat))) continue;
    if (!opts.productionConfig && PROPERTY_GROUPS.productionConfig.some((pat) => lk.includes(pat))) continue;
    if (!opts.productionProgress && PROPERTY_GROUPS.productionProgress.some((pat) => lk.includes(pat))) continue;
    if (!opts.structureCondition && PROPERTY_GROUPS.structureCondition.some((pat) => lk.includes(pat))) continue;
    if (!opts.signTextAndPower && PROPERTY_GROUPS.signTextAndPower.some((pat) => lk.includes(pat))) continue;
    if (!opts.accessConfig && (PROPERTY_GROUPS.accessConfig.some((pat) => lk.includes(pat)) || PROPERTY_GROUPS.passcodes.some((pat) => lk.includes(pat)))) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * Filter an exported/copied BaseBlueprint according to user Copy Options.
 */
export function filterBlueprintForCopy(
  bp: BaseBlueprint,
  opts: BlueprintCopyOptions,
  preset?: BlueprintPreset,
): BaseBlueprint {
  const stripPasscodes = !(preset === 'full' && opts.accessConfig);
  const propFilter = {
    productionConfig: opts.productionConfig,
    productionProgress: opts.productionProgress,
    structureCondition: opts.structureCondition,
    signTextAndPower: opts.signTextAndPower,
    accessConfig: opts.accessConfig,
    stripPasscodes,
  };

  const structures = opts.structuresLayout
    ? bp.structures.map((s) => ({
        ...s,
        properties: filterStructureProperties(s.properties, propFilter),
      }))
    : [];

  const workstations = opts.structuresLayout
    ? bp.workstations.map((w) => ({
        ...w,
        assignedPalTemplateId: opts.productionConfig ? w.assignedPalTemplateId : undefined,
        properties: w.properties ? filterStructureProperties(w.properties, propFilter) : undefined,
      }))
    : [];

  const rawStorage = bp.storageGroups ?? [];
  const storageGroups = opts.structuresLayout
    ? rawStorage.map((st) => ({
        ...st,
        items: opts.containerContents && st.items ? st.items.map((it) => ({ ...it })) : undefined,
        properties: st.properties ? filterStructureProperties(st.properties, propFilter) : undefined,
      }))
    : opts.containerContents
      ? rawStorage
          .filter((st) => (st.items?.length ?? 0) > 0)
          .map((st) => ({
            ...st,
            items: st.items?.map((it) => ({ ...it })),
          }))
      : [];

  const hasChestItems =
    opts.containerContents && storageGroups.some((st) => (st.items?.length ?? 0) > 0);

  return {
    ...bp,
    sourceBaseName: opts.baseIdentity ? bp.sourceBaseName : undefined,
    baseIdentityMeta: opts.baseIdentity ? bp.baseIdentityMeta : undefined,
    structures,
    workstations,
    storageGroups,
    guildChestItems: opts.guildChestContents && bp.guildChestItems
      ? bp.guildChestItems.map((it) => ({ ...it }))
      : undefined,
    workerPals: opts.workerPals && bp.workerPals
      ? bp.workerPals.map((p) => ({ ...p }))
      : undefined,
    palboxPals: opts.palboxPals && bp.palboxPals
      ? bp.palboxPals.map((p) => ({ ...p }))
      : undefined,
    viewingCagePals: opts.viewingCagePals && bp.viewingCagePals
      ? bp.viewingCagePals.map((p) => ({ ...p }))
      : undefined,
    dimensionPals: opts.dimensionPals && bp.dimensionPals
      ? bp.dimensionPals.map((p) => ({ ...p }))
      : undefined,
    housedPals: opts.palboxPals && bp.housedPals
      ? bp.housedPals.map((p) => ({ ...p }))
      : undefined,
    guildLabResearch: opts.guildLabResearch && bp.guildLabResearch
      ? bp.guildLabResearch.map((r) => ({ ...r }))
      : undefined,
    exportPreset: preset ?? bp.exportPreset,
    copyOptions: { ...opts },
    ownershipStripped: true,
    includesChestItems: hasChestItems,
  };
}

/**
 * Filter a loaded BaseBlueprint right before pasting/building according to Build Options.
 */
export function filterBlueprintForBuild(
  bp: BaseBlueprint,
  opts: BlueprintBuildOptions,
): { blueprint: BaseBlueprint; skippedUnknownCount: number } {
  let skippedUnknownCount = 0;

  const propFilter = {
    productionConfig: opts.productionConfig,
    productionProgress: opts.productionProgress,
    structureCondition: opts.structureCondition,
    signTextAndPower: opts.signTextAndPower,
    accessConfig: opts.accessConfig,
    stripPasscodes: opts.stripPasscodesOnPaste,
  };

  const keepById = (id: string | undefined): boolean => {
    if (!opts.skipUnknownStructures) return true;
    const known = isKnownBuildingId(id);
    if (!known) skippedUnknownCount += 1;
    return known;
  };

  const structures = opts.structuresLayout
    ? bp.structures
        .filter((s) => keepById(s.structureId || s.objectType))
        .map((s) => ({
          ...s,
          properties: filterStructureProperties(s.properties, propFilter),
        }))
    : [];

  const workstations = opts.structuresLayout
    ? bp.workstations
        .filter((w) => keepById(w.workstationId))
        .map((w) => ({
          ...w,
          assignedPalTemplateId: opts.productionConfig ? w.assignedPalTemplateId : undefined,
          properties: w.properties ? filterStructureProperties(w.properties, propFilter) : undefined,
        }))
    : [];

  const rawStorage = bp.storageGroups ?? [];
  const storageGroups = opts.structuresLayout
    ? rawStorage
        .filter((st) => keepById(st.containerKey))
        .map((st) => ({
          ...st,
          items: opts.containerContents && st.items ? st.items.map((it) => ({ ...it })) : undefined,
          properties: st.properties ? filterStructureProperties(st.properties, propFilter) : undefined,
        }))
    : [];

  const hasChestItems =
    opts.containerContents && storageGroups.some((st) => (st.items?.length ?? 0) > 0);

  return {
    blueprint: {
      ...bp,
      structures,
      workstations,
      storageGroups,
      guildChestItems: opts.guildChestContents && bp.guildChestItems
        ? bp.guildChestItems.map((it) => ({ ...it }))
        : undefined,
      workerPals: opts.workerPals && bp.workerPals
        ? bp.workerPals.map((p) => ({ ...p }))
        : undefined,
      palboxPals: opts.palboxPals && bp.palboxPals
        ? bp.palboxPals.map((p) => ({ ...p }))
        : undefined,
      viewingCagePals: opts.viewingCagePals && bp.viewingCagePals
        ? bp.viewingCagePals.map((p) => ({ ...p }))
        : undefined,
      dimensionPals: opts.dimensionPals && bp.dimensionPals
        ? bp.dimensionPals.map((p) => ({ ...p }))
        : undefined,
      housedPals: opts.palboxPals && bp.housedPals
        ? bp.housedPals.map((p) => ({ ...p }))
        : undefined,
      guildLabResearch: opts.guildLabResearch && bp.guildLabResearch
        ? bp.guildLabResearch.map((r) => ({ ...r }))
        : undefined,
      includesChestItems: hasChestItems,
      ownershipStripped: true,
    },
    skippedUnknownCount,
  };
}

/** Palworld standard square foundation / roof / wall modular span (cm = 4 m). */
export const PALWORLD_TILE_SIZE_CM = 400;

/** Palworld standard vertical floor-to-floor spacing (cm). */
export const PALWORLD_FLOOR_HEIGHT_CM = 318.5;

/** Spatial hash bucket cell size (cm) — covers max typical structure diameter (~800cm). */
const SPATIAL_BUCKET_SIZE_CM = 820;

export type BuildingCollisionRole =
  | 'foundation'
  | 'roof'
  | 'roof_sloped'
  | 'wall'
  | 'pillar'
  | 'stair'
  | 'triangle'
  | 'prop';

export interface FootprintObb3D {
  x: number;
  y: number;
  z: number;
  /** Width along local X axis (cm) */
  sx: number;
  /** Depth along local Y axis (cm) */
  sy: number;
  /** Total height along Z axis (cm) */
  sz: number;
  /** Vertical offset from placement origin to box center (cm) */
  oz: number;
  /** Yaw rotation in degrees */
  yawDeg: number;
  /** Optional architectural role for smart structural snapping collision filtering */
  role?: BuildingCollisionRole;
}

export function getBuildingCollisionRole(
  buildingId: string | undefined | null,
  category: BlueprintItemCategory,
): BuildingCollisionRole {
  const l = (buildingId || '').toLowerCase();
  if (l.includes('stair') || l.includes('ramp') || l.includes('ladder')) return 'stair';
  if (l.includes('pillar') || l.includes('column')) return 'pillar';
  if (l.includes('triangle') && (l.includes('foundation') || l.includes('floor') || l.includes('roof') || l.includes('wall'))) {
    return 'triangle';
  }
  if ((l.includes('slanted') || l.includes('sloped') || l.includes('pyramid')) && l.includes('roof')) {
    return 'roof_sloped';
  }
  if (l.includes('roof') || l.includes('ceiling') || l.includes('canopy') || l.includes('awning')) {
    return 'roof';
  }
  if (l.includes('foundation') || l.includes('floor') || l.includes('platform') || l.includes('tile')) {
    return 'foundation';
  }
  if (
    l.includes('fence') ||
    l.includes('barricade') ||
    l.includes('wall') ||
    l.includes('gate') ||
    l.includes('door') ||
    l.includes('window') ||
    l.includes('partition')
  ) {
    return 'wall';
  }
  void category;
  return 'prop';
}

/**
 * Derive realistic Palworld 3D bounding dimensions in Unreal cm for accurate
 * rotated OBB collision checks and 3D/2D rendering.
 * Foundations and flat roofs place their walkable top deck flush at z = 0;
 * every floor-resting object uses oz = +sz/2 so it sits ON the deck instead of
 * sinking underground and falsely colliding with tiles underneath it.
 */
export function getBuildingFootprintCm(
  buildingId: string | undefined | null,
  category: BlueprintItemCategory,
  scale?: { x: number; y: number; z: number },
  explicitRadiusCm?: number,
): { sx: number; sy: number; sz: number; oz: number } {
  const l = (buildingId || '').toLowerCase();
  const scX = scale?.x && Number.isFinite(scale.x) && scale.x > 0 ? scale.x : 1;
  const scY = scale?.y && Number.isFinite(scale.y) && scale.y > 0 ? scale.y : 1;
  const scZ = scale?.z && Number.isFinite(scale.z) && scale.z > 0 ? scale.z : 1;

  let sx = 180;
  let sy = 180;
  let sz = 160;
  let oz = 80;

  if (l.includes('palbox') || l.includes('pal_box')) {
    sx = 220; sy = 220; sz = 250; oz = 125;
  } else if (l.includes('stair') || l.includes('ramp') || l.includes('ladder')) {
    sx = PALWORLD_TILE_SIZE_CM - 16; sy = PALWORLD_TILE_SIZE_CM - 16; sz = 300; oz = 150;
  } else if (l.includes('roof') || l.includes('ceiling') || l.includes('canopy') || l.includes('awning')) {
    const sloped = l.includes('slanted') || l.includes('sloped') || l.includes('pyramid');
    sx = PALWORLD_TILE_SIZE_CM;
    sy = PALWORLD_TILE_SIZE_CM;
    if (sloped) {
      sz = PALWORLD_FLOOR_HEIGHT_CM;
      oz = PALWORLD_FLOOR_HEIGHT_CM * 0.5;
    } else {
      // Top deck flush at z = 0 so objects placed at the roof's Z rest cleanly on top
      sz = 22;
      oz = -11;
    }
  } else if (l.includes('foundation') || l.includes('floor') || l.includes('platform') || l.includes('tile')) {
    sx = PALWORLD_TILE_SIZE_CM;
    sy = PALWORLD_TILE_SIZE_CM;
    sz = 190;
    oz = -95;
  } else if (l.includes('pillar') || l.includes('column')) {
    sx = 44; sy = 44; sz = PALWORLD_FLOOR_HEIGHT_CM; oz = PALWORLD_FLOOR_HEIGHT_CM * 0.5;
  } else if (l.includes('fence') || l.includes('barricade')) {
    sx = PALWORLD_TILE_SIZE_CM; sy = 28; sz = 140; oz = 70;
  } else if (
    l.includes('wall') ||
    l.includes('gate') ||
    l.includes('door') ||
    l.includes('window') ||
    l.includes('partition')
  ) {
    sx = PALWORLD_TILE_SIZE_CM; sy = 32; sz = PALWORLD_FLOOR_HEIGHT_CM; oz = PALWORLD_FLOOR_HEIGHT_CM * 0.5;
  } else if (l.includes('defensewait') || l.includes('sandbag')) {
    sx = 140; sy = 140; sz = 140; oz = 70;
  } else if (l.includes('shelf')) {
    sx = 165; sy = 60; sz = 215; oz = 107.5;
  } else if (l.includes('displaycharacter') || l.includes('weapondisplay') || l.includes('hatchingpalegg') || l.includes('incubator')) {
    sx = 135; sy = 135; sz = 205; oz = 102.5;
  } else if (category === 'storage' || l.includes('chest') || l.includes('box_wood') || l.includes('box01_') || l.includes('box02_') || l.includes('locker') || l.includes('toolbox')) {
    if (l.includes('refrigerator') || l.includes('coolerbox') || l.includes('electriccooler')) {
      sx = 120; sy = 100; sz = 220; oz = 110;
    } else if (l.includes('guildchest')) {
      sx = 170; sy = 120; sz = 135; oz = 67.5;
    } else if (l.includes('box01_iron') || l.includes('box02_iron') || l.includes('toolbox') || l.includes('locker')) {
      sx = 125; sy = 115; sz = 160; oz = 80;
    } else {
      sx = 115; sy = 115; sz = 110; oz = 55;
    }
  } else if (l.includes('expedition')) {
    sx = 340; sy = 340; sz = 270; oz = 135;
  } else if (l.includes('lab') || l.includes('monitor')) {
    sx = 230; sy = 180; sz = 210; oz = 105;
  } else if (l.includes('farm') || l.includes('plantation') || l.includes('berry') || l.includes('wheat') || l.includes('wheet') || l.includes('tomato') || l.includes('lettuce') || l.includes('ranch') || l.includes('breed') || l.includes('pasture')) {
    sx = 360; sy = 360; sz = 72; oz = 36;
  } else if (l.includes('pit') || l.includes('quarry') || l.includes('logging') || l.includes('deforest')) {
    sx = 440; sy = 400; sz = 240; oz = 120;
  } else if (l.includes('electricgenerator') || l.includes('generator')) {
    sx = 180; sy = 180; sz = 260; oz = 130;
  } else if (l.includes('spa') || l.includes('hotspring')) {
    sx = 340; sy = 340; sz = 140; oz = 70;
  } else if (l.includes('statue')) {
    sx = 180; sy = 180; sz = 280; oz = 140;
  } else if (l.includes('medicalpalbed_05') || l.includes('palpod') || l.includes('medicalpalbed_04') || l.includes('ancient_medicalpalbed')) {
    sx = 175; sy = 250; sz = 195; oz = 97.5;
  } else if (l.includes('medicalpalbed') || l.includes('palbed')) {
    sx = 170; sy = 170; sz = 55; oz = 27.5;
  } else if (l.includes('bed')) {
    sx = 150; sy = 230; sz = 95; oz = 47.5;
  } else if (l.includes('table') || l.includes('desk')) {
    sx = 150; sy = 150; sz = 95; oz = 47.5;
  } else if (l.includes('campfire') || l.includes('firestand')) {
    sx = 110; sy = 110; sz = 65; oz = 32.5;
  } else if (l.includes('blastfurnace4') || l.includes('ancientblastfurnace')) {
    sx = 245; sy = 245; sz = 315; oz = 157.5;
  } else if (l.includes('blastfurnace') || l.includes('furnace')) {
    sx = 220; sy = 200; sz = 240; oz = 120;
  } else if (l.includes('cookingstove') || l.includes('kitchen')) {
    sx = 190; sy = 130; sz = 130; oz = 65;
  } else if (l.includes('lamp') || l.includes('lantern') || l.includes('torch') || l.includes('light')) {
    sx = 60; sy = 60; sz = 220; oz = 110;
  } else if (l.includes('assembly') || l.includes('conveyor') || l.includes('factory_')) {
    sx = 380; sy = 180; sz = 200; oz = 100;
  } else if (category === 'workstation' || l.includes('workbench') || l.includes('crusher') || l.includes('mill')) {
    const base = explicitRadiusCm ? Math.max(120, Math.min(360, explicitRadiusCm * 1.35)) : 200;
    sx = base; sy = base * 0.72; sz = 180; oz = 90;
  } else if (explicitRadiusCm && explicitRadiusCm > 0) {
    const base = Math.max(70, Math.min(360, explicitRadiusCm * 1.35));
    sx = base; sy = base; sz = 160; oz = 80;
  }

  return {
    sx: sx * scX,
    sy: sy * scY,
    sz: sz * scZ,
    oz: oz * scZ,
  };
}

/**
 * Exact 2D Separating Axis Theorem (SAT) on yaw-rotated XY rectangles + Z-range overlap.
 * Applies a small `toleranceCm` shrink so flush snapped foundations, walls sitting on
 * edges, and stacked floors never trigger false-positive collisions.
 */
function shouldIgnoreStructuralPair(a: FootprintObb3D, b: FootprintObb3D): boolean {
  const ra = a.role;
  const rb = b.role;
  if (!ra || !rb) return false;

  const pairIs = (x: BuildingCollisionRole, y: BuildingCollisionRole) =>
    (ra === x && rb === y) || (ra === y && rb === x);
  const isDeck = (r: BuildingCollisionRole) => r === 'foundation' || r === 'roof';

  // Walls/pillars snap cleanly to deck edges & corners
  if ((ra === 'wall' || ra === 'pillar') && (isDeck(rb) || rb === 'triangle' || rb === 'roof_sloped')) return true;
  if ((rb === 'wall' || rb === 'pillar') && (isDeck(ra) || ra === 'triangle' || ra === 'roof_sloped')) return true;
  // Pillars sit cleanly inside wall seams and corner joints
  if (pairIs('pillar', 'wall') || pairIs('pillar', 'pillar') || pairIs('pillar', 'stair')) return true;
  // Stairs connect decks and flank walls
  if (ra === 'stair' && (isDeck(rb) || rb === 'wall' || rb === 'triangle' || rb === 'roof_sloped')) return true;
  if (rb === 'stair' && (isDeck(ra) || ra === 'wall' || ra === 'triangle' || ra === 'roof_sloped')) return true;
  // Triangular & slanted roof meshes occupy half/diagonal volume of their OBB
  if (ra === 'triangle' || rb === 'triangle') return true;
  if ((ra === 'roof_sloped' && rb !== 'roof_sloped') || (rb === 'roof_sloped' && ra !== 'roof_sloped')) return true;

  // Floor-resting props sitting on top of a foundation/roof deck (allow UE mesh pivot tolerance)
  if ((ra === 'prop' && isDeck(rb)) || (rb === 'prop' && isDeck(ra))) {
    const prop = ra === 'prop' ? a : b;
    const deck = isDeck(ra) ? a : b;
    const propBottom = prop.z + prop.oz - prop.sz * 0.5;
    const deckTop = deck.z + deck.oz + deck.sz * 0.5;
    if (propBottom >= deckTop - 32) return true;
  }

  // Perpendicular walls meeting ONLY at a shared corner endpoint
  if (ra === 'wall' && rb === 'wall') {
    const rawDiff = Math.abs(a.yawDeg - b.yawDeg) % 180;
    const normDiff = rawDiff > 90 ? 180 - rawDiff : rawDiff;
    if (normDiff >= 70 && normDiff <= 110) {
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const minCornerDist = Math.max(a.sx, b.sx) * 0.42;
      if (dist >= minCornerDist) return true;
    }
  }

  return false;
}

export function checkObbCollision3D(
  a: FootprintObb3D,
  b: FootprintObb3D,
  toleranceCm = 14,
): boolean {
  if (shouldIgnoreStructuralPair(a, b)) return false;

  // 1. Vertical Z-interval check (shrunk by tolerance so flush floors/ceilings don't collide)
  const aZMin = a.z + a.oz - a.sz / 2;
  const aZMax = a.z + a.oz + a.sz / 2;
  const bZMin = b.z + b.oz - b.sz / 2;
  const bZMax = b.z + b.oz + b.sz / 2;
  const zOverlap = Math.min(aZMax, bZMax) - Math.max(aZMin, bZMin);
  if (zOverlap <= toleranceCm) return false;

  // 2. Quick XY bounding-circle reject
  const radA = Math.hypot(a.sx, a.sy) * 0.5;
  const radB = Math.hypot(b.sx, b.sy) * 0.5;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx * dx + dy * dy >= (radA + radB) * (radA + radB)) return false;

  // 3. Exact 2D SAT on 4 rectangle face normals
  const halfAx = Math.max(4, a.sx * 0.5 - toleranceCm * 0.5);
  const halfAy = Math.max(4, a.sy * 0.5 - toleranceCm * 0.5);
  const halfBx = Math.max(4, b.sx * 0.5 - toleranceCm * 0.5);
  const halfBy = Math.max(4, b.sy * 0.5 - toleranceCm * 0.5);

  const deg = Math.PI / 180;
  const cosA = Math.cos(a.yawDeg * deg);
  const sinA = Math.sin(a.yawDeg * deg);
  const cosB = Math.cos(b.yawDeg * deg);
  const sinB = Math.sin(b.yawDeg * deg);

  const aX0 = cosA, aX1 = sinA;
  const aY0 = -sinA, aY1 = cosA;
  const bX0 = cosB, bX1 = sinB;
  const bY0 = -sinB, bY1 = cosB;

  const axes: Array<[number, number]> = [
    [aX0, aX1],
    [aY0, aY1],
    [bX0, bX1],
    [bY0, bY1],
  ];

  for (const [ux, uy] of axes) {
    const dist = Math.abs(dx * ux + dy * uy);
    const projA = halfAx * Math.abs(aX0 * ux + aX1 * uy) + halfAy * Math.abs(aY0 * ux + aY1 * uy);
    const projB = halfBx * Math.abs(bX0 * ux + bX1 * uy) + halfBy * Math.abs(bY0 * ux + bY1 * uy);
    if (dist >= projA + projB) return false;
  }

  return true;
}

/**
 * Flatten a BaseBlueprint into positioned preview items with rotation, nudge,
 * and O(n) average spatial-bucket rotated 3D OBB collision checks.
 */
export function transformAndCheckBlueprint(
  blueprint: BaseBlueprint,
  options: {
    yawDeg: number;
    nudgeX: number;
    nudgeY: number;
    nudgeZ: number;
    targetOrigin?: { x: number; y: number; z: number };
    baseRadiusCm?: number;
  },
): { items: TransformedBlueprintItem[]; summary: BlueprintCollisionSummary } {
  const {
    yawDeg,
    nudgeX,
    nudgeY,
    nudgeZ,
    targetOrigin = { x: 0, y: 0, z: 0 },
    baseRadiusCm = DEFAULT_BASE_RADIUS_CM,
  } = options;

  const items: TransformedBlueprintItem[] = [];

  const pushItem = (
    id: string,
    label: string,
    category: BlueprintItemCategory,
    lx: number,
    ly: number,
    lz: number,
    itemYaw: number,
    extra: {
      buildingId?: string;
      pitchRotation?: number;
      rollRotation?: number;
      scale?: { x: number; y: number; z: number };
      explicitRadius?: number;
      storageIndex?: number;
      inclusionSource?: 'belong_to_base' | 'proximity_fallback';
    } = {},
  ) => {
    const { rx, ry } = rotateLocalOffset(lx, ly, yawDeg);
    const finalLocalX = rx + nudgeX;
    const finalLocalY = ry + nudgeY;
    const finalLocalZ = lz + nudgeZ;
    items.push({
      id,
      label,
      buildingId: extra.buildingId,
      category,
      localX: Math.round(finalLocalX),
      localY: Math.round(finalLocalY),
      localZ: Math.round(finalLocalZ),
      worldX: Math.round(targetOrigin.x + finalLocalX),
      worldY: Math.round(targetOrigin.y + finalLocalY),
      worldZ: Math.round(targetOrigin.z + finalLocalZ),
      yawRotation: ((itemYaw + yawDeg) % 360 + 360) % 360,
      pitchRotation: extra.pitchRotation,
      rollRotation: extra.rollRotation,
      scale: extra.scale,
      radiusCm: extra.explicitRadius ?? classifyStructureRadius(extra.buildingId || label, category),
      storageIndex: extra.storageIndex,
      inclusionSource: extra.inclusionSource,
    });
  };

  blueprint.structures.forEach((s, idx) => {
    const cat: BlueprintItemCategory = s.category ?? 'structure';
    const bid = s.structureId || s.objectType || 'Structure';
    pushItem(`s-${idx}`, bid, cat, s.localX, s.localY, s.localZ, s.yawRotation, {
      buildingId: bid,
      pitchRotation: s.pitchRotation,
      rollRotation: s.rollRotation,
      scale: s.scale,
      explicitRadius: s.radiusCm,
      inclusionSource: s.inclusionSource,
    });
  });

  blueprint.workstations.forEach((w, idx) => {
    const bid = w.workstationId || 'Workstation';
    pushItem(`w-${idx}`, bid, 'workstation', w.localX, w.localY, w.localZ, w.yawRotation, {
      buildingId: bid,
      pitchRotation: w.pitchRotation,
      rollRotation: w.rollRotation,
      scale: w.scale,
      inclusionSource: w.inclusionSource,
    });
  });

  (blueprint.storageGroups ?? []).forEach((st, idx) => {
    pushItem(
      `st-${idx}`,
      st.label || st.containerKey || 'Storage',
      'storage',
      st.localX,
      st.localY,
      st.localZ,
      st.yawRotation,
      {
        buildingId: st.containerKey || st.label,
        pitchRotation: st.pitchRotation,
        rollRotation: st.rollRotation,
        scale: st.scale,
        storageIndex: idx,
        inclusionSource: st.inclusionSource,
      },
    );
  });

  // Precompute rotated 3D OBBs for all items (with architectural roles for accurate structural snapping)
  const obbs: FootprintObb3D[] = items.map((it) => {
    const idForRole = it.buildingId || it.label;
    const fp = getBuildingFootprintCm(idForRole, it.category, it.scale, it.radiusCm);
    return {
      x: it.localX,
      y: it.localY,
      z: it.localZ,
      sx: fp.sx,
      sy: fp.sy,
      sz: fp.sz,
      oz: fp.oz,
      yawDeg: it.yawRotation,
      role: getBuildingCollisionRole(idForRole, it.category),
    };
  });

  // Spatial bucket index: (bucketX, bucketY) -> list of item indices
  const buckets = new Map<string, number[]>();
  const bucketKey = (bx: number, by: number) => `${bx}:${by}`;
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    const bx = Math.floor(a.localX / SPATIAL_BUCKET_SIZE_CM);
    const by = Math.floor(a.localY / SPATIAL_BUCKET_SIZE_CM);
    const k = bucketKey(bx, by);
    const list = buckets.get(k);
    if (list) list.push(i);
    else buckets.set(k, [i]);
  }

  let outOfBoundsCount = 0;
  let overlapCount = 0;
  let heightWarningCount = 0;

  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    const obbA = obbs[i];
    const distFromCenter = Math.hypot(a.localX, a.localY);
    const outOfBounds = distFromCenter > baseRadiusCm;
    const heightWarning: 'sunken' | 'elevated' | undefined =
      a.localZ < -450 ? 'sunken' : a.localZ > 1200 ? 'elevated' : undefined;
    const overlappingWith: string[] = [];

    const bx = Math.floor(a.localX / SPATIAL_BUCKET_SIZE_CM);
    const by = Math.floor(a.localY / SPATIAL_BUCKET_SIZE_CM);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const neighbors = buckets.get(bucketKey(bx + dx, by + dy));
        if (!neighbors) continue;
        for (const j of neighbors) {
          if (i === j) continue;
          const b = items[j];
          if (checkObbCollision3D(obbA, obbs[j], 14)) {
            overlappingWith.push(b.label);
          }
        }
      }
    }

    if (outOfBounds) outOfBoundsCount += 1;
    if (overlappingWith.length > 0) overlapCount += 1;
    if (heightWarning) heightWarningCount += 1;

    if (outOfBounds || overlappingWith.length > 0 || heightWarning) {
      a.collision = {
        outOfBounds: outOfBounds || undefined,
        overlappingWith: overlappingWith.length > 0 ? overlappingWith : undefined,
        heightWarning,
      };
    }
  }

  return {
    items,
    summary: {
      totalItems: items.length,
      outOfBoundsCount,
      overlapCount,
      heightWarningCount,
      hasAnyWarning: outOfBoundsCount > 0 || overlapCount > 0 || heightWarningCount > 0,
    },
  };
}

function sanitizeStorageItems(raw: unknown): BlueprintStorageItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: BlueprintStorageItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const itemId = String(r.itemId || '').trim();
    const qty = typeof r.quantity === 'number' && Number.isFinite(r.quantity) ? Math.floor(r.quantity) : 0;
    if (!itemId || qty <= 0) continue;
    out.push({
      slotIndex: typeof r.slotIndex === 'number' && Number.isFinite(r.slotIndex) ? Math.max(0, Math.floor(r.slotIndex)) : out.length,
      itemId,
      quantity: qty,
      durability: typeof r.durability === 'number' && Number.isFinite(r.durability) ? r.durability : undefined,
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizePalRecords(raw: unknown): BlueprintPalRecord[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: BlueprintPalRecord[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const entityId = String(r.entityId || '').trim();
    if (!entityId) continue;
    const genderRaw = String(r.gender || 'Unknown');
    const gender = genderRaw === 'Male' || genderRaw === 'Female' ? genderRaw : 'Unknown';
    const ivsRaw = r.ivs && typeof r.ivs === 'object' ? (r.ivs as Record<string, unknown>) : undefined;
    const soulsRaw = r.souls && typeof r.souls === 'object' ? (r.souls as Record<string, unknown>) : undefined;
    out.push({
      entityId,
      nickname: r.nickname ? String(r.nickname).slice(0, 60) : undefined,
      level: typeof r.level === 'number' && Number.isFinite(r.level) ? Math.max(1, Math.floor(r.level)) : 1,
      xp: typeof r.xp === 'number' && Number.isFinite(r.xp) ? r.xp : undefined,
      rank: typeof r.rank === 'number' && Number.isFinite(r.rank) ? r.rank : undefined,
      gender,
      isAlpha: Boolean(r.isAlpha),
      isLucky: Boolean(r.isLucky),
      friendship: typeof r.friendship === 'number' && Number.isFinite(r.friendship) ? r.friendship : undefined,
      slotIndex: typeof r.slotIndex === 'number' && Number.isFinite(r.slotIndex) ? Math.max(0, Math.floor(r.slotIndex)) : undefined,
      ivs: ivsRaw
        ? {
            hp: Number(ivsRaw.hp) || 0,
            attack: Number(ivsRaw.attack) || 0,
            defense: Number(ivsRaw.defense) || 0,
          }
        : undefined,
      souls: soulsRaw
        ? {
            hp: Number(soulsRaw.hp) || 0,
            attack: Number(soulsRaw.attack) || 0,
            defense: Number(soulsRaw.defense) || 0,
            workSpeed: Number(soulsRaw.workSpeed) || 0,
          }
        : undefined,
      activeSkills: Array.isArray(r.activeSkills) ? r.activeSkills.map(String) : undefined,
      learnedSkills: Array.isArray(r.learnedSkills) ? r.learnedSkills.map(String) : undefined,
      passives: Array.isArray(r.passives) ? r.passives.map(String) : undefined,
      workOverrides:
        r.workOverrides && typeof r.workOverrides === 'object'
          ? Object.fromEntries(
              Object.entries(r.workOverrides as Record<string, unknown>).map(([k, v]) => [k, Number(v) || 0]),
            )
          : undefined,
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Strip any accidental ownership metadata and validate an imported Blueprint JSON object.
 */
export function parseAndSanitizeBlueprint(raw: unknown): { ok: true; blueprint: BaseBlueprint } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Blueprint JSON must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const structures = Array.isArray(obj.structures) ? obj.structures : [];
  const workstations = Array.isArray(obj.workstations) ? obj.workstations : [];
  const storageGroups = Array.isArray(obj.storageGroups) ? obj.storageGroups : [];
  const guildChestItems = sanitizeStorageItems(obj.guildChestItems);
  const workerPals = sanitizePalRecords(obj.workerPals);
  const palboxPals = sanitizePalRecords(obj.palboxPals);
  const viewingCagePals = sanitizePalRecords(obj.viewingCagePals);
  const dimensionPals = sanitizePalRecords(obj.dimensionPals);
  const housedPals = sanitizePalRecords(obj.housedPals);
  const guildLabResearch = Array.isArray(obj.guildLabResearch)
    ? obj.guildLabResearch
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e) => ({
          researchId: String(e.researchId || ''),
          workAmount: Number(e.workAmount) || 0,
        }))
        .filter((e) => e.researchId.length > 0)
    : undefined;

  const hasAnyPayload =
    structures.length > 0 ||
    workstations.length > 0 ||
    storageGroups.length > 0 ||
    (guildChestItems?.length ?? 0) > 0 ||
    (workerPals?.length ?? 0) > 0 ||
    (palboxPals?.length ?? 0) > 0 ||
    (viewingCagePals?.length ?? 0) > 0 ||
    (dimensionPals?.length ?? 0) > 0 ||
    (guildLabResearch?.length ?? 0) > 0;

  if (!hasAnyPayload) {
    return { ok: false, error: 'Blueprint contains no structures, items, research, or Pals.' };
  }

  const STRIP_KEYS = new Set([
    'owner_player_uid',
    'build_player_uid',
    'group_id_belong_to',
    'base_camp_id_belong_to',
    'player_uid',
    'guild_id',
    'ownerUid',
    'guildId',
  ]);

  const cleanProps = (props: unknown): Record<string, unknown> => {
    if (!props || typeof props !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
      if (STRIP_KEYS.has(k)) continue;
      out[k] = v;
    }
    return out;
  };

  const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  const sanitizeScale = (raw: unknown): { x: number; y: number; z: number } | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const sc = raw as Record<string, unknown>;
    const x = num(sc.x, 1);
    const y = num(sc.y, 1);
    const z = num(sc.z, 1);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
    return {
      x: Math.max(0.05, Math.min(20, x)),
      y: Math.max(0.05, Math.min(20, y)),
      z: Math.max(0.05, Math.min(20, z)),
    };
  };
  const sanitizeSource = (raw: unknown): 'belong_to_base' | 'proximity_fallback' | undefined =>
    raw === 'proximity_fallback' || raw === 'belong_to_base' ? raw : undefined;

  const sanitizeGuid = (raw: unknown): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const s = raw.trim().toLowerCase();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : undefined;
  };
  const sanitizeHex = (raw: unknown): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const s = raw.trim().toLowerCase();
    return s.length > 0 && s.length % 2 === 0 && /^[0-9a-f]+$/.test(s) ? s : undefined;
  };

  const originRaw = (obj.originOffset || {}) as Record<string, unknown>;
  const sanitizedStorageGroups = storageGroups.map((st) => {
    const r = (st || {}) as Record<string, unknown>;
    return {
      localX: num(r.localX),
      localY: num(r.localY),
      localZ: num(r.localZ),
      yawRotation: num(r.yawRotation),
      pitchRotation: typeof r.pitchRotation === 'number' ? num(r.pitchRotation) : undefined,
      rollRotation: typeof r.rollRotation === 'number' ? num(r.rollRotation) : undefined,
      scale: sanitizeScale(r.scale),
      containerKey: String(r.containerKey || 'Storage'),
      label: String(r.label || r.containerKey || 'Storage'),
      slotCount: num(r.slotCount, 24),
      items: sanitizeStorageItems(r.items),
      inclusionSource: sanitizeSource(r.inclusionSource),
      origInstanceId: sanitizeGuid(r.origInstanceId),
      connectorHex: sanitizeHex(r.connectorHex),
      properties: r.properties ? cleanProps(r.properties) : undefined,
    };
  });

  const exportPresetRaw = obj.exportPreset;
  const exportPreset: BlueprintPreset | undefined =
    exportPresetRaw === 'blueprint' || exportPresetRaw === 'configured' || exportPresetRaw === 'full'
      ? exportPresetRaw
      : undefined;

  const rawCopyOpts =
    obj.copyOptions && typeof obj.copyOptions === 'object'
      ? (obj.copyOptions as Record<string, unknown>)
      : null;

  const copyOptions: BlueprintCopyOptions | undefined = rawCopyOpts
    ? {
        structuresLayout: Boolean(rawCopyOpts.structuresLayout ?? true),
        productionConfig: Boolean(rawCopyOpts.productionConfig),
        productionProgress: Boolean(rawCopyOpts.productionProgress),
        structureCondition: Boolean(rawCopyOpts.structureCondition),
        containerContents: Boolean(rawCopyOpts.containerContents),
        guildChestContents: Boolean(rawCopyOpts.guildChestContents),
        workerPals: Boolean(rawCopyOpts.workerPals),
        palboxPals: Boolean(rawCopyOpts.palboxPals),
        viewingCagePals: Boolean(rawCopyOpts.viewingCagePals),
        dimensionPals: Boolean(rawCopyOpts.dimensionPals),
        guildLabResearch: Boolean(rawCopyOpts.guildLabResearch),
        signTextAndPower: Boolean(rawCopyOpts.signTextAndPower),
        accessConfig: Boolean(rawCopyOpts.accessConfig),
        baseIdentity: Boolean(rawCopyOpts.baseIdentity),
      }
    : undefined;

  const blueprint: BaseBlueprint = {
    version: num(obj.version, 2),
    blueprintName: String(obj.blueprintName || 'Imported Blueprint').slice(0, 80),
    author: String(obj.author || 'Unknown').slice(0, 60),
    createdTimestamp: num(obj.createdTimestamp, Date.now()),
    sourceBaseName: obj.sourceBaseName ? String(obj.sourceBaseName).slice(0, 80) : undefined,
    originOffset: {
      x: num(originRaw.x),
      y: num(originRaw.y),
      z: num(originRaw.z),
    },
    structures: structures.map((s) => {
      const r = (s || {}) as Record<string, unknown>;
      const cat = r.category === 'workstation' || r.category === 'storage' ? r.category : 'structure';
      return {
        localX: num(r.localX),
        localY: num(r.localY),
        localZ: num(r.localZ),
        yawRotation: num(r.yawRotation),
        pitchRotation: typeof r.pitchRotation === 'number' ? num(r.pitchRotation) : undefined,
        rollRotation: typeof r.rollRotation === 'number' ? num(r.rollRotation) : undefined,
        scale: sanitizeScale(r.scale),
        structureId: String(r.structureId || r.objectType || 'Structure'),
        objectType: String(r.objectType || r.structureId || 'Structure'),
        category: cat,
        radiusCm: typeof r.radiusCm === 'number' ? r.radiusCm : undefined,
        inclusionSource: sanitizeSource(r.inclusionSource),
        origInstanceId: sanitizeGuid(r.origInstanceId),
        connectorHex: sanitizeHex(r.connectorHex),
        properties: cleanProps(r.properties),
      };
    }),
    workstations: workstations.map((w) => {
      const r = (w || {}) as Record<string, unknown>;
      return {
        localX: num(r.localX),
        localY: num(r.localY),
        localZ: num(r.localZ),
        yawRotation: num(r.yawRotation),
        pitchRotation: typeof r.pitchRotation === 'number' ? num(r.pitchRotation) : undefined,
        rollRotation: typeof r.rollRotation === 'number' ? num(r.rollRotation) : undefined,
        scale: sanitizeScale(r.scale),
        workstationId: String(r.workstationId || 'Workstation'),
        assignedPalTemplateId: r.assignedPalTemplateId ? String(r.assignedPalTemplateId) : undefined,
        slotCount: typeof r.slotCount === 'number' && Number.isFinite(r.slotCount) ? Math.max(1, Math.floor(r.slotCount)) : undefined,
        inclusionSource: sanitizeSource(r.inclusionSource),
        origInstanceId: sanitizeGuid(r.origInstanceId),
        connectorHex: sanitizeHex(r.connectorHex),
        properties: r.properties ? cleanProps(r.properties) : undefined,
      };
    }),
    storageGroups: sanitizedStorageGroups,
    guildChestItems,
    workerPals,
    palboxPals,
    viewingCagePals,
    dimensionPals,
    housedPals,
    guildLabResearch: guildLabResearch && guildLabResearch.length > 0 ? guildLabResearch : undefined,
    exportPreset,
    copyOptions,
    baseIdentityMeta:
      obj.baseIdentityMeta && typeof obj.baseIdentityMeta === 'object'
        ? (obj.baseIdentityMeta as BaseBlueprint['baseIdentityMeta'])
        : undefined,
    includesChestItems:
      Boolean(obj.includesChestItems) ||
      sanitizedStorageGroups.some((st) => (st.items?.length ?? 0) > 0),
    proximityIncludedCount:
      typeof obj.proximityIncludedCount === 'number' && Number.isFinite(obj.proximityIncludedCount)
        ? Math.max(0, Math.floor(obj.proximityIncludedCount))
        : undefined,
    baseRadiusCm:
      typeof obj.baseRadiusCm === 'number' && Number.isFinite(obj.baseRadiusCm)
        ? obj.baseRadiusCm
        : undefined,
    ownershipStripped: true,
  };

  return { ok: true, blueprint };
}

/**
 * Parse either a single BaseBlueprint JSON object or a `palforge-blueprint-library` v1 bundle.
 * Shared by both file picker and Raw JSON paste inputs.
 */
export function parseBlueprintBundleOrSingle(
  parsed: unknown,
):
  | { kind: 'single'; ok: true; blueprint: BaseBlueprint }
  | {
      kind: 'library';
      ok: true;
      entries: Array<{ name: string; sourceBaseName?: string; blueprint: BaseBlueprint }>;
    }
  | { kind: 'error'; ok: false; error: string } {
  if (
    parsed &&
    typeof parsed === 'object' &&
    (parsed as { format?: unknown }).format === 'palforge-blueprint-library' &&
    Array.isArray((parsed as { items?: unknown }).items)
  ) {
    const entries: Array<{ name: string; sourceBaseName?: string; blueprint: BaseBlueprint }> = [];
    for (const entry of (parsed as { items: unknown[] }).items) {
      if (!entry || typeof entry !== 'object') continue;
      const rawBp = (entry as { blueprint?: unknown }).blueprint ?? entry;
      const validated = parseAndSanitizeBlueprint(rawBp);
      if (!validated.ok) continue;
      const bp = validated.blueprint;
      const name =
        typeof (entry as { name?: unknown }).name === 'string' &&
        (entry as { name: string }).name.trim()
          ? (entry as { name: string }).name.trim()
          : bp.blueprintName;
      entries.push({
        name,
        sourceBaseName:
          typeof (entry as { sourceBaseName?: unknown }).sourceBaseName === 'string'
            ? (entry as { sourceBaseName: string }).sourceBaseName
            : undefined,
        blueprint: { ...bp, blueprintName: name },
      });
    }
    if (entries.length === 0) {
      return { kind: 'error', ok: false, error: 'No valid blueprints found in library JSON.' };
    }
    return { kind: 'library', ok: true, entries };
  }

  const single = parseAndSanitizeBlueprint(parsed);
  if (!single.ok) {
    return { kind: 'error', ok: false, error: single.error };
  }
  return { kind: 'single', ok: true, blueprint: single.blueprint };
}

/** Generate a clean synthetic preview blueprint for a guild base when offline/no Level.sav MapObject data is present. */
export function buildBlueprintFromGuildBase(
  baseName: string,
  origin: { x: number; y: number; z: number },
  storageContainers: Array<{
    key: string;
    label: string;
    slotCount: number;
    items?: BlueprintStorageItem[];
  }>,
): BaseBlueprint {
  const structures: BaseBlueprint['structures'] = [
    {
      localX: 0,
      localY: 0,
      localZ: 0,
      yawRotation: 0,
      structureId: 'PalBox',
      objectType: 'PalBox',
      category: 'structure',
      radiusCm: 170,
      properties: {},
    },
  ];
  const workstations: BaseBlueprint['workstations'] = [];
  const storageGroups: NonNullable<BaseBlueprint['storageGroups']> = [];

  storageContainers.forEach((sc, idx) => {
    const angle = (idx / Math.max(1, storageContainers.length)) * Math.PI * 2;
    const radius = 650 + Math.floor(idx / 8) * 320;
    const lx = Math.round(Math.cos(angle) * radius);
    const ly = Math.round(Math.sin(angle) * radius);
    storageGroups.push({
      localX: lx,
      localY: ly,
      localZ: 0,
      yawRotation: Math.round(((angle * 180) / Math.PI + 180) % 360),
      containerKey: sc.key,
      label: sc.label,
      slotCount: sc.slotCount,
      items: sc.items && sc.items.length > 0 ? sc.items.map((it) => ({ ...it })) : undefined,
    });
  });

  return {
    version: 2,
    blueprintName: `${baseName} Layout`,
    author: 'PalForge',
    createdTimestamp: Date.now(),
    sourceBaseName: baseName,
    originOffset: origin,
    structures,
    workstations,
    storageGroups,
    includesChestItems: storageGroups.some((st) => (st.items?.length ?? 0) > 0),
    ownershipStripped: true,
  };
}

/** Regenerate fresh GUIDs for all items when rebinding to a target base ID. */
export function regenerateBlueprintGuids(blueprint: BaseBlueprint, targetBaseId: string) {
  return {
    targetBaseId,
    structures: blueprint.structures.map((s) => ({ ...s, newGuid: generateGuid() })),
    workstations: blueprint.workstations.map((w) => ({ ...w, newGuid: generateGuid() })),
    storageGroups: (blueprint.storageGroups ?? []).map((st) => ({
      ...st,
      newGuid: generateGuid(),
      newContainerId: generateGuid(),
    })),
  };
}

function toBlueprintPalRecord(p: PalInstance): BlueprintPalRecord {
  return {
    entityId: p.entityId,
    nickname: p.nickname || undefined,
    level: p.level,
    xp: p.xp,
    rank: p.rank,
    gender: p.gender,
    isAlpha: p.isAlpha,
    isLucky: p.isLucky,
    friendship: p.friendship,
    slotIndex: p.slotIndex,
    ivs: { ...p.ivs },
    souls: { ...p.souls },
    activeSkills: [...p.activeSkills],
    learnedSkills: [...p.learnedSkills],
    passives: [...p.passives],
    workOverrides: { ...p.workOverrides },
  };
}

/**
 * Populate worker Pals, Palbox Pals, Viewing Cage Pals, DPS Pals, Guild Chest,
 * Guild Lab Research, and container items from the loaded WorldSaveState.
 */
export function enrichBlueprintFromWorld(
  bp: BaseBlueprint,
  world: WorldSaveState,
  baseInfo: { baseId: string; baseIndex: number; guildId: string; name: string },
): BaseBlueprint {
  const guild =
    world.guilds.find((g) => g.id === baseInfo.guildId) ??
    world.guilds.find((g) => g.bases.some((b) => (b.baseId || b.id) === baseInfo.baseId));
  const guildBase = guild?.bases.find((b) => (b.baseId || b.id) === baseInfo.baseId);

  const memberIds = new Set<string>();
  for (const m of guild?.members ?? []) {
    memberIds.add(m.playerUid.toLowerCase());
  }
  for (const pl of world.players) {
    if (guild && pl.guildId === guild.id) {
      memberIds.add(pl.id.toLowerCase());
      memberIds.add(pl.playerUid.toLowerCase());
    }
  }
  const matchesOwner = (p: PalInstance) =>
    memberIds.size === 0 || memberIds.has((p.ownerPlayerId || '').toLowerCase());

  const workerPals = world.pals
    .filter(
      (p) =>
        p.container === 'base' &&
        (p.baseIndex ?? 1) === baseInfo.baseIndex &&
        p.slotIndex < 50,
    )
    .map(toBlueprintPalRecord);

  const palboxPals = world.pals
    .filter((p) => p.container === 'palbox' && matchesOwner(p))
    .map(toBlueprintPalRecord);

  const dimensionPals = world.pals
    .filter((p) => p.container === 'dimension' && matchesOwner(p))
    .map(toBlueprintPalRecord);

  // Viewing Cage / display Pals stored in base viewing-cage containers or extended slots
  const viewingCagePals = world.pals
    .filter(
      (p) =>
        p.container === 'base' &&
        (p.baseIndex ?? 1) === baseInfo.baseIndex &&
        p.slotIndex >= 50,
    )
    .map(toBlueprintPalRecord);

  // Attach world-level chest items if storageGroups didn't already carry them
  let storageGroups = bp.storageGroups ?? [];
  const baseContainers = guildBase?.storageContainers;
  if (baseContainers?.length) {
    const byKey = new Map(baseContainers.map((sc) => [sc.key, sc]));
    storageGroups = storageGroups.map((st) => {
      if (st.items && st.items.length > 0) return st;
      // Match strictly by container key (never fall back to positional index, which can swap items across chests)
      const matched = byKey.get(st.containerKey);
      if (!matched || matched.slots.length === 0) return st;
      return {
        ...st,
        items: matched.slots.map((s) => ({
          slotIndex: s.slotIndex,
          itemId: s.itemId,
          quantity: s.quantity,
        })),
      };
    });
  }

  const guildChestItems: BlueprintStorageItem[] | undefined =
    guild?.guildChest && guild.guildChest.length > 0
      ? guild.guildChest.map((s) => ({
          slotIndex: s.slotIndex,
          itemId: s.itemId,
          quantity: s.quantity,
        }))
      : undefined;

  const guildLabResearch =
    guild?.labResearch && guild.labResearch.length > 0
      ? guild.labResearch.map((r) => ({ ...r }))
      : undefined;

  return {
    ...bp,
    storageGroups,
    guildChestItems: bp.guildChestItems?.length ? bp.guildChestItems : guildChestItems,
    workerPals: workerPals.length > 0 ? workerPals : bp.workerPals,
    palboxPals: palboxPals.length > 0 ? palboxPals : bp.palboxPals,
    viewingCagePals: viewingCagePals.length > 0 ? viewingCagePals : bp.viewingCagePals,
    dimensionPals: dimensionPals.length > 0 ? dimensionPals : bp.dimensionPals,
    guildLabResearch: bp.guildLabResearch?.length ? bp.guildLabResearch : guildLabResearch,
    baseIdentityMeta: {
      sourceBaseId: baseInfo.baseId,
      sourceGuildName: guild?.name,
      worldName: world.worldName,
      baseLevel: guildBase?.level,
    },
    includesChestItems:
      bp.includesChestItems || storageGroups.some((st) => (st.items?.length ?? 0) > 0),
  };
}

function instantiatePal(
  rec: BlueprintPalRecord,
  container: PalInstance['container'],
  slotIndex: number,
  ownerPlayerId: string,
  baseIndex?: number,
): PalInstance {
  return {
    uid: generateGuid().toUpperCase(),
    entityId: rec.entityId,
    nickname: rec.nickname || '',
    level: Math.max(1, rec.level || 1),
    xp: rec.xp ?? 0,
    rank: rec.rank ?? 0,
    gender: rec.gender ?? 'Unknown',
    isAlpha: Boolean(rec.isAlpha),
    isLucky: Boolean(rec.isLucky),
    isImported: true,
    hp: 1000,
    maxHp: 1000,
    hunger: 100,
    san: 100,
    friendship: rec.friendship ?? 0,
    slotIndex,
    container,
    baseIndex,
    ownerPlayerId,
    ivs: rec.ivs ? { ...rec.ivs } : { hp: 50, attack: 50, defense: 50 },
    souls: rec.souls ? { ...rec.souls } : { hp: 0, attack: 0, defense: 0, workSpeed: 0 },
    activeSkills: rec.activeSkills ? [...rec.activeSkills] : [],
    learnedSkills: rec.learnedSkills ? [...rec.learnedSkills] : [],
    passives: rec.passives ? [...rec.passives] : [],
    workOverrides: (rec.workOverrides ?? {}) as PalInstance['workOverrides'],
    upsCollectionIds: [],
  };
}

/**
 * Apply filtered Pal lists, Guild Chest items, and Guild Lab Research onto WorldSaveState.
 */
export function applyBlueprintExtrasToWorld(
  prev: WorldSaveState,
  bp: BaseBlueprint,
  opts: BlueprintBuildOptions,
  target: { guildId: string; baseIndex: number; ownerPlayerId?: string },
): {
  nextWorld: WorldSaveState;
  addedWorkers: number;
  addedPalbox: number;
  addedDimension: number;
  addedViewingCage: number;
  addedGuildChest: number;
  mergedLab: number;
} {
  const ownerId = target.ownerPlayerId || prev.players[0]?.id || '';
  const hasTargetGuild = prev.guilds.some((g) => g.id === target.guildId);
  if (!ownerId && (opts.workerPals || opts.palboxPals || opts.viewingCagePals || opts.dimensionPals)) {
    throw new Error('Cannot assign blueprint Pals: no valid target player exists in the loaded world.');
  }
  if (!hasTargetGuild && ((opts.guildChestContents && bp.guildChestItems?.length) || (opts.guildLabResearch && bp.guildLabResearch?.length))) {
    throw new Error(`Cannot apply guild extras: target guild "${target.guildId}" does not exist in the loaded world.`);
  }
  const nextPals = [...prev.pals];

  const maxSlotFor = (container: PalInstance['container'], baseIdx?: number) => {
    let maxIdx = -1;
    for (const p of nextPals) {
      if (p.container === container && (baseIdx === undefined || (p.baseIndex ?? 1) === baseIdx)) {
        if (p.slotIndex > maxIdx) maxIdx = p.slotIndex;
      }
    }
    return maxIdx + 1;
  };

  let addedWorkers = 0;
  if (opts.workerPals && bp.workerPals?.length) {
    let slot = maxSlotFor('base', target.baseIndex);
    for (const rec of bp.workerPals) {
      nextPals.push(instantiatePal(rec, 'base', slot++, ownerId, target.baseIndex));
      addedWorkers += 1;
    }
  }

  let addedViewingCage = 0;
  if (opts.viewingCagePals && bp.viewingCagePals?.length) {
    let slot = Math.max(50, maxSlotFor('base', target.baseIndex));
    for (const rec of bp.viewingCagePals) {
      nextPals.push(instantiatePal(rec, 'base', slot++, ownerId, target.baseIndex));
      addedViewingCage += 1;
    }
  }

  let addedPalbox = 0;
  const pbSource = bp.palboxPals?.length ? bp.palboxPals : bp.housedPals;
  if (opts.palboxPals && pbSource?.length) {
    let slot = maxSlotFor('palbox');
    for (const rec of pbSource) {
      nextPals.push(instantiatePal(rec, 'palbox', slot++, ownerId));
      addedPalbox += 1;
    }
  }

  let addedDimension = 0;
  if (opts.dimensionPals && bp.dimensionPals?.length) {
    let slot = maxSlotFor('dimension');
    for (const rec of bp.dimensionPals) {
      nextPals.push(instantiatePal(rec, 'dimension', slot++, ownerId));
      addedDimension += 1;
    }
  }

  let addedGuildChest = 0;
  let mergedLab = 0;
  const nextGuilds = prev.guilds.map((g) => {
    if (g.id !== target.guildId) return g;
    let nextChest = g.guildChest ?? [];
    if (opts.guildChestContents && bp.guildChestItems?.length) {
      const bySlot = new Map(nextChest.map((s) => [s.slotIndex, s]));
      let nextFree = nextChest.reduce((m, s) => Math.max(m, s.slotIndex), -1) + 1;
      for (const item of bp.guildChestItems) {
        const targetSlot = !bySlot.has(item.slotIndex) ? item.slotIndex : nextFree++;
        bySlot.set(targetSlot, {
          slotIndex: targetSlot,
          itemId: item.itemId,
          quantity: item.quantity,
        });
        addedGuildChest += 1;
      }
      nextChest = Array.from(bySlot.values()).sort((a, b) => a.slotIndex - b.slotIndex);
    }

    let nextLab = g.labResearch ?? [];
    if (opts.guildLabResearch && bp.guildLabResearch?.length) {
      const labMap = new Map(nextLab.map((r) => [r.researchId, { ...r }]));
      for (const inc of bp.guildLabResearch) {
        const cur = labMap.get(inc.researchId);
        if (!cur || inc.workAmount > cur.workAmount) {
          labMap.set(inc.researchId, { ...inc });
          mergedLab += 1;
        }
      }
      nextLab = Array.from(labMap.values());
    }

    return {
      ...g,
      guildChest: nextChest,
      labResearch: nextLab,
    };
  });

  return {
    nextWorld: {
      ...prev,
      pals: nextPals,
      guilds: nextGuilds,
    },
    addedWorkers,
    addedPalbox,
    addedDimension,
    addedViewingCage,
    addedGuildChest,
    mergedLab,
  };
}

