import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth, authFetch } from '../context/AuthContext.js';
import { useI18n } from '../context/I18nContext.js';
import { usePlayer } from '../context/PlayerContext.js';
import { ReviewCatalogItem, ReviewItem, ReviewTargetType } from '../types/index.js';
import { REVIEW_CRITERIA, fetchWithTimeout, safeJson } from '../utils/logic.js';
import { formatHandle, renderEquippedBadge, renderEquippedTitle } from '../utils/cosmetics.js';
import { formatReviewDate, getScoreVisualStyle } from '../utils/reviewTheme.js';
import { ProxiedImage } from '../components/ProxiedMedia.js';
import { ReactionBar } from '../components/ReactionBar.js';
import {
  ExistingUserReview,
  ReviewEditorModal,
  ReviewEditorTarget,
} from '../components/ReviewEditorModal.js';
import { GothicCornerOrnaments, GothicSectionDivider } from '../components/GothicOrnament.js';
import {
  Award,
  Disc3,
  Edit3,
  FileText,
  Music,
  Play,
  Plus,
  Sparkles,
  Star,
  TrendingUp,
  Clock,
  Flame,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';

const DEFAULT_AVATAR = '/assets/aistudio/photo_2026-09-21_19-56-44_8c854c0f.jpg';

export const ReviewsView: React.FC = () => {
  const { user, openAuth } = useAuth();
  const { lang } = useI18n();
  const { playTrack, currentTrack, isPlaying } = usePlayer();

  const [catalog, setCatalog] = useState<{
    albums: ReviewCatalogItem[];
    singles: ReviewCatalogItem[];
    tracks: ReviewCatalogItem[];
    my_reviews: Record<string, ExistingUserReview>;
  }>({ albums: [], singles: [], tracks: [], my_reviews: {} });
  const [catalogLoading, setCatalogLoading] = useState(true);

  const [leaderboardTab, setLeaderboardTab] = useState<ReviewTargetType>('album');
  const [feedType, setFeedType] = useState<'all' | ReviewTargetType>('all');
  const [onlyText, setOnlyText] = useState(false);
  const [sortBy, setSortBy] = useState<'popular' | 'newest' | 'top'>('popular');

  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedReviewIds, setExpandedReviewIds] = useState<Record<string, boolean>>({});

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorTarget, setEditorTarget] = useState<ReviewEditorTarget | null>(null);
  const [editorExisting, setEditorExisting] = useState<ExistingUserReview | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 4200);
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const res = await fetchWithTimeout('/api/reviews/catalog', {
        cache: 'no-store',
        credentials: 'include',
        headers: user
          ? { Authorization: `Bearer ${localStorage.getItem('apostles_token') || ''}` }
          : undefined,
      });
      const data = await safeJson<any>(res, {});
      if (res.ok) {
        setCatalog({
          albums: Array.isArray(data.albums) ? data.albums : [],
          singles: Array.isArray(data.singles) ? data.singles : [],
          tracks: Array.isArray(data.tracks) ? data.tracks : [],
          my_reviews: data.my_reviews || {},
        });
      }
    } catch {
      // Non-fatal
    } finally {
      setCatalogLoading(false);
    }
  }, [user]);

  const loadFeed = useCallback(async () => {
    setFeedLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (feedType !== 'all') params.set('target_type', feedType);
      if (onlyText) params.set('only_text', '1');
      params.set('sort', sortBy);
      params.set('limit', '60');

      const res = await authFetch(`/api/reviews?${params.toString()}`, { cache: 'no-store' });
      const data = await safeJson<{ reviews?: ReviewItem[]; error?: string }>(res, { reviews: [] });
      if (res.ok) {
        setReviews(Array.isArray(data.reviews) ? data.reviews : []);
      } else {
        setLoadError(data.error || 'Не удалось загрузить ленту рецензий.');
      }
    } catch {
      setLoadError('Ошибка соединения при загрузке рецензий.');
    } finally {
      setFeedLoading(false);
    }
  }, [feedType, onlyText, sortBy]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    loadFeed();
  }, [loadFeed]);

  // Ranked items for the Top Community Leaderboard block
  const leaderboardItems = useMemo(() => {
    const raw =
      leaderboardTab === 'album'
        ? catalog.albums
        : leaderboardTab === 'single'
          ? catalog.singles
          : catalog.tracks;

    const rated = raw
      .filter((item) => item.avg_score !== null && item.ratings_count > 0)
      .sort((a, b) => {
        if ((b.avg_score || 0) !== (a.avg_score || 0)) return (b.avg_score || 0) - (a.avg_score || 0);
        if (b.ratings_count !== a.ratings_count) return b.ratings_count - a.ratings_count;
        return a.title.localeCompare(b.title);
      });

    if (rated.length > 0) return { items: rated.slice(0, 8), hasRatings: true };
    // Show top discography releases with an invite to be the first to rate
    return { items: raw.slice(0, 6), hasRatings: false };
  }, [catalog, leaderboardTab]);

  const openNewReview = (target?: ReviewEditorTarget | null, existing?: ExistingUserReview | null) => {
    if (!user) {
      openAuth('login');
      return;
    }
    setEditorTarget(target || null);
    setEditorExisting(existing || null);
    setEditorOpen(true);
  };

  const handleOpenTargetRelease = (params: {
    target_type: ReviewTargetType;
    target_id: string;
    album_id?: string | null;
  }) => {
    if (params.target_type === 'single') {
      window.dispatchEvent(
        new CustomEvent('navigate-notification', {
          detail: { targetType: 'single', targetId: params.target_id, targetLink: `/archive?single=${encodeURIComponent(params.target_id)}` },
        })
      );
      return;
    }
    const albId = params.target_type === 'album' ? params.target_id : params.album_id;
    if (albId) {
      window.dispatchEvent(
        new CustomEvent('navigate-notification', {
          detail: { targetType: 'album', targetId: albId, targetLink: `/archive?album=${encodeURIComponent(albId)}` },
        })
      );
    } else {
      window.dispatchEvent(new CustomEvent('navigate-tab', { detail: 'archive' }));
    }
  };

  const handlePlayAudioTarget = (
    e: React.MouseEvent,
    params: {
      id: string;
      title: string;
      audio_url?: string | null;
      has_local_audio?: boolean;
      cover_url?: string | null;
      duration_seconds?: number;
      subtitle?: string | null;
    }
  ) => {
    e.stopPropagation();
    const hasAudio = Boolean(params.has_local_audio || (params.audio_url && params.audio_url.trim().length > 0));
    if (!hasAudio || !params.audio_url) return;
    playTrack(
      {
        id: params.id,
        title: params.title,
        audio_url: params.audio_url,
        has_local_audio: params.has_local_audio,
        duration_seconds: params.duration_seconds || 0,
        cover_url: params.cover_url || undefined,
        album_title: params.subtitle || 'deathmarried',
      },
      []
    );
  };

  const goToProfile = (nickname?: string) => {
    if (!nickname) return;
    window.dispatchEvent(new CustomEvent('navigate-profile', { detail: nickname }));
  };

  const handleReviewSaved = (payload: {
    status: 'approved' | 'pending';
    xp_awarded: number;
    is_edit: boolean;
    deleted?: boolean;
  }) => {
    if (payload.deleted) {
      showToast(lang === 'ru' ? 'Оценка удалена.' : 'Rating removed.');
    } else if (payload.status === 'pending') {
      showToast(
        lang === 'ru'
          ? 'Рецензия отправлена на модерацию. После одобрения текст появится в ленте и начислится XP.'
          : 'Review sent to moderation. Once approved, it will appear in the feed and grant XP.'
      );
    } else if (payload.xp_awarded > 0) {
      showToast(
        lang === 'ru'
          ? `Оценка опубликована! Начислено +${payload.xp_awarded} XP.`
          : `Rating published! Earned +${payload.xp_awarded} XP.`
      );
    } else {
      showToast(lang === 'ru' ? 'Оценка сохранена и опубликована.' : 'Rating saved and published.');
    }
    loadCatalog();
    loadFeed();
  };

  return (
    <div className="max-w-6xl 2xl:max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-8 sm:space-y-10">
      <ReviewEditorModal
        isOpen={editorOpen}
        onClose={() => setEditorOpen(false)}
        initialTarget={editorTarget}
        initialExistingReview={editorExisting}
        catalog={catalog}
        onSaved={handleReviewSaved}
      />

      {/* Toast Feedback */}
      {toastMsg && (
        <div className="fixed bottom-28 sm:bottom-24 right-3 sm:right-6 left-3 sm:left-auto z-[90] max-w-md px-4 py-3 rounded-xl aod-liquid-glass-modal border border-[#c94a5e]/55 text-xs text-[#f5dce2] shadow-2xl aod-modal-panel flex items-center gap-2.5">
          <Sparkles className="w-4 h-4 text-[#e8909c] shrink-0" />
          <span className="leading-snug">{toastMsg}</span>
        </div>
      )}

      {/* Hero Header */}
      <section className="relative rounded-2xl aod-liquid-glass-card border border-white/[0.09] p-5 sm:p-8 overflow-hidden">
        <GothicCornerOrnaments variant="crimson" className="opacity-70" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-end justify-between gap-5">
          <div className="space-y-2.5 max-w-2xl">
            <div className="inline-flex items-center gap-2 font-mono text-[10px] sm:text-[11px] uppercase tracking-[0.24em] text-[#d96a7d]">
              <Award className="w-3.5 h-3.5" />
              <span>{lang === 'ru' ? 'Рейтинг сообщества · Шкала 90 баллов' : 'Community Rating · 90-Point Scale'}</span>
            </div>
            <h1 className="font-display text-3xl sm:text-5xl text-[#f5f1ea] font-light tracking-[0.08em] uppercase leading-tight">
              {lang === 'ru' ? 'Рецензии и оценки' : 'Reviews & Ratings'}
            </h1>
            <p className="text-xs sm:text-sm text-[#a69f95] leading-relaxed">
              {lang === 'ru'
                ? 'Оценивайте альбомы, EP, синглы и отдельные треки deathmarried по 5 критериям. Быстрая оценка публикуется сразу (+5 XP), развёрнутая рецензия — после проверки модераторами (+35 XP).'
                : 'Rate deathmarried albums, EPs, singles, and individual tracks across 5 criteria. Quick ratings publish instantly (+5 XP); full reviews earn +35 XP after moderation.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => openNewReview(null, null)}
              className="aod-crimson-sheen inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-[#6d1725] to-[#962235] hover:from-[#821c2c] hover:to-[#b02b40] border border-[#c94a5e]/50 text-xs font-mono uppercase tracking-[0.14em] text-white shadow-[0_6px_24px_rgba(130,28,44,0.38)] transition-all cursor-pointer w-full sm:w-auto"
            >
              <Plus className="w-4 h-4" />
              <span>{lang === 'ru' ? 'Оценить релиз / трек' : 'Rate Release / Track'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* TOP BLOCK: Community Ratings Leaderboard */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl text-[#f2eee9] tracking-[0.06em] uppercase">
              {lang === 'ru' ? 'Рейтинг релизов сообщества' : 'Community Top Ratings'}
            </h2>
            <p className="text-xs text-[#8c857b] mt-0.5">
              {lang === 'ru'
                ? 'Средний балл слушателей. У альбомов также отображается средняя оценка по отдельным трекам.'
                : 'Average community scores. Albums also display the average rating across their individual tracks.'}
            </p>
          </div>

          {/* Leaderboard Category Switch */}
          <div className="inline-flex items-center p-1 rounded-xl bg-[#100f14] border border-white/[0.08] self-start sm:self-auto">
            {(
              [
                { id: 'album', label: lang === 'ru' ? 'Альбомы / EP' : 'Albums / EP' },
                { id: 'single', label: lang === 'ru' ? 'Синглы' : 'Singles' },
                { id: 'track', label: lang === 'ru' ? 'Треки' : 'Tracks' },
              ] as const
            ).map((tab) => {
              const active = leaderboardTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLeaderboardTab(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-mono uppercase tracking-wider transition-all cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#6d1725]/85 text-white border border-[#b8324a]/55'
                      : 'text-[#8c857b] hover:text-[#ded8ce] border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {catalogLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 animate-pulse">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-36 rounded-xl bg-[#100f14] border border-white/[0.06]" />
            ))}
          </div>
        ) : leaderboardItems.items.length === 0 ? (
          <div className="p-8 rounded-xl bg-[#100f14] border border-white/[0.07] text-center text-xs text-[#8c857b]">
            {lang === 'ru' ? 'В этой категории пока нет релизов.' : 'No releases in this category yet.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {leaderboardItems.items.map((item, idx) => {
              const style = getScoreVisualStyle(item.avg_score);
              const myRev = catalog.my_reviews[`${item.target_type}:${item.target_id}`];
              const playable = Boolean(item.has_local_audio || (item.audio_url && item.audio_url.trim().length > 0));
              const isPlayingThis = Boolean(isPlaying && currentTrack?.id === item.target_id);

              return (
                <div
                  key={`${item.target_type}:${item.target_id}`}
                  onClick={() =>
                    handleOpenTargetRelease({
                      target_type: item.target_type,
                      target_id: item.target_id,
                      album_id: item.album_id,
                    })
                  }
                  className="group relative flex flex-col justify-between p-3.5 rounded-xl aod-gothic-card border border-white/[0.08] hover:border-[#9e283b]/50 transition-all duration-200 cursor-pointer overflow-hidden"
                >
                  <div className="flex items-start gap-3">
                    {/* Cover with Rank Badge */}
                    <div className="relative w-14 h-14 rounded-lg overflow-hidden bg-[#18161e] border border-white/[0.1] shrink-0 flex items-center justify-center">
                      {item.cover_url ? (
                        <ProxiedImage
                          src={item.cover_url}
                          alt={item.title}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : item.target_type === 'track' ? (
                        <Music className="w-5 h-5 text-[#736c64]" />
                      ) : (
                        <Disc3 className="w-5 h-5 text-[#736c64]" />
                      )}
                      {leaderboardItems.hasRatings && (
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/80 border border-white/15 font-mono text-[9px] text-[#f2eee9] tabular-nums">
                          #{idx + 1}
                        </span>
                      )}
                      {playable && (
                        <button
                          type="button"
                          onClick={(e) =>
                            handlePlayAudioTarget(e, {
                              id: item.target_id,
                              title: item.title,
                              audio_url: item.audio_url,
                              has_local_audio: item.has_local_audio,
                              cover_url: item.cover_url,
                              duration_seconds: item.duration_seconds,
                              subtitle: item.subtitle,
                            })
                          }
                          aria-label={lang === 'ru' ? `Слушать ${item.title}` : `Play ${item.title}`}
                          className={`absolute inset-0 flex items-center justify-center bg-black/55 transition-opacity cursor-pointer ${
                            isPlayingThis ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          <Play className="w-5 h-5 text-white fill-white" />
                        </button>
                      )}
                    </div>

                    {/* Title + Score */}
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="font-mono text-[10px] text-[#8c857b] truncate">
                        {item.subtitle}
                        {item.release_year ? ` · ${item.release_year}` : ''}
                      </div>
                      <h3 className="font-display text-lg text-[#f2eee9] group-hover:text-white leading-snug truncate">
                        {item.title}
                      </h3>
                      <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                        {item.avg_score !== null ? (
                          <span
                            className={`inline-flex items-baseline gap-0.5 px-2 py-0.5 rounded-md border font-mono text-xs font-semibold tabular-nums ${style.badgeClass}`}
                          >
                            {item.avg_score}
                            <span className="text-[9px] opacity-65 font-normal">/90</span>
                          </span>
                        ) : (
                          <span className="font-mono text-[10px] text-[#736c64]">
                            {lang === 'ru' ? 'Нет оценок' : 'Unrated'}
                          </span>
                        )}
                        {item.ratings_count > 0 && (
                          <span className="font-mono text-[10px] text-[#8c857b] tabular-nums">
                            {item.ratings_count} {lang === 'ru' ? 'оц.' : 'rat.'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Album tracks average + Rate button */}
                  <div className="mt-3 pt-2.5 border-t border-white/[0.06] flex items-center justify-between gap-2">
                    {item.target_type === 'album' && item.tracks_avg_score !== null && item.tracks_avg_score !== undefined ? (
                      <span className="font-mono text-[10px] text-[#a69f95] tabular-nums truncate">
                        {lang === 'ru' ? 'По трекам' : 'Tracks avg'}:{' '}
                        <strong className="text-[#f2eee9]">{item.tracks_avg_score}/90</strong>
                      </span>
                    ) : (
                      <span className="font-mono text-[10px] text-[#736c64] tabular-nums truncate">
                        {item.text_reviews_count > 0
                          ? `${item.text_reviews_count} ${lang === 'ru' ? 'рец.' : 'rev.'}`
                          : myRev
                            ? `${lang === 'ru' ? 'Ваша' : 'Yours'}: ${myRev.total_score}/90`
                            : lang === 'ru'
                              ? 'Оценить релиз'
                              : 'Rate release'}
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openNewReview(
                          {
                            target_type: item.target_type,
                            target_id: item.target_id,
                            title: item.title,
                            subtitle: item.subtitle,
                            cover_url: item.cover_url,
                            release_year: item.release_year,
                          },
                          myRev || null
                        );
                      }}
                      className="px-2.5 py-1 rounded-md bg-white/[0.05] hover:bg-[#821c2c]/80 border border-white/[0.1] hover:border-[#c94a5e]/55 font-mono text-[10px] uppercase tracking-wider text-[#ded8ce] hover:text-white transition-colors cursor-pointer shrink-0"
                    >
                      {myRev ? (lang === 'ru' ? 'Изменить' : 'Edit') : lang === 'ru' ? 'Оценить' : 'Rate'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <GothicSectionDivider variant="crimson" />

      {/* FEED SECTION: Filters & Review Cards */}
      <section className="space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Type Sub-Filters */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: lang === 'ru' ? 'Все' : 'All' },
                { id: 'album', label: lang === 'ru' ? 'Альбомы и EP' : 'Albums & EP' },
                { id: 'single', label: lang === 'ru' ? 'Синглы' : 'Singles' },
                { id: 'track', label: lang === 'ru' ? 'Треки' : 'Tracks' },
              ] as const
            ).map((f) => {
              const active = feedType === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFeedType(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#6d1725]/85 text-white border border-[#b8324a]/55'
                      : 'bg-[#100f14] text-[#9e968b] hover:text-white border border-white/[0.08]'
                  }`}
                >
                  {f.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setOnlyText((prev) => !prev)}
              aria-pressed={onlyText}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                onlyText
                  ? 'bg-[#2a1016] text-[#f5dce2] border border-[#c94a5e]/55'
                  : 'bg-[#100f14] text-[#9e968b] hover:text-white border border-white/[0.08]'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{lang === 'ru' ? 'Только с текстом' : 'With text only'}</span>
            </button>
          </div>

          {/* Sort Controls */}
          <div className="flex items-center gap-1.5 self-start lg:self-auto">
            {(
              [
                { id: 'popular', label: lang === 'ru' ? 'Популярные' : 'Popular', icon: Flame },
                { id: 'newest', label: lang === 'ru' ? 'Новые' : 'Newest', icon: Clock },
                { id: 'top', label: lang === 'ru' ? 'Высший балл' : 'Highest Score', icon: TrendingUp },
              ] as const
            ).map((s) => {
              const Icon = s.icon;
              const active = sortBy === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSortBy(s.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-mono transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-white/[0.1] text-white border border-white/[0.2]'
                      : 'bg-[#100f14] text-[#8c857b] hover:text-[#ded8ce] border border-white/[0.07]'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Feed Content */}
        {feedLoading ? (
          <div className="space-y-4 animate-pulse">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-44 rounded-2xl bg-[#100f14] border border-white/[0.06]" />
            ))}
          </div>
        ) : loadError ? (
          <div className="p-8 rounded-2xl bg-[#100f14] border border-[#821c2c]/35 text-center space-y-3">
            <p className="text-xs text-[#e8909c]">{loadError}</p>
            <button
              type="button"
              onClick={loadFeed}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/[0.12] text-xs font-mono text-white cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{lang === 'ru' ? 'Повторить' : 'Retry'}</span>
            </button>
          </div>
        ) : reviews.length === 0 ? (
          <div className="p-10 sm:p-14 rounded-2xl aod-gothic-card border border-white/[0.08] text-center space-y-4">
            <Star className="w-8 h-8 text-[#821c2c] mx-auto opacity-80" />
            <div className="space-y-1.5">
              <h3 className="font-display text-2xl text-[#f2eee9]">
                {lang === 'ru' ? 'Пока нет оценок по этому фильтру' : 'No reviews match this filter yet'}
              </h3>
              <p className="text-xs text-[#8c857b] max-w-md mx-auto leading-relaxed">
                {lang === 'ru'
                  ? 'Станьте первым слушателем, кто оценит любимый альбом, сингл или трек deathmarried по 90-балльной шкале.'
                  : 'Be the first listener to rate a deathmarried album, single, or track on the 90-point scale.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openNewReview(null, null)}
              className="aod-crimson-sheen inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#821c2c] hover:bg-[#9c2437] text-xs font-mono uppercase tracking-wider text-white transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{lang === 'ru' ? 'Оставить первую оценку' : 'Write First Review'}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {reviews.map((rev) => {
              const style = getScoreVisualStyle(rev.total_score);
              const isOwn = Boolean(user && user.id === rev.user_id);
              const playable = Boolean(
                rev.target_has_local_audio || (rev.target_audio_url && rev.target_audio_url.trim().length > 0)
              );
              const isLongText = rev.has_text && rev.review_text.length > 480;
              const isExpanded = Boolean(expandedReviewIds[rev.id]);

              return (
                <article
                  key={rev.id}
                  className={`relative rounded-2xl p-4 sm:p-5 border transition-colors ${
                    rev.has_text
                      ? 'aod-liquid-glass-card border-white/[0.1] hover:border-[#9e283b]/45'
                      : 'aod-gothic-card border-white/[0.08] hover:border-white/[0.16]'
                  }`}
                >
                  {/* Top Row: Release/Track Target + Author + Large Score Badge */}
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                    <div className="flex items-start gap-3.5 min-w-0 flex-1">
                      {/* Clickable Cover */}
                      <div
                        onClick={() =>
                          handleOpenTargetRelease({
                            target_type: rev.target_type,
                            target_id: rev.target_id,
                            album_id: rev.target_album_id,
                          })
                        }
                        className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden bg-[#18161e] border border-white/[0.1] shrink-0 cursor-pointer group flex items-center justify-center"
                      >
                        {rev.target_cover_url ? (
                          <ProxiedImage
                            src={rev.target_cover_url}
                            alt={rev.target_title}
                            loading="lazy"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        ) : rev.target_type === 'track' ? (
                          <Music className="w-5 h-5 text-[#736c64]" />
                        ) : (
                          <Disc3 className="w-5 h-5 text-[#736c64]" />
                        )}
                        {playable && (
                          <button
                            type="button"
                            onClick={(e) =>
                              handlePlayAudioTarget(e, {
                                id: rev.target_id,
                                title: rev.target_title,
                                audio_url: rev.target_audio_url,
                                has_local_audio: rev.target_has_local_audio,
                                cover_url: rev.target_cover_url,
                                duration_seconds: rev.target_duration_seconds,
                                subtitle: rev.target_subtitle,
                              })
                            }
                            aria-label={lang === 'ru' ? `Слушать ${rev.target_title}` : `Play ${rev.target_title}`}
                            className="absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <Play className="w-5 h-5 text-white fill-white" />
                          </button>
                        )}
                      </div>

                      {/* Target Title & Author Meta */}
                      <div className="min-w-0 flex-1 space-y-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#c94a5e]">
                              {rev.target_subtitle || rev.target_type}
                            </span>
                            {rev.target_release_year && (
                              <span className="font-mono text-[10px] text-[#736c64] tabular-nums">
                                {rev.target_release_year}
                              </span>
                            )}
                            {rev.has_text && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.09] font-mono text-[9px] uppercase tracking-wider text-[#ded8ce]">
                                <FileText className="w-2.5 h-2.5 text-[#c94a5e]" />
                                {lang === 'ru' ? 'Рецензия' : 'Review'}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenTargetRelease({
                                target_type: rev.target_type,
                                target_id: rev.target_id,
                                album_id: rev.target_album_id,
                              })
                            }
                            className="group/title inline-flex items-center gap-1.5 text-left cursor-pointer max-w-full"
                          >
                            <h3 className="font-display text-xl sm:text-2xl text-[#f5f1ea] group-hover/title:text-white group-hover/title:underline underline-offset-4 decoration-[#9e283b] truncate">
                              {rev.target_title}
                            </h3>
                            <ExternalLink className="w-3.5 h-3.5 text-[#6e675e] group-hover/title:text-[#c94a5e] shrink-0 transition-colors" />
                          </button>
                        </div>

                        {/* Author Row */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <button
                            type="button"
                            onClick={() => goToProfile(rev.author_nickname)}
                            className={`w-6 h-6 rounded-full overflow-hidden bg-black shrink-0 cursor-pointer ${rev.author_frame || 'border border-white/15'}`}
                          >
                            <ProxiedImage
                              src={rev.author_avatar}
                              fallbackSrc={DEFAULT_AVATAR}
                              alt={rev.author_name}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => goToProfile(rev.author_nickname)}
                            className={`text-xs font-medium hover:underline cursor-pointer ${rev.author_name_style || 'text-[#ded8ce]'}`}
                          >
                            {rev.author_name}
                          </button>
                          <span className="font-mono text-[10px] text-[#736c64] hidden sm:inline">
                            {formatHandle(rev.author_nickname)}
                          </span>
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white/[0.04] text-[#9e968b] tabular-nums">
                            L{rev.author_level}
                          </span>
                          {renderEquippedTitle(rev.author_title || undefined, lang, true)}
                          {renderEquippedBadge(rev.author_badge || undefined, lang, true)}
                          <span className="font-mono text-[10px] text-[#6e675e] tabular-nums">
                            · {formatReviewDate(rev.created_at, lang)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Large Gothic 90-Point Score Badge */}
                    <div
                      className={`flex md:flex-col items-center md:items-end justify-between gap-1 px-3.5 py-2 rounded-xl border shrink-0 ${style.badgeClass}`}
                    >
                      <div className="flex items-baseline gap-1">
                        <span className="font-display text-3xl sm:text-4xl font-semibold tabular-nums leading-none">
                          {rev.total_score}
                        </span>
                        <span className="font-mono text-xs opacity-65">/ 90</span>
                      </div>
                      <span className="font-mono text-[9px] uppercase tracking-[0.16em] opacity-80">
                        {lang === 'ru' ? style.tierRu : style.tierEn}
                      </span>
                    </div>
                  </div>

                  {/* Compact 5-Criteria Breakdown */}
                  <div className="mt-4 grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {REVIEW_CRITERIA.map((crit) => {
                      const val = rev[crit.key];
                      return (
                        <div
                          key={crit.key}
                          className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-1.5 ${
                            crit.isMultiplier
                              ? 'bg-[#220f15]/75 border-[#821c2c]/35'
                              : 'bg-black/30 border-white/[0.06]'
                          }`}
                        >
                          <span className="text-[11px] text-[#a69f95] truncate">
                            {lang === 'ru' ? crit.short_ru : crit.short_en}
                          </span>
                          <span className="font-mono text-xs font-semibold text-[#f2eee9] tabular-nums shrink-0">
                            {val}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Written Review Text (if present & approved) */}
                  {rev.has_text && rev.review_text && (
                    <div className="mt-4 pt-3.5 border-t border-white/[0.07] space-y-2">
                      <p
                        className={`text-sm text-[#e0dad0] leading-relaxed whitespace-pre-wrap break-words ${
                          isLongText && !isExpanded ? 'line-clamp-5' : ''
                        }`}
                      >
                        {rev.review_text}
                      </p>
                      {isLongText && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedReviewIds((prev) => ({ ...prev, [rev.id]: !prev[rev.id] }))
                          }
                          className="font-mono text-[11px] uppercase tracking-wider text-[#e28593] hover:text-white transition-colors cursor-pointer"
                        >
                          {isExpanded
                            ? lang === 'ru'
                              ? 'Свернуть'
                              : 'Show less'
                            : lang === 'ru'
                              ? 'Читать полностью'
                              : 'Read full review'}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Footer: Unified 6-Emoji ReactionBar + Edit CTA */}
                  <div className="mt-4 pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
                    <ReactionBar
                      targetType="review"
                      targetId={rev.id}
                      initialSummary={rev.reactions}
                    />

                    {isOwn && (
                      <button
                        type="button"
                        onClick={() =>
                          openNewReview(
                            {
                              target_type: rev.target_type,
                              target_id: rev.target_id,
                              title: rev.target_title,
                              subtitle: rev.target_subtitle,
                              cover_url: rev.target_cover_url,
                              release_year: rev.target_release_year,
                            },
                            {
                              id: rev.id,
                              target_type: rev.target_type,
                              target_id: rev.target_id,
                              c_lyrics: rev.c_lyrics,
                              c_structure: rev.c_structure,
                              c_sound: rev.c_sound,
                              c_charisma: rev.c_charisma,
                              c_vibe: rev.c_vibe,
                              total_score: rev.total_score,
                              review_text: rev.review_text,
                              has_text: rev.has_text,
                              status: rev.status,
                              rejection_reason: rev.rejection_reason,
                            }
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.08] font-mono text-[10px] uppercase tracking-wider text-[#b5aea4] hover:text-white transition-colors cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>{lang === 'ru' ? 'Изменить' : 'Edit'}</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
