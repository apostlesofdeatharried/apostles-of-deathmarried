import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../context/I18nContext.js';
import { renderAchievementIcon } from '../utils/cosmetics.js';
import { EpicAchievementModal, isEpicOrSecretAchievement } from './EpicAchievementModal.js';

export interface UnlockedAchievementToastItem {
  id: string;
  slug: string;
  title_ru: string;
  title_en?: string;
  xp_reward?: number;
  rarity?: string;
  difficulty_tier?: string;
  is_secret?: boolean;
  icon?: string;
}

const EVENT_NAME = 'aod:achievement-unlocked';

export function dispatchAchievementUnlocked(
  items: UnlockedAchievementToastItem[] | null | undefined
): void {
  if (!Array.isArray(items) || items.length === 0 || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: items }));
  window.dispatchEvent(new Event('aod-notifications-refresh'));
}

interface ToastEntry extends UnlockedAchievementToastItem {
  toastId: string;
}

export const AchievementToastContainer: React.FC = () => {
  const { lang } = useI18n();
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const [epicQueue, setEpicQueue] = useState<UnlockedAchievementToastItem[]>([]);
  const timersRef = useRef<Set<number>>(new Set());

  const dismissCurrentEpic = useCallback(() => {
    setEpicQueue((prev) => prev.slice(1));
  }, []);

  useEffect(() => {
    const handleUnlock = (ev: Event) => {
      const custom = ev as CustomEvent<UnlockedAchievementToastItem[]>;
      const list = Array.isArray(custom.detail) ? custom.detail : [];
      if (list.length === 0) return;

      const uniqueItems = list.filter(
        (item, idx, arr) => item?.slug && arr.findIndex((x) => x?.slug === item.slug) === idx
      );
      if (uniqueItems.length === 0) return;

      const epicItems = uniqueItems.filter((item) => isEpicOrSecretAchievement(item));
      const normalItems = uniqueItems.filter((item) => !isEpicOrSecretAchievement(item));

      if (epicItems.length > 0) {
        setEpicQueue((prev) => {
          const queuedSlugs = new Set(prev.map((x) => x.slug));
          const freshEpic = epicItems.filter((x) => !queuedSlugs.has(x.slug));
          return freshEpic.length > 0 ? [...prev, ...freshEpic] : prev;
        });
      }

      if (normalItems.length > 0) {
        const entries: ToastEntry[] = normalItems.map((item, idx) => ({
          ...item,
          toastId: `${item.slug}_${Date.now()}_${idx}`,
        }));

        setToasts((prev) => {
          const activeSlugs = new Set(prev.map((t) => t.slug));
          const filteredNew = entries.filter((e) => !activeSlugs.has(e.slug));
          return [...prev, ...filteredNew].slice(-4);
        });

        entries.forEach((entry, idx) => {
          const timerId = window.setTimeout(() => {
            timersRef.current.delete(timerId);
            setToasts((prev) => prev.filter((t) => t.toastId !== entry.toastId));
          }, 5600 + idx * 700);
          timersRef.current.add(timerId);
        });
      }
    };

    window.addEventListener(EVENT_NAME, handleUnlock);
    return () => {
      window.removeEventListener(EVENT_NAME, handleUnlock);
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current.clear();
    };
  }, []);

  const currentEpic = epicQueue[0] || null;

  return (
    <>
      <EpicAchievementModal
        achievement={currentEpic}
        lang={lang}
        queueRemaining={Math.max(0, epicQueue.length - 1)}
        onDismiss={dismissCurrentEpic}
      />

      {toasts.length > 0 && (
        <div
          className="fixed bottom-28 sm:bottom-24 left-3 right-3 sm:left-auto sm:right-6 z-[200] flex flex-col gap-2.5 sm:max-w-xs w-auto sm:w-80 pointer-events-none"
          aria-live="polite"
        >
          {toasts.map((toast) => {
            const isMedium = toast.difficulty_tier === 'medium' || toast.rarity === 'rare' || toast.rarity === 'epic';
            const accentBorder = isMedium
              ? 'border-[#a82b3e]/55'
              : 'border-[#821c2c]/45';
            const iconBg = isMedium
              ? 'bg-[#261119] text-[#f2a8b5] border-[#a82b3e]/45'
              : 'bg-[#201015] text-[#eb9aa7] border-[#821c2c]/40';

            return (
              <div
                key={toast.toastId}
                className={`pointer-events-auto relative overflow-hidden rounded-lg aod-liquid-glass-modal border ${accentBorder} p-3.5 animate-fadeIn`}
              >
                <div className="flex items-start gap-3">
                  <div className={`w-9 h-9 rounded-md border flex items-center justify-center shrink-0 ${iconBg}`}>
                    {renderAchievementIcon(toast.icon || 'award', 'w-4 h-4')}
                  </div>
                  <div className="min-w-0 flex-1 pr-4">
                    <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#a39b8b]">
                      {lang === 'ru' ? 'Достижение получено' : 'Achievement Unlocked'}
                    </div>
                    <div className="text-sm font-medium text-[#f2eee9] truncate mt-0.5">
                      {lang === 'ru' ? toast.title_ru : toast.title_en || toast.title_ru}
                    </div>
                    {Number(toast.xp_reward || 0) > 0 && (
                      <div className="font-mono text-[11px] text-[#7ed6a3] mt-1 tabular-nums">
                        +{toast.xp_reward} XP
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setToasts((prev) => prev.filter((t) => t.toastId !== toast.toastId))}
                    className="absolute top-2.5 right-2.5 p-1 text-[#736c64] hover:text-[#f2eee9] transition-colors cursor-pointer"
                    aria-label="Close"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
