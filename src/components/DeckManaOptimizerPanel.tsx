import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Dices,
  Flame,
  Info,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp
} from 'lucide-react';
import { DeckAnalysis, DeckCardItem, ValidationIssue } from '../types';
import { DeckManaOptimizationReport, ManaCurveBucketDetail, DeckRolePillar } from '../deckManaAnalysis';
import { ManaCost, ManaSymbol } from './ManaCost';
import { GameChangerBadge } from './GameChangerBadge';

interface DeckReadinessAndMiniCurveStripProps {
  deckFormat: string;
  analysis: DeckAnalysis;
  manaReport: DeckManaOptimizationReport;
  cards: DeckCardItem[];
  onOpenFullOptimizer: () => void;
  onSelectCardZoom?: (card: DeckCardItem) => void;
}

export const DeckReadinessAndMiniCurveStrip: React.FC<DeckReadinessAndMiniCurveStripProps> = ({
  deckFormat,
  analysis,
  manaReport,
  cards,
  onOpenFullOptimizer,
  onSelectCardZoom
}) => {
  const [showAlarmDetails, setShowAlarmDetails] = useState(true);

  const errorIssues = useMemo(
    () => (analysis.issues || []).filter(i => i.type === 'error'),
    [analysis.issues]
  );
  const softWarnings = useMemo(
    () => [
      ...(analysis.issues || []).filter(i => i.type === 'warning'),
      ...(analysis.warnings || [])
    ],
    [analysis.issues, analysis.warnings]
  );

  const illegalIssues = useMemo(
    () =>
      errorIssues.filter(
        i =>
          i.category === 'Banned Card' ||
          i.category === 'Format Legality' ||
          i.category === 'Color Identity' ||
          i.category === 'Restricted Limit'
      ),
    [errorIssues]
  );

  const countIssues = useMemo(
    () =>
      errorIssues.filter(
        i =>
          i.category === 'Not Enough Cards' ||
          i.category === 'Too Many Cards' ||
          i.category === 'Too Many Sideboard Cards' ||
          i.category === 'Commander Required' ||
          i.category === 'Too Many Commanders'
      ),
    [errorIssues]
  );

  const copyIssues = useMemo(
    () => errorIssues.filter(i => i.category === 'Singleton Rule' || i.category === '4-Copy Limit'),
    [errorIssues]
  );

  const maxBucketTotal = Math.max(1, ...manaReport.buckets.map(b => b.total));
  const topDownfall = manaReport.diagnostics.find(
    d => d.severity === 'critical' || d.severity === 'warning'
  );

  const gradeBadgeStyle =
    manaReport.gradeColor === 'emerald'
      ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300'
      : manaReport.gradeColor === 'sky'
        ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
        : manaReport.gradeColor === 'amber'
          ? 'bg-amber-500/20 border-amber-400/60 text-amber-300'
          : manaReport.gradeColor === 'orange'
            ? 'bg-orange-500/20 border-orange-400/60 text-orange-300'
            : 'bg-rose-500/20 border-rose-400/60 text-rose-300';

  function findCardForIssue(issue: ValidationIssue): DeckCardItem | undefined {
    if (issue.scryfall_id) {
      const byId = cards.find(c => c.scryfall_id === issue.scryfall_id);
      if (byId) return byId;
    }
    if (issue.cardName) {
      const lower = issue.cardName.toLowerCase();
      return cards.find(c => c.name.toLowerCase() === lower);
    }
    return undefined;
  }

  return (
    <div className="space-y-3">
      {/* 1. FORMAT LEGALITY ALARM OR GOOD-TO-GO BANNER */}
      {analysis.isValid ? (
        <div className="rounded-2xl bg-emerald-950/35 border border-emerald-500/45 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-black text-emerald-200 tracking-tight">
                  Deck Is Good to Go!
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-[10px] font-extrabold uppercase text-emerald-200">
                  ✓ {deckFormat.toUpperCase()} Legal
                </span>
              </div>
              <p className="text-xs text-emerald-100/80 mt-0.5">
                All format checks passed — {analysis.counts.activeTotal}/{analysis.counts.targetTotal} cards, 0 illegal/banned cards, valid copy limits
                {deckFormat === 'commander' ? ', and valid Commander color identity' : ''}.
              </p>
            </div>
          </div>

          {softWarnings.length > 0 && (
            <div className="text-[11px] text-amber-200 bg-amber-950/50 border border-amber-500/40 px-2.5 py-1 rounded-lg font-semibold">
              ℹ️ {softWarnings[0].message}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-2xl bg-gradient-to-r from-rose-950/75 via-rose-950/50 to-amber-950/40 border-2 border-rose-500/70 p-4 space-y-3 shadow-lg shadow-rose-950/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative p-2 rounded-xl bg-rose-500/25 border border-rose-400/60 text-rose-200 shrink-0">
                <ShieldAlert className="w-5 h-5" />
                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-rose-400 animate-ping" />
                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-rose-500" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-black text-rose-100 uppercase tracking-wide">
                    Deck Warning Alarm — Not Ready for {deckFormat.toUpperCase()}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black font-mono">
                    {errorIssues.length} {errorIssues.length === 1 ? 'ALARM' : 'ALARMS'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                  {illegalIssues.length > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-rose-500/25 border border-rose-400/50 text-rose-100 font-bold">
                      🚫 {illegalIssues.length} Illegal / Off-Color Card{illegalIssues.length > 1 ? 's' : ''}
                    </span>
                  )}
                  {countIssues.length > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-500/25 border border-amber-400/50 text-amber-100 font-bold">
                      📏 {analysis.counts.activeTotal}/{analysis.counts.targetTotal} Cards ({analysis.cardCountStatus === 'over' ? 'Too Many' : 'Not Enough'})
                    </span>
                  )}
                  {copyIssues.length > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-orange-500/25 border border-orange-400/50 text-orange-100 font-bold">
                      👯 {copyIssues.length} Copy Limit Violation{copyIssues.length > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowAlarmDetails(v => !v)}
              className="px-3 py-1.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-rose-500/40 text-xs font-bold text-rose-100 flex items-center gap-1 cursor-pointer"
            >
              {showAlarmDetails ? (
                <>
                  Hide Alarms <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Show {errorIssues.length} Alarm{errorIssues.length > 1 ? 's' : ''} <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>

          {showAlarmDetails && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1 border-t border-rose-500/30">
              {errorIssues.map((iss, idx) => {
                const matchedCard = findCardForIssue(iss);
                return (
                  <div
                    key={`${iss.category}-${iss.cardName || idx}-${idx}`}
                    onClick={() => matchedCard && onSelectCardZoom && onSelectCardZoom(matchedCard)}
                    className={`p-2.5 rounded-xl bg-slate-950/85 border border-rose-500/40 flex items-start gap-2 text-xs ${
                      matchedCard && onSelectCardZoom ? 'cursor-pointer hover:border-rose-400' : ''
                    }`}
                  >
                    <AlertOctagon className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="font-extrabold text-rose-200 flex items-center gap-1.5 flex-wrap">
                        <span>{iss.category}</span>
                        {iss.cardName && (
                          <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-100 text-[10px]">
                            {iss.cardName}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-300 text-[11px] mt-0.5 leading-snug">{iss.message}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. COMPACT LIVE MANA CURVE & OPTIMIZATION SNAPSHOT STRIP */}
      {manaReport.activeCardCount > 0 && (
        <div className="rounded-2xl bg-slate-900/95 border border-slate-800 p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
          {/* Left: Mini Bar Chart (5 cols) */}
          <div className="lg:col-span-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-200 flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-amber-400" />
                Live Mana Curve
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                Avg MV: <strong className="text-amber-300">{manaReport.avgMvNoLands}</strong> • Peak:{' '}
                <strong className="text-slate-200">{manaReport.peakBucket} MV</strong>
              </span>
            </div>

            <div className="grid grid-cols-8 gap-1.5 items-end h-20 px-2 pt-3 pb-1 rounded-xl bg-slate-950 border border-slate-800/90">
              {manaReport.buckets.map(b => {
                const pct = Math.round((b.total / maxBucketTotal) * 100);
                return (
                  <button
                    key={b.bucket}
                    type="button"
                    onClick={onOpenFullOptimizer}
                    title={`${b.label}: ${b.total} spells (${b.pctOfSpells}% of non-land spells) — Click to open full Mana Optimizer`}
                    className="flex flex-col items-center justify-end h-full gap-0.5 group cursor-pointer"
                  >
                    <span className="text-[9px] font-mono font-bold text-amber-300 leading-none">
                      {b.total > 0 ? b.total : ''}
                    </span>
                    <div className="w-full h-11 bg-slate-800/50 rounded-t flex items-end overflow-hidden">
                      <div
                        className="w-full bg-gradient-to-t from-amber-600 to-amber-400 group-hover:from-amber-500 group-hover:to-yellow-300 rounded-t transition-all"
                        style={{ height: `${b.total > 0 ? Math.max(14, pct) : 0}%` }}
                      />
                    </div>
                    <span className="text-[9px] font-mono text-slate-400 leading-none">{b.bucket}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Center: Key Mana Metrics & Top Downfall (5 cols) */}
          <div className="lg:col-span-5 space-y-2">
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="p-2 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] text-slate-400 uppercase font-bold">Mana Grade</div>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span className={`px-1.5 py-0.2 rounded-md border font-black font-mono text-sm ${gradeBadgeStyle}`}>
                    {manaReport.grade}
                  </span>
                  <span className="text-[11px] font-mono text-slate-300">{manaReport.score}/100</span>
                </div>
              </div>

              <div className="p-2 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] text-slate-400 uppercase font-bold">Lands</div>
                <div className="font-mono font-bold text-sm text-slate-100 mt-0.5">
                  {manaReport.landCount}
                  <span className="text-[10px] font-sans font-normal text-slate-400">
                    {' '}
                    / {manaReport.recommendedLandsIdeal} rec
                  </span>
                </div>
              </div>

              <div className="p-2 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] text-slate-400 uppercase font-bold">Keepable 7</div>
                <div className="font-mono font-bold text-sm text-emerald-300 mt-0.5">
                  {manaReport.openingHandKeepablePct}%
                  <span className="text-[10px] font-sans font-normal text-slate-400"> (2–4 L)</span>
                </div>
              </div>
            </div>

            {topDownfall ? (
              <div
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] flex items-center gap-2 ${
                  topDownfall.severity === 'critical'
                    ? 'bg-rose-950/45 border-rose-500/45 text-rose-200'
                    : 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate font-semibold">{topDownfall.title}</span>
              </div>
            ) : (
              <div className="px-2.5 py-1.5 rounded-xl bg-emerald-950/35 border border-emerald-500/35 text-[11px] text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                <span className="truncate font-semibold">{manaReport.curveArchetype} — {manaReport.gradeLabel}</span>
              </div>
            )}
          </div>

          {/* Right: Open Full Optimizer CTA (2 cols) */}
          <div className="lg:col-span-2 flex lg:flex-col gap-2">
            <button
              type="button"
              onClick={onOpenFullOptimizer}
              className="flex-1 w-full px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shadow-md transition cursor-pointer"
            >
              <TrendingUp className="w-4 h-4" />
              <span>Optimize Deck</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface DeckManaOptimizerPanelProps {
  deckName: string;
  deckFormat: string;
  analysis: DeckAnalysis;
  manaReport: DeckManaOptimizationReport;
  cards: DeckCardItem[];
  onSelectCardZoom?: (card: DeckCardItem) => void;
}

export const DeckManaOptimizerPanel: React.FC<DeckManaOptimizerPanelProps> = ({
  deckName,
  deckFormat,
  analysis,
  manaReport,
  cards,
  onSelectCardZoom
}) => {
  const [selectedBucketKey, setSelectedBucketKey] = useState<ManaCurveBucketDetail['bucket'] | null>(null);
  const [selectedPillarKey, setSelectedPillarKey] = useState<DeckRolePillar['key'] | null>(null);
  const [sampleHand, setSampleHand] = useState<{
    hand: DeckCardItem[];
    library: DeckCardItem[];
    mulligans: number;
    turn: number;
  } | null>(null);

  const maxBucketVal = Math.max(
    1,
    ...manaReport.buckets.map(b => Math.max(b.total, b.idealCount))
  );

  const selectedBucket = useMemo(
    () => manaReport.buckets.find(b => b.bucket === selectedBucketKey) || null,
    [manaReport.buckets, selectedBucketKey]
  );

  const selectedPillar = useMemo(
    () => manaReport.pillars.find(p => p.key === selectedPillarKey) || null,
    [manaReport.pillars, selectedPillarKey]
  );

  const errorIssues = useMemo(
    () => (analysis.issues || []).filter(i => i.type === 'error'),
    [analysis.issues]
  );
  const softWarnings = useMemo(
    () => [
      ...(analysis.issues || []).filter(i => i.type === 'warning'),
      ...(analysis.warnings || [])
    ],
    [analysis.issues, analysis.warnings]
  );

  function buildShuffledLibrary(): DeckCardItem[] {
    const pool: DeckCardItem[] = [];
    for (const c of cards) {
      if (c.board !== 'mainboard') continue;
      const q = Math.max(1, Number(c.quantity || 1));
      for (let i = 0; i < q; i++) pool.push(c);
    }
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool;
  }

  function dealSampleHand(isMulligan = false) {
    const deckPool = buildShuffledLibrary();
    if (deckPool.length === 0) return;
    const hand = deckPool.slice(0, 7);
    const remaining = deckPool.slice(7);
    setSampleHand(prev => ({
      hand,
      library: remaining,
      mulligans: isMulligan && prev ? prev.mulligans + 1 : 0,
      turn: 0
    }));
  }

  function drawNextTurnCard() {
    setSampleHand(prev => {
      if (!prev || prev.library.length === 0) return prev;
      return {
        ...prev,
        hand: [...prev.hand, prev.library[0]],
        library: prev.library.slice(1),
        turn: prev.turn + 1
      };
    });
  }

  const sampleHandStats = useMemo(() => {
    if (!sampleHand) return null;
    const lands = sampleHand.hand.filter(c => {
      const tl = (c.type_line || '').toLowerCase();
      return (tl.includes('//') ? tl.split('//')[0] : tl).includes('land');
    }).length;
    const earlySpells = sampleHand.hand.filter(c => {
      const tl = (c.type_line || '').toLowerCase();
      const isLand = (tl.includes('//') ? tl.split('//')[0] : tl).includes('land');
      return !isLand && Number(c.cmc || 0) <= 2;
    }).length;
    let verdict = 'Solid Keepable Hand';
    let tone: 'emerald' | 'amber' | 'rose' = 'emerald';
    if (lands <= 1) {
      verdict = 'Mana Screw Risk (0–1 Lands) — Likely Mulligan';
      tone = 'rose';
    } else if (lands >= 5 && sampleHand.turn === 0) {
      verdict = 'Mana Flood Risk (5+ Lands) — Consider Mulligan';
      tone = 'amber';
    } else if (earlySpells === 0 && sampleHand.turn === 0) {
      verdict = 'Good Lands, Slow Early Game (No 0–2 MV Plays)';
      tone = 'amber';
    }
    return { lands, earlySpells, verdict, tone };
  }, [sampleHand]);

  const gradeRingClass =
    manaReport.gradeColor === 'emerald'
      ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-300'
      : manaReport.gradeColor === 'sky'
        ? 'bg-sky-500/15 border-sky-400/60 text-sky-300'
        : manaReport.gradeColor === 'amber'
          ? 'bg-amber-500/15 border-amber-400/60 text-amber-300'
          : manaReport.gradeColor === 'orange'
            ? 'bg-orange-500/15 border-orange-400/60 text-orange-300'
            : 'bg-rose-500/15 border-rose-400/60 text-rose-300';

  const activeColors = manaReport.colorMetrics.filter(c => c.status !== 'unused');

  return (
    <div className="space-y-5">
      {/* TOP HERO ROW: MANA HEALTH SCORECARD + FORMAT RULE ENGINE STATUS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Mana Health Scorecard (7 cols) */}
        <div className="lg:col-span-7 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="space-y-1">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Mana Curve & Deck Optimization Engine
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-100">
                {manaReport.gradeLabel}
              </h2>
              <p className="text-xs text-slate-300 max-w-xl leading-relaxed">{manaReport.verdict}</p>
            </div>

            <div className={`px-4 py-2.5 rounded-2xl border-2 text-center shrink-0 ${gradeRingClass}`}>
              <div className="text-[10px] uppercase font-bold tracking-wider opacity-85">Mana Grade</div>
              <div className="text-3xl font-black font-mono leading-tight">{manaReport.grade}</div>
              <div className="text-[11px] font-mono font-bold opacity-90">{manaReport.score} / 100</div>
            </div>
          </div>

          {/* 4 Primary Mana Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase font-bold">Avg Mana Value</div>
              <div className="text-xl font-black font-mono text-amber-300 mt-0.5">{manaReport.avgMvNoLands}</div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                Median: <span className="font-mono text-slate-200">{manaReport.medianMv}</span> • w/ Lands:{' '}
                <span className="font-mono text-slate-200">{manaReport.avgMvWithLands}</span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase font-bold">Lands vs. Ideal</div>
              <div className="text-xl font-black font-mono text-slate-100 mt-0.5">
                {manaReport.landCount}
                {manaReport.mdfcLandCount > 0 && (
                  <span className="text-xs text-sky-300 font-semibold"> +{manaReport.mdfcLandCount} MDFC</span>
                )}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                Target:{' '}
                <span className="font-mono font-bold text-emerald-300">
                  {manaReport.recommendedLandsMin}–{manaReport.recommendedLandsMax}
                </span>{' '}
                (Ideal {manaReport.recommendedLandsIdeal})
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase font-bold">Curve Archetype</div>
              <div className="text-xs font-extrabold text-sky-300 mt-1 leading-snug">
                {manaReport.curveArchetype}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                Peak at <span className="font-mono text-slate-200">{manaReport.peakBucket} MV</span> ({manaReport.peakBucketCount})
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase font-bold">Land Tempo</div>
              <div className="text-xl font-black font-mono text-slate-100 mt-0.5">
                {100 - manaReport.tappedLandPct}%
                <span className="text-[10px] font-sans font-normal text-slate-400"> Fast</span>
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                {manaReport.alwaysTappedLandCount} tapped • {manaReport.conditionalUntapLandCount} cond.
              </div>
            </div>
          </div>

          {/* Early / Mid / Late Curve Distribution Bar */}
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2 text-xs">
            <div className="flex items-center justify-between text-[11px] font-bold">
              <span className="text-slate-300">Spell Tempo Split ({manaReport.nonLandSpellCount} Non-Land Spells)</span>
              <span className="text-slate-400 font-mono">Total Deck MV: {manaReport.totalManaValue}</span>
            </div>
            <div className="w-full h-3 rounded-full bg-slate-800 overflow-hidden flex">
              <div
                className="bg-emerald-500 h-full transition-all"
                style={{ width: `${manaReport.lowCurvePct}%` }}
                title={`Early Game (0–2 MV): ${manaReport.lowCurveCount} spells (${manaReport.lowCurvePct}%)`}
              />
              <div
                className="bg-amber-400 h-full transition-all"
                style={{ width: `${manaReport.midCurvePct}%` }}
                title={`Midgame (3–4 MV): ${manaReport.midCurveCount} spells (${manaReport.midCurvePct}%)`}
              />
              <div
                className="bg-rose-500 h-full transition-all"
                style={{ width: `${manaReport.highCurvePct}%` }}
                title={`Top-End (5+ MV): ${manaReport.highCurveCount} spells (${manaReport.highCurvePct}%)`}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-emerald-300 font-semibold">
                ● Early (0–2 MV): <strong className="font-mono">{manaReport.lowCurveCount}</strong> ({manaReport.lowCurvePct}%)
              </span>
              <span className="text-amber-300 font-semibold">
                ● Mid (3–4 MV): <strong className="font-mono">{manaReport.midCurveCount}</strong> ({manaReport.midCurvePct}%)
              </span>
              <span className="text-rose-300 font-semibold">
                ● High (5+ MV): <strong className="font-mono">{manaReport.highCurveCount}</strong> ({manaReport.highCurvePct}%)
              </span>
            </div>
          </div>
        </div>

        {/* Format Rule Engine & Deck Readiness Alarm Panel (5 cols) */}
        <div className="lg:col-span-5 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                {analysis.isValid ? (
                  <ShieldCheck className="w-5 h-5 text-emerald-400" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-rose-400" />
                )}
                <span>Format Rule Engine ({deckFormat.toUpperCase()})</span>
              </h3>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase ${
                  analysis.isValid
                    ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-300'
                    : 'bg-rose-500/25 border border-rose-400/60 text-rose-200'
                }`}
              >
                {analysis.isValid ? '✓ Good to Go' : `⚠️ ${errorIssues.length} Alarm${errorIssues.length === 1 ? '' : 's'}`}
              </span>
            </div>

            {analysis.isValid ? (
              <div className="p-4 rounded-xl bg-emerald-950/35 border border-emerald-500/40 text-emerald-200 text-xs space-y-1.5">
                <div className="font-black text-sm flex items-center gap-2 text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Deck Passed All {deckFormat.toUpperCase()} Rules!</span>
                </div>
                <p className="text-emerald-100/80 leading-relaxed">
                  Exact card count ({analysis.counts.activeTotal}/{analysis.counts.targetTotal}), zero banned or format-illegal cards, valid copy limits, and clean color identity. Ready to shuffle up and play!
                </p>
              </div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {errorIssues.map((iss, idx) => {
                  const matchedCard = cards.find(
                    c =>
                      (iss.scryfall_id && c.scryfall_id === iss.scryfall_id) ||
                      (iss.cardName && c.name.toLowerCase() === iss.cardName.toLowerCase())
                  );
                  return (
                    <div
                      key={idx}
                      onClick={() => matchedCard && onSelectCardZoom && onSelectCardZoom(matchedCard)}
                      className={`p-3 rounded-xl bg-rose-950/45 border border-rose-500/50 text-xs flex items-start gap-2.5 ${
                        matchedCard && onSelectCardZoom ? 'cursor-pointer hover:border-rose-400' : ''
                      }`}
                    >
                      <AlertOctagon className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                      <div>
                        <div className="font-extrabold text-rose-200">{iss.category}</div>
                        <div className="text-slate-200/90 mt-0.5 leading-snug">{iss.message}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {softWarnings.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {softWarnings.map((w, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-xl bg-amber-950/35 border border-amber-500/40 text-xs flex items-start gap-2 text-amber-200"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                    <div>
                      <span className="font-bold">{w.category}:</span> {w.message}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Card Type Composition Grid */}
          <div className="pt-3 border-t border-slate-800">
            <div className="text-[11px] font-bold uppercase text-slate-400 mb-2">Card Type Breakdown</div>
            <div className="grid grid-cols-3 gap-1.5 text-xs">
              {Object.entries(analysis.stats.typeBreakdown)
                .filter(([, count]) => count > 0)
                .map(([type, count]) => (
                  <div
                    key={type}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between"
                  >
                    <span className="text-slate-300 text-[11px]">{type}</span>
                    <span className="font-mono font-bold text-amber-300">{count}</span>
                  </div>
                ))}
            </div>
          </div>
        </div>
      </div>

      {/* MAIN ROW 2: INTERACTIVE STACKED MANA CURVE + POSSIBLE DOWNFALLS DIAGNOSTICS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Stacked Interactive Mana Curve Chart (7 cols) */}
        <div className="lg:col-span-7 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-amber-400" />
                Interactive Mana Curve (0 – 7+ MV)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Click any mana bar to inspect the cards in that slot. Dashed lines mark the ideal {deckFormat.toUpperCase()} curve target.
              </p>
            </div>
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" /> Creatures
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-sky-500" /> Instants / Sorceries
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-amber-400" /> Artifacts / Enchantments
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-purple-400" /> Planeswalkers / Other
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <span className="w-3.5 border-t-2 border-dashed border-white/75" /> Ideal Target
            </span>
          </div>

          {/* Chart Canvas */}
          <div className="grid grid-cols-8 gap-2 sm:gap-3 items-end h-56 pt-8 pb-2 px-3 bg-slate-950 rounded-2xl border border-slate-800">
            {manaReport.buckets.map(b => {
              const isSelected = selectedBucketKey === b.bucket;
              const barPct = Math.round((b.total / maxBucketVal) * 100);
              const idealPct = Math.round((b.idealCount / maxBucketVal) * 100);
              const creatureH = b.total > 0 ? (b.creatures / b.total) * 100 : 0;
              const spellH = b.total > 0 ? (b.instantsSorceries / b.total) * 100 : 0;
              const artEnchH = b.total > 0 ? (b.artifactsEnchantments / b.total) * 100 : 0;
              const otherH = b.total > 0 ? (b.otherSpells / b.total) * 100 : 0;

              return (
                <button
                  key={b.bucket}
                  type="button"
                  onClick={() => setSelectedBucketKey(prev => (prev === b.bucket ? null : b.bucket))}
                  className={`flex flex-col items-center justify-end h-full gap-1.5 rounded-xl px-1 pt-1 transition cursor-pointer ${
                    isSelected ? 'bg-amber-500/15 ring-1 ring-amber-400' : 'hover:bg-slate-900/90'
                  }`}
                >
                  <div className="text-center leading-tight">
                    <div className="text-xs font-mono font-black text-amber-300">{b.total}</div>
                    <div className="text-[9px] font-mono text-slate-500">{b.pctOfSpells}%</div>
                  </div>

                  <div className="relative w-full h-32 bg-slate-900/90 rounded-t-lg flex items-end overflow-hidden border border-slate-800/80">
                    {/* Dashed ideal curve reference line */}
                    {b.idealCount > 0 && (
                      <div
                        className="absolute left-0 right-0 border-t-2 border-dashed border-white/60 pointer-events-none z-10"
                        style={{ bottom: `${Math.min(98, Math.max(4, idealPct))}%` }}
                        title={`Ideal target for ${b.label}: ~${b.idealCount} cards`}
                      />
                    )}
                    {/* Stacked actual count bar */}
                    <div
                      className="w-full flex flex-col-reverse rounded-t-md overflow-hidden transition-all duration-300"
                      style={{ height: `${b.total > 0 ? Math.max(8, barPct) : 0}%` }}
                    >
                      {b.creatures > 0 && (
                        <div className="w-full bg-emerald-500" style={{ height: `${creatureH}%` }} />
                      )}
                      {b.instantsSorceries > 0 && (
                        <div className="w-full bg-sky-500" style={{ height: `${spellH}%` }} />
                      )}
                      {b.artifactsEnchantments > 0 && (
                        <div className="w-full bg-amber-400" style={{ height: `${artEnchH}%` }} />
                      )}
                      {b.otherSpells > 0 && (
                        <div className="w-full bg-purple-400" style={{ height: `${otherH}%` }} />
                      )}
                    </div>
                  </div>

                  <span
                    className={`text-xs font-mono font-bold pb-0.5 ${
                      isSelected ? 'text-amber-300' : 'text-slate-300'
                    }`}
                  >
                    {b.bucket}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Drilldown for Clicked Mana Bucket */}
          {selectedBucket && (
            <div className="p-3.5 rounded-xl bg-slate-950 border border-amber-500/40 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <div className="font-bold text-amber-300">
                  Cards at {selectedBucket.label} ({selectedBucket.total} total • Ideal ~{selectedBucket.idealCount})
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedBucketKey(null)}
                  className="text-slate-400 hover:text-slate-200 text-xs cursor-pointer"
                >
                  Close ✕
                </button>
              </div>
              {selectedBucket.cards.length === 0 ? (
                <div className="text-xs text-slate-400">No spells currently in this mana slot.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-52 overflow-y-auto pr-1">
                  {selectedBucket.cards.map(c => (
                    <button
                      key={`${c.id}-${c.board}`}
                      type="button"
                      onClick={() => onSelectCardZoom && onSelectCardZoom(c)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left flex items-center justify-between gap-2 text-xs cursor-pointer"
                    >
                      <span className="truncate font-semibold text-slate-200 flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-amber-300">{c.quantity}x</span>
                        <span className="truncate">{c.name}</span>
                        <GameChangerBadge card={c} variant="symbol" />
                      </span>
                      <ManaCost cost={c.mana_cost} size="sm" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Possible Downfalls & Optimization Action Plan (5 cols) */}
        <div className="lg:col-span-5 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-3.5">
          <div>
            <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <Flame className="w-4 h-4 text-amber-400" />
              Curve Downfalls & Optimization Guide
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Automatic diagnosis of mana screw risks, clunky bottlenecks, slow lands, and how to tune "{deckName}".
            </p>
          </div>

          <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1">
            {manaReport.diagnostics.map(diag => {
              const cardClasses =
                diag.severity === 'critical'
                  ? 'bg-rose-950/45 border-rose-500/50'
                  : diag.severity === 'warning'
                    ? 'bg-amber-950/35 border-amber-500/45'
                    : diag.severity === 'tip'
                      ? 'bg-sky-950/35 border-sky-500/40'
                      : 'bg-emerald-950/35 border-emerald-500/40';

              const titleClasses =
                diag.severity === 'critical'
                  ? 'text-rose-200'
                  : diag.severity === 'warning'
                    ? 'text-amber-200'
                    : diag.severity === 'tip'
                      ? 'text-sky-200'
                      : 'text-emerald-200';

              return (
                <div key={diag.id} className={`p-3 rounded-xl border text-xs space-y-1.5 ${cardClasses}`}>
                  <div className={`font-extrabold flex items-center gap-1.5 ${titleClasses}`}>
                    {diag.severity === 'critical' && <AlertOctagon className="w-4 h-4 text-rose-400 shrink-0" />}
                    {diag.severity === 'warning' && <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />}
                    {diag.severity === 'tip' && <Info className="w-4 h-4 text-sky-400 shrink-0" />}
                    {diag.severity === 'strength' && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
                    <span>{diag.title}</span>
                  </div>
                  <p className="text-slate-200/90 leading-relaxed">{diag.detail}</p>
                  <div className="pt-1 border-t border-white/10 text-[11px] text-slate-300">
                    <strong className="text-amber-300">Fix / Tip:</strong> {diag.recommendation}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* MAIN ROW 3: OPENING HAND PROBABILITIES + TURN-BY-TURN CURVE + COLOR PIP BALANCE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Opening Hand & Turn-by-Turn Consistency (6 cols) */}
        <div className="lg:col-span-6 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-100">
                Opening Hand & Turn-by-Turn Mana Consistency
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Exact hypergeometric probabilities based on {manaReport.effectiveLandCount} effective lands in {manaReport.librarySize} library cards.
              </p>
            </div>
          </div>

          {/* 4 Opening Hand Probability KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-950 border border-emerald-500/30">
              <div className="text-[10px] text-emerald-300 uppercase font-bold">Keepable (2–4 L)</div>
              <div className="text-lg font-black font-mono text-emerald-300 mt-0.5">
                {manaReport.openingHandKeepablePct}%
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-rose-500/30">
              <div className="text-[10px] text-rose-300 uppercase font-bold">Screw (0–1 L)</div>
              <div className="text-lg font-black font-mono text-rose-300 mt-0.5">
                {manaReport.manaScrewRiskPct}%
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-amber-500/30">
              <div className="text-[10px] text-amber-300 uppercase font-bold">Flood (5+ L)</div>
              <div className="text-lg font-black font-mono text-amber-300 mt-0.5">
                {manaReport.manaFloodRiskPct}%
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-sky-500/30">
              <div className="text-[10px] text-sky-300 uppercase font-bold">T1–T2 Play</div>
              <div className="text-lg font-black font-mono text-sky-300 mt-0.5">
                {manaReport.earlyActionPct}%
              </div>
            </div>
          </div>

          {/* Turn-by-Turn Land Drop Odds Bars */}
          <div className="space-y-2.5 pt-1">
            <div className="text-[11px] font-bold uppercase text-slate-400 flex items-center justify-between">
              <span>Hitting Land Drops On Curve</span>
              <span className="text-slate-500 font-normal">Lands Only / With Early Ramp</span>
            </div>
            {manaReport.turnDropOdds.map(row => (
              <div key={row.turn} className="space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-200">
                    Turn {row.turn}{' '}
                    <span className="text-[10px] font-normal text-slate-400">({row.turn} mana by {row.cardsSeen} cards)</span>
                  </span>
                  <span className="font-mono text-xs">
                    <strong
                      className={
                        row.hitLandDropPct >= 75
                          ? 'text-emerald-300'
                          : row.hitLandDropPct >= 55
                            ? 'text-amber-300'
                            : 'text-rose-300'
                      }
                    >
                      {row.hitLandDropPct}%
                    </strong>
                    {row.hitManaWithRampPct > row.hitLandDropPct && (
                      <span className="text-sky-300 ml-1.5">({row.hitManaWithRampPct}% w/ ramp)</span>
                    )}
                  </span>
                </div>
                <div className="relative w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="absolute inset-y-0 left-0 bg-sky-500/40 rounded-full"
                    style={{ width: `${row.hitManaWithRampPct}%` }}
                  />
                  <div
                    className={`relative h-full rounded-full ${
                      row.hitLandDropPct >= 75
                        ? 'bg-emerald-500'
                        : row.hitLandDropPct >= 55
                          ? 'bg-amber-400'
                          : 'bg-rose-500'
                    }`}
                    style={{ width: `${row.hitLandDropPct}%` }}
                  />
                </div>
              </div>
            ))}

            {manaReport.commanderName && manaReport.commanderMv !== null && manaReport.commanderOnCurvePct !== null && (
              <div className="mt-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-bold text-amber-200 truncate">
                    👑 Cast {manaReport.commanderName} on Turn {manaReport.commanderMv}
                  </div>
                  <div className="text-[11px] text-slate-300">
                    Includes lands + ramp spells cheaper than {manaReport.commanderMv} MV
                  </div>
                </div>
                <span className="font-mono font-black text-base text-amber-300 shrink-0">
                  {manaReport.commanderOnCurvePct}%
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Color Mana Demand vs. Sources Matrix (6 cols) */}
        <div className="lg:col-span-6 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div>
            <h3 className="text-base font-bold text-slate-100">
              Color Pip Demand vs. Mana Source Balance
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Compares colored mana symbols in your spells against lands, fetches, and early mana rocks producing each color.
            </p>
          </div>

          {activeColors.length === 0 ? (
            <div className="p-6 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-400 text-center">
              Add colored spells or mana sources to see color-balance analytics.
            </div>
          ) : (
            <div className="space-y-2.5">
              {activeColors.map(cm => (
                <div
                  key={cm.color}
                  className={`p-3 rounded-xl bg-slate-950 border space-y-2 text-xs ${
                    cm.status === 'short'
                      ? 'border-rose-500/50'
                      : cm.status === 'surplus'
                        ? 'border-sky-500/35'
                        : 'border-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ManaSymbol symbol={cm.color} size="sm" />
                      <span className="font-bold text-slate-100">{cm.name}</span>
                      {cm.doublePipEarlyCount > 0 && (
                        <span className="px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-bold">
                          {cm.doublePipEarlyCount} early double-pip
                        </span>
                      )}
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase ${
                        cm.status === 'short'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          : cm.status === 'surplus'
                            ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                            : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      }`}
                    >
                      {cm.status === 'short'
                        ? 'Needs Sources'
                        : cm.status === 'surplus'
                          ? 'Surplus'
                          : 'Balanced'}
                    </span>
                  </div>

                  {cm.color !== 'C' && (
                    <div className="grid grid-cols-2 gap-3 text-[11px]">
                      <div>
                        <div className="flex justify-between text-slate-400 mb-0.5">
                          <span>Pip Demand</span>
                          <span className="font-mono font-bold text-slate-200">
                            {cm.pips} ({cm.pipSharePct}%)
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div className="h-full bg-amber-400 rounded-full" style={{ width: `${cm.pipSharePct}%` }} />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-slate-400 mb-0.5">
                          <span>Mana Sources</span>
                          <span className="font-mono font-bold text-emerald-300">
                            {cm.sources} ({cm.sourceSharePct}%)
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              cm.status === 'short' ? 'bg-rose-500' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${cm.sourceSharePct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="text-[11px] text-slate-400">{cm.note}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* MAIN ROW 4: DECK OPTIMIZATION ROLE PILLARS + INTERACTIVE OPENING HAND GOLDFISH TESTER */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Role Pillars Checklist (7 cols) */}
        <div className="lg:col-span-7 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div>
            <h3 className="text-base font-bold text-slate-100">
              Deck Optimization Checklist (Core Pillars)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Click any pillar to inspect which cards in your deck fill that role compared to optimal {deckFormat.toUpperCase()} ratios.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {manaReport.pillars.map(p => {
              const isSelected = selectedPillarKey === p.key;
              const targetMid = Math.max(1, p.targetMax);
              const barWidth = Math.min(100, Math.round((p.count / targetMid) * 100));
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setSelectedPillarKey(prev => (prev === p.key ? null : p.key))}
                  className={`p-3 rounded-xl border text-left space-y-2 transition cursor-pointer ${
                    isSelected
                      ? 'bg-amber-500/10 border-amber-400 ring-1 ring-amber-400/50'
                      : 'bg-slate-950 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-100 flex items-center gap-1.5">
                      <span>{p.icon}</span>
                      <span>{p.label}</span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md font-mono font-extrabold text-[11px] ${
                        p.status === 'low'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          : p.status === 'high'
                            ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                            : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      }`}
                    >
                      {p.count} / {p.targetMin}–{p.targetMax}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        p.status === 'low'
                          ? 'bg-rose-500'
                          : p.status === 'high'
                            ? 'bg-sky-400'
                            : 'bg-emerald-500'
                      }`}
                      style={{ width: `${barWidth}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400 leading-snug">{p.description}</div>
                </button>
              );
            })}
          </div>

          {selectedPillar && (
            <div className="p-3.5 rounded-xl bg-slate-950 border border-amber-500/40 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-amber-300">
                  {selectedPillar.icon} {selectedPillar.label} ({selectedPillar.count} cards)
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedPillarKey(null)}
                  className="text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  Close ✕
                </button>
              </div>
              {selectedPillar.cards.length === 0 ? (
                <div className="text-xs text-slate-400">No cards detected for this pillar yet.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-1">
                  {selectedPillar.cards.map(c => (
                    <button
                      key={`${selectedPillar.key}-${c.id}`}
                      type="button"
                      onClick={() => onSelectCardZoom && onSelectCardZoom(c)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-left flex items-center justify-between gap-2 text-xs cursor-pointer"
                    >
                      <span className="truncate font-semibold text-slate-200 flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-amber-300">{c.quantity}x</span>
                        <span className="truncate">{c.name}</span>
                        <GameChangerBadge card={c} variant="symbol" />
                      </span>
                      <ManaCost cost={c.mana_cost} size="sm" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Interactive Opening Hand Goldfish Tester (5 cols) */}
        <div className="lg:col-span-5 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                <Dices className="w-4 h-4 text-amber-400" />
                Opening Hand Tester
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Shuffle & deal real 7-card hands to test your mana curve live.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => dealSampleHand(false)}
                className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {sampleHand ? 'New Hand' : 'Deal 7 Cards'}
              </button>
              {sampleHand && (
                <>
                  <button
                    type="button"
                    onClick={() => dealSampleHand(true)}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                  >
                    Mulligan
                  </button>
                  <button
                    type="button"
                    disabled={sampleHand.library.length === 0}
                    onClick={drawNextTurnCard}
                    className="px-2.5 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-200 font-bold text-xs flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    <Plus className="w-3 h-3" />
                    Draw
                  </button>
                </>
              )}
            </div>
          </div>

          {!sampleHand ? (
            <div className="p-8 rounded-xl bg-slate-950 border border-dashed border-slate-800 text-center space-y-2">
              <Dices className="w-8 h-8 text-amber-400/70 mx-auto" />
              <div className="text-xs font-bold text-slate-200">Test Real Shuffled Hands</div>
              <p className="text-[11px] text-slate-400 max-w-xs mx-auto">
                Click "Deal 7 Cards" to simulate opening hands and Turn 1–4 draws directly from your current decklist.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sampleHandStats && (
                <div
                  className={`p-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                    sampleHandStats.tone === 'emerald'
                      ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                      : sampleHandStats.tone === 'amber'
                        ? 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                        : 'bg-rose-950/45 border-rose-500/50 text-rose-200'
                  }`}
                >
                  <span className="font-extrabold">{sampleHandStats.verdict}</span>
                  <span className="font-mono text-[11px]">
                    {sampleHandStats.lands} Land{sampleHandStats.lands === 1 ? '' : 's'} • {sampleHandStats.earlySpells} Early Play{sampleHandStats.earlySpells === 1 ? '' : 's'}
                    {sampleHand.turn > 0 ? ` • Turn ${sampleHand.turn}` : ''}
                    {sampleHand.mulligans > 0 ? ` • Mull #${sampleHand.mulligans}` : ''}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-4 sm:grid-cols-4 gap-2">
                {sampleHand.hand.map((c, idx) => (
                  <button
                    key={`${c.id}-${idx}`}
                    type="button"
                    onClick={() => onSelectCardZoom && onSelectCardZoom(c)}
                    className="group text-left space-y-1 cursor-pointer"
                    title={`${c.name} (${c.type_line})`}
                  >
                    <div className="p-0.5 rounded-lg bg-slate-950 border border-slate-700 group-hover:border-amber-400 transition">
                      <div className="aspect-[63/88] rounded-md overflow-hidden bg-slate-900">
                        {c.image_small ? (
                          <img src={c.image_small} alt={c.name} className="w-full h-full object-contain" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center p-1 text-[9px] text-slate-400 text-center">
                            {c.name}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="text-[10px] font-semibold text-slate-300 truncate group-hover:text-amber-300">
                      {c.name}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
