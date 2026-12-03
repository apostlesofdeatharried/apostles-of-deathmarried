/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { MotionConfig } from 'motion/react';
import { I18nProvider, useI18n } from './context/I18nContext.js';
import { AuthProvider, useAuth, authFetch } from './context/AuthContext.js';
import { PlayerProvider, usePlayer } from './context/PlayerContext.js';
import { Navbar } from './components/Navbar.js';
import { MusicPlayer } from './components/MusicPlayer.js';
import { Footer } from './components/Footer.js';
import { AuthModal } from './components/AuthModal.js';
import { IntroAnimation } from './components/IntroAnimation.js';
import { AchievementToastContainer, dispatchAchievementUnlocked } from './components/AchievementToast.js';
import { parseRoute, buildPath, safeJson, AppTab, ParsedRoute } from './utils/logic.js';

const HomeView = lazy(() => import('./views/HomeView.js').then((m) => ({ default: m.HomeView })));
const ArchiveView = lazy(() => import('./views/ArchiveView.js').then((m) => ({ default: m.ArchiveView })));
const ReviewsView = lazy(() => import('./views/ReviewsView.js').then((m) => ({ default: m.ReviewsView })));
const GamesView = lazy(() => import('./views/GamesView.js').then((m) => ({ default: m.GamesView })));
const CommunityView = lazy(() => import('./views/CommunityView.js').then((m) => ({ default: m.CommunityView })));
const CreationsView = lazy(() => import('./views/CreationsView.js').then((m) => ({ default: m.CreationsView })));
const ProfileView = lazy(() => import('./views/ProfileView.js').then((m) => ({ default: m.ProfileView })));
const AdminView = lazy(() => import('./views/AdminView.js').then((m) => ({ default: m.AdminView })));

const ViewSkeleton: React.FC = () => (
  <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6 animate-pulse" aria-busy="true">
    <div className="h-8 w-56 max-w-full rounded bg-white/[0.05]" />
    <div className="h-4 w-80 max-w-full rounded bg-white/[0.04]" />
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 pt-4">
      <div className="h-56 rounded-lg border border-white/[0.06] bg-[#100f14]" />
      <div className="h-56 rounded-lg border border-white/[0.06] bg-[#100f14] hidden sm:block" />
      <div className="h-56 rounded-lg border border-white/[0.06] bg-[#100f14] hidden lg:block" />
    </div>
  </div>
);

const TAB_TITLES: Record<AppTab, string> = {
  home: 'apostles of deathmarried',
  archive: 'Дискография — apostles of deathmarried',
  reviews: 'Рецензии — apostles of deathmarried',
  games: 'Игры — apostles of deathmarried',
  community: 'Сообщество — apostles of deathmarried',
  creations: 'Творчество — apostles of deathmarried',
  profile: 'Профиль — apostles of deathmarried',
  admin: 'Админ-панель — apostles of deathmarried',
};

const TAB_DESCRIPTIONS: Record<AppTab, string> = {
  home: 'фан-сообщество для слушателей deathmarried. первый в россии.',
  archive: 'Полная дискография deathmarried: альбомы, мини-альбомы, синглы, тексты песен и аудиоархив.',
  reviews: 'Оценки и рецензии слушателей deathmarried по 90-балльной шкале: рейтинг альбомов, синглов и треков.',
  games: 'Музыкальные испытания и викторины по дискографии deathmarried: угадай трек, тексты и таблица лидеров.',
  community: 'Форум и новости фан-сообщества apostles of deathmarried: обсуждения релизов и саунд-дизайна.',
  creations: 'Галерея творчества слушателей deathmarried: артворки, каверы, видеомонтаж и биты.',
  profile: 'Профиль участника фан-сообщества apostles of deathmarried: достижения, коллекция и история оценок.',
  admin: 'Панель управления архивом apostles of deathmarried.',
};

function MainApp() {
  const { t } = useI18n();
  const { user, loading: authLoading, refresh } = useAuth();
  const { isVisible: playerVisible } = usePlayer();
  const isAdminOrMod = Boolean(user && (user.role_id === 'admin' || user.role_id === 'moderator'));

  // Check secret Moscow midnight visitor achievement (00:00-00:15 MSK) once per hour per session
  useEffect(() => {
    if (!user?.id) return;
    const key = `aod_msk_visit_${user.id}_${new Date().toISOString().slice(0, 13)}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch {}

    authFetch('/api/achievements/check-visit', { method: 'POST' })
      .then((res) => (res.ok ? safeJson<any>(res, null) : null))
      .then((data) => {
        if (data?.newly_unlocked_achievements?.length > 0) {
          dispatchAchievementUnlocked(data.newly_unlocked_achievements);
          refresh();
        }
      })
      .catch(() => {});
  }, [user?.id, refresh]);

  const [route, setRoute] = useState<ParsedRoute>(() => parseRoute(window.location.pathname));
  const [introSeen, setIntroSeen] = useState<boolean>(() => {
    const initial = parseRoute(window.location.pathname);
    if (initial.tab !== 'home' || initial.notFound) return true;
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') return true;
    try {
      if (sessionStorage.getItem('apostles_intro_seen') === '1') return true;
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true;
    } catch {}
    return false;
  });

  const navigate = useCallback((tab: AppTab | string, profileNickname?: string) => {
    const requestedTab = (['home', 'archive', 'reviews', 'games', 'community', 'creations', 'profile', 'admin'].includes(tab)
      ? tab
      : 'home') as AppTab;
    const safeTab = requestedTab === 'admin' && !isAdminOrMod ? 'home' : requestedTab;
    const targetPath = buildPath(safeTab, profileNickname);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ tab: safeTab, profileNickname }, '', targetPath);
    }
    setRoute({ tab: safeTab, profileNickname });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [isAdminOrMod]);

  const isUnauthorizedAdminRoute = route.tab === 'admin' && !authLoading && !isAdminOrMod;
  const showNotFound = Boolean(route.notFound || isUnauthorizedAdminRoute);

  useEffect(() => {
    const activeTab: AppTab = route.tab === 'admin' && !isAdminOrMod ? 'home' : route.tab;
    const nextTitle = showNotFound
      ? `404 — apostles of deathmarried`
      : route.profileNickname
        ? `${route.profileNickname} — apostles of deathmarried`
        : TAB_TITLES[activeTab];
    const nextDescription = showNotFound
      ? TAB_DESCRIPTIONS.home
      : route.profileNickname
        ? `Профиль ${route.profileNickname} в фан-сообществе apostles of deathmarried.`
        : TAB_DESCRIPTIONS[activeTab];

    document.title = nextTitle;

    const canonicalUrl = `https://apostlesofdeathmarried.ru${showNotFound ? '/' : buildPath(route.tab, route.profileNickname)}`;
    const canonicalEl = document.querySelector('link[rel="canonical"]');
    if (canonicalEl) canonicalEl.setAttribute('href', canonicalUrl);
    const metaDescEl = document.querySelector('meta[name="description"]');
    if (metaDescEl) metaDescEl.setAttribute('content', nextDescription);
    const ogUrlEl = document.querySelector('meta[property="og:url"]');
    if (ogUrlEl) ogUrlEl.setAttribute('content', canonicalUrl);
    const ogTitleEl = document.querySelector('meta[property="og:title"]');
    if (ogTitleEl) ogTitleEl.setAttribute('content', nextTitle);
    const ogDescEl = document.querySelector('meta[property="og:description"]');
    if (ogDescEl) ogDescEl.setAttribute('content', nextDescription);
    const twitterTitleEl = document.querySelector('meta[name="twitter:title"]');
    if (twitterTitleEl) twitterTitleEl.setAttribute('content', nextTitle);
    const twitterDescEl = document.querySelector('meta[name="twitter:description"]');
    if (twitterDescEl) twitterDescEl.setAttribute('content', nextDescription);
  }, [route, showNotFound, isAdminOrMod]);

  useEffect(() => {
    const handlePopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    const handleNavTab = (e: CustomEvent<string>) => {
      if (e.detail) navigate(e.detail);
    };
    const handleNavProfile = (e: CustomEvent<string>) => {
      if (e.detail) navigate('profile', e.detail);
    };
    const handleNavNotification = (
      e: CustomEvent<{ targetType?: string; targetId?: string; targetLink?: string }>
    ) => {
      const detail = e.detail;
      if (!detail) return;
      const targetType = detail.targetType;
      const targetId = detail.targetId;
      const rawLink = typeof detail.targetLink === 'string' ? detail.targetLink.trim() : '';

      if (targetType === 'news' && (!rawLink || rawLink === 'none')) {
        return;
      }

      const fallbackTab: AppTab =
        targetType === 'post'
          ? 'community'
          : targetType === 'creation'
            ? 'creations'
            : targetType === 'album' || targetType === 'single'
              ? 'archive'
              : targetType === 'review'
                ? 'reviews'
                : targetType === 'achievement'
                  ? 'profile'
                  : 'home';

      let tab: AppTab = fallbackTab;
      let profileNickname: string | undefined;
      let targetUrl = buildPath(fallbackTab);
      let searchParams = new URLSearchParams();

      if (rawLink.startsWith('/')) {
        try {
          const parsedUrl = new URL(rawLink, window.location.origin);
          const parsedRoute = parseRoute(parsedUrl.pathname);
          if (!parsedRoute.notFound) {
            tab = parsedRoute.tab === 'admin' && !isAdminOrMod ? 'home' : parsedRoute.tab;
            profileNickname = parsedRoute.profileNickname;
            targetUrl = `${buildPath(tab, profileNickname)}${parsedUrl.search}`;
            searchParams = parsedUrl.searchParams;
          }
        } catch {
          targetUrl = buildPath(fallbackTab);
        }
      }

      window.history.pushState({ tab, profileNickname }, '', targetUrl);
      setRoute({ tab, profileNickname });
      window.scrollTo({ top: 0, behavior: 'smooth' });

      const subTab = searchParams.get('tab');
      const openShop = searchParams.get('shop') === '1';
      const postId = searchParams.get('post') || (targetType === 'post' ? targetId : '');
      const creationId = searchParams.get('creation') || (targetType === 'creation' ? targetId : '');
      const albumId = searchParams.get('album') || (targetType === 'album' ? targetId : '');
      const singleId = searchParams.get('single') || (targetType === 'single' ? targetId : '');

      window.setTimeout(() => {
        if (tab === 'games' && subTab) {
          window.dispatchEvent(new CustomEvent('open-games-tab', { detail: subTab }));
        } else if (tab === 'profile' && (subTab || openShop)) {
          window.dispatchEvent(new CustomEvent('open-profile-section', { detail: { tab: subTab, shop: openShop } }));
        }
        if (tab === 'community' && postId) {
          window.dispatchEvent(new CustomEvent('open-community-post', { detail: postId }));
        } else if (tab === 'creations' && creationId) {
          window.dispatchEvent(new CustomEvent('open-creation', { detail: creationId }));
        } else if (tab === 'archive' && (albumId || singleId)) {
          window.dispatchEvent(
            new CustomEvent('open-archive-release', {
              detail: {
                releaseType: singleId ? 'single' : 'album',
                releaseId: singleId || albumId,
              },
            })
          );
        }
      }, 80);
    };
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('navigate-tab', handleNavTab as EventListener);
    window.addEventListener('navigate-profile', handleNavProfile as EventListener);
    window.addEventListener('navigate-notification', handleNavNotification as EventListener);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('navigate-tab', handleNavTab as EventListener);
      window.removeEventListener('navigate-profile', handleNavProfile as EventListener);
      window.removeEventListener('navigate-notification', handleNavNotification as EventListener);
    };
  }, [navigate]);

  const handleIntroComplete = () => {
    setIntroSeen(true);
    try {
      sessionStorage.setItem('apostles_intro_seen', '1');
    } catch {}
  };

  return (
    <div className="min-h-dvh w-full bg-[#060608] text-[#ded9d2] flex flex-col font-sans selection:bg-[#4d161f] selection:text-[#f7f4ee] relative">
      {/* Global Deep Obsidian & Wine-Crimson Atmospheric Layer + Ultra-Light Film Grain */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(ellipse_75%_45%_at_50%_0%,rgba(94,24,35,0.16)_0%,rgba(14,12,18,0.12)_48%,transparent_80%),radial-gradient(ellipse_60%_40%_at_50%_100%,rgba(66,15,24,0.14)_0%,transparent_75%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[1] aod-film-grain opacity-[0.036] mix-blend-screen"
      />

      {/* Short cinematic prologue running on initial home load */}
      {!introSeen && <IntroAnimation onComplete={handleIntroComplete} />}

      {/* Editorial Minimalist Navbar */}
      <Navbar currentTab={showNotFound ? '' : route.tab} onSelectTab={(tab) => navigate(tab)} />

      {/* Active Tab View or 404 */}
      <main className={`relative z-10 w-full flex-1 ${playerVisible ? 'pb-32 sm:pb-28' : 'pb-12 sm:pb-16'}`}>
        {showNotFound ? (
          <div className="max-w-2xl mx-auto px-6 py-28 text-center aod-tab-enter">
            <p className="text-[11px] font-ui uppercase tracking-[0.35em] text-[#8c857b] mb-3">404</p>
            <h1 className="font-display text-3xl sm:text-5xl text-[#f0ede6] tracking-[0.12em] uppercase mb-4">
              {t('notFoundTitle')}
            </h1>
            <p className="text-sm text-[#a69f95] max-w-md mx-auto mb-8 leading-relaxed">
              {t('notFoundSubtitle')}
            </p>
            <button
              type="button"
              onClick={() => navigate('home')}
              className="aod-crimson-sheen px-6 py-3 min-h-[44px] bg-[#f0ede6] hover:bg-white text-[#08080a] text-xs uppercase tracking-[0.22em] font-semibold transition-colors cursor-pointer"
            >
              {t('returnHome')}
            </button>
          </div>
        ) : (
          <div key={route.tab} className="aod-tab-enter">
            <Suspense fallback={<ViewSkeleton />}>
              {route.tab === 'home' && <HomeView onNavigate={(tab) => navigate(tab)} />}
              {route.tab === 'archive' && <ArchiveView />}
              {route.tab === 'reviews' && <ReviewsView />}
              {route.tab === 'games' && <GamesView />}
              {route.tab === 'community' && <CommunityView />}
              {route.tab === 'creations' && <CreationsView />}
              {route.tab === 'profile' && <ProfileView targetNickname={route.profileNickname} />}
              {route.tab === 'admin' && isAdminOrMod && <AdminView />}
            </Suspense>
          </div>
        )}
      </main>

      {/* Bottom Vintage Audio Player (continuous during navigation) */}
      <MusicPlayer />

      {/* Vintage Archival Footer */}
      <Footer />

      {/* Authentication Modal */}
      <AuthModal />

      {/* Global Achievement Unlock Notifications */}
      <AchievementToastContainer />
    </div>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <I18nProvider>
        <AuthProvider>
          <PlayerProvider>
            <MainApp />
          </PlayerProvider>
        </AuthProvider>
      </I18nProvider>
    </MotionConfig>
  );
}

