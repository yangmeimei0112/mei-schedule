import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as focusAudioModule from '../services/focusAudioEngine';
import {
  FOCUS_AUDIO_STORAGE_KEY,
  LEGACY_FOCUS_AUDIO_STORAGE_KEY_V1,
  focusAudioEngine
} from '../services/focusAudioEngine';
import type { OnlineAudioTrack } from '../services/onlineMusicService';

class MockAudioElement {
  public static instances: MockAudioElement[] = [];

  public src: string;
  public loop = false;
  public preload = 'auto';
  public volume = 1;
  public muted = false;
  public currentTime = 0;
  public paused = true;
  public crossOrigin: string | null = null;
  public playCalls = 0;
  public pauseCalls = 0;

  private listeners = new Map<string, Set<() => void>>();

  constructor(url = '') {
    this.src = url;
    MockAudioElement.instances.push(this);
  }

  public addEventListener(event: string, cb: () => void): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(cb);
  }

  public removeEventListener(event: string, cb: () => void): void {
    this.listeners.get(event)?.delete(cb);
  }

  public removeAttribute(attr: string): void {
    if (attr === 'src') this.src = '';
  }

  public play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    return Promise.resolve();
  }

  public pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    this.dispatch('pause');
  }

  public dispatch(event: string): void {
    this.listeners.get(event)?.forEach((cb) => cb());
  }
}

const TRACK_1: OnlineAudioTrack = {
  id: 'ov-jamendo-1',
  title: 'Calm Morning Keys',
  artist: 'Aria Chen',
  category: 'music',
  source: 'jamendo',
  streamUrl: 'https://prod-1.storage.jamendo.com/?trackid=1&format=mp32',
  durationSec: 210,
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  sourceUrl: 'https://www.jamendo.com/track/1'
};

const TRACK_2: OnlineAudioTrack = {
  id: 'ov-jamendo-2',
  title: 'Midnight Study Beat',
  artist: 'LoFi Lab',
  category: 'music',
  source: 'jamendo',
  streamUrl: 'https://prod-1.storage.jamendo.com/?trackid=2&format=mp32',
  durationSec: 185,
  license: 'CC BY-NC 4.0'
};

const TRACK_3: OnlineAudioTrack = {
  id: 'ov-jamendo-3',
  title: 'Soft Rain Prelude',
  artist: 'Studio Kai',
  category: 'music',
  source: 'jamendo',
  streamUrl: 'https://prod-1.storage.jamendo.com/?trackid=3&format=mp32',
  durationSec: 240
};

const RADIO_1: OnlineAudioTrack = {
  id: 'station-uuid-99',
  title: 'SomaFM Groove Salad',
  artist: 'United States · MP3 · 128kbps',
  category: 'radio',
  source: 'radio-browser',
  streamUrl: 'https://ice2.somafm.com/groovesalad-128-mp3',
  isLive: true,
  license: '24/7 公開電台'
};

const AMBIENT_RAIN: OnlineAudioTrack = {
  id: 'ov-freesound-531497',
  title: 'Gentle Porch Rain',
  artist: 'FieldRecorder',
  category: 'ambient',
  source: 'freesound',
  streamUrl: 'https://cdn.freesound.org/previews/531/531497-hq.mp3',
  durationSec: 900,
  license: 'CC0 1.0'
};

describe('FocusAudioEngine: Dual-Channel Online Streaming, Queue/Loop, Dead-Link Skip, Persistence & Chime', () => {
  beforeEach(() => {
    MockAudioElement.instances = [];
    vi.stubGlobal('Audio', MockAudioElement);
    focusAudioEngine.__resetForTests();
  });

  afterEach(() => {
    focusAudioEngine.__resetForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('removes all legacy procedural synth exports and starts with clean v2 defaults', () => {
    expect('FOCUS_TRACK_OPTIONS' in focusAudioModule).toBe(false);
    expect('FOCUS_AMBIENT_OPTIONS' in focusAudioModule).toBe(false);

    const snap = focusAudioEngine.getSnapshot();
    expect(snap.musicTrack).toBeNull();
    expect(snap.ambientTrack).toBeNull();
    expect(snap.musicLoopMode).toBe('queue');
    expect(snap.isPlaying).toBe(false);
    expect(snap.autoSyncWithTimer).toBe(true);
    expect(snap.chimeEnabled).toBe(true);
  });

  it('plays music + ambient simultaneously on two independent HTMLAudioElements without setting crossOrigin', async () => {
    focusAudioEngine.selectMusicTrack(TRACK_1, [TRACK_1, TRACK_2], true);
    focusAudioEngine.selectAmbientTrack(AMBIENT_RAIN, true);
    focusAudioEngine.setMusicVolume(0.72);
    focusAudioEngine.setAmbientVolume(0.41);

    expect(MockAudioElement.instances).toHaveLength(2);
    const [musicEl, ambientEl] = MockAudioElement.instances;
    expect(musicEl.src).toBe(TRACK_1.streamUrl);
    expect(musicEl.crossOrigin).toBeNull();
    expect(musicEl.volume).toBe(0.72);
    expect(musicEl.loop).toBe(false); // queue mode with >1 items

    expect(ambientEl.src).toBe(AMBIENT_RAIN.streamUrl);
    expect(ambientEl.crossOrigin).toBeNull();
    expect(ambientEl.volume).toBe(0.41);
    expect(ambientEl.loop).toBe(true);

    musicEl.dispatch('playing');
    ambientEl.dispatch('playing');

    let snap = focusAudioEngine.getSnapshot();
    expect(snap.isPlaying).toBe(true);
    expect(snap.musicStatus).toBe('playing');
    expect(snap.ambientStatus).toBe('playing');

    // Toggle mute -> raising volume automatically unmutes
    focusAudioEngine.toggleMute();
    expect(focusAudioEngine.getSnapshot().isMuted).toBe(true);
    expect(musicEl.volume).toBe(0);
    expect(ambientEl.volume).toBe(0);

    focusAudioEngine.setAmbientVolume(0.5);
    snap = focusAudioEngine.getSnapshot();
    expect(snap.isMuted).toBe(false);
    expect(musicEl.volume).toBe(0.72);
    expect(ambientEl.volume).toBe(0.5);
  });

  it('supports single-loop vs queue auto-next on ended and prev/next wrap-around navigation', () => {
    focusAudioEngine.selectMusicTrack(TRACK_1, [TRACK_1, TRACK_2, TRACK_3], true);
    expect(focusAudioEngine.getSnapshot().musicTrack?.id).toBe(TRACK_1.id);

    // Queue mode: ended auto-advances to TRACK_2
    MockAudioElement.instances[0].dispatch('ended');
    expect(focusAudioEngine.getSnapshot().musicTrack?.id).toBe(TRACK_2.id);
    expect(focusAudioEngine.getSnapshot().musicQueueIndex).toBe(1);

    // Single-loop mode: ended restarts current track without advancing
    focusAudioEngine.setMusicLoopMode('single');
    const track2El = MockAudioElement.instances[MockAudioElement.instances.length - 1];
    expect(track2El.loop).toBe(true);
    const playsBefore = track2El.playCalls;
    track2El.dispatch('ended');
    expect(focusAudioEngine.getSnapshot().musicTrack?.id).toBe(TRACK_2.id);
    expect(track2El.playCalls).toBe(playsBefore + 1);

    // Manual next & prev wrap around
    focusAudioEngine.playNextTrack();
    expect(focusAudioEngine.getSnapshot().musicTrack?.id).toBe(TRACK_3.id);
    focusAudioEngine.playNextTrack();
    expect(focusAudioEngine.getSnapshot().musicTrack?.id).toBe(TRACK_1.id);
    focusAudioEngine.playPrevTrack();
    expect(focusAudioEngine.getSnapshot().musicTrack?.id).toBe(TRACK_3.id);
  });

  it('auto-skips dead links in queue mode and stops with error state once every track in queue fails', () => {
    focusAudioEngine.selectMusicTrack(TRACK_1, [TRACK_1, TRACK_2], true);

    // Track 1 errors -> auto-skips to Track 2 with concise Traditional Chinese notice
    MockAudioElement.instances[0].dispatch('error');
    let snap = focusAudioEngine.getSnapshot();
    expect(snap.musicTrack?.id).toBe(TRACK_2.id);
    expect(snap.isPlaying).toBe(true);
    expect(snap.errorMessage).toContain('自動切換下一首');

    // Track 2 also errors -> bounded guard stops infinite loop and reports error
    const track2El = MockAudioElement.instances[MockAudioElement.instances.length - 1];
    track2El.dispatch('error');
    snap = focusAudioEngine.getSnapshot();
    expect(snap.musicStatus).toBe('error');
    expect(snap.isPlaying).toBe(false);
    expect(snap.errorMessage).toContain('無法載入');

    // Retry clears error and reloads
    focusAudioEngine.retryPlayback();
    expect(focusAudioEngine.getSnapshot().isPlaying).toBe(true);
    expect(focusAudioEngine.getSnapshot().errorMessage).toBeNull();
  });

  it('reports Radio Browser click fire-and-forget when starting a radio station', () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    focusAudioEngine.selectMusicTrack(RADIO_1, [RADIO_1], true);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/json/url/station-uuid-99'),
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('persists favorites & recentTracks in v2 storage and migrates legacy v1 preferences safely without crashing', () => {
    // 1. Seed legacy v1 payload containing old enum IDs
    window.localStorage.removeItem(FOCUS_AUDIO_STORAGE_KEY);
    window.localStorage.setItem(
      LEGACY_FOCUS_AUDIO_STORAGE_KEY_V1,
      JSON.stringify({
        trackId: 'warm-lofi',
        ambientId: 'rain',
        musicVolume: 0.77,
        ambientVolume: 0.28,
        isMuted: true,
        autoSyncWithTimer: false,
        chimeEnabled: false
      })
    );

    focusAudioEngine.__hydrateFromStorageForTests();
    let snap = focusAudioEngine.getSnapshot();
    expect(snap.musicTrack).toBeNull();
    expect(snap.ambientTrack).toBeNull();
    expect(snap.musicVolume).toBe(0.77);
    expect(snap.ambientVolume).toBe(0.28);
    expect(snap.isMuted).toBe(true);
    expect(snap.autoSyncWithTimer).toBe(false);
    expect(snap.chimeEnabled).toBe(false);

    // 2. Toggle favorites & record recent tracks (persisted under v2)
    focusAudioEngine.toggleFavorite(TRACK_1);
    focusAudioEngine.toggleFavorite(AMBIENT_RAIN);
    focusAudioEngine.selectMusicTrack(TRACK_1, [TRACK_1, TRACK_2], false);
    focusAudioEngine.selectMusicTrack(TRACK_2, [TRACK_1, TRACK_2], false);
    focusAudioEngine.selectMusicTrack(TRACK_1, [TRACK_1, TRACK_2], false); // dedup moves TRACK_1 to top

    const storedV2 = JSON.parse(window.localStorage.getItem(FOCUS_AUDIO_STORAGE_KEY) || '{}');
    expect(storedV2.version).toBe(2);
    expect(storedV2.favorites.map((t: OnlineAudioTrack) => t.id)).toEqual([
      AMBIENT_RAIN.id,
      TRACK_1.id
    ]);
    expect(storedV2.recentTracks.map((t: OnlineAudioTrack) => t.id)).toEqual([
      TRACK_1.id,
      TRACK_2.id
    ]);

    // Unfavorite removes cleanly
    focusAudioEngine.toggleFavorite(TRACK_1);
    expect(focusAudioEngine.getSnapshot().favorites.map((t) => t.id)).toEqual([AMBIENT_RAIN.id]);
  });

  it('loads & clears local audio files cleanly without falling back to sky-piano or persisting local ObjectURL', () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createObjUrl = vi.fn().mockReturnValue('blob:mock-study-lofi');
    const revokeObjUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjUrl,
      configurable: true,
      writable: true
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjUrl,
      configurable: true,
      writable: true
    });

    try {
      const file = new File(['mock-audio-bytes'], 'study-lofi.mp3', { type: 'audio/mpeg' });
      const res = focusAudioEngine.loadLocalFile(file);

      expect(res.success).toBe(true);
      expect(res.fileName).toBe('study-lofi.mp3');
      expect(createObjUrl).toHaveBeenCalledTimes(1);

      let snap = focusAudioEngine.getSnapshot();
      expect(snap.hasLocalFile).toBe(true);
      expect(snap.localFileName).toBe('study-lofi.mp3');
      expect(snap.musicTrack?.source).toBe('local');
      expect(snap.isPlaying).toBe(true);

      // Persisted v2 MUST skip session-scoped local ObjectURL track
      const saved = JSON.parse(window.localStorage.getItem(FOCUS_AUDIO_STORAGE_KEY) || '{}');
      expect(saved.musicTrack).toBeNull();

      focusAudioEngine.clearLocalFile();
      expect(revokeObjUrl).toHaveBeenCalledWith('blob:mock-study-lofi');
      snap = focusAudioEngine.getSnapshot();
      expect(snap.hasLocalFile).toBe(false);
      expect(snap.localFileName).toBeNull();
      expect(snap.musicTrack).toBeNull();
      expect(snap.isPlaying).toBe(false);
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreate,
        configurable: true,
        writable: true
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevoke,
        configurable: true,
        writable: true
      });
    }
  });

  it('syncs MediaSession metadata/handlers and plays offline-safe completion chime', () => {
    const setActionHandler = vi.fn();
    const mediaSessionMock = {
      metadata: null as unknown,
      playbackState: 'none',
      setActionHandler
    };
    Object.defineProperty(navigator, 'mediaSession', {
      value: mediaSessionMock,
      configurable: true,
      writable: true
    });
    class MockMediaMetadata {
      public title: string;
      public artist: string;
      public album: string;
      constructor(init: { title: string; artist: string; album: string }) {
        this.title = init.title;
        this.artist = init.artist;
        this.album = init.album;
      }
    }
    vi.stubGlobal('MediaMetadata', MockMediaMetadata);

    focusAudioEngine.selectMusicTrack(TRACK_1, [TRACK_1, TRACK_2], true);
    expect(mediaSessionMock.playbackState).toBe('playing');
    expect(mediaSessionMock.metadata).toMatchObject({
      title: TRACK_1.title,
      artist: TRACK_1.artist,
      album: '咩時光 MeiSchedule'
    });
    expect(setActionHandler).toHaveBeenCalledWith('play', expect.any(Function));
    expect(setActionHandler).toHaveBeenCalledWith('pause', expect.any(Function));
    expect(setActionHandler).toHaveBeenCalledWith('previoustrack', expect.any(Function));
    expect(setActionHandler).toHaveBeenCalledWith('nexttrack', expect.any(Function));

    // Offline-safe completion chime respects chimeEnabled & forcePreview
    focusAudioEngine.setChimeEnabled(false);
    expect(focusAudioEngine.playCompletionChime(false)).toBe(false);
    expect(focusAudioEngine.playCompletionChime(true)).toBe(true);
  });
});
