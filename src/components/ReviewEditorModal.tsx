import React, { useEffect, useMemo, useState } from 'react';
import { useAuth, authFetch } from '../context/AuthContext.js';
import { useI18n } from '../context/I18nContext.js';
import { ReviewCatalogItem, ReviewTargetType } from '../types/index.js';
import {
  REVIEW_CRITERIA,
  REVIEW_TEXT_MAX_CHARS,
  REVIEW_TEXT_MIN_CHARS,
  calculateReviewScore,
  safeJson,
  validateReviewText,
} from '../utils/logic.js';
import { getScoreVisualStyle } from '../utils/reviewTheme.js';
import { ProxiedImage } from './ProxiedMedia.js';
import { dispatchAchievementUnlocked } from './AchievementToast.js';
import { ModalPortal } from './ModalPortal.js';
import {
  X,
  Search,
  Disc3,
  Music,
  Sparkles,
  FileText,
  Zap,
  Check,
  AlertTriangle,
  Trash2,
  ChevronLeft,
} from 'lucide-react';

export interface ReviewEditorTarget {
  target_type: ReviewTargetType;
  target_id: string;
  title: string;
  subtitle?: string | null;
  cover_url?: string | null;
  release_year?: number | null;
}

export interface ExistingUserReview {
  id: string;
  target_type: ReviewTargetType;
  target_id: string;
  c_lyrics: number;
  c_structure: number;
  c_sound: number;
  c_charisma: number;
  c_vibe: number;
  total_score: number;
  review_text: string;
  has_text: boolean;
  status: 'approved' | 'pending' | 'rejected';
  rejection_reason?: string | null;
}

interface ReviewEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTarget?: ReviewEditorTarget | null;
  initialExistingReview?: ExistingUserReview | null;
  catalog?: {
    albums: ReviewCatalogItem[];
    singles: ReviewCatalogItem[];
    tracks: ReviewCatalogItem[];
    my_reviews?: Record<string, ExistingUserReview>;
  } | null;
  onSaved?: (payload: {
    status: 'approved' | 'pending';
    xp_awarded: number;
    is_edit: boolean;
    deleted?: boolean;
  }) => void;
}

const DEFAULT_SCORES = {
  c_lyrics: 7,
  c_structure: 7,
  c_sound: 8,
  c_charisma: 8,
  c_vibe: 8,
};

export const ReviewEditorModal: React.FC<ReviewEditorModalProps> = ({
  isOpen,
  onClose,
  initialTarget = null,
  initialExistingReview = null,
  catalog: externalCatalog = null,
  onSaved,
}) => {
  const { user, openAuth, refresh } = useAuth();
  const { lang } = useI18n();

  const [catalogData, setCatalogData] = useState<{
    albums: ReviewCatalogItem[];
    singles: ReviewCatalogItem[];
    tracks: ReviewCatalogItem[];
    my_reviews: Record<string, ExistingUserReview>;
  }>({
    albums: externalCatalog?.albums || [],
    singles: externalCatalog?.singles || [],
    tracks: externalCatalog?.tracks || [],
    my_reviews: externalCatalog?.my_reviews || {},
  });
  const [catalogLoading, setCatalogLoading] = useState(false);

  const [pickerTab, setPickerTab] = useState<ReviewTargetType>('album');
  const [pickerSearch, setPickerSearch] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<ReviewEditorTarget | null>(initialTarget);

  const [scores, setScores] = useState(DEFAULT_SCORES);
  const [mode, setMode] = useState<'quick' | 'text'>('quick');
  const [reviewText, setReviewText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync external catalog when supplied
  useEffect(() => {
    if (externalCatalog) {
      setCatalogData({
        albums: externalCatalog.albums || [],
        singles: externalCatalog.singles || [],
        tracks: externalCatalog.tracks || [],
        my_reviews: externalCatalog.my_reviews || {},
      });
    }
  }, [externalCatalog]);

  // Load catalog on open if needed (for picker or to fetch user's existing review for preselected target)
  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setConfirmDelete(false);
    setPickerSearch('');
    setSelectedTarget(initialTarget || null);

    const needsFetch =
      !externalCatalog ||
      (externalCatalog.albums.length === 0 && externalCatalog.singles.length === 0);

    if (needsFetch) {
      setCatalogLoading(true);
      authFetch('/api/reviews/catalog', { cache: 'no-store' })
        .then((res): Promise<any> => (res.ok ? safeJson<any>(res, {}) : Promise.resolve({})))
        .then((data) => {
          if (data) {
            setCatalogData({
              albums: Array.isArray(data.albums) ? data.albums : [],
              singles: Array.isArray(data.singles) ? data.singles : [],
              tracks: Array.isArray(data.tracks) ? data.tracks : [],
              my_reviews: data.my_reviews || {},
            });
          }
        })
        .catch(() => {})
        .finally(() => setCatalogLoading(false));
    }
  }, [isOpen, initialTarget, externalCatalog]);

  // Determine existing user review for currently selected target
  const activeExisting = useMemo<ExistingUserReview | null>(() => {
    if (!selectedTarget) return null;
    if (
      initialExistingReview &&
      initialExistingReview.target_type === selectedTarget.target_type &&
      initialExistingReview.target_id === selectedTarget.target_id
    ) {
      return initialExistingReview;
    }
    return catalogData.my_reviews[`${selectedTarget.target_type}:${selectedTarget.target_id}`] || null;
  }, [selectedTarget, initialExistingReview, catalogData.my_reviews]);

  // Populate sliders & text whenever target or its existing review changes
  useEffect(() => {
    if (!isOpen || !selectedTarget) return;
    setError(null);
    setConfirmDelete(false);
    if (activeExisting) {
      setScores({
        c_lyrics: activeExisting.c_lyrics,
        c_structure: activeExisting.c_structure,
        c_sound: activeExisting.c_sound,
        c_charisma: activeExisting.c_charisma,
        c_vibe: activeExisting.c_vibe,
      });
      setMode(activeExisting.has_text ? 'text' : 'quick');
      setReviewText(activeExisting.review_text || '');
    } else {
      setScores(DEFAULT_SCORES);
      setMode('quick');
      setReviewText('');
    }
  }, [isOpen, selectedTarget, activeExisting]);

  // Escape key closes modal
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !deleting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, submitting, deleting, onClose]);

  const liveCalc = useMemo(() => calculateReviewScore(scores), [scores]);
  const scoreStyle = useMemo(() => getScoreVisualStyle(liveCalc.totalScore), [liveCalc.totalScore]);
  const textCheck = useMemo(
    () => (mode === 'text' ? validateReviewText(reviewText) : { isTextReview: false, valid: true, cleanedText: '', meaningfulLength: 0 }),
    [mode, reviewText]
  );

  const pickerItems = useMemo(() => {
    const source =
      pickerTab === 'album'
        ? catalogData.albums
        : pickerTab === 'single'
          ? catalogData.singles
          : catalogData.tracks;
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle || '').toLowerCase().includes(q) ||
        (item.album_title || '').toLowerCase().includes(q)
    );
  }, [catalogData, pickerTab, pickerSearch]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      openAuth('login');
      return;
    }
    if (!selectedTarget || submitting) return;

    if (mode === 'text') {
      if (!reviewText.trim()) {
        setError(
          lang === 'ru'
            ? `Введите текст рецензии (от ${REVIEW_TEXT_MIN_CHARS} символов) или переключитесь на «Быструю оценку».`
            : `Write at least ${REVIEW_TEXT_MIN_CHARS} characters or switch to Quick Rating.`
        );
        return;
      }
      if (!textCheck.valid) {
        setError(textCheck.error || 'Проверьте текст рецензии.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await authFetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: selectedTarget.target_type,
          target_id: selectedTarget.target_id,
          c_lyrics: scores.c_lyrics,
          c_structure: scores.c_structure,
          c_sound: scores.c_sound,
          c_charisma: scores.c_charisma,
          c_vibe: scores.c_vibe,
          review_text: mode === 'text' ? reviewText.trim() : '',
        }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        setError(data?.error || (lang === 'ru' ? 'Не удалось сохранить оценку.' : 'Failed to save review.'));
        return;
      }
      if (Array.isArray(data?.newly_unlocked_achievements) && data.newly_unlocked_achievements.length > 0) {
        dispatchAchievementUnlocked(data.newly_unlocked_achievements);
      }
      window.dispatchEvent(new CustomEvent('aod-quests-refresh'));
      refresh();
      onSaved?.({
        status: data.status || 'approved',
        xp_awarded: Number(data.xp_awarded || 0),
        is_edit: Boolean(data.is_edit),
      });
      onClose();
    } catch {
      setError(lang === 'ru' ? 'Ошибка сети при сохранении.' : 'Network error while saving.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!activeExisting?.id || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await authFetch(`/api/reviews/${encodeURIComponent(activeExisting.id)}`, {
        method: 'DELETE',
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        setError(data?.error || 'Не удалось удалить оценку.');
        return;
      }
      onSaved?.({ status: 'approved', xp_awarded: 0, is_edit: true, deleted: true });
      onClose();
    } catch {
      setError('Ошибка сети при удалении.');
    } finally {
      setDeleting(false);
    }
  };

  const charProgressPct = Math.min(100, Math.round((textCheck.meaningfulLength / REVIEW_TEXT_MIN_CHARS) * 100));

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md overflow-y-auto overscroll-contain animate-fadeIn"
        onClick={() => {
          if (!submitting && !deleting) onClose();
        }}
        role="dialog"
        aria-modal="true"
        aria-label={lang === 'ru' ? 'Оценка и рецензия' : 'Rating & Review'}
      >
        <div
          className="relative my-auto w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-2xl aod-liquid-glass-modal border border-white/[0.12] overflow-hidden aod-modal-panel"
          onClick={(e) => e.stopPropagation()}
        >
        {/* Top Modal Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-white/[0.08] bg-black/35">
          <div className="flex items-center gap-2.5 min-w-0">
            {selectedTarget && !initialTarget && (
              <button
                type="button"
                onClick={() => setSelectedTarget(null)}
                className="p-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] text-[#b5aea4] hover:text-white transition-colors cursor-pointer shrink-0"
                title={lang === 'ru' ? 'Выбрать другой релиз' : 'Choose another release'}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#c94a5e]">
                {lang === 'ru' ? 'Шкала 90 баллов · deathmarried' : '90-Point Scale · deathmarried'}
              </p>
              <h2 className="font-display text-xl sm:text-2xl text-[#f2eee9] tracking-[0.06em] truncate">
                {selectedTarget
                  ? activeExisting
                    ? lang === 'ru'
                      ? 'Редактировать оценку'
                      : 'Edit Rating'
                    : lang === 'ru'
                      ? 'Оценить релиз'
                      : 'Rate Release'
                  : lang === 'ru'
                    ? 'Выберите релиз или трек'
                    : 'Choose Release or Track'}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting || deleting}
            aria-label={lang === 'ru' ? 'Закрыть' : 'Close'}
            className="p-2 rounded-lg text-[#8c857b] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          {!user ? (
            <div className="py-10 text-center space-y-4">
              <p className="text-sm text-[#c7c0b6]">
                {lang === 'ru'
                  ? 'Войдите в аккаунт, чтобы оценивать релизы deathmarried, писать рецензии и получать XP.'
                  : 'Sign in to rate deathmarried releases, write reviews, and earn XP.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  openAuth('login');
                }}
                className="px-5 py-2.5 rounded-lg bg-[#821c2c] hover:bg-[#9c2437] text-xs font-mono uppercase tracking-wider text-white transition-colors cursor-pointer"
              >
                {lang === 'ru' ? 'Войти в аккаунт' : 'Sign In'}
              </button>
            </div>
          ) : !selectedTarget ? (
            /* STEP 1: Target Picker */
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-black/40 border border-white/[0.08]">
                {(
                  [
                    { id: 'album', label: lang === 'ru' ? 'Альбомы и EP' : 'Albums & EP', count: catalogData.albums.length },
                    { id: 'single', label: lang === 'ru' ? 'Синглы' : 'Singles', count: catalogData.singles.length },
                    { id: 'track', label: lang === 'ru' ? 'Треки' : 'Tracks', count: catalogData.tracks.length },
                  ] as const
                ).map((tab) => {
                  const active = pickerTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setPickerTab(tab.id)}
                      className={`flex-1 min-w-[92px] px-3 py-2 rounded-lg text-xs font-mono transition-all cursor-pointer ${
                        active
                          ? 'bg-[#6d1725]/85 text-white border border-[#b8324a]/60 shadow-[0_0_12px_rgba(130,28,44,0.3)]'
                          : 'text-[#9e968b] hover:text-white hover:bg-white/[0.04] border border-transparent'
                      }`}
                    >
                      {tab.label} <span className="opacity-70 tabular-nums">({tab.count})</span>
                    </button>
                  );
                })}
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-[#736c64] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder={lang === 'ru' ? 'Поиск по названию альбома, сингла или трека...' : 'Search album, single, or track...'}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0e0d12] border border-white/[0.1] focus:border-[#a82b3e]/60 text-sm text-[#f2eee9] placeholder-[#6e675e] focus:outline-none transition-colors"
                />
              </div>

              {catalogLoading ? (
                <div className="py-12 text-center font-mono text-xs text-[#8c857b]">
                  {lang === 'ru' ? 'Загрузка дискографии...' : 'Loading catalog...'}
                </div>
              ) : pickerItems.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#8c857b]">
                  {lang === 'ru' ? 'Ничего не найдено по вашему запросу.' : 'No matching releases found.'}
                </div>
              ) : (
                <div className="space-y-2 max-h-[48dvh] overflow-y-auto pr-1">
                  {pickerItems.map((item) => {
                    const existing = catalogData.my_reviews[`${item.target_type}:${item.target_id}`];
                    return (
                      <button
                        key={`${item.target_type}:${item.target_id}`}
                        type="button"
                        onClick={() =>
                          setSelectedTarget({
                            target_type: item.target_type,
                            target_id: item.target_id,
                            title: item.title,
                            subtitle: item.subtitle,
                            cover_url: item.cover_url,
                            release_year: item.release_year,
                          })
                        }
                        className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-[#121117]/90 hover:bg-[#19151d] border border-white/[0.07] hover:border-[#9e283b]/50 transition-all text-left cursor-pointer group"
                      >
                        <div className="w-11 h-11 rounded-lg overflow-hidden bg-[#1a1820] border border-white/[0.08] shrink-0 flex items-center justify-center">
                          {item.cover_url ? (
                            <ProxiedImage
                              src={item.cover_url}
                              alt={item.title}
                              className="w-full h-full object-cover"
                              fallback={
                                item.target_type === 'track' ? (
                                  <Music className="w-4 h-4 text-[#736c64]" />
                                ) : (
                                  <Disc3 className="w-4 h-4 text-[#736c64]" />
                                )
                              }
                            />
                          ) : item.target_type === 'track' ? (
                            <Music className="w-4 h-4 text-[#736c64]" />
                          ) : (
                            <Disc3 className="w-4 h-4 text-[#736c64]" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium text-[#f2eee9] group-hover:text-white truncate">
                            {item.title}
                          </div>
                          <div className="text-[11px] font-mono text-[#8c857b] truncate">
                            {item.subtitle}
                            {item.release_year ? ` · ${item.release_year}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {existing && (
                            <span className="px-2 py-0.5 rounded-md bg-[#3c1019]/80 border border-[#b8324a]/45 font-mono text-[10px] text-[#f2bcc6] tabular-nums">
                              {lang === 'ru' ? 'Ваша' : 'Yours'}: {existing.total_score}
                            </span>
                          )}
                          {item.avg_score !== null && (
                            <span className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.08] font-mono text-[11px] text-[#ded8ce] tabular-nums">
                              {item.avg_score}/90
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* STEP 2: 5 Sliders + Live 90-Point Gauge + Optional Text Review */
            <form id="review-editor-form" onSubmit={handleSubmit} className="space-y-5">
              {/* Target Banner + Live 90-Point Score Badge */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-3.5 sm:p-4 rounded-xl bg-[#0e0d12]/90 border border-white/[0.08]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-14 h-14 rounded-lg overflow-hidden bg-[#1a1820] border border-white/[0.1] shrink-0 flex items-center justify-center">
                    {selectedTarget.cover_url ? (
                      <ProxiedImage
                        src={selectedTarget.cover_url}
                        alt={selectedTarget.title}
                        className="w-full h-full object-cover"
                        fallback={
                          selectedTarget.target_type === 'track' ? (
                            <Music className="w-6 h-6 text-[#8c857b]" />
                          ) : (
                            <Disc3 className="w-6 h-6 text-[#8c857b]" />
                          )
                        }
                      />
                    ) : selectedTarget.target_type === 'track' ? (
                      <Music className="w-6 h-6 text-[#8c857b]" />
                    ) : (
                      <Disc3 className="w-6 h-6 text-[#8c857b]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#a69f95]">
                      {selectedTarget.subtitle ||
                        (selectedTarget.target_type === 'album'
                          ? 'Альбом / EP'
                          : selectedTarget.target_type === 'single'
                            ? 'Сингл'
                            : 'Трек')}
                      {selectedTarget.release_year ? ` · ${selectedTarget.release_year}` : ''}
                    </span>
                    <h3 className="font-display text-xl text-[#f5f1ea] leading-tight truncate">
                      {selectedTarget.title}
                    </h3>
                    {activeExisting && (
                      <p className="text-[11px] font-mono text-[#9e968b] mt-0.5">
                        {activeExisting.status === 'pending'
                          ? 'Текущий текст на модерации'
                          : activeExisting.status === 'rejected'
                            ? 'Предыдущий текст отклонён — можно исправить'
                            : 'Редактирование вашей оценки (повторный XP не начисляется)'}
                      </p>
                    )}
                  </div>
                </div>

                {/* Live 90-Point Gothic Score */}
                <div
                  className={`flex items-center justify-between sm:flex-col sm:items-end gap-1 px-4 py-2.5 rounded-xl border transition-all duration-200 shrink-0 ${scoreStyle.badgeClass}`}
                >
                  <div className="flex items-baseline gap-1">
                    <span className="font-display text-3xl sm:text-4xl font-semibold tabular-nums leading-none">
                      {liveCalc.totalScore}
                    </span>
                    <span className="font-mono text-xs opacity-65">/ 90</span>
                  </div>
                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] opacity-85">
                    {lang === 'ru' ? scoreStyle.tierRu : scoreStyle.tierEn}
                  </span>
                </div>
              </div>

              {activeExisting?.status === 'rejected' && activeExisting.rejection_reason && (
                <div className="p-3 rounded-xl bg-[#2a0f15]/80 border border-[#b8324a]/45 text-xs text-[#f2bcc6] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#e87085]" />
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-wider text-[#f2a8b5]">
                      Причина отклонения модератором
                    </div>
                    <p className="mt-0.5 leading-relaxed">{activeExisting.rejection_reason}</p>
                  </div>
                </div>
              )}

              {/* 5 Criteria Interactive Sliders */}
              <div className="space-y-3.5">
                {REVIEW_CRITERIA.map((crit) => {
                  const val = scores[crit.key];
                  const fillPct = ((val - 1) / 9) * 100;
                  return (
                    <div
                      key={crit.key}
                      className={`p-3 sm:p-3.5 rounded-xl border transition-colors ${
                        crit.isMultiplier
                          ? 'bg-gradient-to-r from-[#1b0e13]/90 to-[#111016]/90 border-[#821c2c]/35'
                          : 'bg-[#111015]/85 border-white/[0.07]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-medium text-[#f2eee9]">
                              {lang === 'ru' ? crit.label_ru : crit.label_en}
                            </span>
                            {crit.isMultiplier && (
                              <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#4a121d]/80 border border-[#a82b3e]/40 text-[#f2a8b5]">
                                ×{liveCalc.multiplier.toFixed(2)}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-[#8c857b] leading-snug mt-0.5">
                            {lang === 'ru' ? crit.desc_ru : crit.desc_en}
                          </p>
                        </div>
                        <span className="font-mono text-base sm:text-lg font-semibold text-[#f2eee9] tabular-nums shrink-0 min-w-[2.5rem] text-right">
                          {val}
                          <span className="text-[11px] text-[#736c64] font-normal">/10</span>
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min={1}
                          max={10}
                          step={1}
                          value={val}
                          aria-label={lang === 'ru' ? crit.label_ru : crit.label_en}
                          onChange={(e) =>
                            setScores((prev) => ({
                              ...prev,
                              [crit.key]: Number(e.target.value),
                            }))
                          }
                          style={{
                            background: `linear-gradient(to right, #9e283b 0%, #c94a5e ${fillPct}%, rgba(255,255,255,0.12) ${fillPct}%, rgba(255,255,255,0.12) 100%)`,
                          }}
                          className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-[#c94a5e]"
                        />
                      </div>

                      <div className="flex justify-between mt-1.5 px-0.5">
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setScores((prev) => ({ ...prev, [crit.key]: n }))}
                            className={`w-5 h-5 rounded text-[10px] font-mono tabular-nums transition-colors cursor-pointer ${
                              val === n
                                ? 'bg-[#821c2c] text-white font-semibold'
                                : 'text-[#6e675e] hover:text-[#ded8ce] hover:bg-white/[0.05]'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Strictly TWO Modes Switch */}
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('quick');
                      setError(null);
                    }}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      mode === 'quick'
                        ? 'bg-[#2a1016]/85 border-[#b8324a]/60 text-white'
                        : 'bg-[#111015]/80 border-white/[0.08] text-[#9e968b] hover:border-white/[0.18]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-[#f2eee9]">
                        <Zap className="w-3.5 h-3.5 text-[#c94a5e]" />
                        {lang === 'ru' ? 'Быстрая оценка' : 'Quick Rating'}
                      </span>
                      <span className="font-mono text-[10px] text-[#e8909c]">+5 XP</span>
                    </div>
                    <p className="text-[11px] text-[#8c857b] mt-1 leading-snug">
                      {lang === 'ru'
                        ? 'Только 5 критериев без текста. Публикуется сразу без модерации.'
                        : '5 criteria only, no text. Publishes immediately without moderation.'}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMode('text');
                      setError(null);
                    }}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      mode === 'text'
                        ? 'bg-[#2a1016]/85 border-[#b8324a]/60 text-white'
                        : 'bg-[#111015]/80 border-white/[0.08] text-[#9e968b] hover:border-white/[0.18]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-[#f2eee9]">
                        <FileText className="w-3.5 h-3.5 text-[#c94a5e]" />
                        {lang === 'ru' ? 'Оценка с рецензией' : 'Rating + Review'}
                      </span>
                      <span className="font-mono text-[10px] text-[#f0d599]">+35 XP</span>
                    </div>
                    <p className="text-[11px] text-[#8c857b] mt-1 leading-snug">
                      {lang === 'ru'
                        ? `5 критериев + развёрнутый текст (от ${REVIEW_TEXT_MIN_CHARS} симв.). После модерации.`
                        : `5 criteria + written review (${REVIEW_TEXT_MIN_CHARS}+ chars). Moderated before publishing.`}
                    </p>
                  </button>
                </div>

                {mode === 'text' && (
                  <div className="space-y-2.5 p-3.5 rounded-xl bg-[#0e0d12]/90 border border-white/[0.09]">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="text-[#b5aea4]">
                        {lang === 'ru' ? 'Текст рецензии' : 'Review Text'}
                      </span>
                      <span
                        className={`tabular-nums ${
                          textCheck.meaningfulLength >= REVIEW_TEXT_MIN_CHARS && textCheck.valid
                            ? 'text-[#7fd3a8]'
                            : 'text-[#e8909c]'
                        }`}
                      >
                        {textCheck.meaningfulLength} / {REVIEW_TEXT_MIN_CHARS}–{REVIEW_TEXT_MAX_CHARS}
                      </span>
                    </div>

                    <textarea
                      rows={5}
                      maxLength={REVIEW_TEXT_MAX_CHARS}
                      value={reviewText}
                      onChange={(e) => {
                        setReviewText(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder={
                        lang === 'ru'
                          ? 'Разберите звучание, текст, динамику и атмосферу релиза. Что зацепило больше всего, а где не хватило? Минимум 150 осмысленных символов...'
                          : 'Share your thoughts on production, lyrics, pacing, and atmosphere (min 150 meaningful characters)...'
                      }
                      className="w-full rounded-lg bg-[#15141b] border border-white/[0.09] focus:border-[#a82b3e]/60 p-3 text-sm text-[#f2eee9] placeholder-[#686159] leading-relaxed focus:outline-none resize-y min-h-[120px]"
                    />

                    {/* Live progress toward 150 chars */}
                    <div className="space-y-1.5">
                      <div className="h-1 w-full rounded-full bg-white/[0.07] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-200 ${
                            textCheck.meaningfulLength >= REVIEW_TEXT_MIN_CHARS && textCheck.valid
                              ? 'bg-[#64c9a3]'
                              : 'bg-[#b8324a]'
                          }`}
                          style={{ width: `${charProgressPct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#8c857b]">
                        <span className="flex items-center gap-1.5">
                          <Sparkles className="w-3 h-3 text-[#c94a5e] shrink-0" />
                          {lang === 'ru'
                            ? 'Текст отправится на модерацию. Награда +35 XP (или +30 XP, если уже была быстрая оценка) — после одобрения.'
                            : 'Text goes to moderation. Reward (+35 XP, or +30 XP upgrade) is granted after approval.'}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-[#2d1016]/90 border border-[#c94a5e]/50 text-xs text-[#f5c0ca] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#e87085]" />
                  <span>{error}</span>
                </div>
              )}
            </form>
          )}
        </div>

        {/* Sticky Footer Actions */}
        {user && selectedTarget && (
          <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-white/[0.08] bg-black/45 flex flex-wrap items-center justify-between gap-2.5">
            <div>
              {activeExisting && (
                confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={handleDelete}
                      className="px-2.5 py-1.5 rounded-lg bg-[#821c2c] hover:bg-[#9c2437] text-[11px] font-mono text-white cursor-pointer disabled:opacity-50"
                    >
                      {deleting ? 'Удаление...' : 'Подтвердить удаление'}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                      className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[11px] font-mono text-[#c7c0b6] cursor-pointer"
                    >
                      Отмена
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.08] hover:border-[#b8324a]/50 text-[11px] font-mono text-[#9e968b] hover:text-[#f2a8b5] transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{lang === 'ru' ? 'Удалить' : 'Delete'}</span>
                  </button>
                )
              )}
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting || deleting}
                className="px-4 py-2 rounded-lg border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.08] text-xs font-mono text-[#c7c0b6] hover:text-white transition-colors cursor-pointer"
              >
                {lang === 'ru' ? 'Отмена' : 'Cancel'}
              </button>
              <button
                type="submit"
                form="review-editor-form"
                disabled={submitting || deleting || (mode === 'text' && (!reviewText.trim() || !textCheck.valid))}
                className="aod-crimson-sheen inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-gradient-to-r from-[#6d1725] to-[#962235] hover:from-[#821c2c] hover:to-[#b02b40] border border-[#c94a5e]/45 text-xs font-mono uppercase tracking-wider text-white shadow-[0_4px_20px_rgba(130,28,44,0.35)] disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? lang === 'ru'
                      ? 'Сохранение...'
                      : 'Saving...'
                    : mode === 'text'
                      ? lang === 'ru'
                        ? 'Отправить на проверку'
                        : 'Submit for Review'
                      : activeExisting
                        ? lang === 'ru'
                          ? 'Обновить оценку'
                          : 'Update Rating'
                        : lang === 'ru'
                          ? `Оценить · ${liveCalc.totalScore}/90`
                          : `Rate · ${liveCalc.totalScore}/90`}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
    </ModalPortal>
  );
};
