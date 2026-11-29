import React from 'react';
import { LucideIcon } from './BrandMark';
import { AudioLevelBars } from './UiMomentsPrimitives';
import { useFocusSession } from '../store/FocusSessionContext';
import { useScheduleStore } from '../store/useScheduleStore';

/**
 * Compact header/bar background Focus & Online Audio indicator pill:
 * Visible ONLY when FocusTimerModal is closed while timer or audio is running.
 * Displays live countdown, 3-bar GPU audio visualizer, truncated desktop track/station title,
 * subtle loading spinner, 1-tap mute/unmute, and 1-tap restore modal.
 */
export const FocusMiniPill = React.memo(function FocusMiniPill() {
  const { activeModal, inboxDrawerOpen, openModal } = useScheduleStore();
  const { isRunning, remainingSeconds, audio, toggleMute } = useFocusSession();

  if (activeModal === 'focus') return null;
  if (!isRunning && !audio.isPlaying) return null;

  const mins = String(Math.floor(remainingSeconds / 60)).padStart(2, '0');
  const secs = String(remainingSeconds % 60).padStart(2, '0');
  const hasChannelErrorOnly =
    audio.musicStatus === 'error' &&
    (!audio.ambientTrack || audio.ambientStatus === 'error' || audio.ambientStatus === 'idle');
  const audioLive = audio.isPlaying && !audio.isMuted && !hasChannelErrorOnly;
  const isLoading =
    audio.isPlaying &&
    (audio.musicStatus === 'loading' || audio.ambientStatus === 'loading') &&
    audio.musicStatus !== 'playing' &&
    audio.ambientStatus !== 'playing';

  const activeTitle = audio.musicTrack?.title || audio.ambientTrack?.title || null;
  const desktopLabel = activeTitle || (isRunning ? '專注中' : '線上音樂');
  const titleVisibilityClass = inboxDrawerOpen
    ? 'hidden min-[820px]:inline lg:hidden min-[1720px]:inline max-w-[100px] truncate text-[10px] font-semibold opacity-90'
    : 'hidden min-[820px]:inline lg:hidden min-[1420px]:inline max-w-[88px] 2xl:max-w-[144px] truncate text-[10px] font-semibold opacity-90';

  return (
    <div
      data-testid="focus-mini-pill"
      className="um-chip-enter inline-flex items-center gap-1 pl-1.5 min-[375px]:pl-2 pr-1.5 min-[380px]:pr-1 py-0.5 min-h-[32px] rounded-full theme-accent-soft border shadow-sm shrink-0 max-w-full"
    >
      <button
        type="button"
        data-testid="focus-mini-reopen-btn"
        onClick={() => openModal('focus')}
        aria-label="展開專注番茄鐘"
        title={activeTitle ? `正在播放：${activeTitle}，點擊展開專注面板` : '背景專注中，點擊回到專注番茄鐘'}
        className="inline-flex items-center gap-1 min-[375px]:gap-1.5 min-h-[28px] text-[10px] min-[375px]:text-[11px] font-bold hover:opacity-85 transition-opacity min-w-0"
      >
        {audio.isPlaying ? (
          <AudioLevelBars
            active={audioLive}
            compact
            data-testid="focus-mini-level-bars"
            className="theme-accent-text shrink-0"
          />
        ) : (
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isRunning ? 'theme-accent-dot animate-pulse' : 'bg-emerald-500'
            }`}
          />
        )}
        {isRunning ? (
          <span data-testid="focus-mini-time" className="font-mono font-extrabold tabular-nums tracking-tight shrink-0">
            {mins}:{secs}
          </span>
        ) : (
          <LucideIcon
            name={audio.musicTrack?.category === 'radio' ? 'radio' : 'music'}
            size={12}
            className="theme-accent-text shrink-0"
          />
        )}
        {isLoading && (
          <LucideIcon
            name="loader-2"
            size={11}
            data-testid="focus-mini-loading"
            className="animate-spin theme-accent-text shrink-0"
          />
        )}
        <span data-testid="focus-mini-track-title" className={titleVisibilityClass}>
          {desktopLabel}
        </span>
      </button>

      <button
        type="button"
        data-testid="focus-mini-mute-btn"
        onClick={(e) => {
          e.stopPropagation();
          toggleMute();
        }}
        aria-label={audio.isMuted ? '取消靜音' : '靜音專注音訊'}
        title={audio.isMuted ? '取消靜音' : '快速靜音'}
        className="hidden min-[380px]:inline-flex w-7 h-7 rounded-full items-center justify-center bg-[var(--surface-glass)] hover:bg-[var(--accent-soft-hover)] theme-accent-deep transition-colors shrink-0"
      >
        <LucideIcon name={audio.isMuted ? 'volume-x' : 'volume-2'} size={12} />
      </button>
    </div>
  );
});

export default FocusMiniPill;
