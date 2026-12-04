import { db, upsertCardCache } from './db.mjs';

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
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const printingsCacheMap = new Map();
const inFlightPrintingsMap = new Map();
const PRINTINGS_CACHE_TTL_MS = 30 * 60 * 1000;

/**
 * Normalize a raw Scryfall card object into our cards_cache schema,
 * enriched with Card Kingdom prices from ck_prices if available.
 */
export function normalizeScryfallCard(raw) {
  const face0 = raw.card_faces && raw.card_faces.length > 0 ? raw.card_faces[0] : null;
  const imageUris = raw.image_uris || (face0 && face0.image_uris) || {};

  const tcgUsd = raw.prices?.usd ? parseFloat(raw.prices.usd) : null;
  const tcgUsdFoil = raw.prices?.usd_foil ? parseFloat(raw.prices.usd_foil) : null;
  const tcgUsdEtched = raw.prices?.usd_etched ? parseFloat(raw.prices.usd_etched) : null;

  // Check if we have exact Card Kingdom prices in ck_prices table
  const ckNonFoil = stmtCkNonFoil.get(raw.id);
  const ckFoil = stmtCkFoil.get(raw.id);

  // Check existing cached CK prices if not in ck_prices yet
  const existing = stmtExistingCache.get(raw.id);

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

function batchUpsertCardsDeferred(cards) {
  if (!cards || cards.length === 0) return;
  const copy = cards.slice();
  setImmediate(() => {
    batchUpsertCards(copy);
  });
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
export async function searchScryfallCards(query, page = 1, limit = 50) {
  const trimmed = (query || '').trim();
  const maxItems = Math.max(10, Math.min(60, Number(limit) || 50));
  if (!trimmed) {
    const rows = stmtLocalTopCards.all();
    return { data: rows.map(hydrateCardRow), total_cards: rows.length, has_more: false, source: 'local_cache' };
  }

  const cacheKey = `${trimmed.toLowerCase()}::p${page}::l${maxItems}`;
  const cached = searchCacheMap.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL_MS) {
    return cached.value;
  }

  const isAdvanced = isAdvancedScryfallSyntax(trimmed);

  try {
    let rawPool = [];
    let totalCards = 0;
    let hasMore = false;

    if (!isAdvanced && page === 1) {
      // Single strict name-focused Scryfall query (name:word1 name:word2) ordered by EDHREC popularity
      // so typing "island", "swamp", "plains", "mountain", "forest", etc. searches card NAMES (not types/oracle text)
      // and puts exact & popular cards right on page 1 without burning double API calls!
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
        // Fallback once to general Scryfall search if user typed a typo or non-name term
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

      // Deduplicate by card name and merge exact match if fetched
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
        const normalizedCards = topRaw.map(raw => normalizeScryfallCard(raw));
        // Defer SQLite disk caching to background so search response returns immediately with 0ms disk wait!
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
      // Advanced Scryfall syntax (e.g. t:creature c:u cmc<=2 set:fdn) or page > 1
      const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(trimmed)}&page=${page}`;
      const res = await fetchScryfallWithRetry(url, {}, 1, 5000);
      if (res && res.ok) {
        const json = await res.json();
        const topRaw = (json.data || []).slice(0, maxItems);
        const normalizedCards = topRaw.map(raw => normalizeScryfallCard(raw));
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
  } catch (err) {
    // Fallback to local SQLite search if offline
  }

  // Offline / Local SQLite Fallback with exact-match-first relevance sorting & deduplication by card name
  const like = `%${trimmed}%`;
  const prefixLike = `${trimmed}%`;
  const rows = stmtLocalSearchCards.all(trimmed, prefixLike, like, trimmed, prefixLike);

  const seenLocal = new Set();
  const dedupedLocal = [];
  for (const r of rows) {
    const lname = String(r.name || '').toLowerCase();
    if (seenLocal.has(lname)) continue;
    seenLocal.add(lname);
    dedupedLocal.push(hydrateCardRow(r));
    if (dedupedLocal.length >= maxItems) break;
  }

  return {
    data: dedupedLocal,
    total_cards: dedupedLocal.length,
    has_more: false,
    source: 'local_cache'
  };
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
        const normalizedCards = [];
        for (const raw of allRaw) {
          if (!raw || !raw.id || seenIds.has(raw.id)) continue;
          seenIds.add(raw.id);
          normalizedCards.push(normalizeScryfallCard(raw));
        }

        // Write to SQLite asynchronously in background so the UI gets all printings immediately!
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
          SELECT scryfall_id, name, set_code, collector_number FROM inventory WHERE COALESCE(user_id, 1) = ?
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
  const res = await fetch('https://api.cardkingdom.com/api/v2/pricelist', {
    headers: {
      'User-Agent': 'AetherVaultMTGDeckbuilder/1.0',
      'Accept': 'application/json'
    }
  });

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

const parsedCardJsonCache = new Map();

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
      parsedCardJsonCache.set(sId, parsed);
    }
  }
  if (includeLegalities && !parsed.legalities) {
    parsed.legalities = safeJsonParse(row.legalities, {});
  }
  const { legalities: _unusedLegalities, ...rest } = row;
  const hydrated = {
    ...rest,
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
