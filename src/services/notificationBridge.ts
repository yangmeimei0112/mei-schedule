import { Capacitor } from '@capacitor/core';
import type {
  NotificationCategory,
  NotificationClickPayload,
  NotificationDeliveryChannel,
  NotificationPermissionState,
  ScheduleEvent,
  ScheduledReminderCandidate
} from '../types/schedule';
import { DEFAULT_NOTIFICATION_SETTINGS } from '../data/seedData';
import { computeUpcomingReminders } from './notificationScheduler';

// ============================================================================
// Unified Five-Platform Notification & Haptics Bridge
// Automatically adapts across Electron (macOS/Windows), Capacitor (iOS/Android),
// and Web / PWA Notification APIs with zero-crash fallback in jsdom/SSR.
// ============================================================================

export type RuntimePlatformKind = 'electron' | 'capacitor-ios' | 'capacitor-android' | 'web';

type SwNotificationOptions = NotificationOptions & { renotify?: boolean };

export interface NotificationEnvironmentInfo {
  runtimePlatform: RuntimePlatformKind;
  permission: NotificationPermissionState;
  isSecureContext: boolean;
  hasServiceWorker: boolean;
  isIosSafariBrowser: boolean;
  supportsAudio: boolean;
  supportsHaptic: boolean;
}

export interface NotificationDeliveryResult {
  delivered: boolean;
  channel: NotificationDeliveryChannel;
  permission: NotificationPermissionState;
  error?: string;
}

export interface InstantNotificationPayload {
  title: string;
  body: string;
  eventId?: string;
  taskId?: string;
  occurrenceDate?: string;
  kind?: NotificationCategory;
  silent?: boolean;
  tag?: string;
}

export interface ReminderToneResult {
  played: boolean;
  supported: boolean;
  reason?: string;
}

export const ANDROID_REMINDER_CHANNEL_ID = 'mei-schedule-reminders';
const NOTIFICATION_ICON_URL = '/pwa-192.png';
const SW_READY_TIMEOUT_MS = 600;
const MANAGED_CAPACITOR_ID_MIN = 100_000_000;
const MANAGED_CAPACITOR_ID_RANGE = 899_000_000;
const MANAGED_CAPACITOR_ID_MAX = MANAGED_CAPACITOR_ID_MIN + MANAGED_CAPACITOR_ID_RANGE;

let androidChannelReady = false;
let reminderAudioCtx: AudioContext | null = null;

export function detectRuntimePlatform(): RuntimePlatformKind {
  if (typeof window !== 'undefined' && window.MeiDesktop?.isElectron) {
    return 'electron';
  }
  try {
    if (Capacitor.isNativePlatform()) {
      const p = Capacitor.getPlatform();
      return p === 'ios' ? 'capacitor-ios' : 'capacitor-android';
    }
  } catch {
    // Ignore in test environments
  }
  return 'web';
}

export function detectIosSafariBrowser(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (detectRuntimePlatform() !== 'web') return false;

  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouchPoints = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  if (!isIosDevice) return false;

  const navWithStandalone = navigator as Navigator & { standalone?: boolean };
  const isStandalone =
    Boolean(navWithStandalone.standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches);

  return !isStandalone;
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  const Ctor = win.AudioContext || win.webkitAudioContext;
  return typeof Ctor === 'function' ? Ctor : null;
}

function buildFocusRelativeUrl(payload: {
  eventId?: string;
  taskId?: string;
  occurrenceDate?: string;
  kind?: string;
}): string {
  const params = new URLSearchParams();
  if (payload.eventId) params.set('focusEvent', payload.eventId);
  if (payload.taskId) params.set('focusTask', payload.taskId);
  if (payload.occurrenceDate) params.set('focusDate', payload.occurrenceDate);
  if (payload.kind) params.set('focusKind', payload.kind);
  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}

function mapCapacitorPermission(display?: string): NotificationPermissionState {
  if (display === 'granted') return 'granted';
  if (display === 'denied') return 'denied';
  if (display === 'prompt' || display === 'prompt-with-rationale') return 'default';
  return 'unsupported';
}

export async function inspectNotificationEnvironment(): Promise<NotificationEnvironmentInfo> {
  const runtimePlatform = detectRuntimePlatform();
  const isSecureContext =
    typeof window !== 'undefined' ? window.isSecureContext !== false : true;
  const hasServiceWorker =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker);
  const isIosSafariBrowser = runtimePlatform === 'web' ? detectIosSafariBrowser() : false;
  const supportsAudio = getAudioContextConstructor() !== null;
  const supportsHaptic =
    runtimePlatform === 'capacitor-ios' ||
    runtimePlatform === 'capacitor-android' ||
    (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function');

  let permission: NotificationPermissionState = 'unsupported';

  if (runtimePlatform === 'electron') {
    permission = 'granted';
  } else if (runtimePlatform === 'capacitor-ios' || runtimePlatform === 'capacitor-android') {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      const res = await LocalNotifications.checkPermissions();
      permission = mapCapacitorPermission(res?.display);
    } catch {
      permission = 'unsupported';
    }
  } else if (typeof window !== 'undefined' && typeof Notification !== 'undefined') {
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

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  const runtime = detectRuntimePlatform();

  if (runtime === 'electron') {
    return 'granted';
  }

  if (runtime === 'capacitor-ios' || runtime === 'capacitor-android') {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      const res = await LocalNotifications.requestPermissions();
      return mapCapacitorPermission(res?.display);
    } catch {
      return 'unsupported';
    }
  }

  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') return 'granted';
    if (result === 'denied') return 'denied';
    return 'default';
  } catch {
    return 'unsupported';
  }
}

async function ensureAndroidNotificationChannel(
  localNotifications: typeof import('@capacitor/local-notifications').LocalNotifications
): Promise<void> {
  if (detectRuntimePlatform() !== 'capacitor-android' || androidChannelReady) return;
  if (typeof localNotifications.createChannel !== 'function') return;
  try {
    await localNotifications.createChannel({
      id: ANDROID_REMINDER_CHANNEL_ID,
      name: '咩時光行程與待辦提醒',
      description: '行程提前提醒、全天行程、待辦到期與專注完成通知',
      importance: 4,
      visibility: 1,
      sound: 'default',
      vibration: true
    });
    androidChannelReady = true;
  } catch {
    // Do not block scheduling if channel creation fails in mocked/older runtimes
  }
}

async function getActiveServiceWorkerRegistration(
  timeoutMs = SW_READY_TIMEOUT_MS
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !navigator.serviceWorker) {
    return null;
  }
  const sw = navigator.serviceWorker;

  try {
    // Check getRegistration() first so environments with zero SW registration never hang on sw.ready
    if (typeof sw.getRegistration === 'function') {
      const existingReg = await sw.getRegistration();
      if (!existingReg) {
        return null;
      }
      if (existingReg.active && typeof existingReg.showNotification === 'function') {
        return existingReg;
      }
      if (!sw.ready) {
        return typeof existingReg.showNotification === 'function' ? existingReg : null;
      }
    }

    if (!sw.ready) return null;

    let timerId: ReturnType<typeof setTimeout> | null = null;
    try {
      const reg = await Promise.race<ServiceWorkerRegistration | null>([
        sw.ready,
        new Promise<null>((resolve) => {
          timerId = setTimeout(() => resolve(null), timeoutMs);
        })
      ]);
      if (reg && typeof reg.showNotification === 'function') {
        return reg;
      }
      return null;
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  } catch {
    return null;
  }
}

export async function sendInstantNotification(
  payload: InstantNotificationPayload
): Promise<NotificationDeliveryResult> {
  const runtime = detectRuntimePlatform();

  if (runtime === 'electron' && window.MeiDesktop?.sendNativeNotification) {
    try {
      const delivered = await window.MeiDesktop.sendNativeNotification({
        title: payload.title,
        body: payload.body,
        eventId: payload.eventId,
        taskId: payload.taskId,
        occurrenceDate: payload.occurrenceDate,
        kind: payload.kind,
        silent: payload.silent,
        tag: payload.tag
      });
      return {
        delivered: Boolean(delivered),
        channel: delivered ? 'electron' : 'in-app-only',
        permission: 'granted',
        error: delivered ? undefined : '桌面系統通知服務暫時無法使用'
      };
    } catch (err) {
      return {
        delivered: false,
        channel: 'in-app-only',
        permission: 'granted',
        error: err instanceof Error ? err.message : '桌面通知呼叫失敗'
      };
    }
  }

  if (runtime === 'capacitor-ios' || runtime === 'capacitor-android') {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      if (typeof LocalNotifications.checkPermissions === 'function') {
        const permRes = await LocalNotifications.checkPermissions();
        const mapped = mapCapacitorPermission(permRes?.display);
        if (mapped === 'denied') {
          return {
            delivered: false,
            channel: 'in-app-only',
            permission: 'denied',
            error: '系統尚未授權本應用程式發送通知'
          };
        }
      }

      await ensureAndroidNotificationChannel(LocalNotifications);
      const instantId = 1 + (Math.floor(Date.now()) % 90_000_000);
      await LocalNotifications.schedule({
        notifications: [
          {
            id: instantId,
            title: payload.title,
            body: payload.body,
            channelId:
              runtime === 'capacitor-android' ? ANDROID_REMINDER_CHANNEL_ID : undefined,
            sound: payload.silent ? undefined : 'default',
            schedule: { at: new Date(Date.now() + 250), allowWhileIdle: true },
            extra: {
              managedBy: 'mei-schedule-instant',
              eventId: payload.eventId,
              taskId: payload.taskId,
              occurrenceDate: payload.occurrenceDate,
              kind: payload.kind
            }
          }
        ]
      });
      return {
        delivered: true,
        channel: 'capacitor',
        permission: 'granted'
      };
    } catch (err) {
      return {
        delivered: false,
        channel: 'in-app-only',
        permission: 'unsupported',
        error: err instanceof Error ? err.message : '原生行動通知送出失敗'
      };
    }
  }

  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return {
      delivered: false,
      channel: 'in-app-only',
      permission: 'unsupported',
      error: '目前瀏覽器不支援系統通知 API'
    };
  }

  const permission: NotificationPermissionState =
    Notification.permission === 'granted' ||
    Notification.permission === 'denied' ||
    Notification.permission === 'default'
      ? Notification.permission
      : 'unsupported';

  if (permission !== 'granted') {
    return {
      delivered: false,
      channel: 'in-app-only',
      permission,
      error: permission === 'denied' ? '瀏覽器已封鎖此網站通知權限' : '尚未授予系統通知權限'
    };
  }

  const clickData = {
    eventId: payload.eventId,
    taskId: payload.taskId,
    occurrenceDate: payload.occurrenceDate,
    kind: payload.kind,
    url: buildFocusRelativeUrl(payload)
  };

  // Prefer ServiceWorkerRegistration.showNotification() for PWA / Android Chrome / iOS Home Screen compatibility
  const swReg = await getActiveServiceWorkerRegistration(SW_READY_TIMEOUT_MS);
  if (swReg) {
    try {
      const swOptions: SwNotificationOptions = {
        body: payload.body,
        icon: NOTIFICATION_ICON_URL,
        badge: NOTIFICATION_ICON_URL,
        tag: payload.tag,
        silent: Boolean(payload.silent),
        renotify: Boolean(payload.tag),
        data: clickData
      };
      await swReg.showNotification(payload.title, swOptions as NotificationOptions);
      return {
        delivered: true,
        channel: 'service-worker',
        permission: 'granted'
      };
    } catch {
      // Fall through to Window Notification constructor fallback
    }
  }

  try {
    const notification = new Notification(payload.title, {
      body: payload.body,
      icon: NOTIFICATION_ICON_URL,
      badge: NOTIFICATION_ICON_URL,
      tag: payload.tag,
      silent: Boolean(payload.silent),
      data: clickData
    });
    notification.onclick = () => {
      try {
        if (typeof window !== 'undefined' && typeof window.focus === 'function') {
          window.focus();
        }
      } catch {
        // Ignore window focus restrictions
      }
      try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent('mei:notification-click', {
              detail: {
                eventId: clickData.eventId,
                taskId: clickData.taskId,
                occurrenceDate: clickData.occurrenceDate,
                kind: clickData.kind
              }
            })
          );
        }
      } catch {
        // Ignore dispatch restrictions
      }
      try {
        if (typeof notification.close === 'function') {
          notification.close();
        }
      } catch {
        // Ignore notification close errors
      }
    };
    return {
      delivered: true,
      channel: 'web-notification',
      permission: 'granted'
    };
  } catch (err) {
    return {
      delivered: false,
      channel: 'in-app-only',
      permission: 'granted',
      error: err instanceof Error ? err.message : '無法建立瀏覽器系統通知'
    };
  }
}

function toManagedCapacitorId(dedupeKey: string): number {
  const positiveHash = Math.abs(hashStringToInt(dedupeKey)) % MANAGED_CAPACITOR_ID_RANGE;
  return MANAGED_CAPACITOR_ID_MIN + positiveHash;
}

/**
 * Synchronizes future reminder candidates to native Capacitor local notifications:
 * 1. Cancels previously managed MeiSchedule schedules via getPending() + cancel()
 * 2. Ensures Android High-Importance channel exists before scheduling
 * 3. Schedules all future (fireAtMs > now) candidates with allowWhileIdle: true
 */
export async function syncNativeScheduledReminders(
  candidates: ScheduledReminderCandidate[],
  options?: { soundEnabled?: boolean }
): Promise<number> {
  const nowMs = Date.now();
  const futureCandidates = candidates.filter((c) => c.fireAtMs > nowMs);
  const runtime = detectRuntimePlatform();

  if (runtime !== 'capacitor-ios' && runtime !== 'capacitor-android') {
    return futureCandidates.length;
  }

  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');

    if (typeof LocalNotifications.getPending === 'function') {
      const pending = await LocalNotifications.getPending();
      const managedPending = (pending?.notifications || []).filter((n) => {
        const extra = n.extra as { managedBy?: unknown } | undefined;
        if (extra?.managedBy === 'mei-schedule') return true;
        return (
          typeof n.id === 'number' &&
          n.id >= MANAGED_CAPACITOR_ID_MIN &&
          n.id <= MANAGED_CAPACITOR_ID_MAX
        );
      });
      if (managedPending.length > 0 && typeof LocalNotifications.cancel === 'function') {
        await LocalNotifications.cancel({
          notifications: managedPending.map((n) => ({ id: n.id }))
        });
      }
    }

    if (futureCandidates.length === 0) return 0;

    await ensureAndroidNotificationChannel(LocalNotifications);

    const usedIds = new Set<number>();
    const notifications = futureCandidates.map((c) => {
      let id = toManagedCapacitorId(c.dedupeKey);
      while (usedIds.has(id)) {
        id = id + 1 > MANAGED_CAPACITOR_ID_MAX ? MANAGED_CAPACITOR_ID_MIN : id + 1;
      }
      usedIds.add(id);

      return {
        id,
        title: c.title,
        body: c.body,
        channelId:
          runtime === 'capacitor-android' ? ANDROID_REMINDER_CHANNEL_ID : undefined,
        sound: options?.soundEnabled === false ? undefined : 'default',
        schedule: { at: new Date(c.fireAtMs), allowWhileIdle: true },
        extra: {
          managedBy: 'mei-schedule',
          dedupeKey: c.dedupeKey,
          eventId: c.eventId,
          taskId: c.taskId,
          occurrenceDate: c.occurrenceDate,
          kind: c.kind
        }
      };
    });

    await LocalNotifications.schedule({ notifications });
    return notifications.length;
  } catch {
    return 0;
  }
}

export async function clearNativeManagedReminders(): Promise<void> {
  await syncNativeScheduledReminders([]);
}

/**
 * Backward-compatible alias retained for legacy callers.
 */
export async function scheduleUpcomingEventReminders(events: ScheduleEvent[]): Promise<number> {
  const candidates = computeUpcomingReminders({
    events,
    tasks: [],
    settings: DEFAULT_NOTIFICATION_SETTINGS,
    horizonHours: 24,
    includePastGraceMs: 0
  });
  return syncNativeScheduledReminders(candidates);
}

/**
 * Subscribes to Capacitor local notification tap events for in-app navigation.
 */
export function subscribeCapacitorNotificationClicks(
  cb: (payload: NotificationClickPayload) => void
): () => void {
  const runtime = detectRuntimePlatform();
  if (runtime !== 'capacitor-ios' && runtime !== 'capacitor-android') {
    return () => {};
  }

  let disposed = false;
  let removeHandle: (() => Promise<void> | void) | null = null;

  void import('@capacitor/local-notifications')
    .then(async ({ LocalNotifications }) => {
      if (disposed || typeof LocalNotifications.addListener !== 'function') return;
      const handle = await LocalNotifications.addListener(
        'localNotificationActionPerformed',
        (action) => {
          const extra = (action?.notification?.extra || {}) as Record<string, unknown>;
          cb({
            eventId: typeof extra.eventId === 'string' ? extra.eventId : undefined,
            taskId: typeof extra.taskId === 'string' ? extra.taskId : undefined,
            occurrenceDate:
              typeof extra.occurrenceDate === 'string' ? extra.occurrenceDate : undefined,
            kind: typeof extra.kind === 'string' ? extra.kind : undefined
          });
        }
      );
      if (disposed) {
        await handle.remove();
      } else {
        removeHandle = () => handle.remove();
      }
    })
    .catch(() => {
      // Ignore listener setup errors on unsupported environments
    });

  return () => {
    disposed = true;
    if (removeHandle) {
      void removeHandle();
      removeHandle = null;
    }
  };
}

/**
 * Plays a gentle two-tone chime (G5 -> C6) via a lazy AudioContext,
 * distinct from FocusSession 4-note chord and safe to call alongside music streams.
 */
export function playReminderTone(): ReminderToneResult {
  const AudioCtxCtor = getAudioContextConstructor();
  if (!AudioCtxCtor) {
    return { played: false, supported: false, reason: 'audio-unavailable' };
  }

  try {
    if (!reminderAudioCtx || reminderAudioCtx.state === 'closed') {
      reminderAudioCtx = new AudioCtxCtor();
    }
    const ctx = reminderAudioCtx;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const notes: Array<{ freq: number; offset: number; duration: number }> = [
      { freq: 783.99, offset: 0, duration: 0.18 },    // G5
      { freq: 1046.5, offset: 0.13, duration: 0.28 }  // C6
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.offset);
      gain.gain.setValueAtTime(0.0001, now + note.offset);
      gain.gain.linearRampToValueAtTime(0.075, now + note.offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.offset + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.offset);
      osc.stop(now + note.offset + note.duration + 0.02);
    }

    return { played: true, supported: true };
  } catch {
    return { played: false, supported: true, reason: 'audio-blocked' };
  }
}

/**
 * Separate reminder/diagnostic haptic trigger so swipe gesture tests spying on
 * triggerLightHaptic() are never affected by notification alerts.
 */
export async function triggerReminderHaptic(): Promise<boolean> {
  const runtime = detectRuntimePlatform();
  if (runtime === 'capacitor-ios' || runtime === 'capacitor-android') {
    try {
      const { Haptics, ImpactStyle } = await import('@capacitor/haptics');
      await Haptics.impact({ style: ImpactStyle.Medium });
      return true;
    } catch {
      // Fall through to web vibrate
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      const res = navigator.vibrate([18, 40, 24]);
      return res !== false;
    } catch {
      return false;
    }
  }
  return false;
}

export async function triggerLightHaptic(): Promise<void> {
  const runtime = detectRuntimePlatform();
  if (runtime === 'capacitor-ios' || runtime === 'capacitor-android') {
    try {
      const { Haptics, ImpactStyle } = await import('@capacitor/haptics');
      await Haptics.impact({ style: ImpactStyle.Light });
      return;
    } catch {
      // Fall through to web vibrate
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(12);
    } catch {
      // Ignore restricted vibration environments
    }
  }
}

export function __resetNotificationBridgeForTests(): void {
  androidChannelReady = false;
  if (reminderAudioCtx) {
    try {
      if (typeof reminderAudioCtx.close === 'function') {
        void reminderAudioCtx.close().catch(() => {});
      }
    } catch {
      // Ignore close failure in mocked audio contexts
    }
    reminderAudioCtx = null;
  }
}

export const THEME_SURFACE_COLORS: Record<
  'sky-glass' | 'minimal-linear' | 'warm-journal',
  { light: string; dark: string }
> = {
  'sky-glass': { light: '#F4F9FF', dark: '#080E1A' },
  'minimal-linear': { light: '#FFFFFF', dark: '#0B0D12' },
  'warm-journal': { light: '#FAF6F0', dark: '#1C1917' }
};

export function resolveThemeSurfaceColor(
  resolvedColorMode: 'light' | 'dark',
  designTheme: 'sky-glass' | 'minimal-linear' | 'warm-journal' = 'sky-glass'
): string {
  const palette = THEME_SURFACE_COLORS[designTheme] || THEME_SURFACE_COLORS['sky-glass'];
  return palette[resolvedColorMode];
}

export function applyThemeMetaSync(
  resolvedColorMode: 'light' | 'dark',
  designTheme: 'sky-glass' | 'minimal-linear' | 'warm-journal' = 'sky-glass'
): void {
  if (typeof document === 'undefined') return;
  const surfaceHex = resolveThemeSurfaceColor(resolvedColorMode, designTheme);
  let meta = document.getElementById('mei-theme-color-meta') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
  }
  if (!meta) {
    meta = document.createElement('meta');
    meta.id = 'mei-theme-color-meta';
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  if (meta.hasAttribute('media')) {
    meta.removeAttribute('media');
  }
  if (meta.getAttribute('content') !== surfaceHex) {
    meta.setAttribute('content', surfaceHex);
  }
}

export async function syncNativeStatusBar(
  resolvedColorMode: 'light' | 'dark',
  designTheme: 'sky-glass' | 'minimal-linear' | 'warm-journal' = 'sky-glass'
): Promise<void> {
  applyThemeMetaSync(resolvedColorMode, designTheme);

  const runtime = detectRuntimePlatform();
  if (runtime === 'capacitor-ios' || runtime === 'capacitor-android') {
    try {
      const { StatusBar, Style } = await import('@capacitor/status-bar');
      await StatusBar.setOverlaysWebView({ overlay: true });
      await StatusBar.setStyle({
        style: resolvedColorMode === 'dark' ? Style.Dark : Style.Light
      });
    } catch {
      // Ignore on unsupported platforms
    }
  }
}

function hashStringToInt(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  return hash || 1;
}
