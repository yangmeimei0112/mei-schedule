import React, { useCallback, useRef } from 'react';
import { LucideIcon } from './BrandMark';
import { useNotificationCenterOptional } from '../store/NotificationCenterContext';
import type { NotificationCategory } from '../types/schedule';
import { useSwipeUpDismiss } from '../utils/useDrawerSwipeGesture';

function getCategoryMeta(kind: NotificationCategory): { icon: string; label: string } {
  if (kind === 'all-day') return { icon: 'calendar-clock', label: '全天提醒' };
  if (kind === 'task') return { icon: 'list-todo', label: '待辦到期' };
  if (kind === 'focus') return { icon: 'timer', label: '專注完成' };
  if (kind === 'test') return { icon: 'send', label: '測試通知' };
  return { icon: 'bell-ring', label: '行程提醒' };
}

function formatAlertClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Isolated top-anchored In-App Reminder Banner (z-[58]):
 * - Renders above z-50 modals so live test notifications inside Settings are immediately visible & interactive.
 * - Positioned below TopNavBar via .mei-reminder-banner-pos -> 0 overlap with bottom StudioToast, MobileBottomNav, FAB, or mei-dock.
 * - Supports 1:1 GPU swipe-up-to-dismiss without interfering with action button taps.
 * - Self-subscribing so MeiScheduleShell never re-renders on alert changes.
 */
export const InAppReminderBanner = React.memo(function InAppReminderBanner() {
  const nc = useNotificationCenterOptional();
  const activeAlert = nc?.activeAlert ?? null;
  const dismissActiveAlert = nc?.dismissActiveAlert;
  const bannerRef = useRef<HTMLDivElement | null>(null);

  const handleSwipeDismiss = useCallback(() => {
    dismissActiveAlert?.();
  }, [dismissActiveAlert]);

  const { bannerHandlers } = useSwipeUpDismiss({
    isOpen: Boolean(activeAlert),
    resetKey: activeAlert?.id ?? null,
    enabled: Boolean(activeAlert),
    bannerRef,
    onDismiss: handleSwipeDismiss
  });

  if (!nc || !activeAlert) return null;

  const { snoozeAlert, markRead, jumpToNotificationTarget } = nc;

  const cat = getCategoryMeta(activeAlert.kind);
  const clockLabel = formatAlertClock(activeAlert.createdAt);
  const hasJumpTarget = Boolean(
    activeAlert.eventId || activeAlert.taskId || activeAlert.kind === 'focus'
  );

  const handleView = () => {
    markRead(activeAlert.id);
    jumpToNotificationTarget({
      eventId: activeAlert.eventId,
      taskId: activeAlert.taskId,
      occurrenceDate: activeAlert.occurrenceDate,
      kind: activeAlert.kind
    });
  };

  return (
    <div
      key={activeAlert.id}
      ref={bannerRef}
      role="alert"
      aria-live="assertive"
      data-testid="in-app-reminder-banner"
      data-swipe-state="idle"
      {...bannerHandlers}
      className="fixed inset-x-3 sm:inset-x-auto sm:right-4 sm:w-[348px] max-w-[calc(100vw-1.5rem)] z-[58] mei-reminder-banner-pos mei-reminder-banner-enter mei-reminder-banner-swipe"
    >
      <div className="bg-[var(--surface-glass-strong)] border border-[var(--border-subtle)] rounded-2xl shadow-2xl backdrop-blur-md px-3 pt-3 pb-2 sm:p-3.5 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-xl theme-accent-soft border inline-flex items-center justify-center shrink-0 mt-0.5">
            <LucideIcon name={cat.icon} size={15} className="theme-accent-text" />
          </div>

          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[10px] font-bold">
              <span className="theme-accent-deep">{cat.label}</span>
              {clockLabel && (
                <span className="font-mono text-[var(--text-muted)]">{clockLabel}</span>
              )}
            </div>
            <div
              data-testid="in-app-reminder-title"
              className="text-xs sm:text-[13px] font-extrabold text-[var(--text-main)] schedule-title-wrap"
            >
              {activeAlert.title}
            </div>
            {activeAlert.body && (
              <p
                data-testid="in-app-reminder-body"
                className="text-[11px] text-[var(--text-muted)] leading-snug schedule-title-wrap"
              >
                {activeAlert.body}
              </p>
            )}
          </div>

          <button
            type="button"
            data-testid="reminder-dismiss-btn"
            aria-label="關閉提醒橫幅"
            onClick={handleSwipeDismiss}
            className="p-1 rounded-lg hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] shrink-0 transition-colors"
          >
            <LucideIcon name="x" size={15} />
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
          {hasJumpTarget && (
            <button
              type="button"
              data-testid="reminder-view-btn"
              onClick={handleView}
              className="btn-sky-primary px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1"
            >
              <LucideIcon name="chevron-right" size={12} />
              <span>查看</span>
            </button>
          )}
          <button
            type="button"
            data-testid="reminder-snooze-5-btn"
            onClick={() => snoozeAlert(activeAlert, 5)}
            className="btn-sky-secondary px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1"
          >
            <LucideIcon name="alarm-clock" size={12} />
            <span>延後 5 分</span>
          </button>
          <button
            type="button"
            data-testid="reminder-snooze-15-btn"
            onClick={() => snoozeAlert(activeAlert, 15)}
            className="btn-sky-secondary px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1"
          >
            <LucideIcon name="alarm-clock" size={12} />
            <span>延後 15 分</span>
          </button>
        </div>

        {/* Subtle Mobile Swipe-Up Cue (< 640px) */}
        <div
          data-testid="reminder-banner-drag-cue"
          aria-hidden="true"
          className="sm:hidden flex justify-center pt-0.5"
        >
          <span className="banner-swipe-cue-pill" />
        </div>
      </div>
    </div>
  );
});

export default InAppReminderBanner;
