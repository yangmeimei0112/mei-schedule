import type {
  NotificationHistoryItem,
  NotificationSettings,
  ScheduleEvent,
  ScheduleTask,
  ScheduledReminderCandidate,
  SnoozedReminderItem
} from '../types/schedule';
import {
  expandRecurringEvents,
  parseLocalDateKey,
  toLocalDateKey
} from './recurrenceEngine';

// ============================================================================
// Pure Dual-Timezone Reminder Scheduler & Cross-Tab Dedupe Lock Engine
// - Uses local wall-clock dates via parseLocalDateKey / toLocalDateKey (safe under TZ=UTC & TZ=Asia/Taipei)
// - Expands recurring events across [today - 1, today + ceil((horizonHours + 24)/24) + 1]
// - Supports multi-offset timed events, all-day reminders, task due reminders, and snoozes
// - Guarantees cross-tab single-fire via localStorage 48h TTL + BroadcastChannel
// ============================================================================

export const FIRED_REMINDERS_STORAGE_KEY = 'mei_schedule_fired_reminders_v1';
export const NOTIFICATION_BROADCAST_CHANNEL = 'mei_schedule_notifications_v1';
export const DEFAULT_REMINDER_GRACE_WINDOW_MS = 90_000;
export const FIRED_LOCK_TTL_MS = 48 * 3600_000;

export type NotificationBroadcastMessage =
  | { type: 'REMINDER_FIRED'; dedupeKey: string; firedAtMs: number; senderId?: string }
  | {
      type: 'HISTORY_UPDATED';
      updatedAtMs: number;
      senderId?: string;
      history?: NotificationHistoryItem[];
    }
  | {
      type: 'SNOOZES_UPDATED';
      updatedAtMs: number;
      senderId?: string;
      snoozes?: SnoozedReminderItem[];
    }
  | { type: 'NOTIFICATIONS_CLEARED'; clearedAtMs: number; senderId?: string };

export interface ComputeUpcomingRemindersParams {
  events: ScheduleEvent[];
  tasks: ScheduleTask[];
  settings: NotificationSettings;
  snoozes?: SnoozedReminderItem[];
  nowMs?: number;
  horizonHours?: number;
  includePastGraceMs?: number;
}

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function createNotificationBroadcastSenderId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `mei-notif-tab-${globalThis.crypto.randomUUID()}`;
  }
  return `mei-notif-tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const NOTIFICATION_BROADCAST_SENDER_ID = createNotificationBroadcastSenderId();

export function getNotificationBroadcastSenderId(): string {
  return NOTIFICATION_BROADCAST_SENDER_ID;
}

const firedMemoryMap = new Map<string, number>();

export function parseTimeHM(
  timeStr: string,
  fallbackHour = 9,
  fallbackMinute = 0
): { hour: number; minute: number } {
  if (typeof timeStr === 'string') {
    const match = TIME_HM_PATTERN.exec(timeStr.trim());
    if (match) {
      return {
        hour: Number(match[1]),
        minute: Number(match[2])
      };
    }
  }
  return { hour: fallbackHour, minute: fallbackMinute };
}

export function isWithinQuietHours(date: Date, settings: NotificationSettings): boolean {
  if (!settings.quietHoursEnabled) return false;
  const start = parseTimeHM(settings.quietHoursStart, 22, 30);
  const end = parseTimeHM(settings.quietHoursEnd, 7, 30);
  const startMin = start.hour * 60 + start.minute;
  const endMin = end.hour * 60 + end.minute;
  if (startMin === endMin) return false;

  const curMin = date.getHours() * 60 + date.getMinutes();
  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  // Overnight window (e.g. 22:30 -> 07:30)
  return curMin >= startMin || curMin < endMin;
}

export function formatReminderLeadText(leadMinutes: number): string {
  if (leadMinutes <= 0) return '準時開始';
  if (leadMinutes < 60) return `${leadMinutes} 分鐘後開始`;
  if (leadMinutes % 1440 === 0) return `${leadMinutes / 1440} 天後開始`;
  if (leadMinutes % 60 === 0) return `${leadMinutes / 60} 小時後開始`;
  return `${leadMinutes} 分鐘後開始`;
}

function buildLocalWallClockMs(dateKey: string, hour: number, minute: number): number {
  const localMidnight = parseLocalDateKey(dateKey);
  return new Date(
    localMidnight.getFullYear(),
    localMidnight.getMonth(),
    localMidnight.getDate(),
    hour,
    minute,
    0,
    0
  ).getTime();
}

export function computeUpcomingReminders(
  params: ComputeUpcomingRemindersParams
): ScheduledReminderCandidate[] {
  const {
    events,
    tasks,
    settings,
    snoozes = [],
    nowMs = Date.now(),
    horizonHours = 24,
    includePastGraceMs = DEFAULT_REMINDER_GRACE_WINDOW_MS
  } = params;

  if (!settings.enabled) return [];

  const safeHorizonHours = Math.max(0, horizonHours);
  const safePastGraceMs = Math.max(0, includePastGraceMs);
  const windowStartMs = nowMs - safePastGraceMs;
  const windowEndMs = nowMs + safeHorizonHours * 3600_000;

  const anchor = new Date(nowMs);
  const rangeStart = new Date(
    anchor.getFullYear(),
    anchor.getMonth(),
    anchor.getDate() - 1,
    0,
    0,
    0,
    0
  );
  const daysAhead = Math.ceil((safeHorizonHours + 24) / 24) + 1;
  const rangeEnd = new Date(
    anchor.getFullYear(),
    anchor.getMonth(),
    anchor.getDate() + daysAhead,
    0,
    0,
    0,
    0
  );

  const rangeStartKey = toLocalDateKey(rangeStart);
  const rangeEndKey = toLocalDateKey(rangeEnd);

  const candidateMap = new Map<string, ScheduledReminderCandidate>();

  const expanded = expandRecurringEvents(events, rangeStartKey, rangeEndKey);
  const allDayHM = parseTimeHM(settings.allDayReminderTime, 9, 0);

  for (const inst of expanded) {
    // Strictly include only active scheduled occurrences (excludes canceled & completed)
    if (inst.status !== 'scheduled') continue;

    const hasExplicitReminders = Array.isArray(inst.reminderMinutes);
    if (hasExplicitReminders && inst.reminderMinutes.length === 0) {
      // Explicit empty array [] means muted by user
      continue;
    }

    if (inst.allDay) {
      if (!settings.allDayReminderEnabled) continue;
      if (!DATE_KEY_PATTERN.test(inst.occurrenceDate)) continue;
      const fireAtMs = buildLocalWallClockMs(inst.occurrenceDate, allDayHM.hour, allDayHM.minute);
      if (fireAtMs < windowStartMs || fireAtMs > windowEndMs) continue;

      const fireMinuteStamp = Math.floor(fireAtMs / 60_000);
      const dedupeKey = `allday:${inst.masterEventId}:${inst.occurrenceDate}:${fireMinuteStamp}`;
      candidateMap.set(dedupeKey, {
        dedupeKey,
        kind: 'all-day',
        title: `全天行程：${inst.title}`,
        body: inst.location ? `今日全天行程 · ${inst.location}` : '今日全天行程提醒',
        fireAtMs,
        eventId: inst.masterEventId,
        occurrenceDate: inst.occurrenceDate
      });
      continue;
    }

    const startMs = Date.parse(inst.startAt);
    if (Number.isNaN(startMs)) continue;

    const rawLeads = hasExplicitReminders ? inst.reminderMinutes : settings.defaultReminderMinutes;
    const uniqueLeads = Array.from(
      new Set(
        rawLeads.filter(
          (m): m is number => typeof m === 'number' && Number.isFinite(m) && m >= 0 && m <= 10080
        )
      )
    ).sort((a, b) => a - b);

    for (const leadMin of uniqueLeads) {
      const fireAtMs = startMs - leadMin * 60_000;
      if (fireAtMs < windowStartMs || fireAtMs > windowEndMs) continue;

      const fireMinuteStamp = Math.floor(fireAtMs / 60_000);
      const dedupeKey = `evt:${inst.masterEventId}:${inst.occurrenceDate}:${leadMin}:${fireMinuteStamp}`;
      const locationSuffix = inst.location ? ` · ${inst.location}` : '';
      candidateMap.set(dedupeKey, {
        dedupeKey,
        kind: 'event',
        title: leadMin === 0 ? `現在開始：${inst.title}` : `即將開始：${inst.title}`,
        body: `${formatReminderLeadText(leadMin)}${locationSuffix}`,
        fireAtMs,
        eventId: inst.masterEventId,
        occurrenceDate: inst.occurrenceDate,
        leadMinutes: leadMin
      });
    }
  }

  if (settings.taskDueReminderEnabled) {
    const taskHM = parseTimeHM(settings.taskDueReminderTime, 9, 0);
    for (const task of tasks) {
      if (task.completed) continue;
      if (!task.dueDate || !DATE_KEY_PATTERN.test(task.dueDate)) continue;

      const fireAtMs = buildLocalWallClockMs(task.dueDate, taskHM.hour, taskHM.minute);
      if (fireAtMs < windowStartMs || fireAtMs > windowEndMs) continue;

      const fireMinuteStamp = Math.floor(fireAtMs / 60_000);
      const dedupeKey = `task:${task.id}:${task.dueDate}:${fireMinuteStamp}`;
      candidateMap.set(dedupeKey, {
        dedupeKey,
        kind: 'task',
        title: `待辦到期：${task.title}`,
        body: `今日到期任務（預估 ${task.estimatedMinutes} 分鐘）`,
        fireAtMs,
        taskId: task.id,
        occurrenceDate: task.dueDate
      });
    }
  }

  for (const snooze of snoozes) {
    if (!Number.isFinite(snooze.fireAtMs)) continue;
    if (snooze.fireAtMs < windowStartMs || snooze.fireAtMs > windowEndMs) continue;

    const dedupeKey = `snooze:${snooze.id}:${Math.floor(snooze.fireAtMs / 1000)}`;
    candidateMap.set(dedupeKey, {
      dedupeKey,
      kind: snooze.kind,
      title: snooze.title,
      body: snooze.body,
      fireAtMs: snooze.fireAtMs,
      eventId: snooze.eventId,
      taskId: snooze.taskId,
      occurrenceDate: snooze.occurrenceDate,
      snoozeId: snooze.id
    });
  }

  return Array.from(candidateMap.values()).sort((a, b) => {
    if (a.fireAtMs !== b.fireAtMs) return a.fireAtMs - b.fireAtMs;
    return a.dedupeKey.localeCompare(b.dedupeKey);
  });
}

export function collectDueReminders(
  candidates: ScheduledReminderCandidate[],
  nowMs = Date.now(),
  graceWindowMs = DEFAULT_REMINDER_GRACE_WINDOW_MS
): ScheduledReminderCandidate[] {
  const safeGrace = Math.max(0, graceWindowMs);
  return candidates.filter((c) => c.fireAtMs <= nowMs && nowMs - c.fireAtMs <= safeGrace);
}

// ============================================================================
// Cross-Tab Fired Dedupe Lock (localStorage 48h TTL + BroadcastChannel)
// ============================================================================

function readPrunedFiredStore(nowMs: number): Record<string, number> {
  const merged: Record<string, number> = {};

  for (const [key, ts] of firedMemoryMap.entries()) {
    if (Number.isFinite(ts) && nowMs - ts <= FIRED_LOCK_TTL_MS) {
      merged[key] = ts;
    } else {
      firedMemoryMap.delete(key);
    }
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(FIRED_REMINDERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [key, val] of Object.entries(parsed)) {
            if (typeof val === 'number' && Number.isFinite(val) && nowMs - val <= FIRED_LOCK_TTL_MS) {
              if (merged[key] === undefined || val > merged[key]) {
                merged[key] = val;
              }
              firedMemoryMap.set(key, merged[key]);
            }
          }
        }
      }
    } catch {
      // Ignore storage read or JSON errors
    }
  }

  return merged;
}

function writeFiredStore(record: Record<string, number>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FIRED_REMINDERS_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Ignore quota / restricted storage errors
  }
}

interface BroadcastSubscriberEntry {
  callback: (message: NotificationBroadcastMessage) => void;
}

let sharedBroadcastChannel: BroadcastChannel | null = null;
let sharedBroadcastChannelCtor: typeof BroadcastChannel | null = null;
const activeBroadcastSubscribers = new Set<BroadcastSubscriberEntry>();

function closeSharedBroadcastChannel(): void {
  const ch = sharedBroadcastChannel;
  sharedBroadcastChannel = null;
  sharedBroadcastChannelCtor = null;
  if (ch) {
    try {
      ch.onmessage = null;
      ch.close();
    } catch {
      // Ignore close error in restricted runtimes
    }
  }
}

function handleIncomingBroadcastMessage(
  event: MessageEvent<NotificationBroadcastMessage>
): void {
  const data = event.data;
  if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
  // Filter out same-tab self-echo while allowing different-tab senderId and legacy payloads without senderId
  if (typeof data.senderId === 'string' && data.senderId === NOTIFICATION_BROADCAST_SENDER_ID) {
    return;
  }
  if (
    data.type === 'REMINDER_FIRED' &&
    typeof data.dedupeKey === 'string' &&
    data.dedupeKey.length > 0
  ) {
    const safeFiredAtMs =
      typeof data.firedAtMs === 'number' &&
      Number.isFinite(data.firedAtMs) &&
      data.firedAtMs > 0
        ? data.firedAtMs
        : Date.now();
    firedMemoryMap.set(data.dedupeKey, safeFiredAtMs);
  } else if (data.type === 'NOTIFICATIONS_CLEARED') {
    firedMemoryMap.clear();
  }
  for (const subscriber of Array.from(activeBroadcastSubscribers)) {
    if (!activeBroadcastSubscribers.has(subscriber)) continue;
    try {
      subscriber.callback(data);
    } catch {
      // Isolate individual subscriber failures
    }
  }
}

function ensureSharedBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') {
    closeSharedBroadcastChannel();
    return null;
  }
  if (sharedBroadcastChannel && sharedBroadcastChannelCtor === BroadcastChannel) {
    return sharedBroadcastChannel;
  }
  // Recreate cleanly if BroadcastChannel was not open yet or constructor was swapped (e.g., in tests)
  closeSharedBroadcastChannel();
  try {
    const ch = new BroadcastChannel(NOTIFICATION_BROADCAST_CHANNEL);
    ch.onmessage = handleIncomingBroadcastMessage;
    sharedBroadcastChannel = ch;
    sharedBroadcastChannelCtor = BroadcastChannel;
    return ch;
  } catch {
    return null;
  }
}

export function broadcastNotificationEvent(message: NotificationBroadcastMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const taggedMessage: NotificationBroadcastMessage = {
    ...message,
    senderId: NOTIFICATION_BROADCAST_SENDER_ID
  };

  if (sharedBroadcastChannel && sharedBroadcastChannelCtor === BroadcastChannel) {
    try {
      sharedBroadcastChannel.postMessage(taggedMessage);
      return;
    } catch {
      // Self-heal once if the singleton channel entered an invalid/closed state (e.g., InvalidStateError)
      closeSharedBroadcastChannel();
      if (activeBroadcastSubscribers.size > 0) {
        const healed = ensureSharedBroadcastChannel();
        if (healed) {
          try {
            healed.postMessage(taggedMessage);
          } catch {
            // Ignore secondary broadcast failure in restricted runtimes
          }
        }
        return;
      }
    }
  }

  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(NOTIFICATION_BROADCAST_CHANNEL);
    ch.postMessage(taggedMessage);
  } catch {
    // Ignore broadcast failures in restricted runtimes
  } finally {
    try {
      ch?.close();
    } catch {
      // Ignore close error
    }
  }
}

export function subscribeNotificationBroadcast(
  onMessage: (message: NotificationBroadcastMessage) => void
): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  const ch = ensureSharedBroadcastChannel();
  if (!ch) {
    return () => {};
  }

  const entry: BroadcastSubscriberEntry = { callback: onMessage };
  activeBroadcastSubscribers.add(entry);

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    activeBroadcastSubscribers.delete(entry);
    if (activeBroadcastSubscribers.size === 0) {
      closeSharedBroadcastChannel();
    }
  };
}

export function isReminderFired(dedupeKey: string, nowMs = Date.now()): boolean {
  const store = readPrunedFiredStore(nowMs);
  return Object.prototype.hasOwnProperty.call(store, dedupeKey);
}

export function claimReminderFiredLock(dedupeKey: string, nowMs = Date.now()): boolean {
  const store = readPrunedFiredStore(nowMs);
  if (Object.prototype.hasOwnProperty.call(store, dedupeKey)) {
    writeFiredStore(store);
    return false;
  }

  store[dedupeKey] = nowMs;
  firedMemoryMap.set(dedupeKey, nowMs);
  writeFiredStore(store);
  broadcastNotificationEvent({
    type: 'REMINDER_FIRED',
    dedupeKey,
    firedAtMs: nowMs
  });
  return true;
}

export function clearFiredReminderLocks(): void {
  firedMemoryMap.clear();
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(FIRED_REMINDERS_STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
  }
  broadcastNotificationEvent({
    type: 'NOTIFICATIONS_CLEARED',
    clearedAtMs: Date.now()
  });
}

export function __resetNotificationSchedulerForTests(): void {
  activeBroadcastSubscribers.clear();
  closeSharedBroadcastChannel();
  firedMemoryMap.clear();
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(FIRED_REMINDERS_STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
  }
}
