import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  Calendar,
  CalendarMember,
  CalendarRole,
  CalendarSetId,
  ColorMode,
  ColorToken,
  DesignTheme,
  EventComment,
  EventStatus,
  FocusSession,
  PriorityLevel,
  RecurrenceRule,
  ScheduleDataSnapshot,
  ScheduleEvent,
  ScheduleTask,
  Subtask,
  SyncQueueItem,
  SyncStatus,
  UserPreferences
} from '../types/schedule';
import {
  createCleanPersonalCalendar,
  isEmptyDefaultGuestSnapshot,
  normalizeNotificationSettings
} from '../data/seedData';
import { isValidUuid } from './memberAuthService';
import { supabase } from './supabaseClient';

// ============================================================================
// Bidirectional Cloud Sync, UUID Re-Keying, Offline Queue & Realtime Service
// ============================================================================

export type CloudSyncStatus = SyncStatus;

export interface CloudMergeResult {
  status: CloudSyncStatus;
  statusMessage: string;
  tablesMigrated: boolean;
  mergedSnapshot: ScheduleDataSnapshot;
  mergedPreferences: UserPreferences;
  remainingQueue: SyncQueueItem[];
  lastSyncedAt: string | null;
}

export interface ScheduleRealtimeCallbacks {
  onEventUpsert?: (event: ScheduleEvent) => void;
  onEventDelete?: (eventId: string) => void;
  onCommentUpsert?: (comment: EventComment) => void;
  onCommentDelete?: (commentId: string) => void;
  onCalendarChange?: () => void;
  onMemberChange?: () => void;
}

export interface JoinSharedRemoteResult {
  mode: 'cloud' | 'local-fallback';
  calendar: Calendar | null;
  events: ScheduleEvent[];
  comments: EventComment[];
  alreadyOwner?: boolean;
  error: string | null;
}

export interface CreateSharedCalendarRemoteResult {
  success: boolean;
  calendar: Calendar | null;
  error: string | null;
}

export interface SharedSnapshotRemoteResult {
  success: boolean;
  calendars: Calendar[];
  events: ScheduleEvent[];
  comments: EventComment[];
  error: string | null;
}

export interface SimpleRemoteActionResult {
  success: boolean;
  error: string | null;
}

export function generateUuidV4(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

export function isTableNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; status?: number; message?: string; details?: string };
  if (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42883' || e.status === 404) {
    return true;
  }
  const msg = `${e.message || ''} ${e.details || ''}`;
  return /relation .*mei_schedule_.* does not exist|could not find the table .*mei_schedule_|could not find the function .*mei_schedule_/i.test(
    msg
  );
}

export function isSchemaMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string; details?: string };
  if (e.code === '42703' || e.code === 'PGRST204') return true;
  const msg = `${e.message || ''} ${e.details || ''}`;
  return /column .*invite_expires_at.* does not exist|could not find the 'invite_expires_at' column/i.test(msg);
}

export function isRlsDeniedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; status?: number; message?: string };
  if (e.code === '42501' || e.status === 403) return true;
  return /row-level security policy|permission denied/i.test(String(e.message || ''));
}

export function isNetworkOrOfflineError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!error) return false;
  const msg = error instanceof Error ? error.message : String((error as { message?: string }).message || error);
  return /failed to fetch|network|timeout|offline|abort/i.test(msg);
}

/**
 * Guarantees personal non-shared calendars owned by `userId` always appear first
 * so default calendar lookups never fall back to a read-only shared calendar.
 */
export function sortCalendarsForUser(calendars: Calendar[], userId: string): Calendar[] {
  const rank = (c: Calendar): number => {
    if (!c.isShared && c.ownerId === userId) return 0;
    if (!c.isShared) return 1;
    if (c.isShared && c.ownerId === userId) return 2;
    return 3;
  };
  return calendars.slice().sort((a, b) => {
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  });
}

// ============================================================================
// Local-to-Cloud UUID Re-Keying
// ============================================================================

export function rekeyLocalDataForUser(
  snapshot: ScheduleDataSnapshot,
  preferences: UserPreferences,
  authUserId: string
): {
  snapshot: ScheduleDataSnapshot;
  preferences: UserPreferences;
  idMap: Map<string, string>;
} {
  const idMap = new Map<string, string>();
  const ensureUuid = (rawId: string): string => {
    if (isValidUuid(rawId)) return rawId;
    const existing = idMap.get(rawId);
    if (existing) return existing;
    const fresh = generateUuidV4();
    idMap.set(rawId, fresh);
    return fresh;
  };
  const mapUserId = (rawUserId: string): string => {
    if (!rawUserId || rawUserId === 'local-guest' || !isValidUuid(rawUserId)) {
      return authUserId;
    }
    return rawUserId;
  };

  for (const cal of snapshot.calendars) ensureUuid(cal.id);
  for (const evt of snapshot.events) ensureUuid(evt.id);
  for (const task of snapshot.tasks) ensureUuid(task.id);
  for (const cmt of snapshot.comments) ensureUuid(cmt.id);
  for (const sess of snapshot.focusSessions) ensureUuid(sess.id);

  const calendars: Calendar[] = snapshot.calendars.map((cal) => {
    const newId = ensureUuid(cal.id);
    const members: CalendarMember[] | undefined = cal.members?.map((m) => ({
      ...m,
      calendarId: newId,
      userId: mapUserId(m.userId)
    }));
    // Deduplicate members if demo IDs collapsed to authUserId
    const dedupedMembers = members
      ? Array.from(new Map(members.map((m) => [m.userId, m])).values())
      : undefined;
    return {
      ...cal,
      id: newId,
      ownerId: mapUserId(cal.ownerId),
      members: dedupedMembers
    };
  });

  const events: ScheduleEvent[] = snapshot.events.map((evt) => ({
    ...evt,
    id: ensureUuid(evt.id),
    calendarId: ensureUuid(evt.calendarId),
    creatorId: mapUserId(evt.creatorId)
  }));

  const tasks: ScheduleTask[] = snapshot.tasks.map((task) => ({
    ...task,
    id: ensureUuid(task.id),
    userId: mapUserId(task.userId),
    calendarId: task.calendarId ? ensureUuid(task.calendarId) : null,
    scheduledEventId: task.scheduledEventId ? ensureUuid(task.scheduledEventId) : null
  }));

  const comments: EventComment[] = snapshot.comments.map((cmt) => ({
    ...cmt,
    id: ensureUuid(cmt.id),
    eventId: ensureUuid(cmt.eventId),
    authorId: mapUserId(cmt.authorId)
  }));

  const focusSessions: FocusSession[] = snapshot.focusSessions.map((sess) => ({
    ...sess,
    id: ensureUuid(sess.id),
    userId: mapUserId(sess.userId),
    eventId: sess.eventId ? ensureUuid(sess.eventId) : null,
    taskId: sess.taskId ? ensureUuid(sess.taskId) : null
  }));

  return {
    snapshot: { calendars, events, tasks, comments, focusSessions },
    preferences: { ...preferences, userId: authUserId },
    idMap
  };
}

// ============================================================================
// Exact 7-Table Snake_Case <-> CamelCase Row Mappers
// ============================================================================

export function calendarToRow(cal: Calendar): Record<string, unknown> {
  return {
    id: cal.id,
    owner_id: cal.ownerId,
    name: cal.name.slice(0, 80),
    description: cal.description || '',
    color_token: cal.colorToken || 'sky',
    icon: cal.icon || 'calendar',
    calendar_set: cal.calendarSet || 'personal',
    is_shared: Boolean(cal.isShared),
    invite_code: cal.isShared && cal.inviteCode ? cal.inviteCode : null,
    invite_expires_at: cal.isShared ? (cal.inviteExpiresAt ?? null) : null,
    created_at: cal.createdAt,
    updated_at: cal.updatedAt
  };
}

export function rowToCalendar(row: Record<string, unknown>, members?: CalendarMember[]): Calendar {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    name: String(row.name || '行事曆'),
    description: String(row.description || ''),
    colorToken: (row.color_token as ColorToken) || 'sky',
    icon: String(row.icon || 'calendar'),
    calendarSet: (row.calendar_set as Exclude<CalendarSetId, 'all'>) || 'personal',
    isShared: Boolean(row.is_shared),
    inviteCode: row.invite_code ? String(row.invite_code) : null,
    inviteExpiresAt: row.invite_expires_at ? String(row.invite_expires_at) : null,
    visible: true,
    members: members || [],
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

export function calendarMemberToRow(m: CalendarMember): Record<string, unknown> {
  return {
    calendar_id: m.calendarId,
    user_id: m.userId,
    display_name: m.displayName.slice(0, 100),
    role: m.role,
    joined_at: m.joinedAt
  };
}

export function rowToCalendarMember(row: Record<string, unknown>): CalendarMember {
  return {
    calendarId: String(row.calendar_id),
    userId: String(row.user_id),
    displayName: String(row.display_name || '成員'),
    role: (row.role as CalendarRole) || 'viewer',
    joinedAt: String(row.joined_at || new Date().toISOString())
  };
}

function computeReleasedMinutes(
  status: EventStatus,
  startAt: string,
  endAt: string,
  completedAt?: string | null
): number | undefined {
  if (status !== 'completed' || !completedAt) return undefined;
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  const completedMs = Date.parse(completedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || Number.isNaN(completedMs)) return undefined;
  if (completedMs > startMs && completedMs < endMs) {
    return Math.max(1, Math.round((endMs - completedMs) / 60000));
  }
  return 0;
}

/**
 * Strictly omits non-SQL computed field `releasedMinutes` from DB payload
 */
export function eventToRow(evt: ScheduleEvent): Record<string, unknown> {
  return {
    id: evt.id,
    calendar_id: evt.calendarId,
    creator_id: evt.creatorId,
    title: evt.title.slice(0, 200),
    notes: evt.notes || '',
    location: evt.location || '',
    start_at: evt.startAt,
    end_at: evt.endAt,
    all_day: Boolean(evt.allDay),
    color_token: evt.colorToken || 'sky',
    category_tag: (evt.categoryTag || '一般').slice(0, 48),
    priority: evt.priority || 2,
    buffer_before_min: Math.max(0, Math.round(evt.bufferBeforeMin || 0)),
    buffer_after_min: Math.max(0, Math.round(evt.bufferAfterMin || 0)),
    is_flexible: Boolean(evt.isFlexible),
    status: evt.status || 'scheduled',
    completed_at: evt.completedAt || null,
    recurrence_rule: evt.recurrenceRule || null,
    subtasks: Array.isArray(evt.subtasks) ? evt.subtasks : [],
    reminder_minutes: Array.isArray(evt.reminderMinutes) ? evt.reminderMinutes : [15],
    external_uid: evt.externalUid || null,
    created_at: evt.createdAt,
    updated_at: evt.updatedAt
  };
}

export function rowToEvent(row: Record<string, unknown>): ScheduleEvent {
  const startAt = String(row.start_at);
  const endAt = String(row.end_at);
  const status = (row.status as EventStatus) || 'scheduled';
  const completedAt = row.completed_at ? String(row.completed_at) : null;
  const releasedMinutes = computeReleasedMinutes(status, startAt, endAt, completedAt);

  return {
    id: String(row.id),
    calendarId: String(row.calendar_id),
    creatorId: String(row.creator_id),
    title: String(row.title || '未命名行程'),
    notes: String(row.notes || ''),
    location: String(row.location || ''),
    startAt,
    endAt,
    allDay: Boolean(row.all_day),
    colorToken: (row.color_token as ColorToken) || 'sky',
    categoryTag: String(row.category_tag || '一般'),
    priority: (Number(row.priority) as PriorityLevel) || 2,
    bufferBeforeMin: Number(row.buffer_before_min) || 0,
    bufferAfterMin: Number(row.buffer_after_min) || 0,
    isFlexible: Boolean(row.is_flexible),
    status,
    completedAt,
    ...(releasedMinutes !== undefined ? { releasedMinutes } : {}),
    recurrenceRule: (row.recurrence_rule as RecurrenceRule | null) || null,
    subtasks: Array.isArray(row.subtasks) ? (row.subtasks as Subtask[]) : [],
    reminderMinutes: Array.isArray(row.reminder_minutes)
      ? (row.reminder_minutes as number[])
      : [15],
    externalUid: row.external_uid ? String(row.external_uid) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

export function taskToRow(task: ScheduleTask): Record<string, unknown> {
  return {
    id: task.id,
    user_id: task.userId,
    calendar_id: task.calendarId || null,
    scheduled_event_id: task.scheduledEventId || null,
    title: task.title.slice(0, 200),
    notes: task.notes || '',
    estimated_minutes: Math.max(5, Math.round(task.estimatedMinutes || 30)),
    priority: task.priority || 2,
    due_date: task.dueDate || null,
    category_tag: (task.categoryTag || '待辦').slice(0, 48),
    completed: Boolean(task.completed),
    subtasks: Array.isArray(task.subtasks) ? task.subtasks : [],
    sort_order: Number(task.sortOrder) || 0,
    created_at: task.createdAt,
    updated_at: task.updatedAt
  };
}

export function rowToTask(row: Record<string, unknown>): ScheduleTask {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    calendarId: row.calendar_id ? String(row.calendar_id) : null,
    scheduledEventId: row.scheduled_event_id ? String(row.scheduled_event_id) : null,
    title: String(row.title || '未命名待辦'),
    notes: String(row.notes || ''),
    estimatedMinutes: Number(row.estimated_minutes) || 30,
    priority: (Number(row.priority) as PriorityLevel) || 2,
    dueDate: row.due_date ? String(row.due_date) : null,
    categoryTag: String(row.category_tag || '待辦'),
    completed: Boolean(row.completed),
    subtasks: Array.isArray(row.subtasks) ? (row.subtasks as Subtask[]) : [],
    sortOrder: Number(row.sort_order) || 0,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

export function commentToRow(c: EventComment): Record<string, unknown> {
  return {
    id: c.id,
    event_id: c.eventId,
    author_id: c.authorId,
    author_name: c.authorName.slice(0, 100),
    body: c.body,
    created_at: c.createdAt
  };
}

export function rowToComment(row: Record<string, unknown>): EventComment {
  return {
    id: String(row.id),
    eventId: String(row.event_id),
    authorId: String(row.author_id),
    authorName: String(row.author_name || '成員'),
    body: String(row.body || ''),
    createdAt: String(row.created_at || new Date().toISOString())
  };
}

export function focusSessionToRow(s: FocusSession): Record<string, unknown> {
  return {
    id: s.id,
    user_id: s.userId,
    event_id: s.eventId || null,
    task_id: s.taskId || null,
    category_tag: (s.categoryTag || '專注').slice(0, 48),
    planned_minutes: Math.max(1, Math.round(s.plannedMinutes || 25)),
    actual_minutes: Math.max(0, Math.round(s.actualMinutes || 0)),
    completed: Boolean(s.completed),
    started_at: s.startedAt,
    ended_at: s.endedAt
  };
}

export function rowToFocusSession(row: Record<string, unknown>): FocusSession {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    eventId: row.event_id ? String(row.event_id) : null,
    taskId: row.task_id ? String(row.task_id) : null,
    categoryTag: String(row.category_tag || '專注'),
    plannedMinutes: Number(row.planned_minutes) || 25,
    actualMinutes: Number(row.actual_minutes) || 0,
    completed: Boolean(row.completed),
    startedAt: String(row.started_at || new Date().toISOString()),
    endedAt: String(row.ended_at || new Date().toISOString())
  };
}

export function preferencesToRow(p: UserPreferences): Record<string, unknown> {
  return {
    user_id: p.userId,
    design_theme: p.designTheme,
    color_mode: p.colorMode,
    work_start_hour: p.workStartHour,
    work_end_hour: p.workEndHour,
    default_event_minutes: p.defaultEventMinutes,
    week_starts_on: p.weekStartsOn,
    active_calendar_set: p.activeCalendarSet,
    updated_at: p.updatedAt
  };
}

export function rowToPreferences(row: Record<string, unknown>): UserPreferences {
  return {
    userId: String(row.user_id),
    designTheme: (row.design_theme as DesignTheme) || 'sky-glass',
    colorMode: (row.color_mode as ColorMode) || 'system',
    workStartHour: Number(row.work_start_hour ?? 9),
    workEndHour: Number(row.work_end_hour ?? 18),
    defaultEventMinutes: Number(row.default_event_minutes ?? 45),
    weekStartsOn: Number(row.week_starts_on ?? 1) === 0 ? 0 : 1,
    activeCalendarSet: (row.active_calendar_set as CalendarSetId) || 'all',
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

// ============================================================================
// Bidirectional LWW Merge & FK-Ordered Offline Sync Queue Flush
// ============================================================================

export function isIsoTimestampNewer(
  candidateTs?: string | null,
  baselineTs?: string | null
): boolean {
  const a = candidateTs ? Date.parse(candidateTs) : Number.NaN;
  const b = baselineTs ? Date.parse(baselineTs) : Number.NaN;
  if (Number.isFinite(a) && Number.isFinite(b)) {
    return a > b;
  }
  return (candidateTs || '') > (baselineTs || '');
}

function mergeByUpdatedAt<T extends { id: string; updatedAt: string }>(local: T[], remote: T[]): {
  merged: T[];
  toPush: T[];
} {
  const remoteMap = new Map(remote.map((item) => [item.id, item]));
  const mergedMap = new Map<string, T>(remoteMap);
  const toPush: T[] = [];

  for (const item of local) {
    const r = remoteMap.get(item.id);
    if (!r || isIsoTimestampNewer(item.updatedAt, r.updatedAt)) {
      mergedMap.set(item.id, item);
      toPush.push(item);
    }
  }
  return { merged: Array.from(mergedMap.values()), toPush };
}

const ENTITY_TABLE_MAP: Record<SyncQueueItem['entity'], string> = {
  calendars: 'mei_schedule_calendars',
  calendar_members: 'mei_schedule_calendar_members',
  events: 'mei_schedule_events',
  tasks: 'mei_schedule_tasks',
  event_comments: 'mei_schedule_event_comments',
  focus_sessions: 'mei_schedule_focus_sessions',
  preferences: 'mei_schedule_user_preferences'
};

const UPSERT_ORDER: SyncQueueItem['entity'][] = [
  'calendars',
  'calendar_members',
  'events',
  'tasks',
  'event_comments',
  'focus_sessions',
  'preferences'
];

const DELETE_ORDER: SyncQueueItem['entity'][] = [...UPSERT_ORDER].reverse();

export async function flushSyncQueue(
  userId: string,
  queue: SyncQueueItem[],
  customClient: SupabaseClient | null = supabase
): Promise<{
  status: CloudSyncStatus;
  remainingQueue: SyncQueueItem[];
  tablesMigrated: boolean;
}> {
  if (!queue.length) {
    return { status: 'synced', remainingQueue: [], tablesMigrated: true };
  }
  if (!isValidUuid(userId) || !customClient || typeof customClient.from !== 'function') {
    return { status: 'local-only', remainingQueue: queue, tablesMigrated: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'offline-queued', remainingQueue: queue, tablesMigrated: true };
  }

  // Compact queue: keep latest operation per (entity, recordId)
  const compactedMap = new Map<string, SyncQueueItem>();
  for (const item of queue) {
    compactedMap.set(`${item.entity}::${item.recordId}`, item);
  }
  const compacted = Array.from(compactedMap.values());

  const upserts = compacted
    .filter((i) => i.operation === 'upsert')
    .sort((a, b) => UPSERT_ORDER.indexOf(a.entity) - UPSERT_ORDER.indexOf(b.entity));
  const deletes = compacted
    .filter((i) => i.operation === 'delete')
    .sort((a, b) => DELETE_ORDER.indexOf(a.entity) - DELETE_ORDER.indexOf(b.entity));

  const failed: SyncQueueItem[] = [];

  for (const item of [...upserts, ...deletes]) {
    const tableName = ENTITY_TABLE_MAP[item.entity];
    try {
      if (item.operation === 'upsert' && item.payload) {
        const conflictCol =
          item.entity === 'preferences'
            ? 'user_id'
            : item.entity === 'calendar_members'
            ? 'calendar_id,user_id'
            : 'id';
        const { error } = await customClient
          .from(tableName)
          .upsert(item.payload, { onConflict: conflictCol });
        if (error) {
          if (isTableNotFoundError(error)) {
            return { status: 'local-only', remainingQueue: compacted, tablesMigrated: false };
          }
          if (item.retryCount < 10) {
            failed.push({ ...item, retryCount: item.retryCount + 1 });
          }
        }
      } else if (item.operation === 'delete') {
        let error: unknown = null;
        if (item.entity === 'calendar_members') {
          const payloadCalId =
            typeof item.payload?.calendar_id === 'string' ? item.payload.calendar_id : '';
          const payloadUserId =
            typeof item.payload?.user_id === 'string' ? item.payload.user_id : '';
          const [splitCalId, splitUserId] = item.recordId.split('::');
          const targetCalId = payloadCalId || splitCalId || '';
          const targetUserId = payloadUserId || splitUserId || '';
          if (targetCalId && targetUserId) {
            const res = await customClient
              .from(tableName)
              .delete()
              .eq('calendar_id', targetCalId)
              .eq('user_id', targetUserId);
            error = res.error;
          }
        } else {
          const idCol = item.entity === 'preferences' ? 'user_id' : 'id';
          const res = await customClient.from(tableName).delete().eq(idCol, item.recordId);
          error = res.error;
        }
        if (error) {
          if (isTableNotFoundError(error)) {
            return { status: 'local-only', remainingQueue: compacted, tablesMigrated: false };
          }
          if (item.retryCount < 10) {
            failed.push({ ...item, retryCount: item.retryCount + 1 });
          }
        }
      }
    } catch (err) {
      if (isTableNotFoundError(err)) {
        return { status: 'local-only', remainingQueue: compacted, tablesMigrated: false };
      }
      if (item.retryCount < 10) {
        failed.push({ ...item, retryCount: item.retryCount + 1 });
      }
    }
  }

  return {
    status: failed.length > 0 ? 'offline-queued' : 'synced',
    remainingQueue: failed,
    tablesMigrated: true
  };
}

export async function addEventCommentRemote(
  comment: EventComment,
  customClient: SupabaseClient | null = supabase
): Promise<SimpleRemoteActionResult & { rlsDenied?: boolean }> {
  if (!isValidUuid(comment.authorId) || !isValidUuid(comment.eventId) || !customClient || typeof customClient.from !== 'function') {
    return { success: false, error: null };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { success: false, error: null };
  }
  try {
    const { error } = await customClient
      .from('mei_schedule_event_comments')
      .upsert(commentToRow(comment), { onConflict: 'id' });
    if (error) {
      if (isRlsDeniedError(error)) {
        return {
          success: false,
          rlsDenied: true,
          error:
            '雲端資料庫尚未開放檢視者留言權限，請於 Supabase SQL Editor 執行 supabase/mei_schedule_shared_and_cleanup_migration.sql 後再試。'
        };
      }
      return { success: false, error: String(error.message || '同步留言失敗') };
    }
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : '同步留言失敗' };
  }
}

export async function mergeLocalAndCloudOnSignIn(
  userId: string,
  localSnapshot: ScheduleDataSnapshot,
  localPrefs: UserPreferences,
  pendingQueue: SyncQueueItem[] = [],
  customClient: SupabaseClient | null = supabase
): Promise<CloudMergeResult> {
  if (!isValidUuid(userId) || !customClient || typeof customClient.from !== 'function') {
    return {
      status: 'local-only',
      statusMessage: '',
      tablesMigrated: false,
      mergedSnapshot: localSnapshot,
      mergedPreferences: localPrefs,
      remainingQueue: pendingQueue,
      lastSyncedAt: null
    };
  }

  const rekeyed = rekeyLocalDataForUser(localSnapshot, localPrefs, userId);

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      status: 'offline-queued',
      statusMessage: '目前離線，變更將於恢復連線後自動同步',
      tablesMigrated: true,
      mergedSnapshot: rekeyed.snapshot,
      mergedPreferences: rekeyed.preferences,
      remainingQueue: pendingQueue,
      lastSyncedAt: null
    };
  }

  try {
    const [calRes, memRes, evtRes, taskRes, cmtRes, focusRes, prefRes] = await Promise.all([
      customClient.from('mei_schedule_calendars').select('*'),
      customClient.from('mei_schedule_calendar_members').select('*'),
      customClient.from('mei_schedule_events').select('*'),
      customClient.from('mei_schedule_tasks').select('*'),
      customClient.from('mei_schedule_event_comments').select('*'),
      customClient.from('mei_schedule_focus_sessions').select('*'),
      customClient.from('mei_schedule_user_preferences').select('*').eq('user_id', userId).maybeSingle()
    ]);

    const firstError =
      calRes.error ||
      memRes.error ||
      evtRes.error ||
      taskRes.error ||
      cmtRes.error ||
      focusRes.error ||
      prefRes.error;

    if (firstError) {
      if (isTableNotFoundError(firstError)) {
        return {
          status: 'local-only',
          statusMessage: '本機離線模式（雲端表待啟用）',
          tablesMigrated: false,
          mergedSnapshot: rekeyed.snapshot,
          mergedPreferences: rekeyed.preferences,
          remainingQueue: pendingQueue,
          lastSyncedAt: null
        };
      }
      if (isNetworkOrOfflineError(firstError)) {
        return {
          status: 'offline-queued',
          statusMessage: '網路暫時無法連線，已保留本機排程資料',
          tablesMigrated: true,
          mergedSnapshot: rekeyed.snapshot,
          mergedPreferences: rekeyed.preferences,
          remainingQueue: pendingQueue,
          lastSyncedAt: null
        };
      }
      return {
        status: 'error',
        statusMessage: '雲端同步暫時異常，已安全保留本機資料',
        tablesMigrated: true,
        mergedSnapshot: rekeyed.snapshot,
        mergedPreferences: rekeyed.preferences,
        remainingQueue: pendingQueue,
        lastSyncedAt: null
      };
    }

    const remoteMembers = ((memRes.data || []) as Record<string, unknown>[]).map(rowToCalendarMember);
    const membersByCal = new Map<string, CalendarMember[]>();
    for (const m of remoteMembers) {
      const list = membersByCal.get(m.calendarId) || [];
      list.push(m);
      membersByCal.set(m.calendarId, list);
    }

    const remoteCalendars = ((calRes.data || []) as Record<string, unknown>[]).map((r) =>
      rowToCalendar(r, membersByCal.get(String(r.id)) || [])
    );
    const remoteEvents = ((evtRes.data || []) as Record<string, unknown>[]).map(rowToEvent);
    const remoteTasks = ((taskRes.data || []) as Record<string, unknown>[]).map(rowToTask);
    const remoteComments = ((cmtRes.data || []) as Record<string, unknown>[]).map(rowToComment);
    const remoteFocus = ((focusRes.data || []) as Record<string, unknown>[]).map(rowToFocusSession);
    const remotePref = prefRes.data ? rowToPreferences(prefRes.data as Record<string, unknown>) : null;

    // Skip pushing an untouched default empty guest calendar when remote account already has calendars
    const emptyDefaultGuest = isEmptyDefaultGuestSnapshot(localSnapshot);
    const remoteCalIdSet = new Set(remoteCalendars.map((c) => c.id));
    const localCalendarsEligible =
      emptyDefaultGuest && remoteCalendars.length > 0
        ? []
        : rekeyed.snapshot.calendars.filter(
            (c) => c.ownerId === userId || remoteCalIdSet.has(c.id)
          );

    // 1. Merge Calendars
    const calMerge = mergeByUpdatedAt(localCalendarsEligible, remoteCalendars);
    let mergedCalendars = sortCalendarsForUser(calMerge.merged, userId);
    const calendarsToPush = calMerge.toPush.filter((c) => c.ownerId === userId);

    // Ensure brand-new cloud accounts with 0 calendars receive 1 clean random-UUID "我的行事曆"
    if (mergedCalendars.length === 0) {
      const freshPersonal = createCleanPersonalCalendar(userId);
      mergedCalendars = [freshPersonal];
      calendarsToPush.push(freshPersonal);
    }

    // Build writable calendar set (owner or editor only; viewer events must never be pushed)
    const writableCalIds = new Set<string>();
    for (const cal of mergedCalendars) {
      if (cal.ownerId === userId) {
        writableCalIds.add(cal.id);
      } else {
        const membership = cal.members?.find((m) => m.userId === userId);
        if (membership && (membership.role === 'owner' || membership.role === 'editor')) {
          writableCalIds.add(cal.id);
        }
      }
    }

    // 2. Merge Events (dedup by id OR matching externalUid)
    const remoteByExtUid = new Map<string, ScheduleEvent>();
    for (const r of remoteEvents) {
      if (r.externalUid) remoteByExtUid.set(r.externalUid, r);
    }
    const localEventsNormalized = rekeyed.snapshot.events.map((evt) => {
      if (evt.externalUid && remoteByExtUid.has(evt.externalUid)) {
        const match = remoteByExtUid.get(evt.externalUid)!;
        return { ...evt, id: match.id };
      }
      return evt;
    });
    const evtMerge = mergeByUpdatedAt(localEventsNormalized, remoteEvents);
    const eventsToPush = evtMerge.toPush.filter((e) => writableCalIds.has(e.calendarId));

    // 3. Merge Tasks (strictly own tasks)
    const taskMerge = mergeByUpdatedAt(
      rekeyed.snapshot.tasks.filter((t) => t.userId === userId),
      remoteTasks
    );
    const tasksToPush = taskMerge.toPush.filter((t) => t.userId === userId);

    // 4. Union Comments (push strictly own comments)
    const commentMap = new Map<string, EventComment>();
    for (const c of remoteComments) commentMap.set(c.id, c);
    const commentsToPush: EventComment[] = [];
    for (const c of rekeyed.snapshot.comments) {
      if (!commentMap.has(c.id)) {
        commentMap.set(c.id, c);
        if (c.authorId === userId) {
          commentsToPush.push(c);
        }
      }
    }
    const mergedComments = Array.from(commentMap.values()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );

    // 5. Union Focus Sessions (strictly own sessions)
    const focusMap = new Map<string, FocusSession>();
    for (const f of remoteFocus) focusMap.set(f.id, f);
    const focusToPush: FocusSession[] = [];
    for (const f of rekeyed.snapshot.focusSessions) {
      if (!focusMap.has(f.id)) {
        focusMap.set(f.id, f);
        if (f.userId === userId) {
          focusToPush.push(f);
        }
      }
    }
    const mergedFocus = Array.from(focusMap.values());

    // 6. Merge Preferences (preserve local-first autoWrapTitles & notificationSettings without PGRST204)
    const baseMergedPrefs =
      remotePref && !isIsoTimestampNewer(rekeyed.preferences.updatedAt, remotePref.updatedAt)
        ? remotePref
        : rekeyed.preferences;
    const mergedPreferences: UserPreferences = {
      ...baseMergedPrefs,
      autoWrapTitles:
        baseMergedPrefs.autoWrapTitles !== undefined
          ? baseMergedPrefs.autoWrapTitles
          : rekeyed.preferences.autoWrapTitles ?? true,
      notificationSettings: normalizeNotificationSettings(
        baseMergedPrefs.notificationSettings ?? rekeyed.preferences.notificationSettings
      )
    };

    // 7. Push local-only / newer records in FK-safe order AND strictly inspect every { error }
    const nowIso = new Date().toISOString();
    const failedPushOps: SyncQueueItem[] = [];
    let pushHadError = false;
    let pushTablesMissing = false;

    const recordUpsertBatch = async (
      entity: SyncQueueItem['entity'],
      rows: Array<{ recordId: string; payload: Record<string, unknown> }>,
      onConflict: string
    ) => {
      if (rows.length === 0) return;
      const tableName = ENTITY_TABLE_MAP[entity];
      const res = await customClient
        .from(tableName)
        .upsert(
          rows.map((r) => r.payload),
          { onConflict }
        );
      const err = res?.error ?? null;
      if (err) {
        if (isTableNotFoundError(err)) {
          pushTablesMissing = true;
          return;
        }
        pushHadError = true;
        for (const r of rows) {
          failedPushOps.push({
            id: generateUuidV4(),
            entity,
            operation: 'upsert',
            recordId: r.recordId,
            payload: r.payload,
            queuedAt: nowIso,
            retryCount: 1
          });
        }
      }
    };

    await recordUpsertBatch(
      'calendars',
      calendarsToPush.map((c) => ({ recordId: c.id, payload: calendarToRow(c) })),
      'id'
    );

    const ownerMembersToPush: CalendarMember[] = calendarsToPush
      .filter((c) => c.isShared && c.ownerId === userId)
      .map((c) => {
        const existingOwner = c.members?.find((m) => m.userId === userId);
        return {
          calendarId: c.id,
          userId,
          displayName: existingOwner?.displayName || '擁有者',
          role: 'owner' as const,
          joinedAt: existingOwner?.joinedAt || c.createdAt
        };
      });

    await recordUpsertBatch(
      'calendar_members',
      ownerMembersToPush.map((m) => ({
        recordId: `${m.calendarId}::${m.userId}`,
        payload: calendarMemberToRow(m)
      })),
      'calendar_id,user_id'
    );

    await recordUpsertBatch(
      'events',
      eventsToPush.map((e) => ({ recordId: e.id, payload: eventToRow(e) })),
      'id'
    );
    await recordUpsertBatch(
      'tasks',
      tasksToPush.map((t) => ({ recordId: t.id, payload: taskToRow(t) })),
      'id'
    );
    await recordUpsertBatch(
      'event_comments',
      commentsToPush.map((c) => ({ recordId: c.id, payload: commentToRow(c) })),
      'id'
    );
    await recordUpsertBatch(
      'focus_sessions',
      focusToPush.map((f) => ({ recordId: f.id, payload: focusSessionToRow(f) })),
      'id'
    );
    await recordUpsertBatch(
      'preferences',
      [{ recordId: mergedPreferences.userId, payload: preferencesToRow(mergedPreferences) }],
      'user_id'
    );

    if (pushTablesMissing) {
      return {
        status: 'local-only',
        statusMessage: '本機離線模式（雲端表待啟用）',
        tablesMigrated: false,
        mergedSnapshot: {
          calendars: mergedCalendars,
          events: evtMerge.merged,
          tasks: taskMerge.merged.sort((a, b) => a.sortOrder - b.sortOrder),
          comments: mergedComments,
          focusSessions: mergedFocus
        },
        mergedPreferences,
        remainingQueue: pendingQueue,
        lastSyncedAt: null
      };
    }

    const flushRes = await flushSyncQueue(userId, pendingQueue, customClient);
    const combinedRemaining = [...flushRes.remainingQueue, ...failedPushOps];
    const finalStatus: CloudSyncStatus =
      !flushRes.tablesMigrated
        ? 'local-only'
        : pushHadError
          ? 'error'
          : combinedRemaining.length > 0
            ? 'offline-queued'
            : flushRes.status;
    const finalMessage =
      pushHadError
        ? '部分資料雲端寫入異常，已加入重試佇列'
        : combinedRemaining.length > 0
          ? '部分離線變更待重試同步'
          : '雲端即時同步已連線';
    const lastSyncedAt = finalStatus === 'synced' ? new Date().toISOString() : null;

    return {
      status: finalStatus,
      statusMessage: finalMessage,
      tablesMigrated: flushRes.tablesMigrated,
      mergedSnapshot: {
        calendars: mergedCalendars,
        events: evtMerge.merged,
        tasks: taskMerge.merged.sort((a, b) => a.sortOrder - b.sortOrder),
        comments: mergedComments,
        focusSessions: mergedFocus
      },
      mergedPreferences,
      remainingQueue: combinedRemaining,
      lastSyncedAt
    };
  } catch (err) {
    if (isTableNotFoundError(err)) {
      return {
        status: 'local-only',
        statusMessage: '本機離線模式（雲端表待啟用）',
        tablesMigrated: false,
        mergedSnapshot: rekeyed.snapshot,
        mergedPreferences: rekeyed.preferences,
        remainingQueue: pendingQueue,
        lastSyncedAt: null
      };
    }
    return {
      status: isNetworkOrOfflineError(err) ? 'offline-queued' : 'error',
      statusMessage: '雲端同步暫時中斷，已安全保留本機排程',
      tablesMigrated: true,
      mergedSnapshot: rekeyed.snapshot,
      mergedPreferences: rekeyed.preferences,
      remainingQueue: pendingQueue,
      lastSyncedAt: null
    };
  }
}

const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Cryptographically secure invite code generator (Web Crypto CSPRNG, zero modulo bias since 256 % 32 === 0).
 */
export function generateSecureInviteCode(length = 8): string {
  const safeLen = Math.max(6, Math.min(12, Math.floor(length)));
  const bytes = new Uint8Array(safeLen);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error('Secure Web Crypto API unavailable for invite code generation');
  }
  let code = '';
  for (let i = 0; i < safeLen; i++) {
    code += INVITE_CODE_ALPHABET[bytes[i] % INVITE_CODE_ALPHABET.length];
  }
  return code;
}

export interface RotateInviteCodeRemoteResult {
  mode: 'cloud' | 'local-fallback';
  inviteCode: string | null;
  inviteExpiresAt: string | null;
  updatedAt?: string | null;
  error: string | null;
}

export async function createSharedCalendarRemote(
  calInput: {
    id?: string;
    ownerId: string;
    name: string;
    description?: string;
    colorToken?: ColorToken;
    icon?: string;
    inviteCode?: string;
    validDays?: number;
  },
  ownerDisplayName: string,
  customClient: SupabaseClient | null = supabase
): Promise<CreateSharedCalendarRemoteResult> {
  if (!isValidUuid(calInput.ownerId)) {
    return {
      success: false,
      calendar: null,
      error: '請先登入咩創意雲端會員帳號，才能建立多人共享日曆。'
    };
  }
  if (!customClient || typeof customClient.from !== 'function') {
    return {
      success: false,
      calendar: null,
      error: '雲端服務尚未初始化，請稍後再試。'
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      success: false,
      calendar: null,
      error: '目前處於離線狀態，無法建立雲端共享日曆。請恢復網路連線後再試。'
    };
  }

  const nowIso = new Date().toISOString();
  const validDays = Math.max(1, Math.min(30, Math.floor(calInput.validDays ?? 7)));
  const expiresAt = new Date(Date.now() + validDays * 86_400_000).toISOString();
  const calId = calInput.id && isValidUuid(calInput.id) ? calInput.id : generateUuidV4();
  const safeName = calInput.name.trim().slice(0, 80) || '共享行事曆';
  const safeDesc = (calInput.description || '').trim() || '多人協作共享日曆';
  const safeOwnerName = (ownerDisplayName || '擁有者').trim().slice(0, 100) || '擁有者';

  for (let attempt = 0; attempt < 3; attempt++) {
    const inviteCode =
      attempt === 0 && calInput.inviteCode
        ? calInput.inviteCode.trim().toUpperCase()
        : generateSecureInviteCode(8);

    const ownerMember: CalendarMember = {
      calendarId: calId,
      userId: calInput.ownerId,
      displayName: safeOwnerName,
      role: 'owner',
      joinedAt: nowIso
    };

    const candidate: Calendar = {
      id: calId,
      ownerId: calInput.ownerId,
      name: safeName,
      description: safeDesc,
      colorToken: calInput.colorToken || 'violet',
      icon: calInput.icon || 'users',
      calendarSet: 'shared',
      isShared: true,
      inviteCode,
      inviteExpiresAt: expiresAt,
      visible: true,
      members: [ownerMember],
      createdAt: nowIso,
      updatedAt: nowIso
    };

    try {
      const { error: insertErr } = await customClient
        .from('mei_schedule_calendars')
        .insert(calendarToRow(candidate));

      if (insertErr) {
        const errCode = String((insertErr as { code?: string }).code || '');
        if (errCode === '23505' && attempt < 2) {
          continue;
        }
        if (isTableNotFoundError(insertErr) || isSchemaMissingColumnError(insertErr)) {
          return {
            success: false,
            calendar: null,
            error:
              '雲端共享日曆資料表尚未完成最新升級，請於 Supabase SQL Editor 執行 supabase/mei_schedule_shared_and_cleanup_migration.sql 後再試。'
          };
        }
        if (isRlsDeniedError(insertErr)) {
          return {
            success: false,
            calendar: null,
            error:
              '雲端權限驗證未通過（RLS 42501），請重新登入會員或確認已套用最新資料庫遷移腳本。'
          };
        }
        if (isNetworkOrOfflineError(insertErr)) {
          return {
            success: false,
            calendar: null,
            error: '網路連線異常，無法建立雲端共享日曆，請稍後再試。'
          };
        }
        return {
          success: false,
          calendar: null,
          error: String(insertErr.message || '建立雲端共享日曆失敗，請稍後再試。')
        };
      }

      // Immediately write authoritative owner membership row with real displayName
      const { error: memberErr } = await customClient
        .from('mei_schedule_calendar_members')
        .upsert(calendarMemberToRow(ownerMember), { onConflict: 'calendar_id,user_id' });

      if (memberErr) {
        // Rollback orphan calendar row cleanly
        try {
          await customClient
            .from('mei_schedule_calendars')
            .delete()
            .eq('id', candidate.id)
            .eq('owner_id', candidate.ownerId);
        } catch {
          // Ignore rollback errors
        }
        return {
          success: false,
          calendar: null,
          error: isRlsDeniedError(memberErr)
            ? '寫入共享日曆擁有者成員權限遭拒，請確認資料庫已套用最新遷移腳本。'
            : String(memberErr.message || '建立共享日曆擁有者成員資料失敗，請稍後再試。')
        };
      }

      return { success: true, calendar: candidate, error: null };
    } catch (err) {
      if (isNetworkOrOfflineError(err)) {
        return {
          success: false,
          calendar: null,
          error: '網路連線中斷，無法建立雲端共享日曆，請稍後再試。'
        };
      }
      return {
        success: false,
        calendar: null,
        error: err instanceof Error ? err.message : '建立雲端共享日曆失敗，請稍後再試。'
      };
    }
  }

  return {
    success: false,
    calendar: null,
    error: '邀請碼產生連續發生衝突，請重新點擊建立再試一次。'
  };
}

export async function fetchSharedCalendarsSnapshotRemote(
  userId: string,
  customClient: SupabaseClient | null = supabase
): Promise<SharedSnapshotRemoteResult> {
  if (!isValidUuid(userId) || !customClient || typeof customClient.from !== 'function') {
    return { success: false, calendars: [], events: [], comments: [], error: '尚未登入雲端會員' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { success: false, calendars: [], events: [], comments: [], error: '目前處於離線狀態' };
  }

  try {
    const calRes = await customClient
      .from('mei_schedule_calendars')
      .select('*')
      .eq('is_shared', true);

    if (calRes.error) {
      return {
        success: false,
        calendars: [],
        events: [],
        comments: [],
        error: String(calRes.error.message || '無法重新整理共享日曆')
      };
    }

    const calRows = (calRes.data || []) as Record<string, unknown>[];
    if (calRows.length === 0) {
      return { success: true, calendars: [], events: [], comments: [], error: null };
    }

    const calIds = calRows.map((r) => String(r.id));
    const [memRes, evtRes] = await Promise.all([
      customClient.from('mei_schedule_calendar_members').select('*').in('calendar_id', calIds),
      customClient.from('mei_schedule_events').select('*').in('calendar_id', calIds)
    ]);

    if (memRes.error || evtRes.error) {
      return {
        success: false,
        calendars: [],
        events: [],
        comments: [],
        error: String(memRes.error?.message || evtRes.error?.message || '讀取共享日曆成員或行程失敗')
      };
    }

    const members = ((memRes.data || []) as Record<string, unknown>[]).map(rowToCalendarMember);
    const membersByCal = new Map<string, CalendarMember[]>();
    for (const m of members) {
      const list = membersByCal.get(m.calendarId) || [];
      list.push(m);
      membersByCal.set(m.calendarId, list);
    }

    const calendars = sortCalendarsForUser(
      calRows.map((r) => rowToCalendar(r, membersByCal.get(String(r.id)) || [])),
      userId
    );
    const events = ((evtRes.data || []) as Record<string, unknown>[]).map(rowToEvent);

    let comments: EventComment[] = [];
    if (events.length > 0) {
      const eventIds = events.map((e) => e.id);
      const cmtRes = await customClient
        .from('mei_schedule_event_comments')
        .select('*')
        .in('event_id', eventIds);
      if (!cmtRes.error && cmtRes.data) {
        comments = (cmtRes.data as Record<string, unknown>[])
          .map(rowToComment)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }
    }

    return { success: true, calendars, events, comments, error: null };
  } catch (err) {
    return {
      success: false,
      calendars: [],
      events: [],
      comments: [],
      error: err instanceof Error ? err.message : '重新整理共享日曆失敗'
    };
  }
}

export async function leaveSharedCalendarRemote(
  calendarId: string,
  userId: string,
  customClient: SupabaseClient | null = supabase
): Promise<SimpleRemoteActionResult> {
  if (!isValidUuid(calendarId) || !isValidUuid(userId)) {
    return { success: false, error: '無效的共享日曆或會員識別碼' };
  }
  if (!customClient || typeof customClient.from !== 'function') {
    return { success: false, error: '雲端服務尚未就緒' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { success: false, error: '目前處於離線狀態，無法退出雲端共享日曆。' };
  }
  try {
    const { error } = await customClient
      .from('mei_schedule_calendar_members')
      .delete()
      .eq('calendar_id', calendarId)
      .eq('user_id', userId);
    if (error) {
      return {
        success: false,
        error: isRlsDeniedError(error)
          ? '無法退出共享日曆，擁有者無法直接退出自己建立的群組。'
          : String(error.message || '退出共享日曆失敗，請稍後再試。')
      };
    }
    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '退出共享日曆失敗'
    };
  }
}

export async function deleteSharedCalendarRemote(
  calendarId: string,
  ownerId: string,
  customClient: SupabaseClient | null = supabase
): Promise<SimpleRemoteActionResult> {
  if (!isValidUuid(calendarId) || !isValidUuid(ownerId)) {
    return { success: false, error: '無效的共享日曆或擁有者識別碼' };
  }
  if (!customClient || typeof customClient.from !== 'function') {
    return { success: false, error: '雲端服務尚未就緒' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { success: false, error: '目前處於離線狀態，無法刪除雲端共享日曆。' };
  }
  try {
    const { error } = await customClient
      .from('mei_schedule_calendars')
      .delete()
      .eq('id', calendarId)
      .eq('owner_id', ownerId);
    if (error) {
      return {
        success: false,
        error: isRlsDeniedError(error)
          ? '僅共享日曆擁有者可刪除整個共享群組。'
          : String(error.message || '刪除共享日曆失敗，請稍後再試。')
      };
    }
    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '刪除共享日曆失敗'
    };
  }
}

export async function updateSharedCalendarMemberRoleRemote(
  calendarId: string,
  targetUserId: string,
  role: Exclude<CalendarRole, 'owner'>,
  customClient: SupabaseClient | null = supabase
): Promise<SimpleRemoteActionResult> {
  if (!isValidUuid(calendarId) || !isValidUuid(targetUserId)) {
    return { success: false, error: '無效的成員識別碼' };
  }
  if (!customClient || typeof customClient.from !== 'function') {
    return { success: false, error: '雲端服務尚未就緒' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { success: false, error: '目前處於離線狀態' };
  }
  try {
    const { error } = await customClient
      .from('mei_schedule_calendar_members')
      .update({ role })
      .eq('calendar_id', calendarId)
      .eq('user_id', targetUserId);
    if (error) {
      return {
        success: false,
        error: isRlsDeniedError(error)
          ? '僅共享日曆擁有者可變更成員權限。'
          : String(error.message || '變更成員權限失敗')
      };
    }
    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '變更成員權限失敗'
    };
  }
}

export async function rotateSharedInviteCodeRemote(
  calendarId: string,
  validDays = 7,
  customClient: SupabaseClient | null = supabase
): Promise<RotateInviteCodeRemoteResult> {
  if (!isValidUuid(calendarId)) {
    return { mode: 'local-fallback', inviteCode: null, inviteExpiresAt: null, error: null };
  }
  if (!customClient || typeof customClient.rpc !== 'function') {
    return { mode: 'local-fallback', inviteCode: null, inviteExpiresAt: null, error: null };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { mode: 'local-fallback', inviteCode: null, inviteExpiresAt: null, error: null };
  }

  const clampedDays = Math.max(1, Math.min(30, Math.floor(validDays)));
  try {
    const { data, error } = await customClient.rpc('mei_schedule_rotate_invite_code', {
      p_calendar_id: calendarId,
      p_valid_days: clampedDays
    });
    if (error) {
      if (isTableNotFoundError(error) || isNetworkOrOfflineError(error)) {
        return { mode: 'local-fallback', inviteCode: null, inviteExpiresAt: null, error: null };
      }
      const rawMsg = String(error.message || '');
      const friendly = /only the calendar owner/i.test(rawMsg)
        ? '僅日曆擁有者可輪替共享邀請碼。'
        : /authentication required/i.test(rawMsg)
          ? '請先登入咩創意雲端會員帳號後再輪替邀請碼。'
          : rawMsg || '輪替邀請碼失敗，請稍後再試。';
      return { mode: 'cloud', inviteCode: null, inviteExpiresAt: null, error: friendly };
    }

    const rotated = typeof data === 'string' && data.trim().length >= 6 ? data.trim().toUpperCase() : null;
    if (!rotated) {
      return { mode: 'cloud', inviteCode: null, inviteExpiresAt: null, error: '伺服器未回傳有效邀請碼' };
    }

    // Read back authoritative invite_code, invite_expires_at & updated_at from DB when client.from is available
    let authoritativeCode = rotated;
    let authoritativeExpiresAt: string | null = null;
    let authoritativeUpdatedAt: string | null = null;
    if (typeof customClient.from === 'function') {
      try {
        const readBack = await customClient
          .from('mei_schedule_calendars')
          .select('invite_code, invite_expires_at, updated_at')
          .eq('id', calendarId)
          .maybeSingle();
        if (!readBack.error && readBack.data) {
          const row = readBack.data as Record<string, unknown>;
          if (typeof row.invite_code === 'string' && row.invite_code.trim().length >= 6) {
            authoritativeCode = row.invite_code.trim().toUpperCase();
          }
          if (typeof row.invite_expires_at === 'string' && row.invite_expires_at) {
            authoritativeExpiresAt = row.invite_expires_at;
          }
          if (typeof row.updated_at === 'string' && row.updated_at) {
            authoritativeUpdatedAt = row.updated_at;
          }
        }
      } catch {
        // Fallback to local estimate below
      }
    }

    const expiresAt =
      authoritativeExpiresAt || new Date(Date.now() + clampedDays * 86_400_000).toISOString();
    return {
      mode: 'cloud',
      inviteCode: authoritativeCode,
      inviteExpiresAt: expiresAt,
      updatedAt: authoritativeUpdatedAt,
      error: null
    };
  } catch (err) {
    if (isTableNotFoundError(err) || isNetworkOrOfflineError(err)) {
      return { mode: 'local-fallback', inviteCode: null, inviteExpiresAt: null, error: null };
    }
    return {
      mode: 'cloud',
      inviteCode: null,
      inviteExpiresAt: null,
      error: err instanceof Error ? err.message : '輪替邀請碼失敗'
    };
  }
}

export async function joinSharedCalendarRemote(
  inviteCode: string,
  displayName: string,
  customClient: SupabaseClient | null = supabase,
  currentUserId?: string
): Promise<JoinSharedRemoteResult> {
  const cleanCode = inviteCode.trim().toUpperCase();
  if (!cleanCode) {
    return { mode: 'local-fallback', calendar: null, events: [], comments: [], error: '請輸入有效的邀請碼' };
  }
  if (!customClient || typeof customClient.rpc !== 'function') {
    return { mode: 'local-fallback', calendar: null, events: [], comments: [], error: null };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { mode: 'local-fallback', calendar: null, events: [], comments: [], error: null };
  }

  try {
    const { data: calendarId, error } = await customClient.rpc('mei_schedule_join_by_invite_code', {
      p_invite_code: cleanCode,
      p_display_name: displayName || '成員'
    });

    if (error) {
      if (isTableNotFoundError(error) || isNetworkOrOfflineError(error)) {
        return { mode: 'local-fallback', calendar: null, events: [], comments: [], error: null };
      }
      const rawMsg = String(error.message || '');
      const errCode = String((error as { code?: string }).code || '');
      const isRateLimited = errCode === 'P0429' || /too many attempts/i.test(rawMsg);
      const friendlyError = isRateLimited
        ? '邀請碼嘗試次數過多，為保護共享日曆安全已暫時鎖定，請 15 分鐘後再試。'
        : /invalid or expired invite code/i.test(rawMsg)
          ? `邀請碼「${cleanCode}」不存在或已過期，請確認後再試。`
          : /authentication required/i.test(rawMsg)
            ? '請先登入咩創意雲端會員帳號後再透過邀請碼加入。'
            : rawMsg || `邀請碼「${cleanCode}」不存在或已過期。`;
      return {
        mode: 'cloud',
        calendar: null,
        events: [],
        comments: [],
        error: friendlyError
      };
    }

    if (!calendarId) {
      return {
        mode: 'cloud',
        calendar: null,
        events: [],
        comments: [],
        error: `邀請碼「${cleanCode}」不存在或已過期，請確認邀請碼是否正確。`
      };
    }

    const [calRes, memRes, evtRes] = await Promise.all([
      customClient.from('mei_schedule_calendars').select('*').eq('id', calendarId).maybeSingle(),
      customClient.from('mei_schedule_calendar_members').select('*').eq('calendar_id', calendarId),
      customClient.from('mei_schedule_events').select('*').eq('calendar_id', calendarId)
    ]);

    if (!calRes.data) {
      return { mode: 'cloud', calendar: null, events: [], comments: [], error: '無法讀取已加入的共享日曆' };
    }

    const members = ((memRes.data || []) as Record<string, unknown>[]).map(rowToCalendarMember);
    const calendar = rowToCalendar(calRes.data as Record<string, unknown>, members);
    const events = ((evtRes.data || []) as Record<string, unknown>[]).map(rowToEvent);

    let comments: EventComment[] = [];
    if (events.length > 0 && typeof customClient.from === 'function') {
      try {
        const cmtRes = await customClient
          .from('mei_schedule_event_comments')
          .select('*')
          .in(
            'event_id',
            events.map((e) => e.id)
          );
        if (!cmtRes.error && cmtRes.data) {
          comments = (cmtRes.data as Record<string, unknown>[])
            .map(rowToComment)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        }
      } catch {
        comments = [];
      }
    }

    const alreadyOwner = Boolean(currentUserId && calendar.ownerId === currentUserId);
    return { mode: 'cloud', calendar, events, comments, alreadyOwner, error: null };
  } catch (err) {
    if (isTableNotFoundError(err) || isNetworkOrOfflineError(err)) {
      return { mode: 'local-fallback', calendar: null, events: [], comments: [], error: null };
    }
    return {
      mode: 'cloud',
      calendar: null,
      events: [],
      comments: [],
      error: err instanceof Error ? err.message : '加入共享日曆失敗'
    };
  }
}

// ============================================================================
// Supabase Realtime Subscriptions (calendars, calendar_members, events, comments)
// ============================================================================

export function subscribeScheduleRealtime(
  userId: string,
  callbacks: ScheduleRealtimeCallbacks,
  customClient: SupabaseClient | null = supabase
): () => void {
  if (!isValidUuid(userId) || !customClient || typeof customClient.channel !== 'function') {
    return () => {};
  }

  const isJsdomTestEnv =
    typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '');
  if (isJsdomTestEnv && customClient === supabase) {
    return () => {};
  }

  try {
    const channel = customClient
      .channel(`mei_schedule_realtime_${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'mei_schedule_calendars' },
        () => {
          callbacks.onCalendarChange?.();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'mei_schedule_calendar_members' },
        () => {
          callbacks.onMemberChange?.();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'mei_schedule_events' },
        (payload: { eventType?: string; new?: Record<string, unknown>; old?: Record<string, unknown> }) => {
          if (payload.eventType === 'DELETE' && payload.old?.id) {
            callbacks.onEventDelete?.(String(payload.old.id));
          } else if (payload.new && payload.new.id) {
            callbacks.onEventUpsert?.(rowToEvent(payload.new));
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'mei_schedule_event_comments' },
        (payload: { eventType?: string; new?: Record<string, unknown>; old?: Record<string, unknown> }) => {
          if (payload.eventType === 'DELETE' && payload.old?.id) {
            callbacks.onCommentDelete?.(String(payload.old.id));
          } else if (payload.new && payload.new.id) {
            callbacks.onCommentUpsert?.(rowToComment(payload.new));
          }
        }
      );

    channel.subscribe();

    return () => {
      try {
        void channel.unsubscribe();
        if (typeof customClient.removeChannel === 'function') {
          void customClient.removeChannel(channel);
        }
      } catch {
        // Ignore teardown errors
      }
    };
  } catch {
    return () => {};
  }
}
