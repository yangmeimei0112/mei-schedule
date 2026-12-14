import React, { useCallback, useState } from 'react';
import { LucideIcon } from './BrandMark';
import { REMINDER_LEAD_OPTIONS } from '../data/seedData';
import type { RuntimePlatformKind } from '../services/notificationBridge';
import { useNotificationCenter } from '../store/NotificationCenterContext';
import type {
  NotificationDiagnosticCheck,
  NotificationPermissionState,
  ScheduledReminderCandidate
} from '../types/schedule';

interface SettingSwitchProps {
  testId: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}

const SettingSwitch = React.memo(function SettingSwitch({
  testId,
  checked,
  onChange,
  label,
  disabled = false
}: SettingSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-45 ${
        checked
          ? 'theme-accent-solid'
          : 'bg-slate-300/80 dark:bg-slate-700 border-[var(--border-subtle)]'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  );
});

function getPlatformMeta(
  platform: RuntimePlatformKind,
  isIosSafariBrowser: boolean
): { label: string; icon: string } {
  if (platform === 'electron') {
    return { label: 'Electron 桌面版', icon: 'laptop' };
  }
  if (platform === 'capacitor-ios') {
    return { label: 'iOS 原生 App', icon: 'apple' };
  }
  if (platform === 'capacitor-android') {
    return { label: 'Android 原生 App', icon: 'android' };
  }
  if (isIosSafariBrowser) {
    return { label: 'iOS Safari 分頁', icon: 'smartphone' };
  }
  return { label: 'Web / PWA', icon: 'monitor' };
}

function getPermissionMeta(permission: NotificationPermissionState): {
  label: string;
  icon: string;
  badgeClass: string;
} {
  if (permission === 'granted') {
    return {
      label: '已授權系統通知',
      icon: 'shield-check',
      badgeClass:
        'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
    };
  }
  if (permission === 'default') {
    return {
      label: '尚未授權',
      icon: 'triangle-alert',
      badgeClass: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25'
    };
  }
  if (permission === 'denied') {
    return {
      label: '權限已封鎖',
      icon: 'shield-alert',
      badgeClass: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
    };
  }
  return {
    label: '僅應用內提醒',
    icon: 'info',
    badgeClass: 'bg-[var(--surface-glass)] text-[var(--text-muted)] border-[var(--border-subtle)]'
  };
}

function formatClockHM(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatUpcomingTime(candidate: ScheduledReminderCandidate): string {
  const target = new Date(candidate.fireAtMs);
  if (Number.isNaN(target.getTime())) return '';
  const now = new Date();
  const isSameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (isSameDay) {
    return `今天 ${formatClockHM(target)}`;
  }
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) {
    return `明天 ${formatClockHM(target)}`;
  }
  return `${target.getMonth() + 1}/${target.getDate()} ${formatClockHM(target)}`;
}

function isOvernightQuietRange(start: string, end: string): boolean {
  return Boolean(start && end && start > end);
}

function getCheckIconMeta(status: NotificationDiagnosticCheck['status']): {
  icon: string;
  iconClass: string;
  label: string;
  badgeClass: string;
} {
  if (status === 'pass') {
    return {
      icon: 'circle-check',
      iconClass: 'text-emerald-600 dark:text-emerald-400',
      label: '正常',
      badgeClass: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
    };
  }
  if (status === 'warn') {
    return {
      icon: 'triangle-alert',
      iconClass: 'text-amber-600 dark:text-amber-400',
      label: '注意',
      badgeClass: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25'
    };
  }
  return {
    icon: 'circle-x',
    iconClass: 'text-rose-600 dark:text-rose-400',
    label: '受限',
    badgeClass: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
  };
}

export default function NotificationSettingsPanel() {
  const {
    settings,
    updateNotificationSettings,
    environment,
    requestPermission,
    isQuietHoursNow,
    nextUpcomingReminder,
    upcomingCount,
    runImmediateTest,
    startDelayedTest,
    cancelDelayedTest,
    testCountdownSeconds,
    lastDiagnostic
  } = useNotificationCenter();

  const [requestingPerm, setRequestingPerm] = useState(false);
  const [testingImmediate, setTestingImmediate] = useState(false);

  const platformMeta = getPlatformMeta(environment.runtimePlatform, environment.isIosSafariBrowser);
  const permMeta = getPermissionMeta(environment.permission);
  const showContextualGuidance =
    environment.permission === 'denied' || environment.isIosSafariBrowser;
  const overnightQuiet = isOvernightQuietRange(settings.quietHoursStart, settings.quietHoursEnd);

  const handleRequestPermission = useCallback(async () => {
    if (requestingPerm) return;
    setRequestingPerm(true);
    try {
      await requestPermission();
    } finally {
      setRequestingPerm(false);
    }
  }, [requestPermission, requestingPerm]);

  const handleRunImmediateTest = useCallback(async () => {
    if (testingImmediate) return;
    setTestingImmediate(true);
    try {
      await runImmediateTest();
    } finally {
      setTestingImmediate(false);
    }
  }, [runImmediateTest, testingImmediate]);

  const handleToggleDefaultLead = useCallback(
    (minutes: number) => {
      const current = settings.defaultReminderMinutes;
      const next = current.includes(minutes)
        ? current.filter((m) => m !== minutes)
        : [...current, minutes].sort((a, b) => a - b);
      updateNotificationSettings({ defaultReminderMinutes: next });
    },
    [settings.defaultReminderMinutes, updateNotificationSettings]
  );

  const diagnosticTimeLabel = lastDiagnostic
    ? (() => {
        const d = new Date(lastDiagnostic.executedAt);
        if (Number.isNaN(d.getTime())) return '';
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      })()
    : '';

  return (
    <div data-testid="notification-settings-panel" className="space-y-4">
      {/* 1. Platform & Permission Summary Bar */}
      <section className="p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] space-y-3">
        <div className="flex items-start justify-between gap-2.5 flex-wrap">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[var(--text-main)]">
                <LucideIcon name={platformMeta.icon} size={14} className="theme-accent-text" />
                <span>{platformMeta.label}</span>
              </span>
              <span
                data-testid="notification-permission-status"
                data-permission={environment.permission}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-bold ${permMeta.badgeClass}`}
              >
                <LucideIcon name={permMeta.icon} size={12} />
                <span>{permMeta.label}</span>
              </span>
              {isQuietHoursNow && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-bold bg-[var(--surface-glass)] text-[var(--text-muted)] border-[var(--border-subtle)]">
                  <LucideIcon name="moon" size={11} />
                  <span>勿擾中</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              {environment.runtimePlatform === 'web'
                ? '分頁開啟或 PWA 背景存活期間將透過 Service Worker 推播；若完全關閉瀏覽器，將於下次開啟後 90 秒容錯窗內補發並保留於通知中心。'
                : '目前環境支援系統背景與鎖屏原生排程推播，點擊通知即可返回對應行程。'}
            </p>
          </div>

          {environment.permission === 'default' && (
            <button
              type="button"
              data-testid="request-notification-permission-btn"
              disabled={requestingPerm}
              onClick={() => void handleRequestPermission()}
              className="btn-sky-primary px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-60"
            >
              <LucideIcon name="bell-plus" size={14} />
              <span>{requestingPerm ? '請求授權中...' : '開啟系統通知權限'}</span>
            </button>
          )}
        </div>

        {/* Next Upcoming Reminder Preview */}
        <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-start justify-between gap-2 flex-wrap text-xs">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <LucideIcon
              name={settings.enabled ? 'clock' : 'bell-off'}
              size={14}
              className="theme-accent-text mt-0.5 shrink-0"
            />
            {!settings.enabled ? (
              <span className="text-[var(--text-muted)]">
                自動提醒已暫停，手動測試通知仍可隨時執行
              </span>
            ) : nextUpcomingReminder ? (
              <div className="min-w-0">
                <span className="text-[var(--text-muted)]">下一筆待發提醒：</span>
                <span className="font-mono font-bold text-[var(--text-main)] mr-1.5">
                  {formatUpcomingTime(nextUpcomingReminder)}
                </span>
                <span className="font-bold text-[var(--text-main)] schedule-title-wrap">
                  {nextUpcomingReminder.title}
                </span>
              </div>
            ) : (
              <span className="text-[var(--text-muted)]">
                未來 24 小時尚無待發排程提醒（新增行程或到期日待辦將自動排入）
              </span>
            )}
          </div>
          {settings.enabled && upcomingCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold theme-accent-soft border shrink-0">
              24h 共 {upcomingCount} 筆
            </span>
          )}
        </div>
      </section>

      {/* 2. Contextual Troubleshooting Guidance Card (Denied / iOS Safari Non-Standalone) */}
      {showContextualGuidance && (
        <section
          data-testid="notification-guidance-card"
          className={`p-4 rounded-2xl border space-y-2 ${
            environment.permission === 'denied'
              ? 'border-rose-500/30 bg-rose-500/10'
              : 'border-amber-500/30 bg-amber-500/10'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--text-main)]">
            <LucideIcon
              name="shield-alert"
              size={15}
              className={
                environment.permission === 'denied'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-amber-600 dark:text-amber-400'
              }
            />
            <span>
              {environment.isIosSafariBrowser
                ? 'iOS Safari 需「加入主畫面」才支援系統推播通知'
                : '瀏覽器已封鎖通知權限 — 請依下列步驟重新開啟'}
            </span>
          </div>
          <ol className="list-decimal list-inside space-y-1 text-[11px] text-[var(--text-main)]/90 leading-relaxed">
            {environment.isIosSafariBrowser ? (
              <>
                <li>點擊 Safari 工具列的「分享」按鈕，向下捲動並選擇「加入主畫面」。</li>
                <li>關閉一般分頁，改從手機主畫面上的「咩時光」圖示重新開啟應用。</li>
                <li>回到設定的「通知與提醒」分頁，點擊「開啟系統通知權限」並選擇允許。</li>
              </>
            ) : (
              <>
                <li>點擊網址列左側的網站資訊或鎖頭圖示，開啟「網站設定」。</li>
                <li>將「通知」權限改為「允許」，並確認系統未將瀏覽器設為靜音或專注模式。</li>
                <li>重新整理頁面後，再次點擊下方「立即測試通知」確認送達。</li>
              </>
            )}
          </ol>
          <p className="text-[11px] text-[var(--text-muted)]">
            在未授權系統推播期間，應用內提醒橫幅與通知中心仍會完整運作，不會漏接提醒。
          </p>
        </section>
      )}

      {/* 3. Dual-Mode Test Notification & 4-Check Live Diagnostics */}
      <section className="p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] space-y-3">
        <div className="space-y-0.5">
          <h3 className="text-xs font-extrabold text-[var(--text-main)] inline-flex items-center gap-1.5">
            <LucideIcon name="bell-ring" size={14} className="theme-accent-text" />
            <span>測試通知與通道即時健檢</span>
          </h3>
          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            手動測試不受勿擾時段限制，可逐項檢查權限、系統推播、提示音效震動與應用內提醒橫幅。
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            data-testid="test-notification-now-btn"
            disabled={testingImmediate}
            onClick={() => void handleRunImmediateTest()}
            className="btn-sky-primary px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <LucideIcon name="send" size={14} />
            <span>{testingImmediate ? '發送測試中...' : '立即測試通知'}</span>
          </button>

          <button
            type="button"
            data-testid="test-notification-delayed-btn"
            disabled={testCountdownSeconds !== null}
            onClick={() => startDelayedTest(5)}
            className="btn-sky-secondary px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-80"
          >
            <LucideIcon name="alarm-clock" size={14} />
            <span>
              {testCountdownSeconds !== null
                ? `背景測試倒數 ${testCountdownSeconds} 秒...`
                : '5 秒後背景測試'}
            </span>
          </button>

          {testCountdownSeconds !== null && (
            <button
              type="button"
              data-testid="test-notification-cancel-btn"
              onClick={cancelDelayedTest}
              className="px-3 py-2 rounded-xl text-xs font-bold border border-[var(--border-subtle)] bg-[var(--surface-glass)] text-[var(--text-main)] hover:border-[var(--border-hover)] inline-flex items-center gap-1 transition-colors"
            >
              <LucideIcon name="x" size={13} />
              <span>取消倒數</span>
            </button>
          )}
        </div>

        {testCountdownSeconds !== null && (
          <div
            data-testid="test-notification-countdown-hint"
            className="pt-2.5 border-t border-[var(--border-subtle)] flex items-start gap-2 text-xs text-[var(--text-main)]"
          >
            <LucideIcon name="alarm-clock" size={14} className="theme-accent-text mt-0.5 shrink-0" />
            <span className="leading-relaxed">
              倒數剩餘{' '}
              <strong className="font-mono font-extrabold theme-accent-deep">
                {testCountdownSeconds}
              </strong>{' '}
              秒 — 現在可切換至其他分頁、縮小視窗或鎖定螢幕，驗證背景系統通知是否準時彈出。
            </span>
          </div>
        )}

        {lastDiagnostic && (
          <div
            data-testid="notification-diagnostic-results"
            data-overall-status={lastDiagnostic.overallStatus}
            className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <span className="text-xs font-extrabold text-[var(--text-main)]">
                  四項即時健檢明細（
                  {lastDiagnostic.mode === 'immediate' ? '立即測試' : '5 秒背景測試'}）
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                    lastDiagnostic.overallStatus === 'pass'
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                      : lastDiagnostic.overallStatus === 'partial'
                        ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25'
                        : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
                  }`}
                >
                  {lastDiagnostic.overallStatus === 'pass'
                    ? '全部通道正常'
                    : lastDiagnostic.overallStatus === 'partial'
                      ? '部分通道降級'
                      : '原生推播受限'}
                </span>
              </div>
              {diagnosticTimeLabel && (
                <span className="text-[10px] font-mono text-[var(--text-muted)]">
                  {diagnosticTimeLabel}
                </span>
              )}
            </div>

            <div className="divide-y divide-[var(--border-subtle)]">
              {lastDiagnostic.checks.map((check) => {
                const meta = getCheckIconMeta(check.status);
                return (
                  <div
                    key={check.id}
                    data-testid={`notification-diagnostic-check-${check.id}`}
                    data-check-status={check.status}
                    className="py-2 first:pt-0.5 last:pb-0 flex items-start gap-2.5"
                  >
                    <LucideIcon
                      name={meta.icon}
                      size={15}
                      className={`mt-0.5 shrink-0 ${meta.iconClass}`}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-main)]">
                          {check.label}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full border text-[10px] font-bold shrink-0 ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                        {check.detail}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>

            {lastDiagnostic.guidanceSteps.length > 0 && !showContextualGuidance && (
              <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-1">
                <div className="text-[11px] font-bold text-[var(--text-main)] inline-flex items-center gap-1">
                  <LucideIcon name="info" size={12} className="theme-accent-text" />
                  <span>建議調整步驟</span>
                </div>
                <ul className="list-disc list-inside space-y-0.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {lastDiagnostic.guidanceSteps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Master Switch, Channels, Default Lead Times, Source Rules & Quiet Hours */}
      <section className="p-4 rounded-2xl bg-[var(--surface-subtle)] border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
        {/* 4.1 Global Master Switch */}
        <div className="pb-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-[var(--text-main)]">
              啟用排程與待辦通知
            </div>
            <p className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">
              自動監測一般／重複行程、全天行程、待辦到期日與專注番茄鐘完成事件
            </p>
          </div>
          <SettingSwitch
            testId="toggle-notifications-enabled"
            checked={settings.enabled}
            onChange={(enabled) => updateNotificationSettings({ enabled })}
            label="啟用排程與待辦通知"
          />
        </div>

        {/* 4.2 Four Delivery Channels */}
        <div className={`py-3 space-y-2.5 ${settings.enabled ? '' : 'opacity-60'}`}>
          <div className="text-[11px] font-extrabold text-[var(--text-muted)] uppercase tracking-wider">
            傳遞通道與提示回饋
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-main)]">
                <LucideIcon name="bell-ring" size={14} className="theme-accent-text" />
                <span>系統推播通知</span>
              </span>
              <SettingSwitch
                testId="toggle-notify-system-push"
                checked={settings.systemPushEnabled}
                onChange={(systemPushEnabled) =>
                  updateNotificationSettings({ systemPushEnabled })
                }
                label="系統推播通知"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-main)]">
                <LucideIcon name="bell-dot" size={14} className="theme-accent-text" />
                <span>應用內提醒橫幅</span>
              </span>
              <SettingSwitch
                testId="toggle-notify-in-app-banner"
                checked={settings.inAppBannerEnabled}
                onChange={(inAppBannerEnabled) =>
                  updateNotificationSettings({ inAppBannerEnabled })
                }
                label="應用內提醒橫幅"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-main)]">
                <LucideIcon name="volume-2" size={14} className="theme-accent-text" />
                <span>提示風鈴音效</span>
              </span>
              <SettingSwitch
                testId="toggle-notify-sound"
                checked={settings.soundEnabled}
                onChange={(soundEnabled) => updateNotificationSettings({ soundEnabled })}
                label="提示風鈴音效"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-main)]">
                <LucideIcon name="vibrate" size={14} className="theme-accent-text" />
                <span>觸覺震動回饋</span>
              </span>
              <SettingSwitch
                testId="toggle-notify-haptic"
                checked={settings.hapticEnabled}
                onChange={(hapticEnabled) => updateNotificationSettings({ hapticEnabled })}
                label="觸覺震動回饋"
              />
            </div>
          </div>
        </div>

        {/* 4.3 Default Lead-Time Multi-Select Pills */}
        <div className={`py-3 space-y-2 ${settings.enabled ? '' : 'opacity-60'}`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-[var(--text-main)]">
              新建行程預設提前提醒（可多選）
            </span>
            <span className="text-[11px] font-semibold theme-accent-deep">
              {settings.defaultReminderMinutes.length === 0
                ? '預設不提醒'
                : `已選 ${settings.defaultReminderMinutes.length} 段`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {REMINDER_LEAD_OPTIONS.map((opt) => {
              const selected = settings.defaultReminderMinutes.includes(opt.minutes);
              return (
                <button
                  key={opt.minutes}
                  type="button"
                  data-testid={`default-reminder-option-${opt.minutes}`}
                  aria-pressed={selected}
                  onClick={() => handleToggleDefaultLead(opt.minutes)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
                    selected
                      ? 'theme-accent-solid'
                      : 'bg-[var(--surface-glass)] border-[var(--border-subtle)] text-[var(--text-main)] hover:border-[var(--border-hover)]'
                  }`}
                >
                  {opt.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        {/* 4.4 All-Day, Task Due & Focus Completion Rules */}
        <div className={`py-3 space-y-3 ${settings.enabled ? '' : 'opacity-60'}`}>
          <div className="text-[11px] font-extrabold text-[var(--text-muted)] uppercase tracking-wider">
            行程、待辦與專注提醒規則
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <LucideIcon name="calendar-clock" size={14} className="theme-accent-text shrink-0" />
              <span className="text-xs font-semibold text-[var(--text-main)]">
                全天行程當日提醒
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 w-full min-[360px]:w-auto justify-between">
              <input
                type="time"
                aria-label="全天行程提醒時間"
                data-testid="input-all-day-reminder-time"
                value={settings.allDayReminderTime}
                disabled={!settings.allDayReminderEnabled}
                onChange={(e) =>
                  updateNotificationSettings({ allDayReminderTime: e.target.value })
                }
                className="px-2 py-1 rounded-lg text-xs font-mono bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)] disabled:opacity-45"
              />
              <SettingSwitch
                testId="toggle-all-day-reminder"
                checked={settings.allDayReminderEnabled}
                onChange={(allDayReminderEnabled) =>
                  updateNotificationSettings({ allDayReminderEnabled })
                }
                label="全天行程當日提醒"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <LucideIcon name="list-todo" size={14} className="theme-accent-text shrink-0" />
              <span className="text-xs font-semibold text-[var(--text-main)]">
                待辦到期日提醒
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 w-full min-[360px]:w-auto justify-between">
              <input
                type="time"
                aria-label="待辦到期日提醒時間"
                data-testid="input-task-due-reminder-time"
                value={settings.taskDueReminderTime}
                disabled={!settings.taskDueReminderEnabled}
                onChange={(e) =>
                  updateNotificationSettings({ taskDueReminderTime: e.target.value })
                }
                className="px-2 py-1 rounded-lg text-xs font-mono bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)] disabled:opacity-45"
              />
              <SettingSwitch
                testId="toggle-task-due-reminder"
                checked={settings.taskDueReminderEnabled}
                onChange={(taskDueReminderEnabled) =>
                  updateNotificationSettings({ taskDueReminderEnabled })
                }
                label="待辦到期日提醒"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <LucideIcon name="timer" size={14} className="theme-accent-text shrink-0" />
              <span className="text-xs font-semibold text-[var(--text-main)]">
                專注番茄鐘完成通知
              </span>
            </div>
            <SettingSwitch
              testId="toggle-focus-complete-notify"
              checked={settings.focusCompleteNotifyEnabled}
              onChange={(focusCompleteNotifyEnabled) =>
                updateNotificationSettings({ focusCompleteNotifyEnabled })
              }
              label="專注番茄鐘完成通知"
            />
          </div>
        </div>

        {/* 4.5 Quiet Hours (DND) */}
        <div className={`pt-3 space-y-2.5 ${settings.enabled ? '' : 'opacity-60'}`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <LucideIcon name="moon" size={14} className="theme-accent-text shrink-0" />
              <span className="text-xs font-bold text-[var(--text-main)]">勿擾時段</span>
              {settings.quietHoursEnabled && overnightQuiet && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold theme-accent-soft border">
                  跨夜區間
                </span>
              )}
            </div>
            <SettingSwitch
              testId="toggle-quiet-hours"
              checked={settings.quietHoursEnabled}
              onChange={(quietHoursEnabled) =>
                updateNotificationSettings({ quietHoursEnabled })
              }
              label="勿擾時段"
            />
          </div>

          <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="quiet-hours-start"
                className="block text-[11px] font-bold text-[var(--text-muted)] mb-1"
              >
                開始時間
              </label>
              <input
                id="quiet-hours-start"
                type="time"
                data-testid="input-quiet-hours-start"
                value={settings.quietHoursStart}
                disabled={!settings.quietHoursEnabled}
                onChange={(e) =>
                  updateNotificationSettings({ quietHoursStart: e.target.value })
                }
                className="w-full min-w-0 px-2.5 py-1.5 rounded-xl text-xs font-mono bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)] disabled:opacity-45"
              />
            </div>
            <div>
              <label
                htmlFor="quiet-hours-end"
                className="block text-[11px] font-bold text-[var(--text-muted)] mb-1"
              >
                結束時間{overnightQuiet ? '（隔日）' : ''}
              </label>
              <input
                id="quiet-hours-end"
                type="time"
                data-testid="input-quiet-hours-end"
                value={settings.quietHoursEnd}
                disabled={!settings.quietHoursEnabled}
                onChange={(e) =>
                  updateNotificationSettings({ quietHoursEnd: e.target.value })
                }
                className="w-full min-w-0 px-2.5 py-1.5 rounded-xl text-xs font-mono bg-[var(--surface-glass)] border border-[var(--border-subtle)] text-[var(--text-main)] disabled:opacity-45"
              />
            </div>
          </div>

          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            勿擾期間自動提醒將改為靜默紀錄於通知中心不打擾；手動測試通知不受勿擾限制。
          </p>
        </div>
      </section>
    </div>
  );
}
