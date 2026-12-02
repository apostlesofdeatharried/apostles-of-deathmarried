/**
 * Shared dark-gothic 90-point score visual styling helpers for Reviews.
 */

export function getScoreVisualStyle(score: number | null | undefined): {
  badgeClass: string;
  textClass: string;
  barClass: string;
  tierRu: string;
  tierEn: string;
} {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return {
      badgeClass: 'bg-white/[0.03] border-white/[0.08] text-[#8c857b]',
      textClass: 'text-[#8c857b]',
      barClass: 'bg-white/25',
      tierRu: 'Нет оценок',
      tierEn: 'No ratings',
    };
  }
  if (score >= 82) {
    return {
      badgeClass:
        'bg-gradient-to-br from-[#3b0c17]/95 via-[#250a11]/95 to-[#14090c]/95 border-[#c94a5e]/60 text-[#f5dce2] shadow-[0_0_20px_rgba(168,43,62,0.28)]',
      textClass: 'text-[#f2a8b5]',
      barClass: 'bg-gradient-to-r from-[#821c2c] via-[#c94a5e] to-[#f0b4c0]',
      tierRu: 'Культовый релиз',
      tierEn: 'Iconic Release',
    };
  }
  if (score >= 70) {
    return {
      badgeClass:
        'bg-gradient-to-br from-[#291016]/90 to-[#140d10]/95 border-[#9e283b]/50 text-[#f0d8dc] shadow-[0_0_14px_rgba(130,28,44,0.2)]',
      textClass: 'text-[#e8909c]',
      barClass: 'bg-gradient-to-r from-[#6d1826] to-[#b8324a]',
      tierRu: 'Сильная работа',
      tierEn: 'Strong Work',
    };
  }
  if (score >= 55) {
    return {
      badgeClass:
        'bg-[#19161b]/95 border-[#d4af68]/35 text-[#ebd7ae]',
      textClass: 'text-[#e3c88e]',
      barClass: 'bg-gradient-to-r from-[#7a6438] to-[#d4af68]',
      tierRu: 'Достойно',
      tierEn: 'Solid',
    };
  }
  if (score >= 40) {
    return {
      badgeClass:
        'bg-[#15141a]/95 border-white/[0.14] text-[#d6d1c8]',
      textClass: 'text-[#cbc5bc]',
      barClass: 'bg-gradient-to-r from-[#57535d] to-[#9b948a]',
      tierRu: 'Неровно',
      tierEn: 'Mixed',
    };
  }
  return {
    badgeClass:
      'bg-[#121116]/95 border-white/[0.09] text-[#9b948a]',
    textClass: 'text-[#9b948a]',
    barClass: 'bg-[#57524c]',
    tierRu: 'Мимо вайба',
    tierEn: 'Off Vibe',
  };
}

export function formatReviewDate(dateStr?: string | null, lang: 'ru' | 'en' = 'ru'): string {
  if (!dateStr) return '';
  const iso = dateStr.includes('T') ? dateStr : dateStr.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}
