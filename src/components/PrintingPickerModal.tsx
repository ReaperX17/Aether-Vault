import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { X, Sparkles, Check, Loader2, Search } from 'lucide-react';
import { MtgCard } from '../types';
import { formatUsd } from './PriceBadge';
import { RarityBadge } from './RarityBadge';

interface PrintingPickerModalProps {
  cardName: string;
  currentScryfallId: string;
  onSelectPrinting: (card: MtgCard) => void;
  onClose: () => void;
}

const modalPrintingsCache = new Map<string, MtgCard[]>();

export const PrintingPickerModal: React.FC<PrintingPickerModalProps> = ({
  cardName,
  currentScryfallId,
  onSelectPrinting,
  onClose
}) => {
  const [printings, setPrintings] = useState<MtgCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(60);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const key = cardName.trim().toLowerCase();
    const cached = modalPrintingsCache.get(key);
    if (cached && cached.length > 0) {
      setPrintings(cached);
      setLoading(false);
      return;
    }

    setLoading(true);
    fetch(`/api/scryfall/printings?name=${encodeURIComponent(cardName)}`, {
      signal: controller.signal
    })
      .then(r => r.json())
      .then(res => {
        if (active) {
          const list: MtgCard[] = res.data || [];
          if (list.length > 0) {
            if (modalPrintingsCache.size >= 120) {
              const firstKey = modalPrintingsCache.keys().next().value;
              if (firstKey !== undefined) modalPrintingsCache.delete(firstKey);
            }
            modalPrintingsCache.set(key, list);
          }
          setPrintings(list);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [cardName]);

  useEffect(() => {
    setVisibleLimit(60);
  }, [searchText, cardName]);

  const deferredSearchText = useDeferredValue(searchText);

  const filteredPrintings = useMemo(() => {
    const raw = deferredSearchText.trim().toLowerCase();
    if (!raw) return printings;
    const tokens = raw
      .split(/\s+/)
      .map(t => t.replace(/^#/, '').trim())
      .filter(Boolean);
    if (tokens.length === 0) return printings;

    const scored: Array<{ p: MtgCard; score: number; origIdx: number }> = [];
    for (let i = 0; i < printings.length; i++) {
      const p = printings[i];
      const code = (p.set_code || '').toLowerCase();
      const name = (p.set_name || '').toLowerCase();
      const num = String(p.collector_number || '').toLowerCase();
      const rarity = (p.rarity || '').toLowerCase();
      const haystack = `${code} ${name} ${num} #${num} ${rarity}`;

      let allMatch = true;
      for (const tok of tokens) {
        if (!haystack.includes(tok)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;

      let score = 4;
      const single = tokens.length === 1 ? tokens[0] : '';
      if (single && (code === single || num === single)) {
        score = 0;
      } else if (tokens.length >= 2 && tokens.some(t => code === t) && tokens.some(t => num === t)) {
        score = 0;
      } else if (single && (code.startsWith(single) || name.startsWith(single))) {
        score = 1;
      } else if (tokens.some(t => code === t)) {
        score = 2;
      } else if (name.includes(raw)) {
        score = 3;
      }
      scored.push({ p, score, origIdx: i });
    }

    scored.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.origIdx - b.origIdx));
    return scored.map(x => x.p);
  }, [printings, deferredSearchText]);

  const visiblePrintings = useMemo(
    () => filteredPrintings.slice(0, visibleLimit),
    [filteredPrintings, visibleLimit]
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-slate-700/80 rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div>
            <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-400" />
              Select Printing / Set Edition — {cardName}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Compare TCGplayer Market and Card Kingdom Retail/Buylist prices across all {printings.length > 0 ? printings.length.toLocaleString() : ''} printings
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Instant Set / Printing Search Bar */}
        <div className="px-6 py-3 bg-slate-950/70 border-b border-slate-800 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-amber-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
              placeholder='Filter by set name, 3-letter set code, or collector # (e.g. "FDN", "Alpha", "BLB 266")...'
              className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-400"
            />
            {searchText && (
              <button
                type="button"
                onClick={() => setSearchText('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 text-xs cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>
          {!loading && (
            <div className="text-xs text-slate-400 font-mono shrink-0">
              Showing <strong className="text-amber-300">{visiblePrintings.length}</strong> of{' '}
              <strong className="text-slate-200">{filteredPrintings.length}</strong>
              {searchText.trim() ? ` matching (${printings.length} total)` : ' printings'}
            </div>
          )}
        </div>

        <div className="p-6 overflow-y-auto flex-1">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 text-slate-400 gap-3">
              <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
              <span className="text-sm">Fetching all printings &amp; sets from Scryfall...</span>
            </div>
          ) : visiblePrintings.length === 0 ? (
            <div className="text-center py-12 text-slate-400 text-sm">
              {searchText.trim()
                ? `No printings match "${searchText}" out of ${printings.length} printings.`
                : 'No alternate printings found.'}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                {visiblePrintings.map(p => {
                  const isSelected = p.scryfall_id === currentScryfallId;
                  return (
                    <div
                      key={p.scryfall_id}
                      onClick={() => {
                        onSelectPrinting(p);
                        onClose();
                      }}
                      className={`cursor-pointer rounded-xl border p-3 flex gap-3 transition ${
                        isSelected
                          ? 'bg-amber-500/15 border-amber-400 ring-1 ring-amber-400/50'
                          : 'bg-slate-950/60 border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      {p.image_small ? (
                        <img
                          src={p.image_small}
                          alt={p.name}
                          loading="lazy"
                          className="w-20 h-28 object-cover rounded-lg border border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-20 h-28 rounded-lg bg-slate-800 flex items-center justify-center text-xs text-slate-500 shrink-0">
                          No Image
                        </div>
                      )}
                      <div className="flex flex-col justify-between flex-1 min-w-0">
                        <div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs font-bold uppercase">
                              {p.set_code} #{p.collector_number}
                            </span>
                            {isSelected && (
                              <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-400">
                                <Check className="w-3.5 h-3.5" /> Active
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-slate-200 truncate mt-1" title={p.set_name}>
                            {p.set_name}
                          </div>
                          <div className="mt-1">
                            <RarityBadge rarity={p.rarity} size="xs" />
                          </div>
                        </div>

                        <div className="space-y-1 pt-2 border-t border-slate-800/80 text-[11px] font-mono">
                          <div className="flex justify-between">
                            <span className="text-sky-400 font-sans">TCG Non-Foil / Foil:</span>
                            <span className="text-slate-200">
                              {formatUsd(p.tcg_usd)} / {formatUsd(p.tcg_usd_foil)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-amber-400 font-sans">CK Retail:</span>
                            <span className="text-slate-200">
                              {formatUsd(p.ck_retail_nonfoil)} / {formatUsd(p.ck_retail_foil)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {filteredPrintings.length > visibleLimit && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(prev => prev + 60)}
                    className="px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 font-bold text-xs cursor-pointer"
                  >
                    Load 60 More Printings ({filteredPrintings.length - visibleLimit} remaining)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
