export type MapArea = 'MainMap' | 'Tree';

export interface MapAreaConfig {
  min: { x: number; y: number };
  max: { x: number; y: number };
  tileDir: string;
  satZoom: number;
  demZoom: number;
  tileSizePx: number;
  displayName: string;
}

export const MAP_AREAS: Record<MapArea, MapAreaConfig> = {
  MainMap: {
    min: { x: -1099400.0, y: -724400.0 },
    max: { x: 349400.0, y: 724400.0 },
    tileDir: 'mainmap',
    satZoom: 3, // 8x8 tiles @ 512px = 4096px crisp satellite imagery
    demZoom: 2, // 4x4 tiles @ 512px = 2048px full-precision DEM elevation grid
    tileSizePx: 512,
    displayName: 'Palpagos Islands',
  },
  Tree: {
    min: { x: 347351.5, y: -818197.0 },
    max: { x: 689148.5, y: -476400.0 },
    tileDir: 'tree',
    satZoom: 2, // 4x4 tiles @ 512px = 2048px
    demZoom: 2, // 4x4 tiles @ 512px = 2048px
    tileSizePx: 512,
    displayName: 'The World Tree',
  },
};

// Palworld in-game map display coordinate constants (Unreal cm -> Game Map HUD)
export const PALWORLD_TRANSLATION_X = 123930.0;
export const PALWORLD_TRANSLATION_Y = 157935.0;
export const PALWORLD_MAP_SCALE = 459.0;

export const WORLD_SPAN = 400; // Three.js scene span across full map tile bounds
export const TERRAIN_SEGMENTS = 384; // High-detail sculpted relief mesh (385x385 vertices)
export const TERRAIN_HEIGHT_MULT = 2.25;
export const TERRAIN_3D_RELIEF_SCALE = 1.65;
export const TERRAIN_2D_RELIEF_SCALE = 0.0001;

export function worldToGame(wx: number, wy: number): { x: number; y: number } {
  return {
    x: Math.round((wy - PALWORLD_TRANSLATION_Y) / PALWORLD_MAP_SCALE),
    y: Math.round((wx + PALWORLD_TRANSLATION_X) / PALWORLD_MAP_SCALE),
  };
}

export function gameToWorld(gx: number, gy: number): { wx: number; wy: number } {
  return {
    wx: gy * PALWORLD_MAP_SCALE - PALWORLD_TRANSLATION_X,
    wy: gx * PALWORLD_MAP_SCALE + PALWORLD_TRANSLATION_Y,
  };
}

export function worldToSceneXZ(wx: number, wy: number, area: MapArea): [number, number] {
  const { min, max } = MAP_AREAS[area];
  const u = (wy - min.y) / (max.y - min.y); // horizontal = +Y
  const v = (max.x - wx) / (max.x - min.x); // vertical = -X (North = -Z)
  return [(u - 0.5) * WORLD_SPAN, (v - 0.5) * WORLD_SPAN];
}

export function sceneXZToWorld(sx: number, sz: number, area: MapArea): { wx: number; wy: number } {
  const { min, max } = MAP_AREAS[area];
  const u = sx / WORLD_SPAN + 0.5;
  const v = sz / WORLD_SPAN + 0.5;
  return {
    wx: max.x - v * (max.x - min.x),
    wy: min.y + u * (max.y - min.y),
  };
}

export function decodeDemElevationMeters(r: number, g: number): number {
  const cm = r * 512 + g * 2 - 50000;
  return cm / 100;
}

export function getAreaMetersToScene(area: MapArea): number {
  const cfg = MAP_AREAS[area];
  const areaWidthMeters = (cfg.max.y - cfg.min.y) / 100;
  return WORLD_SPAN / areaWidthMeters;
}

export function elevationMetersToBaseHeight(elevM: number, area: MapArea): number {
  const metersToScene = getAreaMetersToScene(area);
  const raw = elevM * metersToScene * TERRAIN_HEIGHT_MULT;
  if (elevM >= 0) return raw;
  // Preserve subtle coastal shelf depth (-2.8 max) so translucent water reveals shallow reefs
  return Math.max(-2.8, raw * 1.15);
}

export function worldZToSceneY(wzCm: number, area: MapArea, is3D: boolean): number {
  if (!is3D) return 0;
  const elevM = wzCm / 100;
  return elevationMetersToBaseHeight(elevM, area) * TERRAIN_3D_RELIEF_SCALE;
}

export function sceneYToUnrealZ(sceneY: number, area: MapArea, is3D: boolean): number {
  if (!is3D) return 2000;
  const metersToScene = getAreaMetersToScene(area);
  const elevM = sceneY / (TERRAIN_3D_RELIEF_SCALE * metersToScene * TERRAIN_HEIGHT_MULT);
  return Math.round(elevM * 100);
}

/**
 * Bilinear interpolation across a `(segments + 1) x (segments + 1)` PlaneGeometry height array.
 * Fixes row stride (`segments + 1`) so southern coordinates never drift horizontally.
 */
export function sampleDemGridHeightBilinear(
  heights: Float32Array | null,
  sx: number,
  sz: number,
  segments = TERRAIN_SEGMENTS,
  reliefScale = TERRAIN_3D_RELIEF_SCALE,
): number {
  if (!heights) return 0;
  const stride = segments + 1;
  const u = Math.min(1, Math.max(0, sx / WORLD_SPAN + 0.5));
  const v = Math.min(1, Math.max(0, sz / WORLD_SPAN + 0.5));

  const fx = u * segments;
  const fz = v * segments;
  const x0 = Math.min(segments - 1, Math.floor(fx));
  const z0 = Math.min(segments - 1, Math.floor(fz));
  const x1 = x0 + 1;
  const z1 = z0 + 1;
  const tx = fx - x0;
  const tz = fz - z0;

  const h00 = heights[z0 * stride + x0] ?? 0;
  const h10 = heights[z0 * stride + x1] ?? h00;
  const h01 = heights[z1 * stride + x0] ?? h00;
  const h11 = heights[z1 * stride + x1] ?? h00;

  const top = h00 * (1 - tx) + h10 * tx;
  const bot = h01 * (1 - tx) + h11 * tx;
  return (top * (1 - tz) + bot * tz) * reliefScale;
}

/** Bilinear pixel DEM elevation sampler directly on the raw DEM RGBA canvas image buffer. */
export function sampleDemPixelsBilinearMeters(
  demPixels: Uint8ClampedArray,
  totalPx: number,
  u: number,
  v: number,
): number {
  const cu = Math.min(1, Math.max(0, u));
  const cv = Math.min(1, Math.max(0, v));
  const fx = cu * (totalPx - 1);
  const fy = cv * (totalPx - 1);
  const x0 = Math.min(totalPx - 2, Math.floor(fx));
  const y0 = Math.min(totalPx - 2, Math.floor(fy));
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const tx = fx - x0;
  const ty = fy - y0;

  const readAt = (px: number, py: number) => {
    const o = (py * totalPx + px) * 4;
    return decodeDemElevationMeters(demPixels[o], demPixels[o + 1]);
  };

  const e00 = readAt(x0, y0);
  const e10 = readAt(x1, y0);
  const e01 = readAt(x0, y1);
  const e11 = readAt(x1, y1);

  const top = e00 * (1 - tx) + e10 * tx;
  const bot = e01 * (1 - tx) + e11 * tx;
  return top * (1 - ty) + bot * ty;
}

/** Distance in Palworld Unreal meters between two world-space (X, Y) points. */
export function palworldDistanceMeters(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by) / 100;
}
