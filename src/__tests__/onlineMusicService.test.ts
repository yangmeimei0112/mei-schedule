import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LUCIDE_ICON_MAP, normalizeLucideIconName } from '../components/BrandMark';
import {
  CURATED_AMBIENT_CHIPS,
  CURATED_MUSIC_CHIPS,
  CURATED_RADIO_CHIPS,
  OnlineMusicSearchError,
  clearOnlineMusicCacheForTests,
  formatTrackDuration,
  reportRadioStationClick,
  searchOnlineAudio,
  translateFocusSearchQuery
} from '../services/onlineMusicService';

function mockJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  } as unknown as Response;
}

describe('onlineMusicService: Openverse (Jamendo + Freesound), Radio Browser, Bilingual Mapper & Resilience', () => {
  beforeEach(() => {
    clearOnlineMusicCacheForTests();
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      configurable: true,
      writable: true
    });
  });

  afterEach(() => {
    clearOnlineMusicCacheForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('registers every curated chip Lucide icon explicitly in BrandMark LUCIDE_ICON_MAP', () => {
    const allChips = [...CURATED_MUSIC_CHIPS, ...CURATED_RADIO_CHIPS, ...CURATED_AMBIENT_CHIPS];
    expect(allChips.length).toBeGreaterThanOrEqual(20);
    for (const chip of allChips) {
      const normalized = normalizeLucideIconName(chip.icon);
      expect(
        LUCIDE_ICON_MAP[normalized],
        `Chip "${chip.id}" references unregistered icon "${chip.icon}"`
      ).toBeDefined();
    }
  });

  it('translates Traditional Chinese focus queries into high-hit English search terms while passing English through', () => {
    expect(translateFocusSearchQuery('雨聲', 'ambient')).toEqual({
      originalQuery: '雨聲',
      effectiveQuery: 'rain ambient',
      translated: true
    });
    expect(translateFocusSearchQuery('咖啡廳', 'ambient')).toEqual({
      originalQuery: '咖啡廳',
      effectiveQuery: 'coffee shop ambience',
      translated: true
    });
    expect(translateFocusSearchQuery('咖啡廳', 'music')).toEqual({
      originalQuery: '咖啡廳',
      effectiveQuery: 'jazz coffee lounge',
      translated: true
    });
    expect(translateFocusSearchQuery('宮崎駿 鋼琴', 'music')).toMatchObject({
      translated: true
    });
    expect(translateFocusSearchQuery('宮崎駿 鋼琴', 'music').effectiveQuery).toContain('ghibli');
    expect(translateFocusSearchQuery('宮崎駿 鋼琴', 'music').effectiveQuery).toContain('piano');

    expect(translateFocusSearchQuery('Lo-Fi 讀書', 'music')).toEqual({
      originalQuery: 'Lo-Fi 讀書',
      effectiveQuery: 'lofi study chill',
      translated: true
    });

    expect(translateFocusSearchQuery('soft piano', 'music')).toEqual({
      originalQuery: 'soft piano',
      effectiveQuery: 'soft piano',
      translated: false
    });

    expect(translateFocusSearchQuery('無法辨識的中文詞', 'ambient')).toEqual({
      originalQuery: '無法辨識的中文詞',
      effectiveQuery: 'ambient nature sound',
      translated: true
    });

    expect(formatTrackDuration(185)).toBe('3:05');
    expect(formatTrackDuration(3665)).toBe('1:01:05');
  });

  it('searches Openverse Jamendo light music with full CC catalog, clamps page <= 12 & page_size <= 20, and extracts CC attribution', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({
        result_count: 100,
        page_count: 15,
        results: [
          {
            id: 'jam-101',
            title: 'Quiet Morning Piano',
            creator: 'Sora Sato',
            creator_url: 'https://www.jamendo.com/artist/sora',
            url: 'https://prod-1.storage.jamendo.com/?trackid=101&format=mp32',
            thumbnail: 'https://api.openverse.org/v1/audio/jam-101/thumb/',
            duration: 214000,
            license: 'by-nc-sa',
            license_version: '4.0',
            license_url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
            foreign_landing_url: 'https://www.jamendo.com/track/101',
            attribution: '"Quiet Morning Piano" by Sora Sato is licensed under CC BY-NC-SA 4.0.',
            tags: [{ name: 'piano' }, { name: 'calm' }]
          },
          {
            id: 'jam-http-bad',
            title: 'Insecure HTTP Track',
            creator: 'Bad Host',
            url: 'http://insecure.example.com/bad.mp3',
            duration: 120000
          }
        ]
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await searchOnlineAudio({
      category: 'music',
      query: '鋼琴',
      page: 25 // exceeds anonymous cap 12
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(requestedUrl.origin).toBe('https://api.openverse.org');
    expect(requestedUrl.searchParams.get('source')).toBe('jamendo');
    expect(requestedUrl.searchParams.get('q')).toBe('soft piano relaxing');
    expect(requestedUrl.searchParams.get('page')).toBe('12');
    expect(Number(requestedUrl.searchParams.get('page_size'))).toBeLessThanOrEqual(20);
    // Per Q5=A: must NOT pass license_type=commercial
    expect(requestedUrl.searchParams.get('license_type')).toBeNull();

    expect(res.source).toBe('openverse');
    expect(res.translated).toBe(true);
    expect(res.page).toBe(12);
    expect(res.hasMore).toBe(false);
    expect(res.tracks).toHaveLength(1);
    expect(res.tracks[0]).toMatchObject({
      id: 'ov-jamendo-jam-101',
      title: 'Quiet Morning Piano',
      artist: 'Sora Sato',
      category: 'music',
      source: 'jamendo',
      streamUrl: 'https://prod-1.storage.jamendo.com/?trackid=101&format=mp32',
      durationSec: 214,
      license: 'CC BY-NC-SA 4.0',
      licenseVersion: '4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
      sourceUrl: 'https://www.jamendo.com/track/101',
      creatorUrl: 'https://www.jamendo.com/artist/sora'
    });
  });

  it('searches Openverse Freesound ambient preferring length=long and auto-falls back to length=medium when < 4 results', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          page_count: 1,
          results: [
            {
              id: 'fs-long-1',
              title: 'Deep Forest Rain',
              creator: 'FieldRec',
              url: 'https://cdn.freesound.org/previews/100/100_1-hq.mp3',
              duration: 720000,
              license: 'cc0',
              license_version: '1.0',
              license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
              foreign_landing_url: 'https://freesound.org/s/100/'
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          page_count: 2,
          results: [
            // Duplicate of fs-long-1 should be deduplicated
            {
              id: 'fs-long-1',
              title: 'Deep Forest Rain',
              creator: 'FieldRec',
              url: 'https://cdn.freesound.org/previews/100/100_1-hq.mp3',
              duration: 720000
            },
            {
              id: 'fs-med-2',
              title: 'Soft Window Drizzle',
              creator: 'RainMaker',
              url: 'https://cdn.freesound.org/previews/200/200_2-hq.mp3',
              duration: 180000,
              license: 'by',
              license_version: '4.0'
            }
          ]
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await searchOnlineAudio({
      category: 'ambient',
      query: '雨聲'
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[0][0] as string).searchParams.get('length')).toBe('long');
    expect(new URL(fetchMock.mock.calls[1][0] as string).searchParams.get('length')).toBe('medium');
    expect(res.tracks.map((t) => t.id)).toEqual(['ov-freesound-fs-long-1', 'ov-freesound-fs-med-2']);
    expect(res.tracks[0].license).toBe('CC0 1.0');
  });

  it('handles Openverse HTTP 401 pagination cap gracefully and surfaces RATE_LIMITED on HTTP 429', async () => {
    const fetch401 = vi.fn().mockResolvedValue(mockJsonResponse({ detail: 'pagination depth exceeded' }, 401));
    vi.stubGlobal('fetch', fetch401);

    const capResult = await searchOnlineAudio({ category: 'music', query: 'piano', page: 12 });
    expect(capResult.tracks).toEqual([]);
    expect(capResult.hasMore).toBe(false);

    clearOnlineMusicCacheForTests();
    const fetch429 = vi.fn().mockResolvedValue(mockJsonResponse({ detail: 'throttled' }, 429));
    vi.stubGlobal('fetch', fetch429);

    await expect(searchOnlineAudio({ category: 'music', query: 'piano' })).rejects.toMatchObject({
      code: 'RATE_LIMITED'
    });
  });

  it('discovers Radio Browser mirrors dynamically, fails over from broken mirror to de2, filters strictly to https + hls===0 + no noise, and reports clicks', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('all.api.radio-browser.info/json/servers')) {
        return mockJsonResponse([
          { name: 'de1.api.radio-browser.info' },
          { name: 'de2.api.radio-browser.info' }
        ]);
      }
      if (url.startsWith('https://de1.api.radio-browser.info')) {
        throw new TypeError('Failed to fetch de1');
      }
      if (url.startsWith('https://de2.api.radio-browser.info/json/stations/search')) {
        if (url.includes('tag=')) {
          return mockJsonResponse([
            {
              stationuuid: 'st-http',
              name: 'Insecure Lo-Fi',
              url_resolved: 'http://insecure.radio/stream',
              hls: 0,
              lastcheckok: 1
            },
            {
              stationuuid: 'st-hls',
              name: 'HLS Rain Radio',
              url_resolved: 'https://hls.radio/stream.m3u8',
              hls: 1,
              lastcheckok: 1
            },
            {
              stationuuid: 'st-xmas',
              name: 'Christmas FM',
              url_resolved: 'https://xmas.radio/live',
              hls: 0,
              lastcheckok: 1
            },
            {
              stationuuid: 'st-good',
              name: 'SomaFM Drone Zone',
              url_resolved: 'https://ice2.somafm.com/dronezone-128-mp3',
              homepage: 'https://somafm.com/dronezone/',
              favicon: 'https://somafm.com/img/dronezone.png',
              country: 'United States',
              codec: 'MP3',
              bitrate: 128,
              hls: 0,
              lastcheckok: 1,
              tags: 'ambient,rain,focus'
            }
          ]);
        }
        // Fallback name search includes substring noise "Kiss FM Ukrainian"
        return mockJsonResponse([
          {
            stationuuid: 'st-ukrainian',
            name: 'Kiss FM Ukrainian',
            url_resolved: 'https://online.kissfm.ua/KissFM',
            hls: 0,
            lastcheckok: 1,
            tags: 'pop,dance'
          },
          {
            stationuuid: 'st-rain-real',
            name: 'Gentle Rain Focus Radio',
            url_resolved: 'https://streams.example.org/rain.mp3',
            hls: 0,
            lastcheckok: 1,
            tags: 'rain,nature'
          }
        ]);
      }
      if (url.startsWith('https://de2.api.radio-browser.info/json/url/')) {
        return mockJsonResponse({ ok: true });
      }
      return mockJsonResponse([], 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await searchOnlineAudio({
      category: 'radio',
      query: 'rain'
    });

    expect(res.source).toBe('radio-browser');
    expect(res.tracks.map((t) => t.id)).toEqual(['st-good', 'st-rain-real']);
    expect(res.tracks.every((t) => t.streamUrl.startsWith('https://') && t.isLive)).toBe(true);
    expect(res.tracks.some((t) => t.title.includes('Ukrainian'))).toBe(false);
    expect(res.tracks.some((t) => t.title.includes('Christmas'))).toBe(false);

    // Courtesy click reporting uses the active failover mirror (de2)
    reportRadioStationClick('st-good');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://de2.api.radio-browser.info/json/url/st-good',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('serves repeated queries from 10-minute LRU cache without duplicate network calls', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({
        page_count: 1,
        results: [
          {
            id: 'cached-1',
            title: 'Cached Chill',
            creator: 'Lofi Bot',
            url: 'https://prod-1.storage.jamendo.com/?trackid=555&format=mp32',
            duration: 180000
          }
        ]
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = await searchOnlineAudio({ category: 'music', query: 'lofi chillhop' });
    const second = await searchOnlineAudio({ category: 'music', query: 'lofi chillhop' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.tracks[0].id).toBe('ov-jamendo-cached-1');
    expect(second.tracks[0].id).toBe('ov-jamendo-cached-1');
  });

  it('fails fast with structured OFFLINE error when navigator.onLine is false, and enforces timeout & external abort', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    Object.defineProperty(navigator, 'onLine', {
      value: false,
      configurable: true,
      writable: true
    });

    await expect(searchOnlineAudio({ category: 'music', query: 'piano' })).rejects.toSatisfy(
      (err: unknown) => err instanceof OnlineMusicSearchError && err.code === 'OFFLINE'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    // Restore online and verify external abort
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      configurable: true,
      writable: true
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      searchOnlineAudio({ category: 'music', query: 'piano', signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });

    // Verify 8-second timeout triggers TIMEOUT error
    vi.useFakeTimers();
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );
    vi.stubGlobal('fetch', hangingFetch);

    const promise = searchOnlineAudio({ category: 'music', query: 'timeout-check' });
    const expectation = expect(promise).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(8_500);
    await expectation;
  });
});
