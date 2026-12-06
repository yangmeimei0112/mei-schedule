// ============================================================================
// MeiSchedule — Online Focus Music, 24/7 Radio & Ambient Search Service
// Genuine zero-key Openverse (Jamendo + Freesound) & Radio Browser adapter
// ============================================================================

export type OnlineAudioCategory = 'music' | 'radio' | 'ambient';
export type OnlineAudioSource = 'jamendo' | 'freesound' | 'radio-browser' | 'local';

export interface OnlineAudioTrack {
  id: string;
  title: string;
  artist: string;
  category: OnlineAudioCategory;
  source: OnlineAudioSource;
  streamUrl: string;
  artworkUrl?: string;
  durationSec?: number;
  isLive?: boolean;
  license?: string;
  licenseVersion?: string;
  licenseUrl?: string;
  sourceUrl?: string;
  creatorUrl?: string;
  attribution?: string;
  bitrateKbps?: number;
  country?: string;
  tags?: string[];
}

export interface CuratedSearchChip {
  id: string;
  label: string;
  query: string;
  radioTag?: string;
  icon: string;
}

export interface SearchAudioResult {
  tracks: OnlineAudioTrack[];
  originalQuery: string;
  effectiveQuery: string;
  translated: boolean;
  source: 'openverse' | 'radio-browser';
  hasMore: boolean;
  page: number;
}

export interface SearchAudioError {
  code: 'OFFLINE' | 'RATE_LIMITED' | 'TIMEOUT' | 'NETWORK' | 'EMPTY';
  message: string;
}

export class OnlineMusicSearchError extends Error implements SearchAudioError {
  public readonly code: SearchAudioError['code'];

  constructor(code: SearchAudioError['code'], message: string) {
    super(message);
    this.name = 'OnlineMusicSearchError';
    this.code = code;
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string };
  return e.name === 'AbortError' || e.code === 'ABORT_ERR';
}

export function toSearchAudioError(err: unknown): SearchAudioError {
  if (err instanceof OnlineMusicSearchError) {
    return { code: err.code, message: err.message };
  }
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const candidate = err as { code?: string; message?: string };
    if (
      candidate.code === 'OFFLINE' ||
      candidate.code === 'RATE_LIMITED' ||
      candidate.code === 'TIMEOUT' ||
      candidate.code === 'NETWORK' ||
      candidate.code === 'EMPTY'
    ) {
      return {
        code: candidate.code,
        message: typeof candidate.message === 'string' ? candidate.message : '無法搜尋線上音庫，請稍後再試。'
      };
    }
  }
  return {
    code: 'NETWORK',
    message: '無法連線至線上音庫，請檢查網路狀態後重試，或改用本機音檔。'
  };
}

// ============================================================================
// Curated Traditional Chinese Quick-Search Chips (All Icons Verified in BrandMark)
// ============================================================================

export const CURATED_MUSIC_CHIPS: CuratedSearchChip[] = [
  { id: 'soft-piano', label: '柔和鋼琴', query: 'piano', icon: 'music' },
  { id: 'lofi-study', label: 'Lo-Fi 讀書', query: 'chill', icon: 'disc-3' },
  { id: 'acoustic-guitar', label: '木吉他獨奏', query: 'acoustic guitar', icon: 'audio-lines' },
  { id: 'classical-piano', label: '古典鋼琴', query: 'classical piano', icon: 'book-open' },
  { id: 'jazz-lounge', label: '爵士咖啡', query: 'jazz piano', icon: 'coffee' },
  { id: 'ambient-inst', label: '空靈氛圍', query: 'ambient', icon: 'sparkles' },
  { id: 'meditation', label: '冥想舒眠', query: 'meditation', icon: 'moon' },
  { id: 'music-box', label: '療癒八音盒', query: 'lullaby', icon: 'star' }
];

export const CURATED_RADIO_CHIPS: CuratedSearchChip[] = [
  { id: 'radio-lofi', label: 'Lo-Fi 讀書台', query: 'lofi', radioTag: 'lofi', icon: 'disc-3' },
  { id: 'radio-ambient', label: '環境冥想台', query: 'ambient', radioTag: 'ambient', icon: 'sparkles' },
  { id: 'radio-piano', label: '純鋼琴輕音樂', query: 'piano', radioTag: 'piano', icon: 'music' },
  { id: 'radio-chillout', label: '舒緩 Chillout', query: 'chillout', radioTag: 'chillout', icon: 'headphones' },
  { id: 'radio-jazz', label: '咖啡爵士台', query: 'smooth jazz', radioTag: 'smooth jazz', icon: 'coffee' },
  { id: 'radio-classical', label: '古典專注台', query: 'classical', radioTag: 'classical', icon: 'book-open' }
];

export const CURATED_AMBIENT_CHIPS: CuratedSearchChip[] = [
  { id: 'amb-rain', label: '細雨微落', query: 'rain ambient', icon: 'cloud-rain' },
  { id: 'amb-thunder', label: '雷雨夜色', query: 'thunderstorm rain', icon: 'cloud-lightning' },
  { id: 'amb-forest', label: '森林鳥鳴', query: 'forest birds', icon: 'trees' },
  { id: 'amb-cafe', label: '咖啡廳氛圍', query: 'coffee shop ambience', icon: 'coffee' },
  { id: 'amb-ocean', label: '海浪潮汐', query: 'ocean waves', icon: 'waves' },
  { id: 'amb-fireplace', label: '壁爐柴火', query: 'fireplace crackle', icon: 'flame' },
  { id: 'amb-night', label: '夏夜蟲鳴', query: 'night crickets', icon: 'moon' },
  { id: 'amb-whitenoise', label: '白噪音專注', query: 'white noise', icon: 'audio-lines' },
  { id: 'amb-wind', label: '山林微風', query: 'wind ambient', icon: 'wind' },
  { id: 'amb-stream', label: '溪水潺潺', query: 'river stream', icon: 'droplets' }
];

// ============================================================================
// Bilingual Traditional Chinese -> English Smart Query Mapper
// ============================================================================

interface BilingualRule {
  patterns: string[];
  english: string;
  ambientEnglish?: string;
  radioEnglish?: string;
}

const BILINGUAL_RULES: BilingualRule[] = [
  // Specific multi-char terms ordered before shorter stems
  { patterns: ['雷雨', '暴風雨', '打雷', '暴雨'], english: 'thunderstorm rain' },
  { patterns: ['雨聲', '細雨', '下雨', '小雨', '大雨', '雨滴', '雨'], english: 'rain ambient', radioEnglish: 'rain' },
  { patterns: ['森林', '鳥鳴', '大自然', '樹林', '鳥叫', '山林'], english: 'forest birds nature', radioEnglish: 'nature' },
  {
    patterns: ['咖啡廳', '咖啡館', '咖啡店', '咖啡'],
    english: 'jazz coffee lounge',
    ambientEnglish: 'coffee shop ambience',
    radioEnglish: 'lounge'
  },
  { patterns: ['海浪', '海邊', '海洋', '浪聲', '潮汐', '海風'], english: 'ocean waves', radioEnglish: 'nature' },
  { patterns: ['壁爐', '營火', '柴火', '火爐', '木柴', '篝火'], english: 'fireplace crackle' },
  { patterns: ['蟲鳴', '夏夜', '蟋蟀', '蛙鳴', '夜晚'], english: 'night crickets', radioEnglish: 'sleep' },
  { patterns: ['粉紅噪音', '棕噪音', '白噪音', '噪音'], english: 'white noise' },
  { patterns: ['微風', '風聲', '山風', '吹風'], english: 'wind ambient' },
  { patterns: ['溪流', '流水', '溪水', '瀑布', '水流', '河川'], english: 'river stream' },
  { patterns: ['圖書館', '翻書', '書房', '寫字'], english: 'library ambience', radioEnglish: 'study' },
  { patterns: ['火車', '電車', '鐵軌', '列車', '車廂'], english: 'train ambience' },
  { patterns: ['宮崎駿', '吉卜力', '久石讓'], english: 'ghibli piano orchestral', radioEnglish: 'soundtrack' },
  { patterns: ['八音盒', '音樂盒', '水晶音樂'], english: 'music box lullaby', radioEnglish: 'lullaby' },
  { patterns: ['木吉他', '吉他'], english: 'acoustic guitar calm', radioEnglish: 'acoustic' },
  { patterns: ['鋼琴', '輕音樂', '純音樂', '鋼琴曲', '演奏'], english: 'soft piano relaxing', radioEnglish: 'piano' },
  { patterns: ['讀書', '專注', '自習', '唸書', '念書', '學習', '工作', '心流', '效率'], english: 'lofi study chill', radioEnglish: 'lofi' },
  { patterns: ['古典', '交響', '大提琴', '小提琴', '巴哈', '莫札特'], english: 'classical piano', radioEnglish: 'classical' },
  { patterns: ['爵士', '藍調'], english: 'jazz piano lounge', radioEnglish: 'smooth jazz' },
  { patterns: ['冥想', '助眠', '舒眠', '放鬆', '療癒', '睡眠', '瑜珈', '瑜伽', '舒壓'], english: 'meditation calm', radioEnglish: 'meditation' },
  { patterns: ['氛圍', '空靈', '太空', '宇宙', '迷幻'], english: 'ambient instrumental', radioEnglish: 'ambient' },
  { patterns: ['電台', '廣播'], english: 'chillout', radioEnglish: 'chillout' }
];

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

function getDefaultQueryForCategory(category: OnlineAudioCategory): string {
  if (category === 'ambient') return CURATED_AMBIENT_CHIPS[0].query;
  if (category === 'radio') return CURATED_RADIO_CHIPS[0].query;
  return CURATED_MUSIC_CHIPS[0].query;
}

export function translateFocusSearchQuery(
  query: string,
  category: OnlineAudioCategory
): { originalQuery: string; effectiveQuery: string; translated: boolean } {
  const originalQuery = (query || '').trim();
  if (!originalQuery) {
    return {
      originalQuery: '',
      effectiveQuery: getDefaultQueryForCategory(category),
      translated: false
    };
  }

  // Pure non-CJK query (e.g., "lofi chillhop", "rain ambient", "piano")
  if (!CJK_CHAR_RE.test(originalQuery)) {
    const normalized = originalQuery.replace(/\s+/g, ' ').trim();
    return {
      originalQuery,
      effectiveQuery: normalized,
      translated: false
    };
  }

  // Extract any Latin/numeric terms typed alongside Traditional Chinese (e.g., "Lo-Fi 讀書")
  const asciiMatches = originalQuery.match(/[a-zA-Z0-9][a-zA-Z0-9-]*/g) || [];
  const englishTokens: string[] = [];
  const seenTokens = new Set<string>();

  const pushPhrase = (phrase: string) => {
    for (const token of phrase.toLowerCase().split(/\s+/)) {
      const cleaned = token.replace(/[^a-z0-9-]/g, '');
      if (!cleaned) continue;
      // Normalize "lo-fi" -> "lofi" for higher hit rates on Openverse & Radio Browser
      const canonical = cleaned === 'lo-fi' ? 'lofi' : cleaned;
      if (!seenTokens.has(canonical)) {
        seenTokens.add(canonical);
        englishTokens.push(canonical);
      }
    }
  };

  for (const ascii of asciiMatches) {
    pushPhrase(ascii);
  }

  // Consume matched Chinese terms greedily (longest patterns first)
  let remaining = originalQuery;
  for (const rule of BILINGUAL_RULES) {
    let matchedRule = false;
    for (const pat of rule.patterns) {
      if (remaining.includes(pat)) {
        matchedRule = true;
        remaining = remaining.split(pat).join(' ');
      }
    }
    if (matchedRule) {
      const target =
        category === 'ambient' && rule.ambientEnglish
          ? rule.ambientEnglish
          : category === 'radio' && rule.radioEnglish
            ? rule.radioEnglish
            : rule.english;
      pushPhrase(target);
    }
  }

  if (englishTokens.length === 0) {
    const fallback =
      category === 'ambient'
        ? 'ambient nature sound'
        : category === 'radio'
          ? 'chillout'
          : 'relaxing instrumental';
    return {
      originalQuery,
      effectiveQuery: fallback,
      translated: true
    };
  }

  // For Radio Browser tag queries, keep concise (first 2 tokens) so tag lookups stay accurate
  const finalTokens = category === 'radio' ? englishTokens.slice(0, 2) : englishTokens.slice(0, 5);
  return {
    originalQuery,
    effectiveQuery: finalTokens.join(' '),
    translated: true
  };
}

// ============================================================================
// Constants, LRU TTL Cache & Timeout Fetch Wrapper
// ============================================================================

const OPENVERSE_AUDIO_ENDPOINT = 'https://api.openverse.org/v1/audio/';
const OPENVERSE_MAX_PAGE_SIZE = 20;
const OPENVERSE_MAX_PAGE = 12;

const RADIO_BROWSER_SERVERS_URL = 'https://all.api.radio-browser.info/json/servers';
const FALLBACK_RADIO_MIRRORS = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info'
];

const REQUEST_TIMEOUT_MS = 8_000;
const DISCOVERY_TIMEOUT_MS = 4_000;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const CACHE_MAX_ENTRIES = 60;

interface CacheEntry {
  expiresAt: number;
  value: SearchAudioResult;
}

const searchCache = new Map<string, CacheEntry>();
let discoveredRadioMirrors: string[] | null = null;
let activeRadioBaseUrl: string = FALLBACK_RADIO_MIRRORS[0];

export function clearOnlineMusicCacheForTests(): void {
  searchCache.clear();
  discoveredRadioMirrors = null;
  activeRadioBaseUrl = FALLBACK_RADIO_MIRRORS[0];
}

function getCachedSearch(key: string): SearchAudioResult | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  searchCache.delete(key);
  searchCache.set(key, entry);
  return entry.value;
}

function setCachedSearch(key: string, value: SearchAudioResult): void {
  if (searchCache.has(key)) {
    searchCache.delete(key);
  }
  searchCache.set(key, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    value
  });
  while (searchCache.size > CACHE_MAX_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) {
      searchCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

function assertOnline(): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OnlineMusicSearchError(
      'OFFLINE',
      '目前處於離線狀態，無法搜尋線上音庫。請檢查網路連線，或改為匯入本機音檔播放。'
    );
  }
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    const abortErr = new Error('Search request aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
  } catch (err) {
    if (timedOut) {
      throw new OnlineMusicSearchError(
        'TIMEOUT',
        '線上音庫回應逾時，請稍後重試或切換其他標籤。'
      );
    }
    if (externalSignal?.aborted || isAbortError(err)) {
      const abortErr = new Error('Search request aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    throw new OnlineMusicSearchError(
      'NETWORK',
      '無法連線至線上音庫，請確認網路狀態或稍後再試。'
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ============================================================================
// Normalization Helpers
// ============================================================================

function cleanText(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim();
}

function isHttpsUrl(url?: string | null): url is string {
  if (!url || typeof url !== 'string') return false;
  return url.trim().toLowerCase().startsWith('https://');
}

function isSafeExternalUrl(url?: string | null): url is string {
  if (!url || typeof url !== 'string') return false;
  const lower = url.trim().toLowerCase();
  return lower.startsWith('https://') || lower.startsWith('http://');
}

function formatLicenseLabel(license?: string | null, version?: string | null): string | undefined {
  const lic = cleanText(license).toLowerCase();
  if (!lic) return undefined;
  if (lic === 'cc0' || lic === 'pdm') {
    return version ? `CC0 ${cleanText(version)}` : 'CC0';
  }
  const normalized = lic.startsWith('cc') ? lic.toUpperCase() : `CC ${lic.toUpperCase()}`;
  return version ? `${normalized} ${cleanText(version)}` : normalized;
}

export function formatTrackDuration(durationSec?: number): string {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return '';
  const total = Math.round(durationSec);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

// ============================================================================
// Openverse Audio API Adapter (Jamendo Light Music & Freesound Ambient)
// ============================================================================

interface OpenverseRawItem {
  id?: string;
  title?: string;
  creator?: string;
  creator_url?: string;
  url?: string;
  thumbnail?: string;
  duration?: number; // milliseconds
  license?: string;
  license_version?: string;
  license_url?: string;
  foreign_landing_url?: string;
  attribution?: string;
  tags?: Array<{ name?: string } | string>;
}

interface OpenverseResponse {
  result_count?: number;
  page_count?: number;
  results?: OpenverseRawItem[];
}

function mapOpenverseItem(
  item: OpenverseRawItem,
  category: 'music' | 'ambient',
  source: 'jamendo' | 'freesound'
): OnlineAudioTrack | null {
  if (!item || !item.id || !isHttpsUrl(item.url)) return null;

  const title = cleanText(item.title) || (category === 'ambient' ? '未命名環境音' : '未命名輕音樂');
  const artist =
    cleanText(item.creator) || (source === 'freesound' ? 'Freesound 錄音師' : 'Jamendo 創作者');
  const durationSec =
    typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
      ? Math.max(1, Math.round(item.duration / 1000))
      : undefined;

  const tags = Array.isArray(item.tags)
    ? item.tags
        .map((t) => (typeof t === 'string' ? cleanText(t) : cleanText(t?.name)))
        .filter(Boolean)
        .slice(0, 4)
    : undefined;

  return {
    id: `ov-${source}-${item.id}`,
    title,
    artist,
    category,
    source,
    streamUrl: item.url.trim(),
    artworkUrl: isHttpsUrl(item.thumbnail) ? item.thumbnail.trim() : undefined,
    durationSec,
    isLive: false,
    license: formatLicenseLabel(item.license, item.license_version),
    licenseVersion: cleanText(item.license_version) || undefined,
    licenseUrl: isSafeExternalUrl(item.license_url) ? item.license_url.trim() : undefined,
    sourceUrl: isSafeExternalUrl(item.foreign_landing_url) ? item.foreign_landing_url.trim() : undefined,
    creatorUrl: isSafeExternalUrl(item.creator_url) ? item.creator_url.trim() : undefined,
    attribution: cleanText(item.attribution) || undefined,
    tags: tags && tags.length > 0 ? tags : undefined
  };
}

async function fetchOpenversePage(params: {
  query: string;
  source: 'jamendo' | 'freesound';
  category: 'music' | 'ambient';
  page: number;
  pageSize: number;
  length?: 'long' | 'medium';
  signal?: AbortSignal;
}): Promise<{ tracks: OnlineAudioTrack[]; hasMore: boolean; hitCeiling: boolean }> {
  const safePage = Math.min(OPENVERSE_MAX_PAGE, Math.max(1, Math.floor(params.page)));
  const safePageSize = Math.min(OPENVERSE_MAX_PAGE_SIZE, Math.max(1, Math.floor(params.pageSize)));

  const searchParams = new URLSearchParams({
    q: params.query,
    source: params.source,
    page: String(safePage),
    page_size: String(safePageSize)
  });
  // Per Q5=A: do NOT pass license_type=commercial so full CC catalog (including CC BY-NC) is available
  if (params.length) {
    searchParams.set('length', params.length);
  }

  const url = `${OPENVERSE_AUDIO_ENDPOINT}?${searchParams.toString()}`;
  const res = await fetchWithTimeout(url, REQUEST_TIMEOUT_MS, params.signal);

  // Openverse anonymous requests return HTTP 401 when exceeding pagination depth (>240) or page_size (>20)
  if (res.status === 401) {
    return { tracks: [], hasMore: false, hitCeiling: true };
  }
  if (res.status === 429) {
    throw new OnlineMusicSearchError(
      'RATE_LIMITED',
      '公開音庫目前查詢較頻繁，請稍候片刻再試，或改用收藏與本機音檔。'
    );
  }
  if (!res.ok) {
    throw new OnlineMusicSearchError(
      'NETWORK',
      `公開音庫暫時無法回應（HTTP ${res.status}），請稍後再試。`
    );
  }

  const data = (await res.json()) as OpenverseResponse;
  const rawResults = Array.isArray(data?.results) ? data.results : [];
  const tracks: OnlineAudioTrack[] = [];
  const seenIds = new Set<string>();

  for (const item of rawResults) {
    const mapped = mapOpenverseItem(item, params.category, params.source);
    if (mapped && !seenIds.has(mapped.id)) {
      seenIds.add(mapped.id);
      tracks.push(mapped);
    }
  }

  const cappedPageCount =
    typeof data?.page_count === 'number' && Number.isFinite(data.page_count)
      ? Math.min(OPENVERSE_MAX_PAGE, data.page_count)
      : OPENVERSE_MAX_PAGE;

  const hasMore = safePage < cappedPageCount && rawResults.length >= safePageSize;
  return { tracks, hasMore, hitCeiling: false };
}

async function searchOpenverse(params: {
  category: 'music' | 'ambient';
  originalQuery: string;
  effectiveQuery: string;
  translated: boolean;
  page: number;
  signal?: AbortSignal;
}): Promise<SearchAudioResult> {
  const safePage = Math.min(OPENVERSE_MAX_PAGE, Math.max(1, Math.floor(params.page || 1)));

  if (params.category === 'music') {
    const res = await fetchOpenversePage({
      query: params.effectiveQuery,
      source: 'jamendo',
      category: 'music',
      page: safePage,
      pageSize: OPENVERSE_MAX_PAGE_SIZE,
      signal: params.signal
    });
    return {
      tracks: res.tracks,
      originalQuery: params.originalQuery,
      effectiveQuery: params.effectiveQuery,
      translated: params.translated,
      source: 'openverse',
      hasMore: res.hasMore,
      page: safePage
    };
  }

  // Ambient (Freesound): prefer length=long, auto-fallback to length=medium if < 4 valid results
  const longRes = await fetchOpenversePage({
    query: params.effectiveQuery,
    source: 'freesound',
    category: 'ambient',
    page: safePage,
    pageSize: OPENVERSE_MAX_PAGE_SIZE,
    length: 'long',
    signal: params.signal
  });

  if (longRes.tracks.length >= 4 || longRes.hitCeiling) {
    return {
      tracks: longRes.tracks,
      originalQuery: params.originalQuery,
      effectiveQuery: params.effectiveQuery,
      translated: params.translated,
      source: 'openverse',
      hasMore: longRes.hasMore,
      page: safePage
    };
  }

  const mediumRes = await fetchOpenversePage({
    query: params.effectiveQuery,
    source: 'freesound',
    category: 'ambient',
    page: safePage,
    pageSize: OPENVERSE_MAX_PAGE_SIZE,
    length: 'medium',
    signal: params.signal
  });

  const merged: OnlineAudioTrack[] = [...longRes.tracks];
  const seenIds = new Set(merged.map((t) => t.id));
  for (const track of mediumRes.tracks) {
    if (!seenIds.has(track.id)) {
      seenIds.add(track.id);
      merged.push(track);
    }
  }

  return {
    tracks: merged,
    originalQuery: params.originalQuery,
    effectiveQuery: params.effectiveQuery,
    translated: params.translated,
    source: 'openverse',
    hasMore: longRes.hasMore || mediumRes.hasMore,
    page: safePage
  };
}

// ============================================================================
// Radio Browser API Adapter (Dynamic Mirror Discovery + [de1, de2] Failover)
// ============================================================================

interface RadioBrowserServerItem {
  name?: string;
}

interface RadioBrowserStationRaw {
  stationuuid?: string;
  name?: string;
  url_resolved?: string;
  url?: string;
  homepage?: string;
  favicon?: string;
  tags?: string;
  country?: string;
  codec?: string;
  bitrate?: number;
  hls?: number;
  lastcheckok?: number;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function resolveRadioBrowserMirrors(signal?: AbortSignal): Promise<string[]> {
  if (discoveredRadioMirrors && discoveredRadioMirrors.length > 0) {
    return discoveredRadioMirrors;
  }

  const candidates: string[] = [];
  const addMirror = (url: string) => {
    const clean = url.replace(/\/+$/, '');
    if (clean.startsWith('https://') && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  try {
    const res = await fetchWithTimeout(RADIO_BROWSER_SERVERS_URL, DISCOVERY_TIMEOUT_MS, signal);
    if (res.ok) {
      const list = (await res.json()) as RadioBrowserServerItem[];
      if (Array.isArray(list)) {
        const hostnames = list
          .map((item) => cleanText(item?.name).toLowerCase())
          .filter((host) => host.endsWith('.api.radio-browser.info'));

        // Prefer de1 / de2 first for verified reliability, then remaining discovered mirrors
        const preferred = hostnames.filter((h) => h.startsWith('de1.') || h.startsWith('de2.'));
        const others = hostnames.filter((h) => !h.startsWith('de1.') && !h.startsWith('de2.'));

        for (const host of [...preferred, ...others]) {
          addMirror(`https://${host}`);
        }
      }
    }
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      throw err;
    }
    // Discovery failure falls back cleanly to verified mirrors below
  }

  for (const fallback of FALLBACK_RADIO_MIRRORS) {
    addMirror(fallback);
  }

  discoveredRadioMirrors = candidates;
  if (candidates.length > 0) {
    activeRadioBaseUrl = candidates[0];
  }
  return candidates;
}

function isNoiseStation(station: RadioBrowserStationRaw, queryLower: string, enforceWordMatch: boolean): boolean {
  const nameLower = cleanText(station.name).toLowerCase();
  const tagsLower = cleanText(station.tags).toLowerCase();

  if (!nameLower) return true;

  // Guard against seasonal spam stations (e.g. Christmas FM polluting piano/jazz tags)
  const asksSeasonal =
    queryLower.includes('christmas') || queryLower.includes('xmas') || queryLower.includes('holiday');
  if (!asksSeasonal && /\b(christmas|xmas|santa)\b/i.test(nameLower)) {
    return true;
  }

  // Guard against false substring matches in name searches (e.g. "rain" matching "Kiss FM Ukrainian")
  if (enforceWordMatch) {
    const tokens = queryLower
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9-]/g, ''))
      .filter((t) => t.length >= 2);
    if (tokens.length > 0) {
      const combined = `${nameLower} ${tagsLower}`;
      const matched = tokens.some((tok) => {
        const boundaryRe = new RegExp(`(^|[^a-z0-9])${escapeRegExp(tok)}([^a-z0-9]|$)`, 'i');
        return boundaryRe.test(combined);
      });
      if (!matched) return true;
    }
  }

  return false;
}

function filterAndMapRadioStations(
  rawStations: RadioBrowserStationRaw[],
  queryLower: string,
  enforceWordMatch: boolean
): OnlineAudioTrack[] {
  const tracks: OnlineAudioTrack[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();

  for (const st of rawStations) {
    if (!st || !st.stationuuid) continue;
    const resolved = cleanText(st.url_resolved);
    // Strict HTTPS-only & non-HLS filter for cross-platform <audio> compatibility
    if (!isHttpsUrl(resolved)) continue;
    if (Number(st.hls) !== 0) continue;
    if (st.lastcheckok === 0) continue;
    if (isNoiseStation(st, queryLower, enforceWordMatch)) continue;

    const normalizedUrl = resolved.toLowerCase();
    if (seenIds.has(st.stationuuid) || seenUrls.has(normalizedUrl)) continue;
    seenIds.add(st.stationuuid);
    seenUrls.add(normalizedUrl);

    const country = cleanText(st.country) || undefined;
    const codec = cleanText(st.codec).toUpperCase();
    const bitrateKbps =
      typeof st.bitrate === 'number' && Number.isFinite(st.bitrate) && st.bitrate > 0
        ? Math.round(st.bitrate)
        : undefined;
    const artistParts = [country, codec, bitrateKbps ? `${bitrateKbps}kbps` : ''].filter(Boolean);
    const tags = cleanText(st.tags)
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 4);

    tracks.push({
      id: st.stationuuid,
      title: cleanText(st.name),
      artist: artistParts.join(' · ') || '24/7 專注電台',
      category: 'radio',
      source: 'radio-browser',
      streamUrl: resolved,
      artworkUrl: isHttpsUrl(st.favicon) ? st.favicon.trim() : undefined,
      isLive: true,
      license: '24/7 公開電台',
      sourceUrl: isSafeExternalUrl(st.homepage) ? st.homepage.trim() : undefined,
      bitrateKbps,
      country,
      tags: tags.length > 0 ? tags : undefined
    });

    if (tracks.length >= 20) break;
  }

  return tracks;
}

async function fetchRadioFromMirrors(
  mirrors: string[],
  pathWithQuery: string,
  signal?: AbortSignal
): Promise<RadioBrowserStationRaw[]> {
  let lastError: unknown = null;

  for (const baseUrl of mirrors) {
    try {
      const res = await fetchWithTimeout(`${baseUrl}${pathWithQuery}`, REQUEST_TIMEOUT_MS, signal);
      if (res.status === 429) {
        throw new OnlineMusicSearchError(
          'RATE_LIMITED',
          '電台目錄目前查詢較頻繁，請稍候片刻再試。'
        );
      }
      if (!res.ok) {
        lastError = new OnlineMusicSearchError(
          'NETWORK',
          `電台節點回應異常（HTTP ${res.status}）`
        );
        continue;
      }
      const data = (await res.json()) as RadioBrowserStationRaw[];
      if (Array.isArray(data)) {
        activeRadioBaseUrl = baseUrl;
        return data;
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }
      if (err instanceof OnlineMusicSearchError && err.code === 'RATE_LIMITED') {
        throw err;
      }
      lastError = err;
    }
  }

  if (lastError instanceof OnlineMusicSearchError) {
    throw lastError;
  }
  throw new OnlineMusicSearchError(
    'NETWORK',
    '目前無法連線至網路電台目錄，請稍後重試或切換至輕音樂／本機音檔。'
  );
}

async function searchRadioBrowser(params: {
  originalQuery: string;
  effectiveQuery: string;
  translated: boolean;
  radioTag?: string;
  signal?: AbortSignal;
}): Promise<SearchAudioResult> {
  const mirrors = await resolveRadioBrowserMirrors(params.signal);
  const queryLower = params.effectiveQuery.toLowerCase();

  // Curated chip with explicit radioTag: query strictly by tag
  if (params.radioTag) {
    const tagPath = `/json/stations/search?tag=${encodeURIComponent(params.radioTag)}&hidebroken=true&order=clickcount&reverse=true&limit=35`;
    const raw = await fetchRadioFromMirrors(mirrors, tagPath, params.signal);
    const tracks = filterAndMapRadioStations(raw, params.radioTag.toLowerCase(), false);
    return {
      tracks,
      originalQuery: params.originalQuery,
      effectiveQuery: params.radioTag,
      translated: params.translated,
      source: 'radio-browser',
      hasMore: false,
      page: 1
    };
  }

  // Free-text query: try tag match first (cleaner signal), fallback/supplement with word-boundary name search
  const tagPath = `/json/stations/search?tag=${encodeURIComponent(params.effectiveQuery)}&hidebroken=true&order=clickcount&reverse=true&limit=35`;
  const rawByTag = await fetchRadioFromMirrors(mirrors, tagPath, params.signal);
  const tagTracks = filterAndMapRadioStations(rawByTag, queryLower, false);

  if (tagTracks.length >= 4) {
    return {
      tracks: tagTracks,
      originalQuery: params.originalQuery,
      effectiveQuery: params.effectiveQuery,
      translated: params.translated,
      source: 'radio-browser',
      hasMore: false,
      page: 1
    };
  }

  const namePath = `/json/stations/search?name=${encodeURIComponent(params.effectiveQuery)}&hidebroken=true&order=clickcount&reverse=true&limit=35`;
  const rawByName = await fetchRadioFromMirrors(mirrors, namePath, params.signal);
  const nameTracks = filterAndMapRadioStations(rawByName, queryLower, true);

  const merged: OnlineAudioTrack[] = [...tagTracks];
  const seenIds = new Set(merged.map((t) => t.id));
  const seenUrls = new Set(merged.map((t) => t.streamUrl.toLowerCase()));
  for (const track of nameTracks) {
    if (!seenIds.has(track.id) && !seenUrls.has(track.streamUrl.toLowerCase())) {
      seenIds.add(track.id);
      seenUrls.add(track.streamUrl.toLowerCase());
      merged.push(track);
      if (merged.length >= 20) break;
    }
  }

  return {
    tracks: merged,
    originalQuery: params.originalQuery,
    effectiveQuery: params.effectiveQuery,
    translated: params.translated,
    source: 'radio-browser',
    hasMore: false,
    page: 1
  };
}

// ============================================================================
// Public Search & Click-Reporting Entrypoints
// ============================================================================

export async function searchOnlineAudio(params: {
  category: OnlineAudioCategory;
  query: string;
  page?: number;
  radioTag?: string;
  signal?: AbortSignal;
}): Promise<SearchAudioResult> {
  assertOnline();

  const { originalQuery, effectiveQuery, translated } = translateFocusSearchQuery(
    params.query,
    params.category
  );
  const safePage =
    params.category === 'radio'
      ? 1
      : Math.min(OPENVERSE_MAX_PAGE, Math.max(1, Math.floor(params.page || 1)));

  const cacheKey = `${params.category}::${(params.radioTag || effectiveQuery).toLowerCase()}::p${safePage}`;
  const cached = getCachedSearch(cacheKey);
  if (cached) {
    return {
      ...cached,
      originalQuery,
      translated
    };
  }

  let result =
    params.category === 'radio'
      ? await searchRadioBrowser({
          originalQuery,
          effectiveQuery,
          translated,
          radioTag: params.radioTag,
          signal: params.signal
        })
      : await searchOpenverse({
          category: params.category,
          originalQuery,
          effectiveQuery,
          translated,
          page: safePage,
          signal: params.signal
        });

  // SCH-P2-11: If a multi-word Openverse query returns 0 hits on page 1, automatically retry
  // once with the core keyword so curated/bilingual searches avoid unnecessary empty states.
  if (params.category !== 'radio' && safePage === 1 && result.tracks.length === 0) {
    const tokens = effectiveQuery.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      const genericModifiers = new Set([
        'soft',
        'calm',
        'gentle',
        'relaxing',
        'slow',
        'quiet',
        'smooth',
        'deep',
        'light'
      ]);
      const fallbackKeyword =
        tokens.find((token) => !genericModifiers.has(token.toLowerCase())) || tokens[0];
      if (fallbackKeyword && fallbackKeyword.toLowerCase() !== effectiveQuery.toLowerCase()) {
        result = await searchOpenverse({
          category: params.category,
          originalQuery,
          effectiveQuery: fallbackKeyword,
          translated,
          page: safePage,
          signal: params.signal
        });
      }
    }
  }

  setCachedSearch(cacheKey, result);
  return result;
}

/**
 * Courtesy Radio Browser station click counter (fire-and-forget, never blocks playback).
 * Safely skipped when offline or when running in test environment without mocked fetch.
 */
export function reportRadioStationClick(stationId: string): void {
  const cleanId = cleanText(stationId);
  if (!cleanId) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (typeof fetch !== 'function') return;

  const isTestEnv =
    (typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test') ||
    (typeof process !== 'undefined' && Boolean(process.env?.VITEST));
  const isMockedFetch = typeof (fetch as unknown as { mock?: unknown }).mock === 'object';

  if (isTestEnv && !isMockedFetch) {
    return;
  }

  try {
    const endpoint = `${activeRadioBaseUrl}/json/url/${encodeURIComponent(cleanId)}`;
    void Promise.resolve(fetch(endpoint, { method: 'GET', keepalive: true })).catch(() => {
      // Courtesy telemetry — silently ignore network failures
    });
  } catch {
    // Never block or throw during playback
  }
}
