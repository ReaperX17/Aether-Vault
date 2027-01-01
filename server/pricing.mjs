import { db, upsertCardCache, onCardCacheUpsert } from './db.mjs';

const SCRYFALL_HEADERS = {
  'User-Agent': 'AetherVaultMTGDeckbuilder/1.0',
  'Accept': 'application/json'
};

// Global import progress state so the frontend can poll real-time progress during 9k+ card uploads
export const importProgressState = {
  active: false,
  phase: 'idle',
  processedBatches: 0,
  totalBatches: 0,
  resolvedCards: 0,
  totalRows: 0,
  message: ''
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Fetch a Scryfall endpoint with automatic retry on 429 (Rate Limit) or transient 5xx errors
 */
async function fetchScryfallWithRetry(url, options = {}, maxRetries = 4, timeoutMs = 10000) {
  let attempt = 0;
  while (attempt <= maxRetries) {
    try {
      const fetchOpts = {
        ...options,
        headers: { ...SCRYFALL_HEADERS, ...(options.headers || {}) }
      };
      if (!fetchOpts.signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        fetchOpts.signal = AbortSignal.timeout(timeoutMs);
      }
      const res = await fetch(url, fetchOpts);

      if (res.status === 429 || res.status >= 500) {
        attempt++;
        if (attempt > maxRetries) return res;
        const retryAfter = Number(res.headers.get('retry-after')) || 0;
        const waitMs =
          retryAfter > 0
            ? Math.min(2500, retryAfter * 1000)
            : Math.min(2000, (maxRetries <= 1 ? 250 : 500) * Math.pow(2, attempt - 1));
        await sleep(waitMs);
        continue;
      }

      return res;
    } catch (err) {
      attempt++;
      if (attempt > maxRetries) throw err;
      await sleep(maxRetries <= 1 ? 200 : 400 * attempt);
    }
  }
  return null;
}

// Reusable prepared statements for fast normalization of 1,000+ printings
const stmtCkNonFoil = db.prepare(
  `SELECT price_retail, price_buy, qty_retail, ck_url FROM ck_prices WHERE scryfall_id = ? AND is_foil = 0`
);
const stmtCkFoil = db.prepare(
  `SELECT price_retail, price_buy, qty_retail, ck_url FROM ck_prices WHERE scryfall_id = ? AND is_foil = 1`
);
const stmtExistingCache = db.prepare(
  `SELECT ck_retail_nonfoil, ck_retail_foil, ck_buylist_nonfoil, ck_buylist_foil, ck_qty_nonfoil, ck_qty_foil, cardkingdom_url FROM cards_cache WHERE scryfall_id = ?`
);

// In-memory TTL caches for instant repeat card searches & printings lookups
const searchCacheMap = new Map();
const inFlightSearchMap = new Map();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const printingsCacheMap = new Map();
const inFlightPrintingsMap = new Map();
const PRINTINGS_CACHE_TTL_MS = 30 * 60 * 1000;

// In-memory deduplicated local card catalog (~8k unique cards) for sub-1ms instant autocomplete
let localCatalogList = null;
let localCatalogByLowerName = null;

function ensureLocalCatalogLoaded() {
  if (localCatalogList) return localCatalogList;
  const rows = db.prepare(`
    SELECT
      scryfall_id, oracle_id, name, set_code, set_name, collector_number,
      mana_cost, cmc, type_line, oracle_text, colors, color_identity, rarity,
      image_normal, image_small, image_art_crop,
      tcg_usd, tcg_usd_foil, tcg_usd_etched, tcgplayer_id, tcgplayer_url, cardkingdom_url,
      ck_retail_nonfoil, ck_retail_foil, ck_buylist_nonfoil, ck_buylist_foil,
      ck_qty_nonfoil, ck_qty_foil, produced_mana, power, toughness, keywords
    FROM cards_cache
    ORDER BY (image_small IS NOT NULL) DESC, COALESCE(tcg_usd, 0) DESC
  `).all();

  const byName = new Map();
  const list = [];
  for (const r of rows) {
    const rawName = String(r.name || '').trim();
    if (!rawName) continue;
    const lowerName = rawName.toLowerCase();
    if (byName.has(lowerName)) continue;
    const frontName = lowerName.includes('//') ? lowerName.split('//')[0].trim() : lowerName;
    const card = hydrateCardRow(r);
    const entry = { lowerName, frontName, len: lowerName.length, price: Number(card.tcg_usd || 0), card };
    byName.set(lowerName, entry);
    list.push(entry);
  }
  localCatalogByLowerName = byName;
  localCatalogList = list;
  return localCatalogList;
}

// Pre-warm the in-memory card catalog shortly after startup so even the very first search is ~1.5ms
setTimeout(() => {
  try {
    ensureLocalCatalogLoaded();
  } catch {
    // ignore
  }
}, 1200).unref();

function indexCardsInLocalCatalog(cards) {
  if (!localCatalogList || !localCatalogByLowerName || !Array.isArray(cards)) return;
  for (const card of cards) {
    if (!card || !card.name) continue;
    const lowerName = card.name.toLowerCase();
    const frontName = lowerName.includes('//') ? lowerName.split('//')[0].trim() : lowerName;
    const existing = localCatalogByLowerName.get(lowerName);
    if (!existing) {
      const entry = { lowerName, frontName, len: lowerName.length, price: Number(card.tcg_usd || 0), card };
      localCatalogByLowerName.set(lowerName, entry);
      localCatalogList.push(entry);
    } else if (!existing.card.image_small && card.image_small) {
      existing.card = card;
      existing.price = Number(card.tcg_usd || 0);
    }
  }
}

/**
 * Sub-1ms in-memory search over our local cached card catalog.
 * Powers instant dropdown feedback while optional live Scryfall enrichment runs in the background.
 */
export function searchLocalCatalogFast(query, limit = 30) {
  const trimmed = (query || '').trim();
  const maxItems = Math.max(10, Math.min(60, Number(limit) || 30));
  const catalog = ensureLocalCatalogLoaded();

  if (!trimmed) {
    const top = catalog.slice(0, maxItems).map(e => e.card);
    return { data: top, total_cards: catalog.length, has_more: catalog.length > top.length, source: 'local_cache' };
  }

  const qLower = trimmed.toLowerCase();
  const tokens = qLower.split(/\s+/).filter(Boolean);
  let wordBoundaryRegex = null;
  try {
    wordBoundaryRegex = new RegExp(`\\b${escapeRegex(qLower)}\\b`, 'i');
  } catch {
    wordBoundaryRegex = null;
  }

  const matches = [];
  for (let i = 0; i < catalog.length; i++) {
    const entry = catalog[i];
    const name = entry.lowerName;
    let ok = true;
    for (let t = 0; t < tokens.length; t++) {
      if (!name.includes(tokens[t])) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    let score = 4;
    if (name === qLower || entry.frontName === qLower) {
      score = 0;
    } else if (
      name.startsWith(qLower + ' ') ||
      name.startsWith(qLower + ',') ||
      name.startsWith(qLower + "'") ||
      name.startsWith(qLower + '-') ||
      entry.frontName.startsWith(qLower + ' ') ||
      entry.frontName.startsWith(qLower + ',')
    ) {
      score = 1;
    } else if (name.startsWith(qLower) || entry.frontName.startsWith(qLower)) {
      score = 2;
    } else if (wordBoundaryRegex && wordBoundaryRegex.test(name)) {
      score = 3;
    }

    matches.push({ entry, score });
  }

  matches.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.score <= 2 && a.entry.len !== b.entry.len) return a.entry.len - b.entry.len;
    if (b.entry.price !== a.entry.price) return b.entry.price - a.entry.price;
    return a.entry.lowerName.localeCompare(b.entry.lowerName);
  });

  const data = matches.slice(0, maxItems).map(m => m.entry.card);
  return {
    data,
    total_cards: matches.length,
    has_more: matches.length > data.length,
    source: 'local_cache'
  };
}

function buildNormalizedCardObject(raw, ckNonFoil, ckFoil, existing) {
  const face0 = raw.card_faces && raw.card_faces.length > 0 ? raw.card_faces[0] : null;
  const imageUris = raw.image_uris || (face0 && face0.image_uris) || {};

  const tcgUsd = raw.prices?.usd ? parseFloat(raw.prices.usd) : null;
  const tcgUsdFoil = raw.prices?.usd_foil ? parseFloat(raw.prices.usd_foil) : null;
  const tcgUsdEtched = raw.prices?.usd_etched ? parseFloat(raw.prices.usd_etched) : null;

  const ckRetailNonFoil = ckNonFoil?.price_retail ?? existing?.ck_retail_nonfoil ?? (tcgUsd ? roundPrice(Math.max(0.35, tcgUsd * 1.18)) : null);
  const ckRetailFoil = ckFoil?.price_retail ?? existing?.ck_retail_foil ?? (tcgUsdFoil ? roundPrice(Math.max(0.49, tcgUsdFoil * 1.20)) : null);
  const ckBuylistNonFoil = ckNonFoil?.price_buy ?? existing?.ck_buylist_nonfoil ?? (tcgUsd ? roundPrice(tcgUsd * 0.62) : null);
  const ckBuylistFoil = ckFoil?.price_buy ?? existing?.ck_buylist_foil ?? (tcgUsdFoil ? roundPrice(tcgUsdFoil * 0.60) : null);

  const ckUrl = ckNonFoil?.ck_url
    ? `https://www.cardkingdom.com/${ckNonFoil.ck_url.replace(/^\//, '')}`
    : (raw.purchase_uris?.cardkingdom || existing?.cardkingdom_url || `https://www.cardkingdom.com/catalog/search?search=header&filter%5Bname%5D=${encodeURIComponent(raw.name)}`);

  const tcgUrl = raw.purchase_uris?.tcgplayer
    || (raw.tcgplayer_id ? `https://www.tcgplayer.com/product/${raw.tcgplayer_id}` : `https://www.tcgplayer.com/search/magic/product?q=${encodeURIComponent(raw.name)}`);

  const manaCost = raw.mana_cost || (face0 ? face0.mana_cost : '') || '';
  const oracleText = raw.oracle_text || (raw.card_faces ? raw.card_faces.map(f => `${f.name}: ${f.oracle_text || ''}`).join('\n---\n') : '');
  const colors = raw.colors || (face0 && face0.colors) || [];

  return {
    scryfall_id: raw.id,
    oracle_id: raw.oracle_id || null,
    name: raw.name,
    set_code: raw.set || '',
    set_name: raw.set_name || '',
    collector_number: raw.collector_number || '',
    mana_cost: manaCost,
    cmc: typeof raw.cmc === 'number' ? raw.cmc : 0,
    type_line: raw.type_line || '',
    oracle_text: oracleText,
    colors,
    color_identity: raw.color_identity || [],
    rarity: raw.rarity || 'common',
    image_normal: imageUris.normal || imageUris.large || null,
    image_small: imageUris.small || imageUris.normal || null,
    image_art_crop: imageUris.art_crop || imageUris.normal || null,
    tcg_usd: tcgUsd,
    tcg_usd_foil: tcgUsdFoil,
    tcg_usd_etched: tcgUsdEtched,
    tcgplayer_id: raw.tcgplayer_id || null,
    tcgplayer_url: tcgUrl,
    cardkingdom_url: ckUrl,
    ck_retail_nonfoil: ckRetailNonFoil,
    ck_retail_foil: ckRetailFoil,
    ck_buylist_nonfoil: ckBuylistNonFoil,
    ck_buylist_foil: ckBuylistFoil,
    ck_qty_nonfoil: ckNonFoil?.qty_retail ?? existing?.ck_qty_nonfoil ?? null,
    ck_qty_foil: ckFoil?.qty_retail ?? existing?.ck_qty_foil ?? null,
    legalities: raw.legalities || {},
    produced_mana: raw.produced_mana || [],
    power: raw.power || (face0 && face0.power) || null,
    toughness: raw.toughness || (face0 && face0.toughness) || null,
    keywords: raw.keywords || [],
    game_changer: Boolean(raw.game_changer)
  };
}

/**
 * Normalize a single raw Scryfall card object.
 */
export function normalizeScryfallCard(raw) {
  const ckNonFoil = stmtCkNonFoil.get(raw.id);
  const ckFoil = stmtCkFoil.get(raw.id);
  const existing = stmtExistingCache.get(raw.id);
  return buildNormalizedCardObject(raw, ckNonFoil, ckFoil, existing);
}

/**
 * Batch-normalize an array of Scryfall cards using 2 chunked IN(...) SQLite queries
 * instead of 3*N individual queries (up to 50x faster on large searches & basic land printings!).
 */
function normalizeScryfallCardsBatch(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const ckNonFoilMap = new Map();
  const ckFoilMap = new Map();
  const existingMap = new Map();

  const ids = rawList.map(r => r && r.id).filter(Boolean);
  const CHUNK_SIZE = 350;
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const ckRows = db
      .prepare(`SELECT scryfall_id, is_foil, price_retail, price_buy, qty_retail, ck_url FROM ck_prices WHERE scryfall_id IN (${placeholders})`)
      .all(...chunk);
    for (const r of ckRows) {
      if (Number(r.is_foil) === 1) ckFoilMap.set(r.scryfall_id, r);
      else ckNonFoilMap.set(r.scryfall_id, r);
    }

    const exRows = db
      .prepare(`SELECT scryfall_id, ck_retail_nonfoil, ck_retail_foil, ck_buylist_nonfoil, ck_buylist_foil, ck_qty_nonfoil, ck_qty_foil, cardkingdom_url FROM cards_cache WHERE scryfall_id IN (${placeholders})`)
      .all(...chunk);
    for (const r of exRows) {
      existingMap.set(r.scryfall_id, r);
    }
  }

  return rawList.map(raw =>
    buildNormalizedCardObject(
      raw,
      ckNonFoilMap.get(raw.id),
      ckFoilMap.get(raw.id),
      existingMap.get(raw.id)
    )
  );
}

function roundPrice(val) {
  return Math.round(val * 100) / 100;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAdvancedScryfallSyntax(query) {
  return /[=:<>()!"]|\bOR\b|^-/.test(query);
}

/**
 * Score how well a card name matches a user's search query.
 * Lower score = higher relevance (0 = exact match, 1 = whole-word prefix, 2 = starts-with, 3 = whole word inside name, 4 = substring, 5 = other).
 */
function scoreCardNameMatch(cardName, queryLower, wordBoundaryRegex) {
  const nameLower = String(cardName || '').toLowerCase();
  const frontFace = nameLower.includes('//') ? nameLower.split('//')[0].trim() : nameLower;

  if (nameLower === queryLower || frontFace === queryLower) return 0;
  if (
    nameLower.startsWith(queryLower + ' ') ||
    nameLower.startsWith(queryLower + ',') ||
    nameLower.startsWith(queryLower + "'") ||
    nameLower.startsWith(queryLower + '-') ||
    frontFace.startsWith(queryLower + ' ') ||
    frontFace.startsWith(queryLower + ',')
  ) {
    return 1;
  }
  if (nameLower.startsWith(queryLower) || frontFace.startsWith(queryLower)) return 2;
  if (wordBoundaryRegex && wordBoundaryRegex.test(nameLower)) return 3;
  if (nameLower.includes(queryLower)) return 4;
  return 5;
}

function rankRawCardsByQuery(rawCards, query) {
  const qLower = query.trim().toLowerCase();
  let wordBoundaryRegex = null;
  try {
    wordBoundaryRegex = new RegExp(`\\b${escapeRegex(qLower)}\\b`, 'i');
  } catch {
    wordBoundaryRegex = null;
  }

  return [...rawCards].sort((a, b) => {
    const scoreA = scoreCardNameMatch(a.name, qLower, wordBoundaryRegex);
    const scoreB = scoreCardNameMatch(b.name, qLower, wordBoundaryRegex);
    if (scoreA !== scoreB) return scoreA - scoreB;

    // Within the same relevance tier, prefer more-played cards (lower edhrec_rank) and shorter/cleaner names
    const rankA = typeof a.edhrec_rank === 'number' ? a.edhrec_rank : 999999;
    const rankB = typeof b.edhrec_rank === 'number' ? b.edhrec_rank : 999999;
    if (scoreA <= 2) {
      // For exact/prefix matches, shorter names (like "Island", "Island Sanctuary") or higher popularity feel most natural
      const lenDiff = String(a.name || '').length - String(b.name || '').length;
      if (rankA !== rankB && Math.abs(lenDiff) <= 12) return rankA - rankB;
      if (lenDiff !== 0) return lenDiff;
    } else if (rankA !== rankB) {
      return rankA - rankB;
    }
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

function batchUpsertCards(cards) {
  if (!cards || cards.length === 0) return;
  try {
    db.exec('BEGIN TRANSACTION');
    for (const c of cards) {
      upsertCardCache(c);
    }
    db.exec('COMMIT');
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
  }
}

// Coalesced idle background SQLite cache writer so disk fsync NEVER blocks active search keystrokes
const pendingCacheWrites = new Map();
let pendingCacheFlushTimer = null;

function flushPendingCacheWrites() {
  pendingCacheFlushTimer = null;
  if (pendingCacheWrites.size === 0) return;
  const batch = Array.from(pendingCacheWrites.values());
  pendingCacheWrites.clear();
  batchUpsertCards(batch);
}

function batchUpsertCardsDeferred(cards) {
  if (!cards || cards.length === 0) return;
  indexCardsInLocalCatalog(cards);
  for (const c of cards) {
    if (c && c.scryfall_id) {
      pendingCacheWrites.set(c.scryfall_id, c);
    }
  }
  if (pendingCacheFlushTimer) {
    clearTimeout(pendingCacheFlushTimer);
  }
  // Flush 2 seconds after search/printings activity pauses (or immediately if queue grows large)
  if (pendingCacheWrites.size >= 250) {
    setImmediate(flushPendingCacheWrites);
  } else {
    pendingCacheFlushTimer = setTimeout(flushPendingCacheWrites, 2000);
    if (typeof pendingCacheFlushTimer.unref === 'function') {
      pendingCacheFlushTimer.unref();
    }
  }
}

// Reusable prepared statements for fast offline/local SQLite fallback search
const stmtLocalTopCards = db.prepare(`SELECT * FROM cards_cache ORDER BY COALESCE(tcg_usd, 0) DESC LIMIT 40`);
const stmtLocalSearchCards = db.prepare(`
  SELECT * FROM cards_cache
  WHERE LOWER(name) = LOWER(?) OR LOWER(name) LIKE LOWER(?) OR LOWER(name) LIKE LOWER(?)
  ORDER BY
    CASE
      WHEN LOWER(name) = LOWER(?) THEN 0
      WHEN LOWER(name) LIKE LOWER(?) THEN 1
      ELSE 2
    END,
    LENGTH(name) ASC,
    COALESCE(tcg_usd, 0) DESC
  LIMIT 180
`);

/**
 * Search Scryfall API with smart relevance ranking (exact match & prefix matches ALWAYS at top!),
 * single-request efficiency (avoiding 429 stalls), non-blocking SQLite caching, and offline fallback.
 */
export async function searchScryfallCards(query, page = 1, limit = 50, options = {}) {
  const trimmed = (query || '').trim();
  const maxItems = Math.max(10, Math.min(60, Number(limit) || 50));
  const localOnly = Boolean(options && options.localOnly);
  if (!trimmed) {
    return searchLocalCatalogFast('', maxItems);
  }

  const isAdvanced = isAdvancedScryfallSyntax(trimmed);
  if (localOnly && !isAdvanced && page === 1) {
    return searchLocalCatalogFast(trimmed, maxItems);
  }

  const cacheKey = `${trimmed.toLowerCase()}::p${page}::l${maxItems}`;
  const cached = searchCacheMap.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL_MS) {
    return cached.value;
  }

  if (inFlightSearchMap.has(cacheKey)) {
    return inFlightSearchMap.get(cacheKey);
  }

  const runLiveSearch = (async () => {
    try {
      let rawPool = [];
      let totalCards = 0;
      let hasMore = false;

      if (!isAdvanced && page === 1) {
        const words = trimmed
          .split(/\s+/)
          .map(w => w.replace(/"/g, '').trim())
          .filter(Boolean);
        const nameQuery = words
          .map(w => (/^[a-z0-9'-]+$/i.test(w) ? `name:${w}` : `name:"${w}"`))
          .join(' ');

        const searchUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(nameQuery)}&order=edhrec&page=1`;
        const searchRes = await fetchScryfallWithRetry(searchUrl, {}, 1, 4500).catch(() => null);

        let exactCard = null;
        if (searchRes && searchRes.ok) {
          const json = await searchRes.json();
          rawPool = Array.isArray(json.data) ? json.data : [];
          totalCards = json.total_cards || rawPool.length;
          hasMore = Boolean(json.has_more);

          // ONLY call /cards/named?exact if page 1 overflowed (175+ matches) AND exact match wasn't already returned
          const qLower = trimmed.toLowerCase();
          const alreadyHasExact = rawPool.some(item => {
            const n = String(item?.name || '').toLowerCase();
            const front = n.includes('//') ? n.split('//')[0].trim() : n;
            return n === qLower || front === qLower;
          });
          if (hasMore && !alreadyHasExact && trimmed.length >= 2) {
            const exactUrl = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(trimmed)}`;
            const exactRes = await fetchScryfallWithRetry(exactUrl, {}, 0, 2500).catch(() => null);
            if (exactRes && exactRes.ok) {
              exactCard = await exactRes.json().catch(() => null);
            }
          }
        } else if (searchRes && searchRes.status === 404) {
          const fallbackUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(trimmed)}&order=edhrec&page=1`;
          const fbRes = await fetchScryfallWithRetry(fallbackUrl, {}, 0, 3500).catch(() => null);
          if (fbRes && fbRes.ok) {
            const json = await fbRes.json();
            rawPool = Array.isArray(json.data) ? json.data : [];
            totalCards = json.total_cards || rawPool.length;
            hasMore = Boolean(json.has_more);
          } else {
            const emptyPayload = { data: [], total_cards: 0, has_more: false, source: 'scryfall_live' };
            searchCacheMap.set(cacheKey, { ts: Date.now(), value: emptyPayload });
            return emptyPayload;
          }
        }

        const seenNames = new Set();
        const deduped = [];
        if (exactCard && exactCard.id && exactCard.name) {
          seenNames.add(exactCard.name.toLowerCase());
          deduped.push(exactCard);
        }
        for (const item of rawPool) {
          if (!item || !item.id || !item.name) continue;
          const lname = item.name.toLowerCase();
          if (seenNames.has(lname)) continue;
          seenNames.add(lname);
          deduped.push(item);
        }

        if (deduped.length > 0) {
          const ranked = rankRawCardsByQuery(deduped, trimmed);
          const topRaw = ranked.slice(0, maxItems);
          const normalizedCards = normalizeScryfallCardsBatch(topRaw);
          batchUpsertCardsDeferred(normalizedCards);

          const resultPayload = {
            data: normalizedCards,
            total_cards: Math.max(totalCards, normalizedCards.length),
            has_more: hasMore,
            source: 'scryfall_live'
          };
          if (searchCacheMap.size > 300) {
            const firstKey = searchCacheMap.keys().next().value;
            searchCacheMap.delete(firstKey);
          }
          searchCacheMap.set(cacheKey, { ts: Date.now(), value: resultPayload });
          return resultPayload;
        }
      } else {
        const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(trimmed)}&page=${page}`;
        const res = await fetchScryfallWithRetry(url, {}, 1, 5000);
        if (res && res.ok) {
          const json = await res.json();
          const topRaw = (json.data || []).slice(0, maxItems);
          const normalizedCards = normalizeScryfallCardsBatch(topRaw);
          batchUpsertCardsDeferred(normalizedCards);

          const resultPayload = {
            data: normalizedCards,
            total_cards: json.total_cards || normalizedCards.length,
            has_more: Boolean(json.has_more),
            source: 'scryfall_live'
          };
          if (searchCacheMap.size > 300) {
            const firstKey = searchCacheMap.keys().next().value;
            searchCacheMap.delete(firstKey);
          }
          searchCacheMap.set(cacheKey, { ts: Date.now(), value: resultPayload });
          return resultPayload;
        } else if (res && res.status === 404) {
          return { data: [], total_cards: 0, has_more: false, source: 'scryfall_live' };
        }
      }
    } catch {
      // Fallback to fast local catalog if offline
    }

    return searchLocalCatalogFast(trimmed, maxItems);
  })();

  inFlightSearchMap.set(cacheKey, runLiveSearch);
  try {
    return await runLiveSearch;
  } finally {
    inFlightSearchMap.delete(cacheKey);
  }
}

/**
 * Fetch ALL printings & variations of a card by name from Scryfall.
 * Fetches page 1 first, then fetches remaining pages in parallel batches of 3 (4x faster for basic lands!),
 * caches in memory for 30 minutes, and writes to SQLite asynchronously so response returns immediately.
 */
export async function getCardPrintings(cardName) {
  const cleanTarget = String(cardName || '').trim();
  if (!cleanTarget) return [];
  const cacheKey = cleanTarget.toLowerCase();

  const cached = printingsCacheMap.get(cacheKey);
  if (cached && Date.now() - cached.ts < PRINTINGS_CACHE_TTL_MS) {
    return cached.data;
  }

  if (inFlightPrintingsMap.has(cacheKey)) {
    return inFlightPrintingsMap.get(cacheKey);
  }

  const fetchPromise = (async () => {
    const fetchAllPagesForQuery = async (exactName) => {
      const q = `!"${exactName}"`;
      const baseUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released&include_variations=true`;
      const firstRes = await fetchScryfallWithRetry(`${baseUrl}&page=1`, {}, 2, 6000);
      if (!firstRes || !firstRes.ok) return null;

      const firstJson = await firstRes.json();
      const allRaw = Array.isArray(firstJson.data) ? [...firstJson.data] : [];
      if (!firstJson.has_more || allRaw.length === 0) {
        return allRaw;
      }

      const pageSize = allRaw.length || 175;
      const totalCards = Number(firstJson.total_cards || pageSize);
      const totalPages = Math.min(15, Math.ceil(totalCards / pageSize));

      // Fetch remaining pages in parallel batches of 3 (respects Scryfall 10 req/s limit while 3-4x faster!)
      for (let p = 2; p <= totalPages; p += 3) {
        const batchPages = [];
        for (let bp = p; bp < p + 3 && bp <= totalPages; bp++) {
          batchPages.push(bp);
        }
        const batchResults = await Promise.all(
          batchPages.map(async pageNum => {
            try {
              const r = await fetchScryfallWithRetry(`${baseUrl}&page=${pageNum}`, {}, 1, 6000);
              if (!r || !r.ok) return [];
              const j = await r.json();
              return Array.isArray(j.data) ? j.data : [];
            } catch {
              return [];
            }
          })
        );
        for (const chunk of batchResults) {
          if (chunk.length > 0) allRaw.push(...chunk);
        }
        if (p + 3 <= totalPages) {
          await sleep(50);
        }
      }
      return allRaw;
    };

    try {
      let allRaw = await fetchAllPagesForQuery(cleanTarget);
      if ((!allRaw || allRaw.length === 0) && cleanTarget.includes('//')) {
        const frontFace = cleanCardNameForLookup(cleanTarget);
        if (frontFace && frontFace.toLowerCase() !== cleanTarget.toLowerCase()) {
          allRaw = await fetchAllPagesForQuery(frontFace);
        }
      }

      if (allRaw && allRaw.length > 0) {
        const seenIds = new Set();
        const uniqueRaw = [];
        for (const raw of allRaw) {
          if (!raw || !raw.id || seenIds.has(raw.id)) continue;
          seenIds.add(raw.id);
          uniqueRaw.push(raw);
        }
        const normalizedCards = normalizeScryfallCardsBatch(uniqueRaw);

        // Write to SQLite asynchronously when idle so the UI gets all printings immediately!
        batchUpsertCardsDeferred(normalizedCards);

        if (printingsCacheMap.size > 250) {
          const firstKey = printingsCacheMap.keys().next().value;
          printingsCacheMap.delete(firstKey);
        }
        printingsCacheMap.set(cacheKey, { ts: Date.now(), data: normalizedCards });
        return normalizedCards;
      }
    } catch (err) {
      console.error('[AetherVault] getCardPrintings error:', err?.message || err);
    }

    // Fallback to local SQLite cache if offline
    const rows = db.prepare(`SELECT * FROM cards_cache WHERE LOWER(name) = LOWER(?)`).all(cleanTarget);
    return rows.map(hydrateCardRow);
  })();

  inFlightPrintingsMap.set(cacheKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    inFlightPrintingsMap.delete(cacheKey);
  }
}

/**
 * Clean a card name for Scryfall /cards/collection lookup
 */
export function cleanCardNameForLookup(rawName = '') {
  let s = String(rawName || '').trim();
  // Remove foil/promo markers like (Foil), *F*, [Promo]
  s = s.replace(/\s*\((?:foil|etched|non-foil|promo|extended|borderless|retro|showcase).*?\)/gi, '');
  s = s.replace(/\s*\*[fe]\*/gi, '');
  // If double-faced "Front // Back", Scryfall /cards/collection accepts either exact or front face,
  // but front face is much more forgiving if back face has typos
  if (s.includes('//')) {
    s = s.split('//')[0].trim();
  }
  return s.trim();
}

/**
 * High-volume batch resolver for 9,000+ card imports:
 * 1. Deduplicates identifiers
 * 2. Skips cards already present in local SQLite cards_cache (unless forceRefresh = true)
 * 3. Throttles & retries on HTTP 429 so Scryfall never drops batches
 * 4. Automatically retries any set+collector_number misses by card name!
 */
export async function batchResolveScryfallCards(rawItems, { forceRefresh = false } = {}) {
  const results = [];
  const chunkSize = 75;

  // Map deduplicated primary lookup keys -> identifier object & fallback name
  const uniqueIdentMap = new Map();
  const identToFallbackName = new Map();

  const stmtById = db.prepare(`SELECT scryfall_id FROM cards_cache WHERE scryfall_id = ?`);
  const stmtBySetNum = db.prepare(`SELECT scryfall_id FROM cards_cache WHERE LOWER(set_code) = LOWER(?) AND LOWER(collector_number) = LOWER(?)`);
  const stmtByName = db.prepare(`SELECT scryfall_id FROM cards_cache WHERE LOWER(name) = LOWER(?) OR LOWER(name) LIKE LOWER(?) LIMIT 1`);

  for (const item of rawItems) {
    // Support both raw Scryfall identifier objects ({ id }, { set, collector_number }, { name })
    // and parsed import items ({ scryfall_id, set_code, collector_number, name })
    const scryfallId = (item.scryfall_id || item.id || '').trim();
    const setCode = (item.set_code || item.set || '').trim().toLowerCase();
    const collNum = String(item.collector_number || '').trim();
    const rawName = (item.name || '').trim();
    const cleanName = cleanCardNameForLookup(rawName);

    if (!forceRefresh) {
      if (scryfallId && /^[0-9a-f-]{36}$/i.test(scryfallId)) {
        if (stmtById.get(scryfallId)) continue;
      } else if (setCode && collNum) {
        if (stmtBySetNum.get(setCode, collNum)) continue;
        // Also check stripped leading zeros
        const stripped = collNum.replace(/^0+/, '');
        if (stripped && stmtBySetNum.get(setCode, stripped)) continue;
      } else if (cleanName) {
        if (stmtByName.get(cleanName, `${cleanName} //%`)) continue;
      }
    }

    if (scryfallId && /^[0-9a-f-]{36}$/i.test(scryfallId)) {
      const key = `id:${scryfallId.toLowerCase()}`;
      if (!uniqueIdentMap.has(key)) {
        uniqueIdentMap.set(key, { id: scryfallId.toLowerCase() });
        if (cleanName) identToFallbackName.set(key, cleanName);
      }
    } else if (setCode && collNum) {
      const cleanSet = setCode.replace(/[^a-z0-9]/g, '');
      const strippedNum = collNum.replace(/^0+(?=\d)/, '');
      if (cleanSet && strippedNum) {
        const key = `set:${cleanSet}:${strippedNum.toLowerCase()}`;
        if (!uniqueIdentMap.has(key)) {
          uniqueIdentMap.set(key, { set: cleanSet, collector_number: strippedNum });
          if (cleanName) identToFallbackName.set(key, cleanName);
        }
      } else if (cleanName) {
        const key = `name:${cleanName.toLowerCase()}`;
        if (!uniqueIdentMap.has(key)) {
          uniqueIdentMap.set(key, { name: cleanName });
        }
      }
    } else if (cleanName) {
      const key = `name:${cleanName.toLowerCase()}`;
      if (!uniqueIdentMap.has(key)) {
        uniqueIdentMap.set(key, { name: cleanName });
      }
    }
  }

  const identifiers = Array.from(uniqueIdentMap.values());
  const totalBatches = Math.ceil(identifiers.length / chunkSize);

  importProgressState.phase = 'resolving_scryfall';
  importProgressState.totalBatches = totalBatches;
  importProgressState.processedBatches = 0;

  const fallbackNamesToRetry = new Set();

  for (let i = 0; i < identifiers.length; i += chunkSize) {
    const chunk = identifiers.slice(i, i + chunkSize);
    importProgressState.processedBatches = Math.floor(i / chunkSize) + 1;
    importProgressState.message = `Fetching Scryfall batch ${importProgressState.processedBatches} of ${totalBatches} (${results.length} unique cards cached)...`;

    try {
      const res = await fetchScryfallWithRetry('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk })
      });

      if (res && res.ok) {
        const json = await res.json();
        const foundList = json.data || [];

        db.exec('BEGIN TRANSACTION');
        try {
          for (const raw of foundList) {
            const normalized = normalizeScryfallCard(raw);
            upsertCardCache(normalized);
            results.push(normalized);
          }
          db.exec('COMMIT');
        } catch (txErr) {
          db.exec('ROLLBACK');
        }

        importProgressState.resolvedCards = results.length;

        // If any { set, collector_number } or { id } failed in this batch, queue its fallback card name!
        if (Array.isArray(json.not_found) && json.not_found.length > 0) {
          for (const nf of json.not_found) {
            if (nf.set && nf.collector_number) {
              const key = `set:${String(nf.set).toLowerCase()}:${String(nf.collector_number).toLowerCase()}`;
              const fbName = identToFallbackName.get(key);
              if (fbName) fallbackNamesToRetry.add(fbName);
            } else if (nf.id) {
              const key = `id:${String(nf.id).toLowerCase()}`;
              const fbName = identToFallbackName.get(key);
              if (fbName) fallbackNamesToRetry.add(fbName);
            }
          }
        }
      }
    } catch (err) {
      console.error('Batch resolve error:', err.message);
    }

    // Polite 75ms pacing between batches so Scryfall (~10 req/sec limit) never throttles us
    if (i + chunkSize < identifiers.length) {
      await sleep(75);
    }
  }

  // Retry any cards whose set+collector_number wasn't recognized by Scryfall using their card name
  const nameRetryList = Array.from(fallbackNamesToRetry)
    .filter(name => !stmtByName.get(name, `${name} //%`))
    .map(name => ({ name }));

  if (nameRetryList.length > 0) {
    const retryBatches = Math.ceil(nameRetryList.length / chunkSize);
    for (let i = 0; i < nameRetryList.length; i += chunkSize) {
      const chunk = nameRetryList.slice(i, i + chunkSize);
      importProgressState.message = `Retrying ${nameRetryList.length} alternate printings by card name (batch ${Math.floor(i / chunkSize) + 1}/${retryBatches})...`;

      try {
        const res = await fetchScryfallWithRetry('https://api.scryfall.com/cards/collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifiers: chunk })
        });
        if (res && res.ok) {
          const json = await res.json();
          db.exec('BEGIN TRANSACTION');
          try {
            for (const raw of (json.data || [])) {
              const normalized = normalizeScryfallCard(raw);
              upsertCardCache(normalized);
              results.push(normalized);
            }
            db.exec('COMMIT');
          } catch {
            db.exec('ROLLBACK');
          }
        }
      } catch {
        // ignore
      }

      if (i + chunkSize < nameRetryList.length) {
        await sleep(75);
      }
    }
  }

  return results;
}

/**
 * Refresh TCGplayer & Card Kingdom prices for cards currently in Inventory and Decks
 */
export async function refreshCollectionPrices(userId = null) {
  const rows = userId
    ? db.prepare(`
        SELECT DISTINCT scryfall_id, name, set_code, collector_number FROM (
          SELECT scryfall_id, name, set_code, collector_number FROM inventory WHERE user_id = ?
          UNION
          SELECT dc.scryfall_id, dc.name, '' as set_code, '' as collector_number
          FROM deck_cards dc
          JOIN decks d ON dc.deck_id = d.id
          WHERE COALESCE(d.user_id, 1) = ?
        )
      `).all(userId, userId)
    : db.prepare(`
        SELECT DISTINCT scryfall_id, name, set_code, collector_number FROM (
          SELECT scryfall_id, name, set_code, collector_number FROM inventory
          UNION
          SELECT scryfall_id, name, '' as set_code, '' as collector_number FROM deck_cards
        )
      `).all();

  const updated = await batchResolveScryfallCards(rows, { forceRefresh: true });

  db.exec(`
    UPDATE cards_cache
    SET
      ck_retail_nonfoil = COALESCE((SELECT price_retail FROM ck_prices WHERE ck_prices.scryfall_id = cards_cache.scryfall_id AND ck_prices.is_foil = 0), ck_retail_nonfoil),
      ck_buylist_nonfoil = COALESCE((SELECT price_buy FROM ck_prices WHERE ck_prices.scryfall_id = cards_cache.scryfall_id AND ck_prices.is_foil = 0), ck_buylist_nonfoil),
      ck_qty_nonfoil = COALESCE((SELECT qty_retail FROM ck_prices WHERE ck_prices.scryfall_id = cards_cache.scryfall_id AND ck_prices.is_foil = 0), ck_qty_nonfoil),
      ck_retail_foil = COALESCE((SELECT price_retail FROM ck_prices WHERE ck_prices.scryfall_id = cards_cache.scryfall_id AND ck_prices.is_foil = 1), ck_retail_foil),
      ck_buylist_foil = COALESCE((SELECT price_buy FROM ck_prices WHERE ck_prices.scryfall_id = cards_cache.scryfall_id AND ck_prices.is_foil = 1), ck_buylist_foil),
      ck_qty_foil = COALESCE((SELECT qty_retail FROM ck_prices WHERE ck_prices.scryfall_id = cards_cache.scryfall_id AND ck_prices.is_foil = 1), ck_qty_foil),
      updated_at = CURRENT_TIMESTAMP
  `);

  db.prepare(`
    INSERT INTO sync_meta (key, value, updated_at)
    VALUES ('last_price_refresh', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `).run(new Date().toISOString());

  return { updatedCount: updated.length, timestamp: new Date().toISOString() };
}

/**
 * Sync Card Kingdom API v2 Pricelist (https://api.cardkingdom.com/api/v2/pricelist)
 */
export async function syncCardKingdomPricelist() {
  const fetchOpts = {
    headers: {
      'User-Agent': 'AetherVaultMTGDeckbuilder/1.0',
      'Accept': 'application/json'
    }
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    fetchOpts.signal = AbortSignal.timeout(45000);
  }
  const res = await fetch('https://api.cardkingdom.com/api/v2/pricelist', fetchOpts);

  if (!res.ok) {
    throw new Error(`Card Kingdom API returned status ${res.status}`);
  }

  const json = await res.json();
  const list = json.data || [];

  const upsertCk = db.prepare(`
    INSERT INTO ck_prices (scryfall_id, is_foil, ck_id, price_retail, price_buy, qty_retail, qty_buy, ck_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(scryfall_id, is_foil) DO UPDATE SET
      ck_id = excluded.ck_id,
      price_retail = excluded.price_retail,
      price_buy = excluded.price_buy,
      qty_retail = excluded.qty_retail,
      qty_buy = excluded.qty_buy,
      ck_url = excluded.ck_url,
      updated_at = CURRENT_TIMESTAMP
  `);

  let matchedCount = 0;
  db.exec('BEGIN TRANSACTION');
  try {
    for (const item of list) {
      if (!item.scryfall_id) continue;
      const isFoil = item.is_foil === 'true' || item.is_foil === true ? 1 : 0;
      const retail = item.price_retail ? parseFloat(item.price_retail) : null;
      const buy = item.price_buy ? parseFloat(item.price_buy) : null;
      upsertCk.run(
        item.scryfall_id,
        isFoil,
        item.id || null,
        retail,
        buy,
        item.qty_retail ?? 0,
        item.qty_buying ?? 0,
        item.url || null
      );
      matchedCount++;
    }

    db.exec(`
      UPDATE cards_cache
      SET
        ck_retail_nonfoil = COALESCE(ck.price_retail, cards_cache.ck_retail_nonfoil),
        ck_buylist_nonfoil = COALESCE(ck.price_buy, cards_cache.ck_buylist_nonfoil),
        ck_qty_nonfoil = COALESCE(ck.qty_retail, cards_cache.ck_qty_nonfoil),
        updated_at = CURRENT_TIMESTAMP
      FROM ck_prices ck
      WHERE ck.scryfall_id = cards_cache.scryfall_id AND ck.is_foil = 0;

      UPDATE cards_cache
      SET
        ck_retail_foil = COALESCE(ck.price_retail, cards_cache.ck_retail_foil),
        ck_buylist_foil = COALESCE(ck.price_buy, cards_cache.ck_buylist_foil),
        ck_qty_foil = COALESCE(ck.qty_retail, cards_cache.ck_qty_foil),
        updated_at = CURRENT_TIMESTAMP
      FROM ck_prices ck
      WHERE ck.scryfall_id = cards_cache.scryfall_id AND ck.is_foil = 1;
    `);

    db.prepare(`
      INSERT INTO sync_meta (key, value, updated_at)
      VALUES ('ck_pricelist_sync', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).run(JSON.stringify({ count: matchedCount, timestamp: new Date().toISOString() }));

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { syncedRecords: matchedCount, timestamp: new Date().toISOString() };
}

// =========================================================================
// MOBILE CAMERA CARD SCANNER — OCR FUZZY MATCHING + SET/COLLECTOR LOCK-ON
// =========================================================================
let knownSetCodesCache = null;

function getKnownSetCodes() {
  if (knownSetCodesCache) return knownSetCodesCache;
  const rows = db.prepare(`SELECT DISTINCT LOWER(set_code) as sc FROM cards_cache WHERE set_code IS NOT NULL AND set_code != ''`).all();
  knownSetCodesCache = new Set(rows.map(r => r.sc).filter(Boolean));
  return knownSetCodesCache;
}

const COLLECTOR_NOISE_CODES = new Set([
  'en', 'jp', 'de', 'fr', 'it', 'es', 'pt', 'ru', 'ko', 'zhs', 'zht',
  'tm', 'llc', 'wotc', 'the', 'and', 'for', 'mtg', 'pro', 'art', 'num', 'set'
]);

function parseCollectorText(rawCollector = '', explicitSetCode = '', explicitCollectorNumber = '') {
  const knownSets = getKnownSetCodes();
  const cleanRaw = String(rawCollector || '').replace(/[|•·★☆*©®™]/g, ' ').trim();

  let setCode = String(explicitSetCode || '').trim().toLowerCase();
  let collectorNumber = String(explicitCollectorNumber || '').trim();

  if (!collectorNumber && cleanRaw) {
    // Matches "0190/274", "410", "0025", "133a"
    const fracMatch = cleanRaw.match(/\b0*(\d{1,4}[a-z]?)\s*\/\s*\d{2,4}\b/i);
    if (fracMatch) {
      collectorNumber = fracMatch[1].toLowerCase();
    } else {
      const numMatches = cleanRaw.match(/\b0*(\d{1,4}[a-z]?)\b/gi) || [];
      // Pick the most plausible collector number (avoid years like 1993-2030)
      for (const m of numMatches) {
        const stripped = m.replace(/^0+(?=\d)/, '').toLowerCase();
        const asInt = parseInt(stripped, 10);
        if (asInt >= 1993 && asInt <= 2035) continue;
        if (asInt > 0 && asInt <= 2500) {
          collectorNumber = stripped;
          break;
        }
      }
    }
  }

  if (!setCode && cleanRaw) {
    const tokens = cleanRaw.match(/\b[A-Za-z0-9]{3,5}\b/g) || [];
    // Pass 1: exact match against known MTG set codes in SQLite cache
    for (const tok of tokens) {
      const low = tok.toLowerCase();
      if (COLLECTOR_NOISE_CODES.has(low)) continue;
      if (/^\d+$/.test(low)) continue;
      if (knownSets.has(low)) {
        setCode = low;
        break;
      }
    }
    // Pass 2: uppercase 3-letter set code appearing right before EN/JP/DE/FR/etc.
    if (!setCode) {
      const langNeighbor = cleanRaw.match(/\b([A-Z0-9]{3,4})\s+(?:EN|JP|DE|FR|IT|ES|PT)\b/);
      if (langNeighbor && !COLLECTOR_NOISE_CODES.has(langNeighbor[1].toLowerCase()) && !/^\d+$/.test(langNeighbor[1])) {
        setCode = langNeighbor[1].toLowerCase();
      }
    }
  }

  return { setCode, collectorNumber };
}

function cleanOcrTitle(raw = '') {
  let s = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–]/g, '-')
    .replace(/\|/g, 'l')
    .replace(/\{[^}]*\}/g, ' ')
    // Strip trailing mana cost symbols / digits / icons that bleed into the right edge of the title crop
    .replace(/[\s©®™@#§¤°•·*+=<>[\]()]+$/g, '')
    .replace(/\s+[0-9WUBRGCOQ@©®()]{1,5}$/g, '')
    .replace(/^[^A-Za-z0-9']+/, '')
    .replace(/[^A-Za-z0-9',\-!& /]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // If multiple lines snuck in, prefer longest reasonable card-name-like segment
  if (s.length > 52) {
    s = s.slice(0, 52).trim();
  }
  return s;
}

function levenshteinBounded(a, b, maxDist = 6) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function stripNamePunctuation(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/[',\-!.:"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeTitleSimilarity(queryLower, targetLower, { strict = true } = {}) {
  if (!queryLower || !targetLower) return 0;
  if (queryLower === targetLower) return 1.0;

  const targetFront = targetLower.includes('//') ? targetLower.split('//')[0].trim() : targetLower;
  if (queryLower === targetFront) return 0.99;

  const qNorm = stripNamePunctuation(queryLower);
  const tNorm = stripNamePunctuation(targetFront);
  if (!qNorm || !tNorm) return 0;
  if (qNorm === tNorm) return 0.99;

  // For very short OCR strings (<= 4 chars), strict camera mode requires exact match
  // so keyboard keys / noise ("shft", "ctrl", "alt", "es", "fi") NEVER fuzzy-match short MTG cards ("Sift", "Opt", "Hex", "Fire")
  if (strict && qNorm.length <= 4) {
    return 0;
  }

  let best = 0;
  const minLen = Math.min(qNorm.length, tNorm.length);
  const maxLen = Math.max(qNorm.length, tNorm.length);
  const lenRatio = minLen / Math.max(1, maxLen);

  // Prefix / substring matching: require substantial length coverage in strict mode
  if (tNorm.startsWith(qNorm)) {
    if (!strict) {
      best = Math.max(best, 0.72 + lenRatio * 0.24);
    } else if (qNorm.length >= 5 && lenRatio >= 0.68) {
      best = Math.max(best, lenRatio * 0.94);
    }
  }
  if (qNorm.length >= 5 && (tNorm.includes(qNorm) || qNorm.includes(tNorm))) {
    if (!strict) {
      best = Math.max(best, 0.64 + lenRatio * 0.24);
    } else if (lenRatio >= 0.72) {
      best = Math.max(best, lenRatio * 0.9);
    }
  }

  // Word-token overlap (weighted by character coverage so single words like "Shift" don't match "Reality Shift")
  const qWords = qNorm.split(/\s+/).filter(w => w.length >= 2);
  const tWords = tNorm.split(/\s+/).filter(w => w.length >= 2);
  if (qWords.length > 0 && tWords.length > 0 && (!strict || lenRatio >= 0.62)) {
    let matchedWeight = 0;
    for (const qw of qWords) {
      let wBest = 0;
      for (const tw of tWords) {
        if (qw === tw) {
          wBest = 1;
          break;
        }
        if (!strict && (tw.startsWith(qw) || qw.startsWith(tw))) {
          wBest = Math.max(wBest, 0.8);
        } else if (Math.abs(qw.length - tw.length) <= 2 && qw.length >= 4 && tw.length >= 4) {
          const maxWordDist = qw.length >= 7 ? 2 : 1;
          const d = levenshteinBounded(qw, tw, maxWordDist);
          if (d <= maxWordDist) {
            wBest = Math.max(wBest, 1 - d / Math.max(qw.length, tw.length));
          }
        }
      }
      matchedWeight += wBest;
    }
    const tokenScore = matchedWeight / Math.max(qWords.length, tWords.length);
    const coverageScaled = strict ? tokenScore * (0.45 + 0.55 * lenRatio) : tokenScore;
    best = Math.max(best, coverageScaled * 0.94);
  }

  // Whole-string Levenshtein similarity
  const maxAllowed = strict
    ? qNorm.length <= 6
      ? 1
      : Math.min(4, Math.max(1, Math.floor(maxLen * 0.26)))
    : Math.min(6, Math.max(2, Math.floor(maxLen * 0.42)));
  const dist = levenshteinBounded(qNorm, tNorm, maxAllowed);
  if (dist <= maxAllowed) {
    best = Math.max(best, 1 - dist / Math.max(1, maxLen));
  }

  return best;
}

async function lookupExactPrinting(setCode, collectorNumber) {
  if (!setCode || !collectorNumber) return null;
  const cleanSet = setCode.toLowerCase();
  const rawNum = collectorNumber.toLowerCase();
  const strippedNum = rawNum.replace(/^0+(?=\d)/, '');

  const cached = db
    .prepare(`
      SELECT * FROM cards_cache
      WHERE LOWER(set_code) = ? AND (LOWER(collector_number) = ? OR LOWER(collector_number) = ?)
      LIMIT 1
    `)
    .get(cleanSet, rawNum, strippedNum);
  if (cached) {
    return hydrateCardRow(cached);
  }

  const url = `https://api.scryfall.com/cards/${encodeURIComponent(cleanSet)}/${encodeURIComponent(strippedNum)}`;
  const res = await fetchScryfallWithRetry(url, {}, 0, 3500).catch(() => null);
  if (res && res.ok) {
    const raw = await res.json().catch(() => null);
    if (raw && raw.id) {
      const normalized = normalizeScryfallCard(raw);
      batchUpsertCardsDeferred([normalized]);
      return normalized;
    }
  }
  return null;
}

async function tryGeminiVisionRead(imageBase64) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !imageBase64) return null;
  try {
    const cleanedB64 = String(imageBase64).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(8000)
          : undefined,
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: 'Check if this image contains an actual physical Magic: The Gathering card (NOT a keyboard, desk mat, mouse pad, table, monitor, or other object). Return ONLY valid JSON: {"is_mtg_card": boolean, "name": string, "set_code": string, "collector_number": string}. If it is NOT a Magic: The Gathering card, set is_mtg_card to false and leave name empty.'
                },
                {
                  inline_data: {
                    mime_type: 'image/jpeg',
                    data: cleanedB64
                  }
                }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0
          }
        })
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const txt = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(txt);
    if (parsed && parsed.is_mtg_card === false) {
      return { isNotCard: true, name: '', set_code: '', collector_number: '' };
    }
    if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
      return {
        isNotCard: false,
        name: parsed.name.trim(),
        set_code: String(parsed.set_code || '').trim().toLowerCase(),
        collector_number: String(parsed.collector_number || '').trim()
      };
    }
  } catch {
    // Fall back silently to free built-in OCR matcher
  }
  return null;
}

const TYPE_LINE_NOISE = new Set([
  'creature', 'legendary creature', 'artifact', 'legendary artifact', 'enchantment',
  'legendary enchantment', 'instant', 'sorcery', 'planeswalker', 'legendary planeswalker',
  'land', 'basic land', 'legendary land', 'artifact creature', 'enchantment creature',
  'tribal instant', 'tribal sorcery', 'kindred instant', 'kindred sorcery', 'battle'
]);

// Standalone keyboard / desk / hardware tokens that must NEVER be treated as an MTG card name
const NON_CARD_NOISE_LINES = new Set([
  'esc', 'escape', 'tab', 'caps', 'caps lock', 'capslock', 'shift', 'ctrl', 'control',
  'alt', 'fn', 'win', 'cmd', 'command', 'option', 'enter', 'return', 'backspace',
  'space', 'spacebar', 'del', 'delete', 'ins', 'insert', 'home', 'end', 'pgup', 'pgdn',
  'page up', 'page down', 'prtsc', 'prt sc', 'print screen', 'scrlk', 'scroll lock',
  'pause', 'break', 'num', 'num lock', 'numlock', 'menu', 'clear', 'lock', 'scroll',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
  'qwerty', 'qwert', 'asdf', 'asdfg', 'zxcv', 'zxcvb',
  'logitech', 'corsair', 'razer', 'steelseries', 'hyperx', 'keychron', 'glorious',
  'asus', 'rog', 'dell', 'lenovo', 'apple', 'microsoft', 'windows', 'nvidia', 'amd',
  'intel', 'gaming', 'rgb', 'usb', 'hdmi', 'wifi', 'bluetooth', 'ultra pro', 'dragon shield'
]);

function isKeyboardOrGarbageLine(cleaned) {
  const low = cleaned.toLowerCase().trim();
  if (!low) return true;
  if (NON_CARD_NOISE_LINES.has(low)) return true;

  // Reject pure numbers / symbols (e.g. "12345", "1 2 3 4")
  const alphaCount = (low.match(/[a-z]/g) || []).length;
  if (alphaCount < 3) return true;

  // Reject keyboard rows: mostly 1-2 char isolated tokens like "Q W E R T Y", "F1 F2 F3", "A S D F"
  const tokens = low.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const shortOrKeyTokens = tokens.filter(
      t => t.length <= 2 || /^f\d{1,2}$/.test(t) || /^\d+$/.test(t) || NON_CARD_NOISE_LINES.has(t)
    );
    if (shortOrKeyTokens.length / tokens.length >= 0.65) return true;
  }

  // Reject lines containing multiple digits mixed into non-card text (keyboards, serial numbers, product codes)
  const digitCount = (low.match(/\d/g) || []).length;
  if (digitCount >= 3 && digitCount / Math.max(1, alphaCount + digitCount) >= 0.35) return true;

  return false;
}

/**
 * Match a scanned MTG card using OCR title text, multiple candidate lines, bottom-left collector info,
 * and optional Gemini Vision boost.
 * Enforces strict non-card rejection for live camera scans so keyboards, desk mats, and random objects
 * return an error instead of bogus card suggestions.
 */
export async function matchCardFromOcr({
  rawTitle = '',
  rawLines = [],
  rawCollector = '',
  setCode: explicitSetCode = '',
  collectorNumber: explicitCollectorNumber = '',
  imageBase64 = '',
  sensitivity = 'strict',
  ocrConfidence = null,
  isManualQuery = false
} = {}) {
  const strictMode = !isManualQuery;
  const minSimilarity = isManualQuery
    ? 0.42
    : sensitivity === 'strict'
      ? 0.80
      : sensitivity === 'normal'
        ? 0.74
        : 0.68;

  // Collect all plausible candidate title lines (from multi-pass OCR or single string)
  const rawLinePool = [
    ...(Array.isArray(rawLines) ? rawLines : []),
    ...String(rawTitle || '').split(/\r?\n/)
  ];
  const candidateTitles = [];
  const seenCleaned = new Set();
  for (const rl of rawLinePool) {
    const cleaned = cleanOcrTitle(rl);
    const low = cleaned.toLowerCase();
    if (cleaned.length < (isManualQuery ? 2 : 3)) continue;
    if (TYPE_LINE_NOISE.has(low)) continue;
    if (strictMode && isKeyboardOrGarbageLine(cleaned)) continue;
    if (seenCleaned.has(low)) continue;
    seenCleaned.add(low);
    candidateTitles.push(cleaned);
  }

  let cleanedTitle = candidateTitles[0] || (isManualQuery ? cleanOcrTitle(rawTitle) : '');
  let { setCode, collectorNumber } = parseCollectorText(rawCollector, explicitSetCode, explicitCollectorNumber);
  let matchSource = isManualQuery ? 'manual_search' : 'local_fuzzy';

  // Optional Gemini Vision boost if server has GEMINI_API_KEY configured and photo was supplied
  if (imageBase64 && process.env.GEMINI_API_KEY && !isManualQuery) {
    const vision = await tryGeminiVisionRead(imageBase64);
    if (vision?.isNotCard) {
      return {
        bestMatch: null,
        candidates: [],
        cleanedTitle: '',
        detectedSetCode: '',
        detectedCollectorNumber: '',
        confidence: 0,
        matchSource: 'rejected_not_card',
        rejected: true,
        error: 'Not a Magic card — place an MTG card inside the scanning frame.',
        visionEnabled: true
      };
    }
    if (vision?.name) {
      cleanedTitle = vision.name;
      if (!seenCleaned.has(vision.name.toLowerCase())) {
        candidateTitles.unshift(vision.name);
      }
      if (vision.set_code) setCode = vision.set_code;
      if (vision.collector_number) collectorNumber = vision.collector_number;
      matchSource = 'gemini_vision';
    }
  }

  // If live camera scan produced no valid card-like title lines (e.g., desk mat, blank table, keyboard keys), reject immediately!
  if (strictMode && candidateTitles.length === 0) {
    return {
      bestMatch: null,
      candidates: [],
      cleanedTitle: '',
      detectedSetCode: '',
      detectedCollectorNumber: '',
      confidence: 0,
      matchSource: 'rejected_not_card',
      rejected: true,
      error: 'No Magic card detected — place a card inside the frame (non-card object ignored).',
      visionEnabled: Boolean(process.env.GEMINI_API_KEY)
    };
  }

  // Reject very low OCR confidence noise on camera scans (unless Gemini Vision identified it)
  if (
    strictMode &&
    matchSource !== 'gemini_vision' &&
    typeof ocrConfidence === 'number' &&
    ocrConfidence > 0
  ) {
    const minOcr = sensitivity === 'strict' ? 50 : sensitivity === 'normal' ? 40 : 32;
    if (ocrConfidence < minOcr) {
      return {
        bestMatch: null,
        candidates: [],
        cleanedTitle: '',
        detectedSetCode: '',
        detectedCollectorNumber: '',
        confidence: 0,
        matchSource: 'rejected_low_ocr',
        rejected: true,
        error: 'No readable Magic card detected — hold a card steady and clear inside the frame.',
        visionEnabled: Boolean(process.env.GEMINI_API_KEY)
      };
    }
  }

  const candidates = [];
  const seenIds = new Set();
  const pushCandidate = (card, score) => {
    if (!card || !card.scryfall_id) return;
    if (score < minSimilarity) return;
    if (seenIds.has(card.scryfall_id)) {
      const existing = candidates.find(x => x.card.scryfall_id === card.scryfall_id);
      if (existing && score > existing.score) existing.score = score;
      return;
    }
    seenIds.add(card.scryfall_id);
    candidates.push({ card, score });
  };

  // Stage 1: Direct exact printing hit ONLY when corroborated by the card title (prevents keyboard "CMD 1" / "CON 1" false hits!)
  if (setCode && collectorNumber && (candidateTitles.length > 0 || isManualQuery)) {
    const exactPrint = await lookupExactPrinting(setCode, collectorNumber);
    if (exactPrint) {
      const bestLineSim =
        candidateTitles.length > 0
          ? Math.max(
              ...candidateTitles.map(t =>
                computeTitleSimilarity(t.toLowerCase(), String(exactPrint.name || '').toLowerCase(), {
                  strict: strictMode
                })
              )
            )
          : 0;
      if (bestLineSim >= (strictMode ? 0.65 : 0.35) || matchSource === 'gemini_vision') {
        pushCandidate(exactPrint, 0.99);
        cleanedTitle = exactPrint.name;
        matchSource = matchSource === 'gemini_vision' ? 'gemini_vision_exact' : 'collector_exact';
      }
    }
  }

  // Stage 2: Fast in-memory fuzzy match across candidate OCR lines against local catalog (<5ms)
  const queriesToTest = candidateTitles.slice(0, isManualQuery ? 4 : 3);
  if (queriesToTest.length > 0) {
    const catalog = ensureLocalCatalogLoaded();
    const bestByCardId = new Map();

    for (let li = 0; li < queriesToTest.length; li++) {
      const qLower = queriesToTest[li].toLowerCase();
      if (qLower.length < (isManualQuery ? 2 : 3)) continue;
      const lineBias = li === 0 ? 0.015 : 0;
      for (const entry of catalog) {
        const sim = computeTitleSimilarity(qLower, entry.lowerName, { strict: strictMode });
        if (sim >= minSimilarity) {
          const setBonus = setCode && String(entry.card.set_code || '').toLowerCase() === setCode ? 0.04 : 0;
          const total = Math.min(0.98, sim + setBonus + lineBias);
          const prev = bestByCardId.get(entry.card.scryfall_id);
          if (!prev || total > prev.score) {
            bestByCardId.set(entry.card.scryfall_id, {
              card: entry.card,
              score: total,
              matchedQuery: queriesToTest[li]
            });
          }
        }
      }
    }

    const scoredLocal = Array.from(bestByCardId.values()).sort((a, b) => b.score - a.score);
    if (scoredLocal.length > 0 && scoredLocal[0].matchedQuery) {
      cleanedTitle = scoredLocal[0].matchedQuery;
    }
    for (const item of scoredLocal.slice(0, 8)) {
      pushCandidate(item.card, item.score);
    }
  }

  // Stage 3: Live Scryfall lookup on top candidate line(s) — NEVER inflate similarity with artificial floors!
  const topScoreSoFar = candidates.length > 0 ? candidates[0].score : 0;
  const fuzzyQueries = queriesToTest.filter(q => q.length >= (isManualQuery ? 3 : 4)).slice(0, 2);
  if (fuzzyQueries.length > 0 && (topScoreSoFar < 0.90 || (setCode && matchSource !== 'collector_exact'))) {
    for (const fq of fuzzyQueries) {
      const fqLower = fq.toLowerCase();
      const fuzzyParams = new URLSearchParams({ fuzzy: fq });
      if (setCode) fuzzyParams.set('set', setCode);
      const fuzzyRes = await fetchScryfallWithRetry(
        `https://api.scryfall.com/cards/named?${fuzzyParams.toString()}`,
        {},
        0,
        3500
      ).catch(() => null);

      if (fuzzyRes && fuzzyRes.ok) {
        const raw = await fuzzyRes.json().catch(() => null);
        if (raw && raw.id) {
          const norm = normalizeScryfallCard(raw);
          const realSim = computeTitleSimilarity(fqLower, norm.name.toLowerCase(), { strict: strictMode });
          if (realSim >= minSimilarity) {
            batchUpsertCardsDeferred([norm]);
            const boosted = setCode && norm.set_code.toLowerCase() === setCode ? Math.min(0.98, realSim + 0.04) : realSim;
            pushCandidate(norm, boosted);
            if (matchSource === 'local_fuzzy') matchSource = 'scryfall_fuzzy';
            break;
          }
        }
      } else if (setCode) {
        // Retry without set restriction in case OCR misread the set code
        const retryRes = await fetchScryfallWithRetry(
          `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(fq)}`,
          {},
          0,
          3500
        ).catch(() => null);
        if (retryRes && retryRes.ok) {
          const raw = await retryRes.json().catch(() => null);
          if (raw && raw.id) {
            const norm = normalizeScryfallCard(raw);
            const realSim = computeTitleSimilarity(fqLower, norm.name.toLowerCase(), { strict: strictMode });
            if (realSim >= minSimilarity) {
              batchUpsertCardsDeferred([norm]);
              pushCandidate(norm, realSim);
              if (matchSource === 'local_fuzzy') matchSource = 'scryfall_fuzzy';
              break;
            }
          }
        }
      }
    }

    // Live Scryfall search fallback only for manual user queries OR high-similarity matches
    if (candidates.length < 3 && cleanedTitle.length >= (isManualQuery ? 3 : 5)) {
      const live = await searchScryfallCards(cleanedTitle, 1, 6, { localOnly: false }).catch(() => null);
      if (live && Array.isArray(live.data)) {
        const qLower = cleanedTitle.toLowerCase();
        for (const c of live.data) {
          const realSim = computeTitleSimilarity(qLower, String(c.name || '').toLowerCase(), { strict: strictMode });
          if (realSim >= minSimilarity) {
            pushCandidate(c, realSim);
          }
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Stage 4: If we matched a card name AND have a valid setCode, lock onto that set's printing in cache if available
  if (candidates.length > 0 && setCode && String(candidates[0].card.set_code || '').toLowerCase() !== setCode) {
    const matchedName = candidates[0].card.name;
    const sameSetRow = db
      .prepare(`SELECT * FROM cards_cache WHERE LOWER(name) = LOWER(?) AND LOWER(set_code) = ? LIMIT 1`)
      .get(matchedName, setCode);
    if (sameSetRow) {
      const hydrated = hydrateCardRow(sameSetRow);
      candidates[0] = { card: hydrated, score: Math.min(0.99, candidates[0].score + 0.04) };
    }
  }

  const finalList = candidates.slice(0, 6).map(x => x.card);
  const confidence = candidates.length > 0 ? Math.round(candidates[0].score * 100) : 0;

  if (finalList.length === 0) {
    return {
      bestMatch: null,
      candidates: [],
      cleanedTitle: isManualQuery ? cleanedTitle : '',
      detectedSetCode: '',
      detectedCollectorNumber: '',
      confidence: 0,
      matchSource: 'rejected_not_card',
      rejected: true,
      error: isManualQuery
        ? `No Magic card found matching "${cleanedTitle || rawTitle}".`
        : 'Not a Magic card — place an MTG card clearly inside the frame.',
      visionEnabled: Boolean(process.env.GEMINI_API_KEY)
    };
  }

  return {
    bestMatch: finalList[0],
    candidates: finalList,
    cleanedTitle,
    detectedSetCode: setCode ? setCode.toUpperCase() : '',
    detectedCollectorNumber: collectorNumber || '',
    confidence,
    matchSource,
    rejected: false,
    error: null,
    visionEnabled: Boolean(process.env.GEMINI_API_KEY)
  };
}

const parsedCardJsonCache = new Map();
const MAX_PARSED_CARD_JSON_CACHE = 15000;

onCardCacheUpsert(scryfallId => {
  parsedCardJsonCache.delete(scryfallId);
});

export function hydrateCardRow(row, options = {}) {
  if (!row) return null;
  const includeLegalities = Boolean(options && options.includeLegalities);
  const sId = row.scryfall_id;
  let parsed = sId ? parsedCardJsonCache.get(sId) : null;
  if (!parsed) {
    parsed = {
      colors: safeJsonParse(row.colors, []),
      color_identity: safeJsonParse(row.color_identity, []),
      produced_mana: safeJsonParse(row.produced_mana, []),
      keywords: safeJsonParse(row.keywords, []),
      legalities: null
    };
    if (sId && typeof row.colors === 'string') {
      if (parsedCardJsonCache.size >= MAX_PARSED_CARD_JSON_CACHE) {
        const oldestKey = parsedCardJsonCache.keys().next().value;
        if (oldestKey !== undefined) parsedCardJsonCache.delete(oldestKey);
      }
      parsedCardJsonCache.set(sId, parsed);
    }
  }
  if (includeLegalities && !parsed.legalities) {
    parsed.legalities = safeJsonParse(row.legalities, {});
  }
  const { legalities: _unusedLegalities, ...rest } = row;
  const hydrated = {
    ...rest,
    game_changer: Boolean(row.game_changer),
    colors: parsed.colors,
    color_identity: parsed.color_identity,
    produced_mana: parsed.produced_mana,
    keywords: parsed.keywords
  };
  if (includeLegalities) {
    hydrated.legalities = parsed.legalities || safeJsonParse(row.legalities, {});
  }
  return hydrated;
}

function safeJsonParse(str, fallback) {
  if (typeof str !== 'string') return str ?? fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}
