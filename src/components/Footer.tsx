import React, { useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext.js';
import { usePlayer } from '../context/PlayerContext.js';
import { authFetch, useAuth } from '../context/AuthContext.js';
import { dispatchAchievementUnlocked } from './AchievementToast.js';
import { safeJson } from '../utils/logic.js';
import { GothicSectionDivider } from './GothicOrnament.js';
import { Send, Bot, Mail, ShieldAlert } from 'lucide-react';

export const Footer: React.FC = () => {
  const { t, lang } = useI18n();
  const { isVisible: playerVisible } = usePlayer();
  const { user, refresh } = useAuth();
  const [sealPulse, setSealPulse] = useState(false);
  const sealClicksRef = useRef(0);
  const sealUnlockedRef = useRef(false);

  const handleObsidianSealClick = () => {
    sealClicksRef.current += 1;
    setSealPulse(true);
    window.setTimeout(() => setSealPulse(false), 240);

    if (sealClicksRef.current >= 3 && !sealUnlockedRef.current && user) {
      sealUnlockedRef.current = true;
      authFetch('/api/achievements/easter-egg', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'velvet_cipher' }),
      })
        .then((res) => (res.ok ? safeJson<any>(res, null) : null))
        .then((data) => {
          if (data?.newly_unlocked_achievements?.length > 0) {
            dispatchAchievementUnlocked(data.newly_unlocked_achievements);
            refresh();
          }
        })
        .catch(() => {
          sealUnlockedRef.current = false;
        });
    }
  };

  return (
    <footer
      className={`relative z-10 w-full bg-[#050507]/95 border-t border-white/[0.08] pt-10 sm:pt-12 text-[#827a74] text-xs transition-all ${
        playerVisible
          ? 'pb-[calc(8.5rem+env(safe-area-inset-bottom))] sm:pb-28'
          : 'pb-[calc(3rem+env(safe-area-inset-bottom))] sm:pb-16'
      }`}
    >
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 space-y-8">
        <div className="flex flex-col lg:flex-row items-center justify-between gap-6 pb-2">
          <div className="text-xs tracking-[0.18em] uppercase text-[#a39b8b] font-sans text-center lg:text-left">
            {lang === 'ru' ? 'Связь и ресурсы архива' : 'Archive Contacts & Links'}
          </div>

          {/* Real Project Contacts: Telegram channel, Archive bot, and Email */}
          <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
            <a
              href="https://t.me/apostlesofdeathmarried"
              target="_blank"
              rel="noopener noreferrer"
              className="aod-crimson-sheen inline-flex items-center gap-2 px-3.5 py-2.5 min-h-[40px] border border-white/[0.1] bg-[#0c0b0e] hover:border-[#821c2c]/60 text-[#ded8ce] hover:text-white text-xs uppercase tracking-wider transition-colors rounded cursor-pointer"
              aria-label="Telegram Channel"
            >
              <Send className="w-3.5 h-3.5 text-[#c49298]" />
              <span>{t('channel')}</span>
            </a>
            <a
              href="https://t.me/deathmrd_bot"
              target="_blank"
              rel="noopener noreferrer"
              className="aod-crimson-sheen inline-flex items-center gap-2 px-3.5 py-2.5 min-h-[40px] border border-white/[0.1] bg-[#0c0b0e] hover:border-[#821c2c]/60 text-[#ded8ce] hover:text-white text-xs uppercase tracking-wider transition-colors rounded cursor-pointer"
              aria-label="Telegram Bot"
            >
              <Bot className="w-3.5 h-3.5 text-[#c49298]" />
              <span>{t('bot')}</span>
            </a>
            <a
              href="mailto:deathmarriedthoughts@gmail.com"
              className="aod-crimson-sheen inline-flex items-center gap-2 px-3.5 py-2.5 min-h-[40px] border border-white/[0.1] bg-[#0c0b0e] hover:border-[#821c2c]/60 text-[#ded8ce] hover:text-white text-xs uppercase tracking-wider transition-colors rounded cursor-pointer"
              aria-label="Email"
            >
              <Mail className="w-3.5 h-3.5 text-[#c49298]" />
              <span>{t('emailContact')}</span>
            </a>
          </div>
        </div>

        <GothicSectionDivider variant="silver" />

        {/* Legal & DMCA Notice */}
        <div data-nosnippet="" className="space-y-2 text-center md:text-left max-w-4xl">
          <div className="flex items-center justify-center md:justify-start gap-1.5 text-[11px] text-[#a84450] tracking-wider uppercase">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{lang === 'ru' ? 'Правовая информация и DMCA' : 'Disclaimer & DMCA'}</span>
          </div>
          <p className="text-xs leading-relaxed text-[#827a74]">
            {t('disclaimer')}{' '}
            {lang === 'ru' ? 'Обращения по авторским правам и DMCA:' : 'DMCA notices & copyright requests:'}{' '}
            deathmarriedthoughts@gmail.com.
          </p>
        </div>

        <div className="pt-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-[10px] font-mono text-[#736c64] tracking-wider uppercase text-center sm:text-left">
          <div className="inline-flex items-center gap-2">
            <span>© {new Date().getFullYear()} · {lang === 'ru' ? 'Некоммерческий музыкальный архив' : 'Non-commercial music archive'}</span>
            <button
              type="button"
              onClick={handleObsidianSealClick}
              aria-label="Archive seal"
              className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[9px] transition-all duration-200 cursor-pointer select-none ${
                sealPulse
                  ? 'text-[#e8909c] scale-125 drop-shadow-[0_0_6px_rgba(201,74,94,0.8)]'
                  : 'text-[#524c45] hover:text-[#9e283b]'
              }`}
            >
              ✦
            </button>
          </div>
          <div>{lang === 'ru' ? 'Дискография, творчество и сообщество' : 'Discography, community & creations'}</div>
        </div>
      </div>
    </footer>
  );
};


