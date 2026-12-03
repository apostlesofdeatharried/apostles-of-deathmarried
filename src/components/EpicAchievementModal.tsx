import React, { useEffect, useRef } from 'react';
import { Sparkles, X } from 'lucide-react';
import { renderAchievementIcon } from '../utils/cosmetics.js';
import { GothicCornerOrnaments, GothicSectionDivider } from './GothicOrnament.js';
import type { UnlockedAchievementToastItem } from './AchievementToast.js';
import { ModalPortal } from './ModalPortal.js';

interface EpicAchievementModalProps {
  achievement: UnlockedAchievementToastItem | null;
  lang: 'ru' | 'en';
  queueRemaining: number;
  onDismiss: () => void;
}

interface EmberParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  decay: number;
  color: string;
}

export function isEpicOrSecretAchievement(item: UnlockedAchievementToastItem | null | undefined): boolean {
  if (!item) return false;
  if (Boolean(item.is_secret)) return true;
  const tier = String(item.difficulty_tier || '').toLowerCase();
  const rarity = String(item.rarity || '').toLowerCase();
  return (
    tier === 'secret' ||
    tier === 'hard' ||
    rarity === 'rare' ||
    rarity === 'epic' ||
    rarity === 'legendary' ||
    rarity === 'mythic'
  );
}

export const EpicAchievementModal: React.FC<EpicAchievementModalProps> = ({
  achievement,
  lang,
  queueRemaining,
  onDismiss,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const isSecret = Boolean(achievement?.is_secret) || achievement?.difficulty_tier === 'secret';
  const isLegendary =
    achievement?.rarity === 'legendary' || achievement?.rarity === 'mythic';

  // Auto-close after ~4.3s & bind Escape key cleanly
  useEffect(() => {
    if (!achievement) return;
    const autoTimer = window.setTimeout(() => {
      onDismissRef.current();
    }, 4300);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onDismissRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(autoTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [achievement?.slug]);

  // Lightweight HTML5 Canvas ember/spark burst (strictly capped, disabled for reduced motion)
  useEffect(() => {
    if (!achievement) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        return;
      }
    } catch {}

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let width = 0;
    let height = 0;

    const palette = isSecret
      ? ['#c89bf8', '#9c5de0', '#f2d9ff', '#e04868']
      : isLegendary
        ? ['#f0d599', '#cfa859', '#f2eee9', '#c94a5e']
        : ['#e85d78', '#b82a40', '#f0c784', '#f2eee9'];

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const cx = width / 2;
    const cy = height / 2;
    const particles: EmberParticle[] = Array.from({ length: 40 }, (_, idx) => {
      const angle = (Math.PI * 2 * idx) / 40 + (Math.random() - 0.5) * 0.28;
      const speed = 1.4 + Math.random() * 4.2;
      return {
        x: cx + (Math.random() - 0.5) * 28,
        y: cy + (Math.random() - 0.5) * 24,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.85,
        radius: 1.1 + Math.random() * 2.2,
        alpha: 0.78 + Math.random() * 0.22,
        decay: 0.0085 + Math.random() * 0.008,
        color: palette[idx % palette.length],
      };
    });

    const tick = () => {
      ctx.clearRect(0, 0, width, height);
      let alive = 0;
      for (const p of particles) {
        if (p.alpha <= 0.02) continue;
        alive += 1;
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.985;
        p.vy = p.vy * 0.985 - 0.018;
        p.alpha = Math.max(0, p.alpha - p.decay);

        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (alive > 0) {
        animId = window.requestAnimationFrame(tick);
      }
    };

    animId = window.requestAnimationFrame(tick);
    window.addEventListener('resize', resize);

    return () => {
      window.cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
    };
  }, [achievement?.slug, isSecret, isLegendary]);

  if (!achievement) return null;

  const variant: 'violet' | 'gold' | 'crimson' = isSecret
    ? 'violet'
    : isLegendary
      ? 'gold'
      : 'crimson';

  const auraClass = isSecret
    ? 'bg-[radial-gradient(circle,rgba(156,93,224,0.38)_0%,rgba(105,38,145,0.16)_42%,transparent_72%)]'
    : isLegendary
      ? 'bg-[radial-gradient(circle,rgba(212,175,104,0.36)_0%,rgba(130,28,44,0.18)_45%,transparent_74%)]'
      : 'bg-[radial-gradient(circle,rgba(166,34,58,0.44)_0%,rgba(90,14,28,0.2)_45%,transparent_74%)]';

  const crestClass = isSecret
    ? 'bg-[#1a1126] border-[#9c5de0]/60 text-[#dec9ff] shadow-[0_0_32px_rgba(156,93,224,0.4)]'
    : isLegendary
      ? 'bg-[#211a0e] border-[#cfa859]/65 text-[#f7e1ad] shadow-[0_0_34px_rgba(212,175,104,0.38)]'
      : 'bg-[#210d13] border-[#a82b3e]/65 text-[#f7b6c0] shadow-[0_0_34px_rgba(168,43,62,0.44)]';

  const cardBorderClass = isSecret
    ? 'border-[#9c5de0]/45'
    : isLegendary
      ? 'border-[#cfa859]/45'
      : 'border-[#9e283b]/55';

  const timerBarClass = isSecret
    ? 'bg-gradient-to-r from-[#9c5de0] to-[#d9b8ff]'
    : isLegendary
      ? 'bg-gradient-to-r from-[#96702a] to-[#f0d599]'
      : 'bg-gradient-to-r from-[#821c2c] to-[#e26378]';

  const tierHeading = isSecret
    ? lang === 'ru'
      ? 'Тайное откровение архива'
      : 'Secret Archive Revelation'
    : isLegendary
      ? lang === 'ru'
        ? 'Легендарное достижение'
        : 'Legendary Achievement'
      : lang === 'ru'
        ? 'Редкое испытание пройдено'
        : 'Hard Achievement Unlocked';

  const titleText =
    lang === 'ru' ? achievement.title_ru : achievement.title_en || achievement.title_ru;
  const xpAmount = Number(achievement.xp_reward || 0);

  return (
    <ModalPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={titleText}
        onClick={onDismiss}
        className="fixed inset-0 z-[10050] flex items-center justify-center p-4 bg-[#040406]/84 backdrop-blur-md overflow-y-auto overscroll-contain animate-fadeIn cursor-pointer select-none"
      >
        {/* Pure Canvas Ember Burst */}
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 w-full h-full"
        />

        {/* Crimson / Amethyst / Gold Flash Bloom */}
        <div
          aria-hidden="true"
          className={`pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[min(92vw,560px)] h-[min(92vw,560px)] rounded-full blur-2xl aod-epic-flash ${auraClass}`}
        />

        {/* Dark Liquid-Glass Reliquary Card */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
          className={`relative my-auto w-full max-w-md rounded-xl aod-liquid-glass-modal border ${cardBorderClass} p-6 sm:p-8 text-center space-y-5 aod-modal-panel overflow-hidden cursor-pointer`}
        >
        <GothicCornerOrnaments variant={variant} />

        {/* Close Icon */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
          aria-label={lang === 'ru' ? 'Закрыть' : 'Close'}
          className="absolute top-3.5 right-3.5 z-10 w-8 h-8 rounded-lg flex items-center justify-center text-[#8e877e] hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Metallic Crest & Glint */}
        <div className="relative flex justify-center pt-1">
          <div
            className={`relative w-20 h-20 rounded-xl border flex items-center justify-center overflow-hidden aod-epic-crest ${crestClass}`}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-y-4 w-10 bg-gradient-to-r from-transparent via-white/35 to-transparent aod-epic-glint"
            />
            {renderAchievementIcon(achievement.icon || 'award', 'w-9 h-9 relative z-10')}
          </div>
        </div>

        {/* Tier Header & Title */}
        <div className="space-y-2 relative z-10">
          <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.26em] text-[#b8b1a5] aod-epic-text-1">
            <Sparkles className="w-3 h-3 text-[#c94a5e]" />
            <span>{tierHeading}</span>
          </div>

          <h2 className="font-display text-2xl sm:text-3xl tracking-[0.12em] uppercase text-[#f2eee9] font-light leading-tight aod-epic-text-2">
            {titleText}
          </h2>
        </div>

        <GothicSectionDivider variant={variant} className="my-1 aod-epic-text-2" />

        {/* XP Reward & Claim CTA */}
        <div className="space-y-4 relative z-10 aod-epic-text-3">
          {xpAmount > 0 && (
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-md border border-[#2f5e42]/70 bg-[#102016]/85 font-mono text-sm font-semibold text-[#7ed6a3] tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
              <span>+{xpAmount} XP</span>
            </div>
          )}

          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss();
              }}
              className="aod-crimson-sheen px-7 py-2.5 min-h-[42px] rounded-lg bg-[#5a1622] hover:bg-[#721b2b] border border-[#a82b3e]/80 text-[#f2eee9] font-mono text-xs uppercase tracking-[0.2em] font-semibold transition-colors cursor-pointer"
            >
              {lang === 'ru' ? 'Забрать' : 'Claim'}
            </button>
            <span className="font-mono text-[10px] text-[#736c64] tracking-wider uppercase">
              {queueRemaining > 0
                ? lang === 'ru'
                  ? `Нажмите, чтобы продолжить (ещё ${queueRemaining})`
                  : `Click to continue (${queueRemaining} more)`
                : lang === 'ru'
                  ? 'Нажмите в любом месте, чтобы закрыть'
                  : 'Click anywhere to dismiss'}
            </span>
          </div>
        </div>

        {/* Auto-dismiss progress hairline */}
        <div aria-hidden="true" className="absolute bottom-0 inset-x-0 h-[2px] bg-white/[0.06]">
          <div className={`h-full w-full aod-epic-timer ${timerBarClass}`} />
        </div>
      </div>
    </div>
    </ModalPortal>
  );
};
