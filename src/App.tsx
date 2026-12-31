/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Info,
  Loader2,
  Save,
  X,
} from 'lucide-react';
import {
  attachPlayerFiles,
  checkSaveConflict,
  downloadSessionArchive,
  exportGlobalStorageSav,
  getSaveHealth,
  importGlobalStorageSav,
  loadSaveFolder,
  resolveDownloadUrl,
  saveWorldChanges,
  uploadSaveFiles,
} from './api/saveApi';
import { getEntityMeta } from './assets/entities';
import { AppShell } from './components/AppShell';
import { BreedingView } from './components/BreedingView';
import {
  NoSaveLoadedView,
  PlatformSelectView,
  SaveLoadingView,
} from './components/EntryScreens';
import { SettingsView } from './components/ExtraViews';
import { GuildView } from './components/GuildView';
import { computeAccuracyCounts, InspectorDrawer } from './components/InspectorDrawer';
import { IntegrityView } from './components/IntegrityView';
import { PalDetailEditor } from './components/PalDetailEditor';
import { AddPalModal } from './components/PalModals';
import { PlayersManagerView } from './components/PlayersManagerView';
import { EffigiesTab } from './components/PlayerTabs/EffigiesTab';
import { LoadoutTab } from './components/PlayerTabs/LoadoutTab';
import { MissionsTab } from './components/PlayerTabs/MissionsTab';
import { PalboxTab } from './components/PlayerTabs/PalboxTab';
import { TechnologiesTab } from './components/PlayerTabs/TechnologiesTab';
import { QuickPaletteModal } from './components/QuickPaletteModal';
import {
  DimensionPalStorageView,
  GlobalPalStorageView,
} from './components/StorageViews';
import { ToolsView } from './components/ToolsView';
import { WorldMap3DView } from './components/WorldMap3DView';
import {
  ACTIVE_SKILL_PRESETS,
  BASE_SQUAD_PRESETS,
  getEntitiesForGrantCategory,
  getPalXpForLevel,
  MAX_BOND,
  MAX_IV,
  MAX_LEVEL,
  MAX_RANK,
  MAX_SOULS,
  MAX_WORK_SUITABILITY,
  PASSIVE_PRESETS,
  PLAYER_STAT_PRESETS,
  resolveActiveSkills,
  resolvePassivesWithLucky,
} from './data/palworldData';
import type {
  ActiveSkillPreset,
  AppSection,
  BaseScopedApplyOptions,
  BulkEditOptions,
  BulkGrantCategory,
  BulkGrantOptions,
  GuildInfo,
  MultiSelectAddEntry,
  MultiSelectAddOptions,
  PalInstance,
  PassivePreset,
  PlayerEditorTab,
  PlayerProfile,
  PlayerStatPreset,
  SaveDiagnostic,
  SaveHealthStatus,
  SavePlatform,
  WorldBackupBundle,
  WorldSaveState,
} from './types/palstudio';
import type { SaveConflictReport } from './types/pendingChange';
import { computeWorldDiff, generateFreshGuid } from './utils/saveDiff';
import { safeLocalStorageGetJson, safeLocalStorageSetJson } from './utils/storageQuota';

const MAX_HISTORY = 40;
const THEME_KEY = 'palforge:theme';
const PASSIVE_PRESETS_KEY = 'palforge:passive_presets';
const ACTIVE_PRESETS_KEY = 'palforge:active_presets';
const PLAYER_PRESETS_KEY = 'palforge:player_presets';

function makeDefaultPal(
  entityId: string,
  ownerPlayerId: string,
  container: PalInstance['container'],
  slotIndex: number,
  opts?: { nickname?: string; baseIndex?: number },
): PalInstance {
  const meta = getEntityMeta(entityId);
  return {
    uid: generateFreshGuid(),
    entityId,
    nickname: opts?.nickname ?? '',
    level: 1,
    xp: 0,
    rank: 0,
    gender: 'Male',
    isAlpha: false,
    isLucky: false,
    hp: 100,
    maxHp: 100,
    hunger: 100,
    san: 100,
    friendship: 0,
    slotIndex,
    container,
    baseIndex: container === 'base' ? (opts?.baseIndex ?? 1) : undefined,
    ownerPlayerId,
    ivs: { hp: 50, attack: 50, defense: 50 },
    souls: { hp: 0, attack: 0, defense: 0, workSpeed: 0 },
    activeSkills: [],
    learnedSkills: [],
    passives: [],
    workOverrides: Object.fromEntries(
      Object.entries(meta.work).filter(([, v]) => (v ?? 0) > 0),
    ),
    upsCollectionIds: [],
  };
}

function nextFreeSlot(pals: PalInstance[], container: PalInstance['container'], baseIndex?: number): number {
  const used = new Set(
    pals
      .filter((p) => p.container === container && (container !== 'base' || (p.baseIndex ?? 1) === (baseIndex ?? 1)))
      .map((p) => p.slotIndex),
  );
  let i = 0;
  while (used.has(i)) i += 1;
  return i;
}

function triggerDownload(url: string, filename?: string): void {
  const a = document.createElement('a');
  a.href = url;
  if (filename) a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  triggerDownload(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function maxWorkMap(entityId: string): PalInstance['workOverrides'] {
  const meta = getEntityMeta(entityId);
  const out: PalInstance['workOverrides'] = {};
  for (const [k, v] of Object.entries(meta.work)) {
    if ((v ?? 0) > 0) {
      out[k as keyof PalInstance['workOverrides']] = MAX_WORK_SUITABILITY;
    }
  }
  return out;
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [activeSection, setActiveSection] = useState<AppSection>('home');
  const [editorTab, setEditorTab] = useState<PlayerEditorTab>('loadout');
  const [selectedPlatform, setSelectedPlatform] = useState<SavePlatform>('steam');
  const [saveHealth, setSaveHealth] = useState<SaveHealthStatus | null>(null);
  const [loadDiagnostic, setLoadDiagnostic] = useState<SaveDiagnostic | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('Loading save files via Python bridge…');

  const [world, setWorld] = useState<WorldSaveState | null>(null);
  const [baselineWorld, setBaselineWorld] = useState<WorldSaveState | null>(null);
  const [past, setPast] = useState<WorldSaveState[]>([]);
  const [future, setFuture] = useState<WorldSaveState[]>([]);

  const [activePlayerId, setActivePlayerId] = useState<string | null>(null);
  const [selectedPalUid, setSelectedPalUid] = useState<string | null>(null);
  const [copiedBuild, setCopiedBuild] = useState<PalInstance | null>(null);

  const [experimentalMode, setExperimentalMode] = useState(false);
  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const [saveMode, setSaveMode] = useState<'zip' | 'direct'>('zip');
  const [autoBackup, setAutoBackup] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [quickPaletteOpen, setQuickPaletteOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveErrorCode, setSaveErrorCode] = useState<string | null>(null);
  const [allowPlzFallback, setAllowPlzFallback] = useState(true);
  const [saveResult, setSaveResult] = useState<{
    ok: boolean;
    message: string;
    downloadUrl?: string;
    backupPath?: string;
  } | null>(null);

  const [conflictReport, setConflictReport] = useState<SaveConflictReport | null>(null);
  const [conflictChecking, setConflictChecking] = useState(false);
  const [focusBaseCoord, setFocusBaseCoord] = useState<{ wx: number; wy: number; label: string } | null>(null);
  const [guildAddPalModal, setGuildAddPalModal] = useState<{ open: boolean; baseIndex: number }>({
    open: false,
    baseIndex: 1,
  });

  const [passivePresets, setPassivePresets] = useState<PassivePreset[]>(() => {
    const saved = safeLocalStorageGetJson<PassivePreset[]>(PASSIVE_PRESETS_KEY, []);
    return Array.isArray(saved) && saved.length > 0 ? saved : PASSIVE_PRESETS;
  });
  const [activePresets, setActivePresets] = useState<ActiveSkillPreset[]>(() => {
    const saved = safeLocalStorageGetJson<ActiveSkillPreset[]>(ACTIVE_PRESETS_KEY, []);
    return Array.isArray(saved) && saved.length > 0 ? saved : ACTIVE_SKILL_PRESETS;
  });
  const [playerPresets, setPlayerPresets] = useState<PlayerStatPreset[]>(() => {
    const saved = safeLocalStorageGetJson<PlayerStatPreset[]>(PLAYER_PRESETS_KEY, []);
    return Array.isArray(saved) && saved.length > 0 ? saved : PLAYER_STAT_PRESETS;
  });

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    let active = true;
    void getSaveHealth().then((health) => {
      if (active) setSaveHealth(health);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const persistPassivePresets = (next: PassivePreset[]) => {
    setPassivePresets(next);
    safeLocalStorageSetJson(PASSIVE_PRESETS_KEY, next);
  };
  const persistActivePresets = (next: ActiveSkillPreset[]) => {
    setActivePresets(next);
    safeLocalStorageSetJson(ACTIVE_PRESETS_KEY, next);
  };
  const persistPlayerPresets = (next: PlayerStatPreset[]) => {
    setPlayerPresets(next);
    safeLocalStorageSetJson(PLAYER_PRESETS_KEY, next);
  };

  const applyWorldMutation = useCallback(
    (updater: (prev: WorldSaveState) => WorldSaveState) => {
      if (readOnlyMode) {
        notify('Read-Only / Dry-Run Mode active — disable it to apply edits.');
        return;
      }
      setWorld((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (next === prev) return prev;
        setPast((h) => [...h.slice(-(MAX_HISTORY - 1)), prev]);
        setFuture([]);
        return next;
      });
    },
    [readOnlyMode, notify],
  );

  const replaceWorldFromServer = useCallback((nextWorld: WorldSaveState) => {
    setWorld((prev) => {
      const merged: WorldSaveState = prev
        ? {
            ...nextWorld,
            sessionId: nextWorld.sessionId ?? prev.sessionId,
            saveOrigin: nextWorld.saveOrigin ?? prev.saveOrigin,
            backupPath: nextWorld.backupPath ?? prev.backupPath,
            globalStoragePath: nextWorld.globalStoragePath ?? prev.globalStoragePath,
          }
        : nextWorld;
      setBaselineWorld(merged);
      setPast([]);
      setFuture([]);
      setActivePlayerId((cur) =>
        cur && merged.players.some((p) => p.id === cur) ? cur : (merged.players[0]?.id ?? null),
      );
      return merged;
    });
  }, []);

  const handleUndo = useCallback(() => {
    if (past.length === 0 || !world) return;
    const prev = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [world, ...f.slice(0, MAX_HISTORY - 1)]);
    setWorld(prev);
  }, [past, world]);

  const handleRedo = useCallback(() => {
    if (future.length === 0 || !world) return;
    const next = future[0];
    setFuture((f) => f.slice(1));
    setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), world]);
    setWorld(next);
  }, [future, world]);

  const loadIntoWorkspace = (loaded: WorldSaveState) => {
    setWorld(loaded);
    setBaselineWorld(loaded);
    setPast([]);
    setFuture([]);
    setConflictReport(null);
    setSelectedPalUid(null);
    setActivePlayerId(loaded.players[0]?.id ?? null);
    setSaveMode(loaded.saveOrigin === 'folder' ? 'direct' : 'zip');
    setActiveSection(loaded.players.length > 0 ? 'editor' : 'gps');
    setEditorTab('loadout');
    setAllowPlzFallback(true);
    setSaveError(null);
    setSaveErrorCode(null);
    setSaveResult(null);
  };

  const handleOpenFolder = async (folderPath: string, platform: SavePlatform) => {
    setLoading(true);
    setLoadingLabel(`Opening ${folderPath}…`);
    setLoadDiagnostic(null);
    try {
      const res = await loadSaveFolder(folderPath, platform);
      if (!res.ok) {
        setLoadDiagnostic({ code: res.code, message: res.error, details: res.details });
        return;
      }
      loadIntoWorkspace(res.world);
      notify(`Loaded "${res.world.worldName}" (${res.world.players.length} players, ${res.world.pals.length} pals).`);
    } catch (err) {
      setLoadDiagnostic({
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Failed opening save folder.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleUploadFiles = async (files: File[], platform: SavePlatform) => {
    setLoading(true);
    setLoadingLabel(`Uploading ${files.length} save file${files.length === 1 ? '' : 's'}…`);
    setLoadDiagnostic(null);
    try {
      const res = await uploadSaveFiles(files, platform, (pct, detail) => {
        if (pct >= 100) {
          setLoadingLabel(detail || 'Parsing save files via Python bridge…');
        } else {
          setLoadingLabel(
            `Uploading save files… ${pct}%${detail ? ` (${detail})` : ''}`,
          );
        }
      });
      if (!res.ok) {
        setLoadDiagnostic({ code: res.code, message: res.error, details: res.details });
        return;
      }
      loadIntoWorkspace(res.world);
      notify(`Loaded "${res.world.worldName}" (${res.world.players.length} players, ${res.world.pals.length} pals).`);
    } catch (err) {
      setLoadDiagnostic({
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Failed uploading save files.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleAttachPlayerFiles = async (files: File[]) => {
    if (!world?.sessionId) {
      notify('Load a save session before attaching Players/*.sav files.');
      return;
    }
    setLoading(true);
    setLoadingLabel(`Attaching ${files.length} player save file${files.length === 1 ? '' : 's'}…`);
    try {
      const res = await attachPlayerFiles(world.sessionId, files, world.platform);
      if (!res.ok) {
        notify(res.error);
        return;
      }
      replaceWorldFromServer(res.world);
      notify(`Attached ${files.length} player file${files.length === 1 ? '' : 's'} and reloaded save.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed attaching player save files.');
    } finally {
      setLoading(false);
    }
  };

  const handleCheckConflict = useCallback(async () => {
    if (!world?.sessionId) return;
    setConflictChecking(true);
    try {
      const res = await checkSaveConflict(world.sessionId);
      setConflictReport({
        hasConflict: Boolean(res.hasConflict),
        checkedAt: res.checkedAt,
        changedFiles: res.changedFiles ?? [],
      });
      if (res.hasConflict) {
        notify(`External modification detected on ${res.changedFiles.length} file(s).`);
      } else {
        notify('No external save file conflicts detected.');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Conflict check failed.');
    } finally {
      setConflictChecking(false);
    }
  }, [world?.sessionId, notify]);

  const handleExportBackupJson = () => {
    if (!world) return;
    const bundle: WorldBackupBundle = {
      version: 1,
      exportedAt: new Date().toISOString(),
      world,
      playerPresets,
      passivePresets,
      activePresets,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const safeName = (world.worldName || 'palforge-world').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase();
    triggerBlobDownload(blob, `${safeName}-backup.json`);
    notify('Exported JSON workspace backup.');
  };

  const handleImportBackupJson = (rawJson: string) => {
    try {
      const parsed = JSON.parse(rawJson) as Partial<WorldBackupBundle> & Partial<WorldSaveState>;
      const nextWorld =
        parsed.world && Array.isArray(parsed.world.players)
          ? parsed.world
          : Array.isArray(parsed.players) && Array.isArray(parsed.pals)
            ? (parsed as WorldSaveState)
            : null;
      if (!nextWorld) {
        notify('Selected JSON file is not a valid PalForge backup.');
        return;
      }
      loadIntoWorkspace({ ...nextWorld, saveOrigin: 'backup' });
      if (Array.isArray(parsed.playerPresets) && parsed.playerPresets.length > 0) {
        persistPlayerPresets(parsed.playerPresets);
      }
      if (Array.isArray(parsed.passivePresets) && parsed.passivePresets.length > 0) {
        persistPassivePresets(parsed.passivePresets);
      }
      if (Array.isArray(parsed.activePresets) && parsed.activePresets.length > 0) {
        persistActivePresets(parsed.activePresets);
      }
      notify(`Restored JSON backup "${nextWorld.worldName}".`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not parse backup JSON.');
    }
  };

  const handleCommitSave = async (opts?: { forcePlzFallback?: boolean }) => {
    if (!world) return;
    if (readOnlyMode) {
      setSaveError('Read-Only / Dry-Run Mode is active. Disable it to write files to disk.');
      return;
    }
    if (!world.sessionId) {
      handleExportBackupJson();
      return;
    }
    setSaveBusy(true);
    setSaveError(null);
    setSaveErrorCode(null);
    setSaveResult(null);
    try {
      const useFallback = opts?.forcePlzFallback ?? allowPlzFallback;
      const res = await saveWorldChanges(
        world.sessionId,
        { ...world, experimentalMode },
        {
          autoBackup,
          directWrite: saveMode === 'direct' && world.saveOrigin === 'folder',
          allowPlzFallback: useFallback,
        },
      );
      if (!res.ok) {
        setSaveError(res.error);
        setSaveErrorCode(res.code ?? null);
        return;
      }
      setBaselineWorld(world);
      setPast([]);
      setFuture([]);
      const downloadUrl = res.downloadUrl ? resolveDownloadUrl(res.downloadUrl) : undefined;
      const modifiedCount = res.modifiedFiles?.length ?? 0;
      const message = res.directWritten
        ? `Saved ${modifiedCount} file(s) directly with .bak backups.`
        : `Packaged ${modifiedCount} file(s) cleanly. Ready to download.`;
      setSaveResult({
        ok: true,
        message,
        downloadUrl,
        backupPath: res.backupPath,
      });
      notify(message);
      if (downloadUrl) {
        try {
          await downloadSessionArchive(downloadUrl, (pct) => {
            if (pct > 0 && pct < 100) {
              notify(`Downloading save archive… ${pct}%`);
            }
          });
        } catch (dlErr) {
          setSaveError(dlErr instanceof Error ? dlErr.message : 'Failed downloading edited save archive.');
        }
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaveBusy(false);
    }
  };

  const worldDiff = useMemo(() => {
    if (!world || !baselineWorld) {
      return {
        count: 0,
        changes: [],
        addedPals: 0,
        removedPals: 0,
        modifiedPals: 0,
        modifiedPlayers: 0,
      };
    }
    return computeWorldDiff(baselineWorld, world);
  }, [baselineWorld, world]);

  const activePlayer = useMemo(() => {
    if (!world) return undefined;
    return world.players.find((p) => p.id === activePlayerId) ?? world.players[0];
  }, [world, activePlayerId]);

  const selectedPal = useMemo(() => {
    if (!world || !selectedPalUid) return null;
    return world.pals.find((p) => p.uid === selectedPalUid) ?? null;
  }, [world, selectedPalUid]);

  const allBases = useMemo<GuildInfo['bases']>(() => {
    if (!world) return [];
    return world.guilds.flatMap((g) => g.bases ?? []);
  }, [world]);

  const palCountsByPlayer = useMemo(() => {
    const out: Record<string, number> = {};
    if (!world) return out;
    for (const p of world.pals) {
      if (p.ownerPlayerId) {
        out[p.ownerPlayerId] = (out[p.ownerPlayerId] ?? 0) + 1;
      }
    }
    return out;
  }, [world]);

  const accuracyLabel = useMemo(() => {
    if (!world) return null;
    const acc = computeAccuracyCounts(world);
    return `${acc.players}P · ${acc.bases}B · ${acc.pals} Pals`;
  }, [world]);

  const handleUpdatePlayer = (next: PlayerProfile) => {
    applyWorldMutation((prev) => ({
      ...prev,
      players: prev.players.map((p) => (p.id === next.id ? next : p)),
    }));
  };

  const handleAddPal = (
    entityId: string,
    nickname: string,
    slotIndex: number | null,
    target?: { container: 'party' | 'palbox' | 'base'; baseIndex?: number },
  ) => {
    if (!world || !activePlayer) return;
    const container = target?.container ?? 'palbox';
    const baseIndex = target?.baseIndex;
    applyWorldMutation((prev) => {
      const slot = slotIndex ?? nextFreeSlot(prev.pals, container, baseIndex);
      const created = makeDefaultPal(entityId, activePlayer.id, container, slot, {
        nickname,
        baseIndex,
      });
      return { ...prev, pals: [...prev.pals, created] };
    });
    notify(`Added ${getEntityMeta(entityId).name} to ${container}.`);
  };

  const handleAddMultiplePals = (entries: MultiSelectAddEntry[], options: MultiSelectAddOptions) => {
    if (!world || !activePlayer) return;
    applyWorldMutation((prev) => {
      const added: PalInstance[] = [];
      let working = prev.pals;
      for (const entry of entries) {
        const qty = Math.max(1, Math.min(50, Math.round(entry.quantity || 1)));
        const meta = getEntityMeta(entry.entityId);
        for (let i = 0; i < qty; i += 1) {
          const slot = nextFreeSlot(working, options.targetContainer, options.targetBaseIndex);
          const basePal = makeDefaultPal(entry.entityId, activePlayer.id, options.targetContainer, slot, {
            baseIndex: options.targetBaseIndex,
          });
          const passives = resolvePassivesWithLucky(
            options.passivePresetId || null,
            Boolean(options.lucky && options.includeLuckyPassive),
            passivePresets,
          ).passives;
          const skills = options.activeSkillPresetId
            ? resolveActiveSkills(options.activeSkillPresetId, meta.elements, activePresets)
            : [];
          const nextPal: PalInstance = {
            ...basePal,
            gender: options.gender === 'auto' ? (i % 2 === 0 ? 'Male' : 'Female') : options.gender,
            isAlpha: options.forceAlpha,
            isLucky: options.lucky,
            isAwakened: options.awakened,
            level: options.maxLevel ? MAX_LEVEL : basePal.level,
            xp: options.maxLevel ? getPalXpForLevel(MAX_LEVEL, MAX_LEVEL) : basePal.xp,
            friendship: options.maxBond ? MAX_BOND : basePal.friendship,
            rank: options.maxLevel ? MAX_RANK : basePal.rank,
            workOverrides: options.maxWork ? maxWorkMap(entry.entityId) : basePal.workOverrides,
            passives,
            activeSkills: skills.slice(0, 3),
            learnedSkills: skills,
          };
          added.push(nextPal);
          working = [...working, nextPal];
        }
      }
      return { ...prev, pals: working };
    });
    notify(`Added ${entries.reduce((s, e) => s + Math.max(1, e.quantity || 1), 0)} Pal(s) to ${options.targetContainer}.`);
  };

  const handleBulkGrant = (category: BulkGrantCategory, options: BulkGrantOptions) => {
    const entities = getEntitiesForGrantCategory(category, experimentalMode);
    if (entities.length === 0) return;
    handleAddMultiplePals(
      entities.map((e) => ({ entityId: e.id, quantity: 1 })),
      {
        ...options,
        targetContainer: activeSection === 'gps' ? 'global' : 'palbox',
        gender: 'auto',
      },
    );
  };

  const handleBulkEdit = (uids: string[], options: BulkEditOptions) => {
    const set = new Set(uids);
    applyWorldMutation((prev) => ({
      ...prev,
      pals: prev.pals.map((pal) => {
        if (!set.has(pal.uid)) return pal;
        let next = { ...pal };
        if (options.setAwakened !== 'keep') next.isAwakened = options.setAwakened === 'on';
        if (options.setAlpha !== 'keep') next.isAlpha = options.setAlpha === 'on';
        if (options.setLucky !== 'keep') next.isLucky = options.setLucky === 'on';
        if (options.maxLevel) {
          next.level = MAX_LEVEL;
          next.xp = getPalXpForLevel(MAX_LEVEL, MAX_LEVEL);
        }
        if (options.maxBond) next.friendship = MAX_BOND;
        if (options.maxWork) next.workOverrides = maxWorkMap(next.entityId);
        if (options.maxIvsOnly) next.ivs = { hp: MAX_IV, attack: MAX_IV, defense: MAX_IV };
        if (options.maxRankOnly) next.rank = MAX_RANK;
        if (options.applyPassives && options.passivePresetId) {
          next.passives = resolvePassivesWithLucky(
            options.passivePresetId,
            Boolean(next.isLucky && options.includeLuckyPassive),
            passivePresets,
          ).passives;
        }
        if (options.applyActiveSkills && options.activeSkillPresetId) {
          const skills = resolveActiveSkills(
            options.activeSkillPresetId,
            getEntityMeta(next.entityId).elements,
            activePresets,
          );
          next.activeSkills = skills.slice(0, 3);
          next.learnedSkills = [...new Set([...next.learnedSkills, ...skills])];
        }
        return next;
      }),
    }));
    notify(`Updated ${uids.length} Pal(s).`);
  };

  const handleTransferPals = (
    uids: string[],
    target: 'party' | 'palbox' | 'base' | 'global' | 'dimension',
    mode: 'copy' | 'move',
    baseIndex?: number,
  ) => {
    const uidSet = new Set(uids);
    applyWorldMutation((prev) => {
      let nextPals = [...prev.pals];
      if (mode === 'copy') {
        const copies: PalInstance[] = [];
        for (const p of prev.pals) {
          if (!uidSet.has(p.uid)) continue;
          const slot = nextFreeSlot([...nextPals, ...copies], target, baseIndex);
          copies.push({
            ...p,
            uid: generateFreshGuid(),
            container: target,
            slotIndex: slot,
            baseIndex: target === 'base' ? (baseIndex ?? 1) : undefined,
          });
        }
        nextPals = [...nextPals, ...copies];
      } else {
        const working = nextPals.filter((p) => !uidSet.has(p.uid));
        for (const p of nextPals) {
          if (!uidSet.has(p.uid)) continue;
          const slot = nextFreeSlot(working, target, baseIndex);
          working.push({
            ...p,
            container: target,
            slotIndex: slot,
            baseIndex: target === 'base' ? (baseIndex ?? 1) : undefined,
          });
        }
        nextPals = working;
      }
      return { ...prev, pals: nextPals };
    });
    notify(`${mode === 'copy' ? 'Copied' : 'Moved'} ${uids.length} Pal(s) to ${target}.`);
  };

  const handleDeployBaseSquad = (
    baseIndex: number,
    squadId: string,
    passivePresetId: string,
    toggles: Pick<BaseScopedApplyOptions, 'setLucky' | 'setAlpha' | 'setAwakened' | 'maxLevel' | 'maxWork'>,
  ) => {
    const squad = BASE_SQUAD_PRESETS.find((s) => s.id === squadId);
    if (!squad) return;
    handleAddMultiplePals(
      squad.entityIds.map((entityId) => ({ entityId, quantity: 1 })),
      {
        awakened: toggles.setAwakened === 'on',
        forceAlpha: toggles.setAlpha === 'on',
        lucky: toggles.setLucky === 'on',
        includeLuckyPassive: toggles.setLucky === 'on',
        maxLevel: toggles.maxLevel,
        maxBond: toggles.maxLevel,
        maxWork: toggles.maxWork,
        passivePresetId: passivePresetId || squad.recommendedPassivePresetId,
        activeSkillPresetId: null,
        targetContainer: 'base',
        targetBaseIndex: baseIndex,
        gender: 'auto',
      },
    );
  };

  const handleApplyBasePresetAndToggles = (options: BaseScopedApplyOptions) => {
    if (!world) return;
    const baseWorkerUids = world.pals
      .filter((p) => p.container === 'base' && (p.baseIndex ?? 1) === options.baseIndex)
      .map((p) => p.uid);
    handleBulkEdit(baseWorkerUids, {
      applyPassives: Boolean(options.passivePresetId),
      passivePresetId: options.passivePresetId,
      applyActiveSkills: false,
      activeSkillPresetId: null,
      setAwakened: options.setAwakened,
      setAlpha: options.setAlpha,
      setLucky: options.setLucky,
      includeLuckyPassive: options.setLucky === 'on',
      maxLevel: options.maxLevel,
      maxBond: options.maxLevel,
      maxWork: options.maxWork,
    });
  };

  const handleMaxAllBaseWorkers = (
    baseIndex: number,
    toggles: Pick<BaseScopedApplyOptions, 'setLucky' | 'setAlpha' | 'setAwakened'>,
  ) => {
    if (!world) return;
    const uids = world.pals
      .filter((p) => p.container === 'base' && (p.baseIndex ?? 1) === baseIndex)
      .map((p) => p.uid);
    handleBulkEdit(uids, {
      applyPassives: false,
      passivePresetId: null,
      applyActiveSkills: false,
      activeSkillPresetId: null,
      setAwakened: toggles.setAwakened,
      setAlpha: toggles.setAlpha,
      setLucky: toggles.setLucky,
      includeLuckyPassive: false,
      maxLevel: true,
      maxBond: true,
      maxWork: true,
      maxIvsOnly: true,
      maxRankOnly: true,
    });
  };

  const handleToggleBaseWorkerFlag = (
    uid: string,
    flag: 'lucky' | 'alpha' | 'awakened' | 'max_work' | 'heal',
  ) => {
    applyWorldMutation((prev) => ({
      ...prev,
      pals: prev.pals.map((p) => {
        if (p.uid !== uid) return p;
        if (flag === 'lucky') return { ...p, isLucky: !p.isLucky };
        if (flag === 'alpha') return { ...p, isAlpha: !p.isAlpha };
        if (flag === 'awakened') return { ...p, isAwakened: !p.isAwakened };
        if (flag === 'max_work') return { ...p, workOverrides: maxWorkMap(p.entityId) };
        return { ...p, hp: p.maxHp, hunger: 100, san: 100 };
      }),
    }));
  };

  const handleBulkHeal = (uids: string[]) => {
    const set = new Set(uids);
    applyWorldMutation((prev) => ({
      ...prev,
      pals: prev.pals.map((p) =>
        set.has(p.uid) ? { ...p, hp: p.maxHp, hunger: 100, san: 100 } : p,
      ),
    }));
    notify(`Healed ${uids.length} Pal(s).`);
  };

  const handleBulkDelete = (uids: string[]) => {
    const set = new Set(uids);
    applyWorldMutation((prev) => ({
      ...prev,
      pals: prev.pals.filter((p) => !set.has(p.uid)),
    }));
    if (selectedPalUid && set.has(selectedPalUid)) {
      setSelectedPalUid(null);
    }
    notify(`Removed ${uids.length} Pal(s).`);
  };

  const handleImportGlobalStorage = async (opts: {
    file?: File;
    filePath?: string;
    mode: 'merge' | 'replace';
  }) => {
    const res = await importGlobalStorageSav({ file: opts.file, filePath: opts.filePath });
    if (!res.ok) {
      notify(res.error);
      return;
    }
    const incoming = res.pals.map((p) => ({
      ...p,
      container: 'global' as const,
      uid: p.uid || generateFreshGuid(),
    }));
    applyWorldMutation((prev) => {
      const existing = opts.mode === 'replace' ? prev.pals.filter((p) => p.container !== 'global') : prev.pals;
      return {
        ...prev,
        gpsSessionId: res.gpsSessionId ?? prev.gpsSessionId,
        hasGlobalStorage: true,
        pals: [...existing, ...incoming],
      };
    });
    notify(`Imported ${incoming.length} Global Pal(s) (${opts.mode}).`);
  };

  const handleExportGlobalStorageSav = async () => {
    if (!world) return;
    const globalPals = world.pals.filter((p) => p.container === 'global');
    const resp = await exportGlobalStorageSav({
      pals: globalPals,
      sessionId: world.sessionId,
      gpsSessionId: world.gpsSessionId,
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      notify(err.error || 'Failed exporting GlobalPalStorage.sav.');
      return;
    }
    const blob = await resp.blob();
    triggerBlobDownload(blob, 'GlobalPalStorage.sav');
    notify('Downloaded GlobalPalStorage.sav.');
  };

  const handleExportGlobalStorageJson = () => {
    if (!world) return;
    const globalPals = world.pals.filter((p) => p.container === 'global');
    const blob = new Blob([JSON.stringify({ pals: globalPals }, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, 'global-pal-storage.json');
    notify(`Exported ${globalPals.length} Global Pal(s) to JSON.`);
  };

  const renderMainContent = () => {
    if (loading) {
      return <SaveLoadingView label={loadingLabel} />;
    }

    switch (activeSection) {
      case 'home':
        return (
          <PlatformSelectView
            selectedPlatform={selectedPlatform}
            onChangePlatform={setSelectedPlatform}
            onOpenFolder={(p, plat) => void handleOpenFolder(p, plat)}
            onUploadSaveFiles={(files, plat) => void handleUploadFiles(files, plat)}
            onImportBackupJson={handleImportBackupJson}
            onDismissDiagnostic={() => setLoadDiagnostic(null)}
            saveHealth={saveHealth}
            loadDiagnostic={loadDiagnostic}
          />
        );

      case 'players':
        if (!world) {
          return (
            <NoSaveLoadedView
              onOpenPlatformSelect={() => setActiveSection('home')}
              onImportBackupJson={handleImportBackupJson}
            />
          );
        }
        return (
          <PlayersManagerView
            world={world}
            activePlayerId={activePlayer?.id ?? null}
            readOnlyMode={readOnlyMode}
            onSelectPlayerForEdit={(id) => {
              setActivePlayerId(id);
              setActiveSection('editor');
            }}
            onUpdateWorld={applyWorldMutation}
            onWorldReplaced={replaceWorldFromServer}
            onNotify={notify}
          />
        );

      case 'editor':
        if (!world || !activePlayer) {
          return (
            <NoSaveLoadedView
              onOpenPlatformSelect={() => setActiveSection('home')}
              onImportBackupJson={handleImportBackupJson}
            />
          );
        }
        return (
          <div className="mx-auto max-w-[1440px] space-y-4 px-4 py-4 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white/95 px-4 py-2.5 dark:border-[#232938] dark:bg-[#11151e]/95">
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    ['loadout', 'Player & Loadout'],
                    ['palbox', 'Palbox'],
                    ['technologies', 'Technologies'],
                    ['dimension', 'Dimension'],
                    ['effigies', 'Effigies'],
                    ['missions', 'Missions'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setEditorTab(id)}
                    className={`h-8 rounded-md px-3 text-xs font-semibold transition-colors ${
                      editorTab === id
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1b2232]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {world.players.length > 1 && (
                <select
                  value={activePlayer.id}
                  onChange={(e) => setActivePlayerId(e.target.value)}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#2d3548] dark:bg-[#0d111a]"
                >
                  {world.players.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {pl.name} (Lv.{pl.level})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {editorTab === 'palbox' && (
              <PalboxTab
                pals={world.pals.filter(
                  (p) =>
                    !p.archived &&
                    p.container !== 'global' &&
                    p.container !== 'dimension' &&
                    (!p.ownerPlayerId || p.ownerPlayerId === activePlayer.id || p.container === 'base'),
                )}
                palboxCapacity={world.palboxCapacity}
                experimentalMode={experimentalMode}
                bases={allBases}
                passivePresets={passivePresets}
                activePresets={activePresets}
                onUpsertPassivePreset={(p) =>
                  persistPassivePresets([p, ...passivePresets.filter((x) => x.id !== p.id)])
                }
                onDeletePassivePreset={(id) =>
                  persistPassivePresets(passivePresets.filter((x) => x.id !== id))
                }
                onResetPassivePresets={() => persistPassivePresets(PASSIVE_PRESETS)}
                onUpsertActivePreset={(p) =>
                  persistActivePresets([p, ...activePresets.filter((x) => x.id !== p.id)])
                }
                onDeleteActivePreset={(id) =>
                  persistActivePresets(activePresets.filter((x) => x.id !== id))
                }
                onResetActivePresets={() => persistActivePresets(ACTIVE_SKILL_PRESETS)}
                onSelectPal={setSelectedPalUid}
                onAddPal={handleAddPal}
                onAddMultiplePals={handleAddMultiplePals}
                onBulkGrant={handleBulkGrant}
                onBulkEdit={handleBulkEdit}
                onExpandPalbox={() =>
                  applyWorldMutation((prev) => ({ ...prev, palboxCapacity: prev.palboxCapacity + 30 }))
                }
                onTransferPals={handleTransferPals}
                onDeployBaseSquad={handleDeployBaseSquad}
                onApplyBasePresetAndToggles={handleApplyBasePresetAndToggles}
                onMaxAllBaseWorkers={handleMaxAllBaseWorkers}
                onToggleBaseWorkerFlag={handleToggleBaseWorkerFlag}
                onBulkHeal={handleBulkHeal}
                onBulkDelete={handleBulkDelete}
                onImportSharedPals={(imported) => {
                  applyWorldMutation((prev) => ({
                    ...prev,
                    pals: [
                      ...prev.pals,
                      ...imported.map((p) => ({
                        ...p,
                        uid: generateFreshGuid(),
                        ownerPlayerId: activePlayer.id,
                        container: 'palbox' as const,
                        slotIndex: nextFreeSlot(prev.pals, 'palbox'),
                      })),
                    ],
                  }));
                  notify(`Imported ${imported.length} Pal(s).`);
                }}
                onAddMissingSpecies={(ids) =>
                  handleAddMultiplePals(
                    ids.map((entityId) => ({ entityId, quantity: 1 })),
                    {
                      awakened: false,
                      forceAlpha: false,
                      lucky: false,
                      includeLuckyPassive: false,
                      maxLevel: false,
                      maxBond: false,
                      maxWork: false,
                      passivePresetId: null,
                      activeSkillPresetId: null,
                      targetContainer: 'palbox',
                      gender: 'auto',
                    },
                  )
                }
              />
            )}

            {editorTab === 'loadout' && (
              <LoadoutTab
                player={activePlayer}
                experimentalMode={experimentalMode}
                onUpdatePlayer={handleUpdatePlayer}
                playerPresets={playerPresets}
                onChangePlayerPresets={persistPlayerPresets}
                onNotify={notify}
              />
            )}

            {editorTab === 'technologies' && (
              <TechnologiesTab
                player={activePlayer}
                onUpdatePlayer={handleUpdatePlayer}
                onAttachPlayerFiles={(files) => void handleAttachPlayerFiles(files)}
              />
            )}

            {editorTab === 'dimension' && (
              <DimensionPalStorageView
                pals={world.pals.filter((p) => p.container === 'dimension' && !p.archived)}
                bases={allBases}
                hasDps={Boolean(world.hasDps)}
                dpsFiles={world.dpsFiles}
                experimentalMode={experimentalMode}
                palboxCapacity={world.palboxCapacity}
                passivePresets={passivePresets}
                activePresets={activePresets}
                onSelectPal={setSelectedPalUid}
                onTransferPals={handleTransferPals}
                onBulkDelete={handleBulkDelete}
                onBulkEdit={handleBulkEdit}
                onAddMultiplePals={handleAddMultiplePals}
              />
            )}

            {editorTab === 'effigies' && (
              <EffigiesTab
                player={activePlayer}
                predatesEffigyTypes={world.predatesEffigyTypes}
                onUpdatePlayer={handleUpdatePlayer}
                onNotify={notify}
                onAttachPlayerFiles={(files) => void handleAttachPlayerFiles(files)}
              />
            )}

            {editorTab === 'missions' && (
              <MissionsTab
                player={activePlayer}
                onUpdateMissions={(completedIds, orderedIds) =>
                  handleUpdatePlayer({
                    ...activePlayer,
                    completedMissionIds: completedIds,
                    orderedMissionIds: orderedIds,
                  })
                }
              />
            )}
          </div>
        );

      case 'gps':
        return (
          <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
            <GlobalPalStorageView
              pals={world?.pals.filter((p) => p.container === 'global' && !p.archived) ?? []}
              bases={allBases}
              hasLinkedGpsSav={Boolean(world?.globalStoragePath || world?.gpsSessionId)}
              experimentalMode={experimentalMode}
              palboxCapacity={world?.palboxCapacity ?? 960}
              passivePresets={passivePresets}
              activePresets={activePresets}
              onSelectPal={setSelectedPalUid}
              onTransferPals={handleTransferPals}
              onBulkDelete={handleBulkDelete}
              onBulkEdit={handleBulkEdit}
              onAddMultiplePals={handleAddMultiplePals}
              onBulkGrant={handleBulkGrant}
              onImportGlobalStorage={handleImportGlobalStorage}
              onExportGlobalStorageSav={handleExportGlobalStorageSav}
              onExportGlobalStorageJson={handleExportGlobalStorageJson}
            />
          </div>
        );

      case 'guild':
        if (!world) {
          return (
            <NoSaveLoadedView
              onOpenPlatformSelect={() => setActiveSection('home')}
              onImportBackupJson={handleImportBackupJson}
            />
          );
        }
        return (
          <GuildView
            world={world}
            onUpdateWorld={applyWorldMutation}
            onSelectPal={setSelectedPalUid}
            onAddPalToBase={(baseIndex) => setGuildAddPalModal({ open: true, baseIndex })}
            onViewBaseOnMap={(coord) => {
              setFocusBaseCoord(coord);
              setActiveSection('map');
            }}
            onOpenPlayer={(playerUid) => {
              const found = world.players.find(
                (p) => p.playerUid.toLowerCase() === playerUid.toLowerCase() || p.id === playerUid,
              );
              if (found) {
                setActivePlayerId(found.id);
                setActiveSection('editor');
              }
            }}
            onNotify={notify}
          />
        );

      case 'map':
        return (
          <WorldMap3DView
            world={world}
            readOnlyMode={readOnlyMode}
            allowPlzFallback={allowPlzFallback}
            focusBaseCoord={focusBaseCoord}
            onClearFocus={() => setFocusBaseCoord(null)}
            onOpenGuild={() => setActiveSection('guild')}
            onUpdateWorld={applyWorldMutation}
            onNotify={notify}
          />
        );

      case 'breeding':
        return (
          <BreedingView
            pals={world?.pals ?? []}
            hasSave={Boolean(world)}
            readOnlyMode={readOnlyMode}
            onSelectPal={setSelectedPalUid}
            onUpdatePal={(uid, patch, desc) => {
              applyWorldMutation((prev) => ({
                ...prev,
                pals: prev.pals.map((p) => (p.uid === uid ? { ...p, ...patch } : p)),
              }));
              if (desc) notify(desc);
            }}
            onBatchNormalizeIvs={(uids, targetIvs) => {
              const set = new Set(uids);
              applyWorldMutation((prev) => ({
                ...prev,
                pals: prev.pals.map((p) => (set.has(p.uid) ? { ...p, ivs: { ...targetIvs } } : p)),
              }));
              notify(`Updated IVs for ${uids.length} Pal(s).`);
            }}
          />
        );

      case 'tools':
        return (
          <ToolsView
            world={world}
            activePlayer={activePlayer}
            readOnlyMode={readOnlyMode}
            onWorldReplaced={replaceWorldFromServer}
            onNotify={notify}
          />
        );

      case 'integrity':
        return (
          <IntegrityView
            sessionId={world?.sessionId ?? undefined}
            pals={world?.pals ?? []}
            readOnlyMode={readOnlyMode}
            onWorldUpdated={(next) => {
              if (next && typeof next === 'object') {
                replaceWorldFromServer(next as WorldSaveState);
              }
            }}
            onSelectPal={setSelectedPalUid}
            onQuarantinePals={(uids) => {
              const set = new Set(uids);
              applyWorldMutation((prev) => ({
                ...prev,
                pals: prev.pals.map((p) => (set.has(p.uid) ? { ...p, archived: true } : p)),
              }));
            }}
            onRestorePals={(uids) => {
              const set = new Set(uids);
              applyWorldMutation((prev) => ({
                ...prev,
                pals: prev.pals.map((p) => (set.has(p.uid) ? { ...p, archived: false } : p)),
              }));
            }}
            onPurgeQuarantine={handleBulkDelete}
          />
        );

      case 'settings':
        return (
          <SettingsView
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            experimentalMode={experimentalMode}
            onToggleExperimentalMode={() => setExperimentalMode((v) => !v)}
            saveMode={saveMode}
            onChangeSaveMode={setSaveMode}
            autoBackup={autoBackup}
            onChangeAutoBackup={setAutoBackup}
            onCloseSave={() => {
              setWorld(null);
              setBaselineWorld(null);
              setPast([]);
              setFuture([]);
              setSelectedPalUid(null);
              setActivePlayerId(null);
              setActiveSection('home');
            }}
            hasWorld={Boolean(world)}
            saveHealth={saveHealth}
            onExportBackupJson={handleExportBackupJson}
            onImportBackupJson={handleImportBackupJson}
          />
        );
    }
  };

  return (
    <AppShell
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      savePath={world?.savePath ?? null}
      unsavedChanges={worldDiff.count}
      onSaveChanges={() => {
        setSaveError(null);
        setSaveErrorCode(null);
        setSaveResult(null);
        setSaveModalOpen(true);
      }}
      canUndo={past.length > 0}
      canRedo={future.length > 0}
      onUndo={handleUndo}
      onRedo={handleRedo}
      readOnlyMode={readOnlyMode}
      onToggleReadOnly={() => setReadOnlyMode((v) => !v)}
      theme={theme}
      onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      onOpenAbout={() => setAboutOpen(true)}
      onOpenQuickPalette={() => setQuickPaletteOpen(true)}
      conflictCount={conflictReport?.hasConflict ? conflictReport.changedFiles.length : 0}
      onCheckConflict={() => void handleCheckConflict()}
      accuracyLabel={accuracyLabel}
      inspectorOpen={inspectorOpen}
      onToggleInspector={() => setInspectorOpen((v) => !v)}
      players={world?.players ?? []}
      activePlayerId={activePlayer?.id ?? null}
      palCountsByPlayer={palCountsByPlayer}
      onSelectPlayer={(id) => {
        setActivePlayerId(id);
        setActiveSection('editor');
      }}
      inspectorContent={
        <InspectorDrawer
          world={world}
          activePlayer={activePlayer}
          selectedPal={selectedPal}
          worldDiff={worldDiff}
          conflictReport={conflictReport}
          conflictChecking={conflictChecking}
          readOnlyMode={readOnlyMode}
          onRecheckConflict={() => void handleCheckConflict()}
          onOpenDiffModal={() => setSaveModalOpen(true)}
          onOpenIntegrity={() => setActiveSection('integrity')}
          onClose={() => setInspectorOpen(false)}
        />
      }
    >
      {renderMainContent()}

      {/* Pal Detail Editor Drawer / Modal */}
      {selectedPal && (
        <PalDetailEditor
          pal={selectedPal}
          experimentalMode={experimentalMode}
          passivePresets={passivePresets}
          activePresets={activePresets}
          onUpsertPassivePreset={(p) =>
            persistPassivePresets([p, ...passivePresets.filter((x) => x.id !== p.id)])
          }
          onDeletePassivePreset={(id) =>
            persistPassivePresets(passivePresets.filter((x) => x.id !== id))
          }
          onResetPassivePresets={() => persistPassivePresets(PASSIVE_PRESETS)}
          onUpsertActivePreset={(p) =>
            persistActivePresets([p, ...activePresets.filter((x) => x.id !== p.id)])
          }
          onDeleteActivePreset={(id) =>
            persistActivePresets(activePresets.filter((x) => x.id !== id))
          }
          onResetActivePresets={() => persistActivePresets(ACTIVE_SKILL_PRESETS)}
          onClose={() => setSelectedPalUid(null)}
          onUpdate={(next) =>
            applyWorldMutation((prev) => ({
              ...prev,
              pals: prev.pals.map((p) => (p.uid === next.uid ? next : p)),
            }))
          }
          onClone={(src, count = 1) => {
            applyWorldMutation((prev) => {
              let working = [...prev.pals];
              for (let i = 0; i < count; i += 1) {
                working.push({
                  ...src,
                  uid: generateFreshGuid(),
                  slotIndex: nextFreeSlot(working, src.container, src.baseIndex),
                });
              }
              return { ...prev, pals: working };
            });
            notify(`Cloned ${src.nickname || getEntityMeta(src.entityId).name} ×${count}.`);
          }}
          hasCopiedBuild={Boolean(copiedBuild)}
          onCopyBuild={(src) => {
            setCopiedBuild(src);
            notify('Copied Pal build.');
          }}
          onPasteBuild={(target) => {
            if (!copiedBuild) return;
            applyWorldMutation((prev) => ({
              ...prev,
              pals: prev.pals.map((p) =>
                p.uid === target.uid
                  ? {
                      ...p,
                      level: copiedBuild.level,
                      xp: copiedBuild.xp,
                      rank: copiedBuild.rank,
                      ivs: { ...copiedBuild.ivs },
                      souls: { ...copiedBuild.souls },
                      passives: [...copiedBuild.passives],
                      activeSkills: [...copiedBuild.activeSkills],
                      learnedSkills: [...copiedBuild.learnedSkills],
                      workOverrides: { ...copiedBuild.workOverrides },
                    }
                  : p,
              ),
            }));
            notify('Pasted Pal build.');
          }}
          onExportPal={(src) => {
            const blob = new Blob([JSON.stringify(src, null, 2)], { type: 'application/json' });
            triggerBlobDownload(blob, `${src.entityId.toLowerCase()}.pal.json`);
          }}
          onMoveContainer={(uid, target, baseIndex) => handleTransferPals([uid], target, 'move', baseIndex)}
          onDelete={(uid) => {
            handleBulkDelete([uid]);
            setSelectedPalUid(null);
          }}
        />
      )}

      {/* Guild Add Pal Modal */}
      <AddPalModal
        open={guildAddPalModal.open}
        targetSlot={null}
        targetContainer="base"
        targetBaseIndex={guildAddPalModal.baseIndex}
        experimentalMode={experimentalMode}
        onClose={() => setGuildAddPalModal((v) => ({ ...v, open: false }))}
        onSave={(entityId, nickname, slot) => {
          handleAddPal(entityId, nickname, slot, {
            container: 'base',
            baseIndex: guildAddPalModal.baseIndex,
          });
          setGuildAddPalModal((v) => ({ ...v, open: false }));
        }}
      />

      {/* Quick Jump Command Palette */}
      <QuickPaletteModal
        open={quickPaletteOpen}
        hasSave={Boolean(world)}
        players={world?.players ?? []}
        pals={world?.pals ?? []}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        unsavedChanges={worldDiff.count}
        onClose={() => setQuickPaletteOpen(false)}
        onNavigateSection={setActiveSection}
        onNavigateTab={setEditorTab}
        onSelectPlayer={(id) => {
          setActivePlayerId(id);
          setActiveSection('editor');
        }}
        onSelectPal={setSelectedPalUid}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSave={() => setSaveModalOpen(true)}
      />

      {/* Save Changes / Diff Modal */}
      {saveModalOpen && world && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close save modal"
            onClick={() => setSaveModalOpen(false)}
            className="fixed inset-0 bg-black/65 backdrop-blur-[2px]"
          />
          <div className="relative z-10 w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-[#262e42] dark:bg-[#10141e]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 font-display text-lg font-bold">
                  <Save className="h-5 w-5 text-blue-500" />
                  Save Changes
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {worldDiff.count} pending change{worldDiff.count === 1 ? '' : 's'} · Atomic write with .bak backup
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-[#1b2232]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-[#232938] dark:bg-[#0d111a]">
                {worldDiff.changes.length === 0 ? (
                  <p className="text-slate-500">No unsaved changes detected since last load/save.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {worldDiff.changes.slice(0, 60).map((c, idx) => (
                      <li key={`${c.category}-${idx}`} className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">{c.label}</span>
                        <span className="text-right text-slate-500">{c.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-[#232938]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={autoBackup}
                      onChange={(e) => setAutoBackup(e.target.checked)}
                      className="accent-blue-500"
                    />
                    <span>Create timestamped backup before saving</span>
                  </label>
                  {world.saveOrigin === 'folder' && (
                    <select
                      value={saveMode}
                      onChange={(e) => setSaveMode(e.target.value as 'zip' | 'direct')}
                      className="h-7 rounded border border-slate-300 bg-white px-2 text-xs dark:border-[#2d3548] dark:bg-[#0d111a]"
                    >
                      <option value="direct">Overwrite folder atomically (.bak)</option>
                      <option value="zip">Export patched ZIP</option>
                    </select>
                  )}
                </div>
                {world.diagnostics?.files?.some((f) => f.magic === 'PlM') && (
                  <label className="flex cursor-pointer items-start gap-2 border-t border-slate-200 pt-2 text-[11px] text-amber-700 dark:border-[#232938] dark:text-amber-300">
                    <input
                      type="checkbox"
                      checked={allowPlzFallback}
                      onChange={(e) => setAllowPlzFallback(e.target.checked)}
                      className="mt-0.5 accent-amber-500"
                    />
                    <span>
                      Convert PlM (Oodle) files to PlZ (zlib 0x32) when saving
                      {saveHealth?.oodleCompressAvailable === false
                        ? ' (server Oodle supports decompression only; Palworld loads PlZ 0x32 natively)'
                        : ''}
                    </span>
                  </label>
                )}
              </div>

              {saveError && (
                <div className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{saveError}</span>
                  </div>
                  {saveErrorCode === 'OODLE_COMPRESS_UNAVAILABLE' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rose-500/30 pt-2">
                      <span className="text-[11px]">
                        Explicit opt-in required to re-save this PlM Oodle file as PlZ (zlib 0x32):
                      </span>
                      <button
                        type="button"
                        disabled={saveBusy || readOnlyMode}
                        onClick={() => {
                          setAllowPlzFallback(true);
                          void handleCommitSave({ forcePlzFallback: true });
                        }}
                        className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                      >
                        Convert &amp; Save as PlZ 0x32
                      </button>
                    </div>
                  )}
                </div>
              )}

              {saveResult && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{saveResult.message}</span>
                  </div>
                  {saveResult.downloadUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        void downloadSessionArchive(saveResult.downloadUrl!, (pct) => {
                          if (pct > 0 && pct < 100) {
                            notify(`Downloading save archive… ${pct}%`);
                          }
                        }).catch((dlErr) => {
                          setSaveError(dlErr instanceof Error ? dlErr.message : 'Download failed.');
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      <Download className="h-3 w-3" />
                      Download ZIP
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleExportBackupJson}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold hover:bg-slate-100 dark:border-[#2d3548] dark:hover:bg-[#1b2232]"
              >
                <Archive className="h-3.5 w-3.5" />
                Export JSON Backup
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSaveModalOpen(false)}
                  className="h-9 rounded-lg border border-slate-300 px-3 text-xs font-semibold dark:border-[#2d3548]"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={saveBusy || readOnlyMode}
                  onClick={() => void handleCommitSave()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-45"
                >
                  {saveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  {readOnlyMode
                    ? 'Locked (Read-Only)'
                    : saveMode === 'direct' && world.saveOrigin === 'folder'
                      ? 'Save & Backup'
                      : 'Build & Download ZIP'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* About Modal */}
      {aboutOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close about modal"
            onClick={() => setAboutOpen(false)}
            className="fixed inset-0 bg-black/65 backdrop-blur-[2px]"
          />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-[#262e42] dark:bg-[#10141e]">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 font-display text-lg font-bold">
                <Info className="h-5 w-5 text-blue-500" />
                PalForge
              </h2>
              <button
                type="button"
                onClick={() => setAboutOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-[#1b2232]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              Palworld save editor, guild &amp; base blueprint tool, 3D world map, breeding calculator, and integrity scanner.
            </p>
            <p className="mt-2 text-[11px] text-slate-500">
              Third-party notices are listed in <code className="font-mono">public/assets/THIRD_PARTY_NOTICES.md</code>.
            </p>
          </div>
        </div>
      )}

      {/* Notification Toast */}
      {toast && (
        <div className="fixed right-4 bottom-4 z-50 flex max-w-sm items-center gap-2 rounded-lg border border-blue-500/40 bg-[#10141e] px-3.5 py-2.5 text-xs font-medium text-white shadow-xl">
          <span className="flex-1">{toast}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </AppShell>
  );
}
