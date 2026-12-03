import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateLevelFromXp,
  getCumulativeXpForLevel,
  formatListeningTime,
  getQuizQuestionXp,
  calculateQuizScoreByDifficulty,
  calculateQuizScore,
  calculateMiniGameXp,
  validateNickname,
  validatePassword,
  checkAchievementEligibility,
  formatDuration,
  parseRoute,
  buildPath,
  isSafeMediaUrl,
  computeDailyStreak,
  pickDailyQuizQuestions,
  resolveServerPort,
  sanitizeStreamingLinks,
  classifyMediaUpload,
  transliterateToAsciiSlug,
  buildSafeAsciiFilename,
  getMoscowDateString,
  isMoscowMidnightWindow,
  getStreakBonusPercent,
  applyStreakBonusXp,
  parsePrivacySettings,
  formatXpTransactionLabel,
  sanitizeCssColor,
  buildCustomShieldValue,
  parseCustomShieldValue,
} from './logic';
import { prepareAndUploadMedia, DIRECT_S3_THRESHOLD_BYTES } from './mediaCompression';
import {
  extractUploadSubpathWithQuery,
  toProxyMediaUrl,
  toDirectMediaUrl,
  resolvePreferredMediaUrl,
  setMediaProxyPreferred,
} from './mediaProxy';
import Database from 'better-sqlite3';
import { ensureSchemaAndMigrations } from '../../server/db';
import {
  scheduleBackgroundCloudBackup,
  _configureCloudSyncForTests,
} from '../../server/cloudSync';

test('calculateLevelFromXp maps Stage 4 non-linear XP thresholds smoothly without multi-level jumps', () => {
  const lvl1 = calculateLevelFromXp(0);
  assert.equal(lvl1.level, 1);
  assert.equal(lvl1.progressPercent, 0);
  assert.equal(lvl1.nextLevelXp, 120);

  const lvl1Mid = calculateLevelFromXp(60);
  assert.equal(lvl1Mid.level, 1);
  assert.equal(lvl1Mid.progressPercent, 50);

  const lvl2 = calculateLevelFromXp(120);
  assert.equal(lvl2.level, 2);
  assert.equal(lvl2.nextLevelXp, 220); // 340 - 120

  // One strong quiz (~25 XP) or daily activity from 0 XP never jumps multiple levels
  const afterOneQuiz = calculateLevelFromXp(85);
  assert.equal(afterOneQuiz.level, 1);

  const lvl3 = calculateLevelFromXp(340);
  assert.equal(lvl3.level, 3);
  assert.equal(lvl3.nextLevelXp, 340); // 680 - 340

  const lvl4 = calculateLevelFromXp(680);
  assert.equal(lvl4.level, 4);
  assert.equal(getCumulativeXpForLevel(4), Math.floor(120 * Math.pow(4, 1.85)));

  const highLvl = calculateLevelFromXp(1600);
  assert.equal(highLvl.level, 5);

  // formatListeningTime helper
  assert.equal(formatListeningTime(0, 'ru'), '0 мин');
  assert.equal(formatListeningTime(3660, 'ru'), '1 ч 1 мин');
  assert.equal(formatListeningTime(7500, 'en'), '2h 5m');
});

test('Daily Quiz difficulty XP (4/5/6) and mini-game rewards (15-20 XP) are balanced for Stage 4', () => {
  assert.equal(getQuizQuestionXp(1), 4);
  assert.equal(getQuizQuestionXp(2), 5);
  assert.equal(getQuizQuestionXp(3), 6);

  const byDiff = calculateQuizScoreByDifficulty([
    { isCorrect: true, difficulty: 1 },
    { isCorrect: true, difficulty: 2 },
    { isCorrect: false, difficulty: 3 },
    { isCorrect: true, difficulty: 3 },
  ]);
  assert.equal(byDiff.totalXp, 15); // 4 + 5 + 6
  assert.equal(byDiff.speedBonus, 0);

  const zero = calculateQuizScore(5, 0, 10);
  assert.equal(zero.totalXp, 0);

  const balanced = calculateQuizScore(5, 5, 10);
  assert.equal(balanced.baseScore, 25);
  assert.equal(balanced.speedBonus, 0);
  assert.equal(balanced.totalXp, 25);

  // Mini-games: 15-20 XP on win, 5 XP on participation
  assert.equal(calculateMiniGameXp(false, 5), 5);
  assert.equal(calculateMiniGameXp(true, 0), 15);
  assert.equal(calculateMiniGameXp(true, 3), 18);
  assert.equal(calculateMiniGameXp(true, 10), 20);
});

test('validateNickname enforces length and characters', () => {
  assert.equal(validateNickname('').valid, false);
  assert.equal(validateNickname('ab').valid, false);
  assert.equal(validateNickname('ValidGothUser').valid, true);
  assert.equal(validateNickname('Апостол_Тьмы').valid, true);
  assert.equal(validateNickname('Bad<script>').valid, false);
});

test('validatePassword requires at least 6 characters', () => {
  assert.equal(validatePassword('12345').valid, false);
  assert.equal(validatePassword('gothic_secret_99').valid, true);
});

test('checkAchievementEligibility unlocks appropriate badges', () => {
  const initial = checkAchievementEligibility({
    totalXp: 0,
    gamesPlayed: 0,
    postsCount: 0,
    creationsCount: 0,
    dailyStreak: 0,
    quizzesWon: 0,
  });
  assert.equal(initial.length, 0);

  const activeUser = checkAchievementEligibility({
    totalXp: 600,
    gamesPlayed: 12,
    postsCount: 6,
    creationsCount: 2,
    dailyStreak: 7,
    quizzesWon: 4,
  });
  assert.ok(activeUser.includes('first_blood'));
  assert.ok(activeUser.includes('initiate_ritual'));
  assert.ok(activeUser.includes('lore_scholar'));
  assert.ok(activeUser.includes('devoted_acolyte'));
  assert.ok(activeUser.includes('eternal_vigil'));
  assert.ok(activeUser.includes('gothic_artisan'));
  assert.ok(activeUser.includes('voice_of_abyss'));
  assert.ok(activeUser.includes('dark_apostle'));
});

test('formatDuration formats seconds to MM:SS correctly', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(5), '0:05');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(215), '3:35');
});

test('parseRoute and buildPath handle all valid SPA routes and 404s', () => {
  assert.deepEqual(parseRoute('/'), { tab: 'home' });
  assert.deepEqual(parseRoute('/archive/'), { tab: 'archive' });
  assert.deepEqual(parseRoute('/reviews'), { tab: 'reviews' });
  assert.deepEqual(parseRoute('/games'), { tab: 'games' });
  assert.deepEqual(parseRoute('/community'), { tab: 'community' });
  assert.deepEqual(parseRoute('/creations'), { tab: 'creations' });
  assert.deepEqual(parseRoute('/profile'), { tab: 'profile' });
  assert.deepEqual(parseRoute('/profile/sushkanov097'), { tab: 'profile', profileNickname: 'sushkanov097' });
  assert.deepEqual(parseRoute('/admin'), { tab: 'admin' });
  assert.equal(parseRoute('/unknown-page').notFound, true);
  assert.equal(parseRoute('/profile/a/b').notFound, true);

  assert.equal(buildPath('home'), '/');
  assert.equal(buildPath('archive'), '/archive');
  assert.equal(buildPath('reviews'), '/reviews');
  assert.equal(buildPath('profile', 'sushkanov097'), '/profile/sushkanov097');
});

test('isSafeMediaUrl validates safe paths and blocks XSS schemes', () => {
  assert.equal(isSafeMediaUrl('/uploads/track.mp3'), true);
  assert.equal(isSafeMediaUrl('/audio/crown_of_thorns.wav'), true);
  assert.equal(isSafeMediaUrl('/assets/aistudio/rose.jpg'), true);
  assert.equal(isSafeMediaUrl('https://avatars.yandex.net/cover.jpg'), true);

  assert.equal(isSafeMediaUrl('javascript:alert(1)'), false);
  assert.equal(isSafeMediaUrl('data:text/html,<script>'), false);
  assert.equal(isSafeMediaUrl('/uploads/../secret.db'), false);
  assert.equal(isSafeMediaUrl(''), false);
});

test('computeDailyStreak handles first day, consecutive days, same day, and gaps', () => {
  assert.equal(computeDailyStreak(null, '2026-11-13', 0), 1);
  assert.equal(computeDailyStreak('2026-11-13', '2026-11-13', 3), 3);
  assert.equal(computeDailyStreak('2026-11-12', '2026-11-13', 3), 4);
  assert.equal(computeDailyStreak('2026-11-10', '2026-11-13', 5), 1);
});

test('pickDailyQuizQuestions deterministically selects up to limit questions', () => {
  const pool = Array.from({ length: 8 }, (_, idx) => ({ id: `q_${idx}` }));
  const day1A = pickDailyQuizQuestions(pool, '2026-11-13', 5);
  const day1B = pickDailyQuizQuestions(pool, '2026-11-13', 5);
  const day2 = pickDailyQuizQuestions(pool, '2026-11-14', 5);
  assert.equal(day1A.length, 5);
  assert.deepEqual(day1A, day1B);
  assert.notDeepEqual(day1A.map((q) => q.id), day2.map((q) => q.id));
});

test('resolveServerPort respects CLI flags, avoids NGINX_PORT collision, and preserves PaaS PORT', () => {
  // AI Studio container env: PORT=8080, NGINX_PORT=8080, DEFAULT_APP_PORT=3000
  assert.equal(
    resolveServerPort(['node', 'server.ts', '--port', '3000', '--host', '0.0.0.0'], {
      PORT: '8080',
      NGINX_PORT: '8080',
      DEFAULT_APP_PORT: '3000',
    }),
    3000
  );
  assert.equal(
    resolveServerPort(['node', 'server.ts'], {
      PORT: '8080',
      NGINX_PORT: '8080',
      DEFAULT_APP_PORT: '3000',
    }),
    3000
  );
  // Explicit --port= overrides env
  assert.equal(
    resolveServerPort(['node', 'server.ts', '--port=4123'], { PORT: '5000' }),
    4123
  );
  // Standard PaaS (Render/Railway/Cloud Run) without NGINX_PORT collision
  assert.equal(
    resolveServerPort(['node', 'server.ts'], { PORT: '5050' }),
    5050
  );
  // Empty fallback
  assert.equal(resolveServerPort(['node', 'server.ts'], {}), 3000);
});

test('sanitizeStreamingLinks keeps only safe http/https URLs for allowed platforms', () => {
  const result = sanitizeStreamingLinks({
    spotify: 'https://open.spotify.com/album/123',
    apple_music: 'javascript:alert(1)',
    yandex_music: 'https://music.yandex.ru/album/456',
    unknown_field: 'https://evil.example/x',
    vk_music: '',
  });
  assert.deepEqual(result, {
    spotify: 'https://open.spotify.com/album/123',
    yandex_music: 'https://music.yandex.ru/album/456',
  });
});

test('classifyMediaUpload accepts valid audio/image/video and rejects SVG and executables', () => {
  assert.deepEqual(classifyMediaUpload('track.mp3', 'audio/mpeg'), {
    allowed: true,
    kind: 'audio',
    normalizedExt: '.mp3',
  });
  assert.deepEqual(classifyMediaUpload('master.WAVE', 'audio/wav'), {
    allowed: true,
    kind: 'audio',
    normalizedExt: '.wav',
  });
  assert.deepEqual(classifyMediaUpload('cover.webp', 'image/webp'), {
    allowed: true,
    kind: 'image',
    normalizedExt: '.webp',
  });
  assert.deepEqual(classifyMediaUpload('edit.mp4', 'video/mp4'), {
    allowed: true,
    kind: 'video',
    normalizedExt: '.mp4',
  });
  // Security: reject SVG (active script risk), HTML, JS, PHP
  assert.equal(classifyMediaUpload('payload.svg', 'image/svg+xml').allowed, false);
  assert.equal(classifyMediaUpload('shell.html', 'text/html').allowed, false);
  assert.equal(classifyMediaUpload('script.js', 'application/javascript').allowed, false);
});

test('transliterateToAsciiSlug and buildSafeAsciiFilename produce strictly ASCII Supabase-safe keys', () => {
  assert.equal(transliterateToAsciiSlug('с мёртвыми (финал) #1!'), 's_myortvymi_final_1');
  assert.equal(transliterateToAsciiSlug('Любовью<3'), 'lyubovyu_3');
  assert.equal(transliterateToAsciiSlug('🖤🔥   ???'), 'media');

  const f1 = buildSafeAsciiFilename('с мёртвыми (master v2).mp3', 'audio/mpeg', 1700000000001, 'a1b2c3d4');
  const f2 = buildSafeAsciiFilename('с мёртвыми (master v2).mp3', 'audio/mpeg', 1700000000002, 'e5f60718');
  assert.equal(f1, '1700000000001_s_myortvymi_master_v2_a1b2c3d4.mp3');
  assert.notEqual(f1, f2);
  assert.match(f1, /^[0-9]+_[a-z0-9_-]+_[a-z0-9]+\.[a-z0-9]+$/);

  const fWave = buildSafeAsciiFilename('Любовью <3 [24-bit].WAVE', 'audio/wav', 1700000000003, 'deadbeef');
  assert.equal(fWave, '1700000000003_lyubovyu_3_24-bit_deadbeef.wav');
  assert.match(fWave, /^[\x20-\x7E]+$/);
});

test('Moscow date & midnight window (00:00-00:15 MSK, UTC+3) evaluate accurately', () => {
  // 2026-11-22T21:05:00Z === 2026-11-23 00:05 MSK
  const insideMskMidnight = Date.parse('2026-11-22T21:05:00Z');
  assert.equal(getMoscowDateString(insideMskMidnight), '2026-11-23');
  assert.equal(isMoscowMidnightWindow(insideMskMidnight), true);

  // 2026-11-22T21:15:59Z === 2026-11-23 00:15:59 MSK (still within 00:00-00:15)
  assert.equal(isMoscowMidnightWindow(Date.parse('2026-11-22T21:15:59Z')), true);

  // 2026-11-22T21:16:00Z === 2026-11-23 00:16 MSK (outside window)
  assert.equal(isMoscowMidnightWindow(Date.parse('2026-11-22T21:16:00Z')), false);

  // 2026-11-22T20:59:59Z === 2026-11-22 23:59:59 MSK (previous Moscow day, outside window)
  assert.equal(getMoscowDateString(Date.parse('2026-11-22T20:59:59Z')), '2026-11-22');
  assert.equal(isMoscowMidnightWindow(Date.parse('2026-11-22T20:59:59Z')), false);
});

test('Daily streak bonus grants +5% per day capped at +50%', () => {
  assert.equal(getStreakBonusPercent(0), 0);
  assert.equal(getStreakBonusPercent(1), 5);
  assert.equal(getStreakBonusPercent(5), 25);
  assert.equal(getStreakBonusPercent(10), 50);
  assert.equal(getStreakBonusPercent(25), 50);

  assert.deepEqual(applyStreakBonusXp(20, 0), { totalXp: 20, bonusXp: 0, bonusPercent: 0 });
  assert.deepEqual(applyStreakBonusXp(20, 5), { totalXp: 25, bonusXp: 5, bonusPercent: 25 });
  assert.deepEqual(applyStreakBonusXp(100, 12), { totalXp: 150, bonusXp: 50, bonusPercent: 50 });
});

test('parsePrivacySettings defaults XP history to hidden and safely merges overrides', () => {
  assert.deepEqual(parsePrivacySettings(null), {
    hide_community: false,
    hide_streak: false,
    hide_xp_history: true,
    hide_game_stats: false,
  });

  assert.deepEqual(
    parsePrivacySettings(JSON.stringify({ hide_xp_history: false, hide_community: true, hide_streak: 'invalid' })),
    {
      hide_community: true,
      hide_streak: false,
      hide_xp_history: false,
      hide_game_stats: false,
    }
  );
});

test('formatXpTransactionLabel translates legacy English and current entries to Russian', () => {
  assert.deepEqual(formatXpTransactionLabel('guess_track', 'Guess Track (2026-11-22-H0): Correct', 'ru'), {
    title: 'Угадай трек',
    subtitle: 'Верный ответ',
  });
  assert.deepEqual(formatXpTransactionLabel('guess_track', 'Guess Track (2026-11-22-H0): Participation', 'ru'), {
    title: 'Угадай трек',
    subtitle: 'Участие в раунде',
  });
  assert.deepEqual(formatXpTransactionLabel('daily_quiz', 'Daily Quiz (2026-11-22): 4/5', 'ru'), {
    title: 'Ежедневная викторина',
    subtitle: 'Результат: 4/5',
  });
  assert.deepEqual(formatXpTransactionLabel('community_post', 'Created post: Ночной релиз', 'ru'), {
    title: 'Новая тема в сообществе',
    subtitle: 'Ночной релиз',
  });
  assert.deepEqual(formatXpTransactionLabel('comment', 'Posted a comment', 'ru'), {
    title: 'Комментарий в сообществе',
    subtitle: 'Ответ в обсуждении',
  });
  assert.deepEqual(formatXpTransactionLabel('promo_code', 'Промокод «APOSTLES»', 'ru'), {
    title: 'Промокод',
    subtitle: 'Промокод «APOSTLES»',
  });
  assert.deepEqual(formatXpTransactionLabel('meme_upload', 'Мем «Night»', 'ru'), {
    title: 'Публикация мема',
    subtitle: 'Мем «Night»',
  });
  assert.deepEqual(formatXpTransactionLabel('xp_rollback', 'Откат XP при удалении публикации', 'ru'), {
    title: 'Откат XP при удалении/отклонении',
    subtitle: 'Откат XP при удалении публикации',
  });
});

test('sanitizeCssColor allows valid hex/rgb/rgba colors and blocks unsafe CSS expressions', () => {
  assert.equal(sanitizeCssColor('#821c2c', '#000000'), '#821c2c');
  assert.equal(sanitizeCssColor('#abc', '#000000'), '#abc');
  assert.equal(sanitizeCssColor('rgb(12, 34, 56)', '#000000'), 'rgb(12, 34, 56)');
  assert.equal(sanitizeCssColor('rgba(130, 28, 44, 0.45)', '#000000'), 'rgba(130, 28, 44, 0.45)');

  assert.equal(sanitizeCssColor('url(javascript:alert(1))', '#111111'), '#111111');
  assert.equal(sanitizeCssColor('red; position:fixed', '#111111'), '#111111');
  assert.equal(sanitizeCssColor('expression(alert(1))', '#111111'), '#111111');
  assert.equal(sanitizeCssColor('', '#111111'), '#111111');
});

test('buildCustomShieldValue and parseCustomShieldValue round-trip safely and reject malformed inputs', () => {
  const encoded = buildCustomShieldValue({
    ru: 'тёмный хранитель',
    en: 'dark warden',
    bg: '#220d14',
    border: '#962a3d',
    text: '#f2bcc6',
    glow: 'rgba(130, 28, 44, 0.4)',
  });
  assert.ok(encoded.startsWith('cshield:'));

  const parsed = parseCustomShieldValue(encoded);
  assert.deepEqual(parsed, {
    ru: 'тёмный хранитель',
    en: 'dark warden',
    bg: '#220d14',
    border: '#962a3d',
    text: '#f2bcc6',
    glow: 'rgba(130, 28, 44, 0.4)',
  });

  // Malicious color values inside cshield payload should fall back to safe defaults
  const sanitized = parseCustomShieldValue(
    'cshield:' +
      JSON.stringify({
        ru: 'Тест',
        en: 'Test',
        bg: 'url(https://evil.example/x)',
        border: 'red;content:"x"',
        text: '#ffffff',
        glow: 'expression(1)',
      })
  );
  assert.ok(sanitized);
  assert.equal(sanitized?.ru, 'Тест');
  assert.equal(sanitized?.text, '#ffffff');
  assert.notEqual(sanitized?.bg, 'url(https://evil.example/x)');
  assert.notEqual(sanitized?.border, 'red;content:"x"');

  assert.equal(parseCustomShieldValue('shield_apostol'), null);
  assert.equal(parseCustomShieldValue('cshield:{broken json'), null);
  assert.equal(parseCustomShieldValue(null), null);
});

test('prepareAndUploadMedia routes <=4MB directly to /api/upload and >4MB to presigned S3 PUT with real error surfacing', async () => {
  // 1. File <= 4 MB (2 MB MP3 with Cyrillic filename & empty MIME) -> directly calls POST /api/upload
  const smallCalls: string[] = [];
  const smallFile = new File([new Uint8Array(2 * 1024 * 1024)], 'тест трек.mp3', { type: '' });

  const smallRes = await prepareAndUploadMedia(smallFile, {
    imageMode: 'artwork',
    lang: 'ru',
    authFetch: async (url, init) => {
      smallCalls.push(url);
      assert.equal(url, '/api/upload');
      assert.equal(init?.method, 'POST');
      const fd = init?.body as FormData;
      const uploadedFile = fd.get('file') as File;
      assert.equal(uploadedFile.name, 'test_trek.mp3');
      assert.equal(uploadedFile.type, 'audio/mpeg');
      return new Response(
        JSON.stringify({
          url: '/uploads/123_test_trek.mp3',
          filename: 'test_trek.mp3',
          mimetype: 'audio/mpeg',
          size: smallFile.size,
          is_audio: true,
        }),
        { status: 200 }
      );
    },
  });
  assert.deepEqual(smallCalls, ['/api/upload']);
  assert.equal(smallRes.url, '/uploads/123_test_trek.mp3');

  // 2. File <= 4 MB server 500 error -> throws real error message & status (never fake success)
  await assert.rejects(
    () =>
      prepareAndUploadMedia(smallFile, {
        imageMode: 'artwork',
        lang: 'ru',
        authFetch: async () =>
          new Response(JSON.stringify({ error: 'Yandex S3 AccessDenied' }), { status: 500 }),
      }),
    /Yandex S3 AccessDenied.*500/
  );

  // 3. File > 4 MB (5 MB MP3) -> calls /api/upload/signed-url, PUT presignedUrl with exact Content-Type, then /api/upload/complete
  const bigCalls: string[] = [];
  const bigSize = DIRECT_S3_THRESHOLD_BYTES + 1024 * 1024;
  const bigFile = new File([new Uint8Array(bigSize)], 'большой сингл.mp3', { type: '' });

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      bigCalls.push(`PUT:${url}`);
      assert.equal(init?.method, 'PUT');
      const hdrs = init?.headers as Record<string, string>;
      assert.equal(hdrs['Content-Type'], 'audio/mpeg');
      assert.equal(hdrs['x-amz-acl'], undefined);
      return new Response(null, { status: 200 });
    };

    const bigRes = await prepareAndUploadMedia(bigFile, {
      imageMode: 'artwork',
      lang: 'ru',
      authFetch: async (url) => {
        bigCalls.push(url);
        if (url === '/api/upload/signed-url') {
          return new Response(
            JSON.stringify({
              direct: true,
              provider: 's3',
              signedUrl: 'https://storage.yandexcloud.net/bucket/uploads/big.mp3?X-Amz-Signature=abc',
              contentType: 'audio/mpeg',
              headers: { 'Content-Type': 'audio/mpeg' },
              storedFilename: 'big.mp3',
            }),
            { status: 200 }
          );
        }
        if (url === '/api/upload/complete') {
          return new Response(
            JSON.stringify({
              url: '/uploads/big.mp3',
              filename: 'bolshoy_singl.mp3',
              mimetype: 'audio/mpeg',
              size: bigSize,
              is_audio: true,
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected call: ${url}`);
      },
    });

    assert.deepEqual(bigCalls, [
      '/api/upload/signed-url',
      'PUT:https://storage.yandexcloud.net/bucket/uploads/big.mp3?X-Amz-Signature=abc',
      '/api/upload/complete',
    ]);
    assert.equal(bigRes.url, '/uploads/big.mp3');

    // 4. File > 4 MB presigned PUT HTTP 403 -> surfaces real status & S3 error text (never fake success or /api/upload 413)
    globalThis.fetch = async () => new Response('<Error><Code>SignatureDoesNotMatch</Code></Error>', { status: 403 });
    await assert.rejects(
      () =>
        prepareAndUploadMedia(bigFile, {
          imageMode: 'artwork',
          lang: 'ru',
          authFetch: async (url) => {
            if (url === '/api/upload/signed-url') {
              return new Response(
                JSON.stringify({
                  direct: true,
                  provider: 's3',
                  signedUrl: 'https://storage.yandexcloud.net/bucket/uploads/big.mp3',
                  contentType: 'audio/mpeg',
                  storedFilename: 'big.mp3',
                }),
                { status: 200 }
              );
            }
            throw new Error(`Should not call ${url}`);
          },
        }),
      /HTTP 403.*SignatureDoesNotMatch/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mediaProxy normalizes legacy Supabase URLs and encodes spaces/Cyrillic without double-encoding', () => {
  assert.equal(
    extractUploadSubpathWithQuery('https://xyz.supabase.co/storage/v1/object/public/apostles/media/YOU COULD BE PUMPKIN.jpg?v=2'),
    'YOU%20COULD%20BE%20PUMPKIN.jpg?v=2'
  );
  assert.equal(
    extractUploadSubpathWithQuery('/uploads/YOU%20COULD%20BE%20PUMPKIN.jpg'),
    'YOU%20COULD%20BE%20PUMPKIN.jpg'
  );
  assert.equal(
    extractUploadSubpathWithQuery('/uploads/обложка сатн.png'),
    '%D0%BE%D0%B1%D0%BB%D0%BE%D0%B6%D0%BA%D0%B0%20%D1%81%D0%B0%D1%82%D0%BD.png'
  );
  assert.equal(
    toProxyMediaUrl('https://storage.yandexcloud.net/my-bucket/uploads/athens%20cover.webp'),
    '/api/media-proxy/athens%20cover.webp'
  );
  assert.equal(
    toDirectMediaUrl('/api/media-proxy/satn%20cover.png'),
    '/uploads/satn%20cover.png'
  );
  // In non-browser Node environment isMediaProxyPreferred() is false, yet legacy Supabase URLs normalize to /uploads/...
  setMediaProxyPreferred(false);
  assert.equal(
    resolvePreferredMediaUrl('https://abc.supabase.co/storage/v1/object/public/bucket/media/sexisdeath.png'),
    '/uploads/sexisdeath.png'
  );
  assert.equal(
    resolvePreferredMediaUrl('/uploads/YOU COULD BE PUMPKIN.png'),
    '/uploads/YOU%20COULD%20BE%20PUMPKIN.png'
  );
});

test('ensureSchemaAndMigrations deduplicates legacy multi-reactions to the newest 1 reaction per user and enforces uniqueness', () => {
  const memDb = new Database(':memory:');
  try {
    memDb.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, nickname TEXT);
      CREATE TABLE profiles (user_id TEXT PRIMARY KEY, nickname TEXT);
      CREATE TABLE albums (id TEXT PRIMARY KEY, title TEXT);
      CREATE TABLE tracks (id TEXT PRIMARY KEY, title TEXT, album_id TEXT);
      CREATE TABLE singles (id TEXT PRIMARY KEY, title TEXT);
      CREATE TABLE reviews (id TEXT PRIMARY KEY);
      CREATE TABLE reactions (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO users (id, nickname) VALUES ('u1', 'alpha'), ('u2', 'beta');
      INSERT INTO reactions (id, target_type, target_id, user_id, emoji, created_at) VALUES
        ('r1', 'review', 'rev1', 'u1', 'heart', '2026-01-01 10:00:00'),
        ('r2', 'review', 'rev1', 'u1', 'fire', '2026-01-02 10:00:00'),
        ('r3', 'review', 'rev1', 'u2', 'skull', '2026-01-01 12:00:00');
    `);

    ensureSchemaAndMigrations(memDb);

    const remaining = memDb
      .prepare('SELECT id, user_id, emoji FROM reactions ORDER BY user_id ASC')
      .all() as Array<{ id: string; user_id: string; emoji: string }>;
    assert.deepEqual(remaining, [
      { id: 'r2', user_id: 'u1', emoji: 'fire' },
      { id: 'r3', user_id: 'u2', emoji: 'skull' },
    ]);

    assert.throws(() => {
      memDb
        .prepare(`INSERT INTO reactions (id, target_type, target_id, user_id, emoji) VALUES ('r4', 'review', 'rev1', 'u1', 'crown')`)
        .run();
    });
  } finally {
    memDb.close();
  }
});

test('scheduleBackgroundCloudBackup coalesces bursts into one S3 PutObject call', async () => {
  const prevEnv = {
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
  };
  process.env.S3_BUCKET = 'test-bucket';
  process.env.S3_ACCESS_KEY_ID = 'test-key';
  process.env.S3_SECRET_ACCESS_KEY = 'test-secret';

  let putCount = 0;
  try {
    _configureCloudSyncForTests({
      serializeDb: () => Buffer.from('SQLite format 3\0test-payload-padded-over-100-bytes-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'),
      s3SendImpl: async (cmd: any) => {
        if (cmd?.constructor?.name === 'GetObjectCommand') {
          const notFoundErr: any = new Error('NotFound');
          notFoundErr.name = 'NoSuchKey';
          notFoundErr.$metadata = { httpStatusCode: 404 };
          throw notFoundErr;
        }
        if (cmd?.constructor?.name === 'PutObjectCommand') {
          putCount += 1;
          return { $metadata: { httpStatusCode: 200 }, ETag: '"etag-1"' };
        }
        return {};
      },
    });

    scheduleBackgroundCloudBackup(25);
    scheduleBackgroundCloudBackup(25);
    scheduleBackgroundCloudBackup(25);

    await new Promise((r) => setTimeout(r, 150));
    assert.equal(putCount, 1);
  } finally {
    _configureCloudSyncForTests();
    process.env.S3_BUCKET = prevEnv.S3_BUCKET;
    process.env.S3_ACCESS_KEY_ID = prevEnv.S3_ACCESS_KEY_ID;
    process.env.S3_SECRET_ACCESS_KEY = prevEnv.S3_SECRET_ACCESS_KEY;
  }
});




