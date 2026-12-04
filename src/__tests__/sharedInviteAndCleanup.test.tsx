import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import App from '../App';
import {
  DEFAULT_PERSONAL_CALENDAR_NAME,
  LEGACY_INVITE_CODE,
  LEGACY_SEED_CATALOG,
  LEGACY_SHARED_NAME,
  atLocalTime,
  cleanupLegacySeedSnapshot,
  createCleanInitialScheduleState,
  isEmptyDefaultGuestSnapshot
} from '../data/seedData';
import * as localStore from '../services/localStore';
import { saveCurrentMember, type MemberProfile } from '../services/memberAuthService';

function makeMemberProfile(partial: {
  uid: string;
  displayName: string;
  email: string;
  authProvider?: string;
}): MemberProfile {
  const provider = partial.authProvider || 'email';
  return {
    schemaVersion: '2.0.0',
    unionId: `union-${partial.uid}`,
    uid: partial.uid,
    email: partial.email,
    displayName: partial.displayName,
    avatarUrl: '',
    tier: 'explorer',
    tierLabel: '靈感探索員',
    scopes: ['schedule:rw'],
    authProvider: provider,
    authProviders: [provider],
    isPasskeyEnabled: false,
    lastSignInAt: new Date().toISOString(),
    connectedProjects: ['mei-schedule'],
    hasPassword: true,
    metadata: { has_password: true }
  };
}
import {
  createSharedCalendarRemote,
  joinSharedCalendarRemote,
  mergeLocalAndCloudOnSignIn,
  rowToCalendar
} from '../services/scheduleSyncService';
import { supabase } from '../services/supabaseClient';
import {
  ScheduleProvider,
  useScheduleStore,
  type ScheduleStoreContextValue
} from '../store/useScheduleStore';
import type { ScheduleDataSnapshot, SyncQueueItem } from '../types/schedule';

interface InMemoryCloudState {
  calendars: Record<string, unknown>[];
  members: Record<string, unknown>[];
  events: Record<string, unknown>[];
  tasks: Record<string, unknown>[];
  comments: Record<string, unknown>[];
  focusSessions: Record<string, unknown>[];
  preferences: Record<string, unknown>[];
  currentUid: string;
  forceFirstCalendarCollision?: boolean;
  calendarUpsertCount: number;
}

function createStatefulMockCloud(initialUid: string): {
  db: InMemoryCloudState;
  client: SupabaseClient;
  installOnGlobalSupabase: () => () => void;
} {
  const db: InMemoryCloudState = {
    calendars: [],
    members: [],
    events: [],
    tasks: [],
    comments: [],
    focusSessions: [],
    preferences: [],
    currentUid: initialUid,
    forceFirstCalendarCollision: false,
    calendarUpsertCount: 0
  };

  const getTableRows = (table: string): Record<string, unknown>[] => {
    switch (table) {
      case 'mei_schedule_calendars':
        return db.calendars;
      case 'mei_schedule_calendar_members':
        return db.members;
      case 'mei_schedule_events':
        return db.events;
      case 'mei_schedule_tasks':
        return db.tasks;
      case 'mei_schedule_event_comments':
        return db.comments;
      case 'mei_schedule_focus_sessions':
        return db.focusSessions;
      case 'mei_schedule_user_preferences':
        return db.preferences;
      default:
        return [];
    }
  };

  const isMemberOfCal = (calId: string, uid: string, roles?: string[]): boolean => {
    const cal = db.calendars.find((c) => c.id === calId);
    if (!cal) return false;
    if (cal.owner_id === uid && (!roles || roles.includes('owner'))) return true;
    return db.members.some(
      (m) =>
        m.calendar_id === calId &&
        m.user_id === uid &&
        (!roles || roles.includes(String(m.role)))
    );
  };

  const visibleRowsForCurrentUser = (table: string): Record<string, unknown>[] => {
    const uid = db.currentUid;
    const rows = getTableRows(table);
    if (table === 'mei_schedule_calendars') {
      return rows.filter((c) => isMemberOfCal(String(c.id), uid));
    }
    if (table === 'mei_schedule_calendar_members') {
      return rows.filter((m) => isMemberOfCal(String(m.calendar_id), uid));
    }
    if (table === 'mei_schedule_events') {
      return rows.filter((e) => isMemberOfCal(String(e.calendar_id), uid));
    }
    if (table === 'mei_schedule_event_comments') {
      return rows.filter((cmt) => {
        const evt = db.events.find((e) => e.id === cmt.event_id);
        return evt ? isMemberOfCal(String(evt.calendar_id), uid) : false;
      });
    }
    if (
      table === 'mei_schedule_tasks' ||
      table === 'mei_schedule_focus_sessions' ||
      table === 'mei_schedule_user_preferences'
    ) {
      return rows.filter((r) => r.user_id === uid);
    }
    return rows;
  };

  const fromImpl = (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    const applySelect = () =>
      visibleRowsForCurrentUser(table).filter((r) => filters.every((f) => f(r)));

    const qb: Record<string, unknown> = {
      select: () => qb,
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return qb;
      },
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return qb;
      },
      maybeSingle: async () => ({ data: applySelect()[0] ?? null, error: null }),
      insert: async (payload: Record<string, unknown>) => {
        if (table === 'mei_schedule_calendars') {
          if (db.forceFirstCalendarCollision) {
            db.forceFirstCalendarCollision = false;
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' }
            };
          }
          if (
            payload.invite_code &&
            db.calendars.some(
              (c) =>
                String(c.invite_code || '').toUpperCase() ===
                String(payload.invite_code).toUpperCase()
            )
          ) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' }
            };
          }
        }
        getTableRows(table).push({ ...payload });
        return { data: [payload], error: null };
      },
      upsert: async (payload: Record<string, unknown> | Record<string, unknown>[]) => {
        const arr = Array.isArray(payload) ? payload : [payload];
        const rows = getTableRows(table);
        if (table === 'mei_schedule_calendars') {
          db.calendarUpsertCount += 1;
        }
        for (const row of arr) {
          if (table === 'mei_schedule_calendar_members') {
            const idx = rows.findIndex(
              (r) => r.calendar_id === row.calendar_id && r.user_id === row.user_id
            );
            if (idx >= 0) rows[idx] = { ...row };
            else rows.push({ ...row });
          } else if (table === 'mei_schedule_user_preferences') {
            const idx = rows.findIndex((r) => r.user_id === row.user_id);
            if (idx >= 0) rows[idx] = { ...row };
            else rows.push({ ...row });
          } else if (row.id) {
            const idx = rows.findIndex((r) => r.id === row.id);
            if (idx >= 0) rows[idx] = { ...row };
            else rows.push({ ...row });
          }
        }
        return { data: arr, error: null };
      },
      update: (patch: Record<string, unknown>) => ({
        eq: (c1: string, v1: unknown) => ({
          eq: async (c2: string, v2: unknown) => {
            const rows = getTableRows(table);
            for (const r of rows) {
              if (r[c1] === v1 && r[c2] === v2) Object.assign(r, patch);
            }
            return { error: null };
          }
        })
      }),
      delete: () => ({
        eq: (c1: string, v1: unknown) => {
          const runDelete = (extraCol?: string, extraVal?: unknown) => {
            const rows = getTableRows(table);
            for (let i = rows.length - 1; i >= 0; i--) {
              const row = rows[i];
              const match1 = row[c1] === v1;
              const match2 = extraCol ? row[extraCol] === extraVal : true;
              if (match1 && match2) {
                const removedId = row.id;
                rows.splice(i, 1);
                if (table === 'mei_schedule_calendars' && removedId) {
                  db.members = db.members.filter((m) => m.calendar_id !== removedId);
                  const goneEvents = new Set(
                    db.events.filter((e) => e.calendar_id === removedId).map((e) => e.id)
                  );
                  db.events = db.events.filter((e) => e.calendar_id !== removedId);
                  db.comments = db.comments.filter((c) => !goneEvents.has(c.event_id));
                }
              }
            }
          };
          return {
            eq: async (c2: string, v2: unknown) => {
              runDelete(c2, v2);
              return { error: null };
            },
            then: (resolve: (val: unknown) => void) => {
              runDelete();
              resolve({ error: null });
            }
          };
        }
      }),
      then: (resolve: (val: unknown) => void) => resolve({ data: applySelect(), error: null })
    };
    return qb;
  };

  const rpcImpl = async (fnName: string, params?: Record<string, unknown>) => {
    const uid = db.currentUid;
    if (fnName === 'mei_schedule_join_by_invite_code') {
      const code = String(params?.p_invite_code || '')
        .trim()
        .toUpperCase();
      const displayName = String(params?.p_display_name || '成員').trim() || '成員';
      const nowMs = Date.now();
      const cal = db.calendars.find(
        (c) =>
          c.is_shared === true &&
          String(c.invite_code || '').toUpperCase() === code &&
          (!c.invite_expires_at || Date.parse(String(c.invite_expires_at)) > nowMs)
      );
      if (!cal) return { data: null, error: null };

      // Owner guard: never downgrade owner to viewer
      if (cal.owner_id === uid) {
        const existingIdx = db.members.findIndex(
          (m) => m.calendar_id === cal.id && m.user_id === uid
        );
        const ownerRow = {
          calendar_id: cal.id,
          user_id: uid,
          display_name: displayName,
          role: 'owner',
          joined_at: new Date().toISOString()
        };
        if (existingIdx >= 0) db.members[existingIdx] = ownerRow;
        else db.members.push(ownerRow);
        return { data: cal.id, error: null };
      }

      const exists = db.members.some((m) => m.calendar_id === cal.id && m.user_id === uid);
      if (!exists) {
        db.members.push({
          calendar_id: cal.id,
          user_id: uid,
          display_name: displayName,
          role: 'viewer',
          joined_at: new Date().toISOString()
        });
      }
      return { data: cal.id, error: null };
    }

    if (fnName === 'mei_schedule_rotate_invite_code') {
      const calId = String(params?.p_calendar_id || '');
      const validDays = Math.max(1, Math.min(30, Number(params?.p_valid_days || 7)));
      const cal = db.calendars.find(
        (c) => c.id === calId && c.owner_id === uid && c.is_shared === true
      );
      if (!cal) {
        return { data: null, error: { message: 'Only the calendar owner can rotate invite codes' } };
      }
      const nextCode = 'ROT89K2P';
      cal.invite_code = nextCode;
      cal.invite_expires_at = new Date(Date.now() + validDays * 86_400_000).toISOString();
      cal.updated_at = new Date().toISOString();
      return { data: nextCode, error: null };
    }

    return { data: null, error: null };
  };

  const client = {
    from: (table: string) => fromImpl(table),
    rpc: (fn: string, params?: Record<string, unknown>) => rpcImpl(fn, params)
  } as unknown as SupabaseClient;

  return {
    db,
    client,
    installOnGlobalSupabase: () => {
      const fromSpy = vi
        .spyOn(supabase!, 'from')
        .mockImplementation((table: string) => fromImpl(table) as never);
      const rpcSpy = vi
        .spyOn(supabase!, 'rpc')
        .mockImplementation((fn: string, params?: Record<string, unknown>) =>
          rpcImpl(fn, params) as never
        );
      return () => {
        fromSpy.mockRestore();
        rpcSpy.mockRestore();
      };
    }
  };
}

describe('Stage 1 Integration: Zero Default Groups / Zero Sample Data, One-Time Lossless Cleanup, Account Isolation & Full Two-User Cloud Invite Lifecycle', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('initializes fresh visitors with strictly 1 random-UUID personal calendar and ZERO sample events, tasks, comments, focus sessions, or shared groups', async () => {
    const first = createCleanInitialScheduleState('local-guest');
    const second = createCleanInitialScheduleState('local-guest');

    expect(first.snapshot.calendars).toHaveLength(1);
    expect(first.snapshot.calendars[0].name).toBe(DEFAULT_PERSONAL_CALENDAR_NAME);
    expect(first.snapshot.calendars[0].isShared).toBe(false);
    expect(first.snapshot.calendars[0].inviteCode).toBeNull();
    expect(first.snapshot.calendars[0].id).not.toBe(second.snapshot.calendars[0].id);
    expect(first.snapshot.calendars[0].id).not.toMatch(/^10000000-/);
    expect(first.snapshot.events).toHaveLength(0);
    expect(first.snapshot.tasks).toHaveLength(0);
    expect(first.snapshot.comments).toHaveLength(0);
    expect(first.snapshot.focusSessions).toHaveLength(0);
    expect(isEmptyDefaultGuestSnapshot(first.snapshot)).toBe(true);

    // Render full App and verify polished empty states across views & modals
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-empty-state')).toBeInTheDocument());
    expect(screen.getByTestId('timeline-empty-create-btn')).toBeInTheDocument();
    expect(screen.queryByText(LEGACY_SHARED_NAME)).toBeNull();
    expect(screen.queryByText(LEGACY_INVITE_CODE)).toBeNull();

    // Clicking "新增第一筆行程" opens completely blank EventDetailDrawer (create mode)
    fireEvent.click(screen.getByTestId('timeline-empty-create-btn'));
    const drawer = await screen.findByTestId('event-detail-drawer');
    expect(drawer).toHaveAttribute('data-drawer-mode', 'create');
    fireEvent.click(within(drawer).getByTestId('event-detail-cancel-btn'));

    // Week view shows non-blocking empty banner
    fireEvent.click(screen.getByTestId('view-tab-week'));
    expect(screen.getByTestId('week-empty-banner')).toBeInTheDocument();

    // Month view shows polished empty day card
    fireEvent.click(screen.getByTestId('view-tab-month'));
    expect(screen.getByTestId('month-day-empty-state')).toBeInTheDocument();

    // Agenda view shows fresh empty state (not "找不到符合條件")
    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    expect(screen.getByTestId('agenda-empty-state')).toBeInTheDocument();
    expect(screen.getByTestId('agenda-empty-state')).toHaveTextContent('尚未建立任何排程');

    // Task Inbox shows distinct empty state (not "收件匣已全數清空")
    fireEvent.click(screen.getByTestId('toggle-inbox-drawer-btn'));
    expect(await screen.findByTestId('inbox-empty-state')).toHaveTextContent('待辦收件匣目前為空');

    // Analytics Dashboard shows 0m and category empty guidance
    fireEvent.click(screen.getByTestId('open-analytics-modal-btn'));
    const analytics = await screen.findByTestId('analytics-dashboard-modal');
    expect(within(analytics).getByTestId('analytics-total-focus')).toHaveTextContent('0m');
    expect(within(analytics).getByTestId('analytics-category-empty-state')).toBeInTheDocument();
  });

  it('performs one-time zero-data-loss legacy cleanup (including legacy localStorage fallback bridge) and stays idempotent', async () => {
    const now = new Date();
    const createdIso = '2026-10-01T08:00:00.000Z';
    const editedIso = '2026-10-02T10:30:00.000Z';

    const legacySnapshot: ScheduleDataSnapshot = {
      calendars: [
        {
          id: LEGACY_SEED_CATALOG.calendarIds.work,
          ownerId: 'local-guest',
          name: '產品與工作',
          description: '',
          colorToken: 'sky',
          icon: 'briefcase',
          calendarSet: 'work',
          isShared: false,
          inviteCode: null,
          visible: true,
          members: [],
          createdAt: createdIso,
          updatedAt: createdIso
        },
        {
          id: LEGACY_SEED_CATALOG.calendarIds.study,
          ownerId: 'local-guest',
          name: '日文檢定衝刺', // User renamed this legacy calendar -> MUST be preserved under fresh UUID
          description: '',
          colorToken: 'amber',
          icon: 'book-open',
          calendarSet: 'study',
          isShared: false,
          inviteCode: null,
          visible: true,
          members: [],
          createdAt: createdIso,
          updatedAt: editedIso
        },
        {
          id: LEGACY_SEED_CATALOG.calendarIds.shared,
          ownerId: 'local-guest',
          name: LEGACY_SHARED_NAME,
          description: '',
          colorToken: 'violet',
          icon: 'users',
          calendarSet: 'shared',
          isShared: true,
          inviteCode: LEGACY_INVITE_CODE,
          visible: true,
          members: [
            {
              calendarId: LEGACY_SEED_CATALOG.calendarIds.shared,
              userId: 'local-guest',
              displayName: '我',
              role: 'owner',
              joinedAt: createdIso
            },
            {
              calendarId: LEGACY_SEED_CATALOG.calendarIds.shared,
              userId: 'demo-editor-lin',
              displayName: '林小語',
              role: 'editor',
              joinedAt: createdIso
            },
            {
              calendarId: LEGACY_SEED_CATALOG.calendarIds.shared,
              userId: 'demo-viewer-chen',
              displayName: '陳宇航',
              role: 'viewer',
              joinedAt: createdIso
            }
          ],
          createdAt: createdIso,
          updatedAt: createdIso
        }
      ],
      events: [
        // 1. Untouched legacy seed event -> MUST be deleted
        {
          id: '20000000-0000-4000-8000-000000000001',
          calendarId: LEGACY_SEED_CATALOG.calendarIds.work,
          creatorId: 'local-guest',
          title: '每日站會與重點同步',
          notes: '快速同步今日三大目標與跨平台進度阻礙。',
          location: '咩創線上會議室',
          startAt: atLocalTime(now, 0, 9, 30),
          endAt: atLocalTime(now, 0, 10, 0),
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
          externalUid: 'mei-seed-standup@meischedule.app',
          createdAt: createdIso,
          updatedAt: createdIso
        },
        // 2. Modified legacy seed event -> MUST be preserved with fresh UUID
        {
          id: '20000000-0000-4000-8000-000000000002',
          calendarId: LEGACY_SEED_CATALOG.calendarIds.work,
          creatorId: 'local-guest',
          title: '使用者改過標題的重要原型檢討',
          notes: '專注微調時間塊視覺層次與行動端響應式手感。',
          location: '工作室專注區',
          startAt: atLocalTime(now, 0, 10, 30),
          endAt: atLocalTime(now, 0, 12, 0),
          allDay: false,
          colorToken: 'sky',
          categoryTag: '工作',
          priority: 1,
          bufferBeforeMin: 0,
          bufferAfterMin: 0,
          isFlexible: true,
          status: 'scheduled',
          completedAt: null,
          recurrenceRule: null,
          subtasks: [],
          reminderMinutes: [15],
          externalUid: 'mei-seed-deepwork@meischedule.app',
          createdAt: createdIso,
          updatedAt: editedIso
        },
        // 3. User-created real event stored inside legacy SEED_CAL_WORK -> MUST be migrated to personal calendar
        {
          id: 'f9000001-0000-4000-8000-000000000001',
          calendarId: LEGACY_SEED_CATALOG.calendarIds.work,
          creatorId: 'local-guest',
          title: '牙醫回診真實行程',
          notes: '不要忘記健保卡',
          location: '中山診所',
          startAt: atLocalTime(now, 0, 14, 0),
          endAt: atLocalTime(now, 0, 15, 0),
          allDay: false,
          colorToken: 'emerald',
          categoryTag: '個人',
          priority: 1,
          bufferBeforeMin: 0,
          bufferAfterMin: 0,
          isFlexible: false,
          status: 'scheduled',
          completedAt: null,
          recurrenceRule: null,
          subtasks: [],
          reminderMinutes: [15],
          externalUid: 'mei-real-dentist@meischedule.app',
          createdAt: editedIso,
          updatedAt: editedIso
        },
        // 4. User-created real event stored inside legacy SEED_CAL_SHARED (MEI248) -> MUST ALSO be preserved & migrated!
        {
          id: 'f9000002-0000-4000-8000-000000000002',
          calendarId: LEGACY_SEED_CATALOG.calendarIds.shared,
          creatorId: 'local-guest',
          title: '原本建在舊共享群組的真實會議',
          notes: '不可遺失',
          location: '咖啡館',
          startAt: atLocalTime(now, 0, 16, 0),
          endAt: atLocalTime(now, 0, 17, 0),
          allDay: false,
          colorToken: 'violet',
          categoryTag: '工作',
          priority: 2,
          bufferBeforeMin: 0,
          bufferAfterMin: 0,
          isFlexible: true,
          status: 'scheduled',
          completedAt: null,
          recurrenceRule: null,
          subtasks: [],
          reminderMinutes: [15],
          externalUid: 'mei-real-meeting@meischedule.app',
          createdAt: editedIso,
          updatedAt: editedIso
        }
      ],
      tasks: [
        // Untouched seed task -> delete
        {
          id: '30000000-0000-4000-8000-000000000001',
          userId: 'local-guest',
          calendarId: LEGACY_SEED_CATALOG.calendarIds.work,
          scheduledEventId: null,
          title: '整理跨五端發布檢核清單',
          notes: '核對 Web、macOS、Windows、iOS 與 Android 建置腳本。',
          estimatedMinutes: 45,
          priority: 1,
          dueDate: null,
          categoryTag: '工作',
          completed: false,
          subtasks: [],
          sortOrder: 0,
          createdAt: createdIso,
          updatedAt: createdIso
        },
        // Real user task inside SEED_CAL_WORK -> preserve & migrate calendarId
        {
          id: 'f9000003-0000-4000-8000-000000000003',
          userId: 'local-guest',
          calendarId: LEGACY_SEED_CATALOG.calendarIds.work,
          scheduledEventId: null,
          title: '買生日蛋糕給媽媽',
          notes: '',
          estimatedMinutes: 30,
          priority: 1,
          dueDate: null,
          categoryTag: '個人',
          completed: false,
          subtasks: [],
          sortOrder: 1,
          createdAt: editedIso,
          updatedAt: editedIso
        }
      ],
      comments: [
        // Legacy demo comment -> delete
        {
          id: '40000000-0000-4000-8000-000000000001',
          eventId: '20000000-0000-4000-8000-000000000002',
          authorId: 'demo-editor-lin',
          authorName: '林小語',
          body: '假留言',
          createdAt: createdIso
        },
        // User real comment on modified seed event -> preserve with remapped eventId!
        {
          id: 'f9000004-0000-4000-8000-000000000004',
          eventId: '20000000-0000-4000-8000-000000000002',
          authorId: 'local-guest',
          authorName: '我',
          body: '這是我自己留的真實筆記',
          createdAt: editedIso
        }
      ],
      focusSessions: [
        // Untouched legacy focus -> delete
        {
          id: '50000000-0000-4000-8000-000000000001',
          userId: 'local-guest',
          eventId: '20000000-0000-4000-8000-000000000002',
          taskId: null,
          categoryTag: '工作',
          plannedMinutes: 25,
          actualMinutes: 25,
          completed: true,
          startedAt: createdIso,
          endedAt: createdIso
        },
        // User real focus -> preserve
        {
          id: 'f9000005-0000-4000-8000-000000000005',
          userId: 'local-guest',
          eventId: 'f9000001-0000-4000-8000-000000000001',
          taskId: null,
          categoryTag: '閱讀',
          plannedMinutes: 45,
          actualMinutes: 45,
          completed: true,
          startedAt: editedIso,
          endedAt: editedIso
        }
      ]
    };

    const legacyQueue: SyncQueueItem[] = [
      {
        id: 'q1',
        entity: 'calendars',
        operation: 'upsert',
        recordId: LEGACY_SEED_CATALOG.calendarIds.shared,
        queuedAt: createdIso,
        retryCount: 0
      },
      {
        id: 'q2',
        entity: 'events',
        operation: 'upsert',
        recordId: 'f9000001-0000-4000-8000-000000000001',
        queuedAt: editedIso,
        retryCount: 0
      }
    ];

    // Write legacy envelope into localStorage fallback (simulating v1.6.0 browser storage)
    window.localStorage.setItem(
      localStore.SCHEDULE_FALLBACK_STORAGE_KEY,
      JSON.stringify({
        seededV1: true,
        lastSyncedAt: null,
        ...legacySnapshot,
        preferences: {
          userId: 'local-guest',
          designTheme: 'warm-journal',
          colorMode: 'light',
          workStartHour: 9,
          workEndHour: 18,
          defaultEventMinutes: 45,
          weekStartsOn: 1,
          activeCalendarSet: 'shared',
          autoWrapTitles: true,
          updatedAt: createdIso
        },
        syncQueue: legacyQueue
      })
    );

    const hydrated = await localStore.loadInitialScheduleState(() =>
      createCleanInitialScheduleState('local-guest')
    );

    expect(hydrated.legacySeedCleanupDone).toBe(true);
    // Zero shared calendars, zero MEI248, zero legacy fixed UUIDs
    expect(hydrated.snapshot.calendars.filter((c) => c.isShared)).toHaveLength(0);
    expect(
      hydrated.snapshot.calendars.some((c) => c.inviteCode === LEGACY_INVITE_CODE)
    ).toBe(false);
    expect(
      hydrated.snapshot.calendars.some((c) => c.id.startsWith('10000000-'))
    ).toBe(false);
    // Renamed calendar preserved under fresh UUID
    expect(hydrated.snapshot.calendars.some((c) => c.name === '日文檢定衝刺')).toBe(true);
    // Untouched seed removed; modified seed + 2 real events all preserved (3 total)
    expect(hydrated.snapshot.events).toHaveLength(3);
    expect(hydrated.snapshot.events.some((e) => e.title === '每日站會與重點同步')).toBe(false);
    expect(hydrated.snapshot.events.some((e) => e.title === '使用者改過標題的重要原型檢討')).toBe(true);
    expect(hydrated.snapshot.events.some((e) => e.title === '牙醫回診真實行程')).toBe(true);
    expect(hydrated.snapshot.events.some((e) => e.title === '原本建在舊共享群組的真實會議')).toBe(true);
    expect(hydrated.snapshot.events.some((e) => e.id.startsWith('20000000-'))).toBe(false);
    // Every event points to a valid kept calendar
    const validCalIds = new Set(hydrated.snapshot.calendars.map((c) => c.id));
    for (const evt of hydrated.snapshot.events) {
      expect(validCalIds.has(evt.calendarId)).toBe(true);
    }
    // Untouched seed task removed; real task preserved & redirected
    expect(hydrated.snapshot.tasks).toHaveLength(1);
    expect(hydrated.snapshot.tasks[0].title).toBe('買生日蛋糕給媽媽');
    expect(validCalIds.has(hydrated.snapshot.tasks[0].calendarId!)).toBe(true);
    // Demo comment removed; user comment preserved & remapped to new event ID
    expect(hydrated.snapshot.comments).toHaveLength(1);
    expect(hydrated.snapshot.comments[0].body).toBe('這是我自己留的真實筆記');
    const remappedEvt = hydrated.snapshot.events.find(
      (e) => e.title === '使用者改過標題的重要原型檢討'
    )!;
    expect(hydrated.snapshot.comments[0].eventId).toBe(remappedEvt.id);
    // Legacy focus removed; real focus preserved
    expect(hydrated.snapshot.focusSessions).toHaveLength(1);
    expect(hydrated.snapshot.focusSessions[0].actualMinutes).toBe(45);
    // Orphaned 'shared' calendarSet reset to 'all' while keeping 'warm-journal' theme
    expect(hydrated.preferences?.activeCalendarSet).toBe('all');
    expect(hydrated.preferences?.designTheme).toBe('warm-journal');
    // Stale syncQueue op for MEI248 pruned; real event op kept
    expect(hydrated.syncQueue.map((q) => q.recordId)).toEqual([
      'f9000001-0000-4000-8000-000000000001'
    ]);

    // Idempotency: running cleanup a second time reports changed === false
    const secondPass = cleanupLegacySeedSnapshot(
      hydrated.snapshot,
      hydrated.preferences,
      hydrated.syncQueue,
      'local-guest'
    );
    expect(secondPass.changed).toBe(false);
  });

  it('enforces complete sign-out purge, UserA -> UserB cross-account isolation, and zero duplicate calendars for empty guest sign-in', async () => {
    const userAUid = '11111111-aaaa-4111-8111-111111111111';
    const userBUid = '22222222-bbbb-4222-8222-222222222222';
    const userBCalId = '33333333-cccc-4333-8333-333333333333';
    const nowIso = new Date().toISOString();

    const cloud = createStatefulMockCloud(userAUid);
    // Pre-populate UserB's existing cloud personal calendar & event
    cloud.db.calendars.push({
      id: userBCalId,
      owner_id: userBUid,
      name: 'UserB 專屬行事曆',
      description: 'B 的雲端資料',
      color_token: 'emerald',
      icon: 'calendar',
      calendar_set: 'personal',
      is_shared: false,
      invite_code: null,
      invite_expires_at: null,
      created_at: nowIso,
      updated_at: nowIso
    });
    cloud.db.events.push({
      id: '44444444-dddd-4444-8444-444444444444',
      calendar_id: userBCalId,
      creator_id: userBUid,
      title: 'UserB 私人雲端行程',
      notes: '',
      location: '',
      start_at: '2026-11-26T09:00:00.000Z',
      end_at: '2026-11-26T10:00:00.000Z',
      all_day: false,
      color_token: 'emerald',
      category_tag: '個人',
      priority: 2,
      buffer_before_min: 0,
      buffer_after_min: 0,
      is_flexible: false,
      status: 'scheduled',
      completed_at: null,
      recurrence_rule: null,
      subtasks: [],
      reminder_minutes: [15],
      external_uid: 'mei-userb-only@meischedule.app',
      created_at: nowIso,
      updated_at: nowIso
    });

    const restoreSupabase = cloud.installOnGlobalSupabase();

    try {
      let storeRef!: ScheduleStoreContextValue;
      function Harness() {
        storeRef = useScheduleStore();
        return null;
      }

      render(
        <ScheduleProvider>
          <Harness />
        </ScheduleProvider>
      );
      await waitFor(() => expect(storeRef.hydrated).toBe(true));

      // Empty guest signs directly into UserB -> ZERO duplicate personal calendar created on UserB
      cloud.db.currentUid = userBUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userBUid,
            displayName: '用戶 B',
            email: 'b@example.com',
            authProvider: 'email'
          })
        );
      });

      await waitFor(() => {
        expect(storeRef.events.some((e) => e.title === 'UserB 私人雲端行程')).toBe(true);
      });
      expect(storeRef.calendars).toHaveLength(1);
      expect(storeRef.calendars[0].name).toBe('UserB 專屬行事曆');
      expect(cloud.db.calendars.filter((c) => c.owner_id === userBUid)).toHaveLength(1);

      // Switch directly from UserB -> UserA (UserA is brand new with 0 cloud data)
      cloud.db.currentUid = userAUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userAUid,
            displayName: '用戶 A',
            email: 'a@example.com',
            authProvider: 'email'
          })
        );
      });

      await waitFor(() => {
        expect(storeRef.currentMember?.uid).toBe(userAUid);
        expect(storeRef.events).toHaveLength(0);
      });
      // Zero UserB data leaked into UserA state or UserA cloud rows
      expect(storeRef.events.some((e) => e.title === 'UserB 私人雲端行程')).toBe(false);
      expect(storeRef.calendars.some((c) => c.name === 'UserB 專屬行事曆')).toBe(false);
      expect(storeRef.calendars).toHaveLength(1);
      expect(storeRef.calendars[0].name).toBe(DEFAULT_PERSONAL_CALENDAR_NAME);

      // UserA creates a private event + changes theme to minimal-linear
      act(() => {
        storeRef.updatePreferences({ designTheme: 'minimal-linear' });
        storeRef.createEvent({
          title: 'UserA 機密排程',
          startAt: '2026-11-27T09:00:00.000Z',
          endAt: '2026-11-27T10:00:00.000Z'
        });
      });
      expect(storeRef.events.some((e) => e.title === 'UserA 機密排程')).toBe(true);
      expect(storeRef.canUndo).toBe(true);

      // UserA signs out -> local state, history & IndexedDB purged cleanly, visual theme kept
      act(() => {
        storeRef.setCurrentMember(null);
      });

      await waitFor(() => {
        expect(storeRef.currentMember).toBeNull();
        expect(storeRef.events).toHaveLength(0);
      });
      expect(storeRef.canUndo).toBe(false);
      expect(storeRef.calendars).toHaveLength(1);
      expect(storeRef.calendars[0].isShared).toBe(false);
      expect(storeRef.preferences.designTheme).toBe('minimal-linear');

      const diskState = await localStore.loadFullLocalState();
      expect(diskState?.snapshot.events).toHaveLength(0);
      expect(diskState?.activeOwnerId).toBe('local-guest');
    } finally {
      restoreSupabase();
    }
  });

  it('completes the full two-user cloud invite lifecycle (23505 retry, owner non-downgrade, viewer comments, role upgrade, leave & delete)', async () => {
    const userAUid = 'aa000001-1111-4111-8111-111111111111';
    const userBUid = 'bb000002-2222-4222-8222-222222222222';
    const cloud = createStatefulMockCloud(userAUid);
    cloud.db.forceFirstCalendarCollision = true; // Verify automatic 23505 invite code retry!
    const restoreSupabase = cloud.installOnGlobalSupabase();

    try {
      let storeRef!: ScheduleStoreContextValue;
      function Harness() {
        storeRef = useScheduleStore();
        return null;
      }

      render(
        <ScheduleProvider>
          <Harness />
        </ScheduleProvider>
      );
      await waitFor(() => expect(storeRef.hydrated).toBe(true));

      // 1. Guest blocked from creating or joining shared groups
      let guestCreate!: Awaited<ReturnType<ScheduleStoreContextValue['createSharedCalendar']>>;
      await act(async () => {
        guestCreate = await storeRef.createSharedCalendar({ name: '訪客不該成功建立' });
      });
      expect(guestCreate.success).toBe(false);
      expect(guestCreate.requireAuth).toBe(true);
      expect(storeRef.calendars.filter((c) => c.isShared)).toHaveLength(0);

      let guestJoin!: Awaited<ReturnType<ScheduleStoreContextValue['joinSharedCalendar']>>;
      await act(async () => {
        guestJoin = await storeRef.joinSharedCalendar('ANY12345');
      });
      expect(guestJoin.success).toBe(false);
      expect(guestJoin.requireAuth).toBe(true);

      // 2. UserA signs in and creates a real cloud shared calendar (surviving 23505 collision retry)
      cloud.db.currentUid = userAUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userAUid,
            displayName: '咩創店長 A',
            email: 'usera@example.com',
            authProvider: 'email'
          })
        );
      });
      await waitFor(() => expect(storeRef.syncStatus).toBe('synced'));

      let createRes!: Awaited<ReturnType<ScheduleStoreContextValue['createSharedCalendar']>>;
      await act(async () => {
        createRes = await storeRef.createSharedCalendar({
          name: '東京秋季旅行團',
          description: '雙人跨帳號協作驗證'
        });
      });
      expect(createRes.success).toBe(true);
      expect(createRes.calendar?.inviteCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
      expect(createRes.calendar?.inviteExpiresAt).toBeTruthy();
      const sharedCalId = createRes.calendar!.id;
      const inviteCode = createRes.calendar!.inviteCode!;

      // Cloud DB must contain BOTH the shared calendar (with invite_expires_at) AND owner member row
      const cloudCalRow = cloud.db.calendars.find((c) => c.id === sharedCalId)!;
      expect(cloudCalRow.invite_expires_at).toBeTruthy();
      expect(
        cloud.db.members.some(
          (m) => m.calendar_id === sharedCalId && m.user_id === userAUid && m.role === 'owner'
        )
      ).toBe(true);

      // UserA creates a shared event & owner comment
      let sharedEvtId = '';
      let ownerCommentId = '';
      act(() => {
        const evt = storeRef.createEvent({
          title: '羽田機場集合',
          calendarId: sharedCalId,
          startAt: '2026-12-01T08:00:00.000Z',
          endAt: '2026-12-01T09:00:00.000Z'
        });
        sharedEvtId = evt!.id;
      });
      await waitFor(() => expect(cloud.db.events.some((e) => e.id === sharedEvtId)).toBe(true));

      act(() => {
        const cmt = storeRef.addEventComment(sharedEvtId, '記得帶護照與西瓜卡！');
        ownerCommentId = cmt!.id;
      });
      await waitFor(() => expect(cloud.db.comments.some((c) => c.id === ownerCommentId)).toBe(true));

      // 3. UserA accidentally enters own invite code -> stays owner (NEVER downgraded to viewer!)
      const selfJoinRemote = await joinSharedCalendarRemote(inviteCode, '咩創店長 A', cloud.client, userAUid);
      expect(selfJoinRemote.calendar?.id).toBe(sharedCalId);
      expect(selfJoinRemote.alreadyOwner).toBe(true);
      expect(
        cloud.db.members.find((m) => m.calendar_id === sharedCalId && m.user_id === userAUid)?.role
      ).toBe('owner');

      // 4. Switch to UserB -> UserB joins via inviteCode -> viewer role + receives event & owner comment
      cloud.db.currentUid = userBUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userBUid,
            displayName: '夥伴 B',
            email: 'userb@example.com',
            authProvider: 'email'
          })
        );
      });
      await waitFor(() => expect(storeRef.currentMember?.uid).toBe(userBUid));
      await waitFor(() => expect(storeRef.syncStatus).toBe('synced'));

      let joinRes!: Awaited<ReturnType<ScheduleStoreContextValue['joinSharedCalendar']>>;
      await act(async () => {
        joinRes = await storeRef.joinSharedCalendar(inviteCode);
      });
      expect(joinRes.success).toBe(true);
      expect(storeRef.getCurrentUserRoleForCalendar(sharedCalId)).toBe('viewer');
      expect(storeRef.events.some((e) => e.id === sharedEvtId)).toBe(true);
      expect(storeRef.comments.some((c) => c.id === ownerCommentId)).toBe(true);

      // UserB (viewer) CANNOT edit or delete the shared event, nor create new event in it
      act(() => {
        storeRef.updateEvent(sharedEvtId, { title: '檢視者不該能改標題' });
        storeRef.deleteEvent(sharedEvtId);
        const blocked = storeRef.createEvent({
          title: '檢視者不該能新增',
          calendarId: sharedCalId,
          startAt: '2026-12-01T10:00:00.000Z',
          endAt: '2026-12-01T11:00:00.000Z'
        });
        expect(blocked).toBeNull();
      });
      expect(storeRef.events.find((e) => e.id === sharedEvtId)?.title).toBe('羽田機場集合');

      // UserB (viewer) CAN post, edit, and delete OWN comment, but CANNOT delete UserA's comment
      let viewerCommentId = '';
      act(() => {
        const c = storeRef.addEventComment(sharedEvtId, '收到，我會提前 30 分鐘抵達！');
        expect(c).not.toBeNull();
        viewerCommentId = c!.id;
      });
      await waitFor(() => expect(cloud.db.comments.some((c) => c.id === viewerCommentId)).toBe(true));

      act(() => {
        const edited = storeRef.updateEventComment(viewerCommentId, '收到，我會提前 45 分鐘抵達！');
        expect(edited?.body).toBe('收到，我會提前 45 分鐘抵達！');
        expect(storeRef.deleteEventComment(ownerCommentId)).toBe(false);
        expect(storeRef.deleteEventComment(viewerCommentId)).toBe(true);
      });
      expect(storeRef.comments.some((c) => c.id === ownerCommentId)).toBe(true);
      expect(storeRef.comments.some((c) => c.id === viewerCommentId)).toBe(false);

      // 5. Switch back to UserA -> refreshSharedCalendars sees UserB -> upgrade UserB to editor
      cloud.db.currentUid = userAUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userAUid,
            displayName: '咩創店長 A',
            email: 'usera@example.com',
            authProvider: 'email'
          })
        );
      });
      await waitFor(() => expect(storeRef.calendars.some((c) => c.id === sharedCalId)).toBe(true));
      await act(async () => {
        await storeRef.refreshSharedCalendars();
      });
      const sharedCalForA = storeRef.calendars.find((c) => c.id === sharedCalId)!;
      expect(sharedCalForA.members?.some((m) => m.userId === userBUid && m.role === 'viewer')).toBe(
        true
      );

      const upsertsBeforeRoleChange = cloud.db.calendarUpsertCount;
      act(() => {
        storeRef.updateCalendarMemberRole(sharedCalId, userBUid, 'editor');
      });
      await waitFor(() => {
        expect(
          cloud.db.members.find((m) => m.calendar_id === sharedCalId && m.user_id === userBUid)
            ?.role
        ).toBe('editor');
      });
      // Role change must NOT trigger redundant mei_schedule_calendars upsert
      expect(cloud.db.calendarUpsertCount).toBe(upsertsBeforeRoleChange);

      // 6. Switch back to UserB -> now editor -> CAN edit shared event -> then leaves shared calendar
      cloud.db.currentUid = userBUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userBUid,
            displayName: '夥伴 B',
            email: 'userb@example.com',
            authProvider: 'email'
          })
        );
      });
      await waitFor(() => expect(storeRef.getCurrentUserRoleForCalendar(sharedCalId)).toBe('editor'));
      act(() => {
        storeRef.updateEvent(sharedEvtId, { title: '羽田機場第三航廈集合' });
      });
      expect(storeRef.events.find((e) => e.id === sharedEvtId)?.title).toBe('羽田機場第三航廈集合');

      await act(async () => {
        const leaveRes = await storeRef.leaveSharedCalendar(sharedCalId);
        expect(leaveRes.success).toBe(true);
      });
      expect(storeRef.calendars.some((c) => c.id === sharedCalId)).toBe(false);
      expect(storeRef.events.some((e) => e.id === sharedEvtId)).toBe(false);
      expect(
        cloud.db.members.some((m) => m.calendar_id === sharedCalId && m.user_id === userBUid)
      ).toBe(false);

      // 7. UserA rotates invite code (old code invalid) & finally deletes the shared group
      cloud.db.currentUid = userAUid;
      act(() => {
        storeRef.setCurrentMember(
          makeMemberProfile({
            uid: userAUid,
            displayName: '咩創店長 A',
            email: 'usera@example.com',
            authProvider: 'email'
          })
        );
      });
      await waitFor(() => expect(storeRef.calendars.some((c) => c.id === sharedCalId)).toBe(true));

      const upsertsBeforeRotate = cloud.db.calendarUpsertCount;
      let rotRes!: Awaited<ReturnType<ScheduleStoreContextValue['rotateCalendarInviteCode']>>;
      await act(async () => {
        rotRes = await storeRef.rotateCalendarInviteCode(sharedCalId, 7);
      });
      expect(rotRes.success).toBe(true);
      expect(rotRes.inviteCode).toBe('ROT89K2P');
      expect(cloud.db.calendarUpsertCount).toBe(upsertsBeforeRotate);

      // Old invite code is now rejected
      cloud.db.currentUid = userBUid;
      const oldCodeAttempt = await joinSharedCalendarRemote(inviteCode, '夥伴 B', cloud.client, userBUid);
      expect(oldCodeAttempt.calendar).toBeNull();
      expect(oldCodeAttempt.error).toContain('不存在或已過期');

      // UserA deletes the shared calendar completely
      cloud.db.currentUid = userAUid;
      await act(async () => {
        const delRes = await storeRef.deleteSharedCalendar(sharedCalId);
        expect(delRes.success).toBe(true);
      });
      expect(storeRef.calendars.some((c) => c.id === sharedCalId)).toBe(false);
      expect(cloud.db.calendars.some((c) => c.id === sharedCalId)).toBe(false);
    } finally {
      restoreSupabase();
    }
  });

  it('surfaces upsert failures in mergeLocalAndCloudOnSignIn instead of reporting false synced status, and handles createSharedCalendarRemote rollback on member error', async () => {
    const uid = 'cc000001-1111-4111-8111-111111111111';
    const clean = createCleanInitialScheduleState(uid, '錯誤測試者');
    clean.snapshot.events.push({
      id: 'cc000002-1111-4111-8111-111111111111',
      calendarId: clean.snapshot.calendars[0].id,
      creatorId: uid,
      title: '待同步行程',
      notes: '',
      location: '',
      startAt: '2026-12-02T09:00:00.000Z',
      endAt: '2026-12-02T10:00:00.000Z',
      allDay: false,
      colorToken: 'sky',
      categoryTag: '工作',
      priority: 2,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      isFlexible: false,
      status: 'scheduled',
      completedAt: null,
      recurrenceRule: null,
      subtasks: [],
      reminderMinutes: [15],
      externalUid: 'mei-err-check@meischedule.app',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    const failingUpsertClient = {
      from: (table: string) => {
        const qb: Record<string, unknown> = {
          select: () => qb,
          eq: () => qb,
          maybeSingle: async () => ({ data: null, error: null }),
          upsert: async () =>
            table === 'mei_schedule_calendars'
              ? { data: null, error: { code: '42501', message: 'RLS policy violation' } }
              : { data: null, error: null },
          then: (resolve: (val: unknown) => void) => resolve({ data: [], error: null })
        };
        return qb;
      }
    } as unknown as SupabaseClient;

    const mergeRes = await mergeLocalAndCloudOnSignIn(
      uid,
      clean.snapshot,
      clean.preferences,
      [],
      failingUpsertClient
    );
    expect(mergeRes.status).toBe('error');
    expect(mergeRes.lastSyncedAt).toBeNull();
    expect(mergeRes.remainingQueue.some((q) => q.entity === 'calendars')).toBe(true);

    // Verify createSharedCalendarRemote rolls back inserted calendar row when owner member upsert fails
    let deletedRollbackId = '';
    const rollbackClient = {
      from: (table: string) => ({
        insert: async () => ({ data: null, error: null }),
        upsert: async () => ({
          data: null,
          error: { code: '42501', message: 'permission denied for mei_schedule_calendar_members' }
        }),
        delete: () => ({
          eq: (_col: string, val: string) => ({
            eq: async () => {
              if (table === 'mei_schedule_calendars') deletedRollbackId = val;
              return { error: null };
            }
          })
        })
      })
    } as unknown as SupabaseClient;

    const failedCreate = await createSharedCalendarRemote(
      {
        id: 'dd000001-1111-4111-8111-111111111111',
        ownerId: uid,
        name: '寫入成員失敗應回滾'
      },
      '擁有者',
      rollbackClient
    );
    expect(failedCreate.success).toBe(false);
    expect(failedCreate.calendar).toBeNull();
    expect(deletedRollbackId).toBe('dd000001-1111-4111-8111-111111111111');

    // Verify rowToCalendar preserves invite_expires_at
    const mapped = rowToCalendar({
      id: 'ee000001-1111-4111-8111-111111111111',
      owner_id: uid,
      name: '期限映射測試',
      is_shared: true,
      invite_code: 'ABCD1234',
      invite_expires_at: '2026-12-31T23:59:59.000Z'
    });
    expect(mapped.inviteExpiresAt).toBe('2026-12-31T23:59:59.000Z');
  });
});
