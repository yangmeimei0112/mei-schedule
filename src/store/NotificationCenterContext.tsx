import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import type {
  NotificationCategory,
  NotificationClickPayload,
  NotificationDeliveryChannel,
  NotificationDiagnosticCheck,
  NotificationDiagnosticReport,
  NotificationHistoryItem,
  NotificationPermissionState,
  NotificationSettings,
  ScheduledReminderCandidate,
  SnoozedReminderItem
} from '../types/schedule';
import { normalizeNotificationSettings } from '../data/seedData';
import { toLocalDateKey } from '../services/recurrenceEngine';
import {
  DEFAULT_REMINDER_GRACE_WINDOW_MS,
  broadcastNotificationEvent,
  claimReminderFiredLock,
  clearFiredReminderLocks,
  collectDueReminders,
  computeUpcomingReminders,
  isWithinQuietHours,
  subscribeNotificationBroadcast
} from '../services/notificationScheduler';
import {
  clearNativeManagedReminders,
  detectIosSafariBrowser,
  detectRuntimePlatform,
  inspectNotificationEnvironment,
  playReminderTone,
  requestNotificationPermission,
  sendInstantNotification,
  subscribeCapacitorNotificationClicks,
  syncNativeScheduledReminders,
  triggerReminderHaptic,
  type NotificationDeliveryResult,
  type NotificationEnvironmentInfo,
  type RuntimePlatformKind
} from '../services/notificationBridge';
import { useScheduleStore } from './useScheduleStore';

// ============================================================================
// Isolated Notification Center & Five-Platform Reminder Orchestrator
// - Decoupled from ScheduleStoreContext so 15s polling, 1s test countdown,
//   and unread badge updates NEVER re-render the main calendar views.
// - Automatically suppressed on Electron #/tray route.
// - Purges local notification history, snoozes, fired locks & native schedules
//   on account sign-out / cross-account switch (AGENTS.md Rule 3).
// ============================================================================

export const NOTIFICATION_HISTORY_STORAGE_KEY = 'mei_schedule_notification_history_v1';
export const NOTIFICATION_SNOOZES_STORAGE_KEY = 'mei_schedule_snoozes_v1';
export const MAX_NOTIFICATION_HISTORY_ITEMS = 50;
const SCHEDULER_POLL_INTERVAL_MS = 15_000;
const STORAGE_BACKSTOP_SUPPRESS_MS = 250;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface DispatchNotificationInput {
  kind: NotificationCategory;
  title: string;
  body: string;
  eventId?: string;
  taskId?: string;
  occurrenceDate?: string;
  dedupeKey?: string;
  tag?: string;
  bypassQuietHours?: boolean;
  skipTone?: boolean;
  skipHaptic?: boolean;
}

export interface DispatchNotificationResult {
  delivery: NotificationDeliveryResult;
  item: NotificationHistoryItem | null;
  tonePlayed: boolean;
  toneSupported: boolean;
  hapticTriggered: boolean;
  suppressedByQuietHours: boolean;
}

export type SnoozeTargetInput = Pick<
  NotificationHistoryItem,
  'kind' | 'title' | 'body' | 'eventId' | 'taskId' | 'occurrenceDate'
>;

export interface NotificationCenterContextValue {
  settings: NotificationSettings;
  updateNotificationSettings: (patch: Partial<NotificationSettings>) => void;
  environment: NotificationEnvironmentInfo;
  refreshEnvironment: () => Promise<NotificationEnvironmentInfo>;
  requestPermission: () => Promise<NotificationPermissionState>;
  history: NotificationHistoryItem[];
  unreadCount: number;
  snoozes: SnoozedReminderItem[];
  activeAlert: NotificationHistoryItem | null;
  dismissActiveAlert: () => void;
  popoverOpen: boolean;
  setPopoverOpen: (open: boolean) => void;
  togglePopover: () => void;
  isQuietHoursNow: boolean;
  nextUpcomingReminder: ScheduledReminderCandidate | null;
  upcomingCount: number;
  dispatchNotification: (
    input: DispatchNotificationInput
  ) => Promise<DispatchNotificationResult>;
  runImmediateTest: () => Promise<NotificationDiagnosticReport>;
  startDelayedTest: (seconds?: number) => void;
  cancelDelayedTest: () => void;
  testCountdownSeconds: number | null;
  lastDiagnostic: NotificationDiagnosticReport | null;
  snoozeAlert: (item: SnoozeTargetInput, minutes: number) => void;
  cancelSnooze: (snoozeId: string) => void;
  markRead: (id: string) => void;
  markAllRead: () => void;
  clearHistory: () => void;
  jumpToNotificationTarget: (target: NotificationClickPayload) => void;
}

const NotificationCenterContext = createContext<NotificationCenterContextValue | null>(null);

function createLocalId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildInitialEnvironmentSync(): NotificationEnvironmentInfo {
  const runtimePlatform = detectRuntimePlatform();
  const isSecureContext =
    typeof window !== 'undefined' ? window.isSecureContext !== false : true;
  const hasServiceWorker =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker);
  const isIosSafariBrowser = runtimePlatform === 'web' ? detectIosSafariBrowser() : false;
  const win =
    typeof window !== 'undefined'
      ? (window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown })
      : null;
  const supportsAudio = Boolean(
    win && (typeof win.AudioContext === 'function' || typeof win.webkitAudioContext === 'function')
  );
  const supportsHaptic =
    runtimePlatform === 'capacitor-ios' ||
    runtimePlatform === 'capacitor-android' ||
    (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function');

  let permission: NotificationPermissionState = 'unsupported';
  if (runtimePlatform === 'electron') {
    permission = 'granted';
  } else if (runtimePlatform === 'web' && typeof Notification !== 'undefined') {
    const raw = Notification.permission;
    permission =
      raw === 'granted' || raw === 'denied' || raw === 'default' ? raw : 'unsupported';
  }

  return {
    runtimePlatform,
    permission,
    isSecureContext,
    hasServiceWorker,
    isIosSafariBrowser,
    supportsAudio,
    supportsHaptic
  };
}

const VALID_NOTIFICATION_CATEGORIES = new Set<NotificationCategory>([
  'event',
  'all-day',
  'task',
  'focus',
  'test'
]);

const VALID_DELIVERY_CHANNELS = new Set<NotificationDeliveryChannel>([
  'electron',
  'capacitor',
  'service-worker',
  'web-notification',
  'in-app-only'
]);

export function sanitizeNotificationHistory(raw: unknown): NotificationHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const sanitized: NotificationHistoryItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    if (
      typeof candidate.id !== 'string' ||
      candidate.id.length === 0 ||
      typeof candidate.title !== 'string' ||
      typeof candidate.createdAt !== 'string'
    ) {
      continue;
    }
    const kind: NotificationCategory =
      typeof candidate.kind === 'string' &&
      VALID_NOTIFICATION_CATEGORIES.has(candidate.kind as NotificationCategory)
        ? (candidate.kind as NotificationCategory)
        : 'event';
    const deliveryChannel =
      typeof candidate.deliveryChannel === 'string' &&
      VALID_DELIVERY_CHANNELS.has(candidate.deliveryChannel as NotificationDeliveryChannel)
        ? (candidate.deliveryChannel as NotificationDeliveryChannel)
        : undefined;

    sanitized.push({
      id: candidate.id,
      dedupeKey: typeof candidate.dedupeKey === 'string' ? candidate.dedupeKey : candidate.id,
      kind,
      title: candidate.title,
      body: typeof candidate.body === 'string' ? candidate.body : '',
      eventId: typeof candidate.eventId === 'string' ? candidate.eventId : undefined,
      taskId: typeof candidate.taskId === 'string' ? candidate.taskId : undefined,
      occurrenceDate:
        typeof candidate.occurrenceDate === 'string' ? candidate.occurrenceDate : undefined,
      createdAt: candidate.createdAt,
      read: Boolean(candidate.read),
      suppressedByQuietHours: candidate.suppressedByQuietHours ? true : undefined,
      deliveryChannel
    });
    if (sanitized.length >= MAX_NOTIFICATION_HISTORY_ITEMS) break;
  }
  return sanitized;
}

export function sanitizeSnoozedReminders(
  raw: unknown,
  nowMs = Date.now()
): SnoozedReminderItem[] {
  if (!Array.isArray(raw)) return [];
  const sanitized: SnoozedReminderItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    if (
      typeof candidate.id !== 'string' ||
      candidate.id.length === 0 ||
      typeof candidate.title !== 'string' ||
      typeof candidate.fireAtMs !== 'number' ||
      !Number.isFinite(candidate.fireAtMs) ||
      candidate.fireAtMs < nowMs - DEFAULT_REMINDER_GRACE_WINDOW_MS
    ) {
      continue;
    }
    const kind: NotificationCategory =
      typeof candidate.kind === 'string' &&
      VALID_NOTIFICATION_CATEGORIES.has(candidate.kind as NotificationCategory)
        ? (candidate.kind as NotificationCategory)
        : 'event';
    const safeMinutes =
      typeof candidate.snoozeMinutes === 'number' &&
      Number.isFinite(candidate.snoozeMinutes) &&
      candidate.snoozeMinutes >= 1
        ? Math.round(candidate.snoozeMinutes)
        : 5;

    sanitized.push({
      id: candidate.id,
      kind,
      title: candidate.title,
      body: typeof candidate.body === 'string' ? candidate.body : '',
      eventId: typeof candidate.eventId === 'string' ? candidate.eventId : undefined,
      taskId: typeof candidate.taskId === 'string' ? candidate.taskId : undefined,
      occurrenceDate:
        typeof candidate.occurrenceDate === 'string' ? candidate.occurrenceDate : undefined,
      fireAtMs: candidate.fireAtMs,
      snoozeMinutes: safeMinutes
    });
  }
  return sanitized.sort((a, b) => a.fireAtMs - b.fireAtMs);
}

function areHistoryListsEqual(
  a: NotificationHistoryItem[],
  b: NotificationHistoryItem[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.dedupeKey !== y.dedupeKey ||
      x.kind !== y.kind ||
      x.title !== y.title ||
      x.body !== y.body ||
      x.eventId !== y.eventId ||
      x.taskId !== y.taskId ||
      x.occurrenceDate !== y.occurrenceDate ||
      x.createdAt !== y.createdAt ||
      x.read !== y.read ||
      Boolean(x.suppressedByQuietHours) !== Boolean(y.suppressedByQuietHours) ||
      x.deliveryChannel !== y.deliveryChannel
    ) {
      return false;
    }
  }
  return true;
}

function areSnoozeListsEqual(a: SnoozedReminderItem[], b: SnoozedReminderItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.kind !== y.kind ||
      x.title !== y.title ||
      x.body !== y.body ||
      x.eventId !== y.eventId ||
      x.taskId !== y.taskId ||
      x.occurrenceDate !== y.occurrenceDate ||
      x.fireAtMs !== y.fireAtMs ||
      x.snoozeMinutes !== y.snoozeMinutes
    ) {
      return false;
    }
  }
  return true;
}

function parseStoredHistoryJson(raw: string | null): NotificationHistoryItem[] {
  if (!raw) return [];
  try {
    return sanitizeNotificationHistory(JSON.parse(raw));
  } catch {
    return [];
  }
}

function readStoredHistory(): NotificationHistoryItem[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    return parseStoredHistoryJson(window.localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY));
  } catch {
    return [];
  }
}

function writeStoredHistory(items: NotificationHistoryItem[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      NOTIFICATION_HISTORY_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_NOTIFICATION_HISTORY_ITEMS))
    );
  } catch {
    // Ignore quota or restricted storage errors
  }
}

function parseStoredSnoozesJson(raw: string | null): SnoozedReminderItem[] {
  if (!raw) return [];
  try {
    return sanitizeSnoozedReminders(JSON.parse(raw));
  } catch {
    return [];
  }
}

function readStoredSnoozes(): SnoozedReminderItem[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    return parseStoredSnoozesJson(window.localStorage.getItem(NOTIFICATION_SNOOZES_STORAGE_KEY));
  } catch {
    return [];
  }
}

function writeStoredSnoozes(items: SnoozedReminderItem[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(NOTIFICATION_SNOOZES_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore quota or restricted storage errors
  }
}

function getPlatformDisplayLabel(
  runtimePlatform: RuntimePlatformKind,
  isIosSafariBrowser: boolean
): string {
  if (runtimePlatform === 'electron') return 'Electron 桌面版';
  if (runtimePlatform === 'capacitor-ios') return 'iOS 原生 App';
  if (runtimePlatform === 'capacitor-android') return 'Android 原生 App';
  if (isIosSafariBrowser) return 'iOS Safari 瀏覽器（非主畫面模式）';
  return 'Web / PWA 瀏覽器';
}

function buildDiagnosticReport(params: {
  mode: 'immediate' | 'delayed-5s';
  env: NotificationEnvironmentInfo;
  settings: NotificationSettings;
  delivery: NotificationDeliveryResult;
  tonePlayed: boolean;
  toneSupported: boolean;
  hapticTriggered: boolean;
}): NotificationDiagnosticReport {
  const { mode, env, settings, delivery, tonePlayed, toneSupported, hapticTriggered } = params;
  const platformLabel = getPlatformDisplayLabel(env.runtimePlatform, env.isIosSafariBrowser);

  // Check 1: Runtime Environment & Permission
  let permissionCheck: NotificationDiagnosticCheck;
  if (env.permission === 'granted') {
    permissionCheck = {
      id: 'permission',
      label: '執行環境與通知權限',
      status: 'pass',
      detail:
        env.runtimePlatform === 'web'
          ? `${platformLabel}已授權系統通知（分頁開啟或 PWA 背景皆可推播；完全關閉瀏覽器時將於下次開啟 90 秒容錯窗內補發並保留於通知中心）`
          : `${platformLabel}已授權系統通知（支援背景與鎖屏推播）`
    };
  } else if (env.permission === 'default') {
    permissionCheck = {
      id: 'permission',
      label: '執行環境與通知權限',
      status: 'warn',
      detail: `${platformLabel}尚未授予系統通知權限，請點擊「開啟系統通知權限」並選擇允許`
    };
  } else if (env.permission === 'denied') {
    permissionCheck = {
      id: 'permission',
      label: '執行環境與通知權限',
      status: 'fail',
      detail: `${platformLabel}已封鎖通知權限，目前將自動改以應用內提醒橫幅呈現`
    };
  } else {
    permissionCheck = {
      id: 'permission',
      label: '執行環境與通知權限',
      status: 'fail',
      detail: env.isIosSafariBrowser
        ? '偵測到 iOS Safari 一般分頁模式，需先「加入主畫面」才支援系統推播；目前改用應用內橫幅'
        : `${platformLabel}不支援系統通知 API，已自動啟用應用內提醒橫幅退路`
    };
  }

  // Check 2: System / Service Worker Native Push
  let nativePushCheck: NotificationDiagnosticCheck;
  if (delivery.delivered) {
    let channelDetail = '已送出系統推播通知';
    if (delivery.channel === 'service-worker') {
      channelDetail = '已透過 Service Worker 推播送出系統通知（支援點擊聚焦返回行程）';
    } else if (delivery.channel === 'web-notification') {
      channelDetail = '已透過瀏覽器原生 Notification API 送出系統通知';
    } else if (delivery.channel === 'electron') {
      channelDetail = '已透過 Electron 原生通知送出（支援點擊喚醒主視窗）';
    } else if (delivery.channel === 'capacitor') {
      channelDetail = '已透過行動裝置原生本地通知通道送出';
    }
    nativePushCheck = {
      id: 'native-push',
      label: '系統或 Service Worker 原生推播',
      status: 'pass',
      detail: channelDetail
    };
  } else if (!settings.systemPushEnabled) {
    nativePushCheck = {
      id: 'native-push',
      label: '系統或 Service Worker 原生推播',
      status: 'warn',
      detail: '目前設定中已停用「系統推播通知」，本次測試僅顯示應用內提醒橫幅'
    };
  } else if (env.permission === 'default') {
    nativePushCheck = {
      id: 'native-push',
      label: '系統或 Service Worker 原生推播',
      status: 'warn',
      detail: '尚未完成通知授權，本次改以僅應用內橫幅送達'
    };
  } else {
    nativePushCheck = {
      id: 'native-push',
      label: '系統或 Service Worker 原生推播',
      status: 'fail',
      detail: delivery.error
        ? `系統推播未送出（${delivery.error}），已自動降級為僅應用內橫幅`
        : '目前無法送出系統推播，已降級為僅應用內橫幅'
    };
  }

  // Check 3: Audio Tone & Haptic Feedback
  const audioPart = !settings.soundEnabled
    ? '提示音效已關閉'
    : tonePlayed
      ? '柔和提示風鈴已播放'
      : !toneSupported
        ? '此環境未提供音效介面'
        : '音效受瀏覽器自動播放規則限制';

  const hapticPart = !settings.hapticEnabled
    ? '觸覺震動已關閉'
    : hapticTriggered
      ? '觸覺震動已觸發'
      : !env.supportsHaptic
        ? '此裝置不支援震動回饋'
        : '裝置未回應震動';

  const audioHapticCheck: NotificationDiagnosticCheck = {
    id: 'audio-haptic',
    label: '提示音效與觸覺震動',
    status: tonePlayed || hapticTriggered ? 'pass' : 'warn',
    detail: `${audioPart}；${hapticPart}`
  };

  // Check 4: In-App Banner & Notification Center
  const inAppBannerCheck: NotificationDiagnosticCheck = settings.inAppBannerEnabled
    ? {
        id: 'in-app-banner',
        label: '應用內提醒橫幅與延後按鈕',
        status: 'pass',
        detail: '已顯示頂部應用內提醒橫幅（含延後 5 分／15 分操作）並同步寫入通知中心紀錄'
      }
    : {
        id: 'in-app-banner',
        label: '應用內提醒橫幅與延後按鈕',
        status: 'warn',
        detail:
          '目前設定已關閉「應用內提醒橫幅」，本次手動測試仍強制顯示橫幅，自動提醒時將僅寫入通知中心紀錄'
      };

  const checks: NotificationDiagnosticCheck[] = [
    permissionCheck,
    nativePushCheck,
    audioHapticCheck,
    inAppBannerCheck
  ];

  const guidanceSteps: string[] = [];
  if (env.isIosSafariBrowser) {
    guidanceSteps.push('點擊 Safari 工具列的「分享」按鈕，向下捲動並選擇「加入主畫面」。');
    guidanceSteps.push('關閉一般瀏覽器分頁，改從手機桌面上的「咩時光」圖示重新開啟。');
    guidanceSteps.push('回到設定的「通知與提醒」分頁，點擊「開啟系統通知權限」並選擇允許。');
  } else if (env.permission === 'denied') {
    guidanceSteps.push('點擊瀏覽器網址列左側的網站資訊／鎖頭圖示，開啟「網站設定」。');
    guidanceSteps.push('將「通知」權限改為「允許」，並確認作業系統未將瀏覽器設為勿擾或靜音。');
    guidanceSteps.push('重新整理頁面後，再次點擊「立即測試通知」確認所有通道正常。');
  } else if (env.permission === 'default') {
    guidanceSteps.push('點擊上方「開啟系統通知權限」按鈕，並在彈出對話框中點選「允許」。');
    guidanceSteps.push('完成授權後再次測試，即可同時驗證系統推播與背景送達能力。');
  } else if (env.permission === 'unsupported') {
    guidanceSteps.push('目前環境未開放系統原生通知 API，建議改用新版 Chrome、Edge、主畫面 PWA 或桌面版。');
    guidanceSteps.push('在未支援系統推播的環境下，應用內提醒橫幅與通知中心仍會完整運作。');
  } else if (!delivery.delivered && !settings.systemPushEnabled) {
    guidanceSteps.push('請先開啟下方「系統推播通知」開關，再重新執行測試通知。');
  } else if (!delivery.delivered && delivery.error) {
    guidanceSteps.push('請確認作業系統未開啟全機專注或勿擾模式，並重新整理頁面後再次測試。');
  }

  if (!settings.enabled) {
    guidanceSteps.push('目前「啟用排程與待辦通知」總開關為關閉狀態，如需自動提醒請先將總開關切回開啟。');
  }

  if (!settings.inAppBannerEnabled) {
    guidanceSteps.push(
      '目前設定中已關閉「應用內提醒橫幅」，若希望自動提醒到達時同步於頁頂顯示互動橫幅與延後按鈕，請將該開關切回開啟。'
    );
  }

  let overallStatus: NotificationDiagnosticReport['overallStatus'] = 'partial';
  if (
    permissionCheck.status === 'pass' &&
    nativePushCheck.status === 'pass' &&
    inAppBannerCheck.status === 'pass'
  ) {
    overallStatus = 'pass';
  } else if (permissionCheck.status === 'fail' || nativePushCheck.status === 'fail') {
    overallStatus = 'blocked';
  }

  return {
    mode,
    executedAt: new Date().toISOString(),
    runtimePlatform: env.runtimePlatform,
    overallStatus,
    checks,
    guidanceSteps
  };
}

function isSameEnvironmentInfo(
  a: NotificationEnvironmentInfo,
  b: NotificationEnvironmentInfo
): boolean {
  return (
    a.runtimePlatform === b.runtimePlatform &&
    a.permission === b.permission &&
    a.isSecureContext === b.isSecureContext &&
    a.hasServiceWorker === b.hasServiceWorker &&
    a.isIosSafariBrowser === b.isIosSafariBrowser &&
    a.supportsAudio === b.supportsAudio &&
    a.supportsHaptic === b.supportsHaptic
  );
}

export function NotificationCenterProvider({ children }: { children: React.ReactNode }) {
  const {
    hydrated,
    currentMember,
    events,
    tasks,
    preferences,
    selectedDate,
    activeModal,
    settingsTab,
    updatePreferences,
    setSelectedDate,
    selectEvent,
    setInboxDrawerOpen,
    openModal,
    closeModal,
    showToast
  } = useScheduleStore();

  const isTrayRoute =
    typeof window !== 'undefined' && window.location.hash.startsWith('#/tray');

  const settings = useMemo<NotificationSettings>(
    () => normalizeNotificationSettings(preferences.notificationSettings),
    [preferences.notificationSettings]
  );

  const [environment, setEnvironment] = useState<NotificationEnvironmentInfo>(
    buildInitialEnvironmentSync
  );
  const [history, setHistory] = useState<NotificationHistoryItem[]>(() =>
    isTrayRoute ? [] : readStoredHistory()
  );
  const [snoozes, setSnoozes] = useState<SnoozedReminderItem[]>(() =>
    isTrayRoute ? [] : readStoredSnoozes()
  );
  const [activeAlert, setActiveAlert] = useState<NotificationHistoryItem | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [testCountdownSeconds, setTestCountdownSeconds] = useState<number | null>(null);
  const [lastDiagnostic, setLastDiagnostic] = useState<NotificationDiagnosticReport | null>(null);
  const [isQuietHoursNow, setIsQuietHoursNow] = useState<boolean>(() =>
    isWithinQuietHours(new Date(), settings)
  );
  const [nextUpcomingReminder, setNextUpcomingReminder] =
    useState<ScheduledReminderCandidate | null>(null);
  const [upcomingCount, setUpcomingCount] = useState<number>(0);

  // Refs to keep scheduler callbacks stable without recreating intervals on every state change
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const historyRef = useRef<NotificationHistoryItem[]>(history);
  const snoozesRef = useRef<SnoozedReminderItem[]>(snoozes);
  const environmentRef = useRef(environment);
  environmentRef.current = environment;
  const selectedDateRef = useRef(selectedDate);
  selectedDateRef.current = selectedDate;

  const delayedIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const delayedTargetMsRef = useRef<number | null>(null);
  const delayedVisibilityCleanupRef = useRef<(() => void) | null>(null);
  const consumedUrlFocusRef = useRef(false);
  const prevOwnerIdRef = useRef<string>(currentMember?.uid || 'local-guest');
  const lastLocalHistoryWriteAtRef = useRef<number>(0);
  const lastLocalSnoozesWriteAtRef = useRef<number>(0);
  const lastInlineHistorySyncAtRef = useRef<number>(0);
  const lastInlineSnoozesSyncAtRef = useRef<number>(0);

  const unreadCount = useMemo(
    () => history.reduce((acc, item) => (item.read ? acc : acc + 1), 0),
    [history]
  );

  const commitHistory = useCallback(
    (
      computeNext: (prev: NotificationHistoryItem[]) => NotificationHistoryItem[],
      options: { persist?: boolean; broadcast?: boolean } = {}
    ): NotificationHistoryItem[] => {
      const prev = historyRef.current;
      const next = computeNext(prev);
      if (next === prev) {
        return prev;
      }
      const bounded = next.slice(0, MAX_NOTIFICATION_HISTORY_ITEMS);
      const nowMs = Date.now();
      historyRef.current = bounded;
      lastLocalHistoryWriteAtRef.current = nowMs;
      setHistory(bounded);
      if (options.persist !== false) {
        writeStoredHistory(bounded);
      }
      if (options.broadcast !== false) {
        broadcastNotificationEvent({
          type: 'HISTORY_UPDATED',
          updatedAtMs: nowMs,
          history: bounded
        });
      }
      return bounded;
    },
    []
  );

  const commitSnoozes = useCallback(
    (
      computeNext: (prev: SnoozedReminderItem[]) => SnoozedReminderItem[],
      options: { persist?: boolean; broadcast?: boolean } = {}
    ): SnoozedReminderItem[] => {
      const prev = snoozesRef.current;
      const next = computeNext(prev);
      if (next === prev) {
        return prev;
      }
      const nowMs = Date.now();
      snoozesRef.current = next;
      lastLocalSnoozesWriteAtRef.current = nowMs;
      setSnoozes(next);
      if (options.persist !== false) {
        writeStoredSnoozes(next);
      }
      if (options.broadcast !== false) {
        broadcastNotificationEvent({
          type: 'SNOOZES_UPDATED',
          updatedAtMs: nowMs,
          snoozes: next
        });
      }
      return next;
    },
    []
  );

  const updateNotificationSettings = useCallback(
    (patch: Partial<NotificationSettings>) => {
      const next = normalizeNotificationSettings({
        ...settingsRef.current,
        ...patch
      });
      updatePreferences({ notificationSettings: next });
    },
    [updatePreferences]
  );

  const refreshEnvironment = useCallback(async (): Promise<NotificationEnvironmentInfo> => {
    const nextEnv = await inspectNotificationEnvironment();
    if (!isSameEnvironmentInfo(environmentRef.current, nextEnv)) {
      environmentRef.current = nextEnv;
      setEnvironment(nextEnv);
    }
    return nextEnv;
  }, []);

  const requestPermission = useCallback(async (): Promise<NotificationPermissionState> => {
    const perm = await requestNotificationPermission();
    await refreshEnvironment();
    return perm;
  }, [refreshEnvironment]);

  const dismissActiveAlert = useCallback(() => {
    setActiveAlert(null);
  }, []);

  const togglePopover = useCallback(() => {
    setPopoverOpen((prev) => !prev);
  }, []);

  const cancelDelayedTest = useCallback(() => {
    if (delayedIntervalRef.current !== null) {
      clearInterval(delayedIntervalRef.current);
      delayedIntervalRef.current = null;
    }
    if (delayedVisibilityCleanupRef.current !== null) {
      delayedVisibilityCleanupRef.current();
      delayedVisibilityCleanupRef.current = null;
    }
    delayedTargetMsRef.current = null;
    setTestCountdownSeconds(null);
  }, []);

  const markRead = useCallback(
    (id: string) => {
      commitHistory((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          if (item.id === id && !item.read) {
            changed = true;
            return { ...item, read: true };
          }
          return item;
        });
        return changed ? next : prev;
      });
    },
    [commitHistory]
  );

  const markAllRead = useCallback(() => {
    commitHistory((prev) => {
      if (prev.length === 0 || prev.every((item) => item.read)) return prev;
      return prev.map((item) => (item.read ? item : { ...item, read: true }));
    });
  }, [commitHistory]);

  const clearHistory = useCallback(() => {
    setActiveAlert(null);
    commitHistory((prev) => (prev.length === 0 ? prev : []));
  }, [commitHistory]);

  const cancelSnooze = useCallback(
    (snoozeId: string) => {
      commitSnoozes((prev) => {
        const next = prev.filter((s) => s.id !== snoozeId);
        return next.length === prev.length ? prev : next;
      });
    },
    [commitSnoozes]
  );

  const snoozeAlert = useCallback(
    (item: SnoozeTargetInput, minutes: number) => {
      const safeMinutes = Math.max(1, Math.round(minutes));
      const newSnooze: SnoozedReminderItem = {
        id: createLocalId('snooze'),
        kind: item.kind,
        title: item.title,
        body: item.body,
        eventId: item.eventId,
        taskId: item.taskId,
        occurrenceDate: item.occurrenceDate,
        fireAtMs: Date.now() + safeMinutes * 60_000,
        snoozeMinutes: safeMinutes
      };

      commitSnoozes((prev) => [...prev, newSnooze].sort((a, b) => a.fireAtMs - b.fireAtMs));
      setActiveAlert(null);
      showToast(`已延後 ${safeMinutes} 分鐘再次提醒`, { icon: 'alarm-clock' });
    },
    [commitSnoozes, showToast]
  );

  const jumpToNotificationTarget = useCallback(
    (target: NotificationClickPayload) => {
      setPopoverOpen(false);
      setActiveAlert(null);

      if (target.eventId) {
        closeModal();
        const foundEvent = eventsRef.current.find((e) => e.id === target.eventId);
        let targetDate =
          target.occurrenceDate && DATE_KEY_PATTERN.test(target.occurrenceDate)
            ? target.occurrenceDate
            : undefined;
        if (!targetDate && foundEvent) {
          const parsed = new Date(foundEvent.startAt);
          if (!Number.isNaN(parsed.getTime())) {
            targetDate = toLocalDateKey(parsed);
          }
        }
        const resolvedDate = targetDate || selectedDateRef.current;
        setSelectedDate(resolvedDate);
        selectEvent(target.eventId, resolvedDate);
        return;
      }

      if (target.taskId) {
        closeModal();
        if (target.occurrenceDate && DATE_KEY_PATTERN.test(target.occurrenceDate)) {
          setSelectedDate(target.occurrenceDate);
        }
        setInboxDrawerOpen(true);
        return;
      }

      if (target.kind === 'focus') {
        openModal('focus');
      }
    },
    [closeModal, openModal, selectEvent, setInboxDrawerOpen, setSelectedDate]
  );

  const dispatchNotification = useCallback(
    async (input: DispatchNotificationInput): Promise<DispatchNotificationResult> => {
      const curSettings = settingsRef.current;
      const isManualBypass = Boolean(input.bypassQuietHours);

      // Respect global disable & focus-specific toggle for automatic notifications
      if (!isManualBypass) {
        if (!curSettings.enabled) {
          return {
            delivery: {
              delivered: false,
              channel: 'in-app-only',
              permission: environmentRef.current.permission
            },
            item: null,
            tonePlayed: false,
            toneSupported: environmentRef.current.supportsAudio,
            hapticTriggered: false,
            suppressedByQuietHours: false
          };
        }
        if (input.kind === 'focus' && !curSettings.focusCompleteNotifyEnabled) {
          return {
            delivery: {
              delivered: false,
              channel: 'in-app-only',
              permission: environmentRef.current.permission
            },
            item: null,
            tonePlayed: false,
            toneSupported: environmentRef.current.supportsAudio,
            hapticTriggered: false,
            suppressedByQuietHours: false
          };
        }
      }

      const now = new Date();
      const suppressedByQuietHours = !isManualBypass && isWithinQuietHours(now, curSettings);
      const dedupeKey =
        input.dedupeKey || `${input.kind}:${input.eventId || input.taskId || 'instant'}:${now.getTime()}`;

      let delivery: NotificationDeliveryResult = {
        delivered: false,
        channel: 'in-app-only',
        permission: environmentRef.current.permission
      };
      let tonePlayed = false;
      let toneSupported = environmentRef.current.supportsAudio;
      let hapticTriggered = false;

      if (!suppressedByQuietHours) {
        if (curSettings.systemPushEnabled) {
          delivery = await sendInstantNotification({
            title: input.title,
            body: input.body,
            eventId: input.eventId,
            taskId: input.taskId,
            occurrenceDate: input.occurrenceDate,
            kind: input.kind,
            silent: !curSettings.soundEnabled,
            tag: input.tag || dedupeKey
          });
        } else {
          delivery = {
            delivered: false,
            channel: 'in-app-only',
            permission: environmentRef.current.permission,
            error: '目前在設定中關閉了系統推播通知'
          };
        }

        if (curSettings.soundEnabled && !input.skipTone) {
          const toneRes = playReminderTone();
          tonePlayed = toneRes.played;
          toneSupported = toneRes.supported;
        }

        if (curSettings.hapticEnabled && !input.skipHaptic) {
          hapticTriggered = await triggerReminderHaptic();
        }
      }

      const historyItem: NotificationHistoryItem = {
        id: createLocalId('notif'),
        dedupeKey,
        kind: input.kind,
        title: input.title,
        body: input.body,
        eventId: input.eventId,
        taskId: input.taskId,
        occurrenceDate: input.occurrenceDate,
        createdAt: now.toISOString(),
        read: false,
        suppressedByQuietHours: suppressedByQuietHours || undefined,
        deliveryChannel: delivery.channel
      };

      commitHistory((prev) => [historyItem, ...prev].slice(0, MAX_NOTIFICATION_HISTORY_ITEMS));

      if (!suppressedByQuietHours && (curSettings.inAppBannerEnabled || isManualBypass)) {
        setActiveAlert(historyItem);
      }

      return {
        delivery,
        item: historyItem,
        tonePlayed,
        toneSupported,
        hapticTriggered,
        suppressedByQuietHours
      };
    },
    [commitHistory]
  );

  const executeDiagnosticTest = useCallback(
    async (mode: 'immediate' | 'delayed-5s'): Promise<NotificationDiagnosticReport> => {
      let env = await refreshEnvironment();
      if (mode === 'immediate' && env.permission === 'default') {
        await requestNotificationPermission();
        env = await refreshEnvironment();
      }

      const result = await dispatchNotification({
        kind: 'test',
        title: mode === 'immediate' ? '咩時光測試通知' : '咩時光背景延遲測試通知',
        body:
          mode === 'immediate'
            ? '如果您看到這則通知，代表咩時光的通知通道與提醒橫幅運作正常。'
            : '5 秒後背景延遲測試已準時送達，背景通知通道運作正常。',
        tag: `mei-schedule-test-${mode}`,
        bypassQuietHours: true
      });

      const report = buildDiagnosticReport({
        mode,
        env,
        settings: settingsRef.current,
        delivery: result.delivery,
        tonePlayed: result.tonePlayed,
        toneSupported: result.toneSupported,
        hapticTriggered: result.hapticTriggered
      });

      setLastDiagnostic(report);
      return report;
    },
    [dispatchNotification, refreshEnvironment]
  );

  const runImmediateTest = useCallback(async (): Promise<NotificationDiagnosticReport> => {
    return executeDiagnosticTest('immediate');
  }, [executeDiagnosticTest]);

  const startDelayedTest = useCallback(
    (seconds = 5) => {
      cancelDelayedTest();
      const totalSeconds = Math.max(1, Math.min(60, Math.round(seconds)));
      const targetMs = Date.now() + totalSeconds * 1000;
      delayedTargetMsRef.current = targetMs;
      setTestCountdownSeconds(totalSeconds);

      // Request permission inside user click gesture if still default so background test succeeds
      if (environmentRef.current.permission === 'default') {
        void requestPermission();
      }

      const tick = () => {
        const activeTarget = delayedTargetMsRef.current;
        if (activeTarget === null) return;
        const remainingMs = activeTarget - Date.now();
        if (remainingMs <= 0) {
          cancelDelayedTest();
          void executeDiagnosticTest('delayed-5s');
          return;
        }
        const nextRemaining = Math.max(1, Math.ceil(remainingMs / 1000));
        setTestCountdownSeconds((prev) => (prev === nextRemaining ? prev : nextRemaining));
      };

      delayedIntervalRef.current = setInterval(tick, 1000);

      if (typeof document !== 'undefined') {
        const onVisibilityChange = () => {
          if (document.visibilityState !== 'hidden') {
            tick();
          }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        delayedVisibilityCleanupRef.current = () => {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        };
      }
    },
    [cancelDelayedTest, executeDiagnosticTest, requestPermission]
  );

  const runSchedulerCheck = useCallback(() => {
    if (isTrayRoute) return;

    const nowMs = Date.now();
    const curSettings = settingsRef.current;
    const quietNow = isWithinQuietHours(new Date(nowMs), curSettings);
    setIsQuietHoursNow((prev) => (prev === quietNow ? prev : quietNow));

    // Prune stale expired snoozes older than grace window
    const currentSnoozes = snoozesRef.current;
    const freshSnoozes = currentSnoozes.filter(
      (s) => s.fireAtMs >= nowMs - DEFAULT_REMINDER_GRACE_WINDOW_MS
    );
    if (freshSnoozes.length !== currentSnoozes.length) {
      commitSnoozes(() => freshSnoozes, { persist: true, broadcast: false });
    }

    if (!curSettings.enabled) {
      setNextUpcomingReminder((prev) => (prev === null ? prev : null));
      setUpcomingCount((prev) => (prev === 0 ? prev : 0));
      return;
    }

    const candidates = computeUpcomingReminders({
      events: eventsRef.current,
      tasks: tasksRef.current,
      settings: curSettings,
      snoozes: freshSnoozes,
      nowMs,
      horizonHours: 24,
      includePastGraceMs: DEFAULT_REMINDER_GRACE_WINDOW_MS
    });

    const futureCandidates = candidates.filter((c) => c.fireAtMs > nowMs);
    const nextCandidate = futureCandidates[0] ?? null;
    setUpcomingCount((prev) => (prev === futureCandidates.length ? prev : futureCandidates.length));
    setNextUpcomingReminder((prev) => {
      if (prev === null && nextCandidate === null) return prev;
      if (
        prev &&
        nextCandidate &&
        prev.dedupeKey === nextCandidate.dedupeKey &&
        prev.fireAtMs === nextCandidate.fireAtMs
      ) {
        return prev;
      }
      return nextCandidate;
    });

    const due = collectDueReminders(candidates, nowMs, DEFAULT_REMINDER_GRACE_WINDOW_MS);
    if (due.length === 0) return;

    const consumedSnoozeIds = new Set<string>();
    for (const candidate of due) {
      if (!claimReminderFiredLock(candidate.dedupeKey, nowMs)) {
        continue;
      }
      if (candidate.snoozeId) {
        consumedSnoozeIds.add(candidate.snoozeId);
      }
      void dispatchNotification({
        kind: candidate.kind,
        title: candidate.title,
        body: candidate.body,
        eventId: candidate.eventId,
        taskId: candidate.taskId,
        occurrenceDate: candidate.occurrenceDate,
        dedupeKey: candidate.dedupeKey
      });
    }

    if (consumedSnoozeIds.size > 0) {
      commitSnoozes((prev) => {
        const next = prev.filter((s) => !consumedSnoozeIds.has(s.id));
        return next.length === prev.length ? prev : next;
      });
    }
  }, [commitSnoozes, dispatchNotification, isTrayRoute]);

  // 1. Initial environment probe & live refresh when entering Notifications settings tab
  useEffect(() => {
    if (isTrayRoute) return;
    let active = true;
    void inspectNotificationEnvironment().then((env) => {
      if (!active) return;
      if (!isSameEnvironmentInfo(environmentRef.current, env)) {
        environmentRef.current = env;
        setEnvironment(env);
      }
    });
    return () => {
      active = false;
    };
  }, [activeModal, isTrayRoute, settingsTab]);

  // 2. Cross-account & sign-out data hygiene (AGENTS.md Rule 3)
  useEffect(() => {
    const nextOwnerId = currentMember?.uid || 'local-guest';
    const prevOwnerId = prevOwnerIdRef.current;
    prevOwnerIdRef.current = nextOwnerId;

    if (prevOwnerId !== 'local-guest' && prevOwnerId !== nextOwnerId) {
      cancelDelayedTest();
      const clearedAtMs = Date.now();
      historyRef.current = [];
      lastLocalHistoryWriteAtRef.current = clearedAtMs;
      setHistory([]);
      snoozesRef.current = [];
      lastLocalSnoozesWriteAtRef.current = clearedAtMs;
      setSnoozes([]);
      setActiveAlert(null);
      setPopoverOpen(false);
      setLastDiagnostic(null);
      setNextUpcomingReminder(null);
      setUpcomingCount(0);

      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          window.localStorage.removeItem(NOTIFICATION_HISTORY_STORAGE_KEY);
          window.localStorage.removeItem(NOTIFICATION_SNOOZES_STORAGE_KEY);
        } catch {
          // Ignore storage error
        }
      }
      clearFiredReminderLocks();
      void clearNativeManagedReminders();
    }
  }, [cancelDelayedTest, currentMember?.uid]);

  // 3. Recompute upcoming reminders & sync Capacitor native schedules whenever data/settings change
  useEffect(() => {
    if (isTrayRoute || !hydrated) return;
    runSchedulerCheck();

    const runtime = detectRuntimePlatform();
    if (runtime === 'capacitor-ios' || runtime === 'capacitor-android') {
      const candidates = computeUpcomingReminders({
        events,
        tasks,
        settings,
        snoozes,
        nowMs: Date.now(),
        horizonHours: 24,
        includePastGraceMs: 0
      });
      void syncNativeScheduledReminders(candidates, {
        soundEnabled: settings.soundEnabled
      });
    }
  }, [events, hydrated, isTrayRoute, runSchedulerCheck, settings, snoozes, tasks]);

  // 4. Foreground 15s scheduler loop + visibilitychange/focus catch-up + cross-tab BroadcastChannel & storage backstop
  useEffect(() => {
    if (isTrayRoute || !hydrated) return;

    const intervalId = setInterval(() => {
      runSchedulerCheck();
    }, SCHEDULER_POLL_INTERVAL_MS);

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      runSchedulerCheck();
    };

    const handleStorageSync = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) {
        return;
      }
      const isClearAll = event.key === null;
      const isHistoryKey = event.key === NOTIFICATION_HISTORY_STORAGE_KEY;
      const isSnoozesKey = event.key === NOTIFICATION_SNOOZES_STORAGE_KEY;
      if (!isClearAll && !isHistoryKey && !isSnoozesKey) {
        return;
      }

      const nowMs = Date.now();

      if (isClearAll || isHistoryKey) {
        const recentHistoryTs = Math.max(
          lastInlineHistorySyncAtRef.current,
          lastLocalHistoryWriteAtRef.current
        );
        const elapsed = nowMs - recentHistoryTs;
        const shouldSuppress =
          !isClearAll && elapsed >= 0 && elapsed < STORAGE_BACKSTOP_SUPPRESS_MS;

        if (!shouldSuppress) {
          const nextHistory =
            isClearAll || event.newValue === null
              ? []
              : parseStoredHistoryJson(event.newValue);
          if (!areHistoryListsEqual(historyRef.current, nextHistory)) {
            historyRef.current = nextHistory;
            setHistory(nextHistory);
          }
        }
      }

      if (isClearAll || isSnoozesKey) {
        const recentSnoozesTs = Math.max(
          lastInlineSnoozesSyncAtRef.current,
          lastLocalSnoozesWriteAtRef.current
        );
        const elapsed = nowMs - recentSnoozesTs;
        const shouldSuppress =
          !isClearAll && elapsed >= 0 && elapsed < STORAGE_BACKSTOP_SUPPRESS_MS;

        if (!shouldSuppress) {
          const nextSnoozes =
            isClearAll || event.newValue === null
              ? []
              : parseStoredSnoozesJson(event.newValue);
          if (!areSnoozeListsEqual(snoozesRef.current, nextSnoozes)) {
            snoozesRef.current = nextSnoozes;
            setSnoozes(nextSnoozes);
          }
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibilityOrFocus);
      window.addEventListener('storage', handleStorageSync);
    }

    const unsubscribeBroadcast = subscribeNotificationBroadcast((msg) => {
      if (msg.type === 'HISTORY_UPDATED') {
        const hasInlineHistory = Array.isArray(msg.history);
        const nextHistory = hasInlineHistory
          ? sanitizeNotificationHistory(msg.history)
          : readStoredHistory();
        if (hasInlineHistory) {
          lastInlineHistorySyncAtRef.current = Date.now();
        }
        if (!areHistoryListsEqual(historyRef.current, nextHistory)) {
          historyRef.current = nextHistory;
          setHistory(nextHistory);
        }
      } else if (msg.type === 'SNOOZES_UPDATED') {
        const hasInlineSnoozes = Array.isArray(msg.snoozes);
        const nextSnoozes = hasInlineSnoozes
          ? sanitizeSnoozedReminders(msg.snoozes)
          : readStoredSnoozes();
        if (hasInlineSnoozes) {
          lastInlineSnoozesSyncAtRef.current = Date.now();
        }
        if (!areSnoozeListsEqual(snoozesRef.current, nextSnoozes)) {
          snoozesRef.current = nextSnoozes;
          setSnoozes(nextSnoozes);
        }
      } else if (msg.type === 'NOTIFICATIONS_CLEARED') {
        const nowMs = Date.now();
        lastInlineHistorySyncAtRef.current = nowMs;
        lastInlineSnoozesSyncAtRef.current = nowMs;
        historyRef.current = [];
        setHistory([]);
        snoozesRef.current = [];
        setSnoozes([]);
        setActiveAlert(null);
      }
    });

    return () => {
      clearInterval(intervalId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleVisibilityOrFocus);
        window.removeEventListener('storage', handleStorageSync);
      }
      unsubscribeBroadcast();
    };
  }, [hydrated, isTrayRoute, runSchedulerCheck]);

  // 5. Five-platform notification click listeners (Service Worker, Web fallback, Electron IPC, Capacitor)
  useEffect(() => {
    if (isTrayRoute) return;

    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as
        | ({ type?: string } & NotificationClickPayload)
        | undefined;
      if (!data || data.type !== 'MEI_NOTIFICATION_CLICK') return;
      jumpToNotificationTarget({
        eventId: data.eventId,
        taskId: data.taskId,
        occurrenceDate: data.occurrenceDate,
        kind: data.kind
      });
    };

    const handleWindowNotificationClick = (event: Event) => {
      const detail = (event as CustomEvent<NotificationClickPayload>).detail;
      if (!detail) return;
      jumpToNotificationTarget({
        eventId: detail.eventId,
        taskId: detail.taskId,
        occurrenceDate: detail.occurrenceDate,
        kind: detail.kind
      });
    };

    const sw =
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? navigator.serviceWorker
        : undefined;
    if (sw && typeof sw.addEventListener === 'function') {
      sw.addEventListener('message', handleSwMessage);
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('mei:notification-click', handleWindowNotificationClick);
    }

    const unsubscribeElectron =
      typeof window !== 'undefined' &&
      typeof window.MeiDesktop?.onNotificationClicked === 'function'
        ? window.MeiDesktop.onNotificationClicked((payload) => {
            jumpToNotificationTarget(payload);
          })
        : () => {};

    const unsubscribeCapacitor = subscribeCapacitorNotificationClicks((payload) => {
      jumpToNotificationTarget(payload);
    });

    return () => {
      if (sw && typeof sw.removeEventListener === 'function') {
        sw.removeEventListener('message', handleSwMessage);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('mei:notification-click', handleWindowNotificationClick);
      }
      unsubscribeElectron();
      unsubscribeCapacitor();
    };
  }, [isTrayRoute, jumpToNotificationTarget]);

  // 6. Cold-start URL focus parameters (?focusEvent / ?focusTask / ?focusDate / ?focusKind)
  // Wait for hydrated === true before consuming, and clean ONLY those 4 params via replaceState
  useEffect(() => {
    if (isTrayRoute || !hydrated || consumedUrlFocusRef.current) return;
    if (typeof window === 'undefined' || !window.location?.search) return;

    const params = new URLSearchParams(window.location.search);
    const focusEvent = params.get('focusEvent') || undefined;
    const focusTask = params.get('focusTask') || undefined;
    const focusDate = params.get('focusDate') || undefined;
    const focusKind = params.get('focusKind') || undefined;

    if (!focusEvent && !focusTask && !focusDate && !focusKind) {
      consumedUrlFocusRef.current = true;
      return;
    }

    consumedUrlFocusRef.current = true;
    params.delete('focusEvent');
    params.delete('focusTask');
    params.delete('focusDate');
    params.delete('focusKind');

    const remainingSearch = params.toString();
    const cleanedUrl = `${window.location.pathname}${remainingSearch ? `?${remainingSearch}` : ''}${window.location.hash || ''}`;
    try {
      window.history.replaceState(window.history.state, '', cleanedUrl);
    } catch {
      // Ignore history API restrictions
    }

    if (focusEvent || focusTask || focusKind) {
      jumpToNotificationTarget({
        eventId: focusEvent,
        taskId: focusTask,
        occurrenceDate: focusDate,
        kind: focusKind
      });
    }
  }, [hydrated, isTrayRoute, jumpToNotificationTarget]);

  // 7. Cleanup delayed test timer and visibility listener on unmount
  useEffect(() => {
    return () => {
      if (delayedIntervalRef.current !== null) {
        clearInterval(delayedIntervalRef.current);
        delayedIntervalRef.current = null;
      }
      if (delayedVisibilityCleanupRef.current !== null) {
        delayedVisibilityCleanupRef.current();
        delayedVisibilityCleanupRef.current = null;
      }
      delayedTargetMsRef.current = null;
    };
  }, []);

  const value = useMemo<NotificationCenterContextValue>(
    () => ({
      settings,
      updateNotificationSettings,
      environment,
      refreshEnvironment,
      requestPermission,
      history,
      unreadCount,
      snoozes,
      activeAlert,
      dismissActiveAlert,
      popoverOpen,
      setPopoverOpen,
      togglePopover,
      isQuietHoursNow,
      nextUpcomingReminder,
      upcomingCount,
      dispatchNotification,
      runImmediateTest,
      startDelayedTest,
      cancelDelayedTest,
      testCountdownSeconds,
      lastDiagnostic,
      snoozeAlert,
      cancelSnooze,
      markRead,
      markAllRead,
      clearHistory,
      jumpToNotificationTarget
    }),
    [
      settings,
      updateNotificationSettings,
      environment,
      refreshEnvironment,
      requestPermission,
      history,
      unreadCount,
      snoozes,
      activeAlert,
      dismissActiveAlert,
      popoverOpen,
      togglePopover,
      isQuietHoursNow,
      nextUpcomingReminder,
      upcomingCount,
      dispatchNotification,
      runImmediateTest,
      startDelayedTest,
      cancelDelayedTest,
      testCountdownSeconds,
      lastDiagnostic,
      snoozeAlert,
      cancelSnooze,
      markRead,
      markAllRead,
      clearHistory,
      jumpToNotificationTarget
    ]
  );

  return (
    <NotificationCenterContext.Provider value={value}>
      {children}
    </NotificationCenterContext.Provider>
  );
}

export function useNotificationCenter(): NotificationCenterContextValue {
  const ctx = useContext(NotificationCenterContext);
  if (!ctx) {
    throw new Error('useNotificationCenter must be used inside <NotificationCenterProvider>');
  }
  return ctx;
}

export function useNotificationCenterOptional(): NotificationCenterContextValue | null {
  return useContext(NotificationCenterContext);
}
