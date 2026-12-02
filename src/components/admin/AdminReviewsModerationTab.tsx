import React, { useState } from 'react';
import { authFetch } from '../../context/AuthContext.js';
import { ReviewItem } from '../../types/index.js';
import { REVIEW_CRITERIA, safeJson } from '../../utils/logic.js';
import { formatReviewDate, getScoreVisualStyle } from '../../utils/reviewTheme.js';
import { ProxiedImage } from '../ProxiedMedia.js';
import { Check, X, Trash2, Disc3, Music, FileText } from 'lucide-react';

interface AdminReviewsModerationTabProps {
  reviews: ReviewItem[];
  statusFilter: 'pending' | 'all';
  lang: 'ru' | 'en';
  onRefresh: () => Promise<void> | void;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
}

const DEFAULT_AVATAR = '/assets/aistudio/photo_2026-09-21_19-56-44_8c854c0f.jpg';

export const AdminReviewsModerationTab: React.FC<AdminReviewsModerationTabProps> = ({
  reviews,
  statusFilter,
  lang,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const visibleReviews =
    statusFilter === 'pending' ? reviews.filter((r) => r.status === 'pending') : reviews;

  const handleApprove = async (rev: ReviewItem) => {
    setBusyId(rev.id);
    try {
      const res = await authFetch(`/api/admin/moderation/reviews/${encodeURIComponent(rev.id)}/approve`, {
        method: 'POST',
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        onError(data?.error || 'Не удалось одобрить рецензию.');
        return;
      }
      const xpNote = data?.xp_awarded > 0 ? ` (+${data.xp_awarded} XP автору)` : '';
      onSuccess(
        lang === 'ru'
          ? `Рецензия на «${rev.target_title}» одобрена и опубликована${xpNote}.`
          : `Review for "${rev.target_title}" approved${xpNote}.`
      );
      await onRefresh();
    } catch {
      onError('Ошибка сети при одобрении рецензии.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (rev: ReviewItem) => {
    setBusyId(rev.id);
    try {
      const res = await authFetch(`/api/admin/moderation/reviews/${encodeURIComponent(rev.id)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: rejectReason.trim() || 'Рецензия не соответствует правилам публикации.',
        }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        onError(data?.error || 'Не удалось отклонить рецензию.');
        return;
      }
      setRejectingId(null);
      setRejectReason('');
      onSuccess(
        lang === 'ru'
          ? `Рецензия на «${rev.target_title}» отклонена, автор уведомлён.`
          : `Review for "${rev.target_title}" rejected.`
      );
      await onRefresh();
    } catch {
      onError('Ошибка сети при отклонении рецензии.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (rev: ReviewItem) => {
    setBusyId(rev.id);
    try {
      const res = await authFetch(`/api/reviews/${encodeURIComponent(rev.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await safeJson<any>(res, {});
        onError(data?.error || 'Не удалось удалить рецензию.');
        return;
      }
      onSuccess(lang === 'ru' ? 'Рецензия удалена.' : 'Review deleted.');
      await onRefresh();
    } catch {
      onError('Ошибка сети при удалении рецензии.');
    } finally {
      setBusyId(null);
    }
  };

  if (visibleReviews.length === 0) {
    return (
      <div className="p-8 rounded-xl bg-[#100f14] border border-white/[0.08] text-center space-y-2">
        <FileText className="w-6 h-6 text-[#736c64] mx-auto" />
        <p className="text-xs text-[#8c857b]">
          {statusFilter === 'pending'
            ? lang === 'ru'
              ? 'Нет текстовых рецензий, ожидающих проверки.'
              : 'No text reviews waiting for moderation.'
            : lang === 'ru'
              ? 'Текстовых рецензий пока нет.'
              : 'No text reviews yet.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {visibleReviews.map((rev) => {
        const style = getScoreVisualStyle(rev.total_score);
        const isBusy = busyId === rev.id;
        const isRejecting = rejectingId === rev.id;

        return (
          <div
            key={rev.id}
            className="p-4 sm:p-5 rounded-xl bg-[#111015] border border-white/[0.08] space-y-4"
          >
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-12 h-12 rounded-lg overflow-hidden bg-[#1a1820] border border-white/[0.1] shrink-0 flex items-center justify-center">
                  {rev.target_cover_url ? (
                    <ProxiedImage
                      src={rev.target_cover_url}
                      alt={rev.target_title}
                      className="w-full h-full object-cover"
                    />
                  ) : rev.target_type === 'track' ? (
                    <Music className="w-5 h-5 text-[#736c64]" />
                  ) : (
                    <Disc3 className="w-5 h-5 text-[#736c64]" />
                  )}
                </div>

                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase tracking-wider ${
                        rev.status === 'pending'
                          ? 'bg-amber-950/60 border border-amber-500/35 text-amber-300'
                          : rev.status === 'approved'
                            ? 'bg-emerald-950/50 border border-emerald-500/35 text-emerald-300'
                            : 'bg-rose-950/60 border border-rose-500/35 text-rose-300'
                      }`}
                    >
                      {rev.status === 'pending'
                        ? lang === 'ru'
                          ? 'На модерации'
                          : 'Pending'
                        : rev.status === 'approved'
                          ? lang === 'ru'
                            ? 'Одобрена'
                            : 'Approved'
                          : lang === 'ru'
                            ? 'Отклонена'
                            : 'Rejected'}
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#c94a5e]">
                      {rev.target_subtitle || rev.target_type}
                    </span>
                    <span className="font-mono text-[10px] text-[#736c64]">
                      {formatReviewDate(rev.updated_at || rev.created_at, lang)}
                    </span>
                  </div>

                  <h4 className="font-display text-xl text-[#f5f1ea] leading-tight break-words">
                    {rev.target_title}
                  </h4>

                  <div className="flex items-center gap-2 text-xs text-[#a69f95]">
                    <div className="w-5 h-5 rounded-full overflow-hidden bg-black border border-white/10 shrink-0">
                      <ProxiedImage
                        src={rev.author_avatar}
                        fallbackSrc={DEFAULT_AVATAR}
                        alt={rev.author_name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <span className="text-[#ded8ce] font-medium">{rev.author_name}</span>
                    <span className="font-mono text-[10px] text-[#736c64]">
                      @{rev.author_nickname} · L{rev.author_level}
                    </span>
                  </div>
                </div>
              </div>

              {/* Score Badge */}
              <div className={`px-3 py-1.5 rounded-xl border shrink-0 self-start ${style.badgeClass}`}>
                <span className="font-display text-2xl font-semibold tabular-nums">{rev.total_score}</span>
                <span className="font-mono text-[11px] opacity-65"> / 90</span>
              </div>
            </div>

            {/* 5 Criteria */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {REVIEW_CRITERIA.map((crit) => (
                <div
                  key={crit.key}
                  className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/[0.06] flex items-center justify-between text-xs"
                >
                  <span className="text-[#9e968b] text-[11px]">
                    {lang === 'ru' ? crit.short_ru : crit.short_en}
                  </span>
                  <span className="font-mono font-semibold text-[#f2eee9] tabular-nums">
                    {rev[crit.key]}/10
                  </span>
                </div>
              ))}
            </div>

            {/* Review Text */}
            <div className="p-3.5 rounded-xl bg-[#0b0a0e] border border-white/[0.07] space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono text-[#736c64]">
                <span>{lang === 'ru' ? 'Текст рецензии' : 'Review text'}</span>
                <span className="tabular-nums">{rev.review_text.length} симв.</span>
              </div>
              <p className="text-xs sm:text-sm text-[#e0dad0] leading-relaxed whitespace-pre-wrap break-words">
                {rev.review_text}
              </p>
              {rev.status === 'rejected' && rev.rejection_reason && (
                <div className="pt-2 mt-2 border-t border-white/[0.06] text-xs text-[#e8909c]">
                  <strong>Причина отклонения:</strong> {rev.rejection_reason}
                </div>
              )}
            </div>

            {/* Reject Reason Box */}
            {isRejecting && (
              <div className="p-3 rounded-xl bg-[#1b0e12] border border-[#b8324a]/45 space-y-2.5">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-[#f2bcc6]">
                  {lang === 'ru' ? 'Причина отклонения (увидит автор)' : 'Rejection reason (visible to author)'}
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={
                    lang === 'ru'
                      ? 'Например: спам, оскорбления или текст не по теме релиза...'
                      : 'e.g. spam, insults, or off-topic content...'
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#0d0c11] border border-white/[0.12] text-xs text-white placeholder-[#736c64] focus:outline-none focus:border-[#c94a5e]"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setRejectingId(null);
                      setRejectReason('');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-mono text-[#c7c0b6] cursor-pointer"
                  >
                    {lang === 'ru' ? 'Отмена' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleReject(rev)}
                    className="px-3.5 py-1.5 rounded-lg bg-[#821c2c] hover:bg-[#a02437] text-xs font-mono text-white cursor-pointer disabled:opacity-50"
                  >
                    {isBusy
                      ? lang === 'ru'
                        ? 'Сохранение...'
                        : 'Saving...'
                      : lang === 'ru'
                        ? 'Подтвердить отклонение'
                        : 'Confirm Reject'}
                  </button>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleDelete(rev)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.08] hover:border-[#b8324a]/50 text-[11px] font-mono text-[#8c857b] hover:text-[#f2a8b5] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{lang === 'ru' ? 'Удалить' : 'Delete'}</span>
              </button>

              <div className="flex items-center gap-2 ml-auto">
                {rev.status !== 'rejected' && !isRejecting && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setRejectingId(rev.id);
                      setRejectReason('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#2a1016] hover:bg-[#3f141f] border border-[#b8324a]/45 text-xs font-mono text-[#f2bcc6] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{lang === 'ru' ? 'Отклонить' : 'Reject'}</span>
                  </button>
                )}

                {rev.status !== 'approved' && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleApprove(rev)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-800/80 hover:bg-emerald-700/90 border border-emerald-400/35 text-xs font-mono text-white transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>
                      {isBusy
                        ? lang === 'ru'
                          ? 'Обработка...'
                          : 'Working...'
                        : lang === 'ru'
                          ? 'Одобрить'
                          : 'Approve'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
