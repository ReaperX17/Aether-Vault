import { DeckCardItem } from './types';

export interface ManaCurveBucketDetail {
  bucket: '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7+';
  label: string;
  total: number;
  creatures: number;
  instantsSorceries: number;
  artifactsEnchantments: number;
  otherSpells: number;
  pctOfSpells: number;
  idealCount: number;
  cards: DeckCardItem[];
}

export interface ColorManaMetric {
  color: 'W' | 'U' | 'B' | 'R' | 'G' | 'C';
  name: string;
  pips: number;
  pipSharePct: number;
  sources: number;
  sourceSharePct: number;
  recommendedSources: number;
  doublePipEarlyCount: number;
  status: 'balanced' | 'short' | 'surplus' | 'unused';
  note: string;
}

export interface DeckRolePillar {
  key: 'lands' | 'ramp' | 'draw' | 'removal' | 'wipes' | 'protection';
  label: string;
  icon: string;
  count: number;
  targetMin: number;
  targetMax: number;
  status: 'low' | 'optimal' | 'high';
  description: string;
  cards: DeckCardItem[];
}

export interface ManaDiagnosticItem {
  id: string;
  severity: 'critical' | 'warning' | 'tip' | 'strength';
  title: string;
  detail: string;
  recommendation: string;
}

export interface TurnDropProbability {
  turn: number;
  cardsSeen: number;
  hitLandDropPct: number;
  hitManaWithRampPct: number;
}

export interface DeckManaOptimizationReport {
  format: string;
  isCommander: boolean;
  librarySize: number;
  activeCardCount: number;
  nonLandSpellCount: number;
  landCount: number;
  mdfcLandCount: number;
  effectiveLandCount: number;
  basicLandCount: number;
  nonBasicLandCount: number;
  alwaysTappedLandCount: number;
  conditionalUntapLandCount: number;
  untappedLandCount: number;
  tappedLandPct: number;
  recommendedLandsMin: number;
  recommendedLandsMax: number;
  recommendedLandsIdeal: number;
  landDelta: number;
  avgMvNoLands: number;
  avgMvWithLands: number;
  medianMv: number;
  peakBucket: string;
  peakBucketCount: number;
  totalManaValue: number;
  lowCurveCount: number; // 0-2 MV
  midCurveCount: number; // 3-4 MV
  highCurveCount: number; // 5+ MV
  lowCurvePct: number;
  midCurvePct: number;
  highCurvePct: number;
  curveArchetype: string;
  curveArchetypeDesc: string;
  buckets: ManaCurveBucketDetail[];
  openingHandKeepablePct: number; // 2-4 lands in opening 7
  manaScrewRiskPct: number; // 0-1 lands in opening 7
  manaFloodRiskPct: number; // 5+ lands in opening 7
  earlyActionPct: number; // >=1 0-2 MV nonland spell by Turn 2
  turnDropOdds: TurnDropProbability[];
  commanderName: string | null;
  commanderMv: number | null;
  commanderOnCurvePct: number | null;
  pureDrawCount: number;
  cheatAdvantageCount: number;
  colorMetrics: ColorManaMetric[];
  pillars: DeckRolePillar[];
  diagnostics: ManaDiagnosticItem[];
  score: number; // 0 - 100
  grade: 'S' | 'A' | 'B' | 'C' | 'D' | 'F';
  gradeLabel: string;
  gradeColor: 'emerald' | 'sky' | 'amber' | 'orange' | 'rose';
  verdict: string;
}

const COLOR_NAMES: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  C: 'Colorless'
};

// Numerically stable log-combination using log-gamma (handles N up to 200+ effortlessly)
function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  if (k === 0 || k === n) return 0;
  const m = Math.min(k, n - k);
  let sum = 0;
  for (let i = 1; i <= m; i++) {
    sum += Math.log(n - m + i) - Math.log(i);
  }
  return sum;
}

function hypergeometricExact(N: number, K: number, n: number, k: number): number {
  if (N <= 0 || n <= 0) return k === 0 ? 1 : 0;
  const clampedN = Math.max(1, Math.round(N));
  const clampedK = Math.max(0, Math.min(clampedN, Math.round(K)));
  const clampedDraw = Math.max(0, Math.min(clampedN, Math.round(n)));
  if (k < 0 || k > clampedDraw || k > clampedK) return 0;
  if (clampedDraw - k > clampedN - clampedK) return 0;
  const logProb =
    logChoose(clampedK, k) +
    logChoose(clampedN - clampedK, clampedDraw - k) -
    logChoose(clampedN, clampedDraw);
  return Math.exp(logProb);
}

function hypergeometricRange(N: number, K: number, n: number, minK: number, maxK: number): number {
  let total = 0;
  const upper = Math.min(maxK, n, K);
  const lower = Math.max(0, minK);
  for (let k = lower; k <= upper; k++) {
    total += hypergeometricExact(N, K, n, k);
  }
  return Math.max(0, Math.min(1, total));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function isPrimaryLand(card: DeckCardItem): boolean {
  const tl = (card.type_line || '').toLowerCase();
  const frontType = tl.includes('//') ? tl.split('//')[0] : tl;
  return frontType.includes('land');
}

function isMdfcBackLand(card: DeckCardItem): boolean {
  const tl = (card.type_line || '').toLowerCase();
  if (!tl.includes('//')) return false;
  const parts = tl.split('//');
  return !parts[0].includes('land') && parts.slice(1).some(p => p.includes('land'));
}

function classifyLandTempo(card: DeckCardItem): 'untapped' | 'conditional' | 'tapped' {
  const ot = (card.oracle_text || '').toLowerCase();
  const tl = (card.type_line || '').toLowerCase();
  if (tl.includes('basic')) return 'untapped';

  const mentionsTapped =
    ot.includes('enters tapped') || ot.includes('enters the battlefield tapped');
  if (!mentionsTapped) return 'untapped';

  // Check if it has an untap condition (Shock, Check, Fast, Slow, Bond, Reveal, Verge, Filter, etc.)
  const hasUntapClause =
    ot.includes('unless') ||
    ot.includes('pay 2 life') ||
    ot.includes('pay 3 life') ||
    ot.includes('as it enters, you may') ||
    ot.includes('you may reveal') ||
    ot.includes('if you control') ||
    ot.includes('if you have two or more opponents') ||
    ot.includes('if you control two or fewer') ||
    ot.includes('if you control two or more') ||
    ot.includes('may have it enter untapped');

  return hasUntapClause ? 'conditional' : 'tapped';
}

const PIP_REGEX_ENTRIES: ReadonlyArray<readonly ['W' | 'U' | 'B' | 'R' | 'G' | 'C', RegExp]> = [
  ['W', /\{[^}]*W[^}]*\}/g],
  ['U', /\{[^}]*U[^}]*\}/g],
  ['B', /\{[^}]*B[^}]*\}/g],
  ['R', /\{[^}]*R[^}]*\}/g],
  ['G', /\{[^}]*G[^}]*\}/g],
  ['C', /\{[^}]*C[^}]*\}/g]
];

function isRampCard(card: DeckCardItem): boolean {
  if (isPrimaryLand(card)) return false;
  const ot = (card.oracle_text || '').toLowerCase();
  const tl = (card.type_line || '').toLowerCase();
  const name = (card.name || '').toLowerCase();
  const mv = Number(card.cmc || 0);

  if (
    name === 'sol ring' ||
    name === 'arcane signet' ||
    name === 'smothering tithe' ||
    name === 'dockside extortionist' ||
    name === 'exploration' ||
    name === 'burgeoning' ||
    name === 'carpet of flowers' ||
    name === 'wayfarer\'s bauble'
  ) {
    return true;
  }

  // Mana rocks / mana dorks / mana enchantments
  const producesMana =
    (Array.isArray(card.produced_mana) && card.produced_mana.length > 0) ||
    /add \{[wubrgc]\}|add one mana of any|add two mana|add three mana|add \{c\}\{c\}/.test(ot);
  if (producesMana && mv <= 4 && (tl.includes('artifact') || tl.includes('creature') || tl.includes('enchantment'))) {
    return true;
  }

  // Land ramp spells (Cultivate, Rampant Growth, Kodama's Reach, Nature's Lore, Three Visits, Farseek, etc.)
  if (
    ot.includes('search your library for') &&
    ot.includes('land') &&
    (ot.includes('onto the battlefield') || ot.includes('put that card onto the battlefield'))
  ) {
    return true;
  }

  // Extra land drop / cost reduction / treasure engines
  if (
    ot.includes('play an additional land') ||
    ot.includes('spells you cast cost {1} less') ||
    (ot.includes('create a treasure') && mv <= 3) ||
    (ot.includes('create two treasure') && mv <= 4) ||
    (ot.includes('create a gold') && mv <= 3)
  ) {
    return true;
  }

  return false;
}

/**
 * Detect Cascade, Discover, Hideaway, Top-of-Library casting, and Free-Cast / Cheat-Into-Play engines
 * that generate virtual card advantage by pulling & playing cards directly off your library or hand for free.
 */
export function getCheatAdvantageTag(card: DeckCardItem): string | null {
  if (isPrimaryLand(card)) return null;
  const ot = (card.oracle_text || '').toLowerCase();
  const otNoReminder = ot.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ');
  const name = (card.name || '').toLowerCase();
  const keywords = Array.isArray(card.keywords) ? card.keywords.map(k => k.toLowerCase()) : [];

  if (keywords.includes('cascade') || /\bcascade\b/.test(otNoReminder)) {
    return 'Cascade';
  }
  if (keywords.includes('discover') || /\bdiscover\s+(?:\d+|x)\b/.test(otNoReminder)) {
    return 'Discover';
  }
  if (keywords.includes('hideaway') || /\bhideaway\b/.test(otNoReminder)) {
    return 'Hideaway';
  }

  // Known iconic cheat / free-cast engines
  if (
    name === 'etali, primal storm' ||
    name === 'etali, primal conqueror' ||
    name === 'gishath, sun\'s avatar' ||
    name === 'winota, joiner of forces' ||
    name === 'jodah, the unifier' ||
    name === 'sunbird\'s invocation' ||
    name === 'lurking predators' ||
    name === 'collected company' ||
    name === 'last march of the ents' ||
    name === 'esika, god of the tree' ||
    name === 'the prismatic bridge' ||
    name === 'sneak attack' ||
    name === 'elvish piper' ||
    name === 'monster manual' ||
    name === 'quicksilver amulet' ||
    name === 'kaalia of the vast' ||
    name === 'atla palani, nest tender' ||
    name === 'mayael the anima' ||
    name === 'kodama of the east tree' ||
    name === 'kona, rescue beastie' ||
    name === 'omniscience' ||
    name === 'one with the multiverse' ||
    name === 'mind\'s dilation' ||
    name === 'rashmi, eternities crafter' ||
    name === 'genesis wave' ||
    name === 'genesis ultimatum' ||
    name === 'primal surge' ||
    name === 'selvala\'s stampede' ||
    name === 'smuggler\'s surprise' ||
    name === 'ilharg, the raze-boar'
  ) {
    return 'Free Cast';
  }

  // Play / cast directly from the top of your library
  if (
    /you may (?:play lands and )?(?:play|cast) .* from the top of your library/.test(otNoReminder) ||
    /you may play the top card of your library/.test(otNoReminder)
  ) {
    return 'Top-Deck Cast';
  }

  // Cast other spells without paying their mana costs (Etali, Narset, Yennett, Sunbird's, etc.)
  // Exclude self-free spells like Fierce Guardianship / Deadly Rollick ("cast this spell without paying its mana cost")
  const isSelfFreeSpell =
    otNoReminder.includes('cast this spell without paying its mana cost') ||
    otNoReminder.includes(`cast ${name} without paying its mana cost`);
  if (
    !isSelfFreeSpell &&
    (otNoReminder.includes('without paying its mana cost') ||
      otNoReminder.includes('without paying their mana costs'))
  ) {
    return 'Free Cast';
  }

  // Cheat permanents directly onto the battlefield from library or hand (excluding pure land-ramp)
  const cheatsFromTopLibrary =
    /(?:look at|reveal) the top .* cards? of your library.*put (?!a (?:basic )?land card).* onto the battlefield/.test(otNoReminder) ||
    /reveal cards from the top of your library until .* put .* onto the battlefield/.test(otNoReminder) ||
    /exile cards from the top of your library until .* you may (?:cast|play)/.test(otNoReminder);
  const cheatsFromHand =
    /put a(?:n)? (?:creature|artifact|enchantment|permanent|planeswalker|dragon|dinosaur|angel|demon|eldrazi).* card from your hand onto the battlefield/.test(otNoReminder);

  if (cheatsFromTopLibrary || cheatsFromHand) {
    return 'Cheat Into Play';
  }

  return null;
}

function isPureCardDrawCard(card: DeckCardItem): boolean {
  if (isPrimaryLand(card)) return false;
  const ot = (card.oracle_text || '').toLowerCase();
  const name = (card.name || '').toLowerCase();

  if (
    name === 'rhystic study' ||
    name === 'mystic remora' ||
    name === 'sylvan library' ||
    name === 'necropotence' ||
    name === 'the one ring' ||
    name === 'bolas\'s citadel' ||
    name === 'phyrexian arena' ||
    name === 'esper sentinel' ||
    name === 'trouble in pairs'
  ) {
    return true;
  }

  if (
    /draw (two|three|four|five|six|seven|x|\d+) cards/.test(ot) ||
    /whenever .*, (?:you may )?draw a card/.test(ot) ||
    /at the beginning of .*, (?:you )?draw/.test(ot) ||
    /exile the top (two|three|four|\d+) cards of your library\. you may play/.test(ot) ||
    /exile the top card of your library\. (?:until|you may play)/.test(ot) ||
    /look at the top (three|four|five|\d+) cards of your library\. put (?:two|up to two)/.test(ot) ||
    (ot.includes('draw a card') && (ot.includes('investigate') || ot.includes('connive') || ot.includes('cycle') || ot.includes('cantrip')))
  ) {
    return true;
  }

  // Cheap cantrips (1-2 MV spells that draw a card)
  if (Number(card.cmc || 0) <= 2 && ot.includes('draw a card')) {
    return true;
  }

  return false;
}

function isBoardWipeCard(card: DeckCardItem): boolean {
  if (isPrimaryLand(card)) return false;
  const ot = (card.oracle_text || '').toLowerCase();
  const name = (card.name || '').toLowerCase();

  if (
    name === 'cyclonic rift' ||
    name === 'farewell' ||
    name === 'toxic deluge' ||
    name === 'blasphemous act' ||
    name === 'wrath of god' ||
    name === 'damnation' ||
    name === 'vandalblast' ||
    name === 'austere command' ||
    name === 'vanquish the horde' ||
    name === 'the meathook massacre' ||
    name === 'living death'
  ) {
    return true;
  }

  return (
    /(destroy|exile|return) all (creatures|nonland permanents|artifacts|enchantments|permanents)/.test(ot) ||
    /each (?:other )?creature gets -[x\d]+\/-[x\d]+/.test(ot) ||
    /deals (?:13|x|\d+) damage to each creature/.test(ot) ||
    /each player sacrifices all/.test(ot)
  );
}

function isRemovalCard(card: DeckCardItem): boolean {
  if (isPrimaryLand(card)) return false;
  if (isBoardWipeCard(card)) return false;
  const ot = (card.oracle_text || '').toLowerCase();
  const name = (card.name || '').toLowerCase();

  if (
    name === 'swords to plowshares' ||
    name === 'path to exile' ||
    name === 'beast within' ||
    name === 'generous gift' ||
    name === 'chaos warp' ||
    name === 'assassin\'s trophy' ||
    name === 'anguished unmaking' ||
    name === 'pongify' ||
    name === 'rapid hybridization' ||
    name === 'counterspell' ||
    name === 'swan song' ||
    name === 'arcane denial' ||
    name === 'deadly rollick' ||
    name === 'fierce guardianship' ||
    name === 'force of will' ||
    name === 'force of negation'
  ) {
    return true;
  }

  return (
    /counter target (?:noncreature |instant |sorcery |activated |triggered )?spell/.test(ot) ||
    /(destroy|exile) target (?:nonland |artifact |enchantment |creature |planeswalker |permanent)/.test(ot) ||
    /return target (?:nonland |creature |permanent).* to its owner's hand/.test(ot) ||
    /target (?:creature|planeswalker|opponent's creature) gets -\d+\/-\d+/.test(ot) ||
    /deals \d+ damage to (?:any target|target creature|target planeswalker)/.test(ot) ||
    /target player sacrifices a creature/.test(ot) ||
    /loses all abilities and is a/.test(ot)
  );
}

function isProtectionOrRecursionCard(card: DeckCardItem): boolean {
  if (isPrimaryLand(card)) return false;
  const ot = (card.oracle_text || '').toLowerCase();
  const name = (card.name || '').toLowerCase();

  if (
    name === "teferi's protection" ||
    name === 'heroic intervention' ||
    name === 'flawless maneuver' ||
    name === 'deflecting swat' ||
    name === 'lightning greaves' ||
    name === 'swiftfoot boots' ||
    name === 'reanimate' ||
    name === 'animate dead' ||
    name === 'eternal witness' ||
    name === 'bala ged recovery'
  ) {
    return true;
  }

  return (
    /gain(?:s)? (?:hexproof|indestructible|protection from|shroud)/.test(ot) ||
    /phase(?:s)? out/.test(ot) ||
    /return target .* card from your graveyard to (?:your hand|the battlefield)/.test(ot) ||
    /equipped creature has (?:hexproof|shroud|indestructible|ward)/.test(ot)
  );
}

function getCardProducedColors(card: DeckCardItem, deckColors: Set<string>): string[] {
  const out = new Set<string>();
  const ot = (card.oracle_text || '').toLowerCase();
  if (Array.isArray(card.produced_mana)) {
    for (const c of card.produced_mana) {
      if (['W', 'U', 'B', 'R', 'G', 'C'].includes(c)) out.add(c);
    }
  }
  // Detect rainbow / "any color" producers (e.g. Command Tower, Arcane Signet, Birds of Paradise, Exotic Orchard)
  const producesAnyColor =
    ot.includes('one mana of any color') ||
    ot.includes('mana of any color') ||
    ot.includes("commander's color identity") ||
    ot.includes('any one color');
  if (producesAnyColor) {
    if (deckColors.size > 0) {
      for (const c of deckColors) out.add(c);
    } else {
      for (const c of ['W', 'U', 'B', 'R', 'G']) out.add(c);
    }
  }
  // Fetch lands count as fixing for the basic land types they search
  if (ot.includes('search your library for a') && ot.includes('land')) {
    if (ot.includes('plains')) out.add('W');
    if (ot.includes('island')) out.add('U');
    if (ot.includes('swamp')) out.add('B');
    if (ot.includes('mountain')) out.add('R');
    if (ot.includes('forest')) out.add('G');
    if (ot.includes('basic land')) {
      for (const c of deckColors) out.add(c);
    }
  }
  return Array.from(out);
}

export function analyzeDeckManaAndOptimization(
  deckCards: DeckCardItem[],
  formatRaw = 'commander'
): DeckManaOptimizationReport {
  const format = (formatRaw || 'commander').toLowerCase();
  const isCommander = format === 'commander';

  const commanders = deckCards.filter(c => c.board === 'commander');
  const mainboard = deckCards.filter(c => c.board === 'mainboard');
  const activeCards = isCommander ? [...commanders, ...mainboard] : mainboard;

  const activeCardCount = activeCards.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
  const commanderCount = commanders.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
  // Library size for draw probabilities excludes commanders in Command Zone
  const librarySize = Math.max(
    1,
    isCommander ? Math.max(activeCardCount - commanderCount, mainboard.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0)) : activeCardCount
  );

  // Buckets 0..7+
  const bucketKeys: Array<ManaCurveBucketDetail['bucket']> = ['0', '1', '2', '3', '4', '5', '6', '7+'];
  const bucketMap = new Map<ManaCurveBucketDetail['bucket'], ManaCurveBucketDetail>();
  for (const key of bucketKeys) {
    bucketMap.set(key, {
      bucket: key,
      label: key === '7+' ? '7+ MV' : `${key} MV`,
      total: 0,
      creatures: 0,
      instantsSorceries: 0,
      artifactsEnchantments: 0,
      otherSpells: 0,
      pctOfSpells: 0,
      idealCount: 0,
      cards: []
    });
  }

  let landCount = 0;
  let mdfcLandCount = 0;
  let basicLandCount = 0;
  let nonBasicLandCount = 0;
  let alwaysTappedLandCount = 0;
  let conditionalUntapLandCount = 0;
  let untappedLandCount = 0;

  let nonLandSpellCount = 0;
  let totalManaValue = 0;
  const nonLandMvs: number[] = [];

  const colorPips: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const colorSources: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const doublePipEarly: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };

  // Collect deck color identity / active colors first for rainbow land calculation
  const deckColors = new Set<string>();
  for (const c of activeCards) {
    for (const col of c.color_identity || []) {
      if (['W', 'U', 'B', 'R', 'G'].includes(col)) deckColors.add(col);
    }
  }

  const landCards: DeckCardItem[] = [];
  const rampCards: DeckCardItem[] = [];
  const pureDrawCards: DeckCardItem[] = [];
  const cheatAdvantageCards: DeckCardItem[] = [];
  const drawCards: DeckCardItem[] = [];
  const removalCards: DeckCardItem[] = [];
  const wipeCards: DeckCardItem[] = [];
  const protectionCards: DeckCardItem[] = [];

  let cheapRampCount = 0; // <= 2 MV ramp for Karsten formula & early play
  let earlyActionCardsInLibrary = 0; // 0-2 MV nonland spells in mainboard

  for (const card of activeCards) {
    const qty = Math.max(1, Number(card.quantity || 1));
    const tl = (card.type_line || '').toLowerCase();
    const mv = Math.max(0, Number(card.cmc || 0));
    const isLand = isPrimaryLand(card);
    const isMdfc = isMdfcBackLand(card);

    if (isLand) {
      landCount += qty;
      landCards.push(card);
      if (tl.includes('basic')) {
        basicLandCount += qty;
        untappedLandCount += qty;
      } else {
        nonBasicLandCount += qty;
        const tempo = classifyLandTempo(card);
        if (tempo === 'tapped') alwaysTappedLandCount += qty;
        else if (tempo === 'conditional') conditionalUntapLandCount += qty;
        else untappedLandCount += qty;
      }
    } else {
      if (isMdfc) {
        mdfcLandCount += qty;
      }
      nonLandSpellCount += qty;
      totalManaValue += mv * qty;
      for (let i = 0; i < qty; i++) nonLandMvs.push(mv);

      const floorMv = Math.floor(mv);
      const bKey: ManaCurveBucketDetail['bucket'] =
        floorMv <= 0 ? '0'
        : floorMv === 1 ? '1'
        : floorMv === 2 ? '2'
        : floorMv === 3 ? '3'
        : floorMv === 4 ? '4'
        : floorMv === 5 ? '5'
        : floorMv === 6 ? '6'
        : '7+';
      const bucket = bucketMap.get(bKey)!;
      bucket.total += qty;
      bucket.cards.push(card);
      if (tl.includes('creature')) bucket.creatures += qty;
      else if (tl.includes('instant') || tl.includes('sorcery')) bucket.instantsSorceries += qty;
      else if (tl.includes('artifact') || tl.includes('enchantment')) bucket.artifactsEnchantments += qty;
      else bucket.otherSpells += qty;

      if (card.board !== 'commander' && mv <= 2) {
        earlyActionCardsInLibrary += qty;
      }

      // Count colored & colorless pips (precompiled regexes)
      const manaCost = card.mana_cost || '';
      if (manaCost) {
        for (const [sym, regex] of PIP_REGEX_ENTRIES) {
          const matches = manaCost.match(regex);
          const count = matches ? matches.length : 0;
          if (count > 0) {
            colorPips[sym] += count * qty;
            if (count >= 2 && mv <= 3) {
              doublePipEarly[sym] += qty;
            }
          }
        }
      }

      // Role classification
      const cardIsRamp = isRampCard(card);
      if (cardIsRamp) {
        rampCards.push(card);
        if (mv <= 2) cheapRampCount += qty;
      }
      const isPureDraw = isPureCardDrawCard(card);
      const isCheatAdv = Boolean(getCheatAdvantageTag(card));
      if (isPureDraw) pureDrawCards.push(card);
      if (isCheatAdv) cheatAdvantageCards.push(card);
      if (isPureDraw || isCheatAdv) drawCards.push(card);
      if (isBoardWipeCard(card)) wipeCards.push(card);
      else if (isRemovalCard(card)) removalCards.push(card);
      if (isProtectionOrRecursionCard(card)) protectionCards.push(card);

      // Count mana sources for MDFCs and cheap ramp rocks/dorks
      if (isMdfc || (mv <= 3 && cardIsRamp)) {
        const produced = getCardProducedColors(card, deckColors);
        const weight = isMdfc ? 0.75 : 0.65;
        for (const p of produced) {
          if (p === 'W' || p === 'U' || p === 'B' || p === 'R' || p === 'G' || p === 'C') {
            colorSources[p] += weight * qty;
          }
        }
      }
    }

    // Count mana sources for primary lands
    if (isLand) {
      const produced = getCardProducedColors(card, deckColors);
      for (const p of produced) {
        if (p === 'W' || p === 'U' || p === 'B' || p === 'R' || p === 'G' || p === 'C') {
          colorSources[p] += qty;
        }
      }
    }
  }

  // Averages & Median MV
  const avgMvNoLands = nonLandSpellCount > 0 ? round2(totalManaValue / nonLandSpellCount) : 0;
  const avgMvWithLands = activeCardCount > 0 ? round2(totalManaValue / activeCardCount) : 0;
  nonLandMvs.sort((a, b) => a - b);
  const medianMv =
    nonLandMvs.length === 0
      ? 0
      : nonLandMvs.length % 2 === 1
        ? nonLandMvs[Math.floor(nonLandMvs.length / 2)]
        : round1((nonLandMvs[nonLandMvs.length / 2 - 1] + nonLandMvs[nonLandMvs.length / 2]) / 2);

  // Ideal curve distribution weights (percent of nonland spells per bucket 0..7+)
  const idealWeights: Record<ManaCurveBucketDetail['bucket'], number> = isCommander
    ? { '0': 0.03, '1': 0.13, '2': 0.25, '3': 0.23, '4': 0.16, '5': 0.10, '6': 0.06, '7+': 0.04 }
    : { '0': 0.02, '1': 0.22, '2': 0.30, '3': 0.22, '4': 0.13, '5': 0.07, '6': 0.03, '7+': 0.01 };

  const buckets = bucketKeys.map(k => {
    const b = bucketMap.get(k)!;
    b.pctOfSpells = nonLandSpellCount > 0 ? Math.round((b.total / nonLandSpellCount) * 100) : 0;
    b.idealCount = Math.round(nonLandSpellCount * idealWeights[k]);
    return b;
  });

  let peakBucket = '2';
  let peakBucketCount = 0;
  for (const b of buckets) {
    if (b.total > peakBucketCount) {
      peakBucketCount = b.total;
      peakBucket = b.bucket;
    }
  }

  const lowCurveCount =
    (bucketMap.get('0')?.total || 0) +
    (bucketMap.get('1')?.total || 0) +
    (bucketMap.get('2')?.total || 0);
  const midCurveCount = (bucketMap.get('3')?.total || 0) + (bucketMap.get('4')?.total || 0);
  const highCurveCount =
    (bucketMap.get('5')?.total || 0) +
    (bucketMap.get('6')?.total || 0) +
    (bucketMap.get('7+')?.total || 0);

  const lowCurvePct = nonLandSpellCount > 0 ? Math.round((lowCurveCount / nonLandSpellCount) * 100) : 0;
  const midCurvePct = nonLandSpellCount > 0 ? Math.round((midCurveCount / nonLandSpellCount) * 100) : 0;
  const highCurvePct = nonLandSpellCount > 0 ? Math.round((highCurveCount / nonLandSpellCount) * 100) : 0;

  // Curve Archetype classification
  let curveArchetype = 'Balanced Midrange';
  let curveArchetypeDesc = 'Smooth mix of early plays, midgame engines, and top-end finishers.';
  if (nonLandSpellCount === 0) {
    curveArchetype = 'Empty Curve';
    curveArchetypeDesc = 'Add non-land spells to calculate your deck’s mana curve profile.';
  } else if (isCommander) {
    if (avgMvNoLands <= 2.35) {
      curveArchetype = 'Turbo / High-Velocity Low Curve';
      curveArchetypeDesc = 'Very lean spell profile built for multi-spelling on early turns and fast starts.';
    } else if (avgMvNoLands <= 3.05) {
      curveArchetype = 'Optimized Midrange';
      curveArchetypeDesc = 'Sweet-spot Commander curve with strong Turns 1–3 setup and reliable late-game punch.';
    } else if (avgMvNoLands <= 3.65) {
      curveArchetype = 'Value / Ramp Heavy';
      curveArchetypeDesc = 'Higher average mana value that relies on hitting land drops and ramp to take over midgame.';
    } else {
      curveArchetype = 'Top-Heavy / Battlecruiser';
      curveArchetypeDesc = 'High density of expensive spells — vulnerable to mana screw and slow starts without heavy ramp.';
    }
  } else {
    if (avgMvNoLands <= 2.05) {
      curveArchetype = 'Aggro / Low-to-the-Ground';
      curveArchetypeDesc = 'Built to deploy threats on Turns 1–3 and close the game before opponents stabilize.';
    } else if (avgMvNoLands <= 2.75) {
      curveArchetype = 'Tempo / Midrange';
      curveArchetypeDesc = 'Balanced curve with efficient early interaction and resilient 3–4 MV threats.';
    } else if (avgMvNoLands <= 3.4) {
      curveArchetype = 'Control / Ramp';
      curveArchetypeDesc = 'Slower curve focused on sweepers, card advantage, and high-impact late-game finishers.';
    } else {
      curveArchetype = 'Top-Heavy Constructed';
      curveArchetypeDesc = 'Unusually heavy curve for a 60-card deck — risk of getting run over before stabilizing.';
    }
  }

  // Frank Karsten recommended land formula (only <=2 MV direct cantrips & ramp reduce land needs)
  const effectiveLandCount = round1(landCount + mdfcLandCount * 0.7);
  const cheapCantripOrRampCount =
    cheapRampCount +
    pureDrawCards
      .filter(c => Number(c.cmc || 0) <= 2)
      .reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);

  let recommendedLandsIdeal: number;
  let recommendedLandsMin: number;
  let recommendedLandsMax: number;

  if (isCommander) {
    // Frank Karsten 99-card formula: 31.42 + 3.13 * avgMV - 0.28 * cheapRampDraw
    const rawIdeal = 31.42 + 3.13 * (avgMvNoLands || 3.0) - 0.28 * Math.min(18, cheapCantripOrRampCount);
    recommendedLandsIdeal = Math.max(30, Math.min(42, Math.round(rawIdeal)));
    recommendedLandsMin = Math.max(29, recommendedLandsIdeal - 2);
    recommendedLandsMax = Math.min(43, recommendedLandsIdeal + 2);
  } else {
    // Frank Karsten 60-card formula: 19.59 + 1.90 * avgMV - 0.28 * cheapCantrips
    const scaleFactor = Math.max(60, activeCardCount) / 60;
    const rawIdeal = (19.59 + 1.9 * (avgMvNoLands || 2.5) - 0.28 * Math.min(12, cheapCantripOrRampCount)) * scaleFactor;
    recommendedLandsIdeal = Math.max(18, Math.min(Math.round(28 * scaleFactor), Math.round(rawIdeal)));
    recommendedLandsMin = Math.max(17, recommendedLandsIdeal - 2);
    recommendedLandsMax = recommendedLandsIdeal + 2;
  }

  const landDelta = round1(effectiveLandCount - recommendedLandsIdeal);
  const tappedLandPct = landCount > 0 ? Math.round((alwaysTappedLandCount / landCount) * 100) : 0;

  // Exact Hypergeometric Hand & Turn-by-Turn Probabilities
  const landsInLib = Math.round(effectiveLandCount);
  const openingHandKeepablePct =
    activeCardCount >= 7 ? round1(hypergeometricRange(librarySize, landsInLib, 7, 2, 4) * 100) : 0;
  const manaScrewRiskPct =
    activeCardCount >= 7 ? round1(hypergeometricRange(librarySize, landsInLib, 7, 0, 1) * 100) : 0;
  const manaFloodRiskPct =
    activeCardCount >= 7 ? round1(hypergeometricRange(librarySize, landsInLib, 7, 5, 7) * 100) : 0;

  // Chance to have at least one 0-2 MV playable nonland spell by Turn 2 (opening 7 + 1 draw = 8 cards)
  const earlyActionPct =
    activeCardCount >= 8 ? round1(hypergeometricRange(librarySize, earlyActionCardsInLibrary, 8, 1, 8) * 100) : 0;

  // Turn-by-turn land drop odds (assuming 1st draw on Turn 1 in Commander / on the play in 60-card)
  const drawBonus = isCommander ? 1 : 0;
  const turnDropOdds: TurnDropProbability[] = [2, 3, 4, 5].map(turn => {
    const cardsSeen = Math.min(librarySize, 7 + (turn - 1) + drawBonus);
    const hitLandDropPct = round1(hypergeometricRange(librarySize, landsInLib, cardsSeen, turn, cardsSeen) * 100);
    // Count lands + <=2 MV ramp for effective mana available on curve
    const manaPlusRamp = Math.min(librarySize, landsInLib + cheapRampCount);
    const hitManaWithRampPct = round1(hypergeometricRange(librarySize, manaPlusRamp, cardsSeen, turn, cardsSeen) * 100);
    return { turn, cardsSeen, hitLandDropPct, hitManaWithRampPct };
  });

  // Commander on-curve odds
  const primaryCommander = commanders[0] || null;
  let commanderName: string | null = null;
  let commanderMv: number | null = null;
  let commanderOnCurvePct: number | null = null;
  if (isCommander && primaryCommander) {
    commanderName = primaryCommander.name;
    commanderMv = Math.max(1, Math.round(Number(primaryCommander.cmc || 0)));
    const cardsSeenByCmd = Math.min(librarySize, 7 + commanderMv); // Commander free T1 draw
    const helpfulRamp = rampCards
      .filter(c => Number(c.cmc || 0) < commanderMv!)
      .reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
    const effectiveManaPool = Math.min(librarySize, landsInLib + helpfulRamp);
    commanderOnCurvePct = round1(
      hypergeometricRange(librarySize, effectiveManaPool, cardsSeenByCmd, commanderMv, cardsSeenByCmd) * 100
    );
  }

  // Color Pips vs Mana Sources (W, U, B, R, G, C)
  const totalColoredPips = colorPips.W + colorPips.U + colorPips.B + colorPips.R + colorPips.G;
  const totalColoredSources = colorSources.W + colorSources.U + colorSources.B + colorSources.R + colorSources.G;
  const colorMetrics: ColorManaMetric[] = (['W', 'U', 'B', 'R', 'G', 'C'] as const).map(col => {
    const pips = colorPips[col];
    const sources = Math.round(colorSources[col]);
    const dbl = doublePipEarly[col];

    if (col === 'C') {
      return {
        color: 'C',
        name: COLOR_NAMES.C,
        pips,
        pipSharePct: 0,
        sources,
        sourceSharePct: 0,
        recommendedSources: pips > 0 ? Math.max(8, Math.min(18, pips * 2)) : 0,
        doublePipEarlyCount: dbl,
        status: pips === 0 ? 'unused' : sources >= Math.max(8, pips * 2) ? 'balanced' : 'short',
        note:
          pips === 0
            ? 'No explicit {C} colorless pip costs'
            : sources >= Math.max(8, pips * 2)
              ? 'Adequate dedicated {C} mana sources'
              : `Need more dedicated {C} sources (${sources} vs ${Math.max(8, pips * 2)} rec.)`
      };
    }

    const pipSharePct = totalColoredPips > 0 ? Math.round((pips / totalColoredPips) * 100) : 0;
    const sourceSharePct = totalColoredSources > 0 ? Math.round((colorSources[col] / totalColoredSources) * 100) : 0;

    if (pips === 0 && sources === 0) {
      return {
        color: col,
        name: COLOR_NAMES[col],
        pips: 0,
        pipSharePct: 0,
        sources: 0,
        sourceSharePct: 0,
        recommendedSources: 0,
        doublePipEarlyCount: 0,
        status: 'unused',
        note: 'Not used in deck'
      };
    }

    // Frank Karsten inspired source target for this color
    const baseMin = isCommander ? 13 : 10;
    const proportional = Math.round((pipSharePct / 100) * Math.max(effectiveLandCount, recommendedLandsIdeal) * 1.15);
    const doublePipBonus = dbl > 0 ? (isCommander ? 5 : 4) : 0;
    const recommendedSources = pips > 0 ? Math.min(isCommander ? 36 : 24, Math.max(baseMin, proportional + doublePipBonus)) : 0;

    let status: ColorManaMetric['status'] = 'balanced';
    let note = 'Healthy source-to-pip balance';
    if (pips > 0 && (sources < recommendedSources - 3 || (pipSharePct - sourceSharePct >= 10 && sources < recommendedSources))) {
      status = 'short';
      const deficit = Math.max(2, recommendedSources - sources);
      note = `Short ~${deficit} ${COLOR_NAMES[col]} source${deficit === 1 ? '' : 's'} (${pipSharePct}% pips vs ${sourceSharePct}% sources${dbl > 0 ? `, ${dbl} early double-pip spell${dbl > 1 ? 's' : ''}` : ''})`;
    } else if (sourceSharePct - pipSharePct >= 14 && pips > 0) {
      status = 'surplus';
      note = `Heavy ${COLOR_NAMES[col]} mana (${sourceSharePct}% sources for ${pipSharePct}% pips) — room to rebalance`;
    } else if (pips === 0 && sources > 0) {
      status = 'surplus';
      note = `${sources} ${COLOR_NAMES[col]} source(s) with 0 ${COLOR_NAMES[col]} pips`;
    }

    return {
      color: col,
      name: COLOR_NAMES[col],
      pips,
      pipSharePct,
      sources,
      sourceSharePct,
      recommendedSources,
      doublePipEarlyCount: dbl,
      status,
      note
    };
  });

  // Deck Optimization Role Pillars
  const countQty = (arr: DeckCardItem[]) => arr.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
  const rampQty = countQty(rampCards);
  const pureDrawQty = countQty(pureDrawCards);
  const cheatAdvantageQty = countQty(cheatAdvantageCards);
  const drawQty = countQty(drawCards);
  const removalQty = countQty(removalCards);
  const wipeQty = countQty(wipeCards);
  const protectionQty = countQty(protectionCards);

  const drawDescriptionCommander =
    cheatAdvantageQty > 0
      ? `Includes ${pureDrawQty} direct draw + ${cheatAdvantageQty} Cascade / Discover / cheat-into-play card${cheatAdvantageQty === 1 ? '' : 's'} generating virtual card advantage.`
      : 'Card draw, impulse draw, Cascade, Discover, and free-cast engines that keep your gas flowing.';

  const drawDescription60 =
    cheatAdvantageQty > 0
      ? `Includes ${pureDrawQty} direct draw/cantrips + ${cheatAdvantageQty} Cascade / Discover / cheat-into-play card${cheatAdvantageQty === 1 ? '' : 's'}.`
      : 'Card draw, cantrips, Cascade, Discover, and free-cast value engines.';

  const pillars: DeckRolePillar[] = isCommander
    ? [
        {
          key: 'lands',
          label: 'Lands (+ MDFCs)',
          icon: '🏔️',
          count: Math.round(effectiveLandCount),
          targetMin: recommendedLandsMin,
          targetMax: recommendedLandsMax,
          status:
            effectiveLandCount < recommendedLandsMin
              ? 'low'
              : effectiveLandCount > recommendedLandsMax
                ? 'high'
                : 'optimal',
          description: `Recommended ${recommendedLandsMin}–${recommendedLandsMax} lands for an avg MV of ${avgMvNoLands}.`,
          cards: landCards
        },
        {
          key: 'ramp',
          label: 'Mana Ramp & Rocks',
          icon: '💎',
          count: rampQty,
          targetMin: 9,
          targetMax: 14,
          status: rampQty < 9 ? 'low' : rampQty > 15 ? 'high' : 'optimal',
          description: 'Artifacts, dorks, and land ramp that accelerate you ahead of curve.',
          cards: rampCards
        },
        {
          key: 'draw',
          label: cheatAdvantageQty > 0 ? 'Card Draw & Cheat Value' : 'Card Draw & Advantage',
          icon: '📚',
          count: drawQty,
          targetMin: 9,
          targetMax: 15,
          status: drawQty < 9 ? 'low' : drawQty > 18 ? 'high' : 'optimal',
          description: drawDescriptionCommander,
          cards: drawCards
        },
        {
          key: 'removal',
          label: 'Targeted Interaction',
          icon: '🎯',
          count: removalQty,
          targetMin: 8,
          targetMax: 14,
          status: removalQty < 8 ? 'low' : removalQty > 18 ? 'high' : 'optimal',
          description: 'Spot removal and counterspells to stop opponent threats and combos.',
          cards: removalCards
        },
        {
          key: 'wipes',
          label: 'Board Wipes',
          icon: '💥',
          count: wipeQty,
          targetMin: 2,
          targetMax: 5,
          status: wipeQty < 2 ? 'low' : wipeQty > 6 ? 'high' : 'optimal',
          description: 'Reset buttons when an opponent snowballs out of control.',
          cards: wipeCards
        },
        {
          key: 'protection',
          label: 'Protection & Recursion',
          icon: '🛡️',
          count: protectionQty,
          targetMin: 3,
          targetMax: 8,
          status: protectionQty < 3 ? 'low' : protectionQty > 10 ? 'high' : 'optimal',
          description: 'Protects your Commander/engines or recovers key pieces from the graveyard.',
          cards: protectionCards
        }
      ]
    : [
        {
          key: 'lands',
          label: 'Lands (+ MDFCs)',
          icon: '🏔️',
          count: Math.round(effectiveLandCount),
          targetMin: recommendedLandsMin,
          targetMax: recommendedLandsMax,
          status:
            effectiveLandCount < recommendedLandsMin
              ? 'low'
              : effectiveLandCount > recommendedLandsMax
                ? 'high'
                : 'optimal',
          description: `Recommended ${recommendedLandsMin}–${recommendedLandsMax} lands for a 60-card deck at ${avgMvNoLands} avg MV.`,
          cards: landCards
        },
        {
          key: 'draw',
          label: cheatAdvantageQty > 0 ? 'Card Advantage & Cheat Value' : 'Card Advantage / Cantrips',
          icon: '📚',
          count: drawQty,
          targetMin: 4,
          targetMax: 12,
          status: drawQty < 4 ? 'low' : drawQty > 16 ? 'high' : 'optimal',
          description: drawDescription60,
          cards: drawCards
        },
        {
          key: 'removal',
          label: 'Removal & Countermagic',
          icon: '🎯',
          count: removalQty,
          targetMin: 6,
          targetMax: 16,
          status: removalQty < 6 ? 'low' : removalQty > 20 ? 'high' : 'optimal',
          description: 'Efficient answers to disrupt opponents on early turns.',
          cards: removalCards
        },
        {
          key: 'ramp',
          label: 'Ramp / Acceleration',
          icon: '💎',
          count: rampQty,
          targetMin: 0,
          targetMax: 8,
          status: 'optimal',
          description: 'Optional early mana acceleration depending on archetype.',
          cards: rampCards
        }
      ];

  // Diagnostics: Possible Downfalls & Strengths + Score calculation
  const diagnostics: ManaDiagnosticItem[] = [];
  let score = 100;

  if (activeCardCount < (isCommander ? 30 : 20)) {
    score = 50;
    diagnostics.push({
      id: 'incomplete_deck',
      severity: 'tip',
      title: 'Deck Still in Early Construction',
      detail: `Only ${activeCardCount} active card(s) added so far. Mana probabilities and curve health become most accurate as you approach ${isCommander ? '100' : '60'} cards.`,
      recommendation: `Continue adding cards toward ${isCommander ? '100' : '60'} — aim for roughly ${recommendedLandsIdeal} lands and a smooth peak around 2–3 MV.`
    });
  } else {
    // 1. Land count check
    if (effectiveLandCount < recommendedLandsMin - 3) {
      score -= 24;
      diagnostics.push({
        id: 'severe_land_shortage',
        severity: 'critical',
        title: `Severe Land Shortage (${landCount} Lands vs. ${recommendedLandsMin}–${recommendedLandsMax} Ideal)`,
        detail: `Your opening-hand mana screw risk is ${manaScrewRiskPct}% (0–1 lands), and your odds of hitting Turn 4 land drop are only ${turnDropOdds.find(t => t.turn === 4)?.hitLandDropPct ?? 0}%. You will frequently stall on 2–3 lands.`,
        recommendation: `Add ${Math.max(3, Math.round(recommendedLandsIdeal - effectiveLandCount))} lands (or MDFC spell-lands) or lower your average mana value below ${round1(Math.max(2.2, avgMvNoLands - 0.5))}.`
      });
    } else if (effectiveLandCount < recommendedLandsMin) {
      score -= 12;
      diagnostics.push({
        id: 'light_lands',
        severity: 'warning',
        title: `Slightly Light on Lands (${landCount} Lands, Recommended ${recommendedLandsMin}–${recommendedLandsMax})`,
        detail: `You have a ${manaScrewRiskPct}% chance of a 0–1 land opener. Missing your Turn 3–4 land drop will slow down your gameplan.`,
        recommendation: `Add ${Math.max(1, Math.round(recommendedLandsIdeal - effectiveLandCount))}–${Math.max(2, Math.round(recommendedLandsIdeal - effectiveLandCount) + 1)} lands or swap 2 high-cost spells for 2-mana ramp / MDFC lands.`
      });
    } else if (effectiveLandCount > recommendedLandsMax + 3) {
      score -= 16;
      diagnostics.push({
        id: 'heavy_land_flood',
        severity: 'warning',
        title: `High Mana Flood Risk (${landCount} Lands vs. ${recommendedLandsMin}–${recommendedLandsMax} Ideal)`,
        detail: `You have a ${manaFloodRiskPct}% chance of drawing 5+ lands in your opening 7 and will frequently topdeck lands late game.`,
        recommendation: `Cut ${Math.round(effectiveLandCount - recommendedLandsIdeal)} lands for card draw, utility spells, or modal double-faced cards (unless this is a dedicated Landfall deck).`
      });
    } else if (effectiveLandCount > recommendedLandsMax) {
      score -= 6;
      diagnostics.push({
        id: 'slightly_high_lands',
        severity: 'tip',
        title: `Slightly Above Ideal Land Count (${landCount} Lands)`,
        detail: `Flood risk is ${manaFloodRiskPct}%. Great for landfall or big-mana strategies, slightly heavy for streamlined midrange.`,
        recommendation: `Consider swapping ${Math.round(effectiveLandCount - recommendedLandsMax)} basic/tap lands for utility lands, cycling lands, or card draw.`
      });
    } else {
      diagnostics.push({
        id: 'lands_sweet_spot',
        severity: 'strength',
        title: `Land Count Right in the Sweet Spot (${landCount}${mdfcLandCount > 0 ? ` + ${mdfcLandCount} MDFC` : ''})`,
        detail: `${openingHandKeepablePct}% chance of a keepable 2–4 land opening hand with balanced screw (${manaScrewRiskPct}%) and flood (${manaFloodRiskPct}%) risk.`,
        recommendation: 'Keep this land ratio as you make final card swaps.'
      });
    }

    // 2. Top-heavy curve downfall (softened when deck runs strong Cascade/Discover/Cheat-Into-Play engines)
    const cheatCurveOffset = cheatAdvantageQty >= 5 ? 6 : cheatAdvantageQty >= 3 ? 3 : 0;
    const highThresholdPct = (isCommander ? 26 : 16) + cheatCurveOffset;
    if (highCurvePct > highThresholdPct + 10) {
      score -= cheatAdvantageQty >= 5 ? 12 : 18;
      diagnostics.push({
        id: 'very_top_heavy',
        severity: 'critical',
        title: `Top-Heavy Mana Curve (${highCurveCount} Spells at 5+ MV — ${highCurvePct}%)`,
        detail: `With an average non-land mana value of ${avgMvNoLands}${cheatAdvantageQty > 0 ? ` (even factoring in ${cheatAdvantageQty} Cascade/Discover/cheat-into-play card${cheatAdvantageQty === 1 ? '' : 's'})` : ''}, opening hands can still clog up with uncastable 5–7+ MV spells early.`,
        recommendation: `Trim ${Math.max(3, Math.round((highCurvePct - highThresholdPct) * nonLandSpellCount / 100))} expensive 5+ MV cards and replace them with 1–3 MV ramp, draw, or interaction.`
      });
    } else if (highCurvePct > highThresholdPct) {
      score -= cheatAdvantageQty >= 5 ? 5 : 9;
      diagnostics.push({
        id: 'top_heavy',
        severity: 'warning',
        title: `Curve Leans Top-Heavy (${highCurveCount} Spells at 5+ MV — ${highCurvePct}%)`,
        detail: `A large late-game package (Avg MV ${avgMvNoLands}) can cause clunky hands if your ramp${cheatAdvantageQty > 0 ? ' or free-cast engines get' : ' gets'} disrupted.`,
        recommendation: `Make sure every 6+ MV card truly wins the game or swings the board; replace weaker top-end cards with 2 MV plays.`
      });
    }

    if (cheatAdvantageQty >= 3) {
      diagnostics.push({
        id: 'cheat_cascade_engine',
        severity: 'strength',
        title: `Cascade / Discover / Cheat-Into-Play Advantage (${cheatAdvantageQty} Card${cheatAdvantageQty === 1 ? '' : 's'})`,
        detail: `Your deck includes ${cheatAdvantageQty} card${cheatAdvantageQty === 1 ? '' : 's'} that cascade, discover, or cheat spells/permanents onto the battlefield for free—counted toward Card Draw & Advantage (${drawQty} total) and helping offset higher mana values.`,
        recommendation: 'Pair these free-cast triggers with reliable early ramp and top-deck manipulation so every trigger hits high-impact value.'
      });
    }

    // 3. Dead early turns downfall
    const minLowCount = isCommander ? 15 : 14;
    if (lowCurveCount < minLowCount) {
      score -= 14;
      diagnostics.push({
        id: 'slow_early_game',
        severity: 'warning',
        title: `Weak Early-Game Presence (Only ${lowCurveCount} Plays at 0–2 MV)`,
        detail: `Your odds of having a Turn 1–2 non-land play are ${earlyActionPct}%. Doing nothing on Turns 1–2 lets opponents build insurmountable leads.`,
        recommendation: `Add ${minLowCount - lowCurveCount + 3} efficient 1–2 MV cards (ramp rocks, dorks, cantrips, or cheap removal) so you impact the board early.`
      });
    } else if (earlyActionPct >= 85) {
      diagnostics.push({
        id: 'strong_early_game',
        severity: 'strength',
        title: `Consistent Early-Game Action (${earlyActionPct}% Turn 1–2 Play Rate)`,
        detail: `${lowCurveCount} spells at 0–2 MV ensure you actively develop your board or ramp almost every single game.`,
        recommendation: 'Great early velocity — pair this with card draw so you don’t empty your hand too fast.'
      });
    }

    // 4. Single-slot bottleneck / logjam check
    const bottleneckBucket = buckets.find(
      b => (b.bucket === '3' || b.bucket === '4' || b.bucket === '5') && b.pctOfSpells >= 34 && b.total >= 12
    );
    if (bottleneckBucket) {
      score -= 8;
      diagnostics.push({
        id: 'curve_bottleneck',
        severity: 'warning',
        title: `${bottleneckBucket.label} Bottleneck (${bottleneckBucket.total} Cards — ${bottleneckBucket.pctOfSpells}% of Spells)`,
        detail: `Clustering over a third of your spells at ${bottleneckBucket.label} forces single-spell turns and leaves mana wasted in the midgame.`,
        recommendation: `Shift 3–5 cards from ${bottleneckBucket.label} down to 1–2 MV so you can double-spell smoothly on Turns 4–5.`
      });
    }

    // 5. Tapped lands tempo downfall
    if (tappedLandPct >= 38 && alwaysTappedLandCount >= 8) {
      score -= 12;
      diagnostics.push({
        id: 'too_many_tapped_lands',
        severity: 'warning',
        title: `Slow Mana Base (${alwaysTappedLandCount} Always-Tapped Lands — ${tappedLandPct}%)`,
        detail: `Running ${tappedLandPct}% guaranteed-tapped lands puts your entire deck effectively one full turn behind opponents.`,
        recommendation: `Upgrade 4–6 always-tapped lands to Pain lands, Check lands, Bond/Crowd lands, Shock lands, or Basics to play on curve.`
      });
    } else if (landCount >= 20 && tappedLandPct <= 15) {
      diagnostics.push({
        id: 'fast_manabase',
        severity: 'strength',
        title: `Crisp Untapped Mana Base (${untappedLandCount + conditionalUntapLandCount}/${landCount} Untapped/Conditional)`,
        detail: `Only ${alwaysTappedLandCount} always-tapped land(s) (${tappedLandPct}%), letting you curve out without tempo loss.`,
        recommendation: 'Your land tempo is well-tuned.'
      });
    }

    // 6. Color balance / pip shortage downfalls
    const shortColors = colorMetrics.filter(c => c.status === 'short');
    for (const sc of shortColors) {
      score -= 10;
      diagnostics.push({
        id: `color_short_${sc.color}`,
        severity: 'warning',
        title: `${sc.name} Mana Source Shortage (${sc.sources} Sources vs. ${sc.recommendedSources} Rec.)`,
        detail: `${sc.name} accounts for ${sc.pipSharePct}% of your colored pips (${sc.pips} pips${sc.doublePipEarlyCount > 0 ? `, including ${sc.doublePipEarlyCount} early double-pip spell(s)` : ''}), but only ${sc.sourceSharePct}% of your mana sources.`,
        recommendation: `Add ${Math.max(2, sc.recommendedSources - sc.sources)} more ${sc.name}-producing dual lands, fetches, or signets to avoid color screw.`
      });
    }

    // 7. Commander role pillars downfalls
    if (isCommander) {
      if (rampQty < 7) {
        score -= 8;
        diagnostics.push({
          id: 'low_ramp',
          severity: 'warning',
          title: `Low Mana Ramp Density (${rampQty} Detected, Target 9–12)`,
          detail: 'Without consistent early ramp, slower Commander tables will out-resource you by Turn 4–5.',
          recommendation: 'Add 2-mana rocks (Arcane Signet, Talismans, Signets) or green land ramp (Nature’s Lore, Three Visits, Rampant Growth).'
        });
      }
      if (drawQty < 7) {
        score -= 8;
        diagnostics.push({
          id: 'low_draw',
          severity: 'warning',
          title: `Low Card Draw Density (${drawQty} Detected, Target 9–12)`,
          detail: 'Running out of cards in hand is the #1 cause of stalling out and missing mid-game land drops.',
          recommendation: 'Add repeatable draw engines or burst card draw so you keep hitting lands and threats every turn.'
        });
      }
      if (removalQty < 6) {
        score -= 5;
        diagnostics.push({
          id: 'low_removal',
          severity: 'tip',
          title: `Light on Interaction (${removalQty} Removal/Counters Detected)`,
          detail: 'With few instant-speed answers, opposing Commanders and combos can run unchecked.',
          recommendation: 'Aim for 8–12 pieces of efficient 1–3 MV spot removal or countermagic plus 2–4 board wipes.'
        });
      }
    }
  }

  score = Math.max(15, Math.min(100, Math.round(score)));

  let grade: DeckManaOptimizationReport['grade'] = 'B';
  let gradeLabel = 'Solid & Playable';
  let gradeColor: DeckManaOptimizationReport['gradeColor'] = 'sky';
  let verdict = 'Your mana curve and land base are functional with a few clear tuning opportunities.';

  if (score >= 92) {
    grade = 'S';
    gradeLabel = 'Tournament-Tuned Mana';
    gradeColor = 'emerald';
    verdict = 'Exceptional curve smoothness, land ratio, and color consistency — this deck will curve out cleanly game after game.';
  } else if (score >= 82) {
    grade = 'A';
    gradeLabel = 'Well-Optimized Curve';
    gradeColor = 'emerald';
    verdict = 'Strong mana foundation with reliable opening hands and very few dead draws.';
  } else if (score >= 70) {
    grade = 'B';
    gradeLabel = 'Playable • Minor Tuning Needed';
    gradeColor = 'sky';
    verdict = 'Plays smoothly most games, though addressing 1–2 curve or color-source warnings will noticeably boost consistency.';
  } else if (score >= 56) {
    grade = 'C';
    gradeLabel = 'Inconsistent Mana Curve';
    gradeColor = 'amber';
    verdict = 'Expect noticeable mana screw, color stumble, or clunky opening hands until land count or curve shape is adjusted.';
  } else if (score >= 42) {
    grade = 'D';
    gradeLabel = 'High Risk of Stalling';
    gradeColor = 'orange';
    verdict = 'Significant structural mana downfalls detected — prioritize fixing land count, early plays, or color sources first.';
  } else {
    grade = 'F';
    gradeLabel = 'Critical Mana Issues';
    gradeColor = 'rose';
    verdict = 'Severe mana-base or curve breakdown — this deck will struggle to cast spells reliably without major land/curve revisions.';
  }

  // Sort diagnostics: critical -> warning -> tip -> strength
  const sevOrder = { critical: 0, warning: 1, tip: 2, strength: 3 };
  diagnostics.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);

  return {
    format,
    isCommander,
    librarySize,
    activeCardCount,
    nonLandSpellCount,
    landCount,
    mdfcLandCount,
    effectiveLandCount,
    basicLandCount,
    nonBasicLandCount,
    alwaysTappedLandCount,
    conditionalUntapLandCount,
    untappedLandCount,
    tappedLandPct,
    recommendedLandsMin,
    recommendedLandsMax,
    recommendedLandsIdeal,
    landDelta,
    avgMvNoLands,
    avgMvWithLands,
    medianMv,
    peakBucket,
    peakBucketCount,
    totalManaValue: round1(totalManaValue),
    lowCurveCount,
    midCurveCount,
    highCurveCount,
    lowCurvePct,
    midCurvePct,
    highCurvePct,
    curveArchetype,
    curveArchetypeDesc,
    buckets,
    openingHandKeepablePct,
    manaScrewRiskPct,
    manaFloodRiskPct,
    earlyActionPct,
    turnDropOdds,
    commanderName,
    commanderMv,
    commanderOnCurvePct,
    pureDrawCount: pureDrawQty,
    cheatAdvantageCount: cheatAdvantageQty,
    colorMetrics,
    pillars,
    diagnostics,
    score,
    grade,
    gradeLabel,
    gradeColor,
    verdict
  };
}
