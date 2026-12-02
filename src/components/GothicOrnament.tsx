import React from 'react';

interface CornerOrnamentsProps {
  variant?: 'silver' | 'crimson' | 'gold' | 'violet';
  className?: string;
}

const CORNER_COLOR_MAP: Record<NonNullable<CornerOrnamentsProps['variant']>, string> = {
  silver: 'text-[#8c857b]/45',
  crimson: 'text-[#9e283b]/65',
  gold: 'text-[#cfa859]/60',
  violet: 'text-[#9c5de0]/60',
};

/**
 * Delicate metallic gothic filigree corner ticks (pointer-events-none, pure hairline SVG).
 */
export const GothicCornerOrnaments: React.FC<CornerOrnamentsProps> = ({
  variant = 'silver',
  className = '',
}) => {
  const colorClass = CORNER_COLOR_MAP[variant];

  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`absolute top-2 left-2 w-4 h-4 ${colorClass}`}
      >
        <path d="M1 14V2.5C1 1.67 1.67 1 2.5 1H14" stroke="currentColor" strokeWidth="1.2" />
        <path d="M5 9V5H9" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.6" />
        <rect x="4" y="4" width="2" height="2" transform="rotate(45 5 5)" fill="currentColor" fillOpacity="0.7" />
      </svg>

      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`absolute top-2 right-2 w-4 h-4 ${colorClass}`}
      >
        <path d="M23 14V2.5C23 1.67 22.33 1 21.5 1H10" stroke="currentColor" strokeWidth="1.2" />
        <path d="M19 9V5H15" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.6" />
        <rect x="18" y="4" width="2" height="2" transform="rotate(45 19 5)" fill="currentColor" fillOpacity="0.7" />
      </svg>

      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`absolute bottom-2 left-2 w-4 h-4 ${colorClass}`}
      >
        <path d="M1 10V21.5C1 22.33 1.67 23 2.5 23H14" stroke="currentColor" strokeWidth="1.2" />
        <path d="M5 15V19H9" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.6" />
        <rect x="4" y="18" width="2" height="2" transform="rotate(45 5 19)" fill="currentColor" fillOpacity="0.7" />
      </svg>

      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`absolute bottom-2 right-2 w-4 h-4 ${colorClass}`}
      >
        <path d="M23 10V21.5C23 22.33 22.33 23 21.5 23H10" stroke="currentColor" strokeWidth="1.2" />
        <path d="M19 15V19H15" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.6" />
        <rect x="18" y="18" width="2" height="2" transform="rotate(45 19 19)" fill="currentColor" fillOpacity="0.7" />
      </svg>
    </div>
  );
};

interface DividerProps {
  variant?: 'crimson' | 'silver' | 'gold' | 'violet';
  className?: string;
}

/**
 * Refined gothic hairline divider with centered diamond-cross ornament.
 */
export const GothicSectionDivider: React.FC<DividerProps> = ({
  variant = 'crimson',
  className = '',
}) => {
  const lineGradient =
    variant === 'gold'
      ? 'via-[#cfa859]/45'
      : variant === 'violet'
        ? 'via-[#9c5de0]/45'
        : variant === 'silver'
          ? 'via-[#b8b1a5]/35'
          : 'via-[#821c2c]/60';
  const diamondColor =
    variant === 'gold'
      ? 'text-[#d9b468]/80'
      : variant === 'violet'
        ? 'text-[#b98bf2]/80'
        : variant === 'silver'
          ? 'text-[#b8b1a5]/70'
          : 'text-[#a82b3e]/85';

  return (
    <div aria-hidden="true" className={`flex items-center justify-center gap-3 w-full ${className}`}>
      <div className={`h-px flex-1 bg-gradient-to-r from-transparent ${lineGradient} to-transparent`} />
      <svg viewBox="0 0 28 16" fill="none" className={`w-6 h-3.5 shrink-0 ${diamondColor}`}>
        <path d="M14 1L18.5 8L14 15L9.5 8L14 1Z" stroke="currentColor" strokeWidth="1" />
        <path d="M14 4.5V11.5M10.5 8H17.5" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.8" />
        <circle cx="3" cy="8" r="1" fill="currentColor" fillOpacity="0.55" />
        <circle cx="25" cy="8" r="1" fill="currentColor" fillOpacity="0.55" />
      </svg>
      <div className={`h-px flex-1 bg-gradient-to-r from-transparent ${lineGradient} to-transparent`} />
    </div>
  );
};
