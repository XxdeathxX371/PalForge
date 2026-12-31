import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

export type Pal3DArchetype =
  | 'dragon_winged'
  | 'mammoth_behemoth'
  | 'equine_thunder'
  | 'bovine_woolly'
  | 'humanoid_guardian'
  | 'ursine_titan'
  | 'serpent_leviathan'
  | 'avian_raptor'
  | 'arachnid_scorpion'
  | 'aquatic_cetacean'
  | 'shelled_fortress'
  | 'chibi_companion';

export interface PalColorPalette {
  primary: number;
  secondary: number;
  accent: number;
  emissive: number;
}

const ELEMENT_PALETTES: Record<string, PalColorPalette> = {
  Fire: { primary: 0xd94826, secondary: 0x3b1c1a, accent: 0xffa94d, emissive: 0xff5500 },
  Water: { primary: 0x2b8cbe, secondary: 0x153e5c, accent: 0x74d4ff, emissive: 0x1fa2ff },
  Grass: { primary: 0x4ca64c, secondary: 0x274e2a, accent: 0xa7e063, emissive: 0x52c41a },
  Leaf: { primary: 0x4ca64c, secondary: 0x274e2a, accent: 0xa7e063, emissive: 0x52c41a },
  Electric: { primary: 0xe6b800, secondary: 0x222c4a, accent: 0xfff176, emissive: 0xffd000 },
  Electricity: { primary: 0xe6b800, secondary: 0x222c4a, accent: 0xfff176, emissive: 0xffd000 },
  Ice: { primary: 0x7dd3fc, secondary: 0x1e3a5f, accent: 0xe0f2fe, emissive: 0x38bdf8 },
  Ground: { primary: 0xb0804e, secondary: 0x4a3525, accent: 0xe6c38d, emissive: 0xd99b52 },
  Earth: { primary: 0xb0804e, secondary: 0x4a3525, accent: 0xe6c38d, emissive: 0xd99b52 },
  Dark: { primary: 0x5b3b8c, secondary: 0x1b1628, accent: 0xd8b4fe, emissive: 0x9333ea },
  Dragon: { primary: 0x9d4edd, secondary: 0x2c1e4a, accent: 0xf472b6, emissive: 0xc084fc },
  Neutral: { primary: 0xcbd5e1, secondary: 0x475569, accent: 0xfbbf24, emissive: 0x94a3b8 },
};

export function classifyPalArchetype(characterId: string): Pal3DArchetype {
  const id = characterId.toLowerCase();

  if (
    /scorpion|spider|tarant|beetle|hercules|menasting/.test(id)
  ) {
    return 'arachnid_scorpion';
  }
  if (
    /jetdragon|suzaku|quivern|astegon|shadowbeak|blackgriffon|hawkbird|thunderbird|ragnahawk|faleris|horus|fairydragon|ghostdragon|lotusdragon|whitemoth|thunderfluffybird|elphidran/.test(
      id,
    )
  ) {
    return 'dragon_winged';
  }
  if (
    /umihebi|jormuntide|bluedragon|azurobe|weaseldragon|chillet|sakurasaurus|surfent|kelpsea/.test(
      id,
    )
  ) {
    return 'serpent_leviathan';
  }
  if (
    /orca|whalaska|poseidon|narwhal|catfish|gobfin|shark/.test(id)
  ) {
    return 'aquatic_cetacean';
  }
  if (
    /mammoth|bahamut|volcanicmonster|blazamut|golem|warsect|domedragon|domearmordragon|rockbeast/.test(
      id,
    )
  ) {
    return 'mammoth_behemoth';
  }
  if (
    /turtle|tortoise|bastigor|armadillo|snail/.test(id)
  ) {
    return 'shelled_fortress';
  }
  if (
    /horse|kirin|fengyun|deer|centaur|wolf|amaterasu|fox(?!mage|exorcist)|lizard|tiger|manticore|buffalo/.test(
      id,
    )
  ) {
    return 'equine_thunder';
  }
  if (
    /alpaca|sheep|mopking|sweepa|goat|berrygoat|cow|mozzarina|gumoss|plantslime/.test(id)
  ) {
    return 'bovine_woolly';
  }
  if (
    /panda|yeti|wumpo|grizz|mossanda|queenbee|elizabee/.test(id)
  ) {
    return 'ursine_titan';
  }
  if (
    /anubis|lilyqueen|lyleen|grim|kabuki|catgirl|mysterymask|ronin|bushi|foxmage|foxexorcist|moonchild|selyne|fairy|cactusdoll|rabbitman|werewolf/.test(
      id,
    )
  ) {
    return 'humanoid_guardian';
  }
  if (
    /penguin|captainpenguin|bird|chicken|chikipi/.test(id)
  ) {
    return 'avian_raptor';
  }
  return 'chibi_companion';
}

// Cache extracted icon palettes & pending promises per sprite URL
const extractedPaletteCache = new Map<string, PalColorPalette>();
const pendingPaletteLoads = new Map<string, Promise<PalColorPalette | null>>();

function rgbToHexNum(r: number, g: number, b: number): number {
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
}

function mixHex(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return rgbToHexNum(r, g, bl);
}

export function getDefaultPalPalette(elements: string[] = []): PalColorPalette {
  const first = elements[0] || 'Neutral';
  const second = elements[1];
  const base = ELEMENT_PALETTES[first] ?? ELEMENT_PALETTES.Neutral;
  if (second && ELEMENT_PALETTES[second]) {
    const sec = ELEMENT_PALETTES[second];
    return {
      primary: base.primary,
      secondary: sec.primary,
      accent: sec.accent,
      emissive: base.emissive,
    };
  }
  return { ...base };
}

export function extractPalPaletteAsync(
  spriteUrl: string,
  elements: string[],
): Promise<PalColorPalette | null> {
  const cached = extractedPaletteCache.get(spriteUrl);
  if (cached) return Promise.resolve(cached);

  const pending = pendingPaletteLoads.get(spriteUrl);
  if (pending) return pending;

  const job = new Promise<PalColorPalette | null>((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 32;
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        const buckets = new Map<string, { r: number; g: number; b: number; weight: number; sat: number }>();
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const lum = (max + min) / 2;
          if (lum < 22) continue; // skip deep outline black
          const sat = max === 0 ? 0 : (max - min) / max;
          const qr = Math.round(r / 32) * 32;
          const qg = Math.round(g / 32) * 32;
          const qb = Math.round(b / 32) * 32;
          const key = `${qr},${qg},${qb}`;
          const prev = buckets.get(key) ?? { r: 0, g: 0, b: 0, weight: 0, sat: 0 };
          prev.r += r;
          prev.g += g;
          prev.b += b;
          prev.weight += 1;
          prev.sat += sat;
          buckets.set(key, prev);
        }

        const sorted = [...buckets.values()]
          .map((b) => ({
            hex: rgbToHexNum(Math.round(b.r / b.weight), Math.round(b.g / b.weight), Math.round(b.b / b.weight)),
            weight: b.weight,
            avgSat: b.sat / b.weight,
          }))
          .sort((a, b) => b.weight - a.weight);

        const fallback = getDefaultPalPalette(elements);
        if (sorted.length === 0) {
          extractedPaletteCache.set(spriteUrl, fallback);
          resolve(fallback);
          return;
        }

        const primary = sorted[0].hex;
        const distinct =
          sorted.find((s, idx) => idx > 0 && Math.abs(s.hex - primary) > 0x181818) ?? sorted[0];
        const vivid =
          [...sorted].sort((a, b) => b.avgSat * 3 + b.weight * 0.05 - (a.avgSat * 3 + a.weight * 0.05))[0] ??
          sorted[0];

        const result: PalColorPalette = {
          primary: mixHex(primary, fallback.primary, 0.16),
          secondary: distinct.hex === primary ? mixHex(primary, 0x1e293b, 0.48) : distinct.hex,
          accent: vivid.avgSat > 0.25 ? vivid.hex : fallback.accent,
          emissive: fallback.emissive,
        };
        extractedPaletteCache.set(spriteUrl, result);
        resolve(result);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = spriteUrl;
  });

  pendingPaletteLoads.set(spriteUrl, job);
  return job;
}

export interface ProceduralPalOptions {
  characterId: string;
  displayName: string;
  level?: number;
  elements?: string[];
  spriteUrl?: string;
  category: 'alpha' | 'boss' | 'predator' | 'bounty' | 'base_pal' | 'wild_pal';
  size?: string; // XS, S, M, L, XL
  showLabel?: boolean;
}

export interface ProceduralPalHandle {
  group: THREE.Group;
  hitTarget: THREE.Mesh;
  paletteReadyPromise?: Promise<void>;
  isFlying: boolean;
  baseHeightOffset: number;
  dispose: () => void;
}

// Shared reusable lightweight geometry builders & materials helpers
function createRingHaloTexture(colorHex: string, innerAlpha = 0.0, outerAlpha = 0.8): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 34, 64, 64, 61);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(0.76, `rgba(255,255,255,${innerAlpha})`);
  grad.addColorStop(0.88, colorHex);
  grad.addColorStop(0.95, `rgba(255,255,255,${outerAlpha * 0.45})`);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNameplateTexture(label: string, levelText: string, accentHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 88;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  const mainText = label.slice(0, 22);
  ctx.font = '700 24px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  // Crisp dark stroke outline matching interactive 3D atlas typography
  ctx.lineWidth = 6.5;
  ctx.strokeStyle = 'rgba(4, 9, 20, 0.94)';
  ctx.strokeText(mainText, 192, levelText ? 34 : 44);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(mainText, 192, levelText ? 34 : 44);

  if (levelText) {
    ctx.font = '700 18px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(4, 9, 20, 0.94)';
    ctx.strokeText(levelText, 192, 62);
    ctx.fillStyle = accentHex;
    ctx.fillText(levelText, 192, 62);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

const haloTexCache = new Map<string, THREE.CanvasTexture>();
function getHaloTexture(category: ProceduralPalOptions['category']): THREE.CanvasTexture {
  const cached = haloTexCache.get(category);
  if (cached) return cached;
  const color =
    category === 'alpha'
      ? 'rgba(239, 68, 68, 0.85)'
      : category === 'predator'
        ? 'rgba(244, 63, 94, 0.85)'
        : category === 'boss'
          ? 'rgba(168, 85, 247, 0.85)'
          : category === 'base_pal'
            ? 'rgba(59, 130, 246, 0.78)'
            : 'rgba(16, 185, 129, 0.72)';
  const tex = createRingHaloTexture(color, 0.04, 0.65);
  haloTexCache.set(category, tex);
  return tex;
}

function addPart(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1],
  castShadow = true,
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(pos[0], pos[1], pos[2]);
  m.rotation.set(rot[0], rot[1], rot[2]);
  m.scale.set(scale[0], scale[1], scale[2]);
  m.castShadow = castShadow;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export function buildProceduralPal3D(opts: ProceduralPalOptions): ProceduralPalHandle {
  const archetype = classifyPalArchetype(opts.characterId);
  const initialPalette =
    (opts.spriteUrl && extractedPaletteCache.get(opts.spriteUrl)) ||
    getDefaultPalPalette(opts.elements);

  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  const disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[]; textures: THREE.Texture[] } = {
    geometries: [],
    materials: [],
    textures: [],
  };

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.materials.push(m);
    return m;
  };

  // Distinct PBR roughness contrast: matte organic hide/fur vs textured armor vs glossy crystal/horn accents
  const primaryMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: initialPalette.primary,
      roughness: 0.72,
      metalness: 0.04,
    }),
  );
  const secondaryMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: initialPalette.secondary,
      roughness: 0.48,
      metalness: 0.16,
    }),
  );
  const accentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: initialPalette.accent,
      emissive: initialPalette.emissive,
      emissiveIntensity: 0.24,
      roughness: 0.24,
      metalness: 0.36,
    }),
  );
  const eyeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: initialPalette.emissive,
      emissiveIntensity: 0.65,
      roughness: 0.16,
    }),
  );

  // Soft ground contact shadow + clean tactical ring
  const shadowGeo = trackGeo(new THREE.CircleGeometry(1.18, 24));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x040812,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    }),
  );
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.position.y = 0.03;
  root.add(shadowDisc);

  const haloGeo = trackGeo(new THREE.PlaneGeometry(2.7, 2.7));
  haloGeo.rotateX(-Math.PI / 2);
  const haloMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: getHaloTexture(opts.category),
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    }),
  );
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.y = 0.05;
  root.add(haloMesh);

  let isFlying = false;
  let headHeight = 2.6;

  // Build articulated silhouette by archetype (bottom-center grounded at y = 0)
  if (archetype === 'dragon_winged') {
    isFlying = true;
    const torsoG = trackGeo(new THREE.CapsuleGeometry(0.42, 1.38, 6, 12));
    addPart(bodyRoot, torsoG, primaryMat, [0, 1.55, 0], [Math.PI * 0.44, 0, 0]);
    const chestG = trackGeo(new THREE.SphereGeometry(0.46, 12, 10));
    addPart(bodyRoot, chestG, secondaryMat, [0, 1.65, 0.44], [0, 0, 0], [1, 0.95, 1.18]);

    const neckG = trackGeo(new THREE.CylinderGeometry(0.2, 0.34, 0.98, 10));
    addPart(bodyRoot, neckG, primaryMat, [0, 2.24, 0.72], [0.46, 0, 0]);
    const headG = trackGeo(new THREE.ConeGeometry(0.3, 0.92, 8));
    addPart(bodyRoot, headG, primaryMat, [0, 2.68, 1.08], [Math.PI * 0.52, 0, 0]);
    const crestG = trackGeo(new THREE.ConeGeometry(0.1, 0.7, 6));
    addPart(bodyRoot, crestG, accentMat, [-0.15, 2.94, 0.72], [-0.82, 0, 0.22]);
    addPart(bodyRoot, crestG, accentMat, [0.15, 2.94, 0.72], [-0.82, 0, -0.22]);

    const eyeG = trackGeo(new THREE.SphereGeometry(0.06, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.16, 2.7, 1.02], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.16, 2.7, 1.02], [0, 0, 0], [1, 1, 1], false);

    // Swept feathered/draconic wings
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0);
    wingShape.lineTo(1.95, 0.68);
    wingShape.lineTo(2.55, 0.14);
    wingShape.lineTo(1.52, -0.68);
    wingShape.lineTo(0.68, -0.32);
    wingShape.closePath();
    const wingG = trackGeo(
      new THREE.ExtrudeGeometry(wingShape, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02 }),
    );
    addPart(bodyRoot, wingG, secondaryMat, [0.28, 1.86, 0.15], [-0.16, -0.22, 0.18]);
    addPart(bodyRoot, wingG, secondaryMat, [-0.28, 1.86, 0.15], [-0.16, Math.PI + 0.22, -0.18]);

    const tailG = trackGeo(new THREE.ConeGeometry(0.22, 1.5, 8));
    addPart(bodyRoot, tailG, primaryMat, [0, 1.32, -1.22], [-Math.PI * 0.48, 0, 0]);
    const finG = trackGeo(new THREE.ConeGeometry(0.24, 0.58, 4));
    addPart(bodyRoot, finG, accentMat, [0, 1.3, -1.98], [-Math.PI * 0.5, Math.PI * 0.25, 0]);
    headHeight = 3.25;
  } else if (archetype === 'mammoth_behemoth') {
    const bodyG = trackGeo(new THREE.SphereGeometry(0.94, 14, 12));
    addPart(bodyRoot, bodyG, primaryMat, [0, 1.35, 0], [0, 0, 0], [0.95, 0.9, 1.28]);
    const backMossG = trackGeo(new THREE.SphereGeometry(0.72, 12, 8));
    addPart(bodyRoot, backMossG, secondaryMat, [0, 1.98, -0.05], [0, 0, 0], [1.05, 0.52, 1.1]);
    const crystalCrestG = trackGeo(new THREE.OctahedronGeometry(0.3, 0));
    addPart(bodyRoot, crystalCrestG, accentMat, [0, 2.4, 0.08]);

    const headG = trackGeo(new THREE.SphereGeometry(0.56, 12, 10));
    addPart(bodyRoot, headG, primaryMat, [0, 1.56, 1.05], [0, 0, 0], [0.95, 0.88, 1.05]);
    const trunkG = trackGeo(new THREE.CylinderGeometry(0.14, 0.09, 0.86, 8));
    addPart(bodyRoot, trunkG, secondaryMat, [0, 1.15, 1.5], [0.45, 0, 0]);
    const tuskG = trackGeo(new THREE.ConeGeometry(0.11, 0.85, 8));
    addPart(bodyRoot, tuskG, accentMat, [-0.36, 1.36, 1.54], [Math.PI * 0.36, 0, 0.16]);
    addPart(bodyRoot, tuskG, accentMat, [0.36, 1.36, 1.54], [Math.PI * 0.36, 0, -0.16]);

    const eyeG = trackGeo(new THREE.SphereGeometry(0.07, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.28, 1.72, 1.46], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.28, 1.72, 1.46], [0, 0, 0], [1, 1, 1], false);

    const legG = trackGeo(new THREE.CylinderGeometry(0.22, 0.24, 0.95, 10));
    addPart(bodyRoot, legG, secondaryMat, [-0.52, 0.48, 0.62]);
    addPart(bodyRoot, legG, secondaryMat, [0.52, 0.48, 0.62]);
    addPart(bodyRoot, legG, secondaryMat, [-0.52, 0.48, -0.62]);
    addPart(bodyRoot, legG, secondaryMat, [0.52, 0.48, -0.62]);
    headHeight = 2.8;
  } else if (archetype === 'equine_thunder') {
    const torsoG = trackGeo(new THREE.CapsuleGeometry(0.4, 1.08, 6, 12));
    addPart(bodyRoot, torsoG, primaryMat, [0, 1.12, 0], [Math.PI * 0.5, 0, 0]);
    const maneG = trackGeo(new THREE.ConeGeometry(0.32, 0.82, 8));
    addPart(bodyRoot, maneG, accentMat, [0, 1.66, 0.52], [-0.45, 0, 0]);
    const neckG = trackGeo(new THREE.CylinderGeometry(0.18, 0.28, 0.88, 10));
    addPart(bodyRoot, neckG, primaryMat, [0, 1.64, 0.62], [0.42, 0, 0]);
    const headG = trackGeo(new THREE.CapsuleGeometry(0.18, 0.44, 5, 8));
    addPart(bodyRoot, headG, secondaryMat, [0, 2.04, 0.96], [Math.PI * 0.36, 0, 0]);

    const hornG = trackGeo(new THREE.ConeGeometry(0.08, 0.82, 7));
    addPart(bodyRoot, hornG, accentMat, [-0.14, 2.4, 0.76], [-0.55, 0, 0.22]);
    addPart(bodyRoot, hornG, accentMat, [0.14, 2.4, 0.76], [-0.55, 0, -0.22]);

    const eyeG = trackGeo(new THREE.SphereGeometry(0.055, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.16, 2.08, 1.08], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.16, 2.08, 1.08], [0, 0, 0], [1, 1, 1], false);

    const legG = trackGeo(new THREE.CylinderGeometry(0.11, 0.085, 0.98, 8));
    addPart(bodyRoot, legG, secondaryMat, [-0.26, 0.49, 0.52]);
    addPart(bodyRoot, legG, secondaryMat, [0.26, 0.49, 0.52]);
    addPart(bodyRoot, legG, secondaryMat, [-0.26, 0.49, -0.52]);
    addPart(bodyRoot, legG, secondaryMat, [0.26, 0.49, -0.52]);
    const tailG = trackGeo(new THREE.ConeGeometry(0.18, 0.88, 7));
    addPart(bodyRoot, tailG, accentMat, [0, 1.15, -0.98], [-0.95, 0, 0]);
    headHeight = 2.9;
  } else if (archetype === 'bovine_woolly') {
    const cloudG = trackGeo(new THREE.SphereGeometry(0.84, 14, 12));
    addPart(bodyRoot, cloudG, primaryMat, [0, 1.05, 0], [0, 0, 0], [1.05, 0.92, 1.15]);
    const puffG = trackGeo(new THREE.SphereGeometry(0.54, 10, 10));
    addPart(bodyRoot, puffG, primaryMat, [0, 1.56, 0.25]);
    const faceG = trackGeo(new THREE.SphereGeometry(0.38, 10, 10));
    addPart(bodyRoot, faceG, secondaryMat, [0, 1.48, 0.68]);
    const hornG = trackGeo(new THREE.TorusGeometry(0.22, 0.07, 7, 14, Math.PI * 1.3));
    addPart(bodyRoot, hornG, accentMat, [-0.32, 1.65, 0.62], [0, Math.PI * 0.5, 0]);
    addPart(bodyRoot, hornG, accentMat, [0.32, 1.65, 0.62], [0, -Math.PI * 0.5, 0]);
    const eyeG = trackGeo(new THREE.SphereGeometry(0.06, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.16, 1.54, 1.0], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.16, 1.54, 1.0], [0, 0, 0], [1, 1, 1], false);
    const legG = trackGeo(new THREE.CylinderGeometry(0.14, 0.12, 0.62, 8));
    addPart(bodyRoot, legG, secondaryMat, [-0.38, 0.31, 0.36]);
    addPart(bodyRoot, legG, secondaryMat, [0.38, 0.31, 0.36]);
    addPart(bodyRoot, legG, secondaryMat, [-0.38, 0.31, -0.36]);
    addPart(bodyRoot, legG, secondaryMat, [0.38, 0.31, -0.36]);
    headHeight = 2.25;
  } else if (archetype === 'humanoid_guardian') {
    const robeG = trackGeo(new THREE.ConeGeometry(0.56, 1.15, 10));
    addPart(bodyRoot, robeG, secondaryMat, [0, 0.65, 0]);
    const chestG = trackGeo(new THREE.CylinderGeometry(0.32, 0.42, 0.78, 10));
    addPart(bodyRoot, chestG, primaryMat, [0, 1.42, 0]);
    const shoulderG = trackGeo(new THREE.SphereGeometry(0.22, 8, 8));
    addPart(bodyRoot, shoulderG, accentMat, [-0.46, 1.7, 0]);
    addPart(bodyRoot, shoulderG, accentMat, [0.46, 1.7, 0]);
    const headG = trackGeo(new THREE.SphereGeometry(0.32, 12, 10));
    addPart(bodyRoot, headG, primaryMat, [0, 2.05, 0.04]);
    const earG = trackGeo(new THREE.ConeGeometry(0.1, 0.66, 6));
    addPart(bodyRoot, earG, accentMat, [-0.18, 2.48, 0], [0, 0, 0.25]);
    addPart(bodyRoot, earG, accentMat, [0.18, 2.48, 0], [0, 0, -0.25]);
    const eyeG = trackGeo(new THREE.SphereGeometry(0.055, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.12, 2.08, 0.32], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.12, 2.08, 0.32], [0, 0, 0], [1, 1, 1], false);
    const orbG = trackGeo(new THREE.OctahedronGeometry(0.2, 0));
    addPart(bodyRoot, orbG, accentMat, [0.65, 1.55, 0.42], [0, 0, 0], [1, 1, 1], false);
    const armG = trackGeo(new THREE.CylinderGeometry(0.1, 0.09, 0.72, 8));
    addPart(bodyRoot, armG, secondaryMat, [-0.48, 1.32, 0.12], [0.35, 0, 0.2]);
    addPart(bodyRoot, armG, secondaryMat, [0.48, 1.32, 0.18], [0.6, 0, -0.2]);
    headHeight = 2.9;
  } else if (archetype === 'ursine_titan') {
    const bellyG = trackGeo(new THREE.SphereGeometry(0.76, 12, 10));
    addPart(bodyRoot, bellyG, primaryMat, [0, 1.18, 0], [0, 0, 0], [1, 1.15, 0.92]);
    const collarG = trackGeo(new THREE.TorusGeometry(0.48, 0.18, 8, 14));
    addPart(bodyRoot, collarG, accentMat, [0, 1.82, 0.08], [Math.PI * 0.48, 0, 0]);
    const headG = trackGeo(new THREE.SphereGeometry(0.45, 12, 10));
    addPart(bodyRoot, headG, primaryMat, [0, 2.18, 0.2]);
    const earG = trackGeo(new THREE.ConeGeometry(0.15, 0.4, 6));
    addPart(bodyRoot, earG, secondaryMat, [-0.34, 2.54, 0.12], [0, 0, 0.45]);
    addPart(bodyRoot, earG, secondaryMat, [0.34, 2.54, 0.12], [0, 0, -0.45]);
    const eyeG = trackGeo(new THREE.SphereGeometry(0.06, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.18, 2.24, 0.58], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.18, 2.24, 0.58], [0, 0, 0], [1, 1, 1], false);
    const armG = trackGeo(new THREE.CapsuleGeometry(0.2, 0.58, 5, 8));
    addPart(bodyRoot, armG, secondaryMat, [-0.74, 1.4, 0.15], [0.3, 0, 0.35]);
    addPart(bodyRoot, armG, secondaryMat, [0.74, 1.4, 0.15], [0.3, 0, -0.35]);
    const legG = trackGeo(new THREE.CylinderGeometry(0.22, 0.24, 0.65, 8));
    addPart(bodyRoot, legG, secondaryMat, [-0.38, 0.33, 0]);
    addPart(bodyRoot, legG, secondaryMat, [0.38, 0.33, 0]);
    headHeight = 2.8;
  } else if (archetype === 'serpent_leviathan') {
    const segG = trackGeo(new THREE.SphereGeometry(0.42, 10, 10));
    const finG = trackGeo(new THREE.ConeGeometry(0.14, 0.58, 5));
    const pts: [number, number, number][] = [
      [0, 0.45, -1.15],
      [-0.36, 0.55, -0.62],
      [0.32, 0.72, -0.05],
      [-0.14, 1.18, 0.48],
      [0, 1.82, 0.72],
    ];
    pts.forEach((p, idx) => {
      const s = 0.72 + (idx / pts.length) * 0.42;
      addPart(bodyRoot, segG, idx % 2 === 0 ? primaryMat : secondaryMat, p, [0, 0, 0], [s, s, s * 1.15]);
      addPart(bodyRoot, finG, accentMat, [p[0], p[1] + 0.44 * s, p[2]], [-0.25, 0, 0]);
    });
    const headG = trackGeo(new THREE.ConeGeometry(0.36, 0.88, 8));
    addPart(bodyRoot, headG, primaryMat, [0, 2.25, 1.05], [Math.PI * 0.46, 0, 0]);
    const eyeG = trackGeo(new THREE.SphereGeometry(0.06, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.18, 2.34, 1.12], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.18, 2.34, 1.12], [0, 0, 0], [1, 1, 1], false);
    headHeight = 2.8;
  } else if (archetype === 'avian_raptor') {
    // Crisp winged bird / Penguin / Chikipi / Nocturnal owl silhouette
    const torsoG = trackGeo(new THREE.SphereGeometry(0.56, 12, 10));
    addPart(bodyRoot, torsoG, primaryMat, [0, 1.06, 0], [0.22, 0, 0], [0.92, 1.18, 1.0]);
    const bibG = trackGeo(new THREE.SphereGeometry(0.42, 10, 8));
    addPart(bodyRoot, bibG, secondaryMat, [0, 1.05, 0.28], [0, 0, 0], [0.9, 1.05, 0.72]);
    const headG = trackGeo(new THREE.SphereGeometry(0.4, 12, 10));
    addPart(bodyRoot, headG, primaryMat, [0, 1.72, 0.2]);
    const beakG = trackGeo(new THREE.ConeGeometry(0.14, 0.44, 6));
    addPart(bodyRoot, beakG, accentMat, [0, 1.66, 0.66], [Math.PI * 0.5, 0, 0]);
    const crestG = trackGeo(new THREE.ConeGeometry(0.11, 0.48, 5));
    addPart(bodyRoot, crestG, accentMat, [0, 2.16, 0.08], [-0.45, 0, 0]);

    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0);
    wingShape.lineTo(1.25, 0.42);
    wingShape.lineTo(1.52, -0.08);
    wingShape.lineTo(0.88, -0.52);
    wingShape.closePath();
    const wingG = trackGeo(
      new THREE.ExtrudeGeometry(wingShape, { depth: 0.06, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015 }),
    );
    addPart(bodyRoot, wingG, secondaryMat, [0.36, 1.32, 0.05], [-0.15, -0.35, -0.2]);
    addPart(bodyRoot, wingG, secondaryMat, [-0.36, 1.32, 0.05], [-0.15, Math.PI + 0.35, 0.2]);

    const eyeG = trackGeo(new THREE.SphereGeometry(0.06, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.18, 1.76, 0.52], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.18, 1.76, 0.52], [0, 0, 0], [1, 1, 1], false);

    const legG = trackGeo(new THREE.CylinderGeometry(0.08, 0.1, 0.52, 8));
    addPart(bodyRoot, legG, accentMat, [-0.22, 0.26, 0.06]);
    addPart(bodyRoot, legG, accentMat, [0.22, 0.26, 0.06]);
    headHeight = 2.45;
  } else if (archetype === 'arachnid_scorpion') {
    const bodyG = trackGeo(new THREE.SphereGeometry(0.62, 12, 10));
    addPart(bodyRoot, bodyG, primaryMat, [0, 0.92, 0], [0, 0, 0], [1, 0.75, 1.25]);
    const headG = trackGeo(new THREE.SphereGeometry(0.38, 10, 8));
    addPart(bodyRoot, headG, secondaryMat, [0, 0.98, 0.75]);
    const legG = trackGeo(new THREE.CylinderGeometry(0.08, 0.06, 1.1, 6));
    for (let i = -1; i <= 1; i++) {
      addPart(bodyRoot, legG, secondaryMat, [-0.72, 0.55, i * 0.42], [0, 0, 0.82]);
      addPart(bodyRoot, legG, secondaryMat, [0.72, 0.55, i * 0.42], [0, 0, -0.82]);
    }
    const tailG = trackGeo(new THREE.CylinderGeometry(0.14, 0.1, 1.15, 8));
    addPart(bodyRoot, tailG, accentMat, [0, 1.58, -0.75], [0.65, 0, 0]);
    const stingG = trackGeo(new THREE.ConeGeometry(0.16, 0.52, 6));
    addPart(bodyRoot, stingG, accentMat, [0, 2.18, -0.32], [Math.PI * 0.75, 0, 0]);
    headHeight = 2.45;
  } else if (archetype === 'aquatic_cetacean') {
    isFlying = true;
    const whaleG = trackGeo(new THREE.CapsuleGeometry(0.56, 1.45, 8, 12));
    addPart(bodyRoot, whaleG, primaryMat, [0, 1.25, 0], [Math.PI * 0.48, 0, 0]);
    const dorsalG = trackGeo(new THREE.ConeGeometry(0.22, 0.8, 5));
    addPart(bodyRoot, dorsalG, accentMat, [0, 1.98, -0.1], [-0.35, 0, 0]);
    const flukeG = trackGeo(new THREE.BoxGeometry(1.18, 0.12, 0.46));
    addPart(bodyRoot, flukeG, secondaryMat, [0, 1.18, -1.25]);
    const finG = trackGeo(new THREE.BoxGeometry(0.95, 0.1, 0.36));
    addPart(bodyRoot, finG, secondaryMat, [-0.65, 1.05, 0.25], [0, 0.4, -0.25]);
    addPart(bodyRoot, finG, secondaryMat, [0.65, 1.05, 0.25], [0, -0.4, 0.25]);
    headHeight = 2.35;
  } else if (archetype === 'shelled_fortress') {
    const shellG = trackGeo(new THREE.DodecahedronGeometry(0.86, 1));
    addPart(bodyRoot, shellG, secondaryMat, [0, 1.08, -0.05], [0, 0, 0], [1.05, 0.82, 1.18]);
    const spikeG = trackGeo(new THREE.ConeGeometry(0.18, 0.54, 6));
    addPart(bodyRoot, spikeG, accentMat, [0, 1.85, -0.05]);
    addPart(bodyRoot, spikeG, accentMat, [-0.46, 1.55, 0.15], [0, 0, 0.55]);
    addPart(bodyRoot, spikeG, accentMat, [0.46, 1.55, 0.15], [0, 0, -0.55]);
    const headG = trackGeo(new THREE.SphereGeometry(0.38, 10, 8));
    addPart(bodyRoot, headG, primaryMat, [0, 0.95, 0.96]);
    const legG = trackGeo(new THREE.CylinderGeometry(0.16, 0.18, 0.6, 8));
    addPart(bodyRoot, legG, primaryMat, [-0.52, 0.3, 0.48]);
    addPart(bodyRoot, legG, primaryMat, [0.52, 0.3, 0.48]);
    addPart(bodyRoot, legG, primaryMat, [-0.52, 0.3, -0.48]);
    addPart(bodyRoot, legG, primaryMat, [0.52, 0.3, -0.48]);
    headHeight = 2.2;
  } else {
    // Chibi companion (Lamball, Cattiva, Depresso, Foxparks, etc.)
    const bodyG = trackGeo(new THREE.SphereGeometry(0.62, 12, 10));
    addPart(bodyRoot, bodyG, primaryMat, [0, 0.85, 0], [0, 0, 0], [1, 1.05, 0.95]);
    const headG = trackGeo(new THREE.SphereGeometry(0.48, 12, 10));
    addPart(bodyRoot, headG, primaryMat, [0, 1.58, 0.12]);
    const bellyG = trackGeo(new THREE.SphereGeometry(0.44, 10, 8));
    addPart(bodyRoot, bellyG, secondaryMat, [0, 0.86, 0.36]);
    const earG = trackGeo(new THREE.ConeGeometry(0.15, 0.48, 6));
    addPart(bodyRoot, earG, accentMat, [-0.28, 2.02, 0.08], [0, 0, 0.36]);
    addPart(bodyRoot, earG, accentMat, [0.28, 2.02, 0.08], [0, 0, -0.36]);
    const eyeG = trackGeo(new THREE.SphereGeometry(0.08, 6, 6));
    addPart(bodyRoot, eyeG, eyeMat, [-0.18, 1.62, 0.52], [0, 0, 0], [1, 1, 1], false);
    addPart(bodyRoot, eyeG, eyeMat, [0.18, 1.62, 0.52], [0, 0, 0], [1, 1, 1], false);
    const footG = trackGeo(new THREE.CylinderGeometry(0.14, 0.16, 0.42, 8));
    addPart(bodyRoot, footG, secondaryMat, [-0.26, 0.21, 0.06]);
    addPart(bodyRoot, footG, secondaryMat, [0.26, 0.21, 0.06]);
    headHeight = 2.35;
  }

  // Size scale modifier based on Pal's catalog size & boss tier
  const sizeMult =
    opts.size === 'XL'
      ? 1.32
      : opts.size === 'L'
        ? 1.15
        : opts.size === 'S'
          ? 0.84
          : opts.size === 'XS'
            ? 0.7
            : 1.0;
  const bossMult =
    opts.category === 'alpha' || opts.category === 'boss' ? 1.16 : opts.category === 'predator' ? 1.1 : 0.86;
  bodyRoot.scale.setScalar(sizeMult * bossMult);

  // Invisible generous raycast hit proxy sphere so hovering/clicking 3D Pals is effortless
  const hitGeo = trackGeo(new THREE.SphereGeometry(1.6, 8, 8));
  const hitMat = trackMat(
    new THREE.MeshBasicMaterial({
      visible: false,
    }),
  );
  const hitTarget = new THREE.Mesh(hitGeo, hitMat);
  hitTarget.position.y = 1.45 * sizeMult * bossMult;
  root.add(hitTarget);

  // Optional crisp outlined floating nameplate above head
  if (opts.showLabel) {
    const accentCss =
      opts.category === 'alpha'
        ? '#fca5a5'
        : opts.category === 'predator'
          ? '#fda4af'
          : opts.category === 'boss'
            ? '#d8b4fe'
            : opts.category === 'base_pal'
              ? '#93c5fd'
              : '#6ee7b7';
    const plateTex = createNameplateTexture(
      opts.displayName,
      opts.level ? `Lv.${opts.level}` : '',
      accentCss,
    );
    disposables.textures.push(plateTex);
    const spriteMat = trackMat(
      new THREE.SpriteMaterial({
        map: plateTex,
        transparent: true,
        depthTest: false,
        sizeAttenuation: true,
      }),
    );
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.set(0, headHeight * sizeMult * bossMult + 0.72, 0);
    sprite.scale.set(4.8, 1.1, 1);
    sprite.renderOrder = 10;
    root.add(sprite);
  }

  // Asynchronous palette refinement from real Pal sprite pixels
  let paletteReadyPromise: Promise<void> | undefined;
  if (opts.spriteUrl && !extractedPaletteCache.has(opts.spriteUrl)) {
    paletteReadyPromise = extractPalPaletteAsync(opts.spriteUrl, opts.elements ?? []).then((pal) => {
      if (!pal) return;
      primaryMat.color.setHex(pal.primary);
      secondaryMat.color.setHex(pal.secondary);
      accentMat.color.setHex(pal.accent);
      accentMat.emissive.setHex(pal.emissive);
      eyeMat.emissive.setHex(pal.emissive);
    });
  }

  return {
    group: root,
    hitTarget,
    paletteReadyPromise,
    isFlying,
    baseHeightOffset: isFlying ? 0.35 : 0.0,
    dispose: () => {
      for (const g of disposables.geometries) g.dispose();
      for (const m of disposables.materials) m.dispose();
      for (const t of disposables.textures) t.dispose();
    },
  };
}

// Cached GLTF + Draco loader for real bundled Palworld 3D landmarks (/assets/models/mapobjects/*.glb)
let sharedGltfLoader: GLTFLoader | null = null;
const glbCache = new Map<string, Promise<THREE.Group | null>>();

function getGltfLoader(): GLTFLoader {
  if (!sharedGltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('/assets/draco/');
    draco.preload();
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    sharedGltfLoader = loader;
  }
  return sharedGltfLoader;
}

export function loadMapObjectGlbClone(meshName: string): Promise<THREE.Group | null> {
  if (!meshName) return Promise.resolve(null);
  const existing = glbCache.get(meshName);
  if (existing) {
    return existing.then((scene) => (scene ? scene.clone(true) : null));
  }

  const url = `/assets/models/mapobjects/${meshName}.glb`;
  const promise = new Promise<THREE.Group | null>((resolve) => {
    getGltfLoader().load(
      url,
      (gltf) => {
        const model = gltf.scene;
        model.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const mesh = child as THREE.Mesh;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          }
        });
        // Normalize bounding box bottom-center pivot so it rests cleanly on ground
        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box.min.y;
        const maxDim = Math.max(0.001, size.x, size.y, size.z);
        const wrapper = new THREE.Group();
        model.scale.multiplyScalar(2.4 / maxDim);
        wrapper.add(model);
        resolve(wrapper);
      },
      undefined,
      () => resolve(null),
    );
  });

  glbCache.set(meshName, promise);
  return promise.then((scene) => (scene ? scene.clone(true) : null));
}
