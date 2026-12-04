import React from 'react';

interface RarityBadgeProps {
  rarity?: string | null;
  size?: 'xs' | 'sm' | 'field';
  inverted?: boolean;
  className?: string;
}

const RARITY_STYLES: Record<
  string,
  { label: string; short: string; badge: string; dot: string; field: string }
> = {
  common: {
    label: 'Common',
    short: 'C',
    badge: 'bg-slate-800/95 border-slate-600/80 text-slate-200',
    dot: 'bg-slate-300',
    field: 'bg-slate-950 border-slate-600/80 text-slate-200'
  },
  uncommon: {
    label: 'Uncommon',
    short: 'U',
    badge: 'bg-sky-500/15 border-sky-400/55 text-sky-200',
    dot: 'bg-sky-300',
    field: 'bg-sky-950/45 border-sky-400/55 text-sky-200'
  },
  rare: {
    label: 'Rare',
    short: 'R',
    badge: 'bg-amber-500/20 border-amber-400/65 text-amber-200',
    dot: 'bg-amber-400',
    field: 'bg-amber-950/45 border-amber-400/65 text-amber-200'
  },
  mythic: {
    label: 'Mythic',
    short: 'M',
    badge: 'bg-orange-500/25 border-orange-400/80 text-orange-200',
    dot: 'bg-orange-500',
    field: 'bg-orange-950/50 border-orange-400/80 text-orange-200'
  },
  special: {
    label: 'Special',
    short: 'S',
    badge: 'bg-purple-500/20 border-purple-400/65 text-purple-200',
    dot: 'bg-purple-400',
    field: 'bg-purple-950/45 border-purple-400/65 text-purple-200'
  },
  bonus: {
    label: 'Bonus',
    short: 'B',
    badge: 'bg-purple-500/20 border-purple-400/65 text-purple-200',
    dot: 'bg-purple-400',
    field: 'bg-purple-950/45 border-purple-400/65 text-purple-200'
  }
};

export function getRarityMeta(rarity?: string | null) {
  const key = String(rarity || '').trim().toLowerCase();
  if (RARITY_STYLES[key]) return RARITY_STYLES[key];
  if (!key) return null;
  const label = key.charAt(0).toUpperCase() + key.slice(1);
  return {
    label,
    short: label.charAt(0).toUpperCase(),
    badge: 'bg-slate-800/90 border-slate-600 text-slate-200',
    dot: 'bg-slate-400',
    field: 'bg-slate-950 border-slate-700 text-slate-200'
  };
}

export const RarityBadge: React.FC<RarityBadgeProps> = React.memo(
  ({ rarity, size = 'sm', inverted = false, className = '' }) => {
    const meta = getRarityMeta(rarity);
    if (!meta) return null;

    if (size === 'field') {
      return (
        <div
          className={`w-full px-3 py-2.5 rounded-xl border text-xs font-extrabold flex items-center gap-2 transition ${meta.field} ${className}`}
          title={`Card Rarity: ${meta.label}`}
        >
          <span className={`w-2.5 h-2.5 rounded-full shrink-0 shadow-xs ${meta.dot}`} />
          <span className="truncate">{meta.label}</span>
        </div>
      );
    }

    const sizeClasses =
      size === 'xs'
        ? 'px-1.5 py-0.5 text-[10px] gap-1'
        : 'px-2 py-0.5 text-[11px] gap-1.5';

    const colorClasses = inverted
      ? 'bg-slate-950/85 border-slate-800 text-amber-200'
      : meta.badge;

    return (
      <span
        className={`inline-flex items-center rounded-md border font-bold leading-none shrink-0 ${sizeClasses} ${colorClasses} ${className}`}
        title={`Rarity: ${meta.label}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dot}`} />
        <span>{meta.label}</span>
      </span>
    );
  }
);
