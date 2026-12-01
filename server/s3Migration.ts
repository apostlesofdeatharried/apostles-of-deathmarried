import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  checkpointDatabase,
  ensureSchemaAndMigrations,
  getDb,
  replaceDatabaseWithBuffer,
  serializeDatabase,
} from './db.js';
import {
  getCloudFetchImpl,
  getSupabaseBucketName,
  isSupabaseConfigured,
  markDatabaseMigratedToS3State,
} from './cloudSync.js';
import {
  guessMediaContentType,
  isS3Configured,
  normalizeUploadSubpath,
  s3HeadObject,
  s3ListKeysByPrefix,
  s3PutPrivateObject,
  s3PutPublicMediaObject,
} from './s3Storage.js';

export interface MigrationFileError {
  key: string;
  error: string;
}

export interface SupabaseToS3MigrationReport {
  ok: boolean;
  db_migrated: boolean;
  db_source: 'supabase' | 'local';
  db_bytes: number;
  total_found: number;
  migrated: number;
  skipped: number;
  errors: MigrationFileError[];
}

interface CandidateMediaItem {
  s3Key: string;
  subpath: string;
  supabasePaths: Set<string>;
  preferredContentType?: string;
}

function getSupabaseBaseUrl(): string {
  return (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
}

function getSupabaseHeaders(contentType?: string): Record<string, string> {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
  if (contentType) headers['Content-Type'] = contentType;
  return headers;
}

function encodeObjectPath(objectPath: string): string {
  return objectPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function isValidSqliteBuffer(buffer: Buffer): boolean {
  return buffer.length > 100 && buffer.subarray(0, 15).toString('utf8') === 'SQLite format 3';
}

async function listSupabaseObjectsRecursive(
  prefix: string,
  depth = 0,
  results: Array<{ path: string; mimeType?: string }> = []
): Promise<Array<{ path: string; mimeType?: string }>> {
  if (!isSupabaseConfigured() || depth > 4) return results;
  const baseUrl = getSupabaseBaseUrl();
  const bucket = getSupabaseBucketName();
  const fetchImpl = getCloudFetchImpl();
  let offset = 0;
  const limit = 1000;

  while (true) {
    const res = await fetchImpl(
      `${baseUrl}/storage/v1/object/list/${encodeURIComponent(bucket)}`,
      {
        method: 'POST',
        headers: getSupabaseHeaders('application/json'),
        body: JSON.stringify({
          prefix,
          limit,
          offset,
          sortBy: { column: 'name', order: 'asc' },
        }),
        signal: AbortSignal.timeout(20000),
      }
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase list failed for '${prefix}' (HTTP ${res.status}): ${errText.slice(0, 160)}`);
    }

    const entries = (await res.json().catch(() => [])) as Array<{
      name?: string;
      id?: string | null;
      metadata?: { mimetype?: string } | null;
    }>;

    if (!Array.isArray(entries) || entries.length === 0) break;

    for (const entry of entries) {
      const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
      if (!name || name === '.emptyFolderPlaceholder') continue;
      const fullPath = prefix ? `${prefix.replace(/\/+$/, '')}/${name}` : name;

      // Skip private SQLite folder when listing root
      if (fullPath === 'db' || fullPath.startsWith('db/')) continue;

      const isFolder = entry.id === null && !entry.metadata;
      if (isFolder) {
        await listSupabaseObjectsRecursive(fullPath, depth + 1, results);
      } else {
        results.push({
          path: fullPath,
          mimeType: entry?.metadata?.mimetype || undefined,
        });
      }
    }

    if (entries.length < limit) break;
    offset += limit;
  }

  return results;
}

async function downloadFromSupabasePath(
  objectPath: string
): Promise<{ buffer: Buffer; contentType?: string } | null> {
  if (!isSupabaseConfigured()) return null;
  const baseUrl = getSupabaseBaseUrl();
  const bucket = getSupabaseBucketName();
  const fetchImpl = getCloudFetchImpl();

  const res = await fetchImpl(
    `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}?t=${Date.now()}`,
    {
      method: 'GET',
      headers: {
        ...getSupabaseHeaders(),
        'Cache-Control': 'no-cache, no-store, max-age=0',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(30000),
    }
  );

  if (res.status === 404) return null;
  if (res.status === 400) {
    const errText = await res.text().catch(() => '');
    if (/not[_\s-]?found|404/i.test(errText)) return null;
    throw new Error(`HTTP 400 downloading '${objectPath}': ${errText.slice(0, 160)}`);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} downloading '${objectPath}': ${errText.slice(0, 160)}`);
  }

  const ab = await res.arrayBuffer();
  return {
    buffer: Buffer.from(ab),
    contentType: res.headers.get('content-type') || undefined,
  };
}

function addMediaCandidate(
  map: Map<string, CandidateMediaItem>,
  rawRef: string | null | undefined,
  supabaseObjectPath?: string,
  preferredContentType?: string
) {
  if (!rawRef || typeof rawRef !== 'string') return;
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.includes('..')) return;
  if (trimmed.startsWith('/assets/') || trimmed.startsWith('/audio/')) return;

  let subpath: string | null = null;
  let inferredSupabasePath = supabaseObjectPath;

  if (trimmed.startsWith('/uploads/')) {
    subpath = normalizeUploadSubpath(trimmed.split('?')[0].split('#')[0]);
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (/supabase\.(co|in)/i.test(parsed.hostname)) {
        const match = parsed.pathname.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)?\/?[^/]+\/(.+)$/i);
        if (match && match[1]) {
          const decodedObj = decodeURIComponent(match[1]);
          if (decodedObj === 'db/apostles.db' || decodedObj.startsWith('db/')) return;
          inferredSupabasePath = inferredSupabasePath || decodedObj;
          const stripped = decodedObj.replace(/^media\//, '').replace(/^uploads\//, '');
          subpath = normalizeUploadSubpath(stripped);
        }
      }
    } catch {
      return;
    }
  } else if (supabaseObjectPath) {
    const stripped = trimmed.replace(/^media\//, '').replace(/^uploads\//, '');
    subpath = normalizeUploadSubpath(stripped);
  }

  if (!subpath) return;
  const s3Key = `uploads/${subpath}`;

  let item = map.get(s3Key);
  if (!item) {
    item = {
      s3Key,
      subpath,
      supabasePaths: new Set<string>(),
      preferredContentType,
    };
    map.set(s3Key, item);
  }

  if (preferredContentType && !item.preferredContentType) {
    item.preferredContentType = preferredContentType;
  }
  if (inferredSupabasePath) {
    item.supabasePaths.add(inferredSupabasePath);
  }
  // Standard locations where Supabase may store uploaded media
  item.supabasePaths.add(`media/${subpath}`);
  item.supabasePaths.add(`uploads/${subpath}`);
  const baseName = path.posix.basename(subpath);
  if (baseName && baseName !== subpath) {
    item.supabasePaths.add(`media/${baseName}`);
    item.supabasePaths.add(`uploads/${baseName}`);
  }
}

export async function runSupabaseToS3Migration(options: {
  uploadDir: string;
}): Promise<SupabaseToS3MigrationReport> {
  if (!isS3Configured()) {
    throw new Error(
      'Yandex Object Storage (S3) не настроен. Задайте S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY.'
    );
  }

  const errors: MigrationFileError[] = [];
  let dbSource: 'supabase' | 'local' = 'local';

  // Step 1: Migrate apostles.db -> S3 db/apostles.db (ACL: private)
  const existingDbHead = await s3HeadObject('db/apostles.db').catch(() => ({ exists: false }));
  if (!existingDbHead.exists && isSupabaseConfigured()) {
    try {
      const sbDb = await downloadFromSupabasePath('db/apostles.db');
      if (sbDb && isValidSqliteBuffer(sbDb.buffer)) {
        replaceDatabaseWithBuffer(sbDb.buffer);
        ensureSchemaAndMigrations(getDb());
        dbSource = 'supabase';
      }
    } catch (err: any) {
      errors.push({
        key: 'db/apostles.db (pull from Supabase)',
        error: err?.message || 'Failed to download db/apostles.db from Supabase',
      });
    }
  }

  checkpointDatabase();
  const dbBuffer = serializeDatabase();
  if (!isValidSqliteBuffer(dbBuffer)) {
    throw new Error('Текущая база apostles.db повреждена или пуста — перенос прерван.');
  }

  const dbPutRes = await s3PutPrivateObject(
    'db/apostles.db',
    dbBuffer,
    'application/octet-stream',
    30000
  );
  if (!dbPutRes.ok) {
    throw new Error(dbPutRes.error || 'Не удалось сохранить db/apostles.db в Yandex S3.');
  }

  markDatabaseMigratedToS3State({
    bytes: dbBuffer.length,
    sha256: crypto.createHash('sha256').update(dbBuffer).digest('hex'),
    etag: dbPutRes.etag,
  });

  // Step 2: Collect all media candidates from Supabase Storage and apostles.db tables
  const candidates = new Map<string, CandidateMediaItem>();

  if (isSupabaseConfigured()) {
    for (const prefix of ['media', 'uploads', '']) {
      try {
        const listed = await listSupabaseObjectsRecursive(prefix);
        for (const obj of listed) {
          addMediaCandidate(candidates, obj.path, obj.path, obj.mimeType);
        }
      } catch (err: any) {
        errors.push({
          key: `supabase:list:${prefix || 'root'}`,
          error: err?.message || 'Failed to list Supabase objects',
        });
      }
    }
  }

  const activeDb = getDb();
  const tableColumns: Array<{ sql: string }> = [
    { sql: 'SELECT audio_url as ref FROM tracks WHERE audio_url IS NOT NULL' },
    { sql: 'SELECT audio_url as ref FROM singles WHERE audio_url IS NOT NULL' },
    { sql: 'SELECT cover_url as ref FROM singles WHERE cover_url IS NOT NULL' },
    { sql: 'SELECT cover_url as ref FROM albums WHERE cover_url IS NOT NULL' },
    { sql: 'SELECT avatar_url as ref FROM profiles WHERE avatar_url IS NOT NULL' },
    { sql: 'SELECT banner_url as ref FROM profiles WHERE banner_url IS NOT NULL' },
    { sql: 'SELECT image_url as ref FROM creations WHERE image_url IS NOT NULL' },
    { sql: 'SELECT media_url as ref FROM community_posts WHERE media_url IS NOT NULL' },
    { sql: 'SELECT storage_path as ref, mime_type as mime FROM audio_files WHERE storage_path IS NOT NULL' },
    { sql: 'SELECT storage_path as ref FROM archive_images WHERE storage_path IS NOT NULL' },
  ];

  for (const querySpec of tableColumns) {
    try {
      const rows = activeDb.prepare(querySpec.sql).all() as Array<{ ref?: string; mime?: string }>;
      for (const row of rows) {
        addMediaCandidate(candidates, row.ref, undefined, row.mime || undefined);
      }
    } catch {
      // Ignore if optional column/table does not exist
    }
  }

  try {
    const blobRows = activeDb
      .prepare('SELECT filename, mime_type FROM uploaded_blobs')
      .all() as Array<{ filename?: string; mime_type?: string }>;
    for (const row of blobRows) {
      if (row.filename) {
        addMediaCandidate(candidates, `/uploads/${row.filename}`, undefined, row.mime_type || undefined);
      }
    }
  } catch {}

  // Also include any files present on local upload directories if not already indexed
  const publicUploadsDir = path.resolve(process.cwd(), 'public', 'uploads');
  for (const dir of [options.uploadDir, publicUploadsDir]) {
    try {
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir)) {
          const full = path.join(dir, entry);
          try {
            if (fs.statSync(full).isFile()) {
              addMediaCandidate(candidates, `/uploads/${entry}`);
            }
          } catch {}
        }
      }
    } catch {}
  }

  // Step 3: Fetch already existing keys in Yandex S3 under uploads/ to skip duplicates
  let existingS3Keys = new Set<string>();
  try {
    existingS3Keys = await s3ListKeysByPrefix('uploads/');
  } catch (err: any) {
    errors.push({
      key: 's3:list:uploads/',
      error: err?.message || 'Failed to list existing objects in Yandex S3',
    });
  }

  let migrated = 0;
  let skipped = 0;
  const totalFound = candidates.size;

  for (const item of candidates.values()) {
    if (existingS3Keys.has(item.s3Key)) {
      skipped += 1;
      continue;
    }

    let fileBuffer: Buffer | null = null;
    let detectedContentType = item.preferredContentType;

    // 3a. Try downloading from Supabase Storage
    if (isSupabaseConfigured()) {
      for (const sbPath of item.supabasePaths) {
        try {
          const downloaded = await downloadFromSupabasePath(sbPath);
          if (downloaded && downloaded.buffer.length > 0) {
            fileBuffer = downloaded.buffer;
            if (downloaded.contentType && downloaded.contentType !== 'application/octet-stream') {
              detectedContentType = downloaded.contentType;
            }
            break;
          }
        } catch (err: any) {
          errors.push({
            key: `${item.s3Key} (${sbPath})`,
            error: err?.message || 'Supabase download failed',
          });
        }
      }
    }

    // 3b. Fallback: SQLite uploaded_blobs table
    if (!fileBuffer) {
      try {
        const baseName = path.posix.basename(item.subpath);
        const blobRow = activeDb
          .prepare('SELECT mime_type, data FROM uploaded_blobs WHERE filename = ? OR filename = ? LIMIT 1')
          .get(item.subpath, baseName) as { mime_type?: string; data?: Buffer } | undefined;
        if (blobRow?.data) {
          fileBuffer = Buffer.isBuffer(blobRow.data) ? blobRow.data : Buffer.from(blobRow.data);
          if (blobRow.mime_type && !detectedContentType) {
            detectedContentType = blobRow.mime_type;
          }
        }
      } catch {}
    }

    // 3c. Fallback: Local disk upload directories
    if (!fileBuffer) {
      for (const dir of [options.uploadDir, publicUploadsDir]) {
        const resolvedBase = path.resolve(dir);
        const candidatePath = path.resolve(dir, item.subpath);
        if (candidatePath.startsWith(resolvedBase + path.sep) && fs.existsSync(candidatePath)) {
          try {
            if (fs.statSync(candidatePath).isFile()) {
              fileBuffer = fs.readFileSync(candidatePath);
              break;
            }
          } catch {}
        }
      }
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      errors.push({
        key: item.s3Key,
        error: 'Исходный файл не найден ни в Supabase Storage, ни в локальном кэше.',
      });
      continue;
    }

    try {
      const contentType =
        detectedContentType && detectedContentType !== 'application/octet-stream'
          ? detectedContentType
          : guessMediaContentType(item.s3Key);
      await s3PutPublicMediaObject(item.s3Key, fileBuffer, contentType, 30000);
      existingS3Keys.add(item.s3Key);
      migrated += 1;
    } catch (err: any) {
      errors.push({
        key: item.s3Key,
        error: err?.message || 'S3 upload failed',
      });
    }
  }

  return {
    ok: errors.length === 0,
    db_migrated: true,
    db_source: dbSource,
    db_bytes: dbBuffer.length,
    total_found: totalFound,
    migrated,
    skipped,
    errors,
  };
}
