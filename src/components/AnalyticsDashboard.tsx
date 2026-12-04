import React, { useMemo } from 'react';
import { LucideIcon, SquircleIconBadge } from './BrandMark';
import { computeAnalyticsSummary } from '../services/smartScheduler';
import { useScheduleStore } from '../store/useScheduleStore';
import { useBackdropDismissGuard, useCardSpotlight } from '../utils/uiMomentsMotion';

function SpotlightKpiCard({
  staggerIndex,
  children
}: {
  staggerIndex: number;
  children: React.ReactNode;
}) {
  const cardRef = useCardSpotlight<HTMLDivElement>();
  return (
    <div
      ref={cardRef}
      style={{ '--um-stagger-i': staggerIndex } as React.CSSProperties}
      className="um-card-spotlight um-kpi-stagger p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] space-y-1"
    >
      {children}
    </div>
  );
}

export default function AnalyticsDashboard() {
  const { activeModal, closeModal, events, tasks, focusSessions, openModal } = useScheduleStore();
  const backdropGuard = useBackdropDismissGuard(closeModal);

  const summary = useMemo(
    () => computeAnalyticsSummary(events, tasks, focusSessions),
    [events, tasks, focusSessions]
  );

  if (activeModal !== 'analytics') return null;

  const maxDayMinutes = Math.max(...summary.last7DaysFocus.map((d) => d.minutes), 30);

  return (
    <div
      data-testid="analytics-dashboard-modal"
      className="um-backdrop-enter fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/50 backdrop-blur-md"
      {...backdropGuard}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="時間統計與習慣儀表板"
        onClick={(e) => e.stopPropagation()}
        className="um-modal-enter landscape-compact-modal max-h-dvh-92 overflow-y-auto w-full max-w-3xl bento-glass-card p-4 sm:p-6 space-y-4 sm:space-y-5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <LucideIcon name="bar-chart-3" size={20} className="theme-accent-text shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[15px] sm:text-lg font-extrabold text-[var(--text-main)] leading-snug">
                時間統計與專注習慣儀表板
              </h2>
              <p className="text-[11px] sm:text-xs text-[var(--text-muted)]">
                即時掌握專注節奏、連續達成天數與分類時間投入佔比
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="關閉統計儀表板"
            className="p-2 rounded-xl hover:bg-[var(--surface-subtle)] text-[var(--text-muted)] shrink-0"
          >
            <LucideIcon name="x" size={18} />
          </button>
        </div>

        {/* 4 KPI Summary Cards */}
        <div className="foldable-inner-grid grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
          <SpotlightKpiCard staggerIndex={0}>
            <div className="flex items-center justify-between gap-1 text-[11px] sm:text-xs text-[var(--text-muted)]">
              <span className="whitespace-nowrap">累計專注時長</span>
              <LucideIcon name="timer" size={14} className="theme-accent-text shrink-0" />
            </div>
            <div data-testid="analytics-total-focus" className="text-2xl font-extrabold font-mono text-[var(--text-main)]">
              {summary.totalFocusMinutes}m
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              今日 {summary.todayFocusMinutes}m · 共 {summary.totalSessions} 次
            </div>
          </SpotlightKpiCard>

          <SpotlightKpiCard staggerIndex={1}>
            <div className="flex items-center justify-between gap-1 text-[11px] sm:text-xs text-[var(--text-muted)]">
              <span className="whitespace-nowrap">連續專注天數</span>
              <LucideIcon name="flame" size={14} className="text-amber-500 shrink-0" />
            </div>
            <div data-testid="analytics-streak-days" className="text-2xl font-extrabold font-mono text-[var(--text-main)]">
              {summary.streakDays} 天
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">持續累積心流節奏</div>
          </SpotlightKpiCard>

          <SpotlightKpiCard staggerIndex={2}>
            <div className="flex items-center justify-between gap-1 text-[11px] sm:text-xs text-[var(--text-muted)]">
              <span className="whitespace-nowrap">行程待辦達成</span>
              <LucideIcon name="target" size={14} className="text-emerald-500 shrink-0" />
            </div>
            <div className="text-2xl font-extrabold font-mono text-[var(--text-main)]">
              {summary.eventCompletionRate}%
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              待辦完成率 {summary.taskCompletionRate}% ({summary.completedTasksCount}/{summary.totalTasksCount})
            </div>
          </SpotlightKpiCard>

          <SpotlightKpiCard staggerIndex={3}>
            <div className="flex items-center justify-between gap-1 text-[11px] sm:text-xs text-[var(--text-muted)]">
              <span className="whitespace-nowrap">提早釋放空檔</span>
              <LucideIcon name="zap" size={14} className="text-violet-500 shrink-0" />
            </div>
            <div className="text-2xl font-extrabold font-mono text-[var(--text-main)]">
              {summary.releasedMinutesTotal}m
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">提前完成行程所賺回時間</div>
          </SpotlightKpiCard>
        </div>

        {/* 7-Day Focus Trend Bar Chart (Pure GPU scaleY staggered growth) */}
        <section className="p-3.5 sm:p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-xs font-extrabold text-[var(--text-main)] inline-flex items-center gap-1.5 whitespace-nowrap">
              <LucideIcon name="trending-up" size={15} className="theme-accent-text shrink-0" />
              <span>近 7 日每日專注趨勢（分鐘）</span>
            </h3>
            <button
              type="button"
              onClick={() => openModal('focus')}
              className="text-xs font-bold theme-accent-deep hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <LucideIcon name="play" size={12} className="shrink-0" />
              <span>立刻開始一輪番茄鐘</span>
            </button>
          </div>

          <div className="grid grid-cols-7 gap-2 items-end h-36 pt-4">
            {summary.last7DaysFocus.map((day, idx) => {
              const heightPct = Math.max(8, Math.round((day.minutes / maxDayMinutes) * 100));
              return (
                <div key={day.dateKey} className="flex flex-col items-center gap-1.5 h-full justify-end">
                  <span className="text-[10px] font-mono font-bold text-[var(--text-muted)]">
                    {day.minutes > 0 ? `${day.minutes}m` : ''}
                  </span>
                  <div className="w-full max-w-[36px] flex-1 flex items-end">
                    <div
                      data-testid={`analytics-bar-${day.dateKey}`}
                      style={
                        {
                          height: `${day.minutes > 0 ? heightPct : 6}%`,
                          '--um-stagger-i': idx
                        } as React.CSSProperties
                      }
                      className={`um-bar-grow w-full rounded-t-xl transition-[transform,opacity] ${
                        day.minutes > 0
                          ? 'theme-chart-bar'
                          : 'bg-slate-300/40 dark:bg-slate-700/50'
                      }`}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-[var(--text-muted)]">{day.label}</span>
                </div>
              );
            })}
          </div>
        </section>

        {/* Category Breakdown */}
        <section className="p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] space-y-3">
          <h3 className="text-xs font-extrabold text-[var(--text-main)] inline-flex items-center gap-1.5">
            <LucideIcon name="pie-chart" size={15} className="text-emerald-500" />
            <span>分類時間投入佔比</span>
          </h3>

          {summary.categoryBreakdown.length === 0 ? (
            <div
              data-testid="analytics-category-empty-state"
              className="py-6 px-4 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--surface-glass)]/55 text-center space-y-3"
            >
              <div className="flex justify-center">
                <SquircleIconBadge name="pie-chart" size="sm" />
              </div>
              <div className="space-y-1">
                <p className="text-xs sm:text-sm font-bold text-[var(--text-main)]">
                  尚無分類排程或專注紀錄
                </p>
                <p className="text-[11px] text-[var(--text-muted)] max-w-sm mx-auto leading-relaxed">
                  新增行程或完成一輪專注番茄鐘後，系統將自動分析您的時間分佈與專注節奏
                </p>
              </div>
              <button
                type="button"
                data-testid="analytics-empty-focus-btn"
                onClick={() => openModal('focus')}
                className="btn-sky-secondary px-3.5 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
              >
                <LucideIcon name="timer" size={13} />
                <span>啟動一輪專注番茄鐘</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {summary.categoryBreakdown.map((cat) => (
                <div key={cat.categoryTag} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[var(--text-main)]">#{cat.categoryTag}</span>
                    <span className="font-mono text-[var(--text-muted)]">
                      排程 {cat.scheduledMinutes}m · 專注 {cat.focusMinutes}m ({cat.percentage}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      style={{ width: `${Math.max(4, cat.percentage)}%` }}
                      className="h-full rounded-full theme-progress-fill"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
