import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LucideIcon } from './BrandMark';
import { AudioLevelBars, BreathAura, LikeBurstLayer, OdometerNumber } from './UiMomentsPrimitives';
import {
  CURATED_AMBIENT_CHIPS,
  CURATED_MUSIC_CHIPS,
  CURATED_RADIO_CHIPS,
  formatTrackDuration,
  isAbortError,
  searchOnlineAudio,
  toSearchAudioError,
  type CuratedSearchChip,
  type OnlineAudioCategory,
  type OnlineAudioTrack,
  type SearchAudioError,
  type SearchAudioResult
} from '../services/onlineMusicService';
import { useFocusSession } from '../store/FocusSessionContext';
import { useScheduleStore } from '../store/useScheduleStore';
import { useBackdropDismissGuard } from '../utils/uiMomentsMotion';

const PRESET_DURATIONS = [
  { label: '經典番茄 25m', minutes: 25 },
  { label: '深度心流 50m', minutes: 50 },
  { label: '短暫衝刺 15m', minutes: 15 },
  { label: '短休息 5m', minutes: 5 }
];

type AudioPanelTab = OnlineAudioCategory | 'library';

interface TabSearchState {
  inputText: string;
  activeChipId: string | null;
  lastQuery: string;
  lastRadioTag?: string;
  result: SearchAudioResult | null;
  tracks: OnlineAudioTrack[];
  loading: boolean;
  loadingMore: boolean;
  error: SearchAudioError | null;
  initialized: boolean;
}

function createInitialTabState(defaultChip: CuratedSearchChip): TabSearchState {
  return {
    inputText: '',
    activeChipId: defaultChip.id,
    lastQuery: defaultChip.query,
    lastRadioTag: defaultChip.radioTag,
    result: null,
    tracks: [],
    loading: false,
    loadingMore: false,
    error: null,
    initialized: false
  };
}

const TAB_CHIPS: Record<OnlineAudioCategory, CuratedSearchChip[]> = {
  music: CURATED_MUSIC_CHIPS,
  radio: CURATED_RADIO_CHIPS,
  ambient: CURATED_AMBIENT_CHIPS
};

const TAB_PLACEHOLDERS: Record<OnlineAudioCategory, string> = {
  music: '搜尋輕音樂（繁中或英文，如：鋼琴、讀書、宮崎駿）',
  radio: '搜尋 24/7 電台（如：Lo-Fi、爵士、古典、環境）',
  ambient: '搜尋環境音（如：雨聲、森林、咖啡廳、海浪、壁爐）'
};

function getSourceDisplayName(track: OnlineAudioTrack): string {
  if (track.source === 'jamendo') return 'Jamendo';
  if (track.source === 'freesound') return 'Freesound';
  if (track.source === 'radio-browser') return '電台官網';
  return '本機音檔';
}

export default function FocusTimerModal() {
  const { activeModal, closeModal } = useScheduleStore();
  const {
    plannedMinutes,
    remainingSeconds,
    isRunning,
    categoryTag,
    targetTitle,
    audio,
    selectPreset,
    toggleRun,
    resetTimer,
    completeNow,
    selectMusicTrack,
    clearMusicTrack,
    selectAmbientTrack,
    playNextTrack,
    playPrevTrack,
    setMusicLoopMode,
    setMusicVolume,
    setAmbientVolume,
    toggleMute,
    toggleAudioPlay,
    retryPlayback,
    toggleFavoriteTrack,
    setAutoSync,
    setChimeEnabled,
    loadLocalAudioFile,
    selectLocalAudioFile,
    clearLocalAudioFile,
    previewChime
  } = useFocusSession();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [completeBurst, setCompleteBurst] = useState(0);
  const [activeTab, setActiveTab] = useState<AudioPanelTab>('music');
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );

  const [tabStates, setTabStates] = useState<Record<OnlineAudioCategory, TabSearchState>>(() => ({
    music: createInitialTabState(CURATED_MUSIC_CHIPS[0]),
    radio: createInitialTabState(CURATED_RADIO_CHIPS[0]),
    ambient: createInitialTabState(CURATED_AMBIENT_CHIPS[0])
  }));

  const abortControllersRef = useRef<Partial<Record<OnlineAudioCategory, AbortController>>>({});
  const initializedRef = useRef<Record<OnlineAudioCategory, boolean>>({
    music: false,
    radio: false,
    ambient: false
  });
  const backdropGuard = useBackdropDismissGuard(closeModal);

  // Track browser online/offline transitions cleanly
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Abort any in-flight search requests when modal closes or unmounts
  useEffect(() => {
    if (activeModal !== 'focus') {
      (Object.keys(abortControllersRef.current) as OnlineAudioCategory[]).forEach((cat) => {
        abortControllersRef.current[cat]?.abort();
        delete abortControllersRef.current[cat];
      });
    }
    return () => {
      (Object.keys(abortControllersRef.current) as OnlineAudioCategory[]).forEach((cat) => {
        abortControllersRef.current[cat]?.abort();
        delete abortControllersRef.current[cat];
      });
    };
  }, [activeModal]);

  const runSearch = useCallback(
    async (
      category: OnlineAudioCategory,
      opts: {
        query: string;
        radioTag?: string;
        chipId?: string | null;
        page?: number;
        append?: boolean;
      }
    ) => {
      abortControllersRef.current[category]?.abort();
      const controller = new AbortController();
      abortControllersRef.current[category] = controller;
      const targetPage = opts.page ?? 1;

      setTabStates((prev) => ({
        ...prev,
        [category]: {
          ...prev[category],
          activeChipId: opts.chipId !== undefined ? opts.chipId : prev[category].activeChipId,
          lastQuery: opts.query,
          lastRadioTag: opts.radioTag,
          loading: !opts.append,
          loadingMore: Boolean(opts.append),
          error: null,
          initialized: true
        }
      }));
      initializedRef.current[category] = true;

      try {
        const res = await searchOnlineAudio({
          category,
          query: opts.query,
          page: targetPage,
          radioTag: opts.radioTag,
          signal: controller.signal
        });

        if (controller.signal.aborted) return;

        setTabStates((prev) => {
          const prevTab = prev[category];
          let nextTracks = res.tracks;
          if (opts.append && prevTab.tracks.length > 0) {
            const seen = new Set(prevTab.tracks.map((t) => t.id));
            nextTracks = [...prevTab.tracks, ...res.tracks.filter((t) => !seen.has(t.id))];
          }
          return {
            ...prev,
            [category]: {
              ...prevTab,
              result: res,
              tracks: nextTracks,
              loading: false,
              loadingMore: false,
              error: null,
              initialized: true
            }
          };
        });
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) return;
        const parsedErr = toSearchAudioError(err);
        if (parsedErr.code === 'OFFLINE') {
          setIsOffline(true);
        }
        setTabStates((prev) => ({
          ...prev,
          [category]: {
            ...prev[category],
            loading: false,
            loadingMore: false,
            error: parsedErr,
            initialized: true
          }
        }));
      }
    },
    []
  );

  // Auto-fetch default curated query on first visit to each explore tab
  useEffect(() => {
    if (activeModal !== 'focus') return;
    if (activeTab === 'library') return;
    if (initializedRef.current[activeTab]) return;

    const defaultChip = TAB_CHIPS[activeTab][0];
    void runSearch(activeTab, {
      query: defaultChip.query,
      radioTag: defaultChip.radioTag,
      chipId: defaultChip.id,
      page: 1,
      append: false
    });
  }, [activeModal, activeTab, runSearch]);

  if (activeModal !== 'focus') return null;

  const totalSeconds = plannedMinutes * 60;
  const progressRatio = totalSeconds > 0 ? (totalSeconds - remainingSeconds) / totalSeconds : 0;
  const radius = 78;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progressRatio);

  const minsDisplay = String(Math.floor(remainingSeconds / 60)).padStart(2, '0');
  const secsDisplay = String(remainingSeconds % 60).padStart(2, '0');

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      loadLocalAudioFile(file);
    }
    e.target.value = '';
  };

  const favoriteIds = new Set(audio.favorites.map((t) => t.id));
  const exploreCategory: OnlineAudioCategory | null = activeTab === 'library' ? null : activeTab;
  const currentTabState = exploreCategory ? tabStates[exploreCategory] : null;

  const hasOnlyError =
    audio.musicStatus === 'error' &&
    (!audio.ambientTrack || audio.ambientStatus === 'error' || audio.ambientStatus === 'idle');
  const audioLive = audio.isPlaying && !audio.isMuted && !hasOnlyError;
  const audioLoading =
    audio.isPlaying &&
    (audio.musicStatus === 'loading' || audio.ambientStatus === 'loading') &&
    audio.musicStatus !== 'playing' &&
    audio.ambientStatus !== 'playing';

  const activeBannerErrorMessage =
    audio.errorMessage ||
    currentTabState?.error?.message ||
    (isOffline ? '目前處於離線狀態，無法搜尋或串流線上音庫，可點右側按鈕匯入本機音檔。' : null);

  const handleHeaderPlayToggle = () => {
    if (!audio.musicTrack && !audio.ambientTrack) {
      // Convenience: if user taps Play before selecting a track, start the first loaded result
      const candidateCategory: OnlineAudioCategory = exploreCategory ?? 'music';
      const firstTrack = tabStates[candidateCategory].tracks[0];
      if (firstTrack) {
        if (firstTrack.category === 'ambient') {
          selectAmbientTrack(firstTrack, true);
        } else {
          selectMusicTrack(firstTrack, tabStates[candidateCategory].tracks, true);
        }
        return;
      }
    }
    toggleAudioPlay();
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!exploreCategory || !currentTabState) return;
    const trimmed = currentTabState.inputText.trim();
    if (!trimmed) {
      const defaultChip = TAB_CHIPS[exploreCategory][0];
      void runSearch(exploreCategory, {
        query: defaultChip.query,
        radioTag: defaultChip.radioTag,
        chipId: defaultChip.id,
        page: 1,
        append: false
      });
      return;
    }
    void runSearch(exploreCategory, {
      query: trimmed,
      radioTag: undefined,
      chipId: null,
      page: 1,
      append: false
    });
  };

  const handleChipClick = (category: OnlineAudioCategory, chip: CuratedSearchChip) => {
    setTabStates((prev) => ({
      ...prev,
      [category]: {
        ...prev[category],
        inputText: '',
        activeChipId: chip.id
      }
    }));
    void runSearch(category, {
      query: chip.query,
      radioTag: chip.radioTag,
      chipId: chip.id,
      page: 1,
      append: false
    });
  };

  const handleRetryBanner = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
      setIsOffline(false);
    }
    if (audio.errorMessage && (audio.musicTrack || audio.ambientTrack)) {
      retryPlayback();
      return;
    }
    if (exploreCategory && currentTabState) {
      void runSearch(exploreCategory, {
        query: currentTabState.inputText.trim() || currentTabState.lastQuery,
        radioTag: currentTabState.inputText.trim() ? undefined : currentTabState.lastRadioTag,
        chipId: currentTabState.activeChipId,
        page: 1,
        append: false
      });
    }
  };

  const handleSelectTrackFromList = (track: OnlineAudioTrack, list: OnlineAudioTrack[]) => {
    if (track.category === 'ambient') {
      if (audio.ambientTrack?.id === track.id && audio.isPlaying) {
        selectAmbientTrack(null, false);
        return;
      }
      selectAmbientTrack(track, true);
      return;
    }

    if (audio.musicTrack?.id === track.id) {
      toggleAudioPlay();
      return;
    }

    const playableQueue = list.filter((item) => item.category !== 'ambient');
    selectMusicTrack(track, playableQueue.length > 0 ? playableQueue : [track], true);
  };

  const renderAttribution = (track: OnlineAudioTrack, testId: string) => {
    if (track.source === 'local') return null;
    return (
      <div
        data-testid={testId}
        className="flex items-center gap-1.5 flex-wrap text-[10px] text-[var(--text-muted)] leading-snug"
      >
        {track.creatorUrl ? (
          <a
            href={track.creatorUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:underline text-[var(--text-main)]/85 truncate max-w-[120px]"
          >
            {track.artist}
          </a>
        ) : (
          <span className="truncate max-w-[120px]">{track.artist}</span>
        )}
        {track.license && (
          <>
            <span aria-hidden="true">·</span>
            {track.licenseUrl ? (
              <a
                href={track.licenseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="theme-accent-deep hover:underline font-semibold"
              >
                {track.license}
              </a>
            ) : (
              <span className="font-semibold">{track.license}</span>
            )}
          </>
        )}
        {track.sourceUrl && (
          <>
            <span aria-hidden="true">·</span>
            <a
              href={track.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 theme-accent-deep hover:underline font-semibold"
            >
              <span>{getSourceDisplayName(track)}</span>
              <LucideIcon name="external-link" size={10} />
            </a>
          </>
        )}
      </div>
    );
  };

  const renderTrackRow = (track: OnlineAudioTrack, list: OnlineAudioTrack[], prefix: string) => {
    const isActive =
      track.category === 'ambient'
        ? audio.ambientTrack?.id === track.id
        : audio.musicTrack?.id === track.id;
    const isChannelLoading =
      isActive &&
      audio.isPlaying &&
      (track.category === 'ambient'
        ? audio.ambientStatus === 'loading'
        : audio.musicStatus === 'loading');
    const isFav = favoriteIds.has(track.id);
    const durationText = formatTrackDuration(track.durationSec);
    const favTestId =
      prefix === 'focus-result'
        ? `focus-favorite-btn-${track.id}`
        : `${prefix}-favorite-btn-${track.id}`;

    return (
      <div
        key={`${prefix}-${track.id}`}
        data-testid={`${prefix}-item-${track.id}`}
        className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border transition-colors ${
          isActive
            ? 'bg-[var(--accent-soft-bg)]/70 border-[var(--accent-primary)] text-[var(--text-main)]'
            : 'bg-[var(--surface-glass)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:border-[var(--border-hover)] hover:text-[var(--text-main)]'
        }`}
      >
        <button
          type="button"
          data-testid={`${prefix}-play-${track.id}`}
          aria-pressed={isActive}
          onClick={() => handleSelectTrackFromList(track, list)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left"
        >
          <span
            className={`w-6 h-6 rounded-lg inline-flex items-center justify-center shrink-0 ${
              isActive ? 'theme-accent-solid' : 'bg-[var(--surface-subtle)] text-[var(--text-muted)]'
            }`}
          >
            {isChannelLoading ? (
              <LucideIcon name="loader-2" size={12} className="animate-spin" />
            ) : (
              <LucideIcon
                name={isActive && audio.isPlaying ? 'pause' : 'play'}
                size={11}
              />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-extrabold text-[var(--text-main)] truncate">
              {track.title}
            </div>
            <div className="text-[10px] text-[var(--text-muted)] truncate">
              {track.artist}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {track.isLive ? (
              <span className="px-1.5 py-0.5 rounded-md text-[9px] font-extrabold theme-accent-soft border">
                LIVE
              </span>
            ) : durationText ? (
              <span className="font-mono text-[10px] text-[var(--text-muted)]">{durationText}</span>
            ) : null}
            {track.license && !track.isLive && (
              <span className="hidden sm:inline-block px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-[var(--surface-subtle)] text-[var(--text-muted)]">
                {track.license.replace(/\s+\d+\.\d+$/, '')}
              </span>
            )}
          </div>
        </button>

        {track.source !== 'local' && (
          <button
            type="button"
            data-testid={favTestId}
            onClick={(e) => {
              e.stopPropagation();
              toggleFavoriteTrack(track);
            }}
            aria-label={isFav ? `取消收藏 ${track.title}` : `收藏 ${track.title}`}
            aria-pressed={isFav}
            className={`p-1.5 rounded-lg transition-colors shrink-0 ${
              isFav
                ? 'text-rose-500 bg-rose-500/10'
                : 'text-[var(--text-muted)] hover:text-rose-500 hover:bg-[var(--surface-subtle)]'
            }`}
          >
            <LucideIcon name="heart" size={13} className={isFav ? 'fill-current' : ''} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="focus-timer-modal"
      className="um-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/55 backdrop-blur-md"
      {...backdropGuard}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="專注番茄鐘計時器"
        onClick={(e) => e.stopPropagation()}
        className="um-modal-enter landscape-compact-modal max-h-dvh-90 overflow-y-auto w-full max-w-xl bento-glass-card p-4 sm:p-6 space-y-4 text-center"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-sm font-extrabold text-[var(--text-main)]">
            <LucideIcon name="timer" size={18} className="theme-accent-text" />
            <span>咩時光專注番茄鐘</span>
          </div>
          <div className="flex items-center gap-1.5">
            {(isRunning || audio.isPlaying) && (
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold theme-accent-soft border">
                關閉後持續背景運作
              </span>
            )}
            <button
              type="button"
              onClick={closeModal}
              aria-label="關閉番茄鐘"
              className="p-1.5 rounded-xl hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] transition-colors"
            >
              <LucideIcon name="x" size={18} />
            </button>
          </div>
        </div>

        {/* Target Event Label */}
        <div className="space-y-0.5">
          <p className="text-[11px] text-[var(--text-muted)]">目前專注目標</p>
          <p className="text-sm sm:text-base font-extrabold text-[var(--text-main)] schedule-title-wrap">
            {targetTitle ? targetTitle : `自由專注（#${categoryTag}）`}
          </p>
        </div>

        {/* Circular SVG Progress Ring + GPU Breath Aura */}
        <div className="relative inline-flex items-center justify-center p-2">
          <BreathAura active={isRunning} data-testid="focus-breath-aura" />
          <svg width="184" height="184" viewBox="0 0 184 184" className="relative z-10 -rotate-90">
            <circle
              cx="92"
              cy="92"
              r={radius}
              fill="none"
              stroke="var(--accent-soft-bg)"
              strokeWidth="9"
            />
            <circle
              cx="92"
              cy="92"
              r={radius}
              fill="none"
              stroke="url(#focusGradient)"
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-500 ease-out"
            />
            <defs>
              <linearGradient id="focusGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="var(--accent-primary)" />
                <stop offset="100%" stopColor="var(--accent-hover)" />
              </linearGradient>
            </defs>
          </svg>
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center">
            <span
              data-testid="focus-timer-display"
              className="font-mono text-4xl font-extrabold tracking-tight text-[var(--text-main)] tabular-nums"
            >
              <OdometerNumber value={`${minsDisplay}:${secsDisplay}`} />
            </span>
            <span className="text-[11px] font-semibold text-[var(--text-muted)] mt-1">
              {isRunning ? '專注進行中' : '準備就緒'}
            </span>
          </div>
        </div>

        {/* Presets */}
        <div className="flex items-center justify-center gap-1.5 flex-wrap">
          {PRESET_DURATIONS.map((preset) => (
            <button
              key={preset.minutes}
              type="button"
              onClick={() => selectPreset(preset.minutes)}
              className={`px-2.5 py-1 rounded-xl text-xs font-bold transition-colors ${
                plannedMinutes === preset.minutes
                  ? 'theme-accent-solid'
                  : 'bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* Primary Timer Controls */}
        <div className="flex items-center justify-center gap-2 sm:gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={resetTimer}
            className="btn-sky-secondary px-3 py-2.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
          >
            <LucideIcon name="rotate-ccw" size={14} />
            <span>重設</span>
          </button>

          <button
            type="button"
            data-testid="focus-timer-toggle-btn"
            onClick={toggleRun}
            className="btn-sky-primary px-5 sm:px-6 py-2.5 rounded-xl text-sm font-extrabold inline-flex items-center gap-1.5"
          >
            <LucideIcon name={isRunning ? 'pause' : 'play'} size={16} />
            <span>{isRunning ? '暫停' : '開始專注'}</span>
          </button>

          <button
            type="button"
            data-testid="focus-complete-record-btn"
            onClick={() => {
              setCompleteBurst((n) => n + 1);
              completeNow(true);
            }}
            className="relative px-3 py-2.5 rounded-xl text-xs font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-400/30 hover:bg-emerald-500/25 transition-colors inline-flex items-center gap-1"
          >
            <LucideIcon name="circle-check" size={14} />
            <span>完成並紀錄</span>
            <LikeBurstLayer triggerKey={completeBurst} />
          </button>
        </div>

        {/* ================================================================= */}
        {/* Online Dual-Channel Focus Music, 24/7 Radio & Ambient Search Bar  */}
        {/* ================================================================= */}
        <section
          data-testid="focus-music-panel"
          className="text-left p-3.5 sm:p-4 rounded-2xl bg-[var(--surface-subtle)]/90 border border-[var(--border-subtle)] space-y-3"
        >
          {/* Hidden Local File Input (reused by error shortcut + local row) */}
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            data-testid="focus-local-audio-input"
            onChange={handleFileChange}
            className="hidden"
          />

          {/* Panel Header & Master Play/Mute Controls */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg squircle-icon-badge inline-flex items-center justify-center shrink-0">
                <LucideIcon name="headphones" size={15} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-[var(--text-main)] flex items-center gap-1.5 flex-wrap">
                  <span>線上專注音樂與環境音</span>
                  {audio.isPlaying && !audio.isMuted && !hasOnlyError && (
                    <span
                      data-testid="focus-audio-live-badge"
                      className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full theme-accent-soft"
                    >
                      <AudioLevelBars active={audioLive} compact data-testid="focus-modal-level-bars" />
                      <span>{audioLoading ? '載入中' : '播放中'}</span>
                    </span>
                  )}
                </div>
                <p className="text-[10px] text-[var(--text-muted)]">
                  開放授權輕音樂、24/7 專注電台與真實環境音雙軌混音
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="focus-audio-play-toggle-btn"
                onClick={handleHeaderPlayToggle}
                aria-label={audio.isPlaying ? '暫停專注音訊' : '播放專注音訊'}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1 border transition-colors ${
                  audio.isPlaying
                    ? 'theme-accent-solid'
                    : 'bg-[var(--surface-glass)] text-[var(--text-main)] border-[var(--border-subtle)] hover:border-[var(--border-hover)]'
                }`}
              >
                <LucideIcon name={audio.isPlaying ? 'pause' : 'play'} size={12} />
                <span>{audio.isPlaying ? '暫停' : '播放'}</span>
              </button>

              <button
                type="button"
                data-testid="focus-audio-mute-btn"
                onClick={toggleMute}
                aria-label={audio.isMuted ? '取消靜音' : '靜音'}
                title={audio.isMuted ? '取消靜音' : '靜音'}
                className="p-1.5 rounded-xl bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--accent-deep)] transition-colors"
              >
                <LucideIcon name={audio.isMuted ? 'volume-x' : 'volume-2'} size={14} />
              </button>
            </div>
          </div>

          {/* Dual-Channel Now-Playing Summary & Dual Independent Volume Sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {/* Channel A: Light Music / Radio / Local */}
            <div className="rounded-xl bg-[var(--surface-glass)] border border-[var(--border-subtle)] p-2.5 space-y-2 flex flex-col justify-between">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-[var(--text-muted)] whitespace-nowrap shrink-0">
                    <LucideIcon
                      name={audio.musicTrack?.category === 'radio' ? 'radio' : 'music'}
                      size={11}
                      className="theme-accent-text shrink-0"
                    />
                    <span>
                      {audio.musicTrack?.source === 'local'
                        ? '本機音檔'
                        : audio.musicTrack?.category === 'radio'
                          ? '24/7 電台'
                          : '輕音樂'}
                    </span>
                  </span>

                  {audio.musicTrack && (
                    <div className="flex items-center gap-0.5 shrink-0">
                      {audio.musicQueue.length > 1 && (
                        <>
                          <button
                            type="button"
                            data-testid="focus-prev-track-btn"
                            onClick={playPrevTrack}
                            aria-label="上一首"
                            title="上一首"
                            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-deep)] transition-colors shrink-0"
                          >
                            <LucideIcon name="skip-back" size={12} />
                          </button>
                          <button
                            type="button"
                            data-testid="focus-next-track-btn"
                            onClick={playNextTrack}
                            aria-label="下一首"
                            title="下一首"
                            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-deep)] transition-colors shrink-0"
                          >
                            <LucideIcon name="skip-forward" size={12} />
                          </button>
                        </>
                      )}

                      {audio.musicTrack.category === 'music' && audio.musicTrack.source !== 'local' && (
                        <button
                          type="button"
                          data-testid="focus-loop-mode-btn"
                          onClick={() =>
                            setMusicLoopMode(audio.musicLoopMode === 'single' ? 'queue' : 'single')
                          }
                          aria-label={
                            audio.musicLoopMode === 'single'
                              ? '目前單曲循環，點擊切換列表連播'
                              : '目前列表連播，點擊切換單曲循環'
                          }
                          title={audio.musicLoopMode === 'single' ? '單曲循環' : '列表連播'}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-lg text-[10px] font-bold bg-[var(--surface-subtle)] theme-accent-deep transition-colors whitespace-nowrap shrink-0"
                        >
                          <LucideIcon
                            name={audio.musicLoopMode === 'single' ? 'repeat-1' : 'repeat'}
                            size={11}
                          />
                          <span>{audio.musicLoopMode === 'single' ? '單曲' : '連播'}</span>
                        </button>
                      )}

                      {audio.musicTrack.source !== 'local' && (
                        <button
                          type="button"
                          data-testid="focus-nowplaying-favorite-btn"
                          onClick={() => toggleFavoriteTrack(audio.musicTrack!)}
                          aria-label={favoriteIds.has(audio.musicTrack.id) ? '取消收藏' : '加入收藏'}
                          className={`p-1 rounded-lg transition-colors shrink-0 ${
                            favoriteIds.has(audio.musicTrack.id)
                              ? 'text-rose-500'
                              : 'text-[var(--text-muted)] hover:text-rose-500'
                          }`}
                        >
                          <LucideIcon
                            name="heart"
                            size={12}
                            className={favoriteIds.has(audio.musicTrack.id) ? 'fill-current' : ''}
                          />
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid="focus-clear-music-btn"
                        onClick={clearMusicTrack}
                        aria-label="停止並清除主音軌"
                        title="清除主音軌"
                        className="p-1 rounded-lg text-[var(--text-muted)] hover:text-rose-500 transition-colors shrink-0"
                      >
                        <LucideIcon name="x" size={12} />
                      </button>
                    </div>
                  )}
                </div>

                {audio.musicTrack ? (
                  <div className="space-y-0.5">
                    <div
                      data-testid="focus-nowplaying-music-title"
                      className="text-xs font-extrabold text-[var(--text-main)] truncate"
                    >
                      {audio.musicTrack.title}
                    </div>
                    {audio.musicTrack.source === 'local' ? (
                      <div className="text-[10px] text-[var(--text-muted)]">本機音檔循環播放</div>
                    ) : (
                      renderAttribution(audio.musicTrack, 'focus-music-attribution')
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    尚未挑選輕音樂或電台
                  </p>
                )}
              </div>

              <label className={`space-y-1 pt-1 ${!audio.musicTrack ? 'opacity-50' : ''}`}>
                <div className="flex items-center justify-between text-[10px] font-bold text-[var(--text-muted)]">
                  <span>輕音樂音量</span>
                  <span className="font-mono">{Math.round(audio.musicVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  data-testid="focus-music-volume-slider"
                  min={0}
                  max={100}
                  disabled={!audio.musicTrack}
                  value={Math.round(audio.musicVolume * 100)}
                  onChange={(e) => setMusicVolume(Number(e.target.value) / 100)}
                  aria-label="輕音樂音量"
                  className="w-full theme-checkbox h-1.5 rounded-full cursor-pointer disabled:cursor-not-allowed"
                />
              </label>
            </div>

            {/* Channel B: Ambient Soundscape */}
            <div className="rounded-xl bg-[var(--surface-glass)] border border-[var(--border-subtle)] p-2.5 space-y-2 flex flex-col justify-between">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-[var(--text-muted)] whitespace-nowrap shrink-0">
                    <LucideIcon name="cloud-rain" size={11} className="theme-accent-text shrink-0" />
                    <span>疊加軌 · 環境音</span>
                  </span>

                  {audio.ambientTrack && (
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        data-testid="focus-clear-ambient-btn"
                        onClick={() => selectAmbientTrack(null, false)}
                        aria-label="關閉環境音"
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-lg text-[10px] font-bold bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-rose-500 transition-colors whitespace-nowrap shrink-0"
                      >
                        <LucideIcon name="x" size={10} />
                        <span>無環境音</span>
                      </button>
                    </div>
                  )}
                </div>

                {audio.ambientTrack ? (
                  <div className="space-y-0.5">
                    <div
                      data-testid="focus-nowplaying-ambient-title"
                      className="text-xs font-extrabold text-[var(--text-main)] truncate"
                    >
                      {audio.ambientTrack.title}
                    </div>
                    {renderAttribution(audio.ambientTrack, 'focus-ambient-attribution')}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    無環境音（可於下方環境音分頁疊加）
                  </p>
                )}
              </div>

              <label className={`space-y-1 pt-1 ${!audio.ambientTrack ? 'opacity-50' : ''}`}>
                <div className="flex items-center justify-between text-[10px] font-bold text-[var(--text-muted)]">
                  <span>環境音音量</span>
                  <span className="font-mono">{Math.round(audio.ambientVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  data-testid="focus-ambient-volume-slider"
                  min={0}
                  max={100}
                  disabled={!audio.ambientTrack}
                  value={Math.round(audio.ambientVolume * 100)}
                  onChange={(e) => setAmbientVolume(Number(e.target.value) / 100)}
                  aria-label="環境音音量"
                  className="w-full theme-checkbox h-1.5 rounded-full cursor-pointer disabled:cursor-not-allowed"
                />
              </label>
            </div>
          </div>

          {/* Offline / Playback / Search Error Banner with Retry & 1-Click Local Import */}
          {activeBannerErrorMessage && (
            <div
              data-testid="focus-audio-error-banner"
              role="status"
              className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-[var(--text-main)]"
            >
              <div className="inline-flex items-center gap-1.5 min-w-0 flex-1">
                <LucideIcon
                  name={isOffline || currentTabState?.error?.code === 'OFFLINE' ? 'wifi-off' : 'circle-alert'}
                  size={14}
                  className="text-amber-600 dark:text-amber-400 shrink-0"
                />
                <span className="leading-snug">{activeBannerErrorMessage}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-testid="focus-audio-retry-btn"
                  onClick={handleRetryBanner}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)] hover:border-[var(--border-hover)] transition-colors"
                >
                  <LucideIcon name="refresh-cw" size={11} />
                  <span>重試</span>
                </button>
                <button
                  type="button"
                  data-testid="focus-error-import-local-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold theme-accent-solid transition-colors"
                >
                  <LucideIcon name="upload" size={11} />
                  <span>匯入本機音檔</span>
                </button>
              </div>
            </div>
          )}

          {/* 4-Tab Segmented Selector */}
          <div
            role="tablist"
            aria-label="線上音庫分類"
            className="grid grid-cols-2 min-[460px]:grid-cols-4 gap-1 p-1 rounded-xl bg-[var(--surface-glass)] border border-[var(--border-subtle)]"
          >
            {(
              [
                { id: 'music', label: '輕音樂', icon: 'music', testId: 'focus-tab-music' },
                { id: 'radio', label: '24/7 電台', icon: 'radio', testId: 'focus-tab-radio' },
                { id: 'ambient', label: '環境音', icon: 'cloud-rain', testId: 'focus-tab-ambient' },
                { id: 'library', label: '收藏紀錄', icon: 'heart', testId: 'focus-tab-library' }
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={tab.testId}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-2 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1 transition-colors ${
                    selected
                      ? 'theme-accent-solid shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                  }`}
                >
                  <LucideIcon name={tab.icon} size={12} />
                  <span className="truncate">{tab.label}</span>
                  {tab.id === 'library' && audio.favorites.length > 0 && (
                    <span
                      className={`px-1 rounded-full text-[9px] font-mono ${
                        selected
                          ? 'bg-white/20 text-white'
                          : 'bg-[var(--surface-subtle)] text-[var(--text-main)]'
                      }`}
                    >
                      {audio.favorites.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Explore Tabs: Light Music / 24/7 Radio / Ambient */}
          {exploreCategory && currentTabState && (
            <div className="space-y-2.5">
              {/* Search Bar */}
              <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <LucideIcon
                    name="search"
                    size={13}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
                  />
                  <input
                    type="search"
                    data-testid="focus-search-input"
                    value={currentTabState.inputText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTabStates((prev) => ({
                        ...prev,
                        [exploreCategory]: {
                          ...prev[exploreCategory],
                          inputText: val
                        }
                      }));
                    }}
                    placeholder={TAB_PLACEHOLDERS[exploreCategory]}
                    aria-label="搜尋線上專注音訊"
                    className="w-full pl-8 pr-7 py-1.5 rounded-xl text-xs bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)] placeholder:text-[var(--text-muted)]/75 focus:outline-none focus:border-[var(--accent-primary)] transition-colors"
                  />
                  {currentTabState.inputText && (
                    <button
                      type="button"
                      data-testid="focus-search-clear-btn"
                      aria-label="清除搜尋字詞"
                      onClick={() => {
                        setTabStates((prev) => ({
                          ...prev,
                          [exploreCategory]: {
                            ...prev[exploreCategory],
                            inputText: ''
                          }
                        }));
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
                    >
                      <LucideIcon name="x" size={12} />
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  data-testid="focus-search-submit-btn"
                  disabled={currentTabState.loading}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold theme-accent-solid shrink-0 inline-flex items-center gap-1 transition-colors disabled:opacity-60"
                >
                  <LucideIcon
                    name={currentTabState.loading ? 'loader-2' : 'search'}
                    size={12}
                    className={currentTabState.loading ? 'animate-spin' : ''}
                  />
                  <span>搜尋</span>
                </button>
              </form>

              {/* Bilingual ZH -> EN Smart Mapping Badge */}
              {currentTabState.result?.translated && (
                <div
                  data-testid="focus-translation-badge"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold theme-accent-soft border"
                >
                  <LucideIcon name="sparkles" size={10} />
                  <span>已智慧對應搜尋：{currentTabState.result.effectiveQuery}</span>
                </div>
              )}

              {/* Curated Traditional Chinese Quick-Search Chips */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {TAB_CHIPS[exploreCategory].map((chip) => {
                  const chipActive = currentTabState.activeChipId === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      data-testid={`focus-chip-${chip.id}`}
                      aria-pressed={chipActive}
                      onClick={() => handleChipClick(exploreCategory, chip)}
                      className={`px-2 py-1 rounded-lg text-[10px] font-bold border inline-flex items-center gap-1 transition-colors ${
                        chipActive
                          ? 'theme-accent-soft border-[var(--accent-primary)]'
                          : 'bg-[var(--surface-glass)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:border-[var(--border-hover)]'
                      }`}
                    >
                      <LucideIcon name={chip.icon} size={11} />
                      <span>{chip.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Bounded Scrollable Result List */}
              <div
                data-testid="focus-search-results"
                className="max-h-48 sm:max-h-56 overflow-y-auto space-y-1.5 pr-0.5"
              >
                {currentTabState.loading ? (
                  <div
                    data-testid="focus-search-loading"
                    className="py-6 flex items-center justify-center gap-2 text-xs font-semibold text-[var(--text-muted)]"
                  >
                    <LucideIcon name="loader-2" size={15} className="animate-spin theme-accent-text" />
                    <span>正在搜尋公開音庫...</span>
                  </div>
                ) : currentTabState.tracks.length > 0 ? (
                  <>
                    {currentTabState.tracks.map((track) =>
                      renderTrackRow(track, currentTabState.tracks, 'focus-result')
                    )}
                    {currentTabState.result?.hasMore && (
                      <button
                        type="button"
                        data-testid="focus-load-more-btn"
                        disabled={currentTabState.loadingMore}
                        onClick={() =>
                          void runSearch(exploreCategory, {
                            query: currentTabState.lastQuery,
                            radioTag: currentTabState.lastRadioTag,
                            chipId: currentTabState.activeChipId,
                            page: (currentTabState.result?.page ?? 1) + 1,
                            append: true
                          })
                        }
                        className="w-full py-1.5 rounded-xl text-[11px] font-bold bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--accent-deep)] transition-colors inline-flex items-center justify-center gap-1"
                      >
                        {currentTabState.loadingMore && (
                          <LucideIcon name="loader-2" size={12} className="animate-spin" />
                        )}
                        <span>{currentTabState.loadingMore ? '載入更多中...' : '載入更多曲目'}</span>
                      </button>
                    )}
                  </>
                ) : !currentTabState.error ? (
                  <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">
                    找不到符合的曲目，請嘗試其他繁中或英文關鍵字，或點選上方精選標籤。
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* Library Tab: Favorites & Recent History */}
          {activeTab === 'library' && (
            <div className="max-h-56 overflow-y-auto space-y-3 pr-0.5">
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] font-extrabold text-[var(--text-muted)]">
                  <LucideIcon name="heart" size={11} className="text-rose-500" />
                  <span>我的收藏（{audio.favorites.length}）</span>
                </div>
                <div data-testid="focus-favorites-list" className="space-y-1.5">
                  {audio.favorites.length > 0 ? (
                    audio.favorites.map((track) =>
                      renderTrackRow(track, audio.favorites, 'focus-fav')
                    )
                  ) : (
                    <p className="py-3 text-center text-[11px] text-[var(--text-muted)] rounded-xl bg-[var(--surface-glass)] border border-dashed border-[var(--border-subtle)]">
                      尚未收藏曲目，點擊曲目右側愛心即可加入本機收藏。
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] font-extrabold text-[var(--text-muted)]">
                  <LucideIcon name="history" size={11} className="theme-accent-text" />
                  <span>最近播放（{audio.recentTracks.length}）</span>
                </div>
                <div data-testid="focus-recent-list" className="space-y-1.5">
                  {audio.recentTracks.length > 0 ? (
                    audio.recentTracks.map((track) =>
                      renderTrackRow(track, audio.recentTracks, 'focus-recent')
                    )
                  ) : (
                    <p className="py-3 text-center text-[11px] text-[var(--text-muted)] rounded-xl bg-[var(--surface-glass)] border border-dashed border-[var(--border-subtle)]">
                      尚無播放紀錄，挑選任一輕音樂、電台或環境音後將自動記錄。
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Compact Local Audio File Import Row (.mp3 / .wav / .m4a / .ogg) */}
          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[var(--surface-glass)] border border-dashed border-[var(--border-subtle)]">
            {audio.hasLocalFile && audio.localFileName ? (
              <>
                <button
                  type="button"
                  data-testid="focus-track-local-file"
                  onClick={selectLocalAudioFile}
                  className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                >
                  <LucideIcon
                    name="music"
                    size={13}
                    className={
                      audio.musicTrack?.source === 'local'
                        ? 'theme-accent-text shrink-0'
                        : 'text-[var(--text-muted)] shrink-0'
                    }
                  />
                  <span className="text-[11px] font-bold text-[var(--text-main)] truncate">
                    本機音檔：{audio.localFileName}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2 py-1 rounded-lg text-[10px] font-bold bg-[var(--surface-subtle)] text-[var(--text-main)] hover:text-[var(--accent-deep)] transition-colors"
                  >
                    更換
                  </button>
                  <button
                    type="button"
                    data-testid="focus-clear-local-audio-btn"
                    onClick={clearLocalAudioFile}
                    aria-label="清除本機音檔"
                    className="p-1 rounded-lg text-[var(--text-muted)] hover:text-rose-500 transition-colors"
                  >
                    <LucideIcon name="x" size={12} />
                  </button>
                </div>
              </>
            ) : (
              <button
                type="button"
                data-testid="focus-import-local-audio-btn"
                onClick={() => fileInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-1.5 text-[11px] font-bold text-[var(--text-muted)] hover:text-[var(--accent-deep)] transition-colors"
              >
                <LucideIcon name="upload" size={13} />
                <span>匯入本機音檔 (.mp3 / .wav / .m4a，離線也可播放)</span>
              </button>
            )}
          </div>

          {/* Auto-Sync & Completion Chime Toggles */}
          <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[var(--border-subtle)] text-[11px]">
            <label className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-main)] cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="focus-autosync-toggle"
                checked={audio.autoSyncWithTimer}
                onChange={(e) => setAutoSync(e.target.checked)}
                className="rounded border-[var(--border-subtle)] theme-checkbox"
              />
              <span>跟隨專注自動播放／暫停</span>
            </label>

            <div className="inline-flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-main)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="focus-chime-toggle"
                  checked={audio.chimeEnabled}
                  onChange={(e) => setChimeEnabled(e.target.checked)}
                  className="rounded border-[var(--border-subtle)] theme-checkbox"
                />
                <span>完成提示音</span>
              </label>
              <button
                type="button"
                data-testid="focus-chime-preview-btn"
                onClick={previewChime}
                aria-label="試聽完成提示音"
                title="試聽療癒完成風鈴聲"
                className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-[var(--surface-glass)] border border-[var(--border-subtle)] theme-accent-deep hover:border-[var(--border-hover)] transition-colors"
              >
                試聽
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
