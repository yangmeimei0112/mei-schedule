import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';

const capacitorMocks = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  createChannel: vi.fn(),
  getPending: vi.fn(),
  cancel: vi.fn(),
  schedule: vi.fn(),
  addListener: vi.fn()
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: capacitorMocks
}));

import App from '../App';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  atLocalTime,
  createCleanInitialScheduleState,
  formatLocalDate,
  normalizeNotificationSettings
} from '../data/seedData';
import { resetLocalScheduleDataForOwner } from '../services/localStore';
import * as notificationBridge from '../services/notificationBridge';
import {
  ANDROID_REMINDER_CHANNEL_ID,
  __resetNotificationBridgeForTests,
  inspectNotificationEnvironment,
  playReminderTone,
  sendInstantNotification,
  syncNativeScheduledReminders
} from '../services/notificationBridge';
import {
  FIRED_LOCK_TTL_MS,
  FIRED_REMINDERS_STORAGE_KEY,
  NOTIFICATION_BROADCAST_CHANNEL,
  __resetNotificationSchedulerForTests,
  broadcastNotificationEvent,
  claimReminderFiredLock,
  collectDueReminders,
  computeUpcomingReminders,
  getNotificationBroadcastSenderId,
  isReminderFired,
  isWithinQuietHours,
  subscribeNotificationBroadcast,
  type NotificationBroadcastMessage
} from '../services/notificationScheduler';
import {
  mergeLocalAndCloudOnSignIn,
  preferencesToRow
} from '../services/scheduleSyncService';
import {
  MAX_NOTIFICATION_HISTORY_ITEMS,
  NOTIFICATION_HISTORY_STORAGE_KEY,
  NOTIFICATION_SNOOZES_STORAGE_KEY,
  NotificationCenterProvider,
  sanitizeNotificationHistory,
  useNotificationCenter,
  type NotificationCenterContextValue
} from '../store/NotificationCenterContext';
import { ScheduleProvider, useScheduleStore } from '../store/useScheduleStore';
import {
  BANNER_DISMISS_MIN_PX,
  BANNER_FLICK_MIN_PX,
  BANNER_FLICK_VELOCITY_PX_MS,
  shouldDismissBanner
} from '../utils/useDrawerSwipeGesture';
import type {
  NotificationHistoryItem,
  NotificationSettings,
  ScheduleEvent,
  ScheduleTask,
  ScheduledReminderCandidate,
  SnoozedReminderItem
} from '../types/schedule';

const ORIG_INNER_WIDTH = window.innerWidth;
const ORIG_INNER_HEIGHT = window.innerHeight;
const originalServiceWorkerDesc = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
const originalVibrateDesc = Object.getOwnPropertyDescriptor(navigator, 'vibrate');
const originalUserAgentDesc = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
const originalPlatformDesc = Object.getOwnPropertyDescriptor(navigator, 'platform');
const originalStandaloneDesc = Object.getOwnPropertyDescriptor(navigator, 'standalone');
const originalIsSecureContextDesc = Object.getOwnPropertyDescriptor(window, 'isSecureContext');

function restoreNavigatorAndWindowProps() {
  const restoreProp = (
    target: object,
    key: string,
    desc: PropertyDescriptor | undefined
  ) => {
    if (desc) {
      Object.defineProperty(target, key, desc);
    } else {
      delete (target as Record<string, unknown>)[key];
    }
  };

  restoreProp(navigator, 'serviceWorker', originalServiceWorkerDesc);
  restoreProp(navigator, 'vibrate', originalVibrateDesc);
  restoreProp(navigator, 'userAgent', originalUserAgentDesc);
  restoreProp(navigator, 'platform', originalPlatformDesc);
  restoreProp(navigator, 'standalone', originalStandaloneDesc);
  restoreProp(window, 'isSecureContext', originalIsSecureContextDesc);
  delete window.MeiDesktop;
}

function makeTestEvent(overrides: Partial<ScheduleEvent> = {}): ScheduleEvent {
  const base = new Date(2026, 11, 7, 10, 0, 0, 0);
  const nowIso = base.toISOString();
  return {
    id: 'evt-notif-default',
    calendarId: 'cal-notif-personal',
    creatorId: 'local-guest',
    title: '產品設計同步會議',
    notes: '',
    location: '線上會議室',
    startAt: atLocalTime(base, 0, 10, 0),
    endAt: atLocalTime(base, 0, 11, 0),
    allDay: false,
    colorToken: 'sky',
    categoryTag: '工作',
    priority: 1,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    isFlexible: false,
    status: 'scheduled',
    completedAt: null,
    recurrenceRule: null,
    subtasks: [],
    reminderMinutes: [15],
    externalUid: 'mei-evt-notif-default@meischedule.app',
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides
  };
}

function makeTestTask(overrides: Partial<ScheduleTask> = {}): ScheduleTask {
  const base = new Date(2026, 11, 7, 8, 0, 0, 0);
  const nowIso = base.toISOString();
  return {
    id: 'task-notif-default',
    userId: 'local-guest',
    title: '完成通知系統雙時區測試',
    notes: '',
    estimatedMinutes: 30,
    priority: 1,
    categoryTag: '工程',
    dueDate: formatLocalDate(base, 0),
    completed: false,
    scheduledEventId: null,
    subtasks: [],
    sortOrder: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides
  };
}

function createMockNotificationClass(
  permission: NotificationPermission = 'granted',
  requestPermissionImpl?: () => Promise<NotificationPermission>
) {
  const instances: Array<{ title: string; options?: NotificationOptions }> = [];
  class MockNotification {
    static permission: NotificationPermission = permission;
    static requestPermission = vi.fn(
      requestPermissionImpl || (async () => MockNotification.permission)
    );
    title: string;
    options?: NotificationOptions;
    constructor(title: string, options?: NotificationOptions) {
      this.title = title;
      this.options = options;
      instances.push({ title, options });
    }
  }
  return { MockNotification, instances };
}

function createStubAudioContextClass() {
  const oscillatorFreqs: number[] = [];
  let startCount = 0;
  let stopCount = 0;
  let closed = false;

  class MockAudioContext {
    currentTime = 1.0;
    state: AudioContextState = 'running';
    destination = {};
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn(async () => {
      closed = true;
      this.state = 'closed';
    });
    createOscillator = vi.fn(() => ({
      type: 'sine' as OscillatorType,
      frequency: {
        setValueAtTime: vi.fn((freq: number) => {
          oscillatorFreqs.push(freq);
        })
      },
      connect: vi.fn(),
      start: vi.fn(() => {
        startCount += 1;
      }),
      stop: vi.fn(() => {
        stopCount += 1;
      })
    }));
    createGain = vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn()
      },
      connect: vi.fn()
    }));
  }

  return {
    MockAudioContext,
    getStats: () => ({ oscillatorFreqs, startCount, stopCount, closed })
  };
}

function stubActiveServiceWorker(showNotificationMock = vi.fn().mockResolvedValue(undefined)) {
  const reg = {
    active: { state: 'activated' },
    showNotification: showNotificationMock
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      getRegistration: vi.fn().mockResolvedValue(reg),
      ready: Promise.resolve(reg),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    },
    configurable: true,
    writable: true
  });
  return { reg, showNotificationMock };
}

function buildQuietRangeCoveringNow(now: Date = new Date()): { start: string; end: string } {
  const startH = (now.getHours() + 23) % 24;
  const endH = (now.getHours() + 2) % 24;
  return {
    start: `${String(startH).padStart(2, '0')}:00`,
    end: `${String(endH).padStart(2, '0')}:00`
  };
}

function stubDisplayModeStandalone(isStandalone: boolean) {
  const originalMatchMedia = window.matchMedia;
  return vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
    if (query.toLowerCase().includes('display-mode: standalone')) {
      return {
        matches: isStandalone,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false)
      } as MediaQueryList;
    }
    return originalMatchMedia(query);
  });
}

function setViewport(width: number, height = 844): void {
  Object.defineProperty(window, 'innerWidth', {
    value: width,
    configurable: true,
    writable: true
  });
  Object.defineProperty(window, 'innerHeight', {
    value: height,
    configurable: true,
    writable: true
  });
}

function setReducedMotion(enabled: boolean): void {
  (window as Window & { __TEST_PREFERS_REDUCED_MOTION__?: boolean }).__TEST_PREFERS_REDUCED_MOTION__ =
    enabled;
}

function mockPanelRect(el: HTMLElement, width: number, height: number): void {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({})
  });
}

class DeterministicClock {
  private current: number;
  private spy: ReturnType<typeof vi.spyOn>;

  constructor(startMs = 1_700_000_000_000) {
    this.current = startMs;
    this.spy = vi.spyOn(Date, 'now').mockImplementation(() => this.current);
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    this.current += ms;
  }

  restore(): void {
    this.spy.mockRestore();
  }
}

function swipeTouch(
  el: HTMLElement,
  clock: DeterministicClock,
  opts: {
    startX: number;
    endX: number;
    startY: number;
    endY: number;
    durationMs?: number;
    steps?: number;
    pauseBeforeEndMs?: number;
    release?: boolean;
    cancel?: boolean;
  }
): void {
  const {
    startX,
    endX,
    startY,
    endY,
    durationMs = 420,
    steps = 4,
    pauseBeforeEndMs = 0,
    release = true,
    cancel = false
  } = opts;

  fireEvent.touchStart(el, {
    touches: [{ clientX: startX, clientY: startY }]
  });

  const stepMs = durationMs / Math.max(1, steps);
  for (let i = 1; i <= steps; i++) {
    clock.advance(stepMs);
    const ratio = i / steps;
    const x = Math.round(startX + (endX - startX) * ratio);
    const y = Math.round(startY + (endY - startY) * ratio);
    fireEvent.touchMove(el, {
      touches: [{ clientX: x, clientY: y }]
    });
  }

  if (pauseBeforeEndMs > 0) {
    clock.advance(pauseBeforeEndMs);
  }

  if (cancel) {
    fireEvent.touchCancel(el, {
      changedTouches: [{ clientX: endX, clientY: endY }]
    });
    return;
  }

  if (release) {
    fireEvent.touchEnd(el, {
      changedTouches: [{ clientX: endX, clientY: endY }]
    });
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setViewport(ORIG_INNER_WIDTH, ORIG_INNER_HEIGHT);
  setReducedMotion(false);
  restoreNavigatorAndWindowProps();
  __resetNotificationBridgeForTests();
  __resetNotificationSchedulerForTests();
  capacitorMocks.checkPermissions.mockReset();
  capacitorMocks.requestPermissions.mockReset();
  capacitorMocks.createChannel.mockReset();
  capacitorMocks.getPending.mockReset();
  capacitorMocks.cancel.mockReset();
  capacitorMocks.schedule.mockReset();
  capacitorMocks.addListener.mockReset();
});

describe('MeiSchedule Five-Platform Notification System & Dual-Mode Test Diagnostics', () => {
  // Case 1
  it('1. isWithinQuietHours handles same-day, overnight (22:30-07:30), exact boundaries, equal start/end, and disabled state', () => {
    const overnightSettings: NotificationSettings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      quietHoursEnabled: true,
      quietHoursStart: '22:30',
      quietHoursEnd: '07:30'
    };

    expect(isWithinQuietHours(new Date(2026, 11, 7, 22, 29, 0, 0), overnightSettings)).toBe(false);
    expect(isWithinQuietHours(new Date(2026, 11, 7, 22, 30, 0, 0), overnightSettings)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 8, 2, 15, 0, 0), overnightSettings)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 8, 7, 29, 0, 0), overnightSettings)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 8, 7, 30, 0, 0), overnightSettings)).toBe(false);
    expect(isWithinQuietHours(new Date(2026, 11, 8, 12, 0, 0, 0), overnightSettings)).toBe(false);

    const sameDaySettings: NotificationSettings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      quietHoursEnabled: true,
      quietHoursStart: '13:00',
      quietHoursEnd: '14:00'
    };
    expect(isWithinQuietHours(new Date(2026, 11, 7, 12, 59, 0, 0), sameDaySettings)).toBe(false);
    expect(isWithinQuietHours(new Date(2026, 11, 7, 13, 0, 0, 0), sameDaySettings)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 7, 13, 30, 0, 0), sameDaySettings)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 7, 14, 0, 0, 0), sameDaySettings)).toBe(false);

    const equalBounds: NotificationSettings = {
      ...overnightSettings,
      quietHoursStart: '22:00',
      quietHoursEnd: '22:00'
    };
    expect(isWithinQuietHours(new Date(2026, 11, 7, 22, 0, 0, 0), equalBounds)).toBe(false);

    const disabledSettings: NotificationSettings = {
      ...overnightSettings,
      quietHoursEnabled: false
    };
    expect(isWithinQuietHours(new Date(2026, 11, 7, 23, 0, 0, 0), disabledSettings)).toBe(false);
  });

  // Case 2
  it('2. normalizeNotificationSettings ensures backward compatibility, sanitizes HH:mm, dedupes/sorts offsets, and preserves explicit []', () => {
    expect(normalizeNotificationSettings(undefined)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(normalizeNotificationSettings(null)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);

    const normalized = normalizeNotificationSettings({
      enabled: false,
      defaultReminderMinutes: [60, 15, -5, 15, 0, 99999, 12.5, 5],
      allDayReminderTime: '25:99',
      taskDueReminderTime: ' 08:45 ',
      quietHoursStart: 'invalid',
      quietHoursEnd: '06:15'
    });

    expect(normalized.enabled).toBe(false);
    expect(normalized.systemPushEnabled).toBe(true);
    expect(normalized.defaultReminderMinutes).toEqual([0, 5, 15, 60]);
    expect(normalized.allDayReminderTime).toBe('09:00');
    expect(normalized.taskDueReminderTime).toBe('08:45');
    expect(normalized.quietHoursStart).toBe('22:30');
    expect(normalized.quietHoursEnd).toBe('06:15');

    // Explicit empty array [] must be preserved (meaning user muted defaults)
    const explicitMuted = normalizeNotificationSettings({ defaultReminderMinutes: [] });
    expect(explicitMuted.defaultReminderMinutes).toEqual([]);
  });

  // Case 3
  it('3. computeUpcomingReminders emits multi-offset timed candidates, mutes explicit [], and excludes canceled/completed events', () => {
    const base = new Date(2026, 11, 7, 8, 0, 0, 0);
    const startAt = atLocalTime(base, 0, 11, 0);
    const startMs = Date.parse(startAt);

    const multiEvent = makeTestEvent({
      id: 'evt-multi',
      title: '多段提醒簡報',
      startAt,
      endAt: atLocalTime(base, 0, 12, 0),
      reminderMinutes: [60, 0, 15, 15]
    });
    const mutedEvent = makeTestEvent({
      id: 'evt-muted',
      title: '靜音行程',
      startAt: atLocalTime(base, 0, 13, 0),
      endAt: atLocalTime(base, 0, 14, 0),
      reminderMinutes: []
    });
    const canceledEvent = makeTestEvent({
      id: 'evt-canceled',
      title: '已取消會議',
      startAt: atLocalTime(base, 0, 14, 0),
      endAt: atLocalTime(base, 0, 15, 0),
      status: 'canceled',
      reminderMinutes: [15]
    });
    const completedEvent = makeTestEvent({
      id: 'evt-completed',
      title: '已完成工作塊',
      startAt: atLocalTime(base, 0, 15, 0),
      endAt: atLocalTime(base, 0, 16, 0),
      status: 'completed',
      reminderMinutes: [15]
    });

    const candidates = computeUpcomingReminders({
      events: [multiEvent, mutedEvent, canceledEvent, completedEvent],
      tasks: [],
      settings: DEFAULT_NOTIFICATION_SETTINGS,
      nowMs: base.getTime(),
      horizonHours: 24
    });

    expect(candidates).toHaveLength(3);
    expect(candidates.map((c) => c.leadMinutes)).toEqual([60, 15, 0]);
    expect(candidates.map((c) => c.fireAtMs)).toEqual([
      startMs - 60 * 60_000,
      startMs - 15 * 60_000,
      startMs
    ]);
    expect(candidates.every((c) => c.eventId === 'evt-multi')).toBe(true);
    expect(candidates[2].title).toContain('現在開始');

    // Global disabled flag yields zero candidates
    const disabledCandidates = computeUpcomingReminders({
      events: [multiEvent],
      tasks: [],
      settings: { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false },
      nowMs: base.getTime(),
      horizonHours: 24
    });
    expect(disabledCandidates).toEqual([]);
  });

  // Case 4
  it('4. computeUpcomingReminders expands recurring events (including 1440m 1-day-before boundary), all-day 09:00, incomplete task dueDate, and active snoozes', () => {
    const now = new Date(2026, 11, 7, 8, 30, 0, 0);
    const nowMs = now.getTime();

    const dailyRecur = makeTestEvent({
      id: 'evt-daily',
      title: '每日晨間站會',
      startAt: atLocalTime(now, -1, 10, 0),
      endAt: atLocalTime(now, -1, 10, 30),
      recurrenceRule: { freq: 'daily', interval: 1 },
      reminderMinutes: [15, 1440]
    });

    const allDayEvt = makeTestEvent({
      id: 'evt-allday',
      title: '版本發布檢核日',
      startAt: atLocalTime(now, 0, 0, 0),
      endAt: atLocalTime(now, 0, 23, 59),
      allDay: true,
      reminderMinutes: [15]
    });

    const allDayMutedEvt = makeTestEvent({
      id: 'evt-allday-muted',
      title: '靜音全天行程',
      startAt: atLocalTime(now, 0, 0, 0),
      endAt: atLocalTime(now, 0, 23, 59),
      allDay: true,
      reminderMinutes: []
    });

    const dueTask = makeTestTask({
      id: 'task-due-today',
      title: '提交跨端發布檢核表',
      dueDate: formatLocalDate(now, 0),
      completed: false
    });

    const doneTask = makeTestTask({
      id: 'task-done-today',
      title: '已完成任務不該提醒',
      dueDate: formatLocalDate(now, 0),
      completed: true
    });

    const snoozeFireMs = nowMs + 5 * 60_000;
    const snoozeItem: SnoozedReminderItem = {
      id: 'snooze-1',
      kind: 'event',
      title: '延後測試行程',
      body: '5 分鐘延後提醒',
      eventId: 'evt-snoozed-src',
      occurrenceDate: formatLocalDate(now, 0),
      fireAtMs: snoozeFireMs,
      snoozeMinutes: 5
    };

    const candidates = computeUpcomingReminders({
      events: [dailyRecur, allDayEvt, allDayMutedEvt],
      tasks: [dueTask, doneTask],
      settings: DEFAULT_NOTIFICATION_SETTINGS,
      snoozes: [snoozeItem],
      nowMs,
      horizonHours: 24
    });

    // Recurring event:
    // - today 10:00 -> 15m lead fires today 09:45 (inside [08:30, tomorrow 08:30])
    // - tomorrow 10:00 -> 1440m lead fires today 10:00 (inside window!)
    // - day+2 10:00 -> 1440m lead fires tomorrow 10:00 (outside 24h window)
    const todayKey = formatLocalDate(now, 0);
    const tomorrowKey = formatLocalDate(now, 1);

    const recurToday15m = candidates.find(
      (c) => c.eventId === 'evt-daily' && c.occurrenceDate === todayKey && c.leadMinutes === 15
    );
    const recurTomorrow1440m = candidates.find(
      (c) => c.eventId === 'evt-daily' && c.occurrenceDate === tomorrowKey && c.leadMinutes === 1440
    );
    expect(recurToday15m).toBeDefined();
    expect(recurToday15m?.fireAtMs).toBe(new Date(2026, 11, 7, 9, 45, 0, 0).getTime());
    expect(recurTomorrow1440m).toBeDefined();
    expect(recurTomorrow1440m?.fireAtMs).toBe(new Date(2026, 11, 7, 10, 0, 0, 0).getTime());

    // All-day event at local 09:00; muted all-day excluded
    const allDayCand = candidates.find((c) => c.eventId === 'evt-allday');
    expect(allDayCand).toBeDefined();
    expect(allDayCand?.kind).toBe('all-day');
    expect(allDayCand?.fireAtMs).toBe(new Date(2026, 11, 7, 9, 0, 0, 0).getTime());
    expect(candidates.find((c) => c.eventId === 'evt-allday-muted')).toBeUndefined();

    // Incomplete task dueDate at local 09:00; completed task excluded
    const taskCand = candidates.find((c) => c.taskId === 'task-due-today');
    expect(taskCand).toBeDefined();
    expect(taskCand?.kind).toBe('task');
    expect(taskCand?.fireAtMs).toBe(new Date(2026, 11, 7, 9, 0, 0, 0).getTime());
    expect(candidates.find((c) => c.taskId === 'task-done-today')).toBeUndefined();

    // Active snooze included directly
    const snoozeCand = candidates.find((c) => c.snoozeId === 'snooze-1');
    expect(snoozeCand).toBeDefined();
    expect(snoozeCand?.fireAtMs).toBe(snoozeFireMs);
  });

  // Case 5
  it('5. collectDueReminders enforces 90s grace window and claimReminderFiredLock enforces cross-tab dedupe & 48h TTL pruning', async () => {
    const nowMs = new Date(2026, 11, 7, 10, 0, 0, 0).getTime();
    const candidates: ScheduledReminderCandidate[] = [
      {
        dedupeKey: 'evt:overdue-30s',
        kind: 'event',
        title: '逾期 30 秒',
        body: '應補發',
        fireAtMs: nowMs - 30_000
      },
      {
        dedupeKey: 'evt:overdue-90s-edge',
        kind: 'event',
        title: '逾期剛好 90 秒',
        body: '邊界應補發',
        fireAtMs: nowMs - 90_000
      },
      {
        dedupeKey: 'evt:overdue-120s',
        kind: 'event',
        title: '逾期 120 秒',
        body: '超出容錯窗應略過',
        fireAtMs: nowMs - 120_000
      },
      {
        dedupeKey: 'evt:future-10s',
        kind: 'event',
        title: '未來 10 秒',
        body: '尚未到點',
        fireAtMs: nowMs + 10_000
      }
    ];

    const due = collectDueReminders(candidates, nowMs, 90_000);
    expect(due.map((d) => d.dedupeKey)).toEqual(['evt:overdue-30s', 'evt:overdue-90s-edge']);

    // Pre-populate stale lock older than 48h + valid recent lock in localStorage
    const staleTs = nowMs - FIRED_LOCK_TTL_MS - 60_000;
    const recentTs = nowMs - 3600_000;
    window.localStorage.setItem(
      FIRED_REMINDERS_STORAGE_KEY,
      JSON.stringify({
        'stale:old-key': staleTs,
        'recent:alive-key': recentTs
      })
    );

    const sameTabReceived: NotificationBroadcastMessage[] = [];
    const unsubscribe = subscribeNotificationBroadcast((msg) => {
      sameTabReceived.push(msg);
    });
    const peerTabReceived: NotificationBroadcastMessage[] = [];
    const peerTabChannel = new BroadcastChannel(NOTIFICATION_BROADCAST_CHANNEL);
    peerTabChannel.onmessage = (event: MessageEvent<NotificationBroadcastMessage>) => {
      if (event.data) peerTabReceived.push(event.data);
    };

    try {
      expect(isReminderFired('stale:old-key', nowMs)).toBe(false);
      expect(isReminderFired('recent:alive-key', nowMs)).toBe(true);

      // First claim succeeds, second returns false
      expect(claimReminderFiredLock('evt:overdue-30s', nowMs)).toBe(true);
      expect(claimReminderFiredLock('evt:overdue-30s', nowMs)).toBe(false);

      const persisted = JSON.parse(
        window.localStorage.getItem(FIRED_REMINDERS_STORAGE_KEY) || '{}'
      ) as Record<string, number>;
      expect(persisted['evt:overdue-30s']).toBe(nowMs);
      expect(persisted['recent:alive-key']).toBe(recentTs);
      expect(persisted['stale:old-key']).toBeUndefined();

      // BroadcastChannel propagates REMINDER_FIRED across tabs with current senderId, without same-tab self-echo
      await waitFor(() => {
        expect(
          peerTabReceived.some(
            (m) =>
              m.type === 'REMINDER_FIRED' &&
              m.dedupeKey === 'evt:overdue-30s' &&
              m.senderId === getNotificationBroadcastSenderId()
          )
        ).toBe(true);
      });
      expect(sameTabReceived).toHaveLength(0);
    } finally {
      peerTabChannel.close();
      unsubscribe();
    }
  });

  // Case 6
  it('6. Web/PWA sendInstantNotification prefers SW showNotification (/pwa-192.png), handles SW ready timeout without hanging, and falls back to new Notification', async () => {
    const { MockNotification, instances } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);

    // 6a. Active Service Worker path
    const showNotificationMock = vi.fn().mockResolvedValue(undefined);
    stubActiveServiceWorker(showNotificationMock);

    const swRes = await sendInstantNotification({
      title: 'SW 推播測試',
      body: '透過 Service Worker 傳遞',
      eventId: 'evt-sw-1',
      occurrenceDate: '2026-12-07',
      kind: 'event',
      tag: 'tag-sw-1',
      silent: false
    });

    expect(swRes).toEqual({
      delivered: true,
      channel: 'service-worker',
      permission: 'granted'
    });
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
    expect(showNotificationMock).toHaveBeenCalledWith(
      'SW 推播測試',
      expect.objectContaining({
        body: '透過 Service Worker 傳遞',
        icon: '/pwa-192.png',
        badge: '/pwa-192.png',
        tag: 'tag-sw-1',
        renotify: true,
        silent: false,
        data: expect.objectContaining({
          eventId: 'evt-sw-1',
          occurrenceDate: '2026-12-07',
          kind: 'event',
          url: '/?focusEvent=evt-sw-1&focusDate=2026-12-07&focusKind=event'
        })
      })
    );
    expect(instances).toHaveLength(0);

    // 6b. SW ready never resolves (installing reg without active worker) -> 600ms timeout guard -> falls back cleanly
    vi.useFakeTimers();
    const pendingSwShow = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        getRegistration: vi.fn().mockResolvedValue({
          active: null,
          showNotification: pendingSwShow
        }),
        ready: new Promise<ServiceWorkerRegistration>(() => {})
      },
      configurable: true,
      writable: true
    });

    const timeoutPromise = sendInstantNotification({
      title: '逾時退路測試',
      body: 'SW ready 逾時後應自動退回 Notification API',
      kind: 'test'
    });
    await vi.advanceTimersByTimeAsync(700);
    const timeoutRes = await timeoutPromise;
    vi.useRealTimers();

    expect(pendingSwShow).not.toHaveBeenCalled();
    expect(timeoutRes).toEqual({
      delivered: true,
      channel: 'web-notification',
      permission: 'granted'
    });
    expect(instances).toHaveLength(1);
    expect(instances[0].title).toBe('逾時退路測試');
    expect(instances[0].options?.icon).toBe('/pwa-192.png');
    expect(instances[0].options?.badge).toBe('/pwa-192.png');

    // 6c. No serviceWorker at all -> falls back directly to new Notification
    Object.defineProperty(navigator, 'serviceWorker', {
      value: undefined,
      configurable: true,
      writable: true
    });
    const fallbackRes = await sendInstantNotification({
      title: '純網頁退路測試',
      body: '無 SW 環境',
      kind: 'event'
    });
    expect(fallbackRes.delivered).toBe(true);
    expect(fallbackRes.channel).toBe('web-notification');
    expect(instances).toHaveLength(2);
  });

  // Case 7
  it('7. Electron IPC bridge delivers silent/eventId/kind and Capacitor syncNativeScheduledReminders creates Android channel, cancels managed IDs, and schedules future reminders', async () => {
    // 7a. Electron IPC bridge
    const sendNativeMock = vi.fn().mockResolvedValue(true);
    window.MeiDesktop = {
      isElectron: true,
      platform: 'darwin',
      sendNativeNotification: sendNativeMock,
      toggleTrayWindow: vi.fn().mockResolvedValue(undefined),
      getPlatformInfo: vi.fn().mockResolvedValue({
        platform: 'darwin',
        version: '1.6.4',
        isPackaged: true
      }),
      onQuickCaptureTriggered: vi.fn(() => () => {}),
      onNotificationClicked: vi.fn(() => () => {})
    };

    const elRes = await sendInstantNotification({
      title: '桌面原生提醒',
      body: '15 分鐘後開始',
      eventId: 'evt-electron-42',
      occurrenceDate: '2026-12-07',
      kind: 'event',
      silent: true,
      tag: 'tag-el-42'
    });

    expect(elRes).toEqual({
      delivered: true,
      channel: 'electron',
      permission: 'granted'
    });
    expect(sendNativeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '桌面原生提醒',
        body: '15 分鐘後開始',
        eventId: 'evt-electron-42',
        kind: 'event',
        silent: true,
        tag: 'tag-el-42'
      })
    );

    delete window.MeiDesktop;

    // 7b. Capacitor Android native batch rescheduling
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');

    capacitorMocks.getPending.mockResolvedValue({
      notifications: [
        { id: 100_000_111, extra: { managedBy: 'mei-schedule' } },
        { id: 12345, extra: { managedBy: 'mei-schedule' } },
        { id: 777, extra: { managedBy: 'other-plugin' } }
      ]
    });
    capacitorMocks.cancel.mockResolvedValue(undefined);
    capacitorMocks.createChannel.mockResolvedValue(undefined);
    capacitorMocks.schedule.mockResolvedValue(undefined);

    const nowMs = Date.now();
    const count = await syncNativeScheduledReminders(
      [
        {
          dedupeKey: 'evt:past-item',
          kind: 'event',
          title: '已過期項目',
          body: '不應排入原生未來排程',
          fireAtMs: nowMs - 10_000
        },
        {
          dedupeKey: 'evt:future-item-1',
          kind: 'event',
          title: '未來行程提醒',
          body: '15 分鐘後開始',
          fireAtMs: nowMs + 15 * 60_000,
          eventId: 'evt-cap-1',
          occurrenceDate: '2026-12-07'
        }
      ],
      { soundEnabled: true }
    );

    expect(count).toBe(1);
    expect(capacitorMocks.getPending).toHaveBeenCalledTimes(1);
    // Cancels both mei-schedule managed IDs while preserving third-party ID 777
    expect(capacitorMocks.cancel).toHaveBeenCalledWith({
      notifications: [{ id: 100_000_111 }, { id: 12345 }]
    });
    expect(capacitorMocks.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: ANDROID_REMINDER_CHANNEL_ID,
        importance: 4
      })
    );
    expect(capacitorMocks.schedule).toHaveBeenCalledTimes(1);
    const scheduledArg = capacitorMocks.schedule.mock.calls[0][0] as {
      notifications: Array<{
        channelId?: string;
        schedule: { at: Date; allowWhileIdle?: boolean };
        extra: { managedBy?: string; eventId?: string };
      }>;
    };
    expect(scheduledArg.notifications).toHaveLength(1);
    expect(scheduledArg.notifications[0].channelId).toBe(ANDROID_REMINDER_CHANNEL_ID);
    expect(scheduledArg.notifications[0].schedule.allowWhileIdle).toBe(true);
    expect(scheduledArg.notifications[0].extra.managedBy).toBe('mei-schedule');
    expect(scheduledArg.notifications[0].extra.eventId).toBe('evt-cap-1');
  });

  // Case 8
  it('8. inspectNotificationEnvironment detects iOS Safari non-standalone, Web permission states, jsdom secure context, and playReminderTone degrades gracefully / plays dual-tone chime', async () => {
    // Web denied & jsdom undefined isSecureContext -> treated as true (isSecureContext !== false)
    const { MockNotification: DeniedNotif } = createMockNotificationClass('denied');
    vi.stubGlobal('Notification', DeniedNotif);
    Object.defineProperty(window, 'isSecureContext', {
      value: undefined,
      configurable: true,
      writable: true
    });

    const deniedEnv = await inspectNotificationEnvironment();
    expect(deniedEnv.runtimePlatform).toBe('web');
    expect(deniedEnv.permission).toBe('denied');
    expect(deniedEnv.isSecureContext).toBe(true);
    expect(deniedEnv.isIosSafariBrowser).toBe(false);

    // Web default & granted
    const { MockNotification: DefaultNotif } = createMockNotificationClass('default');
    vi.stubGlobal('Notification', DefaultNotif);
    expect((await inspectNotificationEnvironment()).permission).toBe('default');

    const { MockNotification: GrantedNotif } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', GrantedNotif);
    expect((await inspectNotificationEnvironment()).permission).toBe('granted');

    // iOS Safari non-standalone vs standalone
    stubDisplayModeStandalone(false);
    Object.defineProperty(navigator, 'userAgent', {
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      configurable: true
    });
    Object.defineProperty(navigator, 'standalone', {
      value: false,
      configurable: true
    });
    expect((await inspectNotificationEnvironment()).isIosSafariBrowser).toBe(true);

    Object.defineProperty(navigator, 'standalone', {
      value: true,
      configurable: true
    });
    expect((await inspectNotificationEnvironment()).isIosSafariBrowser).toBe(false);

    // playReminderTone without AudioContext -> graceful no-throw degradation
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    const noAudioRes = playReminderTone();
    expect(noAudioRes).toEqual({
      played: false,
      supported: false,
      reason: 'audio-unavailable'
    });

    // playReminderTone with stubbed AudioContext -> dual-tone G5 -> C6 chime
    const { MockAudioContext, getStats } = createStubAudioContextClass();
    vi.stubGlobal('AudioContext', MockAudioContext);
    const playedRes = playReminderTone();
    expect(playedRes).toEqual({ played: true, supported: true });
    const stats = getStats();
    expect(stats.oscillatorFreqs).toEqual([783.99, 1046.5]);
    expect(stats.startCount).toBe(2);
    expect(stats.stopCount).toBe(2);
  });

  // Case 9
  it('9. preferencesToRow omits notification_settings/auto_wrap_titles (zero PGRST204) and mergeLocalAndCloudOnSignIn preserves local notificationSettings & autoWrapTitles', async () => {
    const uid = 'a0000000-0000-4000-8000-000000000099';
    const base = createCleanInitialScheduleState(uid);
    const customNotifSettings = normalizeNotificationSettings({
      defaultReminderMinutes: [5, 30],
      quietHoursEnabled: true,
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
      allDayReminderTime: '08:30'
    });
    base.preferences.autoWrapTitles = false;
    base.preferences.notificationSettings = customNotifSettings;
    base.preferences.workStartHour = 9;
    base.preferences.updatedAt = '2026-12-06T08:00:00.000Z';

    const row = preferencesToRow(base.preferences);
    expect(Object.keys(row)).toHaveLength(9);
    expect(row).not.toHaveProperty('notification_settings');
    expect(row).not.toHaveProperty('auto_wrap_titles');

    const remoteNewerTs = '2026-12-07T08:00:00.000Z';
    const tableRows: Record<string, Array<Record<string, unknown>>> = {
      mei_schedule_calendars: [
        {
          id: base.snapshot.calendars[0].id,
          owner_id: uid,
          name: base.snapshot.calendars[0].name,
          description: base.snapshot.calendars[0].description,
          color_token: 'sky',
          icon: 'calendar',
          calendar_set: 'personal',
          is_shared: false,
          invite_code: null,
          invite_expires_at: null,
          created_at: remoteNewerTs,
          updated_at: remoteNewerTs
        }
      ],
      mei_schedule_calendar_members: [],
      mei_schedule_events: [],
      mei_schedule_tasks: [],
      mei_schedule_comments: [],
      mei_schedule_focus_sessions: [],
      mei_schedule_user_preferences: [
        {
          user_id: uid,
          design_theme: 'minimal-linear',
          color_mode: 'dark',
          work_start_hour: 8,
          work_end_hour: 19,
          default_event_minutes: 30,
          week_starts_on: 0,
          active_calendar_set: 'all',
          updated_at: remoteNewerTs
        }
      ]
    };

    const mockClient = {
      from: vi.fn((table: string) => {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        const rows = tableRows[table] || [];
        const apply = () => rows.filter((r) => filters.every((f) => f(r)));
        const qb: Record<string, unknown> = {
          select: () => qb,
          eq: (c: string, v: unknown) => {
            filters.push((r) => r[c] === v);
            return qb;
          },
          in: (c: string, vals: unknown[]) => {
            filters.push((r) => vals.includes(r[c]));
            return qb;
          },
          maybeSingle: async () => ({ data: apply()[0] ?? null, error: null }),
          upsert: async () => ({ data: null, error: null }),
          then: (resolve: (val: unknown) => void) => resolve({ data: apply(), error: null })
        };
        return qb;
      })
    } as unknown as SupabaseClient;

    const merged = await mergeLocalAndCloudOnSignIn(
      uid,
      base.snapshot,
      base.preferences,
      [],
      mockClient
    );

    expect(merged.status).toBe('synced');
    // Remote timestamp won for standard synced columns...
    expect(merged.mergedPreferences.designTheme).toBe('minimal-linear');
    expect(merged.mergedPreferences.workStartHour).toBe(8);
    // ...while local-first autoWrapTitles & notificationSettings are preserved intact!
    expect(merged.mergedPreferences.autoWrapTitles).toBe(false);
    expect(merged.mergedPreferences.notificationSettings).toEqual(customNotifSettings);
  });

  // Case 10
  it('10. AppearanceSettingsModal 3-tab navigation defaults to appearance, edits notification offsets/quiet hours, switches to schedule, remounts plan picker ring, and keeps v1.6.4 badge across all 3 tabs', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
    expect(
      await screen.findByTestId('appearance-plan-picker-ring', {}, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(screen.getByTestId('settings-tab-appearance')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('app-version-badge')).toHaveTextContent('v1.6.4');

    // Switch to Notifications tab
    fireEvent.click(screen.getByTestId('settings-tab-notifications'));
    expect(screen.getByTestId('notification-settings-panel')).toBeInTheDocument();
    expect(screen.getByTestId('settings-tab-notifications')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('app-version-badge')).toHaveTextContent('v1.6.4');

    // Modify default reminder offsets & quiet hours
    const opt5 = screen.getByTestId('default-reminder-option-5');
    const opt15 = screen.getByTestId('default-reminder-option-15');
    expect(opt15).toHaveAttribute('aria-pressed', 'true');
    expect(opt5).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(opt5);
    expect(opt5).toHaveAttribute('aria-pressed', 'true');

    const quietToggle = screen.getByTestId('toggle-quiet-hours');
    expect(quietToggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(quietToggle);
    expect(quietToggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.change(screen.getByTestId('input-quiet-hours-start'), {
      target: { value: '23:15' }
    });
    fireEvent.change(screen.getByTestId('input-quiet-hours-end'), {
      target: { value: '06:45' }
    });
    expect(screen.getByTestId('input-quiet-hours-start')).toHaveValue('23:15');
    expect(screen.getByTestId('input-quiet-hours-end')).toHaveValue('06:45');
    expect(screen.getByText('跨夜區間')).toBeInTheDocument();

    // Switch to Schedule tab
    fireEvent.click(screen.getByTestId('settings-tab-schedule'));
    expect(screen.getByTestId('toggle-auto-wrap-titles')).toBeInTheDocument();
    expect(screen.getByTestId('settings-tab-schedule')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('app-version-badge')).toHaveTextContent('v1.6.4');

    // Switch back to Appearance tab -> Plan Picker ring remounts cleanly
    fireEvent.click(screen.getByTestId('settings-tab-appearance'));
    expect(screen.getByTestId('appearance-plan-picker-ring')).toBeInTheDocument();
    expect(screen.getByTestId('app-version-badge')).toHaveTextContent('v1.6.4');
  });

  // Case 11
  it('11. Immediate test notification bypasses active quiet hours, renders 4 diagnostic checks with Service Worker channel, displays InAppReminderBanner, and increments unread badge to 1', async () => {
    const { MockNotification } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);
    const { showNotificationMock } = stubActiveServiceWorker();
    const { MockAudioContext } = createStubAudioContextClass();
    vi.stubGlobal('AudioContext', MockAudioContext);
    Object.defineProperty(navigator, 'vibrate', {
      value: vi.fn().mockReturnValue(true),
      configurable: true,
      writable: true
    });

    // Seed preferences with quiet hours covering current wall-clock time
    const now = new Date();
    const quietRange = buildQuietRangeCoveringNow(now);
    const clean = createCleanInitialScheduleState('local-guest', undefined, now);
    clean.preferences.notificationSettings = normalizeNotificationSettings({
      quietHoursEnabled: true,
      quietHoursStart: quietRange.start,
      quietHoursEnd: quietRange.end
    });
    await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
      broadcast: false
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
    await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-tab-notifications'));

    // Quiet hours indicator is active before test
    await waitFor(() => {
      expect(screen.getByText('勿擾中')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('test-notification-now-btn'));

    const diag = await screen.findByTestId('notification-diagnostic-results', {}, { timeout: 5000 });
    expect(diag).toHaveAttribute('data-overall-status', 'pass');

    const checkPerm = screen.getByTestId('notification-diagnostic-check-permission');
    const checkPush = screen.getByTestId('notification-diagnostic-check-native-push');
    const checkAudio = screen.getByTestId('notification-diagnostic-check-audio-haptic');
    const checkBanner = screen.getByTestId('notification-diagnostic-check-in-app-banner');

    expect(checkPerm).toHaveAttribute('data-check-status', 'pass');
    expect(checkPush).toHaveAttribute('data-check-status', 'pass');
    expect(checkPush).toHaveTextContent('Service Worker');
    expect(checkAudio).toHaveAttribute('data-check-status', 'pass');
    expect(checkBanner).toHaveAttribute('data-check-status', 'pass');

    expect(showNotificationMock).toHaveBeenCalledWith(
      '咩時光測試通知',
      expect.objectContaining({
        icon: '/pwa-192.png',
        badge: '/pwa-192.png'
      })
    );

    expect(screen.getByTestId('in-app-reminder-banner')).toBeInTheDocument();
    expect(screen.getByTestId('in-app-reminder-title')).toHaveTextContent('咩時光測試通知');
    expect(screen.getByTestId('notification-unread-badge')).toHaveTextContent('1');
  });

  // Case 12
  it('12. 5-second delayed background test shows live countdown 5, cancels cleanly midway without firing, and fires delayed diagnostic report + banner on full 5000ms completion', async () => {
    const { MockNotification } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);
    const { showNotificationMock } = stubActiveServiceWorker();

    // Hydrate & lazy-load Settings Modal under REAL timers first so fake-indexeddb never stalls
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });
    fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
    await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-tab-notifications'));
    expect(screen.getByTestId('notification-settings-panel')).toBeInTheDocument();

    // Now switch to fake timers for deterministic countdown assertions
    vi.useFakeTimers();

    // Start delayed test -> shows 5s countdown + cancel button
    fireEvent.click(screen.getByTestId('test-notification-delayed-btn'));
    expect(screen.getByTestId('test-notification-countdown-hint')).toHaveTextContent('5');
    expect(screen.getByTestId('test-notification-cancel-btn')).toBeInTheDocument();

    // Advance 2 seconds -> countdown drops to 3
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByTestId('test-notification-countdown-hint')).toHaveTextContent('3');

    // Cancel midway -> clears countdown & prevents firing even after 5000ms
    fireEvent.click(screen.getByTestId('test-notification-cancel-btn'));
    expect(screen.queryByTestId('test-notification-countdown-hint')).toBeNull();
    expect(screen.queryByTestId('test-notification-cancel-btn')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(showNotificationMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull();
    expect(screen.queryByTestId('notification-diagnostic-results')).toBeNull();

    // Restart delayed test and let full 5000ms elapse
    fireEvent.click(screen.getByTestId('test-notification-delayed-btn'));
    expect(screen.getByTestId('test-notification-countdown-hint')).toHaveTextContent('5');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('test-notification-countdown-hint')).toBeNull();
    const diag = screen.getByTestId('notification-diagnostic-results');
    expect(diag).toHaveTextContent('5 秒背景測試');
    expect(screen.getByTestId('notification-diagnostic-check-permission')).toHaveAttribute(
      'data-check-status',
      'pass'
    );
    expect(screen.getByTestId('notification-diagnostic-check-native-push')).toHaveAttribute(
      'data-check-status',
      'pass'
    );
    expect(screen.getByTestId('notification-diagnostic-check-in-app-banner')).toHaveAttribute(
      'data-check-status',
      'pass'
    );
    expect(screen.getByTestId('in-app-reminder-banner')).toBeInTheDocument();
    expect(screen.getByTestId('in-app-reminder-title')).toHaveTextContent('咩時光背景延遲測試通知');
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
  });

  // Case 13
  it('13. Contextual troubleshooting guidance card renders browser-unblock steps when permission is denied and "加入主畫面" steps on iOS Safari non-standalone', async () => {
    // Scenario A: Notification.permission === 'denied'
    const { MockNotification: DeniedNotif } = createMockNotificationClass('denied');
    vi.stubGlobal('Notification', DeniedNotif);

    const runA = render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });
    fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
    await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-tab-notifications'));

    const statusBadge = screen.getByTestId('notification-permission-status');
    expect(statusBadge).toHaveAttribute('data-permission', 'denied');
    const guidanceCardA = screen.getByTestId('notification-guidance-card');
    expect(guidanceCardA).toHaveTextContent('網站設定');
    expect(guidanceCardA).toHaveTextContent('允許');

    fireEvent.click(screen.getByTestId('test-notification-now-btn'));
    const diagA = await screen.findByTestId('notification-diagnostic-results', {}, { timeout: 5000 });
    expect(diagA).toHaveAttribute('data-overall-status', 'blocked');
    expect(screen.getByTestId('notification-diagnostic-check-permission')).toHaveAttribute(
      'data-check-status',
      'fail'
    );
    expect(screen.getByTestId('notification-diagnostic-check-in-app-banner')).toHaveAttribute(
      'data-check-status',
      'pass'
    );
    runA.unmount();

    // Scenario B: iOS Safari non-standalone browser
    vi.unstubAllGlobals();
    stubDisplayModeStandalone(false);
    Object.defineProperty(navigator, 'userAgent', {
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      configurable: true
    });
    Object.defineProperty(navigator, 'standalone', {
      value: false,
      configurable: true
    });

    const runB = render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });
    fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
    await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-tab-notifications'));

    const guidanceCardB = screen.getByTestId('notification-guidance-card');
    expect(guidanceCardB).toHaveTextContent('加入主畫面');
    expect(guidanceCardB).toHaveTextContent('Safari');
    runB.unmount();
  });

  // Case 14
  it('14. InAppReminderBanner snooze-5m persists to mei_schedule_snoozes_v1 and NotificationCenterPopover supports cancel snooze, mark-all-read, jump-to-event, and clear history', async () => {
    const now = new Date();
    const nowMs = now.getTime();
    const dueEventStart = new Date(nowMs + 15 * 60_000 - 15_000); // 15m reminder due 15s ago (within 90s grace)
    const dueEventEnd = new Date(dueEventStart.getTime() + 45 * 60_000);
    const dueEventId = 'evt-live-reminder-jump';

    const clean = createCleanInitialScheduleState('local-guest', undefined, now);
    clean.snapshot.events.push(
      makeTestEvent({
        id: dueEventId,
        calendarId: clean.snapshot.calendars[0].id,
        title: '即將登場的產品發佈檢視',
        startAt: dueEventStart.toISOString(),
        endAt: dueEventEnd.toISOString(),
        reminderMinutes: [15]
      })
    );
    await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
      broadcast: false
    });

    render(<App />);

    // Scheduler automatically fires due event reminder into InAppReminderBanner & Notification Center
    const banner = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
    expect(within(banner).getByTestId('in-app-reminder-title')).toHaveTextContent(
      '即將登場的產品發佈檢視'
    );
    expect(within(banner).getByTestId('reminder-view-btn')).toBeInTheDocument();
    expect(screen.getByTestId('notification-unread-badge')).toHaveTextContent('1');

    // Snooze 5 minutes -> dismisses banner & persists to mei_schedule_snoozes_v1
    fireEvent.click(within(banner).getByTestId('reminder-snooze-5-btn'));
    await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());

    const storedSnoozes = JSON.parse(
      window.localStorage.getItem(NOTIFICATION_SNOOZES_STORAGE_KEY) || '[]'
    ) as SnoozedReminderItem[];
    expect(storedSnoozes).toHaveLength(1);
    expect(storedSnoozes[0].snoozeMinutes).toBe(5);
    expect(storedSnoozes[0].eventId).toBe(dueEventId);

    // Open NotificationCenterPopover -> shows active snooze + history item
    fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
    const popover = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
    expect(within(popover).getByTestId('notification-snooze-list')).toHaveTextContent(
      '即將登場的產品發佈檢視'
    );

    // Cancel active snooze -> clears snooze list & localStorage
    fireEvent.click(within(popover).getByTestId(`cancel-snooze-btn-${storedSnoozes[0].id}`));
    await waitFor(() => {
      expect(within(popover).queryByTestId('notification-snooze-list')).toBeNull();
    });
    expect(
      JSON.parse(window.localStorage.getItem(NOTIFICATION_SNOOZES_STORAGE_KEY) || '[]')
    ).toHaveLength(0);

    // Mark all read -> clears unread badge
    fireEvent.click(within(popover).getByTestId('notification-mark-all-read-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('notification-unread-badge')).toBeNull();
    });

    // Click event history item -> closes popover and opens EventDetailDrawer for that event
    const storedHistory = JSON.parse(
      window.localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY) || '[]'
    ) as NotificationHistoryItem[];
    expect(storedHistory).toHaveLength(1);
    fireEvent.click(within(popover).getByTestId(`notification-history-item-${storedHistory[0].id}`));

    await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());
    const detailDrawer = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
    expect(within(detailDrawer).getByTestId('event-detail-title-input')).toHaveValue(
      '即將登場的產品發佈檢視'
    );

    // Close drawer, reopen NotificationCenterPopover, and Clear All history
    fireEvent.click(within(detailDrawer).getByTestId('close-event-drawer-btn'));
    await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

    fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
    const popover2 = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
    fireEvent.click(within(popover2).getByTestId('notification-clear-all-btn'));
    expect(within(popover2).getByTestId('notification-empty-state')).toBeInTheDocument();
    expect(
      JSON.parse(window.localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY) || '[]')
    ).toHaveLength(0);
  });

  // Case 15
  it('15. EventDetailDrawer multi-offset reminder pills persist selected offsets, auto-toggle bell off when last pill unchecked, and save [] when muted', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('mobile-quick-add-fab'));
    const drawer = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });

    const bellBtn = within(drawer).getByTestId('event-detail-reminder-bell');
    expect(bellBtn).toHaveAttribute('aria-checked', 'true');
    expect(bellBtn).toHaveTextContent('15m');
    expect(within(drawer).getByTestId('event-reminder-option-15')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Select 5m and 60m -> badge updates to "3 項"
    fireEvent.click(within(drawer).getByTestId('event-reminder-option-5'));
    fireEvent.click(within(drawer).getByTestId('event-reminder-option-60'));
    expect(within(drawer).getByTestId('event-reminder-option-5')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(drawer).getByTestId('event-reminder-option-60')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(bellBtn).toHaveTextContent('3 項');

    // Fill title + local start time and save
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    fireEvent.change(within(drawer).getByTestId('event-detail-title-input'), {
      target: { value: '多段提醒驗證行程' }
    });
    fireEvent.change(within(drawer).getByTestId('event-detail-start-input'), {
      target: { value: `${yyyy}-${mm}-${dd}T15:00` }
    });
    fireEvent.click(within(drawer).getByTestId('event-detail-save-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('event-detail-drawer')).toBeNull();
      expect(screen.getAllByText('多段提醒驗證行程').length).toBeGreaterThan(0);
    });

    // Reopen saved event and verify exact persisted reminderMinutes [5, 15, 60]
    fireEvent.click(screen.getAllByText('多段提醒驗證行程')[0]);
    const editDrawer = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
    expect(within(editDrawer).getByTestId('event-detail-reminder-bell')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(within(editDrawer).getByTestId('event-detail-reminder-bell')).toHaveTextContent('3 項');
    expect(within(editDrawer).getByTestId('event-reminder-option-5')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(editDrawer).getByTestId('event-reminder-option-15')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(editDrawer).getByTestId('event-reminder-option-60')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Uncheck all active pills -> unchecking last active pill auto-toggles bell off
    fireEvent.click(within(editDrawer).getByTestId('event-reminder-option-5'));
    fireEvent.click(within(editDrawer).getByTestId('event-reminder-option-15'));
    expect(within(editDrawer).getByTestId('event-detail-reminder-bell')).toHaveTextContent('1h');
    fireEvent.click(within(editDrawer).getByTestId('event-reminder-option-60'));
    expect(within(editDrawer).getByTestId('event-detail-reminder-bell')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(within(editDrawer).queryByTestId('event-reminder-offsets')).toBeNull();

    // Toggle bell back on, then off -> save -> verify persisted as [] (aria-checked="false")
    fireEvent.click(within(editDrawer).getByTestId('event-detail-reminder-bell'));
    expect(within(editDrawer).getByTestId('event-detail-reminder-bell')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(within(editDrawer).getByTestId('event-detail-reminder-bell'));
    expect(within(editDrawer).getByTestId('event-detail-reminder-bell')).toHaveAttribute(
      'aria-checked',
      'false'
    );

    fireEvent.click(within(editDrawer).getByTestId('event-detail-save-btn'));
    await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

    fireEvent.click(screen.getAllByText('多段提醒驗證行程')[0]);
    const editDrawer2 = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
    expect(within(editDrawer2).getByTestId('event-detail-reminder-bell')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(within(editDrawer2).queryByTestId('event-reminder-offsets')).toBeNull();
  });

  // Case 16
  it('16. Integration: CalendarSyncModal shortcut jumps to notifications tab, CommandPalette executes cmd-test-notification-now, and Focus completion routes through NotificationCenterContext respecting quiet hours', async () => {
    const { MockNotification } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);
    stubActiveServiceWorker();

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    // 16a. CalendarSyncModal -> sync-open-notification-settings-btn jumps directly to notifications tab
    fireEvent.click(screen.getByTestId('open-sync-modal-btn'));
    const syncShortcutBtn = await screen.findByTestId(
      'sync-open-notification-settings-btn',
      {},
      { timeout: 5000 }
    );
    fireEvent.click(syncShortcutBtn);

    expect(await screen.findByTestId('notification-settings-panel', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByTestId('settings-tab-notifications')).toHaveAttribute('aria-selected', 'true');

    // Close settings modal
    fireEvent.click(screen.getByLabelText('關閉外觀設定'));
    await waitFor(() => expect(screen.queryByTestId('appearance-settings-modal')).toBeNull());

    // 16b. CommandPalette (Cmd+K) -> executes cmd-test-notification-now
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const cmdInput = await screen.findByTestId('command-palette-input', {}, { timeout: 5000 });
    fireEvent.change(cmdInput, { target: { value: '測試通知' } });
    fireEvent.click(screen.getByTestId('cmd-test-notification-now'));

    const cmdBanner = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
    expect(within(cmdBanner).getByTestId('in-app-reminder-title')).toHaveTextContent('咩時光測試通知');
    fireEvent.click(within(cmdBanner).getByTestId('reminder-dismiss-btn'));
    await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());

    // 16c. Enable quiet hours covering current wall-clock time, then complete Focus Pomodoro
    const quietRange = buildQuietRangeCoveringNow(new Date());
    fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
    await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('settings-tab-notifications'));
    fireEvent.click(screen.getByTestId('toggle-quiet-hours'));
    fireEvent.change(screen.getByTestId('input-quiet-hours-start'), {
      target: { value: quietRange.start }
    });
    fireEvent.change(screen.getByTestId('input-quiet-hours-end'), {
      target: { value: quietRange.end }
    });
    fireEvent.click(screen.getByLabelText('關閉外觀設定'));
    await waitFor(() => expect(screen.queryByTestId('appearance-settings-modal')).toBeNull());

    fireEvent.click(screen.getByTestId('open-focus-modal-btn'));
    await screen.findByTestId('focus-timer-modal', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('focus-complete-record-btn'));
    await waitFor(() => expect(screen.queryByTestId('focus-timer-modal')).toBeNull());

    // Focus completion is silently recorded in history with kind='focus' & suppressedByQuietHours=true, with NO popup banner
    await waitFor(() => {
      const history = JSON.parse(
        window.localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY) || '[]'
      ) as NotificationHistoryItem[];
      const focusItem = history.find((item) => item.kind === 'focus');
      expect(focusItem).toBeDefined();
      expect(focusItem?.title).toBe('專注計時完成');
      expect(focusItem?.suppressedByQuietHours).toBe(true);
    });
    expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull();
  });

  // Case 17
  it('17. shouldDismissBanner thresholds & NotificationCenterPopover 390px drag-handle downward swipe with sibling backdrop opacity sync', async () => {
    // 17a. Pure threshold evaluator unit coverage
    expect(shouldDismissBanner(0, 120, 1.2)).toBe(false);
    expect(shouldDismissBanner(-30, 120, 1.2)).toBe(false);
    expect(shouldDismissBanner(Number.NaN, 120, 1.2)).toBe(false);

    // Compact banner (100px): 30% = 30px < 40px floor -> requires >= 40px
    expect(shouldDismissBanner(BANNER_DISMISS_MIN_PX - 1, 100, 0.1)).toBe(false);
    expect(shouldDismissBanner(BANNER_DISMISS_MIN_PX, 100, 0.1)).toBe(true);

    // Taller banner (160px): 30% = 48px > 40px floor
    expect(shouldDismissBanner(47, 160, 0.1)).toBe(false);
    expect(shouldDismissBanner(48, 160, 0.1)).toBe(true);

    // Flick velocity (>= 0.40 px/ms AND >= 18px)
    expect(shouldDismissBanner(BANNER_FLICK_MIN_PX, 160, BANNER_FLICK_VELOCITY_PX_MS)).toBe(true);
    expect(shouldDismissBanner(BANNER_FLICK_MIN_PX - 1, 160, 0.9)).toBe(false);
    expect(shouldDismissBanner(24, 160, BANNER_FLICK_VELOCITY_PX_MS - 0.05)).toBe(false);

    // 17b. Mobile 390px NotificationCenterPopover downward drag mid-frame & dismiss
    setViewport(390, 844);
    const hapticSpy = vi.spyOn(notificationBridge, 'triggerLightHaptic').mockResolvedValue(undefined);

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
    const root = await screen.findByTestId('notification-center-root', {}, { timeout: 5000 });
    const backdrop = within(root).getByTestId('notification-center-backdrop');
    const popover = within(root).getByTestId('notification-center-popover');
    const dragHandle = within(popover).getByTestId('notification-center-drag-handle');
    const scrollBody = within(popover).getByTestId('notification-center-scroll-body');

    expect(backdrop.contains(popover)).toBe(false);
    expect(backdrop.className).toContain('touch-none');
    expect(dragHandle).toHaveAttribute('data-drawer-drag-handle', 'true');
    expect(popover).toHaveAttribute('data-swipe-state', 'idle');
    expect(scrollBody).toBeInTheDocument();

    mockPanelRect(popover, 390, 440);
    const clock = new DeterministicClock();
    try {
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 580,
        durationMs: 360,
        steps: 4,
        release: false
      });

      expect(popover.classList.contains('drawer-is-swiping')).toBe(true);
      expect(popover).toHaveAttribute('data-swipe-state', 'swiping');
      expect(popover.style.transform).toBe('translate3d(0px, 160px, 0px)');
      expect(popover.style.opacity).toBe('');
      expect(backdrop.classList.contains('drawer-backdrop-swiping')).toBe(true);
      const midOpacity = Number.parseFloat(backdrop.style.opacity);
      expect(midOpacity).toBeGreaterThan(0);
      expect(midOpacity).toBeLessThan(1);

      fireEvent.touchEnd(dragHandle, { changedTouches: [{ clientX: 195, clientY: 580 }] });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());
      expect(hapticSpy).toHaveBeenCalled();
    } finally {
      clock.restore();
    }
  });

  // Case 18
  it('18. NotificationCenterPopover 390px yields to scrolled body, overrides via drag handle, allows top-scrolled body drag, and dismisses via sibling backdrop', async () => {
    setViewport(390, 844);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    const openSheet = async () => {
      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const popover = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
      const backdrop = screen.getByTestId('notification-center-backdrop');
      const dragHandle = within(popover).getByTestId('notification-center-drag-handle');
      const scrollBody = within(popover).getByTestId('notification-center-scroll-body');
      mockPanelRect(popover, 390, 440);
      return { popover, backdrop, dragHandle, scrollBody };
    };

    const clock = new DeterministicClock();
    try {
      // 18a. scrollTop > 1 on scroll body yields to content scrolling (stays open)
      const first = await openSheet();
      Object.defineProperty(first.scrollBody, 'scrollTop', { value: 96, configurable: true, writable: true });
      swipeTouch(first.scrollBody, clock, {
        startX: 195,
        endX: 195,
        startY: 500,
        endY: 660,
        durationMs: 360
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      // 18b. Still with scrollTop = 96, dragging from top drag handle dismisses cleanly
      swipeTouch(first.dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 580,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());

      // 18c. scrollTop = 0 on scroll body allows downward dismiss
      const second = await openSheet();
      Object.defineProperty(second.scrollBody, 'scrollTop', { value: 0, configurable: true, writable: true });
      swipeTouch(second.scrollBody, clock, {
        startX: 195,
        endX: 195,
        startY: 500,
        endY: 660,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());

      // 18d. Downward swipe directly on sibling backdrop dismisses cleanly
      const third = await openSheet();
      swipeTouch(third.backdrop, clock, {
        startX: 195,
        endX: 195,
        startY: 160,
        endY: 320,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());
    } finally {
      clock.restore();
    }
  });

  // Case 19
  it('19. NotificationCenterPopover 390px handles bounce-back + click suppression, idle velocity reset, touchcancel, wrong directions, and fast flick dismiss', async () => {
    setViewport(390, 844);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
    const popover = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
    const backdrop = screen.getByTestId('notification-center-backdrop');
    const dragHandle = within(popover).getByTestId('notification-center-drag-handle');
    mockPanelRect(popover, 390, 440);

    const clock = new DeterministicClock();
    try {
      // Slow pull below threshold (48px < 132px) -> bounces back & suppresses immediate backdrop click
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 468,
        durationMs: 420
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();
      expect(popover.classList.contains('drawer-swipe-settled')).toBe(true);
      expect(popover).toHaveAttribute('data-swipe-state', 'idle');
      expect(popover.style.transform).toBe('');

      // Click on backdrop within 260ms click-suppression window must NOT dismiss
      fireEvent.pointerDown(backdrop, { clientX: 50, clientY: 50 });
      fireEvent.pointerUp(backdrop, { clientX: 50, clientY: 50 });
      fireEvent.click(backdrop);
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      clock.advance(300);

      // Idle pause > 100ms resets velocity -> stays open despite fast initial 44px pull
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 464,
        durationMs: 40,
        steps: 2,
        pauseBeforeEndMs: 140
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      clock.advance(300);

      // touchcancel always bounces back even after large offset
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 600,
        durationMs: 320,
        cancel: true
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      clock.advance(300);

      // Opposite upward drag and horizontal rightward drag are ignored for direction='down'
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 520,
        endY: 380,
        durationMs: 280
      });
      swipeTouch(popover, clock, {
        startX: 60,
        endX: 240,
        startY: 520,
        endY: 520,
        durationMs: 280
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      // Fast downward flick (44px in 50ms => 0.88 px/ms >= 0.45) dismisses cleanly
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 464,
        durationMs: 50,
        steps: 2
      });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());
    } finally {
      clock.restore();
    }
  });

  // Case 20
  it('20. NotificationCenterPopover ignores downward swipe at desktop 1024px and 640px breakpoint while preserving backdrop click and Escape dismiss', async () => {
    setViewport(1024, 768);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    const clock = new DeterministicClock();
    try {
      // 1024px desktop popover
      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const desktopPopover = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
      const desktopBackdrop = screen.getByTestId('notification-center-backdrop');
      mockPanelRect(desktopPopover, 380, 440);

      swipeTouch(desktopPopover, clock, {
        startX: 900,
        endX: 900,
        startY: 120,
        endY: 320,
        durationMs: 320
      });
      swipeTouch(desktopBackdrop, clock, {
        startX: 200,
        endX: 200,
        startY: 160,
        endY: 220,
        durationMs: 40,
        steps: 2
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();
      expect(desktopPopover.style.transform).toBe('');
      expect(desktopPopover).toHaveAttribute('data-swipe-state', 'idle');

      // Backdrop click still closes on desktop
      fireEvent.click(desktopBackdrop);
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());

      // Exact 640px sm breakpoint also disables downward swipe
      setViewport(640, 900);
      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const tabletPopover = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
      mockPanelRect(tabletPopover, 380, 440);

      swipeTouch(tabletPopover, clock, {
        startX: 440,
        endX: 440,
        startY: 120,
        endY: 320,
        durationMs: 300
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());
    } finally {
      clock.restore();
    }
  });

  // Case 21
  it('21. NotificationCenterPopover honors prefers-reduced-motion: reduce with 0ms downward dismiss and clean reopen state', async () => {
    setViewport(390, 844);
    setReducedMotion(true);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
    const popover = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
    const dragHandle = within(popover).getByTestId('notification-center-drag-handle');
    mockPanelRect(popover, 390, 440);

    const clock = new DeterministicClock();
    try {
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 580,
        durationMs: 320
      });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());

      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const reopened = await screen.findByTestId('notification-center-popover', {}, { timeout: 5000 });
      expect(reopened.style.transform).toBe('');
      expect(reopened.style.opacity).toBe('');
      expect(reopened).toHaveAttribute('data-swipe-state', 'idle');
    } finally {
      clock.restore();
    }
  });

  // Case 22
  it('22. InAppReminderBanner supports 1:1 swipe-up mid-drag opacity fade, threshold release dismiss with haptic, and fast upward flick dismiss', async () => {
    setViewport(390, 844);
    const { MockNotification } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);
    stubActiveServiceWorker();
    const hapticSpy = vi.spyOn(notificationBridge, 'triggerLightHaptic').mockResolvedValue(undefined);

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    const triggerTestBanner = async () => {
      fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
      await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('settings-tab-notifications'));
      fireEvent.click(screen.getByTestId('test-notification-now-btn'));
      const banner = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
      fireEvent.click(screen.getByLabelText('關閉外觀設定'));
      await waitFor(() => expect(screen.queryByTestId('appearance-settings-modal')).toBeNull());
      mockPanelRect(banner, 366, 124);
      return banner;
    };

    const clock = new DeterministicClock();
    try {
      const banner1 = await triggerTestBanner();
      expect(banner1).toHaveAttribute('data-swipe-state', 'idle');
      expect(within(banner1).getByTestId('reminder-banner-drag-cue')).toBeInTheDocument();

      hapticSpy.mockClear();
      swipeTouch(banner1, clock, {
        startX: 195,
        endX: 195,
        startY: 168,
        endY: 100,
        durationMs: 320,
        steps: 4,
        release: false
      });

      expect(banner1.classList.contains('drawer-is-swiping')).toBe(true);
      expect(banner1).toHaveAttribute('data-swipe-state', 'swiping');
      expect(banner1.style.transform).toBe('translate3d(0px, -68px, 0px)');
      const midOpacity = Number.parseFloat(banner1.style.opacity);
      expect(midOpacity).toBeGreaterThanOrEqual(0.15);
      expect(midOpacity).toBeLessThan(1);

      fireEvent.touchEnd(banner1, { changedTouches: [{ clientX: 195, clientY: 100 }] });
      await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());
      expect(hapticSpy).toHaveBeenCalled();

      // Fast upward flick (-28px in 45ms => 0.62 px/ms >= 0.40 & >= 18px)
      const banner2 = await triggerTestBanner();
      swipeTouch(banner2, clock, {
        startX: 195,
        endX: 195,
        startY: 168,
        endY: 140,
        durationMs: 45,
        steps: 2
      });
      await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());
    } finally {
      clock.restore();
    }
  });

  // Case 23
  it('23. InAppReminderBanner protects bounce-back, wrong directions, and all 4 button clicks (<10px), plus Check 4 inAppBannerEnabled warn and Web Notification onclick jump', async () => {
    setViewport(390, 844);
    const createdWebNotifications: Array<{ onclick: (() => void) | null; close: ReturnType<typeof vi.fn> }> = [];
    class ClickableMockNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(_title: string, _options?: NotificationOptions) {
        createdWebNotifications.push(this);
      }
    }
    vi.stubGlobal('Notification', ClickableMockNotification);

    // Seed an event so Web fallback onclick jump opens EventDetailDrawer
    const now = new Date();
    const clean = createCleanInitialScheduleState('local-guest', undefined, now);
    const calId = clean.snapshot.calendars[0].id;
    const seededEvent = makeTestEvent({
      id: 'evt-banner-web-click',
      calendarId: calId,
      title: 'Web 退路通知點擊跳轉測試',
      startAt: atLocalTime(now, 0, 14, 0),
      endAt: atLocalTime(now, 0, 15, 0)
    });
    clean.snapshot.events.push(seededEvent);
    await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
      broadcast: false
    });

    render(<App />);
    await screen.findByTestId('timeline-event-evt-banner-web-click', {}, { timeout: 5000 });

    // Complete a Focus Pomodoro (quiet hours off by default) -> shows InAppReminderBanner WITH reminder-view-btn
    const triggerFocusBanner = async () => {
      fireEvent.click(screen.getByTestId('open-focus-modal-btn'));
      await screen.findByTestId('focus-timer-modal', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('focus-complete-record-btn'));
      await waitFor(() => expect(screen.queryByTestId('focus-timer-modal')).toBeNull());
      const banner = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
      mockPanelRect(banner, 366, 124);
      return banner;
    };

    const banner = await triggerFocusBanner();
    const clock = new DeterministicClock();
    try {
      // Slow upward pull below 40px floor (-22px) -> bounces back and stays open
      swipeTouch(banner, clock, {
        startX: 195,
        endX: 195,
        startY: 168,
        endY: 146,
        durationMs: 420
      });
      expect(screen.getByTestId('in-app-reminder-banner')).toBeInTheDocument();
      expect(banner.classList.contains('drawer-swipe-settled')).toBe(true);
      expect(banner).toHaveAttribute('data-swipe-state', 'idle');
      expect(banner.style.transform).toBe('');
      expect(banner.style.opacity).toBe('');

      // Immediate accidental click on dismiss button within 260ms after locked swipe is suppressed
      fireEvent.click(within(banner).getByTestId('reminder-dismiss-btn'));
      expect(screen.getByTestId('in-app-reminder-banner')).toBeInTheDocument();

      clock.advance(300);

      // Opposite downward drag (+80px), horizontal drag (+90px), and touchcancel after -70px keep banner open
      swipeTouch(banner, clock, {
        startX: 195,
        endX: 195,
        startY: 140,
        endY: 220,
        durationMs: 320
      });
      swipeTouch(banner, clock, {
        startX: 100,
        endX: 190,
        startY: 160,
        endY: 160,
        durationMs: 320
      });
      swipeTouch(banner, clock, {
        startX: 195,
        endX: 195,
        startY: 170,
        endY: 100,
        durationMs: 320,
        cancel: true
      });
      expect(screen.getByTestId('in-app-reminder-banner')).toBeInTheDocument();

      clock.advance(300);

      // Button 1: <10px touch jitter + click on reminder-view-btn opens Focus modal
      const viewBtn = within(banner).getByTestId('reminder-view-btn');
      swipeTouch(viewBtn, clock, {
        startX: 60,
        endX: 62,
        startY: 200,
        endY: 196,
        durationMs: 40,
        steps: 1
      });
      fireEvent.click(viewBtn);
      await screen.findByTestId('focus-timer-modal', {}, { timeout: 5000 });
      fireEvent.click(screen.getByLabelText('關閉番茄鐘'));
      await waitFor(() => expect(screen.queryByTestId('focus-timer-modal')).toBeNull());

      // Open Settings Notifications tab once to drive Buttons 2-4 cleanly without redundant modal remounts
      fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
      await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('settings-tab-notifications'));
      const testNowBtn = await screen.findByTestId('test-notification-now-btn', {}, { timeout: 5000 });

      // Button 2: <10px touch jitter + click on reminder-snooze-5-btn
      fireEvent.click(testNowBtn);
      const banner2 = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
      mockPanelRect(banner2, 366, 124);
      const snooze5Btn = within(banner2).getByTestId('reminder-snooze-5-btn');
      swipeTouch(snooze5Btn, clock, {
        startX: 140,
        endX: 140,
        startY: 200,
        endY: 195,
        durationMs: 40,
        steps: 1
      });
      fireEvent.click(snooze5Btn);
      await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());

      // Button 3: <10px touch jitter + click on reminder-snooze-15-btn
      fireEvent.click(testNowBtn);
      const banner3 = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
      mockPanelRect(banner3, 366, 124);
      const snooze15Btn = within(banner3).getByTestId('reminder-snooze-15-btn');
      swipeTouch(snooze15Btn, clock, {
        startX: 240,
        endX: 240,
        startY: 200,
        endY: 195,
        durationMs: 40,
        steps: 1
      });
      fireEvent.click(snooze15Btn);
      await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());

      // Button 4: <10px touch jitter + click on reminder-dismiss-btn
      fireEvent.click(testNowBtn);
      const banner4 = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
      mockPanelRect(banner4, 366, 124);
      const dismissBtn = within(banner4).getByTestId('reminder-dismiss-btn');
      swipeTouch(dismissBtn, clock, {
        startX: 350,
        endX: 350,
        startY: 120,
        endY: 117,
        durationMs: 40,
        steps: 1
      });
      fireEvent.click(dismissBtn);
      await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());
    } finally {
      clock.restore();
    }

    // Verify Check 4 flags warn when inAppBannerEnabled is turned off
    fireEvent.click(screen.getByTestId('toggle-notify-in-app-banner'));
    fireEvent.click(screen.getByTestId('test-notification-now-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('notification-diagnostic-check-in-app-banner')).toHaveAttribute(
        'data-check-status',
        'warn'
      );
      expect(screen.getByTestId('notification-diagnostic-results')).toHaveAttribute(
        'data-overall-status',
        'partial'
      );
    });
    fireEvent.click(screen.getByLabelText('關閉外觀設定'));
    await waitFor(() => expect(screen.queryByTestId('appearance-settings-modal')).toBeNull());

    // Verify Web Notification fallback onclick dispatches mei:notification-click and opens EventDetailDrawer
    const windowFocusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {});
    createdWebNotifications.length = 0;
    const delivery = await sendInstantNotification({
      title: 'Web 退路通知點擊跳轉測試',
      body: '即將開始',
      eventId: seededEvent.id,
      kind: 'event'
    });
    expect(delivery.channel).toBe('web-notification');
    expect(createdWebNotifications.length).toBe(1);
    expect(typeof createdWebNotifications[0].onclick).toBe('function');

    act(() => {
      createdWebNotifications[0].onclick?.();
    });

    const openedDrawer = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
    expect(within(openedDrawer).getByTestId('event-detail-title-input')).toHaveValue(
      'Web 退路通知點擊跳轉測試'
    );
    expect(windowFocusSpy).toHaveBeenCalled();
    expect(createdWebNotifications[0].close).toHaveBeenCalled();
  }, 15_000);

  // Case 24
  it('24. InAppReminderBanner honors prefers-reduced-motion: reduce with 0ms swipe-up dismiss and clean remount styles', async () => {
    setViewport(390, 844);
    setReducedMotion(true);
    const { MockNotification } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);
    stubActiveServiceWorker();

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    const triggerBanner = async () => {
      fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
      await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('settings-tab-notifications'));
      fireEvent.click(screen.getByTestId('test-notification-now-btn'));
      const banner = await screen.findByTestId('in-app-reminder-banner', {}, { timeout: 5000 });
      fireEvent.click(screen.getByLabelText('關閉外觀設定'));
      await waitFor(() => expect(screen.queryByTestId('appearance-settings-modal')).toBeNull());
      mockPanelRect(banner, 366, 124);
      return banner;
    };

    const clock = new DeterministicClock();
    try {
      const firstBanner = await triggerBanner();
      swipeTouch(firstBanner, clock, {
        startX: 195,
        endX: 195,
        startY: 170,
        endY: 106,
        durationMs: 280
      });
      await waitFor(() => expect(screen.queryByTestId('in-app-reminder-banner')).toBeNull());

      const secondBanner = await triggerBanner();
      expect(secondBanner).toHaveAttribute('data-swipe-state', 'idle');
      expect(secondBanner.style.transform).toBe('');
      expect(secondBanner.style.opacity).toBe('');
    } finally {
      clock.restore();
    }
  });

  // Case 25
  it('25. BroadcastChannel eliminates same-tab self-echo and keeps React StrictMode state updates pure with zero duplicate writes/broadcasts and zero lost same-tick updates', async () => {
    const { MockNotification } = createMockNotificationClass('granted');
    vi.stubGlobal('Notification', MockNotification);
    stubActiveServiceWorker();

    const now = new Date();
    const clean = createCleanInitialScheduleState('local-guest', undefined, now);
    clean.snapshot.events = [];
    clean.snapshot.tasks = [];
    await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
      broadcast: false
    });

    const ctxRef: { current: NotificationCenterContextValue | null } = { current: null };
    const hydratedRef: { current: boolean } = { current: false };

    function StrictModeProbe() {
      const { hydrated } = useScheduleStore();
      const ctx = useNotificationCenter();
      hydratedRef.current = hydrated;
      ctxRef.current = ctx;
      return (
        <div
          data-testid="strict-notif-probe"
          data-hydrated={String(hydrated)}
          data-history-count={ctx.history.length}
          data-unread-count={ctx.unreadCount}
          data-snooze-count={ctx.snoozes.length}
        />
      );
    }

    const { unmount } = render(
      <React.StrictMode>
        <ScheduleProvider>
          <NotificationCenterProvider>
            <StrictModeProbe />
          </NotificationCenterProvider>
        </ScheduleProvider>
      </React.StrictMode>
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('strict-notif-probe')).toHaveAttribute('data-hydrated', 'true');
        expect(ctxRef.current).not.toBeNull();
      },
      { timeout: 5000 }
    );

    const ownSenderId = getNotificationBroadcastSenderId();
    expect(ownSenderId.length).toBeGreaterThan(0);

    const peerMessages: NotificationBroadcastMessage[] = [];
    const peerChannel = new BroadcastChannel(NOTIFICATION_BROADCAST_CHANNEL);
    peerChannel.onmessage = (event: MessageEvent<NotificationBroadcastMessage>) => {
      if (event.data) peerMessages.push(event.data);
    };

    const sameTabSubscriberMessages: NotificationBroadcastMessage[] = [];
    const unsubscribeExtra = subscribeNotificationBroadcast((msg) => {
      sameTabSubscriberMessages.push(msg);
    });

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');

    const countKeyCalls = (
      spy: { mock: { calls: ReadonlyArray<readonly unknown[]> } },
      key: string
    ) => spy.mock.calls.filter((args) => args[0] === key).length;
    const flushBroadcastTick = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

    try {
      // 25a. runImmediateTest -> exactly 1 history write, 1 tagged broadcast, 0 self-echo re-reads
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      await act(async () => {
        await ctxRef.current!.runImmediateTest();
      });

      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'HISTORY_UPDATED')).toHaveLength(1);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.history).toHaveLength(1);
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(1);
      expect(peerMessages[0].senderId).toBe(ownSenderId);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);
      expect(sameTabSubscriberMessages).toHaveLength(0);

      // 25b. Same-tick concurrent dispatchNotification calls -> both preserved (zero lost updates)
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      await act(async () => {
        await Promise.all([
          ctxRef.current!.dispatchNotification({
            kind: 'event',
            title: '同 tick 提醒 A',
            body: '第一則',
            bypassQuietHours: true,
            skipTone: true,
            skipHaptic: true
          }),
          ctxRef.current!.dispatchNotification({
            kind: 'task',
            title: '同 tick 提醒 B',
            body: '第二則',
            bypassQuietHours: true,
            skipTone: true,
            skipHaptic: true
          })
        ]);
      });

      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'HISTORY_UPDATED')).toHaveLength(2);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.history).toHaveLength(3);
      expect(ctxRef.current!.history.map((h) => h.title)).toEqual(
        expect.arrayContaining(['同 tick 提醒 A', '同 tick 提醒 B', '咩時光測試通知'])
      );
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(2);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);
      expect(sameTabSubscriberMessages).toHaveLength(0);

      // 25c. markRead -> 1 write & 1 broadcast; repeating markRead on same item is a clean no-op
      const firstId = ctxRef.current!.history[0].id;
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      act(() => {
        ctxRef.current!.markRead(firstId);
      });
      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'HISTORY_UPDATED')).toHaveLength(1);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.unreadCount).toBe(2);
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(1);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);

      setItemSpy.mockClear();
      peerMessages.length = 0;
      act(() => {
        ctxRef.current!.markRead(firstId);
      });
      await flushBroadcastTick();
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);
      expect(peerMessages).toHaveLength(0);

      // 25d. markAllRead -> 1 write & 1 broadcast; second call when all read is a clean no-op
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      act(() => {
        ctxRef.current!.markAllRead();
      });
      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'HISTORY_UPDATED')).toHaveLength(1);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.unreadCount).toBe(0);
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(1);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);

      setItemSpy.mockClear();
      peerMessages.length = 0;
      act(() => {
        ctxRef.current!.markAllRead();
      });
      await flushBroadcastTick();
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);
      expect(peerMessages).toHaveLength(0);

      // 25e. Same-tick double snoozeAlert -> both kept, 2 writes & 2 broadcasts (not 4 in StrictMode), 0 self-echo
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      act(() => {
        ctxRef.current!.snoozeAlert(
          { kind: 'event', title: '延後項目 1', body: '5 分鐘' },
          5
        );
        ctxRef.current!.snoozeAlert(
          { kind: 'event', title: '延後項目 2', body: '15 分鐘' },
          15
        );
      });

      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'SNOOZES_UPDATED')).toHaveLength(2);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.snoozes).toHaveLength(2);
      expect(countKeyCalls(setItemSpy, NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(2);
      expect(peerMessages.every((m) => m.senderId === ownSenderId)).toBe(true);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(0);
      expect(sameTabSubscriberMessages).toHaveLength(0);

      // 25f. cancelSnooze -> 1 write & 1 broadcast; missing ID is a clean no-op
      const snoozeIdToCancel = ctxRef.current!.snoozes[0].id;
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      act(() => {
        ctxRef.current!.cancelSnooze(snoozeIdToCancel);
      });
      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'SNOOZES_UPDATED')).toHaveLength(1);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.snoozes).toHaveLength(1);
      expect(countKeyCalls(setItemSpy, NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(1);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(0);

      setItemSpy.mockClear();
      peerMessages.length = 0;
      act(() => {
        ctxRef.current!.cancelSnooze('snooze-does-not-exist');
      });
      await flushBroadcastTick();
      expect(countKeyCalls(setItemSpy, NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(0);
      expect(peerMessages).toHaveLength(0);

      // 25g. clearHistory -> 1 write & 1 broadcast; second call when empty is a clean no-op
      setItemSpy.mockClear();
      getItemSpy.mockClear();
      peerMessages.length = 0;

      act(() => {
        ctxRef.current!.clearHistory();
      });
      await waitFor(() => {
        expect(peerMessages.filter((m) => m.type === 'HISTORY_UPDATED')).toHaveLength(1);
      });
      await flushBroadcastTick();

      expect(ctxRef.current!.history).toHaveLength(0);
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(1);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);

      setItemSpy.mockClear();
      peerMessages.length = 0;
      act(() => {
        ctxRef.current!.clearHistory();
      });
      await flushBroadcastTick();
      expect(countKeyCalls(setItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);
      expect(peerMessages).toHaveLength(0);

      // 25h. Even if another BroadcastChannel posts our own senderId, subscriber filters it out completely
      getItemSpy.mockClear();
      peerChannel.postMessage({
        type: 'HISTORY_UPDATED',
        updatedAtMs: Date.now(),
        senderId: ownSenderId
      });
      peerChannel.postMessage({
        type: 'SNOOZES_UPDATED',
        updatedAtMs: Date.now(),
        senderId: ownSenderId
      });
      peerChannel.postMessage({
        type: 'REMINDER_FIRED',
        dedupeKey: 'evt:own-sender-should-ignore',
        firedAtMs: Date.now(),
        senderId: ownSenderId
      });
      await flushBroadcastTick();

      expect(sameTabSubscriberMessages).toHaveLength(0);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);
      expect(countKeyCalls(getItemSpy, NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(0);
      expect(isReminderFired('evt:own-sender-should-ignore')).toBe(false);
    } finally {
      peerChannel.close();
      unsubscribeExtra();
      unmount();
    }
  });

  // Case 26
  it('26. Cross-tab BroadcastChannel messages with different senderId (and legacy payloads without senderId) synchronize history, snoozes, fired locks, clear events, and swap cleanly when mocked', async () => {
    const now = new Date();
    const nowMs = now.getTime();
    const clean = createCleanInitialScheduleState('local-guest', undefined, now);
    clean.snapshot.events = [];
    clean.snapshot.tasks = [];
    await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
      broadcast: false
    });

    const ctxRef: { current: NotificationCenterContextValue | null } = { current: null };

    function CrossTabProbe() {
      const { hydrated } = useScheduleStore();
      const ctx = useNotificationCenter();
      ctxRef.current = ctx;
      return (
        <div
          data-testid="cross-tab-notif-probe"
          data-hydrated={String(hydrated)}
          data-history-count={ctx.history.length}
          data-unread-count={ctx.unreadCount}
          data-snooze-count={ctx.snoozes.length}
        />
      );
    }

    const { unmount } = render(
      <ScheduleProvider>
        <NotificationCenterProvider>
          <CrossTabProbe />
        </NotificationCenterProvider>
      </ScheduleProvider>
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('cross-tab-notif-probe')).toHaveAttribute('data-hydrated', 'true');
        expect(ctxRef.current).not.toBeNull();
      },
      { timeout: 5000 }
    );

    const remoteSenderId = `remote-peer-tab-${nowMs}`;
    expect(remoteSenderId).not.toBe(getNotificationBroadcastSenderId());
    const remoteTabChannel = new BroadcastChannel(NOTIFICATION_BROADCAST_CHANNEL);

    try {
      // 26a. Cross-tab HISTORY_UPDATED syncs context AND keeps historyRef aligned for subsequent local markRead
      const remoteHistoryItem: NotificationHistoryItem = {
        id: 'notif-remote-tab-1',
        dedupeKey: 'evt:remote-hist-1',
        kind: 'event',
        title: '來自其他分頁的會議提醒',
        body: '15 分鐘後開始',
        eventId: 'evt-remote-1',
        createdAt: new Date(nowMs).toISOString(),
        read: false,
        deliveryChannel: 'in-app-only'
      };
      window.localStorage.setItem(
        NOTIFICATION_HISTORY_STORAGE_KEY,
        JSON.stringify([remoteHistoryItem])
      );
      remoteTabChannel.postMessage({
        type: 'HISTORY_UPDATED',
        updatedAtMs: nowMs,
        senderId: remoteSenderId
      });

      await waitFor(() => {
        expect(ctxRef.current!.history).toHaveLength(1);
        expect(ctxRef.current!.history[0].id).toBe('notif-remote-tab-1');
        expect(ctxRef.current!.unreadCount).toBe(1);
      });

      // Local markRead succeeds immediately because historyRef was synchronously updated on remote sync
      act(() => {
        ctxRef.current!.markRead('notif-remote-tab-1');
      });
      await waitFor(() => {
        expect(ctxRef.current!.unreadCount).toBe(0);
      });
      const persistedAfterRead = JSON.parse(
        window.localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY) || '[]'
      ) as NotificationHistoryItem[];
      expect(persistedAfterRead[0]?.read).toBe(true);

      // 26b. Cross-tab SNOOZES_UPDATED syncs context AND keeps snoozesRef aligned for subsequent cancelSnooze
      const remoteSnooze: SnoozedReminderItem = {
        id: 'snooze-remote-tab-1',
        kind: 'event',
        title: '來自其他分頁的延後提醒',
        body: '10 分鐘後再次提醒',
        fireAtMs: nowMs + 10 * 60_000,
        snoozeMinutes: 10
      };
      window.localStorage.setItem(
        NOTIFICATION_SNOOZES_STORAGE_KEY,
        JSON.stringify([remoteSnooze])
      );
      remoteTabChannel.postMessage({
        type: 'SNOOZES_UPDATED',
        updatedAtMs: nowMs,
        senderId: remoteSenderId
      });

      await waitFor(() => {
        expect(ctxRef.current!.snoozes).toHaveLength(1);
        expect(ctxRef.current!.snoozes[0].id).toBe('snooze-remote-tab-1');
      });

      act(() => {
        ctxRef.current!.cancelSnooze('snooze-remote-tab-1');
      });
      await waitFor(() => {
        expect(ctxRef.current!.snoozes).toHaveLength(0);
      });
      expect(
        JSON.parse(window.localStorage.getItem(NOTIFICATION_SNOOZES_STORAGE_KEY) || '[]')
      ).toHaveLength(0);

      // 26c. Cross-tab REMINDER_FIRED populates fired lock in real time without localStorage write
      expect(isReminderFired('evt:remote-fired-dedupe', nowMs)).toBe(false);
      remoteTabChannel.postMessage({
        type: 'REMINDER_FIRED',
        dedupeKey: 'evt:remote-fired-dedupe',
        firedAtMs: nowMs,
        senderId: remoteSenderId
      });

      await waitFor(() => {
        expect(isReminderFired('evt:remote-fired-dedupe', nowMs)).toBe(true);
      });
      expect(claimReminderFiredLock('evt:remote-fired-dedupe', nowMs)).toBe(false);

      // 26d. Legacy payload without senderId remains backward-compatible
      const legacyHistoryItem: NotificationHistoryItem = {
        id: 'notif-legacy-no-sender',
        dedupeKey: 'evt:legacy-1',
        kind: 'task',
        title: '向下相容舊格式同步',
        body: '無 senderId 欄位',
        createdAt: new Date(nowMs).toISOString(),
        read: false,
        deliveryChannel: 'in-app-only'
      };
      window.localStorage.setItem(
        NOTIFICATION_HISTORY_STORAGE_KEY,
        JSON.stringify([legacyHistoryItem])
      );
      remoteTabChannel.postMessage({
        type: 'HISTORY_UPDATED',
        updatedAtMs: nowMs
      });

      await waitFor(() => {
        expect(ctxRef.current!.history[0]?.id).toBe('notif-legacy-no-sender');
      });

      // 26e. Cross-tab NOTIFICATIONS_CLEARED clears history, snoozes, memory fired lock, and refs
      remoteTabChannel.postMessage({
        type: 'REMINDER_FIRED',
        dedupeKey: 'evt:remote-memory-only-lock',
        firedAtMs: nowMs,
        senderId: remoteSenderId
      });
      await waitFor(() => {
        expect(isReminderFired('evt:remote-memory-only-lock', nowMs)).toBe(true);
      });

      window.localStorage.removeItem(NOTIFICATION_HISTORY_STORAGE_KEY);
      window.localStorage.removeItem(NOTIFICATION_SNOOZES_STORAGE_KEY);
      window.localStorage.removeItem(FIRED_REMINDERS_STORAGE_KEY);
      remoteTabChannel.postMessage({
        type: 'NOTIFICATIONS_CLEARED',
        clearedAtMs: nowMs,
        senderId: remoteSenderId
      });

      await waitFor(() => {
        expect(ctxRef.current!.history).toHaveLength(0);
        expect(ctxRef.current!.snoozes).toHaveLength(0);
        expect(isReminderFired('evt:remote-memory-only-lock', nowMs)).toBe(false);
      });

      // Dispatching after remote clear starts cleanly from empty historyRef
      await act(async () => {
        await ctxRef.current!.dispatchNotification({
          kind: 'test',
          title: '清空後全新通知',
          body: '驗證 historyRef 歸零',
          bypassQuietHours: true,
          skipTone: true,
          skipHaptic: true
        });
      });
      expect(ctxRef.current!.history).toHaveLength(1);
      expect(ctxRef.current!.history[0].title).toBe('清空後全新通知');
    } finally {
      remoteTabChannel.close();
      unmount();
    }

    // 26f. Swapping globalThis.BroadcastChannel cleanly binds to new constructor and closes on unsubscribe
    const constructedChannels: MockTrackingBroadcastChannel[] = [];
    const postedPayloads: NotificationBroadcastMessage[] = [];
    let closedCount = 0;

    class MockTrackingBroadcastChannel {
      name: string;
      onmessage: ((event: MessageEvent<NotificationBroadcastMessage>) => void) | null = null;
      closed = false;

      constructor(name: string) {
        this.name = name;
        constructedChannels.push(this);
      }

      postMessage(msg: NotificationBroadcastMessage): void {
        postedPayloads.push(msg);
        // Simulate even a naive mock that echoes back to the same channel instance
        if (!this.closed && this.onmessage) {
          this.onmessage({ data: msg } as MessageEvent<NotificationBroadcastMessage>);
        }
      }

      close(): void {
        if (!this.closed) {
          this.closed = true;
          closedCount += 1;
        }
      }
    }

    vi.stubGlobal('BroadcastChannel', MockTrackingBroadcastChannel);
    const mockReceived: NotificationBroadcastMessage[] = [];
    const unsubMock = subscribeNotificationBroadcast((msg) => {
      mockReceived.push(msg);
    });

    broadcastNotificationEvent({ type: 'HISTORY_UPDATED', updatedAtMs: nowMs });
    expect(constructedChannels).toHaveLength(1);
    expect(postedPayloads).toHaveLength(1);
    expect(postedPayloads[0].senderId).toBe(getNotificationBroadcastSenderId());
    // Even with naive self-echo mock, senderId filter blocks own message
    expect(mockReceived).toHaveLength(0);

    // Remote message on mocked channel still arrives
    constructedChannels[0].onmessage?.({
      data: { type: 'SNOOZES_UPDATED', updatedAtMs: nowMs, senderId: 'another-tab-id' }
    } as MessageEvent<NotificationBroadcastMessage>);
    expect(mockReceived).toHaveLength(1);
    expect(mockReceived[0].type).toBe('SNOOZES_UPDATED');

    unsubMock();
    expect(closedCount).toBe(1);
  });

  // Case 27
  it('27. Cross-tab BroadcastChannel authoritative inline payloads beat stale localStorage IPC, preserve dataless fallback, enforce guarded storage backstop, and self-heal broken channels with payload guards', async () => {
    const now = new Date();
    const baseMs = now.getTime();
    const clean = createCleanInitialScheduleState('local-guest', undefined, now);
    clean.snapshot.events = [];
    clean.snapshot.tasks = [];
    await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
      broadcast: false
    });

    const ctxRef: { current: NotificationCenterContextValue | null } = { current: null };
    let probeRenderCount = 0;

    function InlineSyncProbe() {
      const { hydrated } = useScheduleStore();
      const ctx = useNotificationCenter();
      ctxRef.current = ctx;
      probeRenderCount += 1;
      return (
        <div
          data-testid="inline-sync-probe"
          data-hydrated={String(hydrated)}
          data-history-count={ctx.history.length}
          data-unread-count={ctx.unreadCount}
          data-snooze-count={ctx.snoozes.length}
        />
      );
    }

    const { unmount } = render(
      <ScheduleProvider>
        <NotificationCenterProvider>
          <InlineSyncProbe />
        </NotificationCenterProvider>
      </ScheduleProvider>
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('inline-sync-probe')).toHaveAttribute('data-hydrated', 'true');
        expect(ctxRef.current).not.toBeNull();
      },
      { timeout: 5000 }
    );

    const peerMessages: NotificationBroadcastMessage[] = [];
    const peerChannel = new BroadcastChannel(NOTIFICATION_BROADCAST_CHANNEL);
    peerChannel.onmessage = (event: MessageEvent<NotificationBroadcastMessage>) => {
      if (event.data) peerMessages.push(event.data);
    };
    const remoteSenderId = `remote-inline-tab-${baseMs}`;
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
    const countKeyGets = (key: string) =>
      getItemSpy.mock.calls.filter((args) => args[0] === key).length;
    const flushTick = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

    try {
      // 27a. commitHistory & commitSnoozes emit authoritative inline arrays with zero same-tab getItem self-echo
      getItemSpy.mockClear();
      peerMessages.length = 0;

      await act(async () => {
        await ctxRef.current!.dispatchNotification({
          kind: 'event',
          title: '內嵌載荷歷史通知',
          body: '驗證 HISTORY_UPDATED 攜帶 history',
          bypassQuietHours: true,
          skipTone: true,
          skipHaptic: true
        });
      });

      await waitFor(() => {
        expect(peerMessages.some((m) => m.type === 'HISTORY_UPDATED')).toBe(true);
      });
      await flushTick();

      const histBroadcast = peerMessages.find(
        (m): m is Extract<NotificationBroadcastMessage, { type: 'HISTORY_UPDATED' }> =>
          m.type === 'HISTORY_UPDATED'
      );
      expect(Array.isArray(histBroadcast?.history)).toBe(true);
      expect(histBroadcast?.history).toHaveLength(1);
      expect(histBroadcast?.history?.[0]?.title).toBe('內嵌載荷歷史通知');
      expect(countKeyGets(NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);

      getItemSpy.mockClear();
      peerMessages.length = 0;

      act(() => {
        ctxRef.current!.snoozeAlert(
          { kind: 'event', title: '內嵌載荷延後通知', body: '5 分鐘後提醒' },
          5
        );
      });

      await waitFor(() => {
        expect(peerMessages.some((m) => m.type === 'SNOOZES_UPDATED')).toBe(true);
      });
      await flushTick();

      const snoozeBroadcast = peerMessages.find(
        (m): m is Extract<NotificationBroadcastMessage, { type: 'SNOOZES_UPDATED' }> =>
          m.type === 'SNOOZES_UPDATED'
      );
      expect(Array.isArray(snoozeBroadcast?.snoozes)).toBe(true);
      expect(snoozeBroadcast?.snoozes).toHaveLength(1);
      expect(snoozeBroadcast?.snoozes?.[0]?.title).toBe('內嵌載荷延後通知');
      expect(countKeyGets(NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(0);

      // 27b. Exact Chromium IPC race: localStorage holds STALE length-1 data while BC carries fresh length-2 inline payload
      const staleHistoryItem: NotificationHistoryItem = {
        id: 'notif-stale-ipc',
        dedupeKey: 'evt:stale-ipc',
        kind: 'event',
        title: '過期 localStorage 舊資料',
        body: '舊快照',
        createdAt: new Date(baseMs - 5_000).toISOString(),
        read: false,
        deliveryChannel: 'in-app-only'
      };
      const freshHistoryItem1: NotificationHistoryItem = {
        id: 'notif-fresh-1',
        dedupeKey: 'evt:fresh-1',
        kind: 'event',
        title: '最新跨分頁通知 1',
        body: '第一筆',
        createdAt: new Date(baseMs - 1_000).toISOString(),
        read: false,
        deliveryChannel: 'in-app-only'
      };
      const freshHistoryItem2: NotificationHistoryItem = {
        id: 'notif-fresh-2',
        dedupeKey: 'evt:fresh-2',
        kind: 'task',
        title: '最新跨分頁通知 2',
        body: '第二筆',
        createdAt: new Date(baseMs).toISOString(),
        read: false,
        deliveryChannel: 'service-worker'
      };

      window.localStorage.setItem(
        NOTIFICATION_HISTORY_STORAGE_KEY,
        JSON.stringify([staleHistoryItem])
      );
      getItemSpy.mockClear();

      peerChannel.postMessage({
        type: 'HISTORY_UPDATED',
        updatedAtMs: baseMs,
        senderId: remoteSenderId,
        history: [
          freshHistoryItem2,
          freshHistoryItem1,
          { broken: true } as unknown as NotificationHistoryItem
        ]
      });

      await waitFor(() => {
        expect(ctxRef.current!.history).toHaveLength(2);
        expect(ctxRef.current!.history.map((h) => h.id)).toEqual([
          'notif-fresh-2',
          'notif-fresh-1'
        ]);
        expect(ctxRef.current!.unreadCount).toBe(2);
      });
      // Receiver used inline payload directly without touching stale localStorage
      expect(countKeyGets(NOTIFICATION_HISTORY_STORAGE_KEY)).toBe(0);

      // Local markRead immediately operates on fresh historyRef without losing peer item
      act(() => {
        ctxRef.current!.markRead('notif-fresh-2');
      });
      await waitFor(() => {
        expect(ctxRef.current!.history).toHaveLength(2);
        expect(ctxRef.current!.history[0]?.read).toBe(true);
        expect(ctxRef.current!.history[1]?.read).toBe(false);
        expect(ctxRef.current!.unreadCount).toBe(1);
      });

      const staleSnooze: SnoozedReminderItem = {
        id: 'snooze-stale-ipc',
        kind: 'event',
        title: '過期延後項目',
        body: '舊延後',
        fireAtMs: baseMs + 5 * 60_000,
        snoozeMinutes: 5
      };
      const freshSnooze1: SnoozedReminderItem = {
        id: 'snooze-fresh-1',
        kind: 'event',
        title: '最新延後項目 1',
        body: '5 分鐘',
        fireAtMs: baseMs + 5 * 60_000,
        snoozeMinutes: 5
      };
      const freshSnooze2: SnoozedReminderItem = {
        id: 'snooze-fresh-2',
        kind: 'task',
        title: '最新延後項目 2',
        body: '15 分鐘',
        fireAtMs: baseMs + 15 * 60_000,
        snoozeMinutes: 15
      };

      window.localStorage.setItem(NOTIFICATION_SNOOZES_STORAGE_KEY, JSON.stringify([staleSnooze]));
      getItemSpy.mockClear();

      peerChannel.postMessage({
        type: 'SNOOZES_UPDATED',
        updatedAtMs: baseMs,
        senderId: remoteSenderId,
        snoozes: [freshSnooze2, freshSnooze1]
      });

      await waitFor(() => {
        expect(ctxRef.current!.snoozes).toHaveLength(2);
        expect(ctxRef.current!.snoozes.map((s) => s.id)).toEqual([
          'snooze-fresh-1',
          'snooze-fresh-2'
        ]);
      });
      expect(countKeyGets(NOTIFICATION_SNOOZES_STORAGE_KEY)).toBe(0);

      act(() => {
        ctxRef.current!.cancelSnooze('snooze-fresh-1');
      });
      await waitFor(() => {
        expect(ctxRef.current!.snoozes.map((s) => s.id)).toEqual(['snooze-fresh-2']);
      });

      // Pure sanitizer enforces MAX_NOTIFICATION_HISTORY_ITEMS bound
      const oversizedRaw = Array.from({ length: MAX_NOTIFICATION_HISTORY_ITEMS + 12 }, (_, idx) => ({
        id: `notif-cap-${idx}`,
        dedupeKey: `evt:cap-${idx}`,
        kind: 'event',
        title: `上限測試 ${idx}`,
        body: 'body',
        createdAt: new Date(baseMs + idx).toISOString(),
        read: false
      }));
      expect(sanitizeNotificationHistory(oversizedRaw)).toHaveLength(MAX_NOTIFICATION_HISTORY_ITEMS);

      // 27c. Backward compatibility: dataless legacy HISTORY_UPDATED falls back to readStoredHistory()
      const legacyFallbackItem: NotificationHistoryItem = {
        id: 'notif-dataless-fallback',
        dedupeKey: 'evt:dataless-fallback',
        kind: 'event',
        title: '無載荷舊格式退路',
        body: '退回讀取 localStorage',
        createdAt: new Date(baseMs + 2_000).toISOString(),
        read: false,
        deliveryChannel: 'in-app-only'
      };
      window.localStorage.setItem(
        NOTIFICATION_HISTORY_STORAGE_KEY,
        JSON.stringify([legacyFallbackItem])
      );
      peerChannel.postMessage({
        type: 'HISTORY_UPDATED',
        updatedAtMs: baseMs + 2_000,
        senderId: remoteSenderId
      });

      await waitFor(() => {
        expect(ctxRef.current!.history.map((h) => h.id)).toEqual(['notif-dataless-fallback']);
      });

      // 27d-1. Stale storage event within 250ms after inline BC sync must NOT regress newer state;
      // after >= 250ms (or on key === null localStorage.clear()) storage event syncs cleanly.
      const clock = new DeterministicClock(baseMs + 5_000);
      try {
        const newerInlineItem: NotificationHistoryItem = {
          id: 'notif-newer-inline',
          dedupeKey: 'evt:newer-inline',
          kind: 'event',
          title: '較新內嵌廣播狀態',
          body: '不可被延遲 storage 事件回退',
          createdAt: new Date(baseMs + 5_000).toISOString(),
          read: false,
          deliveryChannel: 'in-app-only'
        };
        peerChannel.postMessage({
          type: 'HISTORY_UPDATED',
          updatedAtMs: clock.now(),
          senderId: remoteSenderId,
          history: [newerInlineItem, freshHistoryItem1]
        });

        await waitFor(() => {
          expect(ctxRef.current!.history.map((h) => h.id)).toEqual([
            'notif-newer-inline',
            'notif-fresh-1'
          ]);
        });

        // Delayed stale storage event arrives 30ms later (< 250ms) -> suppressed, state stays fresh!
        clock.advance(30);
        act(() => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: NOTIFICATION_HISTORY_STORAGE_KEY,
              newValue: JSON.stringify([staleHistoryItem])
            })
          );
        });
        expect(ctxRef.current!.history.map((h) => h.id)).toEqual([
          'notif-newer-inline',
          'notif-fresh-1'
        ]);

        // Unrelated sessionStorage event is ignored even after suppression window
        clock.advance(300);
        act(() => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: NOTIFICATION_HISTORY_STORAGE_KEY,
              newValue: JSON.stringify([staleHistoryItem]),
              storageArea: window.sessionStorage
            })
          );
        });
        expect(ctxRef.current!.history.map((h) => h.id)).toEqual([
          'notif-newer-inline',
          'notif-fresh-1'
        ]);

        // Legitimate cross-tab storage event after >= 250ms applies cleanly
        const storageBackstopItem: NotificationHistoryItem = {
          id: 'notif-storage-after-window',
          dedupeKey: 'evt:storage-after-window',
          kind: 'task',
          title: '跨分頁 storage 補齊同步',
          body: '超過 250ms 後生效',
          createdAt: new Date(baseMs + 6_000).toISOString(),
          read: false,
          deliveryChannel: 'in-app-only'
        };
        act(() => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: NOTIFICATION_HISTORY_STORAGE_KEY,
              newValue: JSON.stringify([storageBackstopItem])
            })
          );
        });
        await waitFor(() => {
          expect(ctxRef.current!.history.map((h) => h.id)).toEqual(['notif-storage-after-window']);
        });

        // localStorage.clear() (event.key === null) clears both history and snoozes immediately even within 250ms
        peerChannel.postMessage({
          type: 'HISTORY_UPDATED',
          updatedAtMs: clock.now(),
          senderId: remoteSenderId,
          history: [newerInlineItem]
        });
        await waitFor(() => {
          expect(ctxRef.current!.history.map((h) => h.id)).toEqual(['notif-newer-inline']);
        });
        clock.advance(10);
        act(() => {
          window.dispatchEvent(new StorageEvent('storage', { key: null }));
        });
        await waitFor(() => {
          expect(ctxRef.current!.history).toHaveLength(0);
          expect(ctxRef.current!.snoozes).toHaveLength(0);
        });
      } finally {
        clock.restore();
      }
    } finally {
      peerChannel.close();
      unmount();
    }

    // 27d-2. When BroadcastChannel is unavailable (undefined), storage event backstop synchronizes
    // history & snoozes cleanly, aligns refs, and skips redundant re-renders on identical payloads
    vi.stubGlobal('BroadcastChannel', undefined);
    __resetNotificationSchedulerForTests();
    ctxRef.current = null;

    const { unmount: unmountNoBc } = render(
      <ScheduleProvider>
        <NotificationCenterProvider>
          <InlineSyncProbe />
        </NotificationCenterProvider>
      </ScheduleProvider>
    );

    try {
      await waitFor(
        () => {
          expect(screen.getByTestId('inline-sync-probe')).toHaveAttribute('data-hydrated', 'true');
          expect(ctxRef.current).not.toBeNull();
        },
        { timeout: 5000 }
      );

      const noBcHistory: NotificationHistoryItem = {
        id: 'notif-no-bc-1',
        dedupeKey: 'evt:no-bc-1',
        kind: 'event',
        title: '無 BroadcastChannel 降級同步',
        body: '由 storage 事件送達',
        createdAt: new Date(baseMs + 7_000).toISOString(),
        read: false,
        deliveryChannel: 'in-app-only'
      };
      const noBcSnooze: SnoozedReminderItem = {
        id: 'snooze-no-bc-1',
        kind: 'event',
        title: '無 BroadcastChannel 延後同步',
        body: '10 分鐘後',
        fireAtMs: baseMs + 10 * 60_000,
        snoozeMinutes: 10
      };

      const historyPayloadJson = JSON.stringify([noBcHistory]);
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: NOTIFICATION_HISTORY_STORAGE_KEY,
            newValue: historyPayloadJson
          })
        );
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: NOTIFICATION_SNOOZES_STORAGE_KEY,
            newValue: JSON.stringify([noBcSnooze])
          })
        );
      });

      await waitFor(() => {
        expect(ctxRef.current!.history.map((h) => h.id)).toEqual(['notif-no-bc-1']);
        expect(ctxRef.current!.snoozes.map((s) => s.id)).toEqual(['snooze-no-bc-1']);
      });

      // Dispatching identical storage payload produces 0 redundant re-renders
      const rendersBeforeDup = probeRenderCount;
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: NOTIFICATION_HISTORY_STORAGE_KEY,
            newValue: historyPayloadJson
          })
        );
      });
      expect(probeRenderCount).toBe(rendersBeforeDup);

      // Local markRead & cancelSnooze succeed immediately (refs aligned by storage sync)
      act(() => {
        ctxRef.current!.markRead('notif-no-bc-1');
        ctxRef.current!.cancelSnooze('snooze-no-bc-1');
      });
      await waitFor(() => {
        expect(ctxRef.current!.unreadCount).toBe(0);
        expect(ctxRef.current!.snoozes).toHaveLength(0);
      });
    } finally {
      unmountNoBc();
    }

    // 27e. Micro-hardening: sharedBroadcastChannel InvalidStateError self-healing,
    // malformed REMINDER_FIRED guards, and synchronous cross-subscriber unsubscribe guard
    const createdSelfHealChannels: SelfHealingMockChannel[] = [];
    class SelfHealingMockChannel {
      name: string;
      onmessage: ((event: MessageEvent<NotificationBroadcastMessage>) => void) | null = null;
      closed = false;
      posted: NotificationBroadcastMessage[] = [];
      readonly instanceIndex: number;

      constructor(name: string) {
        this.name = name;
        this.instanceIndex = createdSelfHealChannels.length;
        createdSelfHealChannels.push(this);
      }

      postMessage(msg: NotificationBroadcastMessage): void {
        if (this.instanceIndex === 0) {
          throw new DOMException('Channel is closed', 'InvalidStateError');
        }
        this.posted.push(msg);
      }

      close(): void {
        this.closed = true;
      }
    }

    vi.stubGlobal('BroadcastChannel', SelfHealingMockChannel);
    __resetNotificationSchedulerForTests();

    const receivedOnSubA: NotificationBroadcastMessage[] = [];
    const receivedOnSubB: NotificationBroadcastMessage[] = [];
    let unsubB: () => void = () => {};
    const unsubA = subscribeNotificationBroadcast((msg) => {
      receivedOnSubA.push(msg);
      // Synchronously unsubscribe peer subscriber B during delivery
      unsubB();
    });
    unsubB = subscribeNotificationBroadcast((msg) => {
      receivedOnSubB.push(msg);
    });

    broadcastNotificationEvent({ type: 'HISTORY_UPDATED', updatedAtMs: baseMs, history: [] });

    // Channel #0 threw InvalidStateError -> closed, replaced with channel #1, retried postMessage once
    expect(createdSelfHealChannels).toHaveLength(2);
    expect(createdSelfHealChannels[0].closed).toBe(true);
    expect(createdSelfHealChannels[1].closed).toBe(false);
    expect(createdSelfHealChannels[1].posted).toHaveLength(1);
    expect(createdSelfHealChannels[1].posted[0].type).toBe('HISTORY_UPDATED');

    // Deliver remote messages through healed channel #1:
    // (1) subA unsubscribes subB synchronously -> subB receives 0 events
    createdSelfHealChannels[1].onmessage?.({
      data: {
        type: 'REMINDER_FIRED',
        dedupeKey: '',
        firedAtMs: baseMs,
        senderId: remoteSenderId
      }
    } as MessageEvent<NotificationBroadcastMessage>);

    expect(receivedOnSubA).toHaveLength(1);
    expect(receivedOnSubB).toHaveLength(0);
    // Empty dedupeKey must NOT pollute firedMemoryMap
    expect(isReminderFired('', baseMs)).toBe(false);

    // (2) Non-numeric / non-finite / non-positive firedAtMs safely falls back to finite Date.now()
    createdSelfHealChannels[1].onmessage?.({
      data: {
        type: 'REMINDER_FIRED',
        dedupeKey: 'evt:bad-str-ts',
        firedAtMs: 'not-a-number' as unknown as number,
        senderId: remoteSenderId
      }
    } as MessageEvent<NotificationBroadcastMessage>);
    createdSelfHealChannels[1].onmessage?.({
      data: {
        type: 'REMINDER_FIRED',
        dedupeKey: 'evt:inf-ts',
        firedAtMs: Number.POSITIVE_INFINITY,
        senderId: remoteSenderId
      }
    } as MessageEvent<NotificationBroadcastMessage>);
    createdSelfHealChannels[1].onmessage?.({
      data: {
        type: 'REMINDER_FIRED',
        dedupeKey: 'evt:neg-ts',
        firedAtMs: -100,
        senderId: remoteSenderId
      }
    } as MessageEvent<NotificationBroadcastMessage>);

    expect(isReminderFired('evt:bad-str-ts')).toBe(true);
    expect(isReminderFired('evt:inf-ts')).toBe(true);
    expect(isReminderFired('evt:neg-ts')).toBe(true);

    unsubA();
    expect(createdSelfHealChannels[1].closed).toBe(true);
  });

  // Case 28
  it('28. useDrawerSwipeDismiss clears suppressClickUntilRef across isOpen transitions under prefers-reduced-motion: reduce so immediate reopen clicks within 260ms succeed while preserving bounce-back click suppression', async () => {
    setViewport(390, 844);
    setReducedMotion(true);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    const clock = new DeterministicClock();
    try {
      // 28a. Instant reduced-motion downward swipe dismiss -> immediate reopen (< 260ms) ->
      // first click on close button closes immediately (NOT swallowed by stale suppressClickUntilRef)
      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const firstPopover = await screen.findByTestId(
        'notification-center-popover',
        {},
        { timeout: 5000 }
      );
      const firstHandle = within(firstPopover).getByTestId('notification-center-drag-handle');
      mockPanelRect(firstPopover, 390, 440);

      swipeTouch(firstHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 580,
        durationMs: 280
      });
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());

      // Reopen only 50ms after touchend (well inside 260ms click suppression window)
      clock.advance(50);
      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const reopenedPopover = await screen.findByTestId(
        'notification-center-popover',
        {},
        { timeout: 5000 }
      );

      // Click close button only 80ms after touchend (< 260ms) -> MUST close on FIRST click!
      clock.advance(30);
      fireEvent.click(within(reopenedPopover).getByTestId('notification-close-popover-btn'));
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());

      // 28b. Bounce-back while isOpen stays true MUST still suppress stray clicks within 260ms
      fireEvent.click(screen.getByTestId('toggle-notification-center-btn'));
      const bouncePopover = await screen.findByTestId(
        'notification-center-popover',
        {},
        { timeout: 5000 }
      );
      const bounceHandle = within(bouncePopover).getByTestId('notification-center-drag-handle');
      mockPanelRect(bouncePopover, 390, 440);

      // Slow short drag (40px < 72px min & < 30% of 440px) -> bounces back, isOpen stays true
      swipeTouch(bounceHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 420,
        endY: 460,
        durationMs: 420
      });
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      // Stray click 50ms after bounce-back MUST be suppressed
      clock.advance(50);
      fireEvent.click(within(bouncePopover).getByTestId('notification-close-popover-btn'));
      expect(screen.getByTestId('notification-center-popover')).toBeInTheDocument();

      // After 260ms window elapses (50 + 250 = 300ms), close button works cleanly
      clock.advance(250);
      fireEvent.click(within(bouncePopover).getByTestId('notification-close-popover-btn'));
      await waitFor(() => expect(screen.queryByTestId('notification-center-popover')).toBeNull());
    } finally {
      clock.restore();
    }
  });
});
