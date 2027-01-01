import React, { useId } from 'react';
import { getGameChangerInfo } from '../deckBracketAndSalt';

interface GameChangerBadgeProps {
  card: {
    name?: string;
    oracle_text?: string;
    game_changer?: boolean;
  };
  /**
   * 'symbol'  -> Crisp circular diamond-bolt emblem with "GC" (minimal footprint)
   * 'compact' -> Emblem + "Game Changer" pill (cards, search dropdowns, lists)
   * 'full'    -> Detailed pill with emblem, label, and category (zoom modal, banners)
   */
  variant?: 'symbol' | 'compact' | 'full';
  className?: string;
}

/**
 * Custom recognizable MTG Commander Game Changer symbol (golden faceted diamond with lightning crest)
 */
export const GameChangerIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => {
  const gradId = useId();
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M12 1.75L21.25 12L12 22.25L2.75 12L12 1.75Z"
        fill={`url(#${gradId})`}
        stroke="#FDE68A"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M13.3 5.75L7.9 12.65H11.6L10.7 18.25L16.1 11.35H12.4L13.3 5.75Z"
        fill="#0F172A"
        stroke="#FFFBEB"
        strokeWidth="0.65"
        strokeLinejoin="round"
      />
      <defs>
        <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FDE047" />
          <stop offset="0.5" stopColor="#F59E0B" />
          <stop offset="1" stopColor="#EA580C" />
        </linearGradient>
      </defs>
    </svg>
  );
};

export const GameChangerBadge: React.FC<GameChangerBadgeProps> = React.memo(({
  card,
  variant = 'compact',
  className = ''
}) => {
  const info = getGameChangerInfo(card);
  if (!info) return null;

  const bracketRuleNote = info.isPermanentFastMana
    ? 'Permanent Fast Mana GC • Brackets 1–3: 0 allowed • Bracket 4 (High-Power): max 3 Permanent Fast Mana (6 GC total) • Bracket 5 (Unlimited): unlimited.'
    : 'Brackets 1–2: 0 allowed • Bracket 3 (Clash): max 3 • Bracket 4 (High-Power): max 6 • Bracket 5 (Unlimited): unlimited.';

  const tooltip = `Official WotC Commander Game Changer — ${info.gcGroup}${
    info.category ? ` (${info.category})` : ''
  }${info.reason ? `: ${info.reason}` : ''} • ${bracketRuleNote}`;

  if (variant === 'symbol') {
    return (
      <span
        title={tooltip}
        aria-label="Official Game Changer"
        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-gradient-to-r from-amber-500/25 via-yellow-500/20 to-orange-500/25 border border-amber-400/70 text-amber-200 text-[10px] font-black tracking-tight shadow-xs shrink-0 ${className}`}
      >
        <GameChangerIcon className="w-3.5 h-3.5 shrink-0" />
        <span>GC</span>
      </span>
    );
  }

  if (variant === 'full') {
    return (
      <span
        title={tooltip}
        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-gradient-to-r from-amber-500/25 via-yellow-500/20 to-orange-500/25 border border-amber-400/70 text-amber-100 text-xs font-extrabold shadow-sm ${className}`}
      >
        <GameChangerIcon className="w-4 h-4 shrink-0" />
        <span>
          Game Changer • {info.gcGroup}
          {info.category && info.category !== info.gcGroup ? ` (${info.category})` : ''}
        </span>
      </span>
    );
  }

  return (
    <span
      title={tooltip}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-gradient-to-r from-amber-500/25 via-yellow-500/20 to-orange-500/25 border border-amber-400/70 text-amber-100 text-[10px] font-extrabold shadow-xs shrink-0 ${className}`}
    >
      <GameChangerIcon className="w-3.5 h-3.5 shrink-0" />
      <span>{info.isPermanentFastMana ? 'GC • Fast Mana' : 'Game Changer'}</span>
    </span>
  );
});
