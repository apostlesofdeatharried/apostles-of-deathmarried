import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { transliterateToAsciiSlug } from '../src/utils/logic.js';

const DEFAULT_S3_ENDPOINT = 'https://storage.yandexcloud.net';
const DEFAULT_S3_REGION = 'ru-central1';

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  configured: boolean;
}

export interface S3GetResult {
  status: number;
  notModified?: boolean;
  notFound?: boolean;
  buffer?: Buffer;
  etag?: string | null;
  lastModified?: string | null;
  contentType?: string | null;
}

export type S3CommandSendOverride = (command: any) => Promise<any>;

let cachedClient: S3Client | null = null;
let cachedClientSignature = '';
let testSendOverride: S3CommandSendOverride | null = null;
let testPresignOverride: ((key: string, contentType: string) => Promise<string>) | null = null;

export function getS3Config(): S3Config {
  const endpoint = (process.env.S3_ENDPOINT || DEFAULT_S3_ENDPOINT).trim().replace(/\/+$/, '');
  const region = (process.env.S3_REGION || DEFAULT_S3_REGION).trim() || DEFAULT_S3_REGION;
  const bucket = (process.env.S3_BUCKET || '').trim();
  const accessKeyId = (process.env.S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.S3_SECRET_ACCESS_KEY || '').trim();
  const rawPublicBase = (process.env.S3_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  const publicBaseUrl =
    rawPublicBase || (bucket ? `${endpoint}/${encodeURIComponent(bucket)}` : '');
  const configured = Boolean(bucket && accessKeyId && secretAccessKey);

  return {
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl,
    configured,
  };
}

export function isS3Configured(): boolean {
  return getS3Config().configured;
}

export function getS3Bucket(): string {
  return getS3Config().bucket;
}

export function getS3PublicBaseUrl(): string {
  return getS3Config().publicBaseUrl;
}

export function getS3Client(): S3Client {
  const cfg = getS3Config();
  if (!cfg.configured) {
    throw new Error('Yandex Object Storage (S3) is not configured');
  }
  const sig = `${cfg.endpoint}|${cfg.region}|${cfg.bucket}|${cfg.accessKeyId}|${cfg.secretAccessKey}`;
  if (!cachedClient || cachedClientSignature !== sig) {
    cachedClient = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      // Path-style addressing works universally for Yandex Object Storage regardless of dots in bucket names
      forcePathStyle: true,
      // Disable AWS SDK v3 automatic flexible checksums that break Yandex Object Storage presigned PUTs
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    cachedClientSignature = sig;
  }
  return cachedClient;
}

async function sendS3Command<T = any>(command: any, abortSignal?: AbortSignal): Promise<T> {
  if (testSendOverride) {
    return (await testSendOverride(command)) as T;
  }
  const client = getS3Client();
  return (await client.send(command, abortSignal ? { abortSignal } : undefined)) as T;
}

export function normalizeUploadSubpath(rawPath: string): string | null {
  if (typeof rawPath !== 'string') return null;
  let cleaned = rawPath.trim().replace(/\\/g, '/');
  cleaned = cleaned.replace(/^\/+/, '');
  if (cleaned.startsWith('uploads/')) {
    cleaned = cleaned.slice('uploads/'.length);
  }
  cleaned = cleaned.replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) {
    return null;
  }
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    return null;
  }
  return segments.join('/');
}

export function buildSafeS3MediaKey(filenameOrPath: string): string {
  const normalized = normalizeUploadSubpath(filenameOrPath);
  if (normalized && normalized.includes('/')) {
    return `uploads/${normalized}`;
  }
  const rawName = normalized || filenameOrPath.replace(/[/\\]+/g, '').replace(/\.\./g, '');
  const dotIdx = rawName.lastIndexOf('.');
  if (dotIdx > 0) {
    const base = rawName.slice(0, dotIdx);
    const ext = rawName.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const safeBase = /^[a-zA-Z0-9_-]+$/.test(base) ? base : transliterateToAsciiSlug(base, 64);
    return `uploads/${safeBase}${ext || '.bin'}`;
  }
  const safeName = /^[a-zA-Z0-9_-]+$/.test(rawName) ? rawName : transliterateToAsciiSlug(rawName, 64);
  return `uploads/${safeName}`;
}

export function encodeS3Path(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function buildS3PublicMediaUrl(subpathOrUrl: string): string {
  const cfg = getS3Config();
  const base = cfg.publicBaseUrl.replace(/\/+$/, '');
  const cleanRel = (normalizeUploadSubpath(subpathOrUrl) || subpathOrUrl.replace(/^\/+/, '')).replace(
    /^uploads\/+/,
    ''
  );
  const encodedRel = encodeS3Path(cleanRel);
  if (base.endsWith('/uploads')) {
    return `${base}/${encodedRel}`;
  }
  return `${base}/uploads/${encodedRel}`;
}

export function guessMediaContentType(filenameOrKey: string, fallback = 'application/octet-stream'): string {
  const clean = filenameOrKey.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.mp3')) return 'audio/mpeg';
  if (clean.endsWith('.ogg')) return 'audio/ogg';
  if (clean.endsWith('.m4a')) return 'audio/mp4';
  if (clean.endsWith('.wav')) return 'audio/wav';
  if (clean.endsWith('.flac')) return 'audio/flac';
  if (clean.endsWith('.aac')) return 'audio/aac';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.gif')) return 'image/gif';
  if (clean.endsWith('.svg')) return 'image/svg+xml';
  if (clean.endsWith('.mp4')) return 'video/mp4';
  if (clean.endsWith('.webm')) return 'video/webm';
  if (clean.endsWith('.mov')) return 'video/quicktime';
  return fallback;
}

function isNotFoundS3Error(err: any): boolean {
  const status = err?.$metadata?.httpStatusCode;
  const code = String(err?.name || err?.Code || err?.code || '');
  return status === 404 || code === 'NoSuchKey' || code === 'NotFound';
}

function isNotModifiedS3Error(err: any): boolean {
  const status = err?.$metadata?.httpStatusCode;
  const code = String(err?.name || err?.Code || err?.code || '');
  return status === 304 || code === '304' || code === 'NotModified';
}

async function bodyToBuffer(body: any): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body.transformToByteArray === 'function') {
    const arr = await body.transformToByteArray();
    return Buffer.from(arr);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function s3PutPrivateObject(
  key: string,
  buffer: Buffer,
  contentType = 'application/octet-stream',
  timeoutMs = 30000
): Promise<{ ok: boolean; status?: number; etag?: string | null; error?: string }> {
  const cfg = getS3Config();
  if (!cfg.configured) {
    return { ok: false, error: 'Yandex Object Storage (S3) is not configured' };
  }
  const cmd = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    CacheControl: 'no-cache, no-store, max-age=0',
    ACL: 'private',
  });
  const res = await sendS3Command<any>(cmd, AbortSignal.timeout(timeoutMs));
  return {
    ok: true,
    status: res?.$metadata?.httpStatusCode || 200,
    etag: typeof res?.ETag === 'string' ? res.ETag.trim() : null,
  };
}

export async function s3GetObject(
  key: string,
  options?: { ifNoneMatch?: string | null; timeoutMs?: number }
): Promise<S3GetResult> {
  const cfg = getS3Config();
  if (!cfg.configured) {
    return { status: 404, notFound: true };
  }

  const cmd = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    ...(options?.ifNoneMatch ? { IfNoneMatch: options.ifNoneMatch } : {}),
  });

  try {
    const res = await sendS3Command<any>(cmd, AbortSignal.timeout(options?.timeoutMs || 15000));
    const status = Number(res?.$metadata?.httpStatusCode || 200);
    if (status === 304) {
      return {
        status: 304,
        notModified: true,
        etag: typeof res?.ETag === 'string' ? res.ETag.trim() : options?.ifNoneMatch || null,
      };
    }
    const buffer = await bodyToBuffer(res?.Body);
    const lastMod =
      res?.LastModified instanceof Date
        ? res.LastModified.toUTCString()
        : typeof res?.LastModified === 'string'
          ? res.LastModified
          : null;
    return {
      status,
      buffer,
      etag: typeof res?.ETag === 'string' ? res.ETag.trim() : null,
      lastModified: lastMod,
      contentType: typeof res?.ContentType === 'string' ? res.ContentType : null,
    };
  } catch (err: any) {
    if (isNotModifiedS3Error(err)) {
      return {
        status: 304,
        notModified: true,
        etag: options?.ifNoneMatch || null,
      };
    }
    if (isNotFoundS3Error(err)) {
      return { status: 404, notFound: true };
    }
    throw err;
  }
}

export const MAX_MEDIA_PROXY_CHUNK_BYTES = 1572864; // 1.5 MiB (< 4.5 MB Vercel Serverless limit)

export interface S3MediaRangeResult {
  status: number;
  notFound?: boolean;
  body: Buffer;
  contentType: string;
  contentRange?: string | null;
  contentLength: number;
  etag?: string | null;
}

function isRangeNotSatisfiableS3Error(err: any): boolean {
  const status = err?.$metadata?.httpStatusCode;
  const code = String(err?.name || err?.Code || err?.code || '');
  return status === 416 || code === 'InvalidRange';
}

export function clampHttpByteRange(
  rawRangeHeader?: string | null,
  maxBytes = MAX_MEDIA_PROXY_CHUNK_BYTES
): string | undefined {
  if (typeof rawRangeHeader !== 'string') return undefined;
  const trimmed = rawRangeHeader.trim();
  if (!trimmed) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return undefined;

  const hasStart = match[1] !== '';
  const hasEnd = match[2] !== '';
  if (!hasStart && !hasEnd) return undefined;

  if (!hasStart && hasEnd) {
    const suffix = parseInt(match[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return undefined;
    return `bytes=-${Math.min(suffix, maxBytes)}`;
  }

  const start = parseInt(match[1], 10);
  if (!Number.isFinite(start) || start < 0) return undefined;
  if (!hasEnd) {
    return `bytes=${start}-${start + maxBytes - 1}`;
  }
  const requestedEnd = parseInt(match[2], 10);
  if (!Number.isFinite(requestedEnd) || requestedEnd < start) {
    return undefined;
  }
  const boundedEnd = Math.min(requestedEnd, start + maxBytes - 1);
  return `bytes=${start}-${boundedEnd}`;
}

export async function s3GetMediaObjectRange(
  key: string,
  rawRangeHeader?: string | null,
  timeoutMs = 20000
): Promise<S3MediaRangeResult> {
  const cfg = getS3Config();
  if (!cfg.configured) {
    return { status: 404, notFound: true, body: Buffer.alloc(0), contentType: 'application/octet-stream', contentLength: 0 };
  }

  const guessedType = guessMediaContentType(key, 'application/octet-stream');
  const isStreamable = guessedType.startsWith('audio/') || guessedType.startsWith('video/');
  const hasExplicitRange = typeof rawRangeHeader === 'string' && rawRangeHeader.trim().length > 0;

  let effectiveRange = clampHttpByteRange(rawRangeHeader);
  if (hasExplicitRange && !effectiveRange) {
    return {
      status: 416,
      body: Buffer.alloc(0),
      contentType: guessedType,
      contentLength: 0,
    };
  }
  if (!effectiveRange && isStreamable) {
    effectiveRange = `bytes=0-${MAX_MEDIA_PROXY_CHUNK_BYTES - 1}`;
  }

  const cmd = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    ...(effectiveRange ? { Range: effectiveRange } : {}),
  });

  try {
    const res = await sendS3Command<any>(cmd, AbortSignal.timeout(timeoutMs));
    const buffer = await bodyToBuffer(res?.Body);
    const s3Status = Number(res?.$metadata?.httpStatusCode || (res?.ContentRange ? 206 : 200));
    const resType =
      typeof res?.ContentType === 'string' && res.ContentType && res.ContentType !== 'application/octet-stream'
        ? res.ContentType
        : guessedType;
    const contentRange = typeof res?.ContentRange === 'string' ? res.ContentRange : null;

    // If the browser didn't send Range on a tiny audio file and S3 returned the entire file inside the first chunk,
    // reply 200 when complete or 206 when partial.
    let finalStatus = s3Status;
    let finalContentRange = contentRange;
    if (!hasExplicitRange && contentRange) {
      const m = /^bytes 0-(\d+)\/(\d+)$/i.exec(contentRange);
      if (m) {
        const end = parseInt(m[1], 10);
        const total = parseInt(m[2], 10);
        if (total > 0 && end + 1 >= total) {
          finalStatus = 200;
          finalContentRange = null;
        } else {
          finalStatus = 206;
        }
      }
    }

    return {
      status: finalStatus,
      body: buffer,
      contentType: resType,
      contentRange: finalContentRange,
      contentLength: buffer.length,
      etag: typeof res?.ETag === 'string' ? res.ETag.trim() : null,
    };
  } catch (err: any) {
    if (isRangeNotSatisfiableS3Error(err)) {
      return {
        status: 416,
        body: Buffer.alloc(0),
        contentType: guessedType,
        contentLength: 0,
      };
    }
    if (isNotFoundS3Error(err)) {
      return {
        status: 404,
        notFound: true,
        body: Buffer.alloc(0),
        contentType: guessedType,
        contentLength: 0,
      };
    }
    throw err;
  }
}

export async function s3HeadObject(
  key: string,
  timeoutMs = 10000
): Promise<{ exists: boolean; contentLength?: number; etag?: string | null; contentType?: string | null }> {
  const cfg = getS3Config();
  if (!cfg.configured) return { exists: false };

  const cmd = new HeadObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
  });

  try {
    const res = await sendS3Command<any>(cmd, AbortSignal.timeout(timeoutMs));
    return {
      exists: true,
      contentLength: typeof res?.ContentLength === 'number' ? res.ContentLength : undefined,
      etag: typeof res?.ETag === 'string' ? res.ETag.trim() : null,
      contentType: typeof res?.ContentType === 'string' ? res.ContentType : null,
    };
  } catch (err: any) {
    if (isNotFoundS3Error(err)) {
      return { exists: false };
    }
    throw err;
  }
}

export async function s3PutPublicMediaObject(
  key: string,
  buffer: Buffer,
  contentType: string,
  timeoutMs = 30000
): Promise<boolean> {
  const cfg = getS3Config();
  if (!cfg.configured) return false;
  const trimmedType = typeof contentType === 'string' ? contentType.trim() : '';
  const effectiveContentType =
    trimmedType && trimmedType !== 'application/octet-stream'
      ? trimmedType
      : guessMediaContentType(key, 'application/octet-stream');
  const cmd = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    Body: buffer,
    ContentType: effectiveContentType,
    CacheControl: 'public, max-age=31536000, immutable',
    ACL: 'public-read',
  });
  await sendS3Command<any>(cmd, AbortSignal.timeout(timeoutMs));
  return true;
}

export async function s3DeleteObject(key: string, timeoutMs = 10000): Promise<boolean> {
  const cfg = getS3Config();
  if (!cfg.configured) return false;
  try {
    await sendS3Command<any>(
      new DeleteObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
      }),
      AbortSignal.timeout(timeoutMs)
    );
    return true;
  } catch (err: any) {
    if (isNotFoundS3Error(err)) return true;
    throw err;
  }
}

export async function s3ListKeysByPrefix(prefix = 'uploads/', timeoutMs = 20000): Promise<Set<string>> {
  const cfg = getS3Config();
  const keys = new Set<string>();
  if (!cfg.configured) return keys;

  let continuationToken: string | undefined = undefined;
  do {
    const res: any = await sendS3Command<any>(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        Prefix: prefix,
        MaxKeys: 1000,
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }),
      AbortSignal.timeout(timeoutMs)
    );
    const contents = Array.isArray(res?.Contents) ? res.Contents : [];
    for (const item of contents) {
      if (typeof item?.Key === 'string' && item.Key) {
        keys.add(item.Key);
      }
    }
    continuationToken = res?.IsTruncated ? res?.NextContinuationToken : undefined;
  } while (continuationToken);

  return keys;
}

export async function s3CreatePresignedMediaPutUrl(
  key: string,
  contentType: string
): Promise<{ signedUrl: string; headers: Record<string, string>; objectPath: string } | null> {
  const cfg = getS3Config();
  if (!cfg.configured) return null;

  const trimmedType = typeof contentType === 'string' ? contentType.trim() : '';
  const effectiveType =
    trimmedType && trimmedType !== 'application/octet-stream'
      ? trimmedType
      : guessMediaContentType(key, 'application/octet-stream');

  let signedUrl: string;
  if (testPresignOverride) {
    signedUrl = await testPresignOverride(key, effectiveType);
  } else {
    // Only Bucket, Key, and ContentType in PutObjectCommand so Yandex Object Storage
    // presigned PUT signatures never break on ACL or extra signed headers
    const cmd = new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      ContentType: effectiveType,
    });
    signedUrl = await getSignedUrl(getS3Client(), cmd, { expiresIn: 900 });
  }

  return {
    signedUrl,
    objectPath: key,
    headers: {
      'Content-Type': effectiveType,
    },
  };
}

export function _configureS3ForTests(overrides?: {
  sendImpl?: S3CommandSendOverride | null;
  presignImpl?: ((key: string, contentType: string) => Promise<string>) | null;
}): void {
  testSendOverride = overrides?.sendImpl ?? null;
  testPresignOverride = overrides?.presignImpl ?? null;
  cachedClient = null;
  cachedClientSignature = '';
}
