import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import Database from 'better-sqlite3';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aod-vps-mode-test-'));
const tmpDbPath = path.join(tmpDir, 'apostles.db');
const tmpDistDir = path.join(tmpDir, 'dist');
const tmpAssetsDir = path.join(tmpDistDir, 'assets');

process.env.NODE_ENV = 'test';
process.env.APOSTLES_DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'vps_mode_test_secret_2026';
delete process.env.VERCEL;
delete process.env.CLOUD_SYNC_MODE;

const { app, mountProductionStaticServing } = await import('../server.js');
const {
  ensureVpsStartupDatabaseReady,
  syncLocalDatabaseBackupIfNeeded,
  isServerlessCloudSyncMode,
  isLocalDbDirty,
  markLocalDbDirty,
  getCloudSyncStatus,
  resolveVpsBackupIntervalMs,
  _configureCloudSyncForTests,
} = await import('./cloudSync.js');
const { closeDatabase } = await import('./db.js');

function makeValidSqliteSnapshot(tag: string): Buffer {
  const mem = new Database(':memory:');
  mem.exec(`
    CREATE TABLE test_marker (id TEXT PRIMARY KEY, note TEXT NOT NULL);
    INSERT INTO test_marker (id, note) VALUES ('m1', '${tag.replace(/'/g, "''")}');
  `);
  const buf = mem.serialize();
  mem.close();
  return buf;
}

describe('VPS production mode: local SQLite, startup S3 restore, periodic/shutdown backup, direct S3 redirect, and static SPA serving', () => {
  let server: http.Server;
  let baseUrl = '';

  const envBackup = {
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_PUBLIC_BASE_URL: process.env.S3_PUBLIC_BASE_URL,
    DB_BACKUP_INTERVAL_MINUTES: process.env.DB_BACKUP_INTERVAL_MINUTES,
    FORCE_S3_RESTORE_ON_BOOT: process.env.FORCE_S3_RESTORE_ON_BOOT,
  };

  before(async () => {
    fs.mkdirSync(tmpAssetsDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDistDir, 'index.html'), '<!doctype html><html><body><div id="root">VPS-SPA</div></body></html>');
    fs.writeFileSync(path.join(tmpAssetsDir, 'app-abc123.js'), 'console.log("built-asset");');

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    _configureCloudSyncForTests();
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. VPS mode is default outside Vercel and honors DB_BACKUP_INTERVAL_MINUTES', () => {
    assert.equal(isServerlessCloudSyncMode(), false);
    assert.equal(getCloudSyncStatus().sync_mode, 'vps-local-periodic-backup');

    delete process.env.DB_BACKUP_INTERVAL_MINUTES;
    assert.equal(resolveVpsBackupIntervalMs(), 10 * 60 * 1000);

    process.env.DB_BACKUP_INTERVAL_MINUTES = '15';
    assert.equal(resolveVpsBackupIntervalMs(), 15 * 60 * 1000);
    delete process.env.DB_BACKUP_INTERVAL_MINUTES;
  });

  it('2. Startup downloads db/apostles.db from Yandex S3 ONLY when local file did not exist on boot', async () => {
    process.env.S3_ENDPOINT = 'https://storage.yandexcloud.net';
    process.env.S3_REGION = 'ru-central1';
    process.env.S3_BUCKET = 'apostles-vps-bucket';
    process.env.S3_ACCESS_KEY_ID = 'yc_vps_key';
    process.env.S3_SECRET_ACCESS_KEY = 'yc_vps_secret';
    process.env.S3_PUBLIC_BASE_URL = 'https://storage.yandexcloud.net/apostles-vps-bucket';

    const remoteSnapshot = makeValidSqliteSnapshot('restored-from-s3');
    let localBytes = makeValidSqliteSnapshot('local-existing');
    let s3GetCount = 0;
    let s3PutCount = 0;
    let replacedWith: Buffer | null = null;

    const s3SendMock = async (cmd: any) => {
      const name = cmd?.constructor?.name || '';
      const input = cmd?.input || {};
      if (name === 'GetObjectCommand') {
        s3GetCount += 1;
        return {
          $metadata: { httpStatusCode: 200 },
          ETag: '"vps-etag-1"',
          LastModified: new Date('2026-12-07T00:00:00Z'),
          Body: { transformToByteArray: async () => new Uint8Array(remoteSnapshot) },
        };
      }
      if (name === 'PutObjectCommand') {
        s3PutCount += 1;
        assert.equal(input.Key, 'db/apostles.db');
        assert.equal(input.ACL, 'private');
        return { $metadata: { httpStatusCode: 200 }, ETag: `"vps-etag-put-${s3PutCount}"` };
      }
      throw new Error(`Unexpected S3 command: ${name}`);
    };

    // Case A: local apostles.db was missing on boot -> MUST download from S3
    _configureCloudSyncForTests({
      serializeDb: () => localBytes,
      replaceDb: (buf) => {
        replacedWith = Buffer.from(buf);
        localBytes = Buffer.from(buf);
      },
      s3SendImpl: s3SendMock,
    });

    const missingBootRes = await ensureVpsStartupDatabaseReady(false);
    assert.equal(missingBootRes.action, 'restored_from_cloud');
    assert.equal(s3GetCount, 1);
    assert.ok(replacedWith !== null);

    // Case B: local apostles.db already existed on boot -> MUST NOT download/overwrite from S3
    s3GetCount = 0;
    replacedWith = null;
    _configureCloudSyncForTests({
      serializeDb: () => localBytes,
      replaceDb: (buf) => {
        replacedWith = Buffer.from(buf);
      },
      s3SendImpl: s3SendMock,
    });

    const existingBootRes = await ensureVpsStartupDatabaseReady(true);
    assert.equal(existingBootRes.action, 'kept_local');
    assert.equal(s3GetCount, 0, 'Existing local DB must never be overwritten from S3 on boot');
    assert.equal(replacedWith, null);
    assert.equal(getCloudSyncStatus().cloudRestoreStatus, 'restored');
  });

  it('3. Runtime API requests perform ZERO per-request S3 calls; periodic & shutdown backups upload private db/apostles.db', async () => {
    process.env.S3_ENDPOINT = 'https://storage.yandexcloud.net';
    process.env.S3_REGION = 'ru-central1';
    process.env.S3_BUCKET = 'apostles-vps-bucket';
    process.env.S3_ACCESS_KEY_ID = 'yc_vps_key';
    process.env.S3_SECRET_ACCESS_KEY = 'yc_vps_secret';
    process.env.S3_PUBLIC_BASE_URL = 'https://storage.yandexcloud.net/apostles-vps-bucket';

    let s3GetCount = 0;
    const putCommands: any[] = [];

    _configureCloudSyncForTests({
      s3SendImpl: async (cmd: any) => {
        const name = cmd?.constructor?.name || '';
        const input = cmd?.input || {};
        if (name === 'GetObjectCommand') {
          s3GetCount += 1;
          return { $metadata: { httpStatusCode: 404 } };
        }
        if (name === 'PutObjectCommand') {
          putCommands.push(input);
          return { $metadata: { httpStatusCode: 200 }, ETag: `"vps-put-${putCommands.length}"` };
        }
        return { $metadata: { httpStatusCode: 200 } };
      },
    });

    await ensureVpsStartupDatabaseReady(true);

    // Normal GET API requests + /uploads/* 302 redirect -> 0 S3 calls
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as any;
    assert.equal(healthJson.sync_mode, 'vps-local-periodic-backup');

    const rulesRes = await fetch(`${baseUrl}/api/rules`);
    assert.equal(rulesRes.status, 200);

    const mediaRedirectRes = await fetch(`${baseUrl}/uploads/cover_vps.webp`, { redirect: 'manual' });
    assert.equal(mediaRedirectRes.status, 302);
    assert.equal(
      mediaRedirectRes.headers.get('location'),
      'https://storage.yandexcloud.net/apostles-vps-bucket/uploads/cover_vps.webp'
    );

    assert.equal(s3GetCount, 0, 'VPS runtime requests must perform zero S3 GET calls');
    assert.equal(putCommands.length, 0, 'Read requests must perform zero S3 PUT calls');

    // Idle timer tick skips upload when local DB is clean
    const idleTick = await syncLocalDatabaseBackupIfNeeded({ reason: 'periodic-timer' });
    assert.equal(idleTick.skipped, true);
    assert.equal(putCommands.length, 0);

    // After a local DB mutation, periodic backup uploads db/apostles.db privately and clears dirty flag
    markLocalDbDirty();
    assert.equal(isLocalDbDirty(), true);

    const periodicBackup = await syncLocalDatabaseBackupIfNeeded({ reason: 'periodic-timer' });
    assert.equal(periodicBackup.skipped, false);
    assert.equal(periodicBackup.result?.ok, true);
    assert.equal(isLocalDbDirty(), false);
    assert.equal(putCommands.length, 1);
    assert.equal(putCommands[0].Key, 'db/apostles.db');
    assert.equal(putCommands[0].ACL, 'private');

    // Graceful shutdown backup (force: true) uploads final snapshot cleanly
    const shutdownBackup = await syncLocalDatabaseBackupIfNeeded({ force: true, reason: 'shutdown:SIGTERM' });
    assert.equal(shutdownBackup.skipped, false);
    assert.equal(shutdownBackup.result?.ok, true);
    assert.equal(putCommands.length, 2);
  });

  it('4. Production static serving serves dist/assets, SPA index.html fallback, and JSON 404 for unknown /api/*', async () => {
    const prodApp = express();
    prodApp.get('/api/ping', (_req, res) => {
      res.json({ ok: true });
    });
    mountProductionStaticServing(prodApp, tmpDistDir);

    const prodServer = await new Promise<http.Server>((resolve) => {
      const s = prodApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = prodServer.address() as any;
    const prodUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const apiOk = await fetch(`${prodUrl}/api/ping`);
      assert.equal(apiOk.status, 200);
      assert.deepEqual(await apiOk.json(), { ok: true });

      const apiMissing = await fetch(`${prodUrl}/api/does-not-exist`);
      assert.equal(apiMissing.status, 404);
      const missingJson = (await apiMissing.json()) as any;
      assert.equal(missingJson.error, 'API route not found');

      const assetRes = await fetch(`${prodUrl}/assets/app-abc123.js`);
      assert.equal(assetRes.status, 200);
      assert.match(assetRes.headers.get('cache-control') || '', /immutable/);
      assert.match(await assetRes.text(), /built-asset/);

      const spaRes = await fetch(`${prodUrl}/profile/deathmarried`);
      assert.equal(spaRes.status, 200);
      assert.equal(spaRes.headers.get('cache-control'), 'no-cache');
      assert.match(await spaRes.text(), /VPS-SPA/);
    } finally {
      await new Promise<void>((resolve) => prodServer.close(() => resolve()));
    }
  });
});
