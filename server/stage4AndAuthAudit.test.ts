import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import bcrypt from 'bcryptjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apostles-stage4-audit-'));
const tmpDbPath = path.join(tmpDir, 'stage4-audit.db');

process.env.NODE_ENV = 'test';
process.env.APOSTLES_DB_PATH = tmpDbPath;
process.env.SESSION_SECRET = 'test_stage4_session_secret_2026';

import { getMoscowDateKey, recordQuestProgress } from './quests.js';

let server: http.Server;
let baseUrl = '';
let dbMod: typeof import('./db.js');
let tokenMod: typeof import('./sessionToken.js');

describe('Stage 4 & Auth/Profile Audit: auto-heal, level preservation, XP caps, quests, anti-AFK listening, archived & secret achievements', () => {
  let orphanToken = '';
  let vetToken = '';
  let peerToken = '';

  before(async () => {
    dbMod = await import('./db.js');
    tokenMod = await import('./sessionToken.js');
    const serverMod = await import('../server.js');

    dbMod.db.pragma('foreign_keys = ON');

    const pwHash = bcrypt.hashSync('velvetpass99', 8);

    // 1. Orphan legacy user WITHOUT a profiles row (simulating broken login/profile scenario)
    dbMod.db.prepare(`
      INSERT INTO users (id, nickname, email, email_verified, password_hash, role_id)
      VALUES ('usr_orphan', 'orphan_goth', 'orphan@example.com', 1, ?, 'user')
    `).run(pwHash);
    dbMod.db.prepare('DELETE FROM profiles WHERE user_id = ?').run('usr_orphan');

    // 2. Veteran user with higher stored level (8) than Stage 4 curve for 300 XP + owned archived achievement
    dbMod.db.prepare(`
      INSERT INTO users (id, nickname, email, email_verified, password_hash, role_id)
      VALUES ('usr_veteran', 'vet_apostle', 'vet@example.com', 1, ?, 'user')
    `).run(pwHash);
    dbMod.db.prepare(`
      INSERT INTO profiles (user_id, display_name, avatar_url, level, xp, total_xp, daily_streak)
      VALUES ('usr_veteran', 'Vet Apostle', '', 8, 150, 300, 12)
    `).run();
    const initAch = dbMod.db
      .prepare("SELECT id FROM achievements WHERE slug = 'archive_initiate'")
      .get() as { id: string };
    dbMod.db.prepare(`
      INSERT OR IGNORE INTO user_achievements (id, user_id, achievement_id)
      VALUES ('ua_vet_init', 'usr_veteran', ?)
    `).run(initAch.id);

    // 3. Peer user for cross-user reactions & reviews
    dbMod.db.prepare(`
      INSERT INTO users (id, nickname, email, email_verified, password_hash, role_id)
      VALUES ('usr_peer', 'peer_critic', 'peer@example.com', 1, ?, 'user')
    `).run(pwHash);
    dbMod.db.prepare(`
      INSERT INTO profiles (user_id, display_name, avatar_url, level, xp, total_xp, daily_streak)
      VALUES ('usr_peer', 'Peer Critic', '', 2, 140, 140, 2)
    `).run();

    vetToken = tokenMod.signSessionToken({
      sid: 'sess_vet',
      uid: 'usr_veteran',
      nick: 'vet_apostle',
      role: 'user',
    }).token;

    peerToken = tokenMod.signSessionToken({
      sid: 'sess_peer',
      uid: 'usr_peer',
      nick: 'peer_critic',
      role: 'user',
    }).token;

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
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    dbMod?.closeDatabase();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('1. Login auto-heals missing profiles row, /api/auth/me and /api/profiles/:nickname succeed, and veteran level is NEVER lowered', async () => {
    // Orphan user has NO profiles row prior to login
    const beforeRow = dbMod.db.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get('usr_orphan');
    assert.equal(beforeRow, undefined);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'orphan_goth', password: 'velvetpass99' }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as any;
    assert.ok(loginBody.token);
    assert.equal(loginBody.user.nickname, 'orphan_goth');
    assert.equal(loginBody.user.level, 1);
    orphanToken = loginBody.token;

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as any;
    assert.equal(meBody.user.nickname, 'orphan_goth');

    const profRes = await fetch(`${baseUrl}/api/profiles/orphan_goth`, {
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    assert.equal(profRes.status, 200);
    const profBody = (await profRes.json()) as any;
    assert.equal(profBody.profile.nickname, 'orphan_goth');
    assert.equal(profBody.profile.total_listen_seconds, 0);

    // Veteran with level=8 at total_xp=300 earns XP -> level MUST remain >= 8 (never downgraded to 2!)
    const album = dbMod.db.prepare('SELECT id FROM albums LIMIT 1').get() as { id: string };
    const commentRes = await fetch(`${baseUrl}/api/archive/album/${album.id}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vetToken}` },
      body: JSON.stringify({ content: 'Сильнейший атмосферный релиз!' }),
    });
    assert.equal(commentRes.status, 200);

    const vetCommentTx = dbMod.db
      .prepare("SELECT amount FROM xp_transactions WHERE user_id = 'usr_veteran' AND source = 'comment' ORDER BY rowid DESC LIMIT 1")
      .get() as { amount: number } | undefined;
    assert.equal(vetCommentTx?.amount, 4, 'Rebalanced release comment must award +4 XP');

    const vetProf = dbMod.db
      .prepare('SELECT xp, total_xp, level FROM profiles WHERE user_id = ?')
      .get('usr_veteran') as { xp: number; total_xp: number; level: number };
    assert.ok(vetProf.total_xp >= 304);
    assert.equal(vetProf.level, 8, 'Existing veteran level must NEVER be downgraded by new XP curve');
  });

  it('2. Daily MSK XP caps (140 game / 25 social) & zero XP for self-reactions are strictly enforced', async () => {
    const album = dbMod.db.prepare('SELECT id FROM albums LIMIT 1').get() as { id: string };

    // Pre-seed 137 XP of today's MSK game XP for orphan_goth
    dbMod.db.prepare(`
      INSERT INTO xp_transactions (id, user_id, amount, source, details, created_at)
      VALUES ('xpt_cap_game', 'usr_orphan', 137, 'guess_track', 'Pre-cap test', datetime('now'))
    `).run();

    const roundRes = await fetch(`${baseUrl}/api/games/guess-track/round`, {
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    assert.equal(roundRes.status, 200);
    const roundData = (await roundRes.json()) as any;

    const verifyRes = await fetch(`${baseUrl}/api/games/guess-track/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({
        round_token: roundData.round_token,
        challenge_date: roundData.challenge_date,
        selected_track_id: roundData.options[0].id,
        time_spent: 2,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as any;
    assert.ok(verifyBody.xp_earned <= 3, `Game XP must be clamped to <= 3 remaining of 140 cap, got ${verifyBody.xp_earned}`);

    // Peer creates a rating-only review (auto-approved), then self-reacts -> 0 XP; veteran reacts -> +3 XP
    const revRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${peerToken}` },
      body: JSON.stringify({
        target_type: 'album',
        target_id: album.id,
        c_lyrics: 9,
        c_structure: 9,
        c_sound: 9,
        c_charisma: 9,
        c_vibe: 9,
        review_text: '',
      }),
    });
    assert.equal(revRes.status, 200);
    const revBody = (await revRes.json()) as any;
    const reviewId = revBody.review.id;

    const peerXpBeforeSelf = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_peer') as any).total_xp;
    const selfReactRes = await fetch(`${baseUrl}/api/reactions/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${peerToken}` },
      body: JSON.stringify({ target_type: 'review', target_id: reviewId, emoji: '🔥' }),
    });
    assert.equal(selfReactRes.status, 200);
    const peerXpAfterSelf = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_peer') as any).total_xp;
    assert.equal(peerXpAfterSelf, peerXpBeforeSelf, 'Self-reaction must award 0 XP');

    // Veteran reacts to peer's review -> +3 XP (within 25/day social cap)
    const vetXpBeforeReact = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_veteran') as any).total_xp;
    const otherReactRes = await fetch(`${baseUrl}/api/reactions/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vetToken}` },
      body: JSON.stringify({ target_type: 'review', target_id: reviewId, emoji: '🔥' }),
    });
    assert.equal(otherReactRes.status, 200);
    const vetXpAfterReact = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_veteran') as any).total_xp;
    assert.equal(vetXpAfterReact, vetXpBeforeReact + 3, 'Reaction to another user must award +3 XP');

    // Fill veteran's remaining social cap (4 + 3 = 7 so far; add 18 -> 25 total) -> next comment awards 0 XP
    dbMod.db.prepare(`
      INSERT INTO xp_transactions (id, user_id, amount, source, details, created_at)
      VALUES ('xpt_cap_social', 'usr_veteran', 18, 'comment', 'Pre-cap social', datetime('now'))
    `).run();

    const cappedCommentRes = await fetch(`${baseUrl}/api/archive/album/${album.id}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vetToken}` },
      body: JSON.stringify({ content: 'Комментарий сверх дневного лимита 25 XP' }),
    });
    assert.equal(cappedCommentRes.status, 200);
    const vetXpAfterCap = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_veteran') as any).total_xp;
    assert.equal(vetXpAfterCap, vetXpAfterReact, 'Social XP beyond 25/day MSK must be clamped to 0');
  });

  it('3. Daily & Weekly Quests: archive-visit, completing all 3 daily quests, claiming rewards, +30 XP bonus, and 409 double-claim block', async () => {
    const visitRes = await fetch(`${baseUrl}/api/quests/archive-visit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    assert.equal(visitRes.status, 200);

    const qRes1 = await fetch(`${baseUrl}/api/quests`, {
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    assert.equal(qRes1.status, 200);
    const q1 = (await qRes1.json()) as any;
    assert.equal(q1.daily.length, 3);
    assert.equal(q1.weekly.length, 3);
    assert.equal(q1.daily_bonus.xp_reward, 30);

    // Complete all 3 active daily quests via server progress engine
    recordQuestProgress(dbMod.db, 'usr_orphan', 'listen_seconds', 700);
    recordQuestProgress(dbMod.db, 'usr_orphan', 'play_game', 5, 'guess_track');
    recordQuestProgress(dbMod.db, 'usr_orphan', 'rate_release', 3);
    recordQuestProgress(dbMod.db, 'usr_orphan', 'give_reaction', 6);
    recordQuestProgress(dbMod.db, 'usr_orphan', 'archive_visit', 1);

    const qRes2 = await fetch(`${baseUrl}/api/quests`, {
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    const q2 = (await qRes2.json()) as any;
    assert.equal(q2.daily.every((d: any) => d.is_completed && d.can_claim), true);
    assert.equal(q2.daily_bonus.is_completed, true);
    assert.equal(q2.daily_bonus.can_claim, true);
    assert.ok(q2.claimable_count >= 4);

    // Claim first daily quest
    const firstDaily = q2.daily[0];
    const xpBeforeClaim = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_orphan') as any).total_xp;
    const claim1 = await fetch(`${baseUrl}/api/quests/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ quest_id: firstDaily.id, period_type: 'daily' }),
    });
    assert.equal(claim1.status, 200);
    const claim1Body = (await claim1.json()) as any;
    assert.equal(claim1Body.xp_awarded, firstDaily.xp_reward);

    // Double-claim returns 409 and awards zero extra XP
    const claim1Dup = await fetch(`${baseUrl}/api/quests/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ quest_id: firstDaily.id, period_type: 'daily' }),
    });
    assert.equal(claim1Dup.status, 409);

    // Claim all-3 daily bonus (+30 XP)
    const bonusClaim = await fetch(`${baseUrl}/api/quests/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ quest_id: 'daily_all_bonus', period_type: 'daily' }),
    });
    assert.equal(bonusClaim.status, 200);
    const bonusBody = (await bonusClaim.json()) as any;
    assert.equal(bonusBody.xp_awarded, 30);

    const xpAfterBonus = (dbMod.db.prepare('SELECT total_xp FROM profiles WHERE user_id = ?').get('usr_orphan') as any).total_xp;
    assert.ok(xpAfterBonus >= xpBeforeClaim + firstDaily.xp_reward + 30);

    const bonusDup = await fetch(`${baseUrl}/api/quests/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ quest_id: 'daily_all_bonus', period_type: 'daily' }),
    });
    assert.equal(bonusDup.status, 409);
  });

  it('4. Anti-AFK Listening Heartbeat: rate limit, >3 repeat cap, +10 XP/10min up to +60 XP/day MSK, and full-album secret unlock', async () => {
    const track = dbMod.db.prepare('SELECT id, album_id FROM tracks WHERE album_id IS NOT NULL LIMIT 1').get() as {
      id: string;
      album_id: string;
    };
    const todayMsk = getMoscowDateKey();

    // First valid 60s heartbeat succeeds
    const hb1 = await fetch(`${baseUrl}/api/listening/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ track_id: track.id, album_id: track.album_id, seconds: 60, consecutive_repeats: 1 }),
    });
    assert.equal(hb1.status, 200);
    const hb1Json = (await hb1.json()) as any;
    assert.equal(hb1Json.throttled, false);
    assert.equal(hb1Json.accepted_seconds, 60);
    assert.equal(hb1Json.daily_listen_seconds, 60);

    // Immediate burst heartbeat is rejected by cooldown (anti-speedhack)
    const hbBurst = await fetch(`${baseUrl}/api/listening/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ track_id: track.id, album_id: track.album_id, seconds: 60, consecutive_repeats: 1 }),
    });
    assert.equal(hbBurst.status, 200);
    const hbBurstJson = (await hbBurst.json()) as any;
    assert.equal(hbBurstJson.throttled, true);
    assert.equal(hbBurstJson.accepted_seconds, 0);

    // Simulate 9 minutes already listened today and cooldown elapsed, then 1 more minute -> awards +10 XP
    dbMod.db.prepare(`
      UPDATE profiles
      SET total_listen_seconds = 540, daily_listen_seconds = 540, daily_listen_date = ?, daily_listen_xp_awarded = 0,
          last_listen_heartbeat_at = datetime('now', '-2 minutes')
      WHERE user_id = 'usr_orphan'
    `).run(todayMsk);

    const hb10m = await fetch(`${baseUrl}/api/listening/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ track_id: track.id, album_id: track.album_id, seconds: 60, consecutive_repeats: 2 }),
    });
    assert.equal(hb10m.status, 200);
    const hb10mJson = (await hb10m.json()) as any;
    assert.equal(hb10mJson.throttled, false);
    assert.equal(hb10mJson.xp_awarded, 10, 'Reaching 10 clean minutes must award +10 XP');

    // Consecutive repeat #4 (>3) must award 0 XP and set repeat_cap_reached
    dbMod.db.prepare(`
      UPDATE profiles
      SET total_listen_seconds = 1140, daily_listen_seconds = 1140, daily_listen_date = ?, daily_listen_xp_awarded = 10,
          last_listen_heartbeat_at = datetime('now', '-2 minutes')
      WHERE user_id = 'usr_orphan'
    `).run(todayMsk);

    const hbRepeat = await fetch(`${baseUrl}/api/listening/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ track_id: track.id, album_id: track.album_id, seconds: 60, consecutive_repeats: 4 }),
    });
    assert.equal(hbRepeat.status, 200);
    const hbRepeatJson = (await hbRepeat.json()) as any;
    assert.equal(hbRepeatJson.xp_awarded, 0, '4th consecutive repeat of same track must earn 0 XP');
    assert.equal(hbRepeatJson.repeat_cap_reached, true);

    // Reaching 60m cap (60 XP awarded) -> further listening awards 0 XP; album_completed unlocks secret
    dbMod.db.prepare(`
      UPDATE profiles
      SET total_listen_seconds = 3600, daily_listen_seconds = 3600, daily_listen_date = ?, daily_listen_xp_awarded = 60,
          last_listen_heartbeat_at = datetime('now', '-2 minutes')
      WHERE user_id = 'usr_orphan'
    `).run(todayMsk);

    const hbCapAndSecret = await fetch(`${baseUrl}/api/listening/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({
        track_id: track.id,
        album_id: track.album_id,
        seconds: 60,
        consecutive_repeats: 1,
        album_completed: true,
      }),
    });
    assert.equal(hbCapAndSecret.status, 200);
    const hbCapJson = (await hbCapAndSecret.json()) as any;
    assert.equal(hbCapJson.xp_awarded, 0, 'Listening beyond 60 min / 60 XP daily cap must award 0 XP');
    assert.equal(hbCapJson.daily_cap_reached, true);
    assert.ok(
      (hbCapJson.newly_unlocked_achievements || []).some((a: any) => a.slug === 'secret_full_album_ritual'),
      'Completing full album without skips must unlock secret_full_album_ritual'
    );
  });

  it('5. Archived achievements preserved for legacy owners, hidden for non-owners, strict secret masking, and velvet_cipher unlock', async () => {
    // Veteran already owns archived 'archive_initiate' -> still visible on veteran's profile
    const vetRes = await fetch(`${baseUrl}/api/profiles/vet_apostle`, {
      headers: { Authorization: `Bearer ${vetToken}` },
    });
    assert.equal(vetRes.status, 200);
    const vetData = (await vetRes.json()) as any;
    assert.ok(
      vetData.profile.achievements.some((a: any) => a.slug === 'archive_initiate'),
      'Veteran must retain already-unlocked archived achievements'
    );

    // Orphan does NOT own 'archive_initiate' -> must not see it in allAchievements
    const orphanRes = await fetch(`${baseUrl}/api/profiles/orphan_goth`, {
      headers: { Authorization: `Bearer ${orphanToken}` },
    });
    const orphanData = (await orphanRes.json()) as any;
    assert.equal(
      orphanData.profile.allAchievements.some((a: any) => a.slug === 'archive_initiate'),
      false,
      'Unowned archived achievements must be excluded from new users'
    );

    // Locked secret achievements for owner have zero leaked metadata
    const lockedSecrets = orphanData.profile.allAchievements.filter((a: any) => a.is_secret && !a.is_unlocked);
    assert.ok(lockedSecrets.length >= 1);
    for (const s of lockedSecrets) {
      assert.equal(s.title_ru, '???');
      assert.equal(s.desc_ru, 'Секретное условие скрыто во тьме архива');
      assert.equal(s.icon, 'lock');
      assert.equal(s.xp_reward, 0);
      assert.equal(s.progress, null);
    }

    // Unlock hidden footer seal easter egg 'velvet_cipher'
    const cipherRes = await fetch(`${baseUrl}/api/achievements/easter-egg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${orphanToken}` },
      body: JSON.stringify({ key: 'velvet_cipher' }),
    });
    assert.equal(cipherRes.status, 200);
    const cipherJson = (await cipherRes.json()) as any;
    assert.ok(
      (cipherJson.newly_unlocked_achievements || []).some((a: any) => a.slug === 'secret_velvet_cipher'),
      'velvet_cipher easter egg must unlock secret_velvet_cipher'
    );
  });
});
