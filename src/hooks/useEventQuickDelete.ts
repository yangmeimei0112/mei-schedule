import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SWIPE_EXIT_COLLAPSE_MS,
  SWIPE_EXIT_SLIDE_MS
} from '../components/SwipeableEventCard';
import { applyRecurringDelete } from '../services/recurrenceEngine';
import { useScheduleStore } from '../store/useScheduleStore';
import type { ExpandedEventInstance, RecurrenceEditScope } from '../types/schedule';
import { prefersReducedMotion } from '../utils/uiMomentsMotion';

export interface DeleteRequestMeta {
  trigger?: 'tap' | 'deep-swipe';
}

/**
 * Shared quick-delete workflow for AgendaListView, TimelineView, and MonthView:
 * - Blocks viewer-only shared calendar events cleanly.
 * - Single events delete immediately via deleteEvent() with Undo Toast (SwipeableEventCard handles deep-swipe exit animation beforehand).
 * - Recurring events open RecurringDeleteModal for single / this_and_following / all choice.
 * - When a recurring event is triggered via deep-swipe, the card stays gently held open during modal confirmation,
 *   springs back on cancel, and plays the two-phase slide-left + height-collapse exit animation upon confirmation.
 */
export function useEventQuickDelete() {
  const {
    events,
    deleteEvent,
    replaceEventsAtomic,
    getCurrentUserRoleForCalendar,
    showToast
  } = useScheduleStore();

  const [pendingRecurringEvent, setPendingRecurringEvent] =
    useState<ExpandedEventInstance | null>(null);
  const [pendingRecurringDeepSwipe, setPendingRecurringDeepSwipe] = useState(false);
  const [exitingRecurringInstanceId, setExitingRecurringInstanceId] = useState<string | null>(null);

  const pendingExitRef = useRef<{
    instanceId: string;
    commit: () => void;
    fallbackTimer: number | null;
  } | null>(null);

  const flushPendingExit = useCallback((instanceId?: string) => {
    const pending = pendingExitRef.current;
    if (!pending) return;
    if (instanceId && pending.instanceId !== instanceId) return;

    pendingExitRef.current = null;
    if (pending.fallbackTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(pending.fallbackTimer);
    }
    setExitingRecurringInstanceId((cur) => (cur === pending.instanceId ? null : cur));
    pending.commit();
  }, []);

  useEffect(() => {
    return () => {
      const pending = pendingExitRef.current;
      if (pending && pending.fallbackTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(pending.fallbackTimer);
      }
      pendingExitRef.current = null;
    };
  }, []);

  const canDeleteEvent = useCallback(
    (evt: ExpandedEventInstance): boolean => {
      return getCurrentUserRoleForCalendar(evt.calendarId) !== 'viewer';
    },
    [getCurrentUserRoleForCalendar]
  );

  const requestDeleteEvent = useCallback(
    (evt: ExpandedEventInstance, meta?: DeleteRequestMeta) => {
      if (!canDeleteEvent(evt)) {
        showToast('您在此共享日曆為檢視者權限，無法移除行程', { icon: 'lock' });
        return;
      }
      if (evt.recurrenceRule) {
        setPendingRecurringEvent(evt);
        setPendingRecurringDeepSwipe(meta?.trigger === 'deep-swipe');
        return;
      }
      deleteEvent(evt.masterEventId);
    },
    [canDeleteEvent, deleteEvent, showToast]
  );

  const confirmRecurringDelete = useCallback(
    (scope: RecurrenceEditScope) => {
      if (!pendingRecurringEvent) return;
      const target = pendingRecurringEvent;
      const shouldAnimateExit = pendingRecurringDeepSwipe && !prefersReducedMotion();

      setPendingRecurringEvent(null);
      setPendingRecurringDeepSwipe(false);

      const commitDeletion = () => {
        if (scope === 'all') {
          deleteEvent(target.masterEventId);
          return;
        }

        const nextEvents = applyRecurringDelete(
          events,
          target.masterEventId,
          target.occurrenceDate,
          scope
        );
        replaceEventsAtomic(
          nextEvents,
          scope === 'single'
            ? `已移除單次行程「${target.title}」`
            : `已移除後續系列「${target.title}」`
        );
      };

      if (!shouldAnimateExit) {
        commitDeletion();
        return;
      }

      // Flush any earlier pending exit before starting a new one
      if (pendingExitRef.current) {
        flushPendingExit();
      }

      const fallbackMs = SWIPE_EXIT_SLIDE_MS + SWIPE_EXIT_COLLAPSE_MS + 250;
      const fallbackTimer =
        typeof window !== 'undefined'
          ? window.setTimeout(() => {
              flushPendingExit(target.instanceId);
            }, fallbackMs)
          : null;

      pendingExitRef.current = {
        instanceId: target.instanceId,
        commit: commitDeletion,
        fallbackTimer
      };
      setExitingRecurringInstanceId(target.instanceId);
    },
    [
      deleteEvent,
      events,
      flushPendingExit,
      pendingRecurringDeepSwipe,
      pendingRecurringEvent,
      replaceEventsAtomic
    ]
  );

  const cancelRecurringDelete = useCallback(() => {
    setPendingRecurringEvent(null);
    setPendingRecurringDeepSwipe(false);
  }, []);

  const completeRecurringExit = useCallback(
    (instanceId: string) => {
      flushPendingExit(instanceId);
    },
    [flushPendingExit]
  );

  const pendingRecurringHoldId =
    pendingRecurringEvent && pendingRecurringDeepSwipe ? pendingRecurringEvent.instanceId : null;

  return {
    pendingRecurringEvent,
    pendingRecurringHoldId,
    exitingRecurringInstanceId,
    canDeleteEvent,
    requestDeleteEvent,
    confirmRecurringDelete,
    cancelRecurringDelete,
    completeRecurringExit
  };
}
