import React, { useEffect, useRef, useState } from 'react';
import { useAuth, authFetch } from '../context/AuthContext.js';
import { useI18n } from '../context/I18nContext.js';
import { ReactionSummary, ReactionTargetType } from '../types/index.js';
import { REACTION_EMOJIS, safeJson } from '../utils/logic.js';
import { Plus } from 'lucide-react';

interface ReactionBarProps {
  targetType: ReactionTargetType;
  targetId: string;
  initialSummary?: ReactionSummary;
  compact?: boolean;
  className?: string;
  onChange?: (summary: ReactionSummary) => void;
}

const EMPTY_SUMMARY: ReactionSummary = { counts: {}, user_reactions: [], total: 0 };

// Micro-batched read-only reaction hydration so lists (comments, posts, creations)
// coalesce into a single lightweight GET /api/reactions?items=... call.
type BatchListener = (summary: ReactionSummary) => void;
const pendingKeys = new Map<string, Set<BatchListener>>();
const summaryCache = new Map<string, { summary: ReactionSummary; fetchedAt: number; viewerKey: string }>();
let batchTimer: number | null = null;
let currentBatchViewerKey = 'guest';

function flushReactionBatch() {
  batchTimer = null;
  if (pendingKeys.size === 0) return;

  const entries = Array.from(pendingKeys.entries());
  pendingKeys.clear();

  // Chunk into batches of 80 items max per request
  for (let i = 0; i < entries.length; i += 80) {
    const chunk = entries.slice(i, i + 80);
    const itemsParam = chunk.map(([k]) => k).join(',');
    const viewerAtCall = currentBatchViewerKey;

    authFetch(`/api/reactions?items=${encodeURIComponent(itemsParam)}`, { cache: 'no-store' })
      .then((res): Promise<{ reactions?: Record<string, ReactionSummary> }> =>
        res.ok ? safeJson<{ reactions?: Record<string, ReactionSummary> }>(res, {}) : Promise.resolve({})
      )
      .then((data) => {
        const map = data?.reactions || {};
        const now = Date.now();
        for (const [key, listeners] of chunk) {
          const summary: ReactionSummary = map[key] || { counts: {}, user_reactions: [], total: 0 };
          summaryCache.set(key, { summary, fetchedAt: now, viewerKey: viewerAtCall });
          for (const fn of listeners) {
            fn(summary);
          }
        }
      })
      .catch(() => {
        // Keep current UI state on transient network failure
      });
  }
}

function enqueueReactionHydration(key: string, viewerKey: string, cb: BatchListener) {
  currentBatchViewerKey = viewerKey;
  const cached = summaryCache.get(key);
  if (cached && cached.viewerKey === viewerKey && Date.now() - cached.fetchedAt < 25_000) {
    cb(cached.summary);
    return () => {};
  }

  let set = pendingKeys.get(key);
  if (!set) {
    set = new Set();
    pendingKeys.set(key, set);
  }
  set.add(cb);

  if (batchTimer === null) {
    batchTimer = window.setTimeout(flushReactionBatch, 35);
  }

  return () => {
    const existing = pendingKeys.get(key);
    if (existing) {
      existing.delete(cb);
      if (existing.size === 0) pendingKeys.delete(key);
    }
  };
}

export const ReactionBar: React.FC<ReactionBarProps> = ({
  targetType,
  targetId,
  initialSummary,
  compact = false,
  className = '',
  onChange,
}) => {
  const { user, openAuth } = useAuth();
  const { lang } = useI18n();
  const viewerKey = user?.id || 'guest';
  const cacheKey = `${targetType}:${targetId}`;

  const [summary, setSummary] = useState<ReactionSummary>(() => initialSummary || EMPTY_SUMMARY);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [poppingEmoji, setPoppingEmoji] = useState<string | null>(null);
  const requestSeqRef = useRef<number>(0);
  const hasLocalMutationRef = useRef<boolean>(false);

  // Reset local mutation flag when target or viewer changes
  useEffect(() => {
    hasLocalMutationRef.current = false;
    requestSeqRef.current += 1;
  }, [cacheKey, viewerKey]);

  // Keep synced when parent supplies updated initialSummary
  useEffect(() => {
    if (initialSummary) {
      setSummary(initialSummary);
      summaryCache.set(cacheKey, { summary: initialSummary, fetchedAt: Date.now(), viewerKey });
    }
  }, [initialSummary, cacheKey, viewerKey]);

  // Auto-hydrate via micro-batch when initialSummary wasn't passed
  useEffect(() => {
    if (initialSummary || !targetId) return;
    return enqueueReactionHydration(cacheKey, viewerKey, (hydrated) => {
      if (hasLocalMutationRef.current) return;
      setSummary(hydrated);
    });
  }, [cacheKey, viewerKey, initialSummary, targetId]);

  const handleToggle = async (emoji: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!user) {
      openAuth('login');
      return;
    }

    const seq = ++requestSeqRef.current;
    hasLocalMutationRef.current = true;

    // Trigger crisp press pop animation
    setPoppingEmoji(emoji);
    window.setTimeout(() => {
      setPoppingEmoji((prev) => (prev === emoji ? null : prev));
    }, 200);

    const prevSummary = summary;
    const prevUserReactions = Array.isArray(prevSummary.user_reactions) ? prevSummary.user_reactions : [];
    const isSameActive = prevUserReactions.includes(emoji);
    const nextCounts = { ...prevSummary.counts };

    // Remove any previously active reaction(s) from this user (strict 1 reaction per target)
    for (const activeEmoji of prevUserReactions) {
      const dec = Math.max(0, Number(nextCounts[activeEmoji] || 0) - 1);
      if (dec === 0) delete nextCounts[activeEmoji];
      else nextCounts[activeEmoji] = dec;
    }

    let nextUserReactions: string[];
    if (isSameActive) {
      // Clicking the active reaction turns it off
      nextUserReactions = [];
    } else {
      // Clicking a different emoji switches to it
      nextCounts[emoji] = Number(nextCounts[emoji] || 0) + 1;
      nextUserReactions = [emoji];
    }

    const nextTotal = Object.values(nextCounts).reduce((acc, v) => acc + Number(v || 0), 0);
    const optimistic: ReactionSummary = {
      counts: nextCounts,
      user_reactions: nextUserReactions,
      total: nextTotal,
    };

    setSummary(optimistic);
    summaryCache.set(cacheKey, { summary: optimistic, fetchedAt: Date.now(), viewerKey });
    onChange?.(optimistic);

    try {
      const res = await authFetch('/api/reactions/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: targetType,
          target_id: targetId,
          emoji,
        }),
      });
      const data = await safeJson<{ ok?: boolean; summary?: ReactionSummary }>(res, {});
      // Never overwrite newer optimistic state with an older out-of-order response
      if (seq !== requestSeqRef.current) return;

      if (res.ok && data?.summary) {
        setSummary(data.summary);
        summaryCache.set(cacheKey, { summary: data.summary, fetchedAt: Date.now(), viewerKey });
        onChange?.(data.summary);
      } else {
        setSummary(prevSummary);
        summaryCache.set(cacheKey, { summary: prevSummary, fetchedAt: Date.now(), viewerKey });
        onChange?.(prevSummary);
      }
    } catch {
      if (seq !== requestSeqRef.current) return;
      setSummary(prevSummary);
      summaryCache.set(cacheKey, { summary: prevSummary, fetchedAt: Date.now(), viewerKey });
      onChange?.(prevSummary);
    }
  };

  const activeEmojis = REACTION_EMOJIS.filter((em) => Number(summary.counts[em] || 0) > 0);
  const visibleEmojis = compact && !pickerOpen ? activeEmojis : REACTION_EMOJIS;
  const hasHiddenEmojis = compact && !pickerOpen && activeEmojis.length < REACTION_EMOJIS.length;

  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 ${className}`}
      onClick={(e) => e.stopPropagation()}
      role="group"
      aria-label={lang === 'ru' ? 'Реакции' : 'Reactions'}
    >
      {visibleEmojis.map((emoji) => {
        const count = Number(summary.counts[emoji] || 0);
        const isActive = summary.user_reactions.includes(emoji);
        const isPopping = poppingEmoji === emoji;

        return (
          <button
            key={emoji}
            type="button"
            onClick={(e) => handleToggle(emoji, e)}
            aria-pressed={isActive}
            title={
              user
                ? isActive
                  ? lang === 'ru'
                    ? 'Убрать реакцию'
                    : 'Remove reaction'
                  : lang === 'ru'
                    ? 'Поставить реакцию'
                    : 'Add reaction'
                : lang === 'ru'
                  ? 'Войдите, чтобы поставить реакцию'
                  : 'Sign in to react'
            }
            className={`inline-flex items-center gap-1 rounded-md border transition-[transform,background-color,border-color,color,box-shadow] duration-150 cursor-pointer select-none active:scale-90 ${
              compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-1 text-xs'
            } ${isPopping ? 'scale-110' : ''} ${
              isActive
                ? 'bg-[#3c1019]/90 border-[#b8324a]/70 text-[#f7dce2] shadow-[0_0_12px_rgba(168,43,62,0.28)]'
                : count > 0
                  ? 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.1] hover:border-[#821c2c]/50 text-[#ded8ce]'
                  : 'bg-white/[0.02] hover:bg-white/[0.06] border-white/[0.06] hover:border-white/[0.16] text-[#8c857b] hover:text-[#ded8ce]'
            }`}
          >
            <span className="leading-none text-[13px]" aria-hidden="true">
              {emoji}
            </span>
            {count > 0 && (
              <span className="font-mono text-[10px] tabular-nums leading-none">
                {count}
              </span>
            )}
          </button>
        );
      })}

      {hasHiddenEmojis && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPickerOpen(true);
          }}
          aria-label={lang === 'ru' ? 'Добавить реакцию' : 'Add reaction'}
          title={lang === 'ru' ? 'Поставить реакцию' : 'Add reaction'}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.07] hover:border-[#821c2c]/45 text-[#8c857b] hover:text-[#f0ede6] text-[10px] font-mono transition-colors cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          {activeEmojis.length === 0 && (
            <span>{lang === 'ru' ? 'Реакция' : 'React'}</span>
          )}
        </button>
      )}
    </div>
  );
};
