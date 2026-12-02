import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import Database from 'better-sqlite3';

// Isolated temp SQLite file so data/apostles.db is NEVER touched
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostles-media-proxy-test-'));
const tmpDbPath = path.join(tmpDir, 'test-media-proxy.db');

process.env.NODE_ENV = 'test';
process.env.APOSTLES_DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'test_session_secret_media_proxy_2026';

import {
  clampHttpByteRange,
  MAX_MEDIA_PROXY_CHUNK_BYTES,
  _configureS3ForTests,
} from './s3Storage.js';
import {
  syncIfCloudNewer,
  _configureCloudSyncForTests,
} from './cloudSync.js';
import {
  extractUploadSubpathWithQuery,
  toProxyMediaUrl,
  toDirectMediaUrl,
  canFallbackToMediaProxy,
} from '../src/utils/mediaProxy.js';
import { fetchAudioBufferInChunks } from '../src/utils/webAudioGames.js';

function makeRealSqliteSnapshot(): Buffer {
  const mem = new Database(':memory:');
  mem.exec('CREATE TABLE IF NOT EXISTS ping (id INTEGER PRIMARY KEY);');
  const buf = mem.serialize();
  mem.close();
  return buf;
}

describe('VPN Media Proxy, CloudSync GET TTL Cache, and Reverse-Audio Proxy Fallback', () => {
  let server: http.Server;
  let baseUrl = '';
  let dbMod: typeof import('./db.js');

  const prevS3Env = {
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
  };

  const largeAudioBytes = Buffer.alloc(MAX_MEDIA_PROXY_CHUNK_BYTES + 4096, 0x41);
  const smallAudioBytes = Buffer.from('ID3-small-track-payload');
  const coverImageBytes = Buffer.from('WEBP-cover-bytes');
  const dbSnapshot = makeRealSqliteSnapshot();

  const seenS3Ranges: Array<{ key: string; range?: string }> = [];
  let dbGetCount = 0;

  before(async () => {
    process.env.S3_ENDPOINT = 'https://storage.yandexcloud.net';
    process.env.S3_REGION = 'ru-central1';
    process.env.S3_BUCKET = 'test-apostles-bucket';
    process.env.S3_ACCESS_KEY_ID = 'test-access-key';
    process.env.S3_SECRET_ACCESS_KEY = 'test-secret-key';
    process.env.S3_PUBLIC_BASE_URL = 'https://storage.yandexcloud.net/test-apostles-bucket';

    _configureCloudSyncForTests({
      s3SendImpl: async (command: any) => {
        if (command instanceof GetObjectCommand) {
          const key = String(command.input?.Key || '');
          const range = command.input?.Range as string | undefined;
          seenS3Ranges.push({ key, range });

          if (key === 'db/apostles.db') {
            dbGetCount += 1;
            return {
              $metadata: { httpStatusCode: 200 },
              Body: dbSnapshot,
              ETag: '"db-etag-v1"',
              LastModified: new Date().toUTCString(),
            };
          }

          let source: Buffer | null = null;
          let contentType = 'application/octet-stream';
          if (key === 'uploads/audio/long_track.mp3') {
            source = largeAudioBytes;
            contentType = 'audio/mpeg';
          } else if (key === 'uploads/audio/short_track.mp3') {
            source = smallAudioBytes;
            contentType = 'audio/mpeg';
          } else if (key === 'uploads/covers/nightmortan.webp') {
            source = coverImageBytes;
            contentType = 'image/webp';
          }

          if (!source) {
            const err: any = new Error('NoSuchKey');
            err.name = 'NoSuchKey';
            err.$metadata = { httpStatusCode: 404 };
            throw err;
          }

          if (range) {
            const m = /^bytes=(\d+)-(\d+)$/i.exec(range);
            if (!m) {
              const err: any = new Error('InvalidRange');
              err.name = 'InvalidRange';
              err.$metadata = { httpStatusCode: 416 };
              throw err;
            }
            const start = parseInt(m[1], 10);
            const end = Math.min(parseInt(m[2], 10), source.length - 1);
            if (start >= source.length || end < start) {
              const err: any = new Error('InvalidRange');
              err.name = 'InvalidRange';
              err.$metadata = { httpStatusCode: 416 };
              throw err;
            }
            const slice = source.subarray(start, end + 1);
            return {
              $metadata: { httpStatusCode: 206 },
              Body: slice,
              ContentType: contentType,
              ContentRange: `bytes ${start}-${end}/${source.length}`,
              ETag: `"etag-${key}"`,
            };
          }

          return {
            $metadata: { httpStatusCode: 200 },
            Body: source,
            ContentType: contentType,
            ETag: `"etag-${key}"`,
          };
        }
        throw new Error(`Unexpected S3 command in test: ${command?.constructor?.name}`);
      },
    });

    dbMod = await import('./db.js');
    const serverMod = await import('../server.js');
    server = http.createServer(serverMod.app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    _configureS3ForTests();
    _configureCloudSyncForTests();
    for (const [k, v] of Object.entries(prevS3Env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    dbMod?.closeDatabase();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('1. clampHttpByteRange bounds open-ended, oversized, and suffix ranges to <= 1.5 MiB', () => {
    assert.equal(
      clampHttpByteRange('bytes=0-99999999'),
      `bytes=0-${MAX_MEDIA_PROXY_CHUNK_BYTES - 1}`
    );
    assert.equal(
      clampHttpByteRange('bytes=1024-'),
      `bytes=1024-${1024 + MAX_MEDIA_PROXY_CHUNK_BYTES - 1}`
    );
    assert.equal(
      clampHttpByteRange('bytes=-5000000'),
      `bytes=-${MAX_MEDIA_PROXY_CHUNK_BYTES}`
    );
    assert.equal(clampHttpByteRange('bytes=100-50'), undefined);
    assert.equal(clampHttpByteRange('invalid-range'), undefined);
  });

  it('2. /api/media-proxy/* streams clamped 206 chunks for large audio, 200 for images/small audio, and skips DB CloudSync', async () => {
    seenS3Ranges.length = 0;
    const dbCountBefore = dbGetCount;

    // Large MP3 with oversized Range header -> clamped to 1.5 MiB and returned as 206 with immutable Cache-Control
    const resLarge = await fetch(`${baseUrl}/api/media-proxy/audio/long_track.mp3`, {
      headers: { Range: 'bytes=0-50000000' },
    });
    assert.equal(resLarge.status, 206);
    assert.equal(resLarge.headers.get('accept-ranges'), 'bytes');
    assert.equal(
      resLarge.headers.get('cache-control'),
      'public, max-age=31536000, s-maxage=31536000, immutable'
    );
    assert.equal(resLarge.headers.get('content-type'), 'audio/mpeg');
    const largeBuf = Buffer.from(await resLarge.arrayBuffer());
    assert.equal(largeBuf.length, MAX_MEDIA_PROXY_CHUNK_BYTES);
    assert.equal(
      seenS3Ranges[0]?.range,
      `bytes=0-${MAX_MEDIA_PROXY_CHUNK_BYTES - 1}`
    );

    // Small MP3 without explicit Range -> server fits entire file inside first chunk and returns 200 OK
    const resSmall = await fetch(`${baseUrl}/api/media-proxy/audio/short_track.mp3`);
    assert.equal(resSmall.status, 200);
    assert.deepEqual(Buffer.from(await resSmall.arrayBuffer()), smallAudioBytes);

    // Image -> 200 OK without forced Range
    const resImg = await fetch(`${baseUrl}/api/media-proxy/covers/nightmortan.webp`);
    assert.equal(resImg.status, 200);
    assert.equal(resImg.headers.get('content-type'), 'image/webp');
    assert.deepEqual(Buffer.from(await resImg.arrayBuffer()), coverImageBytes);

    // None of the /api/media-proxy requests triggered a CloudSync pull on db/apostles.db
    assert.equal(dbGetCount, dbCountBefore);
  });

  it('3. /api/media-proxy/* handles 416 bad Range, 404 missing objects, and 400 path traversal safely while /uploads/* preserves 302', async () => {
    const resBadRange = await fetch(`${baseUrl}/api/media-proxy/audio/short_track.mp3`, {
      headers: { Range: 'bytes=garbage' },
    });
    assert.equal(resBadRange.status, 416);

    const resNotFound = await fetch(`${baseUrl}/api/media-proxy/audio/does-not-exist.mp3`);
    assert.equal(resNotFound.status, 404);

    const resTraversal = await fetch(`${baseUrl}/api/media-proxy/..%2F..%2Fetc%2Fpasswd`);
    assert.equal(resTraversal.status, 400);

    const resRedirect = await fetch(`${baseUrl}/uploads/audio/long_track.mp3`, {
      redirect: 'manual',
    });
    assert.equal(resRedirect.status, 302);
    assert.equal(
      resRedirect.headers.get('location'),
      'https://storage.yandexcloud.net/test-apostles-bucket/uploads/audio/long_track.mp3'
    );
  });

  it('4. syncIfCloudNewer skips redundant cloud DB pulls within 15s TTL unless force: true', async () => {
    const startCount = dbGetCount;
    const first = await syncIfCloudNewer({ force: true });
    assert.equal(first.error, undefined);
    const afterFirst = dbGetCount;
    assert.ok(afterFirst >= startCount + 1);

    // Immediate subsequent read within 15s TTL must hit local freshness window with 0 S3 calls
    const cached = await syncIfCloudNewer({ minIntervalMs: 15000 });
    assert.equal(cached.notModified, true);
    assert.equal(dbGetCount, afterFirst);

    // Mutation path passing force: true must bypass TTL and check S3 immediately
    await syncIfCloudNewer({ force: true });
    assert.equal(dbGetCount, afterFirst + 1);
  });

  it('5. mediaProxy helpers convert S3 /uploads URLs to /api/media-proxy/* and fetchAudioBufferInChunks falls back on network failure', async () => {
    assert.equal(extractUploadSubpathWithQuery('/uploads/track.mp3?v=2'), 'track.mp3?v=2');
    assert.equal(
      toProxyMediaUrl('https://storage.yandexcloud.net/test-apostles-bucket/uploads/sub/cover.webp'),
      '/api/media-proxy/sub/cover.webp'
    );
    assert.equal(toDirectMediaUrl('/api/media-proxy/sub/cover.webp'), '/uploads/sub/cover.webp');
    assert.equal(canFallbackToMediaProxy('/uploads/a.mp3'), true);
    assert.equal(canFallbackToMediaProxy('https://example.com/other.mp3'), false);

    // Simulate VPN blocking direct /uploads/blocked.mp3 while same-origin /api/media-proxy/blocked.mp3 succeeds
    const payload = new Uint8Array(256).fill(0x5a);
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.startsWith('/uploads/')) {
        throw new TypeError('Failed to fetch (blocked S3 host)');
      }
      if (url.startsWith('/api/media-proxy/blocked.mp3')) {
        return new Response(payload, {
          status: 206,
          headers: { 'Content-Range': `bytes 0-${payload.length - 1}/${payload.length}` },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const result = await fetchAudioBufferInChunks('/uploads/blocked.mp3', {
      fetchImpl: mockFetch,
    });
    assert.deepEqual(new Uint8Array(result), payload);
    assert.equal(requestedUrls[0], '/uploads/blocked.mp3');
    assert.equal(requestedUrls[1], '/api/media-proxy/blocked.mp3');
  });
});
