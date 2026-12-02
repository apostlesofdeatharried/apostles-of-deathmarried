import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import {
  calculateReviewScore,
  validateReviewText,
  REACTION_EMOJIS,
} from '../src/utils/logic.js';

const TEST_DB_PATH = process.env.APOSTLES_DB_PATH || `/tmp/apostles-stage3-${Date.now()}.db`;
process.env.NODE_ENV = 'test';
process.env.APOSTLES_DB_PATH = TEST_DB_PATH;

let server: http.Server;
let baseUrl = '';
let dbMod: typeof import('../server/db.js');

async function api(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

describe('Stage 3: 90-point Reviews formula & text anti-spam validation', () => {
  it('computes exact boundaries and midpoints for the 90-point RZT formula', () => {
    const min = calculateReviewScore({ c_lyrics: 1, c_structure: 1, c_sound: 1, c_charisma: 1, c_vibe: 1 });
    assert.equal(min.baseSum, 4);
    assert.equal(min.multiplier, 1);
    assert.equal(min.totalScore, 6);

    const max = calculateReviewScore({ c_lyrics: 10, c_structure: 10, c_sound: 10, c_charisma: 10, c_vibe: 10 });
    assert.equal(max.baseSum, 40);
    assert.equal(max.totalScore, 90);

    const mid = calculateReviewScore({ c_lyrics: 8, c_structure: 8, c_sound: 9, c_charisma: 8, c_vibe: 9 });
    // baseSum = 33; multiplier = 1 + (8/9)*(34/56) = 1.5396825...; 33*1.4*mult = 71.133... -> 71
    assert.equal(mid.baseSum, 33);
    assert.equal(mid.totalScore, 71);
  });

  it('distinguishes quick rating vs valid/invalid review texts', () => {
    const empty = validateReviewText('   ');
    assert.equal(empty.isTextReview, false);
    assert.equal(empty.valid, true);

    const tooShort = validateReviewText('Очень классный трек, всем советую послушать.');
    assert.equal(tooShort.isTextReview, true);
    assert.equal(tooShort.valid, false);

    const repeatedChars = validateReviewText('а'.repeat(200));
    assert.equal(repeatedChars.valid, false);

    const repeatedWord = validateReviewText('имба '.repeat(45));
    assert.equal(repeatedWord.valid, false);

    const authentic = validateReviewText(
      'Этот релиз раскрывается далеко не с первого прослушивания, но к третьему кругу начинаешь слышать всю плотность аранжировок. ' +
      'Голос звучит максимально живо и надрывно, особенно на переходах между куплетом и припевом, где гитара буквально растворяется в ревербе. ' +
      'Очень сильная целостная атмосфера и запоминающиеся образы в тексте.'
    );
    assert.equal(authentic.isTextReview, true);
    assert.equal(authentic.valid, true);
    assert.ok(authentic.meaningfulLength >= 150);
  });
});

describe('Stage 3: Reviews, Moderation, XP Anti-Abuse & Unified Reactions API', () => {
  let authorToken = '';
  let authorId = '';
  let modToken = '';
  let modId = '';
  let fanToken = '';
  let fanId = '';
  let albumId = '';
  let trackId = '';
  let reviewId = '';

  before(async () => {
    try {
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    } catch {}
    dbMod = await import('../server/db.js');
    dbMod.initDatabase();
    const serverMod = await import('../server.js');
    await new Promise<void>((resolve) => {
      server = serverMod.app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // Seed 3 isolated test users with real HMAC session tokens
    const { signSessionToken, resolveSessionSecret } = await import('../server/sessionToken.js');
    const secret = resolveSessionSecret();
    const createTestUser = (id: string, nickname: string, roleId: 'user' | 'moderator') => {
      dbMod.db.prepare(
        `INSERT INTO users (id, nickname, password_hash, role_id, email, email_verified)
         VALUES (?, ?, 'test_hash', ?, ?, 1)`
      ).run(id, nickname, roleId, `${nickname}@test.local`);
      dbMod.db.prepare(
        `INSERT INTO profiles (user_id, display_name, xp, total_xp, level)
         VALUES (?, ?, 100, 100, 1)`
      ).run(id, nickname);
      return signSessionToken(
        { sid: `sid_${id}`, uid: id, nick: nickname, role: roleId },
        secret
      ).token;
    };

    authorId = 'u_stage3_author';
    authorToken = createTestUser(authorId, 'reviewer_one', 'user');

    modId = 'u_stage3_mod';
    modToken = createTestUser(modId, 'mod_reviewer', 'moderator');

    fanId = 'u_stage3_fan';
    fanToken = createTestUser(fanId, 'supporter_fan', 'user');

    // Fetch catalog to grab real seeded album & track IDs
    const cat = await api('GET', '/api/reviews/catalog', { token: authorToken });
    assert.equal(cat.status, 200);
    assert.ok(cat.data.albums.length > 0, 'Catalog should have seeded albums');
    assert.ok(cat.data.tracks.length > 0, 'Catalog should have seeded tracks');
    albumId = cat.data.albums[0].target_id;
    trackId = cat.data.tracks[0].target_id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    dbMod?.closeDatabase();
    try {
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    } catch {}
  });

  it('publishes quick rating immediately, awards +5 XP once, and reflects in archive & leaderboard', async () => {
    const beforeXp = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;

    const res = await api('POST', '/api/reviews', {
      token: authorToken,
      body: {
        target_type: 'album',
        target_id: albumId,
        c_lyrics: 9,
        c_structure: 8,
        c_sound: 9,
        c_charisma: 9,
        c_vibe: 9,
        review_text: '',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.review.status, 'approved');
    assert.equal(res.data.xp_awarded, 5);
    reviewId = res.data.review.id;

    const afterXp = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    assert.equal(afterXp - beforeXp, 5);

    // Editing quick rating sliders must NOT award XP again
    const resEdit = await api('POST', '/api/reviews', {
      token: authorToken,
      body: {
        target_type: 'album',
        target_id: albumId,
        c_lyrics: 10,
        c_structure: 10,
        c_sound: 10,
        c_charisma: 10,
        c_vibe: 10,
        review_text: '',
      },
    });
    assert.equal(resEdit.status, 200);
    assert.equal(resEdit.data.review.total_score, 90);
    assert.equal(resEdit.data.xp_awarded, 0);

    // Check archive includes rating_summary
    const arch = await api('GET', '/api/archive/albums');
    assert.equal(arch.status, 200);
    const alb = arch.data.albums.find((a: any) => a.id === albumId);
    assert.equal(alb.rating_summary.avg_score, 90);
    assert.equal(alb.rating_summary.ratings_count, 1);
  });

  it('sends upgraded text review to moderation, hides pending text publicly, and awards ONLY +30 XP diff upon approval', async () => {
    const validText =
      'Невероятно цельный альбом с очень выразительной мрачной атмосферой и тонкой работой со звуком. ' +
      'Каждый переход между композициями ощущается продуманным, вокал держит напряжение до самого финала, ' +
      'а тексты оставляют долгое послевкусие и заставляют возвращаться к пластинке снова и снова.';

    const upg = await api('POST', '/api/reviews', {
      token: authorToken,
      body: {
        target_type: 'album',
        target_id: albumId,
        c_lyrics: 10,
        c_structure: 9,
        c_sound: 10,
        c_charisma: 10,
        c_vibe: 10,
        review_text: validText,
      },
    });
    assert.equal(upg.status, 200);
    assert.equal(upg.data.review.status, 'pending');
    assert.equal(upg.data.xp_awarded, 0);

    // Anonymous public feed must NOT leak unapproved text
    const pubFeed = await api('GET', '/api/reviews?text_only=1');
    assert.equal(pubFeed.status, 200);
    assert.equal(pubFeed.data.reviews.some((r: any) => r.id === reviewId), false);

    // Moderator sees it in pending queue and approves it
    const modQueue = await api('GET', '/api/admin/moderation/reviews?status=pending', { token: modToken });
    assert.equal(modQueue.status, 200);
    assert.equal(modQueue.data.reviews.some((r: any) => r.id === reviewId), true);

    const beforeXp = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    const approve = await api('POST', `/api/admin/moderation/reviews/${reviewId}/approve`, { token: modToken });
    assert.equal(approve.status, 200);
    assert.equal(approve.data.xp_awarded, 30, 'Should award 35 - 5 = 30 XP diff');

    const afterXp = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    assert.equal(afterXp - beforeXp, 30);

    // Now visible publicly in text_only feed
    const pubFeedAfter = await api('GET', '/api/reviews?text_only=1');
    assert.equal(pubFeedAfter.data.reviews.some((r: any) => r.id === reviewId && r.review_text.includes('Невероятно цельный')), true);

    // Notification sent to author
    const notifs = dbMod.db
      .prepare("SELECT type FROM notifications WHERE user_id = ? AND type = 'review_approved'")
      .all(authorId);
    assert.ok(notifs.length >= 1);
  });

  it('handles unified 6-emoji reactions, blocks self-reaction XP, awards +2 XP once per unique supporter', async () => {
    assert.equal(REACTION_EMOJIS.length, 6);

    const xpBeforeSelf = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    const selfReact = await api('POST', '/api/reactions/toggle', {
      token: authorToken,
      body: { target_type: 'review', target_id: reviewId, emoji: '🩸' },
    });
    assert.equal(selfReact.status, 200);
    assert.equal(selfReact.data.active, true);
    assert.equal(selfReact.data.summary.counts['🩸'], 1);
    const xpAfterSelf = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    assert.equal(xpAfterSelf, xpBeforeSelf, 'Self-reaction must NOT grant XP');

    // Fan reacts -> +2 XP to author
    const fanReact1 = await api('POST', '/api/reactions/toggle', {
      token: fanToken,
      body: { target_type: 'review', target_id: reviewId, emoji: '🔥' },
    });
    assert.equal(fanReact1.status, 200);
    assert.equal(fanReact1.data.summary.counts['🔥'], 1);
    const xpAfterFan1 = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    assert.equal(xpAfterFan1 - xpBeforeSelf, 2);

    // Fan toggles off and toggles another emoji -> MUST NOT farm XP again!
    await api('POST', '/api/reactions/toggle', {
      token: fanToken,
      body: { target_type: 'review', target_id: reviewId, emoji: '🔥' },
    });
    await api('POST', '/api/reactions/toggle', {
      token: fanToken,
      body: { target_type: 'review', target_id: reviewId, emoji: '🖤' },
    });
    const xpAfterFanToggle = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    assert.equal(xpAfterFanToggle, xpAfterFan1, 'Toggling reactions must NOT farm XP');

    // Batch GET /api/reactions works
    const batch = await api('GET', `/api/reactions?items=${encodeURIComponent(`review:${reviewId}`)}`, { token: fanToken });
    assert.equal(batch.status, 200);
    assert.equal(batch.data.reactions[`review:${reviewId}`].counts['🖤'], 1);
    assert.ok(batch.data.reactions[`review:${reviewId}`].user_reactions.includes('🖤'));
  });

  it('prevents delete-and-recreate XP farming and handles moderator rejection with reason', async () => {
    // Delete & recreate review on same album -> 0 XP
    const del = await api('DELETE', `/api/reviews/${reviewId}`, { token: authorToken });
    assert.equal(del.status, 200);

    const recreate = await api('POST', '/api/reviews', {
      token: authorToken,
      body: {
        target_type: 'album',
        target_id: albumId,
        c_lyrics: 8,
        c_structure: 8,
        c_sound: 8,
        c_charisma: 8,
        c_vibe: 8,
        review_text: '',
      },
    });
    assert.equal(recreate.status, 200);
    assert.equal(recreate.data.xp_awarded, 0, 'Deleting and recreating review must NOT grant XP again');

    // Track text review rejected by moderator
    const trackText =
      'Этот трек отлично работает как центральная точка альбома, но мне показалось, что во второй половине не хватает ' +
      'дополнительного развития инструментала. Тем не менее вокальная подача и мрачный текст вытягивают динамику ' +
      'и удерживают внимание слушателя от первой до последней секунды.';
    const trkRev = await api('POST', '/api/reviews', {
      token: authorToken,
      body: {
        target_type: 'track',
        target_id: trackId,
        c_lyrics: 8,
        c_structure: 7,
        c_sound: 8,
        c_charisma: 9,
        c_vibe: 8,
        review_text: trackText,
      },
    });
    assert.equal(trkRev.status, 200);
    assert.equal(trkRev.data.review.status, 'pending');

    const xpBeforeReject = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    const rej = await api('POST', `/api/admin/moderation/reviews/${trkRev.data.review.id}/reject`, {
      token: modToken,
      body: { reason: 'Пожалуйста, избегайте спойлеров и уточните аргументацию.' },
    });
    assert.equal(rej.status, 200);
    const xpAfterReject = (dbMod.db.prepare('SELECT xp FROM profiles WHERE user_id = ?').get(authorId) as any).xp;
    assert.equal(xpAfterReject, xpBeforeReject, 'Rejected review must award 0 XP');

    // Owner sees rejection_reason on profile reviews feed
    const ownList = await api('GET', `/api/reviews?user_id=${encodeURIComponent(authorId)}`, { token: authorToken });
    const rejectedRow = ownList.data.reviews.find((r: any) => r.id === trkRev.data.review.id);
    assert.equal(rejectedRow.status, 'rejected');
    assert.equal(rejectedRow.rejection_reason, 'Пожалуйста, избегайте спойлеров и уточните аргументацию.');
  });
});
