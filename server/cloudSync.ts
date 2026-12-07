import crypto from 'crypto';
import { waitUntil } from '@vercel/functions';
import {
  serializeDatabase,
  replaceDatabaseWithBuffer,
  ensureSchemaAndMigrations,
  getDb,
  getDbPath,
  checkpointDatabase,
} from './db.js';
import { transliterateToAsciiSlug } from '../src/utils/logic.js';
import {
  isS3Configured,
  getS3Config,
  getS3Bucket,
  buildSafeS3MediaKey,
  guessMediaContentType,
  s3PutPrivateObject,
  s3GetObject,
  s3PutPublicMediaObject,
  s3DeleteObject,
  s3CreatePresignedMediaPutUrl,
  _configureS3ForTests,
  type S3CommandSendOverride,
} from './s3Storage.js';

const DEFAULT_BUCKET_NAME = 'apostles-archive-persistence';
const DB_OBJECT_PATH = 'db/apostles.db';
const MEDIA_OBJECT_PREFIX = 'media';
const SUPABASE_STARTUP_TIMEOUT_MS = 15000;

export type CloudRestoreStatus = 'restored' | 'not_found' | 'failed' | 'skipped';

export interface SyncPullResult {
  updated: boolean;
  notModified?: boolean;
  notFound?: boolean;
  error?: string;
}

export interface SyncPushResult {
  ok: boolean;
  status?: number;
  bytes?: number;
  error?: string;
}

interface CloudSyncHooks {
  fetchImpl: typeof fetch;
  serializeDb: () => Buffer;
  replaceDb: (buf: Buffer) => void;
}

let hooks: CloudSyncHooks = {
  fetchImpl: fetch,
  serializeDb: serializeDatabase,
  replaceDb: replaceDatabaseWithBuffer,
};

let isCloudRestored = false;
let restorePromise: Promise<void> | null = null;
let cloudRestoreStatus: CloudRestoreStatus = 'skipped';
let cloudRestoreError: string | null = null;
let bucketEnsured = false;
let lastBackupAt = 0;
let lastBackupError: string | null = null;
let lastSyncedSha256: string | null = null;
let lastSyncedEtag: string | null = null;
let lastSyncedModified: string | null = null;
let lastSyncCheckedAt = 0;
let lastCloudFreshCheckAt = 0;
let localDbDirty = false;
let lastLocalMutationAt = 0;

const DEFAULT_VPS_BACKUP_INTERVAL_MINUTES = 10;

export function isServerlessCloudSyncMode(): boolean {
  return (
    Boolean(process.env.VERCEL) ||
    process.env.CLOUD_SYNC_MODE?.trim().toLowerCase() === 'serverless'
  );
}

export function resolveVpsBackupIntervalMs(): number {
  const raw = process.env.DB_BACKUP_INTERVAL_MINUTES?.trim();
  const parsed = raw ? Number(raw) : DEFAULT_VPS_BACKUP_INTERVAL_MINUTES;
  const minutes = Number.isFinite(parsed)
    ? Math.min(1440, Math.max(1, parsed))
    : DEFAULT_VPS_BACKUP_INTERVAL_MINUTES;
  return Math.round(minutes * 60 * 1000);
}

export function markLocalDbDirty(): void {
  localDbDirty = true;
  lastLocalMutationAt = Date.now();
}

export function isLocalDbDirty(): boolean {
  return localDbDirty;
}

/**
 * Marks the existing local SQLite file on disk as authoritative for VPS mode so
 * periodic/shutdown S3 backups can run without overwriting local data with a pull.
 */
export function markLocalDatabaseAuthoritative(): void {
  isCloudRestored = true;
  cloudRestoreStatus = 'restored';
  cloudRestoreError = null;
}

// Serializes all database pull/push operations on this process so concurrent requests
// never overwrite each other's DB handle or drop a mutation upload.
let syncQueue: Promise<unknown> = Promise.resolve();

function enqueueSyncOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = syncQueue.then(fn, fn);
  syncQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getBucketName(): string {
  return (process.env.SUPABASE_STORAGE_BUCKET || DEFAULT_BUCKET_NAME).trim();
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() &&
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

export function isCloudStorageConfigured(): boolean {
  return isS3Configured() || isSupabaseConfigured();
}

export function getSupabaseBucketName(): string {
  return getBucketName();
}

export function getCloudFetchImpl(): typeof fetch {
  return hooks.fetchImpl;
}

export { isS3Configured };

function getSupabaseKey(): string {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
}

function getSupabaseHeaders(contentType?: string): Record<string, string> {
  const key = getSupabaseKey();
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  return headers;
}

function getSupabaseBaseUrl(): string {
  return (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
}

function encodeObjectPath(objectPath: string): string {
  return objectPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function buildMediaObjectPath(filename: string): string {
  const cleaned = filename.replace(/[/\\]+/g, '').replace(/\.\./g, '');
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx > 0) {
    const base = cleaned.slice(0, dotIdx);
    const ext = cleaned.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const safeBase = /^[a-zA-Z0-9_-]+$/.test(base) ? base : transliterateToAsciiSlug(base, 64);
    return `${MEDIA_OBJECT_PREFIX}/${safeBase}${ext || '.bin'}`;
  }
  const safeName = /^[a-zA-Z0-9_-]+$/.test(cleaned) ? cleaned : transliterateToAsciiSlug(cleaned, 64);
  return `${MEDIA_OBJECT_PREFIX}/${safeName}`;
}

function computeSha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function isValidSqliteBuffer(buffer: Buffer): boolean {
  return buffer.length > 100 && buffer.subarray(0, 15).toString('utf8') === 'SQLite format 3';
}

export async function ensureBucketExists(): Promise<void> {
  if (!isSupabaseConfigured() || bucketEnsured) return;
  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  try {
    const checkRes = await hooks.fetchImpl(`${baseUrl}/storage/v1/bucket/${encodeURIComponent(bucketName)}`, {
      method: 'GET',
      headers: getSupabaseHeaders('application/json'),
      cache: 'no-store',
      signal: AbortSignal.timeout(SUPABASE_STARTUP_TIMEOUT_MS),
    });
    if (checkRes.ok) {
      bucketEnsured = true;
      return;
    }
    if (checkRes.status === 404 || checkRes.status === 400) {
      const createRes = await hooks.fetchImpl(`${baseUrl}/storage/v1/bucket`, {
        method: 'POST',
        headers: getSupabaseHeaders('application/json'),
        body: JSON.stringify({
          id: bucketName,
          name: bucketName,
          public: false,
          file_size_limit: 104857600, // 100 MB
        }),
        signal: AbortSignal.timeout(SUPABASE_STARTUP_TIMEOUT_MS),
      });
      if (createRes.ok || createRes.status === 409) {
        bucketEnsured = true;
      } else {
        const errText = await createRes.text().catch(() => '');
        console.warn(`[CloudSync] Bucket create returned ${createRes.status}: ${errText.slice(0, 200)}`);
      }
    }
  } catch (err) {
    console.warn('[CloudSync] Bucket check warning:', err instanceof Error ? err.message : 'unknown error');
  }
}

async function uploadCurrentDatabaseInternal(): Promise<SyncPushResult> {
  if (!isCloudStorageConfigured()) {
    return { ok: false, error: 'Cloud storage is not configured' };
  }

  // If no cold-start check has verified the remote DB yet, pull state before ever allowing an upload.
  if (cloudRestoreStatus === 'skipped') {
    await pullDatabaseFromCloudInternal({ force: true });
  }

  // Protection against overwriting the live remote DB with an empty local DB after failed/timed-out restore.
  if (cloudRestoreStatus !== 'restored' && cloudRestoreStatus !== 'not_found') {
    const errMsg = `Upload blocked: cold-start restore status is '${cloudRestoreStatus}' (${cloudRestoreError || 'remote state unverified'}). Refusing to overwrite remote database.`;
    lastBackupError = errMsg;
    console.error(`[CloudSync] ${errMsg}`);
    return { ok: false, error: errMsg };
  }

  const mutationTsBeforeUpload = lastLocalMutationAt;
  let buffer: Buffer;
  try {
    checkpointDatabase();
    buffer = hooks.serializeDb();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to serialize SQLite database';
    lastBackupError = msg;
    return { ok: false, error: msg };
  }

  const localSha = computeSha256(buffer);
  const maxAttempts = 2;

  if (isS3Configured()) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await s3PutPrivateObject(DB_OBJECT_PATH, buffer, 'application/octet-stream', 30000);
        if (res.ok) {
          const now = Date.now();
          lastBackupAt = now;
          lastBackupError = null;
          lastSyncedSha256 = localSha;
          lastSyncedEtag = res.etag || null;
          lastSyncedModified = new Date(now).toUTCString();
          lastSyncCheckedAt = now;
          lastCloudFreshCheckAt = now;
          isCloudRestored = true;
          cloudRestoreStatus = 'restored';
          cloudRestoreError = null;
          if (lastLocalMutationAt === mutationTsBeforeUpload) {
            localDbDirty = false;
          }

          return {
            ok: true,
            status: res.status || 200,
            bytes: buffer.length,
          };
        }
        const errMsg = res.error || 'S3 backup upload failed';
        lastBackupError = errMsg;
        return { ok: false, status: res.status, error: errMsg };
      } catch (err: any) {
        const httpStatus = err?.$metadata?.httpStatusCode;
        const errMsg = err instanceof Error ? err.message : 'S3 backup network error';
        const isRetryable = !httpStatus || httpStatus >= 500 || httpStatus === 429;
        if (isRetryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        lastBackupError = errMsg;
        console.error('[CloudSync] Failed to push database snapshot to Yandex S3:', errMsg);
        return { ok: false, status: httpStatus, error: errMsg };
      }
    }
    return { ok: false, error: lastBackupError || 'Unknown S3 backup error' };
  }

  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const objectUrl = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${encodeObjectPath(DB_OBJECT_PATH)}`;

  await ensureBucketExists();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await hooks.fetchImpl(objectUrl, {
        method: 'POST',
        headers: {
          ...getSupabaseHeaders('application/octet-stream'),
          'x-upsert': 'true',
          'cache-control': '0',
        },
        body: new Uint8Array(buffer),
        cache: 'no-store',
        signal: AbortSignal.timeout(30000),
      });

      if (res.ok) {
        const now = Date.now();
        const uploadedEtag = res.headers.get('etag')?.trim() || null;
        const uploadedModified = res.headers.get('last-modified')?.trim() || null;
        lastBackupAt = now;
        lastBackupError = null;
        lastSyncedSha256 = localSha;
        lastSyncedEtag = uploadedEtag;
        lastSyncedModified = uploadedModified;
        lastSyncCheckedAt = now;
        lastCloudFreshCheckAt = now;
        isCloudRestored = true;
        cloudRestoreStatus = 'restored';
        cloudRestoreError = null;
        if (lastLocalMutationAt === mutationTsBeforeUpload) {
          localDbDirty = false;
        }

        return {
          ok: true,
          status: res.status,
          bytes: buffer.length,
        };
      }

      const errText = await res.text().catch(() => '');
      const errMsg = `HTTP ${res.status}${errText ? `: ${errText.slice(0, 220)}` : ''}`;
      const isRetryable = res.status >= 500 || res.status === 429;
      if (isRetryable && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }

      lastBackupError = errMsg;
      console.error(`[CloudSync] Backup upload failed (${errMsg})`);
      return { ok: false, status: res.status, error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'backup network error';
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      lastBackupError = errMsg;
      console.error('[CloudSync] Failed to push database snapshot:', errMsg);
      return { ok: false, error: errMsg };
    }
  }

  return { ok: false, error: lastBackupError || 'Unknown backup error' };
}

function applyDownloadedDatabaseBuffer(buffer: Buffer): boolean {
  const remoteSha = computeSha256(buffer);
  const shouldReplace = !isCloudRestored || remoteSha !== lastSyncedSha256;

  if (shouldReplace) {
    hooks.replaceDb(buffer);
    if (hooks.replaceDb === replaceDatabaseWithBuffer) {
      ensureSchemaAndMigrations(getDb());
    }
    lastSyncedSha256 = remoteSha;
  }

  return shouldReplace;
}

/**
 * Strictly READ-ONLY pull of `db/apostles.db` from primary cloud storage (Yandex S3 or Supabase fallback).
 * - NEVER uploads/overwrites `db/apostles.db` (safe for GET requests on cold/warm Vercel instances).
 * - Uses SHA-256 comparison on freshly downloaded bytes so unchanged snapshots skip redundant DB reopens.
 */
async function pullDatabaseFromCloudInternal(options: {
  force?: boolean;
  minIntervalMs?: number;
}): Promise<SyncPullResult> {
  if (!isCloudStorageConfigured()) {
    isCloudRestored = true;
    cloudRestoreStatus = 'skipped';
    cloudRestoreError = null;
    return { updated: false, notModified: true };
  }

  const minInterval = options.minIntervalMs ?? 0;
  if (
    !options.force &&
    isCloudRestored &&
    minInterval > 0 &&
    Date.now() - lastSyncCheckedAt < minInterval
  ) {
    return { updated: false, notModified: true };
  }

  if (isS3Configured()) {
    const bucketName = getS3Bucket();
    try {
      const res = await s3GetObject(DB_OBJECT_PATH, { timeoutMs: SUPABASE_STARTUP_TIMEOUT_MS });
      if (res.status === 200 && res.buffer) {
        if (!isValidSqliteBuffer(res.buffer)) {
          const msg = `Remote S3 snapshot is not a valid SQLite database (${res.buffer.length} bytes)`;
          lastBackupError = msg;
          cloudRestoreStatus = 'failed';
          cloudRestoreError = msg;
          isCloudRestored = false;
          console.error(`[CloudSync] ${msg}`);
          return { updated: false, error: msg };
        }

        const shouldReplace = applyDownloadedDatabaseBuffer(res.buffer);
        const now = Date.now();
        lastSyncedEtag = res.etag || null;
        lastSyncedModified = res.lastModified || null;
        lastSyncCheckedAt = now;
        lastCloudFreshCheckAt = now;
        isCloudRestored = true;
        cloudRestoreStatus = 'restored';
        cloudRestoreError = null;
        lastBackupError = null;

        console.log(
          `[CloudSync] S3 cold-start restore succeeded: bucket=${bucketName}, path=${DB_OBJECT_PATH}, bytes=${res.buffer.length}, replaced=${shouldReplace}`
        );

        return {
          updated: shouldReplace,
          notModified: !shouldReplace,
        };
      }

      if (res.notFound) {
        // Transition fallback: if S3 doesn't have db/apostles.db yet, check Supabase read-only before running migration
        if (isSupabaseConfigured()) {
          const fallbackRes = await pullDatabaseFromSupabaseReadOnlyInternal();
          if (!fallbackRes.notFound && !fallbackRes.error) {
            return fallbackRes;
          }
        }
        const now = Date.now();
        lastSyncCheckedAt = now;
        lastCloudFreshCheckAt = now;
        isCloudRestored = true;
        cloudRestoreStatus = 'not_found';
        cloudRestoreError = null;
        console.log(
          `[CloudSync] S3 cold-start restore: remote file not found at ${bucketName}/${DB_OBJECT_PATH}; continuing with local DB.`
        );
        return { updated: false, notFound: true };
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'S3 restore failed';
      lastBackupError = errMsg;
      cloudRestoreStatus = 'failed';
      cloudRestoreError = errMsg;
      isCloudRestored = false;
      console.error('[CloudSync] S3 cold-start restore failed:', errMsg);
      return { updated: false, error: errMsg };
    }
  }

  return pullDatabaseFromSupabaseReadOnlyInternal();
}

async function pullDatabaseFromSupabaseReadOnlyInternal(): Promise<SyncPullResult> {
  if (!isSupabaseConfigured()) {
    return { updated: false, notFound: true };
  }

  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const cacheBuster = Date.now();
  const objectUrl = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${encodeObjectPath(DB_OBJECT_PATH)}?t=${cacheBuster}`;

  try {
    const res = await hooks.fetchImpl(objectUrl, {
      method: 'GET',
      headers: {
        ...getSupabaseHeaders(),
        'Cache-Control': 'no-cache, no-store, max-age=0',
        Pragma: 'no-cache',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(SUPABASE_STARTUP_TIMEOUT_MS),
    });

    if (res.ok) {
      const arrayBuffer = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (!isValidSqliteBuffer(buffer)) {
        const msg = `Remote snapshot is not a valid SQLite database (${buffer.length} bytes)`;
        lastBackupError = msg;
        cloudRestoreStatus = 'failed';
        cloudRestoreError = msg;
        isCloudRestored = false;
        console.error(`[CloudSync] ${msg}`);
        return { updated: false, error: msg };
      }

      const shouldReplace = applyDownloadedDatabaseBuffer(buffer);
      const now = Date.now();
      lastSyncedEtag = res.headers.get('etag')?.trim() || null;
      lastSyncedModified = res.headers.get('last-modified')?.trim() || null;
      lastSyncCheckedAt = now;
      lastCloudFreshCheckAt = now;
      isCloudRestored = true;
      cloudRestoreStatus = 'restored';
      cloudRestoreError = null;
      lastBackupError = null;

      console.log(
        `[CloudSync] Cold-start restore succeeded: bucket=${bucketName}, path=${DB_OBJECT_PATH}, bytes=${buffer.length}, replaced=${shouldReplace}`
      );

      return {
        updated: shouldReplace,
        notModified: !shouldReplace,
      };
    }

    if (res.status === 404) {
      const now = Date.now();
      lastSyncCheckedAt = now;
      lastCloudFreshCheckAt = now;
      isCloudRestored = true;
      cloudRestoreStatus = 'not_found';
      cloudRestoreError = null;
      console.log(
        `[CloudSync] Cold-start restore: remote file not found (HTTP 404) at ${bucketName}/${DB_OBJECT_PATH}; continuing with local DB.`
      );
      return { updated: false, notFound: true };
    }

    const errText = await res.text().catch(() => '');
    // Supabase Storage sometimes wraps object-not-found / bucket-not-found as HTTP 400
    if (res.status === 400 && /not[_\s-]?found|404/i.test(errText)) {
      const now = Date.now();
      lastSyncCheckedAt = now;
      lastCloudFreshCheckAt = now;
      isCloudRestored = true;
      cloudRestoreStatus = 'not_found';
      cloudRestoreError = null;
      console.log(
        `[CloudSync] Cold-start restore: remote file not found (HTTP 400) at ${bucketName}/${DB_OBJECT_PATH}; continuing with local DB.`
      );
      return { updated: false, notFound: true };
    }

    const errMsg = `Restore HTTP ${res.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`;
    lastBackupError = errMsg;
    cloudRestoreStatus = 'failed';
    cloudRestoreError = errMsg;
    isCloudRestored = false;
    console.error(`[CloudSync] Cold-start restore failed: ${errMsg}`);
    return { updated: false, error: errMsg };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'restore failed';
    lastBackupError = errMsg;
    cloudRestoreStatus = 'failed';
    cloudRestoreError = errMsg;
    isCloudRestored = false;
    console.error('[CloudSync] Cold-start restore failed:', errMsg);
    return { updated: false, error: errMsg };
  }
}

/**
 * Lightweight multi-container freshness check for warm serverless instances.
 * - Uses conditional GET (`IfNoneMatch` / `If-None-Match` / `If-Modified-Since`) so unchanged remote DB returns 304 with 0 downloaded bytes.
 * - Whenever a newer remote snapshot is detected, atomically swaps local DB and runs `ensureSchemaAndMigrations(getDb())`.
 */
async function syncIfCloudNewerInternal(options: {
  force?: boolean;
  minIntervalMs?: number;
} = {}): Promise<SyncPullResult> {
  if (!isCloudStorageConfigured()) {
    isCloudRestored = true;
    cloudRestoreStatus = 'skipped';
    cloudRestoreError = null;
    return { updated: false, notModified: true };
  }

  if (!isCloudRestored) {
    return pullDatabaseFromCloudInternal({ force: true });
  }

  const minInterval = options.minIntervalMs ?? 0;
  if (!options.force && minInterval > 0 && Date.now() - lastCloudFreshCheckAt < minInterval) {
    return { updated: false, notModified: true };
  }

  if (isS3Configured()) {
    try {
      const res = await s3GetObject(DB_OBJECT_PATH, {
        ifNoneMatch: lastSyncedEtag,
        timeoutMs: SUPABASE_STARTUP_TIMEOUT_MS,
      });

      if (res.notModified || res.status === 304) {
        const now = Date.now();
        if (res.etag) lastSyncedEtag = res.etag;
        lastCloudFreshCheckAt = now;
        lastSyncCheckedAt = now;
        return { updated: false, notModified: true };
      }

      if (res.notFound) {
        const now = Date.now();
        lastCloudFreshCheckAt = now;
        lastSyncCheckedAt = now;
        return { updated: false, notFound: true };
      }

      if (res.status === 200 && res.buffer) {
        if (res.etag && lastSyncedEtag && res.etag === lastSyncedEtag) {
          const now = Date.now();
          lastCloudFreshCheckAt = now;
          lastSyncCheckedAt = now;
          return { updated: false, notModified: true };
        }
        if (!isValidSqliteBuffer(res.buffer)) {
          const msg = `Remote S3 snapshot is not a valid SQLite database (${res.buffer.length} bytes)`;
          lastBackupError = msg;
          console.error(`[CloudSync] ${msg}`);
          return { updated: false, error: msg };
        }
        const shouldReplace = applyDownloadedDatabaseBuffer(res.buffer);
        const now = Date.now();
        lastSyncedEtag = res.etag || null;
        lastSyncedModified = res.lastModified || null;
        lastCloudFreshCheckAt = now;
        lastSyncCheckedAt = now;
        cloudRestoreStatus = 'restored';
        cloudRestoreError = null;
        lastBackupError = null;
        return {
          updated: shouldReplace,
          notModified: !shouldReplace,
        };
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'S3 freshness check failed';
      lastBackupError = errMsg;
      return { updated: false, error: errMsg };
    }
  }

  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const objectUrl = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${encodeObjectPath(DB_OBJECT_PATH)}?t=${Date.now()}`;

  const headers: Record<string, string> = {
    ...getSupabaseHeaders(),
    'Cache-Control': 'no-cache, no-store, max-age=0',
    Pragma: 'no-cache',
  };
  if (lastSyncedEtag) {
    headers['If-None-Match'] = lastSyncedEtag;
  } else if (lastSyncedModified) {
    headers['If-Modified-Since'] = lastSyncedModified;
  }

  try {
    const res = await hooks.fetchImpl(objectUrl, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(SUPABASE_STARTUP_TIMEOUT_MS),
    });

    if (res.status === 304) {
      const now = Date.now();
      const etag = res.headers.get('etag')?.trim();
      if (etag) lastSyncedEtag = etag;
      lastCloudFreshCheckAt = now;
      lastSyncCheckedAt = now;
      return { updated: false, notModified: true };
    }

    if (res.ok) {
      const remoteEtag = res.headers.get('etag')?.trim() || null;
      const remoteModified = res.headers.get('last-modified')?.trim() || null;
      if (remoteEtag && lastSyncedEtag && remoteEtag === lastSyncedEtag) {
        const now = Date.now();
        lastCloudFreshCheckAt = now;
        lastSyncCheckedAt = now;
        return { updated: false, notModified: true };
      }

      const arrayBuffer = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (!isValidSqliteBuffer(buffer)) {
        const msg = `Remote snapshot is not a valid SQLite database (${buffer.length} bytes)`;
        lastBackupError = msg;
        console.error(`[CloudSync] ${msg}`);
        return { updated: false, error: msg };
      }

      const shouldReplace = applyDownloadedDatabaseBuffer(buffer);
      const now = Date.now();
      lastSyncedEtag = remoteEtag;
      lastSyncedModified = remoteModified;
      lastCloudFreshCheckAt = now;
      lastSyncCheckedAt = now;
      cloudRestoreStatus = 'restored';
      cloudRestoreError = null;
      lastBackupError = null;
      return {
        updated: shouldReplace,
        notModified: !shouldReplace,
      };
    }

    if (res.status === 404) {
      const now = Date.now();
      lastCloudFreshCheckAt = now;
      lastSyncCheckedAt = now;
      return { updated: false, notFound: true };
    }

    const errText = await res.text().catch(() => '');
    if (res.status === 400 && /not[_\s-]?found|404/i.test(errText)) {
      const now = Date.now();
      lastCloudFreshCheckAt = now;
      lastSyncCheckedAt = now;
      return { updated: false, notFound: true };
    }

    const errMsg = `Freshness check HTTP ${res.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`;
    lastBackupError = errMsg;
    return { updated: false, error: errMsg };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'freshness check failed';
    lastBackupError = errMsg;
    return { updated: false, error: errMsg };
  }
}

export async function syncIfCloudNewer(options: {
  force?: boolean;
  minIntervalMs?: number;
} = {}): Promise<SyncPullResult> {
  if (!isCloudStorageConfigured()) {
    isCloudRestored = true;
    cloudRestoreStatus = 'skipped';
    cloudRestoreError = null;
    return { updated: false, notModified: true };
  }
  return enqueueSyncOp(() => syncIfCloudNewerInternal(options));
}

/**
 * Downloads the latest SQLite snapshot directly from cloud storage
 * and hot-swaps local DB whenever the SHA-256 hash differs from our local state.
 * Strictly read-only: NEVER uploads to cloud storage.
 */
export async function syncCloudDatabase(options: {
  force?: boolean;
  minIntervalMs?: number;
} = {}): Promise<SyncPullResult> {
  if (!isCloudStorageConfigured()) {
    isCloudRestored = true;
    cloudRestoreStatus = 'skipped';
    cloudRestoreError = null;
    return { updated: false, notModified: true };
  }
  return enqueueSyncOp(() => pullDatabaseFromCloudInternal(options));
}

/**
 * Restores the latest SQLite snapshot from cloud storage once per container lifetime.
 */
export async function ensureCloudDatabaseRestored(): Promise<void> {
  if (!isCloudStorageConfigured()) {
    cloudRestoreStatus = 'skipped';
    cloudRestoreError = null;
    isCloudRestored = true;
    return;
  }

  if (isCloudRestored) {
    return;
  }

  if (!restorePromise) {
    restorePromise = syncCloudDatabase({ force: true })
      .then((res) => {
        if (res.error) {
          restorePromise = null;
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'restore failed';
        cloudRestoreStatus = 'failed';
        cloudRestoreError = msg;
        lastBackupError = msg;
        isCloudRestored = false;
        restorePromise = null;
        console.error('[CloudSync] Cold-start restore exception:', msg);
      });
  }

  await restorePromise;
}

/**
 * Checkpoints SQLite (DELETE journal mode), serializes the database, and uploads it to
 * Yandex S3 (private) or Supabase Storage fallback. MUST ONLY be called after real DB mutations.
 */
export async function pushDatabaseBackupNow(): Promise<SyncPushResult> {
  if (!isCloudStorageConfigured()) {
    return { ok: false, error: 'Cloud storage is not configured' };
  }
  return enqueueSyncOp(() => uploadCurrentDatabaseInternal());
}

export const uploadDatabaseToCloud = pushDatabaseBackupNow;

let bgBackupPendingPromise: Promise<SyncPushResult> | null = null;
let bgBackupResolvers: Array<(res: SyncPushResult) => void> = [];
let bgBackupTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Schedules a non-blocking debounced cloud DB snapshot upload in the background.
 * Rapid lightweight mutations (reactions, listening heartbeats, views) coalesce into
 * a single S3 PutObject and register with Vercel `waitUntil` so serverless never drops writes.
 */
export function scheduleBackgroundCloudBackup(debounceMs = 150): Promise<SyncPushResult> {
  if (!isCloudStorageConfigured()) {
    return Promise.resolve({ ok: true });
  }
  if (!bgBackupPendingPromise) {
    bgBackupPendingPromise = new Promise<SyncPushResult>((resolve) => {
      bgBackupResolvers.push(resolve);
    });
    const flush = () => {
      bgBackupTimer = null;
      const resolvers = bgBackupResolvers;
      bgBackupResolvers = [];
      bgBackupPendingPromise = null;
      pushDatabaseBackupNow()
        .catch((err): SyncPushResult => {
          const msg = err instanceof Error ? err.message : 'background backup error';
          console.warn('[CloudSync] Background DB backup failed:', msg);
          return { ok: false, error: msg };
        })
        .then((result) => {
          for (const resolveFn of resolvers) resolveFn(result);
        });
    };
    if (debounceMs <= 0) {
      queueMicrotask(flush);
    } else {
      bgBackupTimer = setTimeout(flush, debounceMs);
    }
    try {
      waitUntil(bgBackupPendingPromise);
    } catch {}
  }
  return bgBackupPendingPromise;
}

/**
 * VPS startup bootstrap:
 * - If a non-empty local apostles.db already exists on disk (and FORCE_S3_RESTORE_ON_BOOT !== 'true'),
 *   keep the local file authoritative without downloading from S3.
 * - If local apostles.db does not exist on disk, download the latest snapshot from Yandex Object Storage
 *   and write it to the local disk path.
 */
export async function ensureVpsStartupDatabaseReady(dbExistedBeforeBoot: boolean): Promise<{
  action: 'restored_from_cloud' | 'kept_local' | 'cloud_not_configured' | 'cloud_not_found' | 'restore_failed';
  error?: string;
}> {
  if (!isCloudStorageConfigured()) {
    isCloudRestored = true;
    cloudRestoreStatus = 'skipped';
    cloudRestoreError = null;
    return { action: 'cloud_not_configured' };
  }

  const forceRestore = process.env.FORCE_S3_RESTORE_ON_BOOT?.trim().toLowerCase() === 'true';
  if (dbExistedBeforeBoot && !forceRestore) {
    markLocalDatabaseAuthoritative();
    console.log(
      `[CloudSync] VPS startup: local database found at ${getDbPath()}; using local disk directly with background S3 backups.`
    );
    return { action: 'kept_local' };
  }

  console.log(
    `[CloudSync] VPS startup: ${forceRestore ? 'FORCE_S3_RESTORE_ON_BOOT enabled' : 'local database not found on disk'}; downloading ${DB_OBJECT_PATH} from cloud storage...`
  );
  await ensureCloudDatabaseRestored();

  if (cloudRestoreStatus === 'restored') {
    localDbDirty = false;
    return { action: 'restored_from_cloud' };
  }
  if (cloudRestoreStatus === 'not_found') {
    return { action: 'cloud_not_found' };
  }
  console.error(
    `[CloudSync] CRITICAL: Startup restore failed (${cloudRestoreError || 'unknown error'}). Remote S3 backup uploads remain locked to protect existing remote data.`
  );
  return { action: 'restore_failed', error: cloudRestoreError || 'restore failed' };
}

/**
 * Background / graceful-shutdown S3 backup helper for VPS mode.
 */
export async function syncLocalDatabaseBackupIfNeeded(options: {
  force?: boolean;
  reason?: string;
} = {}): Promise<{ skipped: boolean; result?: SyncPushResult }> {
  if (!isCloudStorageConfigured()) {
    return { skipped: true };
  }
  if (!options.force && !localDbDirty) {
    return { skipped: true };
  }

  const reason = options.reason || 'background';
  const result = await pushDatabaseBackupNow();
  if (result.ok) {
    console.log(
      `[CloudSync] VPS backup (${reason}) uploaded ${result.bytes ?? 0} bytes to ${DB_OBJECT_PATH}`
    );
  } else {
    console.error(`[CloudSync] VPS backup (${reason}) failed: ${result.error || 'unknown error'}`);
  }
  return { skipped: false, result };
}

/**
 * Uploads a media file (MP3, OGG, M4A, cover image, avatar, creation) to Yandex Object Storage
 * (`uploads/...`, public-read, immutable) or falls back to Supabase Storage (`media/...`).
 */
export async function uploadMediaToCloudDetailed(
  filename: string,
  buffer: Buffer,
  mimeType: string
): Promise<{ ok: boolean; error?: string }> {
  const trimmedMime = typeof mimeType === 'string' ? mimeType.trim() : '';
  const effectiveMime =
    trimmedMime && trimmedMime !== 'application/octet-stream'
      ? trimmedMime
      : guessMediaContentType(filename, 'application/octet-stream');

  if (isS3Configured()) {
    const s3Key = buildSafeS3MediaKey(filename);
    try {
      const ok = await s3PutPublicMediaObject(s3Key, buffer, effectiveMime);
      return { ok };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Yandex S3 upload error';
      console.warn('[CloudSync] Yandex S3 media upload error:', errMsg);
      return { ok: false, error: errMsg };
    }
  }

  const sbOk = await uploadMediaToSupabase(filename, buffer, effectiveMime);
  return { ok: sbOk, error: sbOk ? undefined : 'Supabase Storage upload failed' };
}

export async function uploadMediaToCloud(
  filename: string,
  buffer: Buffer,
  mimeType: string
): Promise<boolean> {
  const res = await uploadMediaToCloudDetailed(filename, buffer, mimeType);
  return res.ok;
}

export async function uploadMediaToSupabase(
  filename: string,
  buffer: Buffer,
  mimeType: string
): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const objectPath = buildMediaObjectPath(filename);

  try {
    await ensureBucketExists();
    const res = await hooks.fetchImpl(
      `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${encodeObjectPath(objectPath)}`,
      {
        method: 'POST',
        headers: {
          ...getSupabaseHeaders(mimeType || 'application/octet-stream'),
          'x-upsert': 'true',
          'cache-control': '31536000',
        },
        body: new Uint8Array(buffer),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(`[CloudSync] Media upload failed (${res.status}): ${errText.slice(0, 200)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[CloudSync] Media upload error:', err instanceof Error ? err.message : 'unknown error');
    return false;
  }
}

/**
 * Generates a short-lived signed upload URL for direct browser-to-cloud Storage uploads.
 * Prefers Yandex Object Storage S3 (`uploads/...`, Bucket/Key/ContentType only), falling back to Supabase.
 */
export async function createSignedMediaUploadUrl(
  filename: string,
  mimeType?: string
): Promise<{
  signedUrl: string;
  token?: string;
  objectPath: string;
  provider?: 's3' | 'supabase';
  headers?: Record<string, string>;
} | null> {
  const trimmedMime = typeof mimeType === 'string' ? mimeType.trim() : '';
  const effectiveMime =
    trimmedMime && trimmedMime !== 'application/octet-stream'
      ? trimmedMime
      : guessMediaContentType(filename, 'application/octet-stream');

  if (isS3Configured()) {
    const s3Key = buildSafeS3MediaKey(filename);
    try {
      const signed = await s3CreatePresignedMediaPutUrl(s3Key, effectiveMime);
      if (signed) {
        return {
          signedUrl: signed.signedUrl,
          objectPath: signed.objectPath,
          provider: 's3',
          headers: signed.headers,
        };
      }
    } catch (err) {
      console.warn('[CloudSync] Failed to sign Yandex S3 upload URL:', err instanceof Error ? err.message : 'unknown error');
      return null;
    }
  }

  if (!isSupabaseConfigured()) return null;
  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const objectPath = buildMediaObjectPath(filename);

  try {
    await ensureBucketExists();
    const res = await hooks.fetchImpl(
      `${baseUrl}/storage/v1/object/upload/sign/${encodeURIComponent(bucketName)}/${encodeObjectPath(objectPath)}`,
      {
        method: 'POST',
        headers: {
          ...getSupabaseHeaders('application/json'),
          'x-upsert': 'true',
        },
        body: JSON.stringify({}),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(`[CloudSync] Signed upload URL error (${res.status}): ${errText.slice(0, 200)}`);
      return null;
    }
    const payload = (await res.json().catch(() => ({}))) as { url?: string; token?: string };
    if (!payload.url) return null;

    const fullSignedUrl = payload.url.startsWith('http')
      ? payload.url
      : payload.url.startsWith('/storage/v1')
        ? `${baseUrl}${payload.url}`
        : `${baseUrl}/storage/v1${payload.url.startsWith('/') ? '' : '/'}${payload.url}`;

    return {
      signedUrl: fullSignedUrl,
      token: payload.token,
      objectPath,
      provider: 'supabase',
      headers: {
        'Content-Type': mimeType || 'application/octet-stream',
        'x-upsert': 'true',
      },
    };
  } catch (err) {
    console.warn('[CloudSync] Failed to sign upload URL:', err instanceof Error ? err.message : 'unknown error');
    return null;
  }
}

/**
 * Fetches a media file from Supabase Storage, forwarding HTTP Range headers so browsers
 * can seek smoothly through MP3/WAV tracks via 206 Partial Content.
 */
export async function fetchMediaFromSupabase(
  filename: string,
  rangeHeader?: string
): Promise<{
  status: number;
  contentType: string;
  contentLength?: string;
  contentRange?: string;
  body: Buffer;
} | null> {
  if (!isSupabaseConfigured()) return null;
  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const objectPath = buildMediaObjectPath(filename);

  try {
    const key = getSupabaseKey();
    const headers: Record<string, string> = {
      apikey: key,
      Authorization: `Bearer ${key}`,
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }

    const res = await hooks.fetchImpl(
      `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${encodeObjectPath(objectPath)}`,
      { method: 'GET', headers }
    );
    if (res.status === 416) {
      return {
        status: 416,
        contentType: 'text/plain',
        contentRange: res.headers.get('content-range') || undefined,
        body: Buffer.alloc(0),
      };
    }
    if (!res.ok && res.status !== 206) {
      return null;
    }
    const arrayBuffer = await res.arrayBuffer();
    return {
      status: res.status,
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      contentLength: res.headers.get('content-length') || undefined,
      contentRange: res.headers.get('content-range') || undefined,
      body: Buffer.from(arrayBuffer),
    };
  } catch (err) {
    console.warn('[CloudSync] Failed to fetch media from Supabase:', err instanceof Error ? err.message : 'unknown error');
    return null;
  }
}

export async function deleteMediaFromSupabase(filename: string): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  const baseUrl = getSupabaseBaseUrl();
  const bucketName = getBucketName();
  const objectPath = buildMediaObjectPath(filename);

  try {
    const res = await hooks.fetchImpl(
      `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${encodeObjectPath(objectPath)}`,
      {
        method: 'DELETE',
        headers: getSupabaseHeaders('application/json'),
      }
    );
    return res.ok || res.status === 404;
  } catch (err) {
    console.warn('[CloudSync] Failed to delete media from Supabase:', err instanceof Error ? err.message : 'unknown error');
    return false;
  }
}

export async function deleteMediaFromCloud(filename: string): Promise<boolean> {
  let ok = false;
  if (isS3Configured()) {
    try {
      const s3Key = buildSafeS3MediaKey(filename);
      ok = await s3DeleteObject(s3Key);
    } catch (err) {
      console.warn('[CloudSync] Failed to delete media from Yandex S3:', err instanceof Error ? err.message : 'unknown error');
    }
  }
  if (isSupabaseConfigured()) {
    const sbOk = await deleteMediaFromSupabase(filename);
    ok = ok || sbOk;
  }
  return ok;
}

export function markDatabaseMigratedToS3State(meta: {
  bytes: number;
  sha256: string;
  etag?: string | null;
}): void {
  const now = Date.now();
  lastBackupAt = now;
  lastBackupError = null;
  lastSyncedSha256 = meta.sha256;
  lastSyncedEtag = meta.etag || null;
  lastSyncedModified = new Date(now).toUTCString();
  lastSyncCheckedAt = now;
  lastCloudFreshCheckAt = now;
  isCloudRestored = true;
  cloudRestoreStatus = 'restored';
  cloudRestoreError = null;
}

export function getCloudSyncStatus() {
  const isVercel = Boolean(process.env.VERCEL);
  const s3Cfg = getS3Config();
  const s3Ready = s3Cfg.configured;
  const supabaseReady = isSupabaseConfigured();
  const cloudReady = s3Ready || supabaseReady;
  const bucketName = s3Ready ? s3Cfg.bucket : getBucketName();
  const storageProvider = s3Ready ? 'yandex-s3' : supabaseReady ? 'supabase' : 'local';

  return {
    environment: isVercel ? 'vercel-serverless' : 'node-server',
    sync_mode: isServerlessCloudSyncMode()
      ? 'serverless-write-through'
      : 'vps-local-periodic-backup',
    database_path: getDbPath(),
    s3Configured: s3Ready,
    s3Bucket: s3Ready ? s3Cfg.bucket : null,
    s3Endpoint: s3Ready ? s3Cfg.endpoint : null,
    s3PublicBaseUrl: s3Ready ? s3Cfg.publicBaseUrl : null,
    supabaseConfigured: supabaseReady,
    storage_provider: storageProvider,
    bucketName,
    dbObjectPath: DB_OBJECT_PATH,
    cloudRestoreStatus,
    cloudRestoreError,
    isCloudRestored,
    local_db_dirty: localDbDirty,
    backup_interval_minutes: Math.round(resolveVpsBackupIntervalMs() / 60000),
    cloud_persistence_enabled: cloudReady,
    direct_media_upload_enabled: cloudReady,
    storage_bucket: cloudReady ? bucketName : null,
    storage_mode: s3Ready
      ? 'yandex-s3-cloud-synced-sqlite'
      : supabaseReady
        ? 'supabase-cloud-synced-sqlite'
        : isVercel
          ? 'vercel-tmp-with-bundled-seed'
          : 'local-persistent-sqlite',
    last_backup_at: lastBackupAt ? new Date(lastBackupAt).toISOString() : null,
    last_backup_error: lastBackupError,
    last_synced_sha256: lastSyncedSha256 ? lastSyncedSha256.slice(0, 12) : null,
    last_synced_etag: lastSyncedEtag,
    last_synced_modified: lastSyncedModified,
  };
}

/**
 * Internal helper for unit tests to inject mock fetch/S3/db hooks and reset in-memory sync state.
 */
export function _configureCloudSyncForTests(
  partial?: Partial<CloudSyncHooks> & {
    s3SendImpl?: S3CommandSendOverride | null;
    s3PresignImpl?: ((key: string, contentType: string) => Promise<string>) | null;
  }
) {
  isCloudRestored = false;
  restorePromise = null;
  cloudRestoreStatus = 'skipped';
  cloudRestoreError = null;
  bucketEnsured = false;
  lastBackupAt = 0;
  lastBackupError = null;
  lastSyncedSha256 = null;
  lastSyncedEtag = null;
  lastSyncedModified = null;
  lastSyncCheckedAt = 0;
  lastCloudFreshCheckAt = 0;
  localDbDirty = false;
  lastLocalMutationAt = 0;
  syncQueue = Promise.resolve();
  if (bgBackupTimer) {
    clearTimeout(bgBackupTimer);
    bgBackupTimer = null;
  }
  const staleResolvers = bgBackupResolvers;
  bgBackupResolvers = [];
  bgBackupPendingPromise = null;
  for (const r of staleResolvers) r({ ok: false, error: 'reset for test' });
  hooks = {
    fetchImpl: partial?.fetchImpl || fetch,
    serializeDb: partial?.serializeDb || serializeDatabase,
    replaceDb: partial?.replaceDb || replaceDatabaseWithBuffer,
  };
  _configureS3ForTests(
    partial?.s3SendImpl !== undefined || partial?.s3PresignImpl !== undefined
      ? {
          sendImpl: partial?.s3SendImpl ?? null,
          presignImpl: partial?.s3PresignImpl ?? null,
        }
      : undefined
  );
}
