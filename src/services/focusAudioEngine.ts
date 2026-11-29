// ============================================================================
// MeiSchedule — Dual-Channel Online Focus Audio Engine + Offline Chime
// Channel A: Light Music (Jamendo) / 24/7 Radio (Radio Browser) / Local Audio
// Channel B: Ambient Soundscape (Freesound) — independent loop & volume mixing
// ============================================================================

import {
  reportRadioStationClick,
  type OnlineAudioCategory,
  type OnlineAudioSource,
  type OnlineAudioTrack
} from './onlineMusicService';

export type FocusPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
export type FocusLoopMode = 'single' | 'queue';

export interface FocusAudioSnapshot {
  musicTrack: OnlineAudioTrack | null;
  ambientTrack: OnlineAudioTrack | null;
  musicQueue: OnlineAudioTrack[];
  musicQueueIndex: number;
  musicLoopMode: FocusLoopMode;
  musicVolume: number; // 0..1
  ambientVolume: number; // 0..1
  isMuted: boolean;
  isPlaying: boolean;
  musicStatus: FocusPlaybackStatus;
  ambientStatus: FocusPlaybackStatus;
  errorMessage: string | null;
  autoSyncWithTimer: boolean;
  chimeEnabled: boolean;
  localFileName: string | null;
  hasLocalFile: boolean;
  favorites: OnlineAudioTrack[];
  recentTracks: OnlineAudioTrack[];
}

interface PersistedFocusAudioV2 {
  version: 2;
  musicTrack: OnlineAudioTrack | null;
  ambientTrack: OnlineAudioTrack | null;
  musicLoopMode: FocusLoopMode;
  musicVolume: number;
  ambientVolume: number;
  isMuted: boolean;
  autoSyncWithTimer: boolean;
  chimeEnabled: boolean;
  favorites: OnlineAudioTrack[];
  recentTracks: OnlineAudioTrack[];
}

export const FOCUS_AUDIO_STORAGE_KEY = 'mei_schedule_focus_audio_v2';
export const LEGACY_FOCUS_AUDIO_STORAGE_KEY_V1 = 'mei_schedule_focus_audio_v1';

const MAX_FAVORITES = 50;
const MAX_RECENT_TRACKS = 20;

const DEFAULT_PERSISTED_STATE: Omit<PersistedFocusAudioV2, 'version'> = {
  musicTrack: null,
  ambientTrack: null,
  musicLoopMode: 'queue',
  musicVolume: 0.55,
  ambientVolume: 0.35,
  isMuted: false,
  autoSyncWithTimer: true,
  chimeEnabled: true,
  favorites: [],
  recentTracks: []
};

const VALID_CATEGORIES = new Set<OnlineAudioCategory>(['music', 'radio', 'ambient']);
const VALID_PERSISTABLE_SOURCES = new Set<OnlineAudioSource>([
  'jamendo',
  'freesound',
  'radio-browser'
]);

function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, Math.round(v * 100) / 100));
}

function sanitizePersistedTrack(raw: unknown): OnlineAudioTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<OnlineAudioTrack>;
  if (
    typeof candidate.id !== 'string' ||
    !candidate.id.trim() ||
    typeof candidate.title !== 'string' ||
    !candidate.title.trim() ||
    typeof candidate.artist !== 'string' ||
    typeof candidate.streamUrl !== 'string' ||
    !candidate.streamUrl.trim().toLowerCase().startsWith('https://') ||
    !candidate.category ||
    !VALID_CATEGORIES.has(candidate.category) ||
    !candidate.source ||
    !VALID_PERSISTABLE_SOURCES.has(candidate.source)
  ) {
    return null;
  }

  return {
    id: candidate.id.trim(),
    title: candidate.title.trim(),
    artist: candidate.artist.trim() || '未知創作者',
    category: candidate.category,
    source: candidate.source,
    streamUrl: candidate.streamUrl.trim(),
    artworkUrl:
      typeof candidate.artworkUrl === 'string' && candidate.artworkUrl.startsWith('https://')
        ? candidate.artworkUrl
        : undefined,
    durationSec:
      typeof candidate.durationSec === 'number' && Number.isFinite(candidate.durationSec) && candidate.durationSec > 0
        ? Math.round(candidate.durationSec)
        : undefined,
    isLive: Boolean(candidate.isLive),
    license: typeof candidate.license === 'string' ? candidate.license : undefined,
    licenseVersion: typeof candidate.licenseVersion === 'string' ? candidate.licenseVersion : undefined,
    licenseUrl: typeof candidate.licenseUrl === 'string' ? candidate.licenseUrl : undefined,
    sourceUrl: typeof candidate.sourceUrl === 'string' ? candidate.sourceUrl : undefined,
    creatorUrl: typeof candidate.creatorUrl === 'string' ? candidate.creatorUrl : undefined,
    attribution: typeof candidate.attribution === 'string' ? candidate.attribution : undefined,
    bitrateKbps:
      typeof candidate.bitrateKbps === 'number' && Number.isFinite(candidate.bitrateKbps)
        ? candidate.bitrateKbps
        : undefined,
    country: typeof candidate.country === 'string' ? candidate.country : undefined,
    tags: Array.isArray(candidate.tags)
      ? candidate.tags.filter((t): t is string => typeof t === 'string').slice(0, 4)
      : undefined
  };
}

function sanitizeTrackList(raw: unknown, cap: number): OnlineAudioTrack[] {
  if (!Array.isArray(raw)) return [];
  const out: OnlineAudioTrack[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const clean = sanitizePersistedTrack(item);
    if (clean && !seen.has(clean.id)) {
      seen.add(clean.id);
      out.push(clean);
      if (out.length >= cap) break;
    }
  }
  return out;
}

function readPersistedState(): Omit<PersistedFocusAudioV2, 'version'> {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_PERSISTED_STATE, favorites: [], recentTracks: [] };
  }

  try {
    const rawV2 = window.localStorage?.getItem(FOCUS_AUDIO_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<PersistedFocusAudioV2>;
      const musicTrack = sanitizePersistedTrack(parsed.musicTrack);
      const ambientTrack = sanitizePersistedTrack(parsed.ambientTrack);
      return {
        musicTrack: musicTrack && musicTrack.category !== 'ambient' ? musicTrack : null,
        ambientTrack: ambientTrack && ambientTrack.category === 'ambient' ? ambientTrack : null,
        musicLoopMode: parsed.musicLoopMode === 'single' ? 'single' : 'queue',
        musicVolume:
          typeof parsed.musicVolume === 'number'
            ? clampVolume(parsed.musicVolume)
            : DEFAULT_PERSISTED_STATE.musicVolume,
        ambientVolume:
          typeof parsed.ambientVolume === 'number'
            ? clampVolume(parsed.ambientVolume)
            : DEFAULT_PERSISTED_STATE.ambientVolume,
        isMuted: Boolean(parsed.isMuted),
        autoSyncWithTimer:
          typeof parsed.autoSyncWithTimer === 'boolean'
            ? parsed.autoSyncWithTimer
            : DEFAULT_PERSISTED_STATE.autoSyncWithTimer,
        chimeEnabled:
          typeof parsed.chimeEnabled === 'boolean'
            ? parsed.chimeEnabled
            : DEFAULT_PERSISTED_STATE.chimeEnabled,
        favorites: sanitizeTrackList(parsed.favorites, MAX_FAVORITES),
        recentTracks: sanitizeTrackList(parsed.recentTracks, MAX_RECENT_TRACKS)
      };
    }

    // Backward-compatible migration from legacy v1 preferences (ignoring old synth enum IDs)
    const rawV1 = window.localStorage?.getItem(LEGACY_FOCUS_AUDIO_STORAGE_KEY_V1);
    if (rawV1) {
      const legacy = JSON.parse(rawV1) as {
        musicVolume?: unknown;
        ambientVolume?: unknown;
        isMuted?: unknown;
        autoSyncWithTimer?: unknown;
        chimeEnabled?: unknown;
      };
      const migrated: Omit<PersistedFocusAudioV2, 'version'> = {
        ...DEFAULT_PERSISTED_STATE,
        musicVolume:
          typeof legacy.musicVolume === 'number'
            ? clampVolume(legacy.musicVolume)
            : DEFAULT_PERSISTED_STATE.musicVolume,
        ambientVolume:
          typeof legacy.ambientVolume === 'number'
            ? clampVolume(legacy.ambientVolume)
            : DEFAULT_PERSISTED_STATE.ambientVolume,
        isMuted: Boolean(legacy.isMuted),
        autoSyncWithTimer:
          typeof legacy.autoSyncWithTimer === 'boolean'
            ? legacy.autoSyncWithTimer
            : DEFAULT_PERSISTED_STATE.autoSyncWithTimer,
        chimeEnabled:
          typeof legacy.chimeEnabled === 'boolean'
            ? legacy.chimeEnabled
            : DEFAULT_PERSISTED_STATE.chimeEnabled,
        favorites: [],
        recentTracks: []
      };
      persistState(migrated);
      return migrated;
    }
  } catch {
    // Corrupted storage payload falls back cleanly to defaults
  }

  return { ...DEFAULT_PERSISTED_STATE, favorites: [], recentTracks: [] };
}

function persistState(state: Omit<PersistedFocusAudioV2, 'version'>): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedFocusAudioV2 = {
      version: 2,
      // Never persist session-scoped local ObjectURL tracks
      musicTrack:
        state.musicTrack && state.musicTrack.source !== 'local' ? state.musicTrack : null,
      ambientTrack:
        state.ambientTrack && state.ambientTrack.source !== 'local' ? state.ambientTrack : null,
      musicLoopMode: state.musicLoopMode,
      musicVolume: state.musicVolume,
      ambientVolume: state.ambientVolume,
      isMuted: state.isMuted,
      autoSyncWithTimer: state.autoSyncWithTimer,
      chimeEnabled: state.chimeEnabled,
      favorites: state.favorites.filter((t) => t.source !== 'local').slice(0, MAX_FAVORITES),
      recentTracks: state.recentTracks
        .filter((t) => t.source !== 'local')
        .slice(0, MAX_RECENT_TRACKS)
    };
    window.localStorage?.setItem(FOCUS_AUDIO_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota / privacy mode storage restrictions
  }
}

// ============================================================================
// Lightweight Lazy AudioContext Strictly for Offline Completion Chime
// ============================================================================

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// ============================================================================
// Dual-Channel HTMLAudioElement Focus Audio Engine
// ============================================================================

class FocusAudioEngine {
  private state: FocusAudioSnapshot;
  private listeners = new Set<(snap: FocusAudioSnapshot) => void>();

  // Channel A: Light Music / Radio Browser / Local File
  private musicAudioEl: HTMLAudioElement | null = null;
  private cleanupMusicListeners: (() => void) | null = null;

  // Channel B: Ambient Soundscape (Freesound)
  private ambientAudioEl: HTMLAudioElement | null = null;
  private cleanupAmbientListeners: (() => void) | null = null;

  // Session-only local file cache
  private localObjectUrl: string | null = null;
  private localTrack: OnlineAudioTrack | null = null;

  // Smooth fade-out timer & bounded queue error counter
  private fadeOutInterval: ReturnType<typeof setInterval> | null = null;
  private consecutiveQueueErrors = 0;

  // Lazy AudioContext reserved strictly for playCompletionChime
  private chimeCtx: AudioContext | null = null;
  private mediaSessionHandlersBound = false;

  constructor() {
    this.state = this.buildInitialState();
  }

  private buildInitialState(): FocusAudioSnapshot {
    const persisted = readPersistedState();
    const initialQueue = persisted.musicTrack ? [persisted.musicTrack] : [];
    return {
      musicTrack: persisted.musicTrack,
      ambientTrack: persisted.ambientTrack,
      musicQueue: initialQueue,
      musicQueueIndex: persisted.musicTrack ? 0 : -1,
      musicLoopMode: persisted.musicLoopMode,
      musicVolume: persisted.musicVolume,
      ambientVolume: persisted.ambientVolume,
      isMuted: persisted.isMuted,
      isPlaying: false,
      musicStatus: 'idle',
      ambientStatus: 'idle',
      errorMessage: null,
      autoSyncWithTimer: persisted.autoSyncWithTimer,
      chimeEnabled: persisted.chimeEnabled,
      localFileName: null,
      hasLocalFile: false,
      favorites: persisted.favorites,
      recentTracks: persisted.recentTracks
    };
  }

  public getSnapshot(): FocusAudioSnapshot {
    return {
      ...this.state,
      musicQueue: [...this.state.musicQueue],
      favorites: [...this.state.favorites],
      recentTracks: [...this.state.recentTracks]
    };
  }

  public subscribe(listener: (snap: FocusAudioSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((listener) => {
      try {
        listener(snap);
      } catch {
        // Isolate subscriber errors
      }
    });
  }

  private persist(): void {
    persistState({
      musicTrack: this.state.musicTrack,
      ambientTrack: this.state.ambientTrack,
      musicLoopMode: this.state.musicLoopMode,
      musicVolume: this.state.musicVolume,
      ambientVolume: this.state.ambientVolume,
      isMuted: this.state.isMuted,
      autoSyncWithTimer: this.state.autoSyncWithTimer,
      chimeEnabled: this.state.chimeEnabled,
      favorites: this.state.favorites,
      recentTracks: this.state.recentTracks
    });
  }

  private recordRecentTrack(track: OnlineAudioTrack): void {
    if (track.source === 'local') return;
    const filtered = this.state.recentTracks.filter((item) => item.id !== track.id);
    this.state.recentTracks = [track, ...filtered].slice(0, MAX_RECENT_TRACKS);
  }

  private clearFadeOutTimer(): void {
    if (this.fadeOutInterval) {
      clearInterval(this.fadeOutInterval);
      this.fadeOutInterval = null;
    }
  }

  private shouldMusicLoopNatively(track: OnlineAudioTrack | null): boolean {
    if (!track) return false;
    if (track.category === 'radio' || track.isLive) return false;
    if (track.source === 'local') return true;
    if (this.state.musicLoopMode === 'single') return true;
    return this.state.musicQueue.length <= 1;
  }

  private getEffectiveMusicVolume(): number {
    return this.state.isMuted ? 0 : this.state.musicVolume;
  }

  private getEffectiveAmbientVolume(): number {
    return this.state.isMuted ? 0 : this.state.ambientVolume;
  }

  private applyElementVolumes(): void {
    if (this.musicAudioEl) {
      try {
        this.musicAudioEl.volume = this.getEffectiveMusicVolume();
      } catch {
        // iOS Safari treats HTMLAudioElement.volume as read-only
      }
      try {
        this.musicAudioEl.muted = this.state.isMuted;
      } catch {}
    }
    if (this.ambientAudioEl) {
      try {
        this.ambientAudioEl.volume = this.getEffectiveAmbientVolume();
      } catch {}
      try {
        this.ambientAudioEl.muted = this.state.isMuted;
      } catch {}
    }
  }

  private teardownMusicElement(): void {
    if (this.cleanupMusicListeners) {
      this.cleanupMusicListeners();
      this.cleanupMusicListeners = null;
    }
    if (this.musicAudioEl) {
      try {
        this.musicAudioEl.pause();
      } catch {}
      try {
        this.musicAudioEl.removeAttribute?.('src');
        this.musicAudioEl.src = '';
      } catch {}
      this.musicAudioEl = null;
    }
  }

  private teardownAmbientElement(): void {
    if (this.cleanupAmbientListeners) {
      this.cleanupAmbientListeners();
      this.cleanupAmbientListeners = null;
    }
    if (this.ambientAudioEl) {
      try {
        this.ambientAudioEl.pause();
      } catch {}
      try {
        this.ambientAudioEl.removeAttribute?.('src');
        this.ambientAudioEl.src = '';
      } catch {}
      this.ambientAudioEl = null;
    }
  }

  private createPlainAudioElement(url: string, loop: boolean, volume: number): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null;
    try {
      // CRITICAL CORS RULE: Do NOT set crossOrigin = 'anonymous' by default.
      // Legacy Jamendo objects, Electron file:// (Origin: null), Capacitor iOS,
      // and heterogeneous Radio Browser servers often omit ACAO headers.
      const el = new Audio(url);
      el.loop = loop;
      el.preload = 'auto';
      try {
        el.volume = volume;
      } catch {}
      try {
        el.muted = this.state.isMuted;
      } catch {}
      return el;
    } catch {
      return null;
    }
  }

  private handleMusicChannelError(failedEl: HTMLAudioElement | null): void {
    if (failedEl && this.musicAudioEl !== failedEl) return;

    const currentTrack = this.state.musicTrack;
    const canAutoSkip =
      this.state.isPlaying &&
      this.state.musicLoopMode === 'queue' &&
      this.state.musicQueue.length > 1 &&
      currentTrack?.category === 'music' &&
      currentTrack.source !== 'local';

    if (canAutoSkip) {
      this.consecutiveQueueErrors += 1;
      if (this.consecutiveQueueErrors < this.state.musicQueue.length) {
        const nextIdx = (this.state.musicQueueIndex + 1) % this.state.musicQueue.length;
        const nextTrack = this.state.musicQueue[nextIdx];
        this.state.musicQueueIndex = nextIdx;
        this.state.musicTrack = nextTrack;
        this.state.errorMessage = '該曲目串流暫時無法載入，已自動切換下一首。';
        this.recordRecentTrack(nextTrack);
        this.persist();
        this.loadAndPlayMusicElement(nextTrack, true);
        this.syncMediaSession();
        this.emit();
        return;
      }
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.state.musicStatus = 'error';
    if (isOffline && currentTrack?.source !== 'local') {
      this.state.errorMessage = '目前處於離線狀態，無法播放線上串流，請恢復網路或改用本機音檔。';
    } else if (canAutoSkip && this.consecutiveQueueErrors >= this.state.musicQueue.length) {
      this.state.errorMessage = '目前清單內的曲目皆無法載入，請重試、更換關鍵字或匯入本機音檔。';
    } else if (currentTrack?.category === 'radio') {
      this.state.errorMessage = '該電台串流暫時無法連線，請重試、切換其他電台或改用本機音檔。';
    } else {
      this.state.errorMessage = '音訊串流載入失敗，請重試、切換其他曲目或匯入本機音檔。';
    }

    // If ambient channel is not actively playing either, stop overall playing state cleanly
    if (!this.state.ambientTrack || this.state.ambientStatus === 'error' || this.state.ambientStatus === 'idle') {
      this.state.isPlaying = false;
    }

    this.syncMediaSession();
    this.emit();
  }

  private handleAmbientChannelError(failedEl: HTMLAudioElement | null): void {
    if (failedEl && this.ambientAudioEl !== failedEl) return;

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.state.ambientStatus = 'error';
    this.state.errorMessage = isOffline
      ? '目前處於離線狀態，環境音無法串流載入，請恢復網路或改用本機音檔。'
      : '環境音串流載入失敗，請重試或切換其他環境音。';

    if (!this.state.musicTrack || this.state.musicStatus === 'error' || this.state.musicStatus === 'idle') {
      this.state.isPlaying = false;
    }

    this.syncMediaSession();
    this.emit();
  }

  private loadAndPlayMusicElement(track: OnlineAudioTrack, preserveStatusMsg = false): void {
    this.teardownMusicElement();
    if (!preserveStatusMsg) {
      this.state.errorMessage = null;
    }
    this.state.musicStatus = 'loading';

    if (track.source === 'radio-browser') {
      reportRadioStationClick(track.id);
    }

    const el = this.createPlainAudioElement(
      track.streamUrl,
      this.shouldMusicLoopNatively(track),
      this.getEffectiveMusicVolume()
    );
    if (!el) {
      this.state.musicStatus = 'playing';
      return;
    }

    this.musicAudioEl = el;

    const onPlaying = () => {
      if (this.musicAudioEl !== el) return;
      this.consecutiveQueueErrors = 0;
      this.state.musicStatus = 'playing';
      this.state.errorMessage = null;
      this.syncMediaSession();
      this.emit();
    };

    const onWaiting = () => {
      if (this.musicAudioEl !== el || !this.state.isPlaying) return;
      this.state.musicStatus = 'loading';
      this.emit();
    };

    const onPause = () => {
      if (this.musicAudioEl !== el) return;
      if (!this.state.isPlaying && this.state.musicStatus !== 'error') {
        this.state.musicStatus = 'paused';
        this.emit();
      }
    };

    const onEnded = () => {
      if (this.musicAudioEl !== el || !this.state.isPlaying) return;
      const active = this.state.musicTrack;
      if (!active) return;

      if (
        active.source !== 'local' &&
        active.category === 'music' &&
        this.state.musicLoopMode === 'queue' &&
        this.state.musicQueue.length > 1
      ) {
        this.playNextTrack();
        return;
      }

      // Single-loop or local file fallback if browser emitted ended despite loop=true
      try {
        el.currentTime = 0;
        const replay = el.play();
        if (replay && typeof replay.catch === 'function') {
          void replay.catch(() => {});
        }
      } catch {}
    };

    const onError = () => {
      this.handleMusicChannelError(el);
    };

    el.addEventListener('playing', onPlaying);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('error', onError);

    this.cleanupMusicListeners = () => {
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
    };

    try {
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (this.musicAudioEl !== el || !this.state.isPlaying) return;
            if (this.state.musicStatus === 'loading') {
              this.state.musicStatus = 'playing';
              this.syncMediaSession();
              this.emit();
            }
          })
          .catch((err: unknown) => {
            if (this.musicAudioEl !== el) return;
            const errName = (err as { name?: string })?.name;
            if (errName === 'AbortError') return;
            if (errName === 'NotAllowedError') {
              this.state.musicStatus = 'paused';
              this.state.isPlaying = false;
              this.state.errorMessage = '瀏覽器暫時阻擋自動播放，請再次點擊「播放」啟動音訊。';
              this.syncMediaSession();
              this.emit();
              return;
            }
            this.handleMusicChannelError(el);
          });
      }
    } catch {
      this.handleMusicChannelError(el);
    }
  }

  private loadAndPlayAmbientElement(track: OnlineAudioTrack): void {
    this.teardownAmbientElement();
    this.state.ambientStatus = 'loading';

    const el = this.createPlainAudioElement(
      track.streamUrl,
      true,
      this.getEffectiveAmbientVolume()
    );
    if (!el) {
      this.state.ambientStatus = 'playing';
      return;
    }

    this.ambientAudioEl = el;

    const onPlaying = () => {
      if (this.ambientAudioEl !== el) return;
      this.state.ambientStatus = 'playing';
      if (this.state.musicStatus !== 'error') {
        this.state.errorMessage = null;
      }
      this.syncMediaSession();
      this.emit();
    };

    const onWaiting = () => {
      if (this.ambientAudioEl !== el || !this.state.isPlaying) return;
      this.state.ambientStatus = 'loading';
      this.emit();
    };

    const onPause = () => {
      if (this.ambientAudioEl !== el) return;
      if (!this.state.isPlaying && this.state.ambientStatus !== 'error') {
        this.state.ambientStatus = 'paused';
        this.emit();
      }
    };

    const onError = () => {
      this.handleAmbientChannelError(el);
    };

    el.addEventListener('playing', onPlaying);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('pause', onPause);
    el.addEventListener('error', onError);

    this.cleanupAmbientListeners = () => {
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('error', onError);
    };

    try {
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (this.ambientAudioEl !== el || !this.state.isPlaying) return;
            if (this.state.ambientStatus === 'loading') {
              this.state.ambientStatus = 'playing';
              this.syncMediaSession();
              this.emit();
            }
          })
          .catch((err: unknown) => {
            if (this.ambientAudioEl !== el) return;
            const errName = (err as { name?: string })?.name;
            if (errName === 'AbortError') return;
            if (errName === 'NotAllowedError') {
              this.state.ambientStatus = 'paused';
              this.state.isPlaying = false;
              this.state.errorMessage = '瀏覽器暫時阻擋自動播放，請再次點擊「播放」啟動音訊。';
              this.syncMediaSession();
              this.emit();
              return;
            }
            this.handleAmbientChannelError(el);
          });
      }
    } catch {
      this.handleAmbientChannelError(el);
    }
  }

  private syncMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession) {
      return;
    }

    try {
      const ms = navigator.mediaSession;
      const active = this.state.musicTrack || this.state.ambientTrack;

      if (!active) {
        ms.playbackState = 'none';
        ms.metadata = null;
      } else {
        ms.playbackState = this.state.isPlaying ? 'playing' : 'paused';
        if (typeof MediaMetadata !== 'undefined') {
          ms.metadata = new MediaMetadata({
            title: active.title,
            artist: active.artist,
            album: '咩時光 MeiSchedule',
            artwork: active.artworkUrl
              ? [{ src: active.artworkUrl, sizes: '256x256', type: 'image/jpeg' }]
              : []
          });
        }
      }

      if (!this.mediaSessionHandlersBound && typeof ms.setActionHandler === 'function') {
        this.mediaSessionHandlersBound = true;
        ms.setActionHandler('play', () => this.start());
        ms.setActionHandler('pause', () => this.stop());
        ms.setActionHandler('previoustrack', () => this.playPrevTrack());
        ms.setActionHandler('nexttrack', () => this.playNextTrack());
      }
    } catch {
      // MediaSession is optional progressive enhancement across browsers
    }
  }

  // ==========================================================================
  // Public Playback, Queue, Loop, Volume & Library API
  // ==========================================================================

  public start(): void {
    this.clearFadeOutTimer();
    if (!this.state.musicTrack && !this.state.ambientTrack) {
      return;
    }

    this.state.isPlaying = true;
    this.state.errorMessage = null;
    this.consecutiveQueueErrors = 0;

    if (this.state.musicTrack) {
      if (this.musicAudioEl && this.musicAudioEl.src && this.state.musicStatus === 'paused') {
        const targetMusicEl = this.musicAudioEl;
        this.applyElementVolumes();
        this.state.musicStatus = 'loading';
        if (this.state.musicTrack.source === 'radio-browser') {
          reportRadioStationClick(this.state.musicTrack.id);
        }
        try {
          const p = targetMusicEl.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (this.musicAudioEl !== targetMusicEl || !this.state.isPlaying) return;
              if (this.state.musicStatus === 'loading') {
                this.state.musicStatus = 'playing';
                this.syncMediaSession();
                this.emit();
              }
            }).catch((err: unknown) => {
              if (this.musicAudioEl !== targetMusicEl) return;
              const name = (err as { name?: string })?.name;
              if (name === 'AbortError') return;
              if (name === 'NotAllowedError') {
                this.state.musicStatus = 'paused';
                this.state.isPlaying = false;
                this.state.errorMessage = '瀏覽器暫時阻擋自動播放，請再次點擊「播放」啟動音訊。';
                this.syncMediaSession();
                this.emit();
                return;
              }
              this.handleMusicChannelError(targetMusicEl);
            });
          }
        } catch {
          this.handleMusicChannelError(targetMusicEl);
        }
      } else {
        this.loadAndPlayMusicElement(this.state.musicTrack);
      }
    }

    if (this.state.ambientTrack) {
      if (this.ambientAudioEl && this.ambientAudioEl.src && this.state.ambientStatus === 'paused') {
        const targetAmbientEl = this.ambientAudioEl;
        this.applyElementVolumes();
        this.state.ambientStatus = 'loading';
        try {
          const p = targetAmbientEl.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (this.ambientAudioEl !== targetAmbientEl || !this.state.isPlaying) return;
              if (this.state.ambientStatus === 'loading') {
                this.state.ambientStatus = 'playing';
                this.syncMediaSession();
                this.emit();
              }
            }).catch((err: unknown) => {
              if (this.ambientAudioEl !== targetAmbientEl) return;
              const name = (err as { name?: string })?.name;
              if (name === 'AbortError') return;
              if (name === 'NotAllowedError') {
                this.state.ambientStatus = 'paused';
                this.state.isPlaying = false;
                this.state.errorMessage = '瀏覽器暫時阻擋自動播放，請再次點擊「播放」啟動音訊。';
                this.syncMediaSession();
                this.emit();
                return;
              }
              this.handleAmbientChannelError(targetAmbientEl);
            });
          }
        } catch {
          this.handleAmbientChannelError(targetAmbientEl);
        }
      } else {
        this.loadAndPlayAmbientElement(this.state.ambientTrack);
      }
    }

    this.syncMediaSession();
    this.emit();
  }

  public stop(immediate = false): void {
    this.clearFadeOutTimer();
    const wasPlaying = this.state.isPlaying;
    this.state.isPlaying = false;

    const pauseNow = () => {
      if (this.musicAudioEl) {
        try {
          this.musicAudioEl.pause();
        } catch {}
      }
      if (this.ambientAudioEl) {
        try {
          this.ambientAudioEl.pause();
        } catch {}
      }
      if (this.state.musicTrack && this.state.musicStatus !== 'error') {
        this.state.musicStatus = 'paused';
      } else if (!this.state.musicTrack) {
        this.state.musicStatus = 'idle';
      }
      if (this.state.ambientTrack && this.state.ambientStatus !== 'error') {
        this.state.ambientStatus = 'paused';
      } else if (!this.state.ambientTrack) {
        this.state.ambientStatus = 'idle';
      }
    };

    if (immediate || !wasPlaying || (!this.musicAudioEl && !this.ambientAudioEl)) {
      pauseNow();
      this.syncMediaSession();
      this.emit();
      return;
    }

    // Gentle volume fade-out (~200ms) before pausing
    const startMusicVol = this.getEffectiveMusicVolume();
    const startAmbientVol = this.getEffectiveAmbientVolume();
    let step = 0;
    const totalSteps = 4;

    if (this.state.musicTrack && this.state.musicStatus !== 'error') {
      this.state.musicStatus = 'paused';
    }
    if (this.state.ambientTrack && this.state.ambientStatus !== 'error') {
      this.state.ambientStatus = 'paused';
    }
    this.syncMediaSession();
    this.emit();

    this.fadeOutInterval = setInterval(() => {
      step += 1;
      const ratio = Math.max(0, 1 - step / totalSteps);
      if (this.musicAudioEl) {
        try {
          this.musicAudioEl.volume = startMusicVol * ratio;
        } catch {}
      }
      if (this.ambientAudioEl) {
        try {
          this.ambientAudioEl.volume = startAmbientVol * ratio;
        } catch {}
      }
      if (step >= totalSteps) {
        this.clearFadeOutTimer();
        if (!this.state.isPlaying) {
          pauseNow();
          this.applyElementVolumes();
        }
      }
    }, 50);
  }

  public togglePlay(): void {
    if (this.state.isPlaying) {
      this.stop();
    } else {
      this.start();
    }
  }

  public selectMusicTrack(
    track: OnlineAudioTrack,
    queue?: OnlineAudioTrack[],
    autoPlay = true
  ): void {
    this.clearFadeOutTimer();
    this.consecutiveQueueErrors = 0;
    this.state.musicTrack = track;
    this.state.errorMessage = null;

    if (queue && queue.length > 0) {
      const idx = queue.findIndex((item) => item.id === track.id);
      if (idx >= 0) {
        this.state.musicQueue = [...queue];
        this.state.musicQueueIndex = idx;
      } else {
        this.state.musicQueue = [track, ...queue];
        this.state.musicQueueIndex = 0;
      }
    } else {
      const existingIdx = this.state.musicQueue.findIndex((item) => item.id === track.id);
      if (existingIdx >= 0) {
        this.state.musicQueueIndex = existingIdx;
      } else {
        this.state.musicQueue = [track];
        this.state.musicQueueIndex = 0;
      }
    }

    this.recordRecentTrack(track);
    this.persist();

    if (autoPlay || this.state.isPlaying) {
      const wasStopped = !this.state.isPlaying;
      this.state.isPlaying = true;
      this.loadAndPlayMusicElement(track);
      // If user also had an ambient layer selected and was previously stopped, start ambient together
      if (wasStopped && this.state.ambientTrack && this.state.ambientStatus !== 'playing') {
        this.loadAndPlayAmbientElement(this.state.ambientTrack);
      }
    } else {
      this.teardownMusicElement();
      this.state.musicStatus = 'paused';
    }

    this.syncMediaSession();
    this.emit();
  }

  public clearMusicTrack(): void {
    this.clearFadeOutTimer();
    this.teardownMusicElement();
    this.consecutiveQueueErrors = 0;
    this.state.musicTrack = null;
    this.state.musicQueue = [];
    this.state.musicQueueIndex = -1;
    this.state.musicStatus = 'idle';
    if (this.state.ambientStatus !== 'error') {
      this.state.errorMessage = null;
    }
    if (!this.state.ambientTrack) {
      this.state.isPlaying = false;
    }
    this.persist();
    this.syncMediaSession();
    this.emit();
  }

  public selectAmbientTrack(track: OnlineAudioTrack | null, autoPlay = true): void {
    this.clearFadeOutTimer();

    if (!track) {
      this.teardownAmbientElement();
      this.state.ambientTrack = null;
      this.state.ambientStatus = 'idle';
      if (this.state.musicStatus !== 'error') {
        this.state.errorMessage = null;
      }
      if (!this.state.musicTrack) {
        this.state.isPlaying = false;
      }
      this.persist();
      this.syncMediaSession();
      this.emit();
      return;
    }

    this.state.ambientTrack = track;
    if (this.state.musicStatus !== 'error') {
      this.state.errorMessage = null;
    }
    this.recordRecentTrack(track);
    this.persist();

    if (autoPlay || this.state.isPlaying) {
      const wasStopped = !this.state.isPlaying;
      this.state.isPlaying = true;
      this.loadAndPlayAmbientElement(track);
      if (wasStopped && this.state.musicTrack && this.state.musicStatus !== 'playing') {
        this.loadAndPlayMusicElement(this.state.musicTrack);
      }
    } else {
      this.teardownAmbientElement();
      this.state.ambientStatus = 'paused';
    }

    this.syncMediaSession();
    this.emit();
  }

  public playNextTrack(): void {
    const len = this.state.musicQueue.length;
    if (len === 0) return;

    this.clearFadeOutTimer();
    this.consecutiveQueueErrors = 0;
    const nextIdx = len === 1 ? 0 : (this.state.musicQueueIndex + 1) % len;
    const nextTrack = this.state.musicQueue[nextIdx];
    this.state.musicQueueIndex = nextIdx;
    this.state.musicTrack = nextTrack;
    this.state.isPlaying = true;
    this.recordRecentTrack(nextTrack);
    this.persist();
    this.loadAndPlayMusicElement(nextTrack);
    this.syncMediaSession();
    this.emit();
  }

  public playPrevTrack(): void {
    const len = this.state.musicQueue.length;
    if (len === 0) return;

    this.clearFadeOutTimer();
    this.consecutiveQueueErrors = 0;
    const prevIdx = len === 1 ? 0 : (this.state.musicQueueIndex - 1 + len) % len;
    const prevTrack = this.state.musicQueue[prevIdx];
    this.state.musicQueueIndex = prevIdx;
    this.state.musicTrack = prevTrack;
    this.state.isPlaying = true;
    this.recordRecentTrack(prevTrack);
    this.persist();
    this.loadAndPlayMusicElement(prevTrack);
    this.syncMediaSession();
    this.emit();
  }

  public setMusicLoopMode(mode: FocusLoopMode): void {
    if (mode !== 'single' && mode !== 'queue') return;
    this.state.musicLoopMode = mode;
    if (this.musicAudioEl) {
      this.musicAudioEl.loop = this.shouldMusicLoopNatively(this.state.musicTrack);
    }
    this.persist();
    this.emit();
  }

  public setMusicVolume(volume: number): void {
    this.state.musicVolume = clampVolume(volume);
    if (this.state.musicVolume > 0 && this.state.isMuted) {
      this.state.isMuted = false;
    }
    this.applyElementVolumes();
    this.persist();
    this.emit();
  }

  public setAmbientVolume(volume: number): void {
    this.state.ambientVolume = clampVolume(volume);
    if (this.state.ambientVolume > 0 && this.state.isMuted) {
      this.state.isMuted = false;
    }
    this.applyElementVolumes();
    this.persist();
    this.emit();
  }

  public toggleMute(): void {
    this.state.isMuted = !this.state.isMuted;
    this.applyElementVolumes();
    this.persist();
    this.emit();
  }

  public setAutoSyncWithTimer(enabled: boolean): void {
    this.state.autoSyncWithTimer = Boolean(enabled);
    this.persist();
    this.emit();
  }

  public setChimeEnabled(enabled: boolean): void {
    this.state.chimeEnabled = Boolean(enabled);
    this.persist();
    this.emit();
  }

  public toggleFavorite(track: OnlineAudioTrack): void {
    if (!track || track.source === 'local') return;
    const exists = this.state.favorites.some((item) => item.id === track.id);
    if (exists) {
      this.state.favorites = this.state.favorites.filter((item) => item.id !== track.id);
    } else {
      this.state.favorites = [track, ...this.state.favorites].slice(0, MAX_FAVORITES);
    }
    this.persist();
    this.emit();
  }

  public retryPlayback(): void {
    if (!this.state.musicTrack && !this.state.ambientTrack) return;
    this.clearFadeOutTimer();
    this.consecutiveQueueErrors = 0;
    this.state.errorMessage = null;
    this.state.isPlaying = true;

    if (this.state.musicTrack) {
      this.loadAndPlayMusicElement(this.state.musicTrack);
    }
    if (this.state.ambientTrack) {
      this.loadAndPlayAmbientElement(this.state.ambientTrack);
    }
    this.syncMediaSession();
    this.emit();
  }

  public loadLocalFile(
    file: File,
    autoPlay = true
  ): { success: boolean; fileName: string | null } {
    if (!file) return { success: false, fileName: null };
    this.clearFadeOutTimer();
    this.revokeLocalObjectUrl();

    let objectUrl: string | null = null;
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objectUrl = URL.createObjectURL(file);
      } else {
        objectUrl = `blob:local-mock/${encodeURIComponent(file.name)}`;
      }
    } catch {
      objectUrl = null;
    }

    if (!objectUrl) {
      return { success: false, fileName: null };
    }

    this.localObjectUrl = objectUrl;
    const localTrack: OnlineAudioTrack = {
      id: 'local-file',
      title: file.name,
      artist: '本機音檔',
      category: 'music',
      source: 'local',
      streamUrl: objectUrl,
      isLive: false,
      license: '本機檔案'
    };
    this.localTrack = localTrack;

    this.state.localFileName = file.name;
    this.state.hasLocalFile = true;
    this.state.musicTrack = localTrack;
    this.state.musicQueue = [localTrack];
    this.state.musicQueueIndex = 0;
    this.state.errorMessage = null;
    this.consecutiveQueueErrors = 0;

    if (autoPlay || this.state.isPlaying) {
      this.state.isPlaying = true;
      this.loadAndPlayMusicElement(localTrack);
    } else {
      this.teardownMusicElement();
      this.state.musicStatus = 'paused';
    }

    this.persist();
    this.syncMediaSession();
    this.emit();
    return { success: true, fileName: file.name };
  }

  public selectLocalFile(autoPlay = true): void {
    if (!this.localTrack || !this.state.hasLocalFile) return;
    this.selectMusicTrack(this.localTrack, [this.localTrack], autoPlay);
  }

  public clearLocalFile(): void {
    const wasPlayingLocal = this.state.musicTrack?.source === 'local';
    if (wasPlayingLocal) {
      this.teardownMusicElement();
      this.state.musicTrack = null;
      this.state.musicQueue = [];
      this.state.musicQueueIndex = -1;
      this.state.musicStatus = 'idle';
      if (!this.state.ambientTrack) {
        this.state.isPlaying = false;
      }
    }
    this.revokeLocalObjectUrl();
    this.localTrack = null;
    this.state.localFileName = null;
    this.state.hasLocalFile = false;
    this.persist();
    this.syncMediaSession();
    this.emit();
  }

  private revokeLocalObjectUrl(): void {
    if (
      this.localObjectUrl &&
      typeof URL !== 'undefined' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      try {
        URL.revokeObjectURL(this.localObjectUrl);
      } catch {
        // Ignore
      }
    }
    this.localObjectUrl = null;
  }

  // ==========================================================================
  // Offline-Safe Completion Wind-Chime (Retained Lightweight Lazy AudioContext)
  // ==========================================================================

  private ensureChimeContext(): AudioContext | null {
    if (this.chimeCtx) {
      if (this.chimeCtx.state === 'suspended') {
        void this.chimeCtx.resume().catch(() => {});
      }
      return this.chimeCtx;
    }
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      this.chimeCtx = new Ctor();
      return this.chimeCtx;
    } catch {
      return null;
    }
  }

  /** Gentle C5-E5-G5-C6 ascending wind-chime harmonic chord on Pomodoro completion */
  public playCompletionChime(forcePreview = false): boolean {
    if (!forcePreview && !this.state.chimeEnabled) return false;
    const ctx = this.ensureChimeContext();
    if (!ctx) return true; // Gracefully acknowledged in headless/test runtime

    const chimeNotes = [72, 76, 79, 84]; // C5 - E5 - G5 - C6
    const now = ctx.currentTime;
    chimeNotes.forEach((midi, idx) => {
      const start = now + idx * 0.12;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiToFreq(midi), start);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(0.14, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 1.35);

      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 1.4);
    });
    return true;
  }

  /** Deterministic re-hydration helper for persistence & v1->v2 migration tests */
  public __hydrateFromStorageForTests(): void {
    this.stop(true);
    this.teardownMusicElement();
    this.teardownAmbientElement();
    this.revokeLocalObjectUrl();
    this.localTrack = null;
    this.consecutiveQueueErrors = 0;
    this.state = this.buildInitialState();
    this.emit();
  }

  /** Deterministic cleanup helper for unit tests */
  public __resetForTests(): void {
    this.stop(true);
    this.teardownMusicElement();
    this.teardownAmbientElement();
    this.revokeLocalObjectUrl();
    this.localTrack = null;
    this.consecutiveQueueErrors = 0;
    this.mediaSessionHandlersBound = false;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage?.removeItem(FOCUS_AUDIO_STORAGE_KEY);
        window.localStorage?.removeItem(LEGACY_FOCUS_AUDIO_STORAGE_KEY_V1);
      } catch {}
    }
    this.state = {
      ...DEFAULT_PERSISTED_STATE,
      musicQueue: [],
      musicQueueIndex: -1,
      isPlaying: false,
      musicStatus: 'idle',
      ambientStatus: 'idle',
      errorMessage: null,
      localFileName: null,
      hasLocalFile: false,
      favorites: [],
      recentTracks: []
    };
    this.emit();
  }
}

export const focusAudioEngine = new FocusAudioEngine();
