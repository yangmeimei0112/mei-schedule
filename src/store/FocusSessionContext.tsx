import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  focusAudioEngine,
  type FocusAudioSnapshot,
  type FocusLoopMode
} from '../services/focusAudioEngine';
import type { OnlineAudioTrack } from '../services/onlineMusicService';
import { sendInstantNotification, triggerReminderHaptic } from '../services/notificationBridge';
import { isWithinQuietHours } from '../services/notificationScheduler';
import { useNotificationCenterOptional } from './NotificationCenterContext';
import { useScheduleStore } from './useScheduleStore';

export interface FocusSessionContextValue {
  plannedMinutes: number;
  remainingSeconds: number;
  isRunning: boolean;
  categoryTag: string;
  targetTitle: string | null;
  targetEventId: string | null;
  targetTaskId: string | null;
  audio: FocusAudioSnapshot;
  selectPreset: (minutes: number) => void;
  toggleRun: () => void;
  resetTimer: () => void;
  completeNow: (closeAfter?: boolean) => void;
  selectMusicTrack: (track: OnlineAudioTrack, queue?: OnlineAudioTrack[], autoPlay?: boolean) => void;
  clearMusicTrack: () => void;
  selectAmbientTrack: (track: OnlineAudioTrack | null, autoPlay?: boolean) => void;
  playNextTrack: () => void;
  playPrevTrack: () => void;
  setMusicLoopMode: (mode: FocusLoopMode) => void;
  setMusicVolume: (volume: number) => void;
  setAmbientVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleAudioPlay: () => void;
  retryPlayback: () => void;
  toggleFavoriteTrack: (track: OnlineAudioTrack) => void;
  setAutoSync: (enabled: boolean) => void;
  setChimeEnabled: (enabled: boolean) => void;
  loadLocalAudioFile: (file: File) => void;
  selectLocalAudioFile: () => void;
  clearLocalAudioFile: () => void;
  previewChime: () => void;
}

const FocusSessionContext = createContext<FocusSessionContextValue | null>(null);

/**
 * Isolated Background Focus Timer & Audio State Provider:
 * - Decoupled from ScheduleStoreContext so 1-second timer ticks & audio updates
 *   NEVER re-render TimelineView / WeekGridView / MonthView / AgendaListView.
 * - Persists running countdown and online light music/ambient streams seamlessly
 *   when FocusTimerModal is closed so users can browse their calendar uninterrupted.
 */
export function FocusSessionProvider({ children }: { children: React.ReactNode }) {
  const {
    activeModal,
    closeModal,
    events,
    focusTargetEventId,
    focusTargetTaskId,
    recordFocusSession,
    showToast
  } = useScheduleStore();
  const notificationCenter = useNotificationCenterOptional();

  const [plannedMinutes, setPlannedMinutes] = useState(25);
  const [remainingSeconds, setRemainingSeconds] = useState(25 * 60);
  const [isRunning, setIsRunning] = useState(false);
  const [categoryTag, setCategoryTag] = useState('工作');
  const [targetTitle, setTargetTitle] = useState<string | null>(null);
  const [boundEventId, setBoundEventId] = useState<string | null>(null);
  const [boundTaskId, setBoundTaskId] = useState<string | null>(null);
  const [audio, setAudio] = useState<FocusAudioSnapshot>(() => focusAudioEngine.getSnapshot());

  const startedAtRef = useRef<string | null>(null);
  const isRunningRef = useRef(false);
  isRunningRef.current = isRunning;
  const remainingSecondsRef = useRef(remainingSeconds);
  remainingSecondsRef.current = remainingSeconds;
  const notificationCenterRef = useRef(notificationCenter);
  notificationCenterRef.current = notificationCenter;

  // Subscribe to singleton FocusAudioEngine state updates
  useEffect(() => {
    setAudio(focusAudioEngine.getSnapshot());
    return focusAudioEngine.subscribe((next) => {
      setAudio(next);
    });
  }, []);

  // Stop audio cleanly on full provider unmount (e.g. test cleanup)
  useEffect(() => {
    return () => {
      focusAudioEngine.stop(true);
    };
  }, []);

  // When opening FocusTimerModal with a target event and timer is idle, load its duration/title
  useEffect(() => {
    if (activeModal !== 'focus') return;
    if (isRunningRef.current) return; // Never wipe an active background focus session!

    const targetEvent = focusTargetEventId
      ? events.find((e) => e.id === focusTargetEventId) || null
      : null;

    if (targetEvent) {
      const eventMins = Math.max(
        15,
        Math.min(
          120,
          Math.round((Date.parse(targetEvent.endAt) - Date.parse(targetEvent.startAt)) / 60_000)
        )
      );
      setPlannedMinutes(eventMins);
      remainingSecondsRef.current = eventMins * 60;
      setRemainingSeconds(eventMins * 60);
      setCategoryTag(targetEvent.categoryTag || '工作');
      setTargetTitle(targetEvent.title);
      setBoundEventId(targetEvent.id);
      setBoundTaskId(focusTargetTaskId);
      startedAtRef.current = null;
    } else if (boundEventId !== null) {
      setPlannedMinutes(25);
      remainingSecondsRef.current = 25 * 60;
      setRemainingSeconds(25 * 60);
      setCategoryTag('工作');
      setTargetTitle(null);
      setBoundEventId(null);
      setBoundTaskId(focusTargetTaskId);
      startedAtRef.current = null;
    }
  }, [activeModal, focusTargetEventId, focusTargetTaskId, events, boundEventId]);

  const emitFocusCompletionEffects = useCallback(
    (completedMinutes: number, label: string, eventId: string | null, taskId: string | null) => {
      if (focusAudioEngine.getSnapshot().autoSyncWithTimer) {
        focusAudioEngine.stop();
      }

      const nc = notificationCenterRef.current;
      const focusBody = `已完成 ${completedMinutes} 分鐘專注（${label}）`;

      if (nc) {
        // Play dedicated 4-note focus chime unless quiet hours or sound/focus settings mute audio
        const quietNow = isWithinQuietHours(new Date(), nc.settings);
        if (
          !quietNow &&
          nc.settings.enabled &&
          nc.settings.focusCompleteNotifyEnabled &&
          nc.settings.soundEnabled
        ) {
          focusAudioEngine.playCompletionChime(false);
        }
        // Route through NotificationCenterContext (skipTone avoids stacking 2-note reminder chime)
        void nc.dispatchNotification({
          kind: 'focus',
          title: '專注計時完成',
          body: focusBody,
          eventId: eventId || undefined,
          taskId: taskId || undefined,
          skipTone: true
        });
      } else {
        focusAudioEngine.playCompletionChime(false);
        void sendInstantNotification({
          title: '專注計時完成',
          body: focusBody,
          eventId: eventId || undefined,
          taskId: taskId || undefined,
          kind: 'focus'
        });
        void triggerReminderHaptic();
      }
    },
    []
  );

  // 1-second background countdown interval (side-effects kept strictly outside React state updaters)
  useEffect(() => {
    if (!isRunning) return;
    const id = setInterval(() => {
      const current = remainingSecondsRef.current;
      if (current <= 1) {
        remainingSecondsRef.current = 0;
        setRemainingSeconds(0);
        setIsRunning(false);

        const nowIso = new Date().toISOString();
        const startedAt =
          startedAtRef.current || new Date(Date.now() - plannedMinutes * 60_000).toISOString();
        startedAtRef.current = null;

        recordFocusSession({
          eventId: boundEventId,
          taskId: boundTaskId,
          categoryTag,
          plannedMinutes,
          actualMinutes: plannedMinutes,
          completed: true,
          startedAt,
          endedAt: nowIso
        });

        emitFocusCompletionEffects(
          plannedMinutes,
          targetTitle || categoryTag,
          boundEventId,
          boundTaskId
        );
        return;
      }

      const next = current - 1;
      remainingSecondsRef.current = next;
      setRemainingSeconds(next);
    }, 1000);
    return () => clearInterval(id);
  }, [
    isRunning,
    boundEventId,
    boundTaskId,
    categoryTag,
    plannedMinutes,
    targetTitle,
    recordFocusSession,
    emitFocusCompletionEffects
  ]);

  const selectPreset = useCallback((minutes: number) => {
    setIsRunning(false);
    setPlannedMinutes(minutes);
    remainingSecondsRef.current = minutes * 60;
    setRemainingSeconds(minutes * 60);
    startedAtRef.current = null;
    if (focusAudioEngine.getSnapshot().autoSyncWithTimer) {
      focusAudioEngine.stop();
    }
  }, []);

  const toggleRun = useCallback(() => {
    const nextRunning = !isRunningRef.current;
    const snap = focusAudioEngine.getSnapshot();
    if (nextRunning) {
      if (!startedAtRef.current) {
        startedAtRef.current = new Date().toISOString();
      }
      if (remainingSecondsRef.current <= 0) {
        remainingSecondsRef.current = plannedMinutes * 60;
        setRemainingSeconds(plannedMinutes * 60);
      }
      if (snap.autoSyncWithTimer) {
        focusAudioEngine.start();
      }
    } else if (snap.autoSyncWithTimer) {
      focusAudioEngine.stop();
    }
    setIsRunning(nextRunning);
  }, [plannedMinutes]);

  const resetTimer = useCallback(() => {
    setIsRunning(false);
    remainingSecondsRef.current = plannedMinutes * 60;
    setRemainingSeconds(plannedMinutes * 60);
    startedAtRef.current = null;
    if (focusAudioEngine.getSnapshot().autoSyncWithTimer) {
      focusAudioEngine.stop();
    }
  }, [plannedMinutes]);

  const completeNow = useCallback(
    (closeAfter = true) => {
      setIsRunning(false);
      const totalSeconds = plannedMinutes * 60;
      const elapsedMin = Math.max(
        1,
        Math.round((totalSeconds - remainingSecondsRef.current) / 60) || plannedMinutes
      );
      const nowIso = new Date().toISOString();
      recordFocusSession({
        eventId: boundEventId,
        taskId: boundTaskId,
        categoryTag,
        plannedMinutes,
        actualMinutes: elapsedMin,
        completed: true,
        startedAt:
          startedAtRef.current || new Date(Date.now() - elapsedMin * 60_000).toISOString(),
        endedAt: nowIso
      });
      emitFocusCompletionEffects(
        elapsedMin,
        targetTitle || categoryTag,
        boundEventId,
        boundTaskId
      );
      remainingSecondsRef.current = plannedMinutes * 60;
      setRemainingSeconds(plannedMinutes * 60);
      startedAtRef.current = null;
      if (closeAfter) {
        closeModal();
      }
    },
    [
      plannedMinutes,
      boundEventId,
      boundTaskId,
      categoryTag,
      targetTitle,
      recordFocusSession,
      emitFocusCompletionEffects,
      closeModal
    ]
  );

  const selectMusicTrack = useCallback(
    (track: OnlineAudioTrack, queue?: OnlineAudioTrack[], autoPlay = true) => {
      focusAudioEngine.selectMusicTrack(track, queue, autoPlay);
    },
    []
  );

  const clearMusicTrack = useCallback(() => {
    focusAudioEngine.clearMusicTrack();
  }, []);

  const selectAmbientTrack = useCallback(
    (track: OnlineAudioTrack | null, autoPlay = true) => {
      focusAudioEngine.selectAmbientTrack(track, autoPlay);
    },
    []
  );

  const playNextTrack = useCallback(() => {
    focusAudioEngine.playNextTrack();
  }, []);

  const playPrevTrack = useCallback(() => {
    focusAudioEngine.playPrevTrack();
  }, []);

  const setMusicLoopMode = useCallback((mode: FocusLoopMode) => {
    focusAudioEngine.setMusicLoopMode(mode);
  }, []);

  const setMusicVolume = useCallback((volume: number) => {
    focusAudioEngine.setMusicVolume(volume);
  }, []);

  const setAmbientVolume = useCallback((volume: number) => {
    focusAudioEngine.setAmbientVolume(volume);
  }, []);

  const toggleMute = useCallback(() => {
    focusAudioEngine.toggleMute();
  }, []);

  const toggleAudioPlay = useCallback(() => {
    focusAudioEngine.togglePlay();
  }, []);

  const retryPlayback = useCallback(() => {
    focusAudioEngine.retryPlayback();
  }, []);

  const toggleFavoriteTrack = useCallback((track: OnlineAudioTrack) => {
    focusAudioEngine.toggleFavorite(track);
  }, []);

  const setAutoSync = useCallback((enabled: boolean) => {
    focusAudioEngine.setAutoSyncWithTimer(enabled);
  }, []);

  const setChimeEnabled = useCallback((enabled: boolean) => {
    focusAudioEngine.setChimeEnabled(enabled);
  }, []);

  const loadLocalAudioFile = useCallback(
    (file: File) => {
      const res = focusAudioEngine.loadLocalFile(file, true);
      if (res.success && res.fileName) {
        showToast(`已載入本機音檔「${res.fileName}」`, { icon: 'music' });
      } else {
        showToast('無法載入該音檔，請選擇 .mp3 / .wav / .m4a 格式', { icon: 'circle-alert' });
      }
    },
    [showToast]
  );

  const selectLocalAudioFile = useCallback(() => {
    focusAudioEngine.selectLocalFile(true);
  }, []);

  const clearLocalAudioFile = useCallback(() => {
    focusAudioEngine.clearLocalFile();
    showToast('已清除本機音檔', { icon: 'music' });
  }, [showToast]);

  const previewChime = useCallback(() => {
    focusAudioEngine.playCompletionChime(true);
  }, []);

  const value = useMemo<FocusSessionContextValue>(
    () => ({
      plannedMinutes,
      remainingSeconds,
      isRunning,
      categoryTag,
      targetTitle,
      targetEventId: boundEventId,
      targetTaskId: boundTaskId,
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
    }),
    [
      plannedMinutes,
      remainingSeconds,
      isRunning,
      categoryTag,
      targetTitle,
      boundEventId,
      boundTaskId,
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
    ]
  );

  return <FocusSessionContext.Provider value={value}>{children}</FocusSessionContext.Provider>;
}

export function useFocusSession(): FocusSessionContextValue {
  const ctx = useContext(FocusSessionContext);
  if (!ctx) {
    throw new Error('useFocusSession must be used inside <FocusSessionProvider>');
  }
  return ctx;
}
