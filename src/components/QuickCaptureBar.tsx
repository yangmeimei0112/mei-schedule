import React, { forwardRef, useMemo, useState } from 'react';
import { LucideIcon } from './BrandMark';
import { PaperPlaneSendButton } from './UiMomentsPrimitives';
import { COLOR_TOKEN_PALETTE } from '../data/seedData';
import { parseQuickCapture } from '../services/naturalLanguageParser';
import { parseLocalDateKey } from '../services/recurrenceEngine';
import { useScheduleStore } from '../store/useScheduleStore';

export interface QuickCaptureBarProps {
  compact?: boolean;
}

const QuickCaptureBar = forwardRef<HTMLInputElement, QuickCaptureBarProps>(function QuickCaptureBar(
  { compact = false },
  ref
) {
  const [inputValue, setInputValue] = useState('');
  const [captureAsTask, setCaptureAsTask] = useState(false);

  const {
    calendars,
    selectedDate,
    preferences,
    createEvent,
    createTask,
    setSelectedDate,
    openModal,
    getCurrentUserRoleForCalendar,
    getDefaultWritableCalendar
  } = useScheduleStore();

  const refDate = useMemo(() => {
    const base = parseLocalDateKey(selectedDate);
    const now = new Date();
    base.setHours(now.getHours(), now.getMinutes(), 0, 0);
    return base;
  }, [selectedDate]);

  const parsed = useMemo(() => {
    if (!inputValue.trim()) return null;
    return parseQuickCapture(inputValue, {
      referenceDate: refDate,
      defaultDurationMinutes: preferences.defaultEventMinutes
    });
  }, [inputValue, refDate, preferences.defaultEventMinutes]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = inputValue.trim();
    if (!raw || !parsed) return;

    // Pick writable calendar matching tag/set if possible, otherwise default personal writable calendar
    const writableCalendars = calendars.filter(
      (c) => getCurrentUserRoleForCalendar(c.id) !== 'viewer'
    );
    const matchedCal =
      writableCalendars.find(
        (c) =>
          (parsed.categoryTag === '工作' && c.calendarSet === 'work') ||
          (parsed.categoryTag === '個人' && c.calendarSet === 'personal') ||
          (parsed.categoryTag === '學習' && c.calendarSet === 'study') ||
          (parsed.categoryTag === '共享' && c.calendarSet === 'shared')
      ) ||
      getDefaultWritableCalendar() ||
      writableCalendars[0];

    if (captureAsTask) {
      const dueDate = parsed.hasExplicitDate ? parsed.startAt.slice(0, 10) : null;
      createTask({
        title: parsed.title,
        calendarId: matchedCal?.id ?? null,
        estimatedMinutes: Math.max(15, Math.min(240, parsed.durationMinutes || 30)),
        priority: parsed.priority,
        dueDate,
        categoryTag: parsed.categoryTag === '一般' ? '待辦' : parsed.categoryTag
      });
    } else {
      createEvent({
        title: parsed.title,
        calendarId: matchedCal?.id,
        startAt: parsed.startAt,
        endAt: parsed.endAt,
        allDay: parsed.allDay,
        colorToken: parsed.colorToken,
        categoryTag: parsed.categoryTag,
        priority: parsed.priority,
        isFlexible: parsed.isFlexible,
        recurrenceRule: parsed.recurrenceRule
      });
      if (parsed.hasExplicitDate) {
        const d = new Date(parsed.startAt);
        const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
          d.getDate()
        ).padStart(2, '0')}`;
        setSelectedDate(dateKey);
      }
    }

    setInputValue('');
  };

  const quickExamples = captureAsTask
    ? ['整理週報簡報 45分鐘 #工作 !高', '預約牙醫回診 30m #個人']
    : ['明天下午3點團隊同步 60分鐘 #工作', '今晚8點深讀系統架構 45m #學習'];

  return (
    <div
      data-testid="quick-capture-bar"
      className={`bento-glass-card ${compact ? 'p-2.5' : 'px-3 py-2.5 sm:px-3.5 sm:py-3'} focus-within:border-[var(--accent-primary)] transition-colors`}
    >
      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-xl squircle-icon-badge flex items-center justify-center shrink-0">
          <LucideIcon name={captureAsTask ? 'inbox' : 'sparkles'} size={15} />
        </div>

        <input
          ref={ref}
          type="text"
          data-testid="quick-capture-input"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          placeholder={
            compact
              ? '快輸：下午3點開會 30m #工作'
              : captureAsTask
                ? '直接輸入待辦，例如：完成週報 45分鐘 #工作 !高'
                : '直接輸入時間與標題，例如：明天下午3點開會 60分鐘 #工作'
          }
          aria-label="自然語言快速新增排程或待辦"
          className="flex-1 min-w-0 bg-transparent text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />

        <button
          type="button"
          data-testid="quick-capture-mode-toggle"
          onClick={() => setCaptureAsTask((prev) => !prev)}
          title={captureAsTask ? '目前模式：加入待辦收件匣（點此切換）' : '目前模式：直接排入時間軸（點此切換）'}
          className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] shrink-0 transition-colors"
        >
          <LucideIcon name={captureAsTask ? 'inbox' : 'calendar-plus'} size={13} />
          <span>{captureAsTask ? '收件匣' : '時間塊'}</span>
        </button>

        {!compact && (
          <button
            type="button"
            data-testid="quick-capture-full-form-btn"
            onClick={() => openModal('event-create')}
            title="開啟空白完整新增行程表單"
            aria-label="開啟空白完整新增行程表單"
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] shrink-0 transition-colors"
          >
            <LucideIcon name="plus" size={13} />
            <span>完整表單</span>
          </button>
        )}

        <PaperPlaneSendButton
          type="submit"
          data-testid="quick-capture-submit-btn"
          disabled={!inputValue.trim()}
          label={captureAsTask ? '記待辦' : '排入'}
          className="btn-sky-primary px-3 sm:px-4 py-1.5 rounded-xl text-xs font-bold shrink-0 disabled:opacity-45"
        />
      </form>

      {/* Subtle 1-Glance Quick Example Chips when input is empty (Desktop only) */}
      {!compact && !parsed && (
        <div className="hidden md:flex items-center gap-2 mt-2 pt-1.5 border-t border-[var(--border-subtle)]/60 text-[11px] text-[var(--text-muted)]">
          <span className="shrink-0 opacity-75">快速試用：</span>
          {quickExamples.map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => setInputValue(sample)}
              className="px-2 py-0.5 rounded-lg bg-[var(--surface-subtle)] hover:bg-[var(--accent-soft-bg)] hover:text-[var(--accent-deep)] transition-colors truncate max-w-[260px]"
            >
              {sample}
            </button>
          ))}
        </div>
      )}

      {/* Instant Live NLP Token Preview Pills */}
      {parsed && (
        <div
          data-testid="quick-capture-preview"
          className="mt-2 pt-2 border-t border-[var(--border-subtle)] flex items-center gap-1.5 flex-wrap text-[11px]"
        >
          <span className="font-bold text-[var(--text-main)] inline-flex items-center gap-1">
            <LucideIcon name="wand-sparkles" size={12} className="theme-accent-text" />
            <span>{parsed.title}</span>
          </span>
          {parsed.tokensDetected.map((tok, idx) => (
            <span
              key={`${tok.kind}-${tok.label}`}
              data-testid={`nlp-token-${tok.kind}`}
              style={{ animationDelay: `${idx * 35}ms` }}
              className={`um-chip-enter px-2 py-0.5 rounded-full font-semibold border ${
                tok.kind === 'tag'
                  ? `${COLOR_TOKEN_PALETTE[parsed.colorToken].badgeClass} border-transparent`
                  : 'theme-accent-soft'
              }`}
            >
              {tok.label}
            </span>
          ))}
          {parsed.tokensDetected.length === 0 && (
            <span className="text-[var(--text-muted)]">
              預設安排於{' '}
              {new Date(parsed.startAt).toLocaleTimeString('zh-TW', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
              })}
              （{parsed.durationMinutes} 分鐘）
            </span>
          )}
        </div>
      )}
    </div>
  );
});

export default React.memo(QuickCaptureBar);
