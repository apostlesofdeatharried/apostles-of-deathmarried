import crypto from 'crypto';
import type Database from 'better-sqlite3';

const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type QuestPeriodType = 'daily' | 'weekly';
export type QuestEventType =
  | 'listen_seconds'
  | 'play_game'
  | 'rate_release'
  | 'give_reaction'
  | 'archive_visit'
  | 'approved_text_review'
  | 'receive_reaction';

export interface QuestDefinition {
  id: string;
  period: QuestPeriodType;
  event: QuestEventType;
  title_ru: string;
  title_en: string;
  desc_ru: string;
  desc_en: string;
  target: number;
  unit: 'count' | 'minutes';
  xp_reward: number;
  icon: string;
  distinctKey?: boolean;
}

export const DAILY_ALL_BONUS_QUEST_ID = 'daily_all_bonus';
export const DAILY_ALL_BONUS_XP = 30;

export const DAILY_QUEST_POOL: readonly QuestDefinition[] = [
  {
    id: 'd_listen_10m',
    period: 'daily',
    event: 'listen_seconds',
    title_ru: 'Ночной эфир',
    title_en: 'Nocturnal Airwaves',
    desc_ru: 'Послушайте треки в архиве 10 минут',
    desc_en: 'Listen to archive tracks for 10 minutes',
    target: 600,
    unit: 'minutes',
    xp_reward: 25,
    icon: 'headphones',
  },
  {
    id: 'd_play_3_games',
    period: 'daily',
    event: 'play_game',
    title_ru: 'Три испытания',
    title_en: 'Three Trials',
    desc_ru: 'Сыграйте 3 раунда в любых мини-играх архива',
    desc_en: 'Play 3 rounds across any archive mini-games',
    target: 3,
    unit: 'count',
    xp_reward: 25,
    icon: 'zap',
  },
  {
    id: 'd_rate_2',
    period: 'daily',
    event: 'rate_release',
    title_ru: 'Взгляд критика',
    title_en: 'Critic’s Eye',
    desc_ru: 'Оставьте 2 оценки альбомам, синглам или трекам',
    desc_en: 'Submit 2 ratings for albums, singles, or tracks',
    target: 2,
    unit: 'count',
    xp_reward: 20,
    icon: 'star',
  },
  {
    id: 'd_react_5',
    period: 'daily',
    event: 'give_reaction',
    title_ru: 'Эхо сообщества',
    title_en: 'Community Echo',
    desc_ru: 'Поставьте 5 реакций публикациям других участников',
    desc_en: 'Give 5 reactions to other members’ content',
    target: 5,
    unit: 'count',
    xp_reward: 15,
    icon: 'flame',
  },
  {
    id: 'd_archive_visit',
    period: 'daily',
    event: 'archive_visit',
    title_ru: 'Визит в архив',
    title_en: 'Archive Visit',
    desc_ru: 'Поддержите серию и загляните в дискографию архива',
    desc_en: 'Keep your streak and visit the discography archive',
    target: 1,
    unit: 'count',
    xp_reward: 15,
    icon: 'disc',
  },
] as const;

export const WEEKLY_QUEST_POOL: readonly QuestDefinition[] = [
  {
    id: 'w_approved_reviews_2',
    period: 'weekly',
    event: 'approved_text_review',
    title_ru: 'Летописец звучания',
    title_en: 'Sound Chronicler',
    desc_ru: 'Опубликуйте 2 одобренные текстовые рецензии',
    desc_en: 'Publish 2 approved written reviews',
    target: 2,
    unit: 'count',
    xp_reward: 120,
    icon: 'feather',
  },
  {
    id: 'w_listen_60m',
    period: 'weekly',
    event: 'listen_seconds',
    title_ru: 'Час в темноте',
    title_en: 'An Hour in the Dark',
    desc_ru: 'Наслушайте 60 минут чистого времени в архиве',
    desc_en: 'Accumulate 60 clean listening minutes in the archive',
    target: 3600,
    unit: 'minutes',
    xp_reward: 100,
    icon: 'headphones',
  },
  {
    id: 'w_play_all_5_games',
    period: 'weekly',
    event: 'play_game',
    title_ru: 'Пять ритуалов недели',
    title_en: 'Five Weekly Rituals',
    desc_ru: 'Сыграйте во все 5 разных игр архива за неделю',
    desc_en: 'Play all 5 distinct archive games this week',
    target: 5,
    unit: 'count',
    xp_reward: 110,
    icon: 'trophy',
    distinctKey: true,
  },
  {
    id: 'w_receive_10_reactions',
    period: 'weekly',
    event: 'receive_reaction',
    title_ru: 'Резонанс архива',
    title_en: 'Archive Resonance',
    desc_ru: 'Получите 10 реакций от других слушателей',
    desc_en: 'Receive 10 reactions from other listeners',
    target: 10,
    unit: 'count',
    xp_reward: 90,
    icon: 'sparkles',
  },
] as const;

export function getMoscowDateKey(nowMs: number = Date.now()): string {
  const msk = new Date(nowMs + MOSCOW_OFFSET_MS);
  return msk.toISOString().slice(0, 10);
}

/**
 * Returns a deterministic Monday-based Moscow week key (YYYY-W-YYYY-MM-DD of Monday 00:00 MSK).
 */
export function getMoscowWeekKey(nowMs: number = Date.now()): string {
  const msk = new Date(nowMs + MOSCOW_OFFSET_MS);
  const utcDay = msk.getUTCDay(); // 0=Sun, 1=Mon, ... 6=Sat
  const daysSinceMonday = utcDay === 0 ? 6 : utcDay - 1;
  const mondayMs =
    Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate()) - daysSinceMonday * DAY_MS;
  const mondayStr = new Date(mondayMs).toISOString().slice(0, 10);
  return `W-${mondayStr}`;
}

export function getNextMoscowMidnightIso(nowMs: number = Date.now()): string {
  const msk = new Date(nowMs + MOSCOW_OFFSET_MS);
  const nextMskMidnightUtcMs =
    Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate() + 1) - MOSCOW_OFFSET_MS;
  return new Date(nextMskMidnightUtcMs).toISOString();
}

export function getNextMoscowMondayMidnightIso(nowMs: number = Date.now()): string {
  const msk = new Date(nowMs + MOSCOW_OFFSET_MS);
  const utcDay = msk.getUTCDay();
  const daysUntilNextMonday = utcDay === 0 ? 1 : 8 - utcDay;
  const nextMondayUtcMs =
    Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate() + daysUntilNextMonday) -
    MOSCOW_OFFSET_MS;
  return new Date(nextMondayUtcMs).toISOString();
}

function deterministicPick<T>(pool: readonly T[], count: number, seedKey: string): T[] {
  if (pool.length <= count) return [...pool];
  const scored = pool.map((item, idx) => {
    const hash = crypto
      .createHash('sha256')
      .update(`${seedKey}:${idx}`)
      .digest()
      .readUInt32BE(0);
    return { item, hash };
  });
  scored.sort((a, b) => a.hash - b.hash);
  return scored.slice(0, count).map((s) => s.item);
}

export function getActiveDailyQuests(nowMs: number = Date.now()): QuestDefinition[] {
  const dateKey = getMoscowDateKey(nowMs);
  return deterministicPick(DAILY_QUEST_POOL, 3, `daily:${dateKey}`);
}

export function getActiveWeeklyQuests(nowMs: number = Date.now()): QuestDefinition[] {
  const weekKey = getMoscowWeekKey(nowMs);
  return deterministicPick(WEEKLY_QUEST_POOL, 3, `weekly:${weekKey}`);
}

export function getAllActiveQuests(nowMs: number = Date.now()): {
  daily: QuestDefinition[];
  weekly: QuestDefinition[];
  dailyKey: string;
  weeklyKey: string;
} {
  return {
    daily: getActiveDailyQuests(nowMs),
    weekly: getActiveWeeklyQuests(nowMs),
    dailyKey: getMoscowDateKey(nowMs),
    weeklyKey: getMoscowWeekKey(nowMs),
  };
}

/**
 * Increments progress for any active daily/weekly quests matching `event`.
 * Supports distinct-key tracking (e.g. playing 5 different game types in a week).
 */
export function recordQuestProgress(
  targetDb: Database.Database,
  userId: string,
  event: QuestEventType,
  delta: number = 1,
  uniqueItemKey?: string | null,
  nowMs: number = Date.now()
): void {
  if (!userId || delta <= 0) return;
  const { daily, weekly, dailyKey, weeklyKey } = getAllActiveQuests(nowMs);
  const candidates: Array<{ def: QuestDefinition; periodKey: string }> = [
    ...daily.filter((q) => q.event === event).map((def) => ({ def, periodKey: dailyKey })),
    ...weekly.filter((q) => q.event === event).map((def) => ({ def, periodKey: weeklyKey })),
  ];
  if (candidates.length === 0) return;

  const selectStmt = targetDb.prepare(`
    SELECT id, progress, target, completed_at, claimed_at, meta_json
    FROM user_quest_progress
    WHERE user_id = ? AND quest_id = ? AND period_key = ?
    LIMIT 1
  `);
  const insertStmt = targetDb.prepare(`
    INSERT INTO user_quest_progress (id, user_id, quest_id, period_type, period_key, progress, target, completed_at, claimed_at, xp_reward, meta_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, datetime('now'), datetime('now'))
  `);
  const updateStmt = targetDb.prepare(`
    UPDATE user_quest_progress
    SET progress = ?, completed_at = COALESCE(completed_at, ?), meta_json = ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  for (const { def, periodKey } of candidates) {
    try {
      const existing = selectStmt.get(userId, def.id, periodKey) as
        | {
            id: string;
            progress: number;
            target: number;
            completed_at: string | null;
            claimed_at: string | null;
            meta_json: string | null;
          }
        | undefined;

      let nextProgress = 0;
      let nextMetaJson: string | null = existing?.meta_json || null;

      if (def.distinctKey && uniqueItemKey) {
        let keys: string[] = [];
        if (existing?.meta_json) {
          try {
            const parsed = JSON.parse(existing.meta_json);
            if (Array.isArray(parsed?.keys)) {
              keys = parsed.keys.map((k: unknown) => String(k));
            }
          } catch {}
        }
        const normalizedKey = String(uniqueItemKey).trim().toLowerCase();
        if (normalizedKey && !keys.includes(normalizedKey)) {
          keys.push(normalizedKey);
        }
        nextProgress = Math.min(def.target, keys.length);
        nextMetaJson = JSON.stringify({ keys });
      } else {
        const current = Number(existing?.progress || 0);
        nextProgress = Math.min(def.target, current + Math.floor(delta));
      }

      const isNowComplete = nextProgress >= def.target;
      const completedStamp = isNowComplete ? new Date(nowMs).toISOString() : null;

      if (!existing) {
        const rowId = `uqp_${crypto.randomBytes(8).toString('hex')}`;
        insertStmt.run(
          rowId,
          userId,
          def.id,
          def.period,
          periodKey,
          nextProgress,
          def.target,
          completedStamp,
          def.xp_reward,
          nextMetaJson
        );
      } else if (nextProgress !== Number(existing.progress || 0) || (isNowComplete && !existing.completed_at)) {
        updateStmt.run(nextProgress, completedStamp, nextMetaJson, existing.id);
      }
    } catch (err) {
      console.error('[Quests] Progress update error:', err);
    }
  }
}

export interface QuestViewItem {
  id: string;
  period: QuestPeriodType;
  title_ru: string;
  title_en: string;
  desc_ru: string;
  desc_en: string;
  progress: number;
  target: number;
  unit: 'count' | 'minutes';
  xp_reward: number;
  icon: string;
  is_completed: boolean;
  is_claimed: boolean;
  can_claim: boolean;
  completed_at: string | null;
  claimed_at: string | null;
}

export interface UserQuestsPayload {
  daily: QuestViewItem[];
  weekly: QuestViewItem[];
  daily_bonus: {
    id: string;
    xp_reward: number;
    completed_count: number;
    total_count: number;
    is_completed: boolean;
    is_claimed: boolean;
    can_claim: boolean;
  };
  claimable_count: number;
  daily_reset_at: string;
  weekly_reset_at: string;
  msk_date: string;
  msk_week: string;
}

export function getUserQuestsState(
  targetDb: Database.Database,
  userId: string,
  nowMs: number = Date.now()
): UserQuestsPayload {
  const { daily, weekly, dailyKey, weeklyKey } = getAllActiveQuests(nowMs);
  const rows = targetDb
    .prepare(`
      SELECT quest_id, period_type, period_key, progress, target, completed_at, claimed_at
      FROM user_quest_progress
      WHERE user_id = ? AND ((period_type = 'daily' AND period_key = ?) OR (period_type = 'weekly' AND period_key = ?))
    `)
    .all(userId, dailyKey, weeklyKey) as Array<{
      quest_id: string;
      period_type: string;
      period_key: string;
      progress: number;
      target: number;
      completed_at: string | null;
      claimed_at: string | null;
    }>;

  const byKey = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    byKey.set(`${r.period_type}:${r.quest_id}`, r);
  }

  const mapDef = (def: QuestDefinition): QuestViewItem => {
    const row = byKey.get(`${def.period}:${def.id}`);
    const progress = Math.min(def.target, Math.max(0, Number(row?.progress || 0)));
    const isCompleted = Boolean(row?.completed_at) || progress >= def.target;
    const isClaimed = Boolean(row?.claimed_at);
    return {
      id: def.id,
      period: def.period,
      title_ru: def.title_ru,
      title_en: def.title_en,
      desc_ru: def.desc_ru,
      desc_en: def.desc_en,
      progress,
      target: def.target,
      unit: def.unit,
      xp_reward: def.xp_reward,
      icon: def.icon,
      is_completed: isCompleted,
      is_claimed: isClaimed,
      can_claim: isCompleted && !isClaimed,
      completed_at: row?.completed_at || null,
      claimed_at: row?.claimed_at || null,
    };
  };

  const dailyItems = daily.map(mapDef);
  const weeklyItems = weekly.map(mapDef);

  const dailyCompletedCount = dailyItems.filter((q) => q.is_completed).length;
  const bonusRow = byKey.get(`daily:${DAILY_ALL_BONUS_QUEST_ID}`);
  const dailyBonusCompleted = dailyCompletedCount >= dailyItems.length && dailyItems.length > 0;
  const dailyBonusClaimed = Boolean(bonusRow?.claimed_at);
  const dailyBonusCanClaim = dailyBonusCompleted && !dailyBonusClaimed;

  const claimableCount =
    dailyItems.filter((q) => q.can_claim).length +
    weeklyItems.filter((q) => q.can_claim).length +
    (dailyBonusCanClaim ? 1 : 0);

  return {
    daily: dailyItems,
    weekly: weeklyItems,
    daily_bonus: {
      id: DAILY_ALL_BONUS_QUEST_ID,
      xp_reward: DAILY_ALL_BONUS_XP,
      completed_count: dailyCompletedCount,
      total_count: dailyItems.length,
      is_completed: dailyBonusCompleted,
      is_claimed: dailyBonusClaimed,
      can_claim: dailyBonusCanClaim,
    },
    claimable_count: claimableCount,
    daily_reset_at: getNextMoscowMidnightIso(nowMs),
    weekly_reset_at: getNextMoscowMondayMidnightIso(nowMs),
    msk_date: dailyKey,
    msk_week: weeklyKey,
  };
}

export function getClaimableQuestsCount(
  targetDb: Database.Database,
  userId: string,
  nowMs: number = Date.now()
): number {
  try {
    return getUserQuestsState(targetDb, userId, nowMs).claimable_count;
  } catch {
    return 0;
  }
}

export function claimQuestReward(
  targetDb: Database.Database,
  userId: string,
  questId: string,
  periodType: QuestPeriodType,
  awardXpFn: (amount: number, source: string, details: string, referenceKey: string) => void,
  nowMs: number = Date.now()
): { ok: boolean; error?: string; status?: number; xp_awarded: number } {
  const state = getUserQuestsState(targetDb, userId, nowMs);

  // Special daily all-3 bonus claim
  if (questId === DAILY_ALL_BONUS_QUEST_ID && periodType === 'daily') {
    if (!state.daily_bonus.is_completed) {
      return { ok: false, status: 400, error: 'Сначала выполните все 3 ежедневных задания.', xp_awarded: 0 };
    }
    if (state.daily_bonus.is_claimed) {
      return { ok: false, status: 409, error: 'Бонус за задания дня уже получен.', xp_awarded: 0 };
    }
    const refKey = `quest:daily_bonus:${state.msk_date}:${userId}`;
    const claimedAt = new Date(nowMs).toISOString();
    const result = targetDb.transaction(() => {
      const existing = targetDb
        .prepare('SELECT id, claimed_at FROM user_quest_progress WHERE user_id = ? AND quest_id = ? AND period_key = ?')
        .get(userId, DAILY_ALL_BONUS_QUEST_ID, state.msk_date) as { id: string; claimed_at: string | null } | undefined;
      if (existing?.claimed_at) {
        return { already: true };
      }
      if (!existing) {
        targetDb
          .prepare(`
            INSERT INTO user_quest_progress (id, user_id, quest_id, period_type, period_key, progress, target, completed_at, claimed_at, xp_reward)
            VALUES (?, ?, ?, 'daily', ?, 3, 3, ?, ?, ?)
          `)
          .run(
            `uqp_${crypto.randomBytes(8).toString('hex')}`,
            userId,
            DAILY_ALL_BONUS_QUEST_ID,
            state.msk_date,
            claimedAt,
            claimedAt,
            DAILY_ALL_BONUS_XP
          );
      } else {
        targetDb
          .prepare("UPDATE user_quest_progress SET claimed_at = ?, updated_at = datetime('now') WHERE id = ?")
          .run(claimedAt, existing.id);
      }
      awardXpFn(DAILY_ALL_BONUS_XP, 'quest_daily_bonus', `Бонус за все 3 задания дня (${state.msk_date})`, refKey);
      return { already: false };
    })();

    if (result.already) {
      return { ok: false, status: 409, error: 'Бонус за задания дня уже получен.', xp_awarded: 0 };
    }
    return { ok: true, xp_awarded: DAILY_ALL_BONUS_XP };
  }

  const list = periodType === 'weekly' ? state.weekly : state.daily;
  const periodKey = periodType === 'weekly' ? state.msk_week : state.msk_date;
  const item = list.find((q) => q.id === questId);

  if (!item) {
    return { ok: false, status: 404, error: 'Задание не найдено среди активных.', xp_awarded: 0 };
  }
  if (!item.is_completed) {
    return { ok: false, status: 400, error: 'Задание ещё не выполнено до конца.', xp_awarded: 0 };
  }
  if (item.is_claimed) {
    return { ok: false, status: 409, error: 'Награда за это задание уже получена.', xp_awarded: 0 };
  }

  const refKey = `quest:${periodType}:${questId}:${periodKey}:${userId}`;
  const source = periodType === 'weekly' ? 'quest_weekly' : 'quest_daily';
  const claimedAt = new Date(nowMs).toISOString();

  const txRes = targetDb.transaction(() => {
    const row = targetDb
      .prepare('SELECT id, claimed_at FROM user_quest_progress WHERE user_id = ? AND quest_id = ? AND period_key = ?')
      .get(userId, questId, periodKey) as { id: string; claimed_at: string | null } | undefined;
    if (!row) {
      return { notFound: true, already: false };
    }
    if (row.claimed_at) {
      return { notFound: false, already: true };
    }
    const upd = targetDb
      .prepare("UPDATE user_quest_progress SET claimed_at = ?, updated_at = datetime('now') WHERE id = ? AND claimed_at IS NULL")
      .run(claimedAt, row.id);
    if (upd.changes === 0) {
      return { notFound: false, already: true };
    }
    awardXpFn(item.xp_reward, source, `${item.title_ru} (${periodKey})`, refKey);
    return { notFound: false, already: false };
  })();

  if (txRes.notFound) {
    return { ok: false, status: 400, error: 'Прогресс задания не найден.', xp_awarded: 0 };
  }
  if (txRes.already) {
    return { ok: false, status: 409, error: 'Награда за это задание уже получена.', xp_awarded: 0 };
  }
  return { ok: true, xp_awarded: item.xp_reward };
}
