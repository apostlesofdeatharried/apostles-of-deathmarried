import app from '../server.js';
import { ensureCloudDatabaseRestored, isCloudStorageConfigured } from '../server/cloudSync.js';

export default async function handler(req: any, res: any) {
  if (isCloudStorageConfigured()) {
    await ensureCloudDatabaseRestored();
  }
  return app(req, res);
}

