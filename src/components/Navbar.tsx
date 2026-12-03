import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext.js';
import { authFetch, useAuth } from '../context/AuthContext.js';
import { ShopModal } from './ShopModal.js';
import { dispatchAchievementUnlocked } from './AchievementToast.js';
import { safeJson } from '../utils/logic.js';
import { formatHandle, renderEquippedBadge, renderEquippedTitle } from '../utils/cosmetics.js';
import { NotificationCenter } from './NotificationCenter.js';
import { ProxiedImage } from './ProxiedMedia.js';
import { Menu, X, Shield, User, LogOut, ChevronDown, ShoppingBag, ScrollText } from 'lucide-react';

interface NavbarProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
}

export const Navbar: React.FC<NavbarProps> = ({ currentTab, onSelectTab }) => {
  const { lang, setLang, t } = useI18n();
  const { user, openAuth, logout, refresh } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [shopOpen, setShopOpen] = useState(false);
  const [rosePulse, setRosePulse] = useState(false);
  const [claimableQuests, setClaimableQuests] = useState<number>(0);
  const roseClicksRef = useRef(0);
  const roseTriggeredRef = useRef(false);
  const roseTimerRef = useRef<number | null>(null);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setClaimableQuests(Math.max(0, Number(user?.claimable_quests_count || 0)));
  }, [user?.claimable_quests_count, user?.id]);

  useEffect(() => {
    const handleQuestsRefresh = (e: Event) => {
      const detail = (e as CustomEvent<{ claimableCount?: number }>).detail;
      if (detail && typeof detail.claimableCount === 'number') {
        setClaimableQuests(Math.max(0, detail.claimableCount));
      } else if (user?.id) {
        authFetch('/api/quests', { cache: 'no-store' })
          .then((res) => (res.ok ? safeJson<any>(res, null) : null))
          .then((data) => {
            if (typeof data?.claimable_count === 'number') {
              setClaimableQuests(Math.max(0, data.claimable_count));
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener('aod-quests-refresh', handleQuestsRefresh as EventListener);
    return () => window.removeEventListener('aod-quests-refresh', handleQuestsRefresh as EventListener);
  }, [user?.id]);

  useEffect(() => {
    return () => {
      if (roseTimerRef.current !== null) window.clearTimeout(roseTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!userDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserDropdownOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [userDropdownOpen]);

  const handleRoseClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    roseClicksRef.current += 1;
    setRosePulse(true);
    if (roseTimerRef.current !== null) window.clearTimeout(roseTimerRef.current);
    roseTimerRef.current = window.setTimeout(() => setRosePulse(false), 240);

    if (roseClicksRef.current >= 5 && !roseTriggeredRef.current && user) {
      roseTriggeredRef.current = true;
      authFetch('/api/achievements/easter-egg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'curious_rose' }),
      })
        .then((res) => (res.ok ? safeJson<any>(res, null) : null))
        .then((data) => {
          if (data?.newly_unlocked_achievements?.length > 0) {
            dispatchAchievementUnlocked(data.newly_unlocked_achievements);
            refresh();
          }
        })
        .catch(() => {
          roseTriggeredRef.current = false;
        });
    }
  };

  const navItems = [
    { id: 'home', label: t('navHome') },
    { id: 'archive', label: t('navArchive') },
    { id: 'reviews', label: t('navReviews') },
    { id: 'games', label: t('navGames') },
    { id: 'community', label: t('navCommunity') },
    { id: 'creations', label: t('navCreations') },
  ];

  const handleTabClick = (id: string) => {
    onSelectTab(id);
    setMobileMenuOpen(false);
    setUserDropdownOpen(false);
  };

  const openProfileQuests = () => {
    setMobileMenuOpen(false);
    setUserDropdownOpen(false);
    window.dispatchEvent(
      new CustomEvent('navigate-notification', {
        detail: { targetType: 'profile', targetId: 'quests', targetLink: '/profile?tab=quests' },
      })
    );
  };

  const isAdminOrMod = user?.role_id === 'admin' || user?.role_id === 'moderator';
  const closeShop = useCallback(() => setShopOpen(false), []);

  return (
    <>
      <ShopModal isOpen={shopOpen} onClose={closeShop} />

      <header className="sticky top-0 z-40 w-full aod-liquid-glass-bar border-b border-white/[0.09] transition-colors">
        <div className="max-w-7xl 2xl:max-w-[1480px] mx-auto px-3 sm:px-5 lg:px-6 h-16 flex items-center justify-between gap-2 sm:gap-3">
          {/* Brand Logo & Desktop Navigation */}
          <div className="flex items-center gap-2.5 sm:gap-3.5 2xl:gap-6 min-w-0 shrink">
            <button
              onClick={() => handleTabClick('home')}
              className="flex items-center gap-2 min-w-0 shrink group text-left focus:outline-none cursor-pointer whitespace-nowrap"
              aria-label="Apostles of deathmarried home"
            >
              <div
                onClick={handleRoseClick}
                className={`relative w-8 h-8 rounded-full overflow-hidden border transition-all duration-200 shrink-0 ${
                  rosePulse
                    ? 'scale-115 border-[#c96075] shadow-[0_0_16px_rgba(201,96,117,0.45)]'
                    : 'border-white/[0.14] group-hover:border-[#9e283b]/70 group-hover:shadow-[0_0_12px_rgba(130,28,44,0.28)]'
                }`}
              >
                <img
                  src="/assets/aistudio/photo_2026-09-21_19-56-44_8c854c0f.jpg"
                  alt="Rose"
                  loading="lazy"
                  className="w-full h-full object-cover scale-105 group-hover:scale-115 transition-transform duration-500"
                />
              </div>
              <span className="font-display text-[11px] sm:text-xs xl:text-[12px] 2xl:text-[13px] tracking-[0.06em] sm:tracking-[0.08em] 2xl:tracking-[0.13em] text-[#f2eee9] group-hover:text-white transition-colors uppercase font-light truncate max-w-[116px] min-[390px]:max-w-[165px] sm:max-w-[210px] xl:max-w-[175px] 2xl:max-w-none">
                Apostles of deathmarried
              </span>
            </button>

            {/* Desktop Navigation */}
            <nav className="hidden xl:flex items-center gap-2.5 2xl:gap-4 shrink-0" aria-label="Main Navigation">
              {navItems.map((item) => {
                const isActive = currentTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => handleTabClick(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`text-[10.5px] 2xl:text-[11px] tracking-[0.07em] 2xl:tracking-[0.11em] uppercase transition-colors relative py-1.5 cursor-pointer font-sans whitespace-nowrap shrink-0 ${
                      isActive ? 'text-[#f2eee9] font-medium' : 'text-[#8e877e] hover:text-[#ded8ce]'
                    }`}
                  >
                    {item.label}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0 inset-x-0 h-[1.5px] bg-gradient-to-r from-transparent via-[#c94a5e] to-transparent shadow-[0_0_8px_rgba(168,43,62,0.55)]"
                      />
                    )}
                  </button>
                );
              })}

              {isAdminOrMod && (
                <button
                  onClick={() => handleTabClick('admin')}
                  aria-current={currentTab === 'admin' ? 'page' : undefined}
                  className={`flex items-center gap-1 text-[10.5px] 2xl:text-[11px] tracking-[0.07em] 2xl:tracking-[0.11em] uppercase transition-colors relative py-1.5 cursor-pointer font-sans whitespace-nowrap shrink-0 ${
                    currentTab === 'admin'
                      ? 'text-[#e8909c] font-medium'
                      : 'text-[#c49298] hover:text-[#f2eee9]'
                  }`}
                  title={t('navAdmin')}
                >
                  <Shield className="w-3.5 h-3.5 text-[#821c2c] shrink-0" />
                  <span>{t('navAdmin')}</span>
                  {currentTab === 'admin' && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 inset-x-0 h-[1.5px] bg-gradient-to-r from-transparent via-[#e8909c] to-transparent"
                    />
                  )}
                </button>
              )}
            </nav>
          </div>

          {/* Right tools: Shop, Language, Notifications & Auth/Profile */}
          <div className="hidden xl:flex items-center gap-2 shrink-0">
            {/* Quick XP Shop button */}
            <button
              onClick={() => setShopOpen(true)}
              className="aod-crimson-sheen flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-[#5a1622]/35 border border-white/[0.1] hover:border-[#9e283b]/55 text-[11px] font-mono text-[#ded8ce] hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title={t('navShop')}
            >
              <ShoppingBag className="w-3.5 h-3.5 text-[#a82b3e] shrink-0" />
              <span className="hidden 2xl:inline">{t('navShop')}</span>
            </button>

            {/* Language Switcher */}
            <div className="flex items-center gap-0.5 font-mono text-[11px] border border-white/[0.08] rounded px-1.5 py-0.5 bg-[#100f13] shrink-0 whitespace-nowrap">
              <button
                onClick={() => setLang('ru')}
                className={`px-1 py-0.5 rounded transition-colors cursor-pointer ${
                  lang === 'ru' ? 'text-[#f2eee9] font-bold' : 'text-[#736c64] hover:text-[#ded8ce]'
                }`}
              >
                RU
              </button>
              <span className="text-[#3b3730]">/</span>
              <button
                onClick={() => setLang('en')}
                className={`px-1 py-0.5 rounded transition-colors cursor-pointer ${
                  lang === 'en' ? 'text-[#f2eee9] font-bold' : 'text-[#736c64] hover:text-[#ded8ce]'
                }`}
              >
                EN
              </button>
            </div>

            {/* Notification Center (logged-in users) */}
            <NotificationCenter />

            {/* User profile dropdown or Auth button */}
            {user ? (
              <div className="relative shrink-0" ref={userMenuRef}>
                <button
                  onClick={() => setUserDropdownOpen(!userDropdownOpen)}
                  className="relative flex items-center gap-1.5 p-1 pl-2 rounded-lg border border-white/[0.09] bg-[#100f13]/95 hover:border-[#9e283b]/55 transition-colors cursor-pointer whitespace-nowrap"
                  aria-label="User profile menu"
                >
                  <div className={`w-6 h-6 rounded-full overflow-hidden bg-black shrink-0 ${user.equipped_frame || 'border border-white/10'}`}>
                    <ProxiedImage
                      src={user.avatar_url}
                      fallbackSrc="/assets/aistudio/photo_2026-09-21_19-56-44_8c854c0f.jpg"
                      alt={user.nickname}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <span className={`text-xs max-w-[92px] 2xl:max-w-[115px] truncate ${user.equipped_name_style || 'text-[#ded8ce]'}`}>
                    {user.display_name || user.nickname}
                  </span>
                  <span className="font-mono text-[9px] text-[#8e877e] px-1 bg-white/[0.04] rounded tabular-nums">
                    L{user.level}
                  </span>
                  {claimableQuests > 0 && (
                    <span
                      title={lang === 'ru' ? `Готовы награды за задания: ${claimableQuests}` : `Claimable quest rewards: ${claimableQuests}`}
                      className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-[#821c2c]/90 border border-[#e5a85c]/65 text-[9px] font-mono font-semibold text-[#f8e6c6] shadow-[0_0_10px_rgba(168,43,62,0.55)] tabular-nums"
                    >
                      {claimableQuests}
                    </span>
                  )}
                  <ChevronDown className="w-3 h-3 text-[#736c64] shrink-0" />
                </button>

                {userDropdownOpen && (
                  <div className="absolute right-0 mt-2 w-60 aod-liquid-glass-modal border border-white/[0.11] rounded-xl py-1 z-50 font-sans aod-modal-panel">
                    <div className="px-3 py-2.5 border-b border-white/[0.06] space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-medium truncate ${user.equipped_name_style || 'text-white'}`}>
                          {user.display_name || user.nickname}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-[#9e968b] truncate">
                        {formatHandle(user.nickname)}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                        {renderEquippedTitle(user.equipped_title, lang, true)}
                        {renderEquippedBadge(user.equipped_badge, lang, true)}
                        <span className="font-mono text-[10px] text-[#8e877e] tabular-nums">
                          {user.xp} XP ·{' '}
                          {user.role_id === 'admin'
                            ? lang === 'ru'
                              ? 'Администратор'
                              : 'Admin'
                            : user.role_id === 'moderator'
                              ? lang === 'ru'
                                ? 'Модератор'
                                : 'Moderator'
                              : lang === 'ru'
                                ? 'Участник'
                                : 'Member'}
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => handleTabClick('profile')}
                      className="w-full text-left px-3 py-2 text-xs text-[#ded8ce] hover:bg-white/[0.04] flex items-center gap-2 cursor-pointer"
                    >
                      <User className="w-3.5 h-3.5 text-[#8e877e]" />
                      {t('navProfile')}
                    </button>
                    <button
                      onClick={openProfileQuests}
                      className="w-full text-left px-3 py-2 text-xs text-[#ded8ce] hover:bg-white/[0.04] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <ScrollText className="w-3.5 h-3.5 text-[#c94a5e]" />
                        {lang === 'ru' ? 'Задания' : 'Quests'}
                      </span>
                      {claimableQuests > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#5a1622]/90 border border-[#e5a85c]/50 font-mono text-[9px] text-[#f8e6c6] tabular-nums">
                          +{claimableQuests}
                        </span>
                      )}
                    </button>
                    <button
                      onClick={() => {
                        setUserDropdownOpen(false);
                        setShopOpen(true);
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-[#ded8ce] hover:bg-white/[0.04] flex items-center gap-2 cursor-pointer"
                    >
                      <ShoppingBag className="w-3.5 h-3.5 text-[#821c2c]" />
                      {t('navShop')}
                    </button>
                    {isAdminOrMod && (
                      <button
                        onClick={() => handleTabClick('admin')}
                        className="w-full text-left px-3 py-2 text-xs text-[#c49298] hover:bg-white/[0.04] flex items-center gap-2 cursor-pointer"
                      >
                        <Shield className="w-3.5 h-3.5" />
                        {t('navAdmin')}
                      </button>
                    )}
                    <button
                      onClick={() => {
                        logout();
                        setUserDropdownOpen(false);
                        if (currentTab === 'admin') {
                          onSelectTab('home');
                        }
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-[#8e877e] hover:text-[#d9777f] hover:bg-white/[0.04] flex items-center gap-2 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      {t('navLogout')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                onClick={() => openAuth('login')}
                className="font-mono text-xs tracking-wider uppercase px-3 py-1.5 border border-white/[0.14] hover:border-[#c94a5e]/60 bg-white/[0.03] hover:bg-[#5a1622]/30 text-[#f2eee9] hover:text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {t('navLogin')}
              </button>
            )}
          </div>

          {/* Mobile & Tablet (< xl) quick actions: direct Profile/Login + Notifications + Shop + Menu */}
          <div className="flex xl:hidden items-center gap-1 sm:gap-1.5 shrink-0">
            <NotificationCenter />

            {user ? (
              <button
                onClick={() => handleTabClick('profile')}
                className="relative flex items-center gap-1.5 p-1 pr-2 min-h-[36px] rounded-lg border border-white/[0.1] bg-[#100f13]/90 hover:border-[#9e283b]/55 text-[#f2eee9] transition-colors cursor-pointer shrink-0"
                aria-label={t('navProfile')}
                title={user.display_name || user.nickname}
              >
                <div className={`w-6 h-6 rounded-full overflow-hidden bg-black shrink-0 ${user.equipped_frame || 'border border-white/15'}`}>
                  <ProxiedImage
                    src={user.avatar_url}
                    fallbackSrc="/assets/aistudio/photo_2026-09-21_19-56-44_8c854c0f.jpg"
                    alt={user.nickname}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                </div>
                <span className="hidden sm:inline text-xs max-w-[90px] truncate">
                  {user.display_name || user.nickname}
                </span>
                <span className="font-mono text-[9px] text-[#9e968b] tabular-nums">L{user.level}</span>
                {claimableQuests > 0 && (
                  <span
                    className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#821c2c] border border-[#e5a85c]/75 text-[9px] font-mono font-semibold text-[#f8e6c6] flex items-center justify-center shadow-[0_0_8px_rgba(168,43,62,0.65)] tabular-nums"
                    aria-label={`${claimableQuests} quests ready`}
                  >
                    {claimableQuests}
                  </span>
                )}
              </button>
            ) : (
              <button
                onClick={() => openAuth('login')}
                className="font-mono text-[10px] sm:text-[11px] tracking-wider uppercase px-2.5 sm:px-3 py-1.5 min-h-[34px] border border-[#9e283b]/55 bg-[#4a121d]/45 hover:bg-[#6d1725]/70 text-[#f5dce2] hover:text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {t('navLogin')}
              </button>
            )}

            <button
              onClick={() => setShopOpen(true)}
              className="p-2 min-w-[36px] min-h-[36px] flex items-center justify-center text-[#ded8ce] hover:text-white cursor-pointer"
              title={t('navShop')}
              aria-label={t('navShop')}
            >
              <ShoppingBag className="w-4 h-4 text-[#a82b3e]" />
            </button>
            <button
              onClick={() => setLang(lang === 'ru' ? 'en' : 'ru')}
              className="font-mono text-[10px] px-1.5 py-1.5 min-h-[34px] border border-white/[0.08] rounded text-[#8e877e] cursor-pointer"
            >
              {lang.toUpperCase()}
            </button>
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-2 min-w-[36px] min-h-[36px] flex items-center justify-center text-[#8e877e] hover:text-white focus:outline-none cursor-pointer"
              aria-label="Toggle mobile menu"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="xl:hidden aod-liquid-glass-modal border-b border-white/[0.1] px-4 pt-3 pb-6 space-y-2.5 animate-fadeIn">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => handleTabClick(item.id)}
                className={`block w-full text-left font-mono text-xs tracking-[0.16em] uppercase py-2 border-b border-white/[0.04] cursor-pointer ${
                  currentTab === item.id ? 'text-white font-semibold' : 'text-[#8e877e]'
                }`}
              >
                {item.label}
              </button>
            ))}

            {isAdminOrMod && (
              <button
                onClick={() => handleTabClick('admin')}
                className="flex items-center gap-2 w-full text-left text-xs tracking-[0.16em] uppercase py-2 border-b border-white/[0.04] text-[#c49298] font-semibold cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5 text-[#821c2c]" />
                <span>{t('navAdmin')}</span>
              </button>
            )}

            <div className="pt-2">
              {user ? (
                <div className="space-y-2">
                  <button
                    onClick={() => handleTabClick('profile')}
                    className="flex items-center gap-2 w-full text-left py-2 text-xs text-[#ded8ce] cursor-pointer"
                  >
                    <User className="w-3.5 h-3.5 text-[#8e877e]" />
                    <span>
                      {user.display_name || user.nickname}{' '}
                      <span className="font-mono text-[10px] text-[#8e877e]">{formatHandle(user.nickname)}</span>
                    </span>
                  </button>
                  <button
                    onClick={openProfileQuests}
                    className="flex items-center justify-between gap-2 w-full text-left py-2 text-xs text-[#ded8ce] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <ScrollText className="w-3.5 h-3.5 text-[#c94a5e]" />
                      {lang === 'ru' ? 'Задания и награды' : 'Quests & Rewards'}
                    </span>
                    {claimableQuests > 0 && (
                      <span className="px-2 py-0.5 rounded bg-[#5a1622]/90 border border-[#e5a85c]/55 font-mono text-[10px] text-[#f8e6c6] tabular-nums">
                        +{claimableQuests}
                      </span>
                    )}
                  </button>
                  <button
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setShopOpen(true);
                    }}
                    className="flex items-center gap-2 w-full text-left py-2 text-xs text-[#ded8ce] cursor-pointer"
                  >
                    <ShoppingBag className="w-3.5 h-3.5 text-[#821c2c]" />
                    {t('navShop')}
                  </button>
                  <button
                    onClick={() => {
                      logout();
                      setMobileMenuOpen(false);
                      if (currentTab === 'admin') {
                        onSelectTab('home');
                      }
                    }}
                    className="flex items-center gap-2 w-full text-left py-2 text-xs text-[#8e877e] cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {t('navLogout')}
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => {
                    openAuth('login');
                    setMobileMenuOpen(false);
                  }}
                  className="w-full text-center py-2.5 font-mono text-xs tracking-wider uppercase border border-[#9e283b]/55 bg-[#4a121d]/40 text-[#f5dce2] rounded-lg cursor-pointer"
                >
                  {t('navLogin')}
                </button>
              )}
            </div>
          </div>
        )}
      </header>
    </>
  );
};

