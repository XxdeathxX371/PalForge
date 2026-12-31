import type {
  PalInstance,
  SaveDiagnosticDetails,
  SaveDiagnostics,
  SaveErrorCode,
  SaveHealthStatus,
  SavePlatform,
  WorldSaveState,
} from '../types/palstudio';
import type { SaveConflictReport } from '../types/pendingChange';

/**
 * Single API client module for PalForge.
 *
 * - Set VITE_API_BASE_URL=http://localhost:8000/api when running the local FastAPI backend.
 * - Defaults to relative "/api" so the integrated preview server on port 3000 works out of the box.
 */
const RAW_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || '/api';
export const API_BASE_URL = RAW_BASE.replace(/\/+$/, '');

export interface SaveApiError {
  ok: false;
  code: SaveErrorCode;
  error: string;
  details?: SaveDiagnosticDetails;
}

export interface LoadSaveResponse {
  ok: true;
  sessionId: string | null;
  backupPath?: string;
  hasDps?: boolean;
  dpsFiles?: string[];
  hasGlobalStorage?: boolean;
  diagnostics?: SaveDiagnostics;
  world: WorldSaveState;
}

export interface SaveChangesResponse {
  ok: true;
  mode: 'folder' | 'upload' | 'gps_upload';
  backupPath?: string;
  backups?: string[];
  modifiedFiles?: string[];
  directWritten?: boolean;
  downloadUrl?: string;
}

function extractApiError(payload: unknown, fallback: string): SaveApiError {
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    const detail = obj.detail && typeof obj.detail === 'object' ? (obj.detail as Record<string, unknown>) : obj;
    return {
      ok: false,
      code: (typeof detail.code === 'string' ? detail.code : 'PARSE_ERROR') as SaveErrorCode,
      error:
        typeof detail.error === 'string'
          ? detail.error
          : typeof detail.detail === 'string'
            ? detail.detail
            : fallback,
      details: detail.details as SaveDiagnosticDetails | undefined,
    };
  }
  return { ok: false, code: 'PARSE_ERROR', error: fallback };
}

export function resolveDownloadUrl(downloadPath: string): string {
  if (/^https?:\/\//i.test(downloadPath)) return downloadPath;
  const origin = API_BASE_URL.replace(/\/api$/, '');
  return `${origin}${downloadPath.startsWith('/') ? '' : '/'}${downloadPath}`;
}

const CHUNK_UPLOAD_THRESHOLD = 10 * 1024 * 1024; // 10 MB — safely under Cloud Run 32 MB request limit
const CHUNK_UPLOAD_SLICE = 8 * 1024 * 1024; // 8 MB per HTTP chunk
const CHUNK_DOWNLOAD_SLICE = 10 * 1024 * 1024;

async function readJsonSafe(res: Response, fallback: string): Promise<unknown> {
  const text = await res.text();
  if (!text.trim()) {
    return { ok: false, error: `${fallback} (HTTP ${res.status})` };
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (res.status === 413) {
      return {
        ok: false,
        code: 'PAYLOAD_TOO_LARGE',
        error: 'Single request exceeded proxy size limit (HTTP 413). Retry via chunked upload.',
      };
    }
    const cleanSnippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    return {
      ok: false,
      code: 'PARSE_ERROR',
      error: cleanSnippet ? `HTTP ${res.status}: ${cleanSnippet}` : `${fallback} (HTTP ${res.status})`,
    };
  }
}

interface ChunkUploadEntry {
  blob: Blob;
  fieldName: string;
  relativePath: string;
  originalName: string;
}

async function uploadEntriesChunked(
  entries: ChunkUploadEntry[],
  onProgress?: (pct: number, detail?: string) => void,
): Promise<string> {
  const initRes = await fetch(`${API_BASE_URL}/upload/init`, { method: 'POST' });
  const initData = (await readJsonSafe(initRes, 'Failed initializing chunked upload.')) as {
    ok?: boolean;
    uploadId?: string;
    error?: string;
  };
  if (!initRes.ok || !initData.ok || !initData.uploadId) {
    throw new Error(initData.error || 'Failed initializing chunked upload.');
  }

  const uploadId = initData.uploadId;
  const totalBytes = entries.reduce((acc, e) => acc + e.blob.size, 0);
  let sentBytes = 0;
  onProgress?.(0, 'Preparing chunked upload…');

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const size = entry.blob.size;
    if (size === 0) {
      const form = new FormData();
      form.append('uploadId', uploadId);
      form.append('fieldName', entry.fieldName);
      form.append('fileIndex', String(i));
      form.append('offset', '0');
      form.append('relativePath', entry.relativePath);
      form.append('originalName', entry.originalName);
      form.append('chunk', new Blob([]), entry.originalName);
      const chunkRes = await fetch(`${API_BASE_URL}/upload/chunk`, { method: 'POST', body: form });
      const chunkData = (await readJsonSafe(chunkRes, 'Chunk upload failed.')) as { ok?: boolean; error?: string };
      if (!chunkRes.ok || !chunkData.ok) {
        throw new Error(chunkData.error || `Failed uploading ${entry.originalName}.`);
      }
      continue;
    }

    let offset = 0;
    while (offset < size) {
      const end = Math.min(size, offset + CHUNK_UPLOAD_SLICE);
      const slice = entry.blob.slice(offset, end);
      const form = new FormData();
      form.append('uploadId', uploadId);
      form.append('fieldName', entry.fieldName);
      form.append('fileIndex', String(i));
      form.append('offset', String(offset));
      form.append('relativePath', entry.relativePath);
      form.append('originalName', entry.originalName);
      form.append('chunk', slice, entry.originalName);

      const chunkRes = await fetch(`${API_BASE_URL}/upload/chunk`, { method: 'POST', body: form });
      const chunkData = (await readJsonSafe(chunkRes, 'Chunk upload failed.')) as { ok?: boolean; error?: string };
      if (!chunkRes.ok || !chunkData.ok) {
        throw new Error(chunkData.error || `Failed uploading chunk of ${entry.originalName}.`);
      }
      sentBytes += end - offset;
      offset = end;
      if (totalBytes > 0) {
        const pct = Math.min(99, Math.round((sentBytes / totalBytes) * 100));
        onProgress?.(pct, entry.originalName);
      }
    }
  }

  onProgress?.(100, 'Parsing save on server…');
  return uploadId;
}

async function fetchChunkedArchiveBlob(
  downloadUrl: string,
  totalSize: number,
  onProgress?: (pct: number) => void,
): Promise<Blob> {
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  onProgress?.(0);
  const sep = downloadUrl.includes('?') ? '&' : '?';

  while (offset < totalSize) {
    const len = Math.min(CHUNK_DOWNLOAD_SLICE, totalSize - offset);
    const chunkRes = await fetch(`${downloadUrl}${sep}offset=${offset}&length=${len}`, {
      credentials: 'same-origin',
    });
    if (!chunkRes.ok) {
      const errData = (await readJsonSafe(chunkRes, `Download chunk failed (HTTP ${chunkRes.status}).`)) as {
        error?: string;
      };
      throw new Error(errData.error || `Download chunk failed (HTTP ${chunkRes.status}).`);
    }
    const contentType = (chunkRes.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      const errData = (await readJsonSafe(chunkRes, 'Server returned an unexpected non-binary response.')) as {
        error?: string;
      };
      throw new Error(errData.error || 'Server returned HTML/JSON instead of ZIP archive bytes.');
    }
    const buf = await chunkRes.arrayBuffer();
    if (buf.byteLength === 0) {
      throw new Error('Unexpected empty chunk while downloading archive.');
    }
    if (offset === 0) {
      const head = new Uint8Array(buf.slice(0, 4));
      if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b) {
        throw new Error('Downloaded archive does not start with a valid ZIP (PK) header. Refresh the page and try again.');
      }
    }
    parts.push(buf);
    offset += buf.byteLength;
    onProgress?.(Math.min(100, Math.round((offset / totalSize) * 100)));
  }

  const blob = new Blob(parts, { type: 'application/zip' });
  if (blob.size !== totalSize) {
    throw new Error(`Incomplete ZIP download (${blob.size} of ${totalSize} bytes).`);
  }
  return blob;
}

export async function downloadSessionArchive(
  downloadUrl: string,
  onProgress?: (pct: number) => void,
): Promise<void> {
  const resolved = resolveDownloadUrl(downloadUrl);
  const sep = resolved.includes('?') ? '&' : '?';
  const infoRes = await fetch(`${resolved}${sep}info=1`, { credentials: 'same-origin' });
  if (!infoRes.ok) {
    const errData = (await readJsonSafe(infoRes, 'Failed preparing save download.')) as { error?: string };
    throw new Error(errData.error || 'Failed preparing save download.');
  }
  const info = (await readJsonSafe(infoRes, 'Failed reading save archive metadata.')) as {
    ok?: boolean;
    size?: number;
    filename?: string;
    error?: string;
  };
  const totalSize = Number(info.size ?? 0);
  if (!info.ok || !Number.isFinite(totalSize) || totalSize <= 0) {
    throw new Error(info.error || 'Could not determine exported archive size.');
  }

  const blob = await fetchChunkedArchiveBlob(resolved, totalSize, onProgress);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = info.filename || 'palworld-edited-save.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function getSaveHealth(): Promise<SaveHealthStatus> {
  try {
    const res = await fetch(`${API_BASE_URL}/save/health`);
    const data = (await readJsonSafe(res, 'Health check failed.')) as SaveHealthStatus;
    return data;
  } catch {
    return {
      ok: false,
      saveToolsAvailable: false,
      oodleAvailable: false,
      supportedFormats: [],
      installHint: 'Start backend server (uvicorn main:app --reload or npm run dev)',
    };
  }
}

export async function loadSaveFolder(
  folderPath: string,
  platform: SavePlatform,
): Promise<LoadSaveResponse | SaveApiError> {
  const res = await fetch(`${API_BASE_URL}/load`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath, platform }),
  });
  const data = await readJsonSafe(res, 'Failed to open save folder.');
  if (!res.ok || !(data as { ok?: boolean })?.ok || !(data as { world?: unknown })?.world) {
    return extractApiError(data, 'Failed to open save folder.');
  }
  return data as LoadSaveResponse;
}

export async function uploadSaveFiles(
  files: File[],
  platform: SavePlatform,
  onProgress?: (pct: number, detail?: string) => void,
): Promise<LoadSaveResponse | SaveApiError> {
  const filtered: { file: File; rel: string }[] = [];
  let totalBytes = 0;
  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    // Skip backup snapshots so folder selection stays fast
    if (`/${rel.replace(/\\/g, '/').toLowerCase()}/`.includes('/backup/')) {
      continue;
    }
    filtered.push({ file, rel });
    totalBytes += file.size;
  }

  if (totalBytes > CHUNK_UPLOAD_THRESHOLD) {
    try {
      const uploadId = await uploadEntriesChunked(
        filtered.map(({ file, rel }) => ({
          blob: file,
          fieldName: 'files',
          relativePath: rel,
          originalName: file.name,
        })),
        onProgress,
      );
      const res = await fetch(`${API_BASE_URL}/upload/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId, action: 'load', platform }),
      });
      const data = await readJsonSafe(res, 'Could not parse uploaded .sav file.');
      if (!res.ok || !(data as { ok?: boolean })?.ok || !(data as { world?: unknown })?.world) {
        return extractApiError(data, 'Could not parse uploaded .sav file.');
      }
      return data as LoadSaveResponse;
    } catch (err) {
      return {
        ok: false,
        code: 'PARSE_ERROR',
        error: err instanceof Error ? err.message : 'Chunked save upload failed.',
      };
    }
  }

  const form = new FormData();
  form.append('platform', platform);
  for (const { file, rel } of filtered) {
    form.append('files', file);
    form.append('relativePaths', rel);
  }
  const res = await fetch(`${API_BASE_URL}/load`, {
    method: 'POST',
    body: form,
  });
  const data = await readJsonSafe(res, 'Could not parse uploaded .sav file.');
  if (!res.ok || !(data as { ok?: boolean })?.ok || !(data as { world?: unknown })?.world) {
    return extractApiError(data, 'Could not parse uploaded .sav file.');
  }
  return data as LoadSaveResponse;
}

export async function attachPlayerFiles(
  sessionId: string,
  files: File[],
  platform: SavePlatform,
): Promise<LoadSaveResponse | SaveApiError> {
  const filtered: { file: File; rel: string }[] = [];
  let totalBytes = 0;
  for (const file of files) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (`/${rel.replace(/\\/g, '/').toLowerCase()}/`.includes('/backup/')) continue;
    filtered.push({ file, rel });
    totalBytes += file.size;
  }

  if (totalBytes > CHUNK_UPLOAD_THRESHOLD) {
    try {
      const uploadId = await uploadEntriesChunked(
        filtered.map(({ file, rel }) => ({
          blob: file,
          fieldName: 'files',
          relativePath: rel,
          originalName: file.name,
        })),
      );
      const res = await fetch(`${API_BASE_URL}/upload/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId, action: 'attach-players', sessionId, platform }),
      });
      const data = await readJsonSafe(res, 'Could not attach Players/*.sav files.');
      if (!res.ok || !(data as { ok?: boolean })?.ok || !(data as { world?: unknown })?.world) {
        return extractApiError(data, 'Could not attach Players/*.sav files.');
      }
      return data as LoadSaveResponse;
    } catch (err) {
      return {
        ok: false,
        code: 'PARSE_ERROR',
        error: err instanceof Error ? err.message : 'Chunked player file upload failed.',
      };
    }
  }

  const form = new FormData();
  form.append('sessionId', sessionId);
  form.append('platform', platform);
  for (const { file } of filtered) {
    form.append('files', file);
  }
  const res = await fetch(`${API_BASE_URL}/save/attach-players`, {
    method: 'POST',
    body: form,
  });
  const data = await readJsonSafe(res, 'Could not attach Players/*.sav files.');
  if (!res.ok || !(data as { ok?: boolean })?.ok || !(data as { world?: unknown })?.world) {
    return extractApiError(data, 'Could not attach Players/*.sav files.');
  }
  return data as LoadSaveResponse;
}

export async function saveWorldChanges(
  sessionId: string,
  world: WorldSaveState,
  opts?: { directWrite?: boolean; autoBackup?: boolean; forceOverwrite?: boolean; allowPlzFallback?: boolean },
): Promise<SaveChangesResponse | SaveApiError> {
  const jsonBody = JSON.stringify({
    sessionId,
    world,
    directWrite: opts?.directWrite,
    autoBackup: opts?.autoBackup,
    forceOverwrite: opts?.forceOverwrite,
    allowPlzFallback: opts?.allowPlzFallback,
  });

  if (jsonBody.length > CHUNK_UPLOAD_THRESHOLD) {
    try {
      const uploadId = await uploadEntriesChunked([
        {
          blob: new Blob([jsonBody], { type: 'application/json' }),
          fieldName: 'jsonPayload',
          relativePath: 'save-payload.json',
          originalName: 'save-payload.json',
        },
      ]);
      const res = await fetch(`${API_BASE_URL}/upload/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId, action: 'save-world' }),
      });
      const data = await readJsonSafe(res, 'Failed writing .sav changes.');
      if (!res.ok || !(data as { ok?: boolean })?.ok) {
        return extractApiError(data, 'Failed writing .sav changes.');
      }
      return data as SaveChangesResponse;
    } catch (err) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        error: err instanceof Error ? err.message : 'Failed writing .sav changes.',
      };
    }
  }

  const res = await fetch(`${API_BASE_URL}/save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: jsonBody,
  });
  const data = await readJsonSafe(res, 'Failed writing .sav changes.');
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed writing .sav changes.');
  }
  return data as SaveChangesResponse;
}

export async function checkSaveConflict(sessionId: string): Promise<SaveConflictReport> {
  const res = await fetch(`${API_BASE_URL}/save/check-conflict`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
  if (!res.ok) {
    return { hasConflict: false, checkedAt: Date.now(), changedFiles: [] };
  }
  const data = (await res.json()) as Partial<SaveConflictReport>;
  return {
    hasConflict: Boolean(data.hasConflict),
    checkedAt: typeof data.checkedAt === 'number' ? data.checkedAt : Date.now(),
    changedFiles: Array.isArray(data.changedFiles) ? data.changedFiles : [],
  };
}

export async function importGlobalStorageSav(opts: {
  file?: File;
  filePath?: string;
}): Promise<{
  ok: true;
  pals: PalInstance[];
  source?: string;
  gpsSessionId?: string;
  diagnostics?: SaveDiagnostics;
} | SaveApiError> {
  if (opts.file && opts.file.size > CHUNK_UPLOAD_THRESHOLD) {
    try {
      const uploadId = await uploadEntriesChunked([
        {
          blob: opts.file,
          fieldName: 'file',
          relativePath: opts.file.name,
          originalName: opts.file.name,
        },
      ]);
      const res = await fetch(`${API_BASE_URL}/upload/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId, action: 'gps-import' }),
      });
      const data = await readJsonSafe(res, 'Failed importing GlobalPalStorage.sav.');
      if (!res.ok || !(data as { ok?: boolean })?.ok) {
        return extractApiError(data, 'Failed importing GlobalPalStorage.sav.');
      }
      return data as {
        ok: true;
        pals: PalInstance[];
        source?: string;
        gpsSessionId?: string;
        diagnostics?: SaveDiagnostics;
      };
    } catch (err) {
      return {
        ok: false,
        code: 'PARSE_ERROR',
        error: err instanceof Error ? err.message : 'Failed importing GlobalPalStorage.sav.',
      };
    }
  }

  const res = opts.file
    ? await (() => {
        const form = new FormData();
        form.append('file', opts.file);
        return fetch(`${API_BASE_URL}/save/gps/import`, { method: 'POST', body: form });
      })()
    : await fetch(`${API_BASE_URL}/save/gps/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: opts.filePath }),
      });
  const data = await readJsonSafe(res, 'Failed importing GlobalPalStorage.sav.');
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed importing GlobalPalStorage.sav.');
  }
  return data as {
    ok: true;
    pals: PalInstance[];
    source?: string;
    gpsSessionId?: string;
    diagnostics?: SaveDiagnostics;
  };
}

export async function exportGlobalStorageSav(body: {
  sessionId?: string | null;
  gpsSessionId?: string | null;
  targetPath?: string;
  pals: PalInstance[];
}): Promise<Response> {
  return fetch(`${API_BASE_URL}/save/gps/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function swapPlayerUids(body: {
  sessionId: string;
  uidA: string;
  uidB: string;
}): Promise<{ ok: true; swappedCounts: Record<string, number>; world?: WorldSaveState } | SaveApiError> {
  const res = await fetch(`${API_BASE_URL}/tools/swap-uid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as unknown;
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed swapping player UIDs.');
  }
  return data as { ok: true; swappedCounts: Record<string, number>; world?: WorldSaveState };
}

export async function addWorldPlayer(body: {
  sessionId: string;
  name: string;
  playerUid?: string;
  templateUid?: string;
  level?: number;
  guildId?: string;
}): Promise<{ ok: true; playerUid: string; name: string; world?: WorldSaveState } | SaveApiError> {
  const res = await fetch(`${API_BASE_URL}/players/add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as unknown;
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed adding player.');
  }
  return data as { ok: true; playerUid: string; name: string; world?: WorldSaveState };
}

export async function deleteWorldPlayer(body: {
  sessionId: string;
  playerUid: string;
  palAction: 'delete' | 'transfer';
  transferToUid?: string;
}): Promise<
  | {
      ok: true;
      deletedUid: string;
      deletedPals: number;
      transferredPals: number;
      world?: WorldSaveState;
    }
  | SaveApiError
> {
  const res = await fetch(`${API_BASE_URL}/players/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as unknown;
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed deleting player.');
  }
  return data as {
    ok: true;
    deletedUid: string;
    deletedPals: number;
    transferredPals: number;
    world?: WorldSaveState;
  };
}

export async function mergeWorldPlayers(body: {
  sessionId: string;
  sourceUid: string;
  targetUid: string;
  mergePals: boolean;
  mergeTech: boolean;
  mergeMissions: boolean;
  mergeExploration: boolean;
  mergeInventory: boolean;
  transferGuildLeadership: boolean;
  deleteSourceAfter: boolean;
}): Promise<{ ok: true; transferredPals?: number; world?: WorldSaveState } | SaveApiError> {
  const res = await fetch(`${API_BASE_URL}/players/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as unknown;
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed merging players.');
  }
  return data as { ok: true; transferredPals?: number; world?: WorldSaveState };
}

export async function changeWorldPlayerUid(body: {
  sessionId: string;
  oldUid: string;
  newUid: string;
}): Promise<{ ok: true; oldUid: string; newUid: string; swappedCounts?: Record<string, number>; world?: WorldSaveState } | SaveApiError> {
  const res = await fetch(`${API_BASE_URL}/players/change-uid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as unknown;
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed changing player UID.');
  }
  return data as {
    ok: true;
    oldUid: string;
    newUid: string;
    swappedCounts?: Record<string, number>;
    world?: WorldSaveState;
  };
}

export async function transferPlayerBetweenSaves(params: {
  sourceFiles: File[];
  targetFiles?: File[];
  sessionId?: string | null;
  sourcePlayerUid: string;
  targetPlayerUid?: string | null;
  transferCharacter: boolean;
  transferInventory: boolean;
  transferPals: boolean;
  transferTech: boolean;
  transferAppearance: boolean;
}): Promise<Response> {
  const allFiles = [...params.sourceFiles, ...(params.targetFiles ?? [])];
  const totalBytes = allFiles.reduce((acc, f) => acc + f.size, 0);

  if (totalBytes > CHUNK_UPLOAD_THRESHOLD) {
    const entries: ChunkUploadEntry[] = [];
    for (const f of params.sourceFiles) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      if (`/${rel.replace(/\\/g, '/').toLowerCase()}/`.includes('/backup/')) continue;
      entries.push({ blob: f, fieldName: 'sourceFiles', relativePath: rel, originalName: f.name });
    }
    for (const f of params.targetFiles ?? []) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      if (`/${rel.replace(/\\/g, '/').toLowerCase()}/`.includes('/backup/')) continue;
      entries.push({ blob: f, fieldName: 'targetFiles', relativePath: rel, originalName: f.name });
    }
    const uploadId = await uploadEntriesChunked(entries);
    const completeRes = await fetch(`${API_BASE_URL}/upload/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uploadId,
        action: 'transfer-player',
        sessionId: params.sessionId,
        sourcePlayerUid: params.sourcePlayerUid,
        targetPlayerUid: params.targetPlayerUid,
        transferCharacter: params.transferCharacter,
        transferInventory: params.transferInventory,
        transferPals: params.transferPals,
        transferTech: params.transferTech,
        transferAppearance: params.transferAppearance,
        chunkedDownload: true,
      }),
    });
    const info = (await readJsonSafe(completeRes, 'Player transfer failed.')) as {
      ok?: boolean;
      downloadUrl?: string;
      size?: number;
      error?: string;
    };
    if (!completeRes.ok || !info.ok || !info.downloadUrl || !info.size) {
      return new Response(JSON.stringify({ ok: false, error: info.error || 'Player transfer failed.' }), {
        status: completeRes.ok ? 400 : completeRes.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const blob = await fetchChunkedArchiveBlob(resolveDownloadUrl(info.downloadUrl), info.size);
    return new Response(blob, { status: 200, headers: { 'Content-Type': 'application/zip' } });
  }

  const form = new FormData();
  for (const f of params.sourceFiles) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    form.append('sourceFiles', f);
    form.append('sourcePaths', rel);
  }
  if (params.targetFiles) {
    for (const f of params.targetFiles) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      form.append('targetFiles', f);
      form.append('targetPaths', rel);
    }
  }
  if (params.sessionId) form.append('sessionId', params.sessionId);
  form.append('sourcePlayerUid', params.sourcePlayerUid);
  if (params.targetPlayerUid) form.append('targetPlayerUid', params.targetPlayerUid);
  form.append('transferCharacter', String(params.transferCharacter));
  form.append('transferInventory', String(params.transferInventory));
  form.append('transferPals', String(params.transferPals));
  form.append('transferTech', String(params.transferTech));
  form.append('transferAppearance', String(params.transferAppearance));

  return fetch(`${API_BASE_URL}/tools/transfer-player`, {
    method: 'POST',
    body: form,
  });
}

export async function convertSaveFormat(params: {
  targetFormat: 'steam' | 'gamepass';
  sessionId?: string | null;
  files?: File[];
}): Promise<Response> {
  const files = params.files ?? [];
  const totalBytes = files.reduce((acc, f) => acc + f.size, 0);

  if (totalBytes > CHUNK_UPLOAD_THRESHOLD) {
    const entries: ChunkUploadEntry[] = [];
    for (const f of files) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      if (`/${rel.replace(/\\/g, '/').toLowerCase()}/`.includes('/backup/')) continue;
      entries.push({ blob: f, fieldName: 'files', relativePath: rel, originalName: f.name });
    }
    const uploadId = await uploadEntriesChunked(entries);
    const completeRes = await fetch(`${API_BASE_URL}/upload/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uploadId,
        action: 'convert-save',
        targetFormat: params.targetFormat,
        sessionId: params.sessionId,
        chunkedDownload: true,
      }),
    });
    const info = (await readJsonSafe(completeRes, 'Save format conversion failed.')) as {
      ok?: boolean;
      downloadUrl?: string;
      size?: number;
      error?: string;
    };
    if (!completeRes.ok || !info.ok || !info.downloadUrl || !info.size) {
      return new Response(JSON.stringify({ ok: false, error: info.error || 'Save format conversion failed.' }), {
        status: completeRes.ok ? 400 : completeRes.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const blob = await fetchChunkedArchiveBlob(resolveDownloadUrl(info.downloadUrl), info.size);
    return new Response(blob, { status: 200, headers: { 'Content-Type': 'application/zip' } });
  }

  const form = new FormData();
  form.append('targetFormat', params.targetFormat);
  if (params.sessionId) form.append('sessionId', params.sessionId);
  if (params.files) {
    for (const f of params.files) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      form.append('files', f);
      form.append('relativePaths', rel);
    }
  }
  return fetch(`${API_BASE_URL}/tools/convert-save`, {
    method: 'POST',
    body: form,
  });
}

export async function exportBaseBlueprint(body: {
  sessionId: string;
  baseId: string;
  blueprintName?: string;
  author?: string;
  options?: Record<string, unknown>;
}): Promise<{ ok: true; blueprint: unknown } | SaveApiError> {
  const res = await fetch(`${API_BASE_URL}/blueprint/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as unknown;
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed exporting base blueprint.');
  }
  return data as { ok: true; blueprint: unknown };
}

export async function pasteBaseBlueprint(body: {
  sessionId: string;
  targetBaseId: string;
  newBase?: {
    id: string;
    name: string;
    unrealX: number;
    unrealY: number;
    unrealZ: number;
    guildId: string;
  };
  blueprint: unknown;
  yawDeg: number;
  nudgeX: number;
  nudgeY: number;
  nudgeZ: number;
  buildOptions?: Record<string, unknown>;
  world?: WorldSaveState;
  allowPlzFallback?: boolean;
}): Promise<
  | {
      ok: true;
      backupPath?: string;
      targetBaseId?: string;
      pastedCount: number;
      requestedCount: number;
      regeneratedGuids: number;
      skippedUnknownCount?: number;
      world?: WorldSaveState;
    }
  | SaveApiError
> {
  const payload = {
    ...body,
    allowPlzFallback: body.allowPlzFallback ?? true,
  };
  const jsonPayload = JSON.stringify(payload);
  const jsonBlob = new Blob([jsonPayload], { type: 'application/json' });

  let res: Response;
  if (jsonBlob.size > CHUNK_UPLOAD_THRESHOLD) {
    try {
      const uploadId = await uploadEntriesChunked([
        {
          blob: jsonBlob,
          fieldName: 'payload',
          relativePath: 'paste_payload.json',
          originalName: 'paste_payload.json',
        },
      ]);
      res = await fetch(`${API_BASE_URL}/upload/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploadId, action: 'paste-blueprint' }),
      });
    } catch (err) {
      return {
        ok: false,
        code: 'PARSE_ERROR',
        error: err instanceof Error ? err.message : 'Chunked blueprint paste upload failed.',
      };
    }
  } else {
    res = await fetch(`${API_BASE_URL}/blueprint/paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: jsonPayload,
    });
  }

  const data = await readJsonSafe(res, 'Failed pasting base blueprint.');
  if (!res.ok || !(data as { ok?: boolean })?.ok) {
    return extractApiError(data, 'Failed pasting base blueprint.');
  }
  return data as {
    ok: true;
    backupPath?: string;
    targetBaseId?: string;
    pastedCount: number;
    requestedCount: number;
    regeneratedGuids: number;
    skippedUnknownCount?: number;
    world?: WorldSaveState;
  };
}

export interface LocalDataInspectResult {
  ok: true;
  source?: 'session' | 'upload';
  meta?: Record<string, unknown>;
  topLevelKeys: string[];
  fastTravelFlags: Array<{ id: string; unlocked: boolean }>;
  markers: Array<{ index: number; iconType: string; location: string }>;
  fog: { found: boolean; byteLength: number; revealedPercent: number };
}

export async function inspectLocalData(params: {
  sessionId?: string | null;
  file?: File;
}): Promise<LocalDataInspectResult | { ok: false; error: string }> {
  const form = new FormData();
  if (params.sessionId) form.append('sessionId', params.sessionId);
  if (params.file) form.append('file', params.file);
  const res = await fetch(`${API_BASE_URL}/localdata/inspect`, {
    method: 'POST',
    body: form,
  });
  const data = (await res.json()) as LocalDataInspectResult & { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || 'Failed inspecting LocalData.sav.' };
  }
  return data;
}

export async function updateLocalData(params: {
  sessionId?: string | null;
  file?: File;
  fogAction: 'keep' | 'reveal' | 'reset';
  fastTravelUpdates: Record<string, boolean>;
}): Promise<Response> {
  const form = new FormData();
  if (params.sessionId) form.append('sessionId', params.sessionId);
  if (params.file) form.append('file', params.file);
  form.append('fogAction', params.fogAction);
  form.append('fastTravelUpdates', JSON.stringify(params.fastTravelUpdates));
  return fetch(`${API_BASE_URL}/localdata/update`, {
    method: 'POST',
    body: form,
  });
}

export async function scanSaveIntegrity(sessionId: string): Promise<Response> {
  return fetch(`${API_BASE_URL}/integrity/scan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
}

export async function fixSaveIntegrity(
  sessionId: string,
  actions: Array<{ targetId: string; fixType: string }>,
): Promise<Response> {
  return fetch(`${API_BASE_URL}/integrity/fix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, actions }),
  });
}

export async function downloadLocalAppZip(onProgress?: (pct: number) => void): Promise<void> {
  const infoRes = await fetch(`${API_BASE_URL}/download-local-zip?info=1`);
  if (!infoRes.ok) {
    let msg = `Download preparation failed (HTTP ${infoRes.status}).`;
    try {
      const data = (await infoRes.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(msg);
  }
  const info = (await infoRes.json()) as { ok?: boolean; size?: number; filename?: string; error?: string };
  const totalSize = Number(info.size ?? 0);
  if (!info.ok || !Number.isFinite(totalSize) || totalSize <= 0) {
    throw new Error(info.error || 'Could not determine archive size.');
  }

  const chunkSize = 10 * 1024 * 1024; // 10 MB per chunk — safely under Cloud Run's 32 MB proxy cap
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  onProgress?.(0);

  while (offset < totalSize) {
    const len = Math.min(chunkSize, totalSize - offset);
    const chunkRes = await fetch(
      `${API_BASE_URL}/download-local-zip?offset=${offset}&length=${len}`,
    );
    if (!chunkRes.ok) {
      let msg = `Download chunk failed (HTTP ${chunkRes.status}).`;
      try {
        const data = (await chunkRes.json()) as { error?: string };
        if (data.error) msg = data.error;
      } catch {
        // ignore non-JSON body
      }
      throw new Error(msg);
    }
    const buf = await chunkRes.arrayBuffer();
    if (buf.byteLength === 0) {
      throw new Error('Unexpected empty chunk while downloading local archive.');
    }
    parts.push(buf);
    offset += buf.byteLength;
    onProgress?.(Math.min(100, Math.round((offset / totalSize) * 100)));
  }

  const blob = new Blob(parts, { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = info.filename || 'palforge-local.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}



