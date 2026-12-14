import React, { useMemo } from 'react';
import { LucideIcon, MeiScheduleLogo } from './BrandMark';
import FocusMiniPill from './FocusMiniPill';
import { OdometerNumber } from './UiMomentsPrimitives';
import { useNotificationCenterOptional } from '../store/NotificationCenterContext';
import { useScheduleStore } from '../store/useScheduleStore';
import type { ScheduleViewMode } from '../types/schedule';
import { useElasticTabMarker } from '../utils/uiMomentsMotion';

/**
 * Isolated Notification Center Bell Button:
 * Subscribes to NotificationCenterContext independently so TopNavBar never re-renders
 * on 15s polling, 1s test countdown, or unread badge updates.
 */
const NotificationBellButton = React.memo(function NotificationBellButton() {
  const nc = useNotificationCenterOptional();
  if (!nc) return null;

  const { settings, unreadCount, popoverOpen, togglePopover, isQuietHoursNow } = nc;
  const mutedOrQuiet = !settings.enabled || isQuietHoursNow;
  const iconName = mutedOrQuiet ? 'bell-off' : unreadCount > 0 ? 'bell-ring' : 'bell';
  const label = !settings.enabled
    ? '通知中心（自動提醒已停用）'
    : isQuietHoursNow
      ? '通知中心（目前處於勿擾時段）'
      : unreadCount > 0
        ? `通知中心（${unreadCount} 則未讀）`
        : '開啟通知中心';

  return (
    <button
      type="button"
      data-testid="toggle-notification-center-btn"
      aria-expanded={popoverOpen}
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={togglePopover}
      className={`relative w-7 min-[375px]:w-8 h-8 rounded-xl border inline-flex items-center justify-center shrink-0 transition-colors ${
        popoverOpen
          ? 'theme-accent-solid shadow-sm'
          : 'bg-[var(--surface-subtle)] border-[var(--border-subtle)] text-[var(--text-main)] hover:border-[var(--border-hover)]'
      }`}
    >
      <LucideIcon name={iconName} size={15} />
      {unreadCount > 0 && (
        <span
          data-testid="notification-unread-badge"
          className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-white text-[9px] font-mono font-extrabold leading-none inline-flex items-center justify-center shadow-sm pointer-events-none"
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      )}
    </button>
  );
});

const VIEW_TABS: Array<{
  id: ScheduleViewMode;
  label: string;
  shortLabel: string;
  icon: string;
  shortcut: string;
}> = [
  { id: 'day', label: '時間軸', shortLabel: '日', icon: 'clock', shortcut: '1' },
  { id: '3day', label: '三日', shortLabel: '3日', icon: 'columns-3', shortcut: '2' },
  { id: 'week', label: '週視圖', shortLabel: '週', icon: 'calendar-range', shortcut: '3' },
  { id: 'month', label: '月總覽', shortLabel: '月', icon: 'calendar-days', shortcut: '4' },
  { id: 'agenda', label: '清單', shortLabel: '清單', icon: 'list-todo', shortcut: '5' }
];

export function getWeekBounds(base: Date, weekStartsOn: 0 | 1): { start: Date; end: Date } {
  const dow = base.getDay();
  const offset = weekStartsOn === 1 ? (dow + 6) % 7 : dow;
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { start, end };
}

export function formatHeaderDateRange(
  selectedDate: string,
  viewMode: ScheduleViewMode,
  weekStartsOn: 0 | 1
): string {
  const [y, m, d] = selectedDate.split('-').map(Number);
  const base = new Date(y, (m || 1) - 1, d || 1);
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

  if (viewMode === 'month') {
    return `${base.getFullYear()} 年 ${base.getMonth() + 1} 月`;
  }
  if (viewMode === 'week') {
    const { start, end } = getWeekBounds(base, weekStartsOn);
    if (start.getFullYear() !== end.getFullYear()) {
      return `${start.getFullYear()}/${start.getMonth() + 1}/${start.getDate()} – ${end.getFullYear()}/${end.getMonth() + 1}/${end.getDate()}`;
    }
    return `${start.getFullYear()} / ${start.getMonth() + 1}/${start.getDate()} – ${end.getMonth() + 1}/${end.getDate()}`;
  }
  if (viewMode === '3day') {
    const end = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2);
    if (base.getFullYear() !== end.getFullYear()) {
      return `${base.getFullYear()}/${base.getMonth() + 1}/${base.getDate()} – ${end.getFullYear()}/${end.getMonth() + 1}/${end.getDate()}`;
    }
    return `${base.getFullYear()} / ${base.getMonth() + 1}/${base.getDate()} – ${end.getMonth() + 1}/${end.getDate()}`;
  }
  return `${base.getFullYear()} 年 ${base.getMonth() + 1} 月 ${base.getDate()} 日 (週${weekdays[base.getDay()]})`;
}

export function formatCompactMobileDate(
  selectedDate: string,
  viewMode: ScheduleViewMode,
  weekStartsOn: 0 | 1
): string {
  const [y, m, d] = selectedDate.split('-').map(Number);
  const base = new Date(y, (m || 1) - 1, d || 1);
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

  if (viewMode === 'month') {
    return `${base.getFullYear()}年${base.getMonth() + 1}月`;
  }
  if (viewMode === 'week') {
    const { start, end } = getWeekBounds(base, weekStartsOn);
    if (start.getFullYear() !== end.getFullYear()) {
      return `${start.getFullYear()}/${start.getMonth() + 1}/${start.getDate()}–${end.getFullYear()}/${end.getMonth() + 1}/${end.getDate()}`;
    }
    return `${start.getMonth() + 1}/${start.getDate()}–${end.getMonth() + 1}/${end.getDate()}`;
  }
  if (viewMode === '3day') {
    const end = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2);
    if (base.getFullYear() !== end.getFullYear()) {
      return `${base.getFullYear()}/${base.getMonth() + 1}/${base.getDate()}–${end.getFullYear()}/${end.getMonth() + 1}/${end.getDate()}`;
    }
    return `${base.getMonth() + 1}/${base.getDate()}–${end.getMonth() + 1}/${end.getDate()}`;
  }
  return `${base.getMonth() + 1}月${base.getDate()}日 (週${weekdays[base.getDay()]})`;
}

export function formatUltraCompactDate(
  selectedDate: string,
  viewMode: ScheduleViewMode,
  weekStartsOn: 0 | 1
): string {
  const [y, m, d] = selectedDate.split('-').map(Number);
  const base = new Date(y, (m || 1) - 1, d || 1);
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

  if (viewMode === 'month') {
    return `${base.getFullYear()}/${base.getMonth() + 1}月`;
  }
  if (viewMode === 'week') {
    const { start, end } = getWeekBounds(base, weekStartsOn);
    if (start.getFullYear() !== end.getFullYear()) {
      return `${String(start.getFullYear()).slice(-2)}/${start.getMonth() + 1}/${start.getDate()}–${String(end.getFullYear()).slice(-2)}/${end.getMonth() + 1}/${end.getDate()}`;
    }
    return `${start.getMonth() + 1}/${start.getDate()}–${end.getMonth() + 1}/${end.getDate()}`;
  }
  if (viewMode === '3day') {
    const end = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2);
    if (base.getFullYear() !== end.getFullYear()) {
      return `${String(base.getFullYear()).slice(-2)}/${base.getMonth() + 1}/${base.getDate()}–${String(end.getFullYear()).slice(-2)}/${end.getMonth() + 1}/${end.getDate()}`;
    }
    return `${base.getMonth() + 1}/${base.getDate()}–${end.getMonth() + 1}/${end.getDate()}`;
  }
  return `${base.getMonth() + 1}/${base.getDate()}(${weekdays[base.getDay()]})`;
}

/**
 * Slim Single-Row Header (v1.6.1)
 * - Desktop (>= lg): ONE 56px clean row anchored in a 3-column CSS Grid (minmax(0,1fr) auto minmax(0,1fr))
 *   guaranteeing 0.0px horizontal drift on the center 5-view switcher and zero overflow at 1024px-1920px.
 * - Mobile (< lg): Compact top bar with Drawer Menu, Date Nav, Focus Pill & Inbox Toggle + clean 5-mode segmented bar.
 */
function TopNavBar() {
  const {
    tasks,
    preferences,
    viewMode,
    selectedDate,
    sidebarOpen,
    inboxDrawerOpen,
    canUndo,
    canRedo,
    setViewMode,
    goToToday,
    navigateDate,
    navigateMonth,
    setSidebarOpen,
    setInboxDrawerOpen,
    undo,
    redo
  } = useScheduleStore();

  const weekStartsOn: 0 | 1 = preferences.weekStartsOn === 0 ? 0 : 1;
  const stepDays = viewMode === 'week' ? 7 : viewMode === '3day' ? 3 : 1;

  const desktopTabMarker = useElasticTabMarker(viewMode);
  const mobileTabMarker = useElasticTabMarker(viewMode);

  const unscheduledTaskCount = useMemo(
    () => tasks.filter((t) => !t.completed && !t.scheduledEventId).length,
    [tasks]
  );

  const ultraCompactDate = formatUltraCompactDate(selectedDate, viewMode, weekStartsOn);
  const compactDate = formatCompactMobileDate(selectedDate, viewMode, weekStartsOn);
  const fullDate = formatHeaderDateRange(selectedDate, viewMode, weekStartsOn);

  return (
    <header
      data-testid="top-nav-bar"
      className="sticky top-0 z-20 pt-safe border-b border-[var(--border-subtle)] theme-nav-top backdrop-blur-[14px]"
    >
      {/* Primary Single-Row Header (56px on Desktop) */}
      <div className="mobile-header-bar narrow-compact-px h-14 px-2 sm:px-5 lg:px-3 xl:px-5 flex items-center justify-between gap-1 sm:gap-2 lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:gap-2 xl:gap-3">
        {/* Left: Sidebar Toggle (Mobile Drawer) + Date Navigation */}
        <div className="flex items-center gap-1 sm:gap-2 min-w-0 flex-1 lg:flex-initial lg:w-full lg:justify-self-start">
          {/* Mobile Menu Trigger (opens slide-over AppSidebar) */}
          <button
            type="button"
            data-testid="toggle-sidebar-btn"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label={sidebarOpen ? '收合左側導覽欄' : '展開左側導覽欄'}
            title={sidebarOpen ? '收合左側導覽欄' : '展開左側導覽欄'}
            className="lg:hidden btn-sky-secondary min-w-[28px] sm:min-w-[32px] min-h-[32px] p-1 sm:p-1.5 rounded-xl inline-flex items-center justify-center shrink-0"
          >
            <LucideIcon name="menu" size={16} />
          </button>

          {/* Compact Tablet/Foldable Brand Mark (shown sm..md to keep mobile phone dates spacious) */}
          <span className="hidden sm:inline-flex lg:hidden shrink-0">
            <MeiScheduleLogo size="xs" />
          </span>

          {/* Date Controls */}
          <div className="flex items-center gap-0.5 sm:gap-1 min-w-0">
            <button
              type="button"
              data-testid="nav-today-btn"
              onClick={goToToday}
              title="回到今天 (T)"
              className="btn-sky-secondary min-h-[32px] px-1.5 sm:px-2.5 lg:px-2 xl:px-2.5 py-1 rounded-xl text-[11px] sm:text-xs font-bold whitespace-nowrap shrink-0 inline-flex items-center justify-center"
            >
              今天
            </button>
            <button
              type="button"
              data-testid="nav-prev-btn"
              onClick={() => (viewMode === 'month' ? navigateMonth(-1) : navigateDate(-stepDays))}
              aria-label="上一區間"
              className="min-w-[26px] min-h-[32px] sm:min-h-[28px] p-0.5 sm:p-1 rounded-lg hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <LucideIcon name="chevron-left" size={16} />
            </button>
            <button
              type="button"
              data-testid="nav-next-btn"
              onClick={() => (viewMode === 'month' ? navigateMonth(1) : navigateDate(stepDays))}
              aria-label="下一區間"
              className="min-w-[26px] min-h-[32px] sm:min-h-[28px] p-0.5 sm:p-1 rounded-lg hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] inline-flex items-center justify-center shrink-0 transition-colors"
            >
              <LucideIcon name="chevron-right" size={16} />
            </button>

            <h1
              data-testid="current-date-heading"
              className="ml-0.5 sm:ml-1 text-[11px] min-[375px]:text-xs sm:text-[15px] lg:text-xs xl:text-[13.5px] 2xl:text-[15px] font-extrabold text-[var(--text-main)] whitespace-nowrap truncate"
            >
              <span className="min-[420px]:hidden">{ultraCompactDate}</span>
              <span className="hidden min-[420px]:inline sm:hidden lg:inline xl:hidden">{compactDate}</span>
              <span className="hidden sm:inline lg:hidden xl:inline">{fullDate}</span>
            </h1>
          </div>
        </div>

        {/* Center: Clean 5-View Segmented Switcher (Desktop >= lg, anchored in fixed center grid column) */}
        <div
          ref={desktopTabMarker.containerRef}
          data-testid="desktop-view-switcher"
          role="tablist"
          aria-label="排程檢視模式"
          className="relative hidden lg:inline-flex lg:justify-self-center items-center gap-0.5 p-1 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] shrink-0"
        >
          <span
            ref={desktopTabMarker.indicatorRef}
            aria-hidden="true"
            data-testid="desktop-view-tab-indicator"
            className="um-elastic-indicator theme-accent-solid rounded-xl shadow-sm"
          />
          {VIEW_TABS.map((tab) => {
            const active = viewMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-um-tab-active={active ? 'true' : 'false'}
                data-testid={`view-tab-${tab.id}`}
                onClick={() => setViewMode(tab.id)}
                title={`${tab.label} (快捷鍵 ${tab.shortcut})`}
                className={`relative z-10 px-1.5 xl:px-2.5 2xl:px-3 py-1.5 rounded-xl text-[11px] xl:text-xs font-bold inline-flex items-center gap-1 xl:gap-1.5 whitespace-nowrap transition-colors ${
                  active
                    ? 'theme-accent-solid shadow-sm'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                }`}
              >
                <LucideIcon name={tab.icon} size={13} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right: Background Focus Pill + Minimal Utility Cluster (Undo/Redo + Right Task Inbox Wing Toggle) */}
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 shrink-0 lg:max-w-full lg:justify-self-end">
          <FocusMiniPill />
          <div className="hidden md:inline-flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              data-testid="header-undo-btn"
              disabled={!canUndo}
              onClick={() => undo()}
              aria-label="復原上一步"
              title="復原上一步 (Cmd/Ctrl + Z)"
              className="min-w-[28px] min-h-[28px] p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-subtle)] inline-flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <LucideIcon name="undo-2" size={15} />
            </button>
            <button
              type="button"
              data-testid="header-redo-btn"
              disabled={!canRedo}
              onClick={() => redo()}
              aria-label="重做"
              title="重做 (Cmd/Ctrl + Shift + Z)"
              className="min-w-[28px] min-h-[28px] p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--surface-subtle)] inline-flex items-center justify-center disabled:opacity-30 transition-colors"
            >
              <LucideIcon name="redo-2" size={15} />
            </button>
          </div>

          {/* Isolated Notification Center Bell Button with Unread Badge */}
          <NotificationBellButton />

          {/* Dedicated Right Task Inbox Panel Toggle */}
          <button
            type="button"
            data-testid="toggle-inbox-drawer-btn"
            aria-pressed={inboxDrawerOpen}
            onClick={() => setInboxDrawerOpen(!inboxDrawerOpen)}
            title={inboxDrawerOpen ? '收合右側待辦收件匣 (I)' : '展開右側待辦收件匣 (I)'}
            className={`min-h-[32px] px-1.5 min-[375px]:px-2 sm:px-3 lg:px-2 xl:px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 sm:gap-1.5 whitespace-nowrap shrink-0 border transition-colors ${
              inboxDrawerOpen
                ? 'theme-accent-solid shadow-sm'
                : 'bg-[var(--surface-subtle)] border-[var(--border-subtle)] text-[var(--text-main)] hover:border-[var(--border-hover)]'
            }`}
          >
            <LucideIcon name={inboxDrawerOpen ? 'panel-right-close' : 'inbox'} size={14} />
            <span className="hidden min-[400px]:inline">待辦</span>
            {unscheduledTaskCount > 0 && (
              <span
                data-testid="inbox-toggle-badge"
                className={`min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold inline-flex items-center justify-center ${
                  inboxDrawerOpen
                    ? 'bg-white/25 text-white'
                    : 'theme-accent-soft'
                }`}
              >
                <OdometerNumber value={unscheduledTaskCount} />
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Mobile & Tablet (< lg) Compact 5-Mode View Switcher */}
      <div className="lg:hidden border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)]/40 px-2.5 sm:px-5 py-1.5">
        <div
          ref={mobileTabMarker.containerRef}
          role="tablist"
          aria-label="行動端檢視切換"
          className="relative grid grid-cols-5 items-center gap-1"
        >
          <span
            ref={mobileTabMarker.indicatorRef}
            aria-hidden="true"
            data-testid="mobile-view-tab-indicator"
            className="um-elastic-indicator theme-accent-solid rounded-xl shadow-sm"
          />
          {VIEW_TABS.map((tab) => {
            const active = viewMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-um-tab-active={active ? 'true' : 'false'}
                data-testid={`mobile-view-tab-${tab.id}`}
                onClick={() => setViewMode(tab.id)}
                className={`relative z-10 min-h-[32px] px-1.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  active
                    ? 'theme-accent-solid shadow-sm'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-main)] bg-[var(--surface-glass)] border border-[var(--border-subtle)]'
                }`}
              >
                <LucideIcon name={tab.icon} size={12} className="shrink-0" />
                <span>{tab.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}

export default React.memo(TopNavBar);
