import React, { useCallback, useEffect, useRef } from 'react';
import { LucideIcon } from './BrandMark';
import { useNotificationCenterOptional } from '../store/NotificationCenterContext';
import { useScheduleStore } from '../store/useScheduleStore';
import type { NotificationCategory, NotificationDeliveryChannel } from '../types/schedule';
import { useBackdropDismissGuard } from '../utils/uiMomentsMotion';
import { useDrawerSwipeDismiss } from '../utils/useDrawerSwipeGesture';

function getCategoryIcon(kind: NotificationCategory): string {
  if (kind === 'all-day') return 'calendar-clock';
  if (kind === 'task') return 'list-todo';
  if (kind === 'focus') return 'timer';
  if (kind === 'test') return 'send';
  return 'bell-ring';
}

function getChannelLabel(channel?: NotificationDeliveryChannel): string | null {
  if (channel === 'service-worker') return 'Service Worker';
  if (channel === 'electron') return '桌面原生';
  if (channel === 'capacitor') return '裝置推播';
  if (channel === 'web-notification') return '系統通知';
  if (channel === 'in-app-only') return '應用內';
  return null;
}

function formatHistoryTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (diffMin < 1) return '剛剛';
  if (diffMin < 60) return `${diffMin} 分鐘前`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) return `今天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function formatSnoozeFireTime(fireAtMs: number): string {
  const d = new Date(fireAtMs);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Isolated Notification Center Popover (Desktop >= sm) & Bottom Sheet (Mobile < sm):
 * - Self-subscribing to NotificationCenterContext so workspace shell never re-renders.
 * - Uses sibling backdrop + panel with role="dialog" aria-modal="true" (main edge-swipe yields automatically)
 *   and 1:1 downward swipe-to-dismiss on mobile bottom sheet (< 640px).
 */
export const NotificationCenterPopover = React.memo(function NotificationCenterPopover() {
  const nc = useNotificationCenterOptional();
  const { openSettingsModal } = useScheduleStore();

  const popoverOpen = Boolean(nc?.popoverOpen);
  const setPopoverOpen = nc?.setPopoverOpen;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const handleClose = useCallback(() => {
    setPopoverOpen?.(false);
  }, [setPopoverOpen]);

  const backdropGuard = useBackdropDismissGuard(handleClose);
  const { panelHandlers, backdropHandlers } = useDrawerSwipeDismiss({
    isOpen: popoverOpen,
    direction: 'down',
    enabled: popoverOpen,
    panelRef,
    backdropRef,
    scrollContainerRef,
    onDismiss: handleClose
  });

  useEffect(() => {
    if (!popoverOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [popoverOpen, handleClose]);

  if (!nc || !popoverOpen) return null;

  const {
    settings,
    history,
    unreadCount,
    snoozes,
    isQuietHoursNow,
    upcomingCount,
    cancelSnooze,
    markRead,
    markAllRead,
    clearHistory,
    jumpToNotificationTarget
  } = nc;

  const handleOpenSettings = () => {
    handleClose();
    openSettingsModal('notifications');
  };

  const isMutedOrQuiet = !settings.enabled || isQuietHoursNow;

  return (
    <div
      data-testid="notification-center-root"
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-start sm:justify-end sm:pt-[6.75rem] lg:pt-[4rem] sm:pr-4 lg:pr-6 landscape-compact-popover"
    >
      <div
        ref={backdropRef}
        aria-hidden="true"
        data-testid="notification-center-backdrop"
        {...backdropGuard}
        {...backdropHandlers}
        className="um-backdrop-enter absolute inset-0 bg-slate-950/45 backdrop-blur-sm sm:bg-transparent sm:backdrop-blur-none touch-none"
      />
      <div
        ref={panelRef}
        data-testid="notification-center-popover"
        role="dialog"
        aria-modal="true"
        aria-label="通知中心"
        data-swipe-state="idle"
        onClick={(e) => e.stopPropagation()}
        {...panelHandlers}
        className="relative z-10 w-full mei-popover-panel drawer-swipe-sheet rounded-t-3xl sm:w-[380px] sm:rounded-2xl shadow-2xl mei-popover-enter bg-[var(--surface-glass-strong)] border-t sm:border border-[var(--border-subtle)] flex flex-col overflow-hidden"
      >
        {/* Mobile Bottom-Sheet Drag Handle (< 640px) */}
        <div
          data-testid="notification-center-drag-handle"
          data-drawer-drag-handle="true"
          aria-hidden="true"
          className="sm:hidden shrink-0 flex justify-center pt-3 pb-1.5 cursor-grab active:cursor-grabbing"
        >
          <span className="drawer-drag-handle-pill" />
        </div>

        {/* Header */}
        <div
          data-drawer-drag-handle="true"
          className="shrink-0 px-3 sm:px-4 pt-1.5 pb-3 sm:py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <LucideIcon
              name={isMutedOrQuiet ? 'bell-off' : 'bell-ring'}
              size={16}
              className="theme-accent-text shrink-0"
            />
            <h2 className="text-sm font-extrabold text-[var(--text-main)] truncate">通知中心</h2>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold theme-accent-soft border shrink-0">
                {unreadCount} 則未讀
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="notification-mark-all-read-btn"
              disabled={unreadCount === 0}
              onClick={markAllRead}
              aria-label="全部標示為已讀"
              title="全部標示為已讀"
              className="px-1.5 min-[380px]:px-2 py-1 rounded-lg text-[11px] font-bold text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-subtle)] inline-flex items-center gap-1 disabled:opacity-35 transition-colors"
            >
              <LucideIcon name="check-check" size={13} />
              <span className="hidden min-[380px]:inline">全部已讀</span>
            </button>
            <button
              type="button"
              data-testid="notification-clear-all-btn"
              disabled={history.length === 0}
              onClick={clearHistory}
              aria-label="清空通知紀錄"
              title="清空通知紀錄"
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-[var(--surface-subtle)] inline-flex items-center justify-center disabled:opacity-35 transition-colors"
            >
              <LucideIcon name="trash-2" size={14} />
            </button>
            <button
              type="button"
              data-testid="notification-open-settings-btn"
              onClick={handleOpenSettings}
              aria-label="前往通知設定"
              title="開啟通知設定與測試"
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-subtle)] inline-flex items-center justify-center transition-colors"
            >
              <LucideIcon name="sliders-horizontal" size={14} />
            </button>
            <button
              type="button"
              data-testid="notification-close-popover-btn"
              onClick={handleClose}
              aria-label="關閉通知中心"
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-subtle)] inline-flex items-center justify-center transition-colors"
            >
              <LucideIcon name="x" size={15} />
            </button>
          </div>
        </div>

        {/* Status Strip (when disabled or in quiet hours) */}
        {isMutedOrQuiet && (
          <div className="shrink-0 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <LucideIcon
                name={!settings.enabled ? 'bell-off' : 'moon'}
                size={12}
                className="theme-accent-text shrink-0"
              />
              <span className="truncate">
                {!settings.enabled
                  ? '自動排程提醒目前為停用狀態'
                  : `勿擾時段中（${settings.quietHoursStart}–${settings.quietHoursEnd}）`}
              </span>
            </span>
            <button
              type="button"
              onClick={handleOpenSettings}
              className="font-bold theme-accent-deep hover:underline shrink-0"
            >
              調整設定
            </button>
          </div>
        )}

        {/* Scrollable Body */}
        <div
          ref={scrollContainerRef}
          data-testid="notification-center-scroll-body"
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-[var(--border-subtle)]"
        >
          {/* Active Snoozes Section */}
          {snoozes.length > 0 && (
            <section data-testid="notification-snooze-list" className="px-4 py-3 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-[var(--text-muted)] uppercase tracking-wider">
                <LucideIcon name="alarm-clock" size={12} className="theme-accent-text" />
                <span>延後中提醒（{snoozes.length}）</span>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {snoozes.map((snooze) => (
                  <div
                    key={snooze.id}
                    data-testid={`notification-snooze-item-${snooze.id}`}
                    className="py-2 first:pt-0.5 last:pb-0 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-xs font-bold text-[var(--text-main)] schedule-title-wrap">
                        {snooze.title}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)]">
                        預計 {formatSnoozeFireTime(snooze.fireAtMs)} 再次提醒（延後 {snooze.snoozeMinutes} 分）
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`cancel-snooze-btn-${snooze.id}`}
                      onClick={() => cancelSnooze(snooze.id)}
                      className="px-2 py-1 rounded-lg text-[11px] font-bold border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 shrink-0 transition-colors"
                    >
                      取消
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Recent Notification History */}
          <section data-testid="notification-history-list">
            {history.length === 0 ? (
              <div
                data-testid="notification-empty-state"
                className="px-5 py-8 text-center space-y-3"
              >
                <div className="w-10 h-10 mx-auto rounded-2xl theme-accent-soft border inline-flex items-center justify-center">
                  <LucideIcon name="bell" size={18} className="theme-accent-text" />
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-extrabold text-[var(--text-main)]">
                    目前沒有通知紀錄
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                    行程提前提醒、全天提醒、待辦到期與專注完成通知都會自動彙整於此。
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="notification-empty-open-settings-btn"
                  onClick={handleOpenSettings}
                  className="btn-sky-secondary px-3.5 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <LucideIcon name="sliders-horizontal" size={13} />
                  <span>前往通知設定與測試</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {history.map((item) => {
                  const channelLabel = getChannelLabel(item.deliveryChannel);
                  const canJump = Boolean(
                    item.eventId || item.taskId || item.kind === 'focus'
                  );
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`notification-history-item-${item.id}`}
                      data-read={item.read ? 'true' : 'false'}
                      onClick={() => {
                        markRead(item.id);
                        if (canJump) {
                          jumpToNotificationTarget({
                            eventId: item.eventId,
                            taskId: item.taskId,
                            occurrenceDate: item.occurrenceDate,
                            kind: item.kind
                          });
                        }
                      }}
                      className={`w-full text-left px-4 py-3 hover:bg-[var(--surface-subtle)] transition-colors flex items-start gap-2.5 ${
                        item.read ? 'opacity-80' : ''
                      }`}
                    >
                      <div className="flex items-center gap-1.5 mt-0.5 shrink-0">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            item.read ? 'bg-transparent' : 'theme-accent-dot'
                          }`}
                        />
                        <LucideIcon
                          name={getCategoryIcon(item.kind)}
                          size={14}
                          className="theme-accent-text"
                        />
                      </div>

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={`text-xs text-[var(--text-main)] schedule-title-wrap ${
                              item.read ? 'font-semibold' : 'font-extrabold'
                            }`}
                          >
                            {item.title}
                          </span>
                          <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0 mt-0.5">
                            {formatHistoryTimestamp(item.createdAt)}
                          </span>
                        </div>
                        {item.body && (
                          <p className="text-[11px] text-[var(--text-muted)] leading-snug schedule-title-wrap">
                            {item.body}
                          </p>
                        )}
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          {item.suppressedByQuietHours && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[var(--surface-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                              勿擾靜默
                            </span>
                          )}
                          {channelLabel && (
                            <span className="text-[10px] text-[var(--text-muted)]">
                              {channelLabel}
                            </span>
                          )}
                          {canJump && (
                            <span className="text-[10px] font-bold theme-accent-deep inline-flex items-center gap-0.5 ml-auto">
                              <span>前往查看</span>
                              <LucideIcon name="chevron-right" size={11} />
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Footer Summary */}
        {(history.length > 0 || snoozes.length > 0) && (
          <div className="shrink-0 px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)]/60 flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[var(--text-muted)]">
              未來 24 小時待發 <strong className="font-mono text-[var(--text-main)]">{upcomingCount}</strong> 筆
            </span>
            <button
              type="button"
              onClick={handleOpenSettings}
              className="font-bold theme-accent-deep hover:underline inline-flex items-center gap-1"
            >
              <span>通知設定與測試</span>
              <LucideIcon name="chevron-right" size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export default NotificationCenterPopover;
