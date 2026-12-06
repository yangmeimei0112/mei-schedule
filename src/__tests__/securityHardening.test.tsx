import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import App from '../App';
import EventDetailDrawer from '../components/EventDetailDrawer';
import { createCleanInitialScheduleState } from '../data/seedData';
import * as localStore from '../services/localStore';
import { saveCurrentMember, type MemberProfile } from '../services/memberAuthService';
import {
  generateSecureInviteCode,
  isIsoTimestampNewer,
  joinSharedCalendarRemote,
  mergeLocalAndCloudOnSignIn,
  rotateSharedInviteCodeRemote,
  rowToCalendarMember
} from '../services/scheduleSyncService';
import { supabase } from '../services/supabaseClient';
import {
  ScheduleProvider,
  useScheduleStore,
  useToastState
} from '../store/useScheduleStore';

const ROOT_DIR = path.resolve(__dirname, '../..');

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

describe('Security Blueprint Implementation: CSPRNG Invites, Rate Limit P0429, Viewer Least Privilege & Hardening Guards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates 8-char CSPRNG invite codes using crypto.getRandomValues without Math.random', () => {
    const mathSpy = vi.spyOn(Math, 'random');
    const code = generateSecureInviteCode(8);
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(mathSpy).not.toHaveBeenCalled();

    // Respects length clamping (6..12)
    expect(generateSecureInviteCode(3)).toHaveLength(6);
    expect(generateSecureInviteCode(20)).toHaveLength(12);
    mathSpy.mockRestore();
  });

  it('maps unknown member role fallback to least-privilege viewer', () => {
    const member = rowToCalendarMember({
      calendar_id: 'cal-1',
      user_id: 'user-1',
      display_name: '新成員'
    });
    expect(member.role).toBe('viewer');
  });

  it('handles P0429 rate-limit lockout and NULL invalid/expired response cleanly in joinSharedCalendarRemote', async () => {
    const rateLimitedClient = {
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: 'P0429', message: 'Too many attempts, please retry later' }
      })
    } as unknown as SupabaseClient;

    const rlRes = await joinSharedCalendarRemote('BADCODE1', '測試者', rateLimitedClient);
    expect(rlRes.mode).toBe('cloud');
    expect(rlRes.calendar).toBeNull();
    expect(rlRes.error).toContain('15 分鐘');

    const nullClient = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: null })
    } as unknown as SupabaseClient;

    const nullRes = await joinSharedCalendarRemote('EXPIRED1', '測試者', nullClient);
    expect(nullRes.mode).toBe('cloud');
    expect(nullRes.calendar).toBeNull();
    expect(nullRes.error).toContain('不存在或已過期');
  });

  it('calls mei_schedule_rotate_invite_code RPC with clamped valid days and surfaces owner-only error', async () => {
    const validUuid = '10000000-0000-4000-8000-000000000004';
    const serverUpdatedAt = '2026-12-06T08:00:00.000Z';
    const serverExpiresAt = '2026-12-13T08:00:00.000Z';
    const rpcOk = vi.fn().mockResolvedValue({ data: 'K9P4M7Q2', error: null });
    const selectMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        maybeSingle: vi.fn().mockResolvedValue({
          data: {
            invite_code: 'K9P4M7Q2',
            invite_expires_at: serverExpiresAt,
            updated_at: serverUpdatedAt
          },
          error: null
        })
      })
    });
    const okClient = {
      rpc: rpcOk,
      from: vi.fn().mockReturnValue({ select: selectMock })
    } as unknown as SupabaseClient;

    const okRes = await rotateSharedInviteCodeRemote(validUuid, 90, okClient);
    expect(rpcOk).toHaveBeenCalledWith('mei_schedule_rotate_invite_code', {
      p_calendar_id: validUuid,
      p_valid_days: 30
    });
    expect(selectMock).toHaveBeenCalledWith('invite_code, invite_expires_at, updated_at');
    expect(okRes.mode).toBe('cloud');
    expect(okRes.inviteCode).toBe('K9P4M7Q2');
    expect(okRes.inviteExpiresAt).toBe(serverExpiresAt);
    expect(okRes.updatedAt).toBe(serverUpdatedAt);

    const deniedClient = {
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { message: 'Only the calendar owner can rotate invite codes' }
      })
    } as unknown as SupabaseClient;
    const deniedRes = await rotateSharedInviteCodeRemote(validUuid, 7, deniedClient);
    expect(deniedRes.mode).toBe('cloud');
    expect(deniedRes.inviteCode).toBeNull();
    expect(deniedRes.error).toContain('僅日曆擁有者');
  });

  it('allows authenticated shared calendar owner to rotate invite code via server RPC without redundant calendar upsert', async () => {
    const ownerUid = 'a9999999-1111-4111-8111-111111111111';
    const sharedCalId = 'c8888888-2222-4222-8222-222222222222';
    const nowIso = new Date().toISOString();
    const initialExpires = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const rotatedExpires = new Date(Date.now() + 7 * 86_400_000).toISOString();
    let currentCode = 'INIT2345';
    let currentExpires = initialExpires;

    saveCurrentMember(
      makeMemberProfile({
        uid: ownerUid,
        displayName: '資安擁有者',
        email: 'sec-owner@example.com',
        authProvider: 'email'
      })
    );

    const base = createCleanInitialScheduleState(ownerUid, '資安擁有者');
    base.snapshot.calendars.push({
      id: sharedCalId,
      ownerId: ownerUid,
      name: '安全協作群組',
      description: '驗證伺服器邀請碼輪替',
      colorToken: 'violet',
      icon: 'users',
      calendarSet: 'shared',
      isShared: true,
      inviteCode: currentCode,
      inviteExpiresAt: currentExpires,
      visible: true,
      members: [
        {
          calendarId: sharedCalId,
          userId: ownerUid,
          displayName: '資安擁有者',
          role: 'owner',
          joinedAt: nowIso
        }
      ],
      createdAt: nowIso,
      updatedAt: nowIso
    });
    await localStore.resetLocalScheduleDataForOwner(base.snapshot, base.preferences, ownerUid, {
      broadcast: false
    });

    let calendarUpsertsDuringRotate = 0;
    let rotationStarted = false;

    const remoteCalendars = [
      {
        id: base.snapshot.calendars[0].id,
        owner_id: ownerUid,
        name: base.snapshot.calendars[0].name,
        description: base.snapshot.calendars[0].description,
        color_token: 'sky',
        icon: 'calendar',
        calendar_set: 'personal',
        is_shared: false,
        invite_code: null,
        invite_expires_at: null,
        created_at: base.snapshot.calendars[0].createdAt,
        updated_at: base.snapshot.calendars[0].updatedAt
      },
      {
        id: sharedCalId,
        owner_id: ownerUid,
        name: '安全協作群組',
        description: '驗證伺服器邀請碼輪替',
        color_token: 'violet',
        icon: 'users',
        calendar_set: 'shared',
        is_shared: true,
        invite_code: currentCode,
        invite_expires_at: currentExpires,
        created_at: nowIso,
        updated_at: nowIso
      }
    ];
    const remoteMembers = [
      {
        calendar_id: sharedCalId,
        user_id: ownerUid,
        display_name: '資安擁有者',
        role: 'owner',
        joined_at: nowIso
      }
    ];

    vi.spyOn(supabase!, 'rpc').mockImplementation(((fnName: string) =>
      (async () => {
        if (fnName === 'mei_schedule_rotate_invite_code') {
          currentCode = 'K9P4M7Q2';
          currentExpires = rotatedExpires;
          remoteCalendars[1].invite_code = currentCode;
          remoteCalendars[1].invite_expires_at = currentExpires;
          return { data: currentCode, error: null };
        }
        return { data: null, error: null };
      })()) as never);

    vi.spyOn(supabase!, 'from').mockImplementation((table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const rows =
        table === 'mei_schedule_calendars'
          ? remoteCalendars
          : table === 'mei_schedule_calendar_members'
            ? remoteMembers
            : [];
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
        upsert: async (payload: unknown) => {
          const upsertRows = (Array.isArray(payload) ? payload : [payload]) as Array<
            Record<string, unknown>
          >;
          if (
            table === 'mei_schedule_calendars' &&
            rotationStarted &&
            upsertRows.some((row) => row?.id === sharedCalId)
          ) {
            calendarUpsertsDuringRotate += 1;
          }
          return { data: null, error: null };
        },
        then: (resolve: (val: unknown) => void) => resolve({ data: apply(), error: null })
      };
      return qb as never;
    });

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-shared-modal-btn'));
    const modal = await screen.findByTestId('shared-calendar-modal', {}, { timeout: 5000 });
    expect(modal).toBeInTheDocument();

    const copyBtn = await screen.findByTestId(`copy-invite-code-${sharedCalId}`, {}, { timeout: 5000 });
    expect(copyBtn).toHaveTextContent('INIT2345');
    await waitFor(() => expect(screen.getByTestId('shared-refresh-btn')).not.toBeDisabled(), {
      timeout: 5000
    });

    rotationStarted = true;
    fireEvent.click(screen.getByTestId(`rotate-invite-code-${sharedCalId}`));
    await waitFor(
      () => {
        expect(screen.getByTestId(`copy-invite-code-${sharedCalId}`).textContent).toContain('K9P4M7Q2');
        expect(screen.getByTestId('studio-toast')).toHaveTextContent('已更新 8 碼共享邀請碼');
      },
      { timeout: 5000 }
    );
    expect(screen.getByTestId(`copy-invite-code-${sharedCalId}`).textContent).toMatch(
      /[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}/
    );

    // Deterministically verify a subsequent cloud LWW merge (such as delayed cold-boot sync)
    // does not trigger a redundant mei_schedule_calendars upsert for the rotated shared calendar.
    let persistedAfterRotate: Awaited<ReturnType<typeof localStore.loadFullLocalState>> = null;
    await waitFor(
      async () => {
        persistedAfterRotate = await localStore.loadFullLocalState();
        const rotatedCal = persistedAfterRotate?.snapshot.calendars.find((c) => c.id === sharedCalId);
        expect(rotatedCal?.inviteCode).toBe('K9P4M7Q2');
      },
      { timeout: 5000 }
    );
    await mergeLocalAndCloudOnSignIn(
      ownerUid,
      persistedAfterRotate!.snapshot,
      persistedAfterRotate!.preferences || base.preferences,
      [],
      supabase
    );
    expect(calendarUpsertsDuringRotate).toBe(0);
  }, 15000);

  it('blocks createEvent on viewer-only calendars even when given stale or empty calendarId, while preserving writable fallback', async () => {
    const viewerUid = 'd1111111-1111-4111-8111-111111111111';
    const ownerUid = 'd2222222-2222-4222-8222-222222222222';
    const viewerCalId = 'd3333333-3333-4333-8333-333333333333';
    const nowIso = '2026-12-06T08:00:00.000Z';

    saveCurrentMember(
      makeMemberProfile({
        uid: viewerUid,
        displayName: '唯讀測試員',
        email: 'viewer-only@example.com',
        authProvider: 'email'
      })
    );

    const base = createCleanInitialScheduleState(viewerUid, '唯讀測試員');
    const viewerOnlyCal = {
      id: viewerCalId,
      ownerId: ownerUid,
      name: '唯讀共享專案',
      description: '僅具備檢視者權限',
      colorToken: 'violet' as const,
      icon: 'users',
      calendarSet: 'shared' as const,
      isShared: true,
      inviteCode: 'VIEW2345',
      inviteExpiresAt: '2026-12-13T08:00:00.000Z',
      visible: true,
      members: [
        {
          calendarId: viewerCalId,
          userId: ownerUid,
          displayName: '日曆擁有者',
          role: 'owner' as const,
          joinedAt: nowIso
        },
        {
          calendarId: viewerCalId,
          userId: viewerUid,
          displayName: '唯讀測試員',
          role: 'viewer' as const,
          joinedAt: nowIso
        }
      ],
      createdAt: nowIso,
      updatedAt: nowIso
    };
    base.snapshot.calendars = [viewerOnlyCal];
    await localStore.resetLocalScheduleDataForOwner(base.snapshot, base.preferences, viewerUid, {
      broadcast: false
    });

    const remoteCalendars = [
      {
        id: viewerCalId,
        owner_id: ownerUid,
        name: viewerOnlyCal.name,
        description: viewerOnlyCal.description,
        color_token: 'violet',
        icon: 'users',
        calendar_set: 'shared',
        is_shared: true,
        invite_code: 'VIEW2345',
        invite_expires_at: '2026-12-13T08:00:00.000Z',
        created_at: nowIso,
        updated_at: nowIso
      }
    ];
    const remoteMembers = [
      {
        calendar_id: viewerCalId,
        user_id: ownerUid,
        display_name: '日曆擁有者',
        role: 'owner',
        joined_at: nowIso
      },
      {
        calendar_id: viewerCalId,
        user_id: viewerUid,
        display_name: '唯讀測試員',
        role: 'viewer',
        joined_at: nowIso
      }
    ];

    vi.spyOn(supabase!, 'from').mockImplementation((table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const rows =
        table === 'mei_schedule_calendars'
          ? remoteCalendars
          : table === 'mei_schedule_calendar_members'
            ? remoteMembers
            : [];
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
      return qb as never;
    });

    let storeRef: ReturnType<typeof useScheduleStore> | null = null;
    let toastRef: ReturnType<typeof useToastState> | null = null;
    function StoreProbe() {
      storeRef = useScheduleStore();
      toastRef = useToastState();
      return null;
    }

    const { unmount } = render(
      <ScheduleProvider>
        <StoreProbe />
      </ScheduleProvider>
    );

    await waitFor(
      () => {
        expect(storeRef?.hydrated).toBe(true);
        expect(storeRef?.calendars).toHaveLength(1);
        expect(storeRef?.calendars[0].id).toBe(viewerCalId);
      },
      { timeout: 5000 }
    );

    let resStale: ReturnType<ReturnType<typeof useScheduleStore>['createEvent']> = null;
    let resEmpty: ReturnType<ReturnType<typeof useScheduleStore>['createEvent']> = null;
    let resOmitted: ReturnType<ReturnType<typeof useScheduleStore>['createEvent']> = null;
    act(() => {
      resStale = storeRef!.createEvent({
        title: '試圖繞過過期 UUID',
        calendarId: '99999999-9999-4999-8999-999999999999',
        startAt: '2026-12-06T09:00:00.000Z',
        endAt: '2026-12-06T10:00:00.000Z'
      });
      resEmpty = storeRef!.createEvent({
        title: '試圖繞過空日曆編號',
        calendarId: '',
        startAt: '2026-12-06T10:00:00.000Z',
        endAt: '2026-12-06T11:00:00.000Z'
      });
      resOmitted = storeRef!.createEvent({
        title: '試圖繞過未傳日曆編號',
        startAt: '2026-12-06T11:00:00.000Z',
        endAt: '2026-12-06T12:00:00.000Z'
      });
    });

    expect(resStale).toBeNull();
    expect(resEmpty).toBeNull();
    expect(resOmitted).toBeNull();
    expect(storeRef!.events).toHaveLength(0);
    expect(toastRef!.toast?.message).toContain('檢視者權限');
    expect(await localStore.loadSyncQueue()).toHaveLength(0);
    unmount();

    // Contrast: when a writable personal calendar exists alongside a viewer calendar,
    // stale UUID still falls back to the writable default calendar cleanly.
    const withPersonal = createCleanInitialScheduleState(viewerUid, '唯讀測試員');
    const personalCalId = withPersonal.snapshot.calendars[0].id;
    withPersonal.snapshot.calendars.push(viewerOnlyCal);
    await localStore.resetLocalScheduleDataForOwner(
      withPersonal.snapshot,
      withPersonal.preferences,
      viewerUid,
      { broadcast: false }
    );
    remoteCalendars.unshift({
      id: personalCalId,
      owner_id: viewerUid,
      name: withPersonal.snapshot.calendars[0].name,
      description: withPersonal.snapshot.calendars[0].description,
      color_token: 'sky',
      icon: 'calendar',
      calendar_set: 'personal',
      is_shared: false,
      invite_code: null as unknown as string,
      invite_expires_at: null as unknown as string,
      created_at: withPersonal.snapshot.calendars[0].createdAt,
      updated_at: withPersonal.snapshot.calendars[0].updatedAt
    });

    storeRef = null;
    render(
      <ScheduleProvider>
        <StoreProbe />
      </ScheduleProvider>
    );

    await waitFor(
      () => {
        expect(storeRef?.hydrated).toBe(true);
        expect(storeRef?.calendars.some((c) => c.id === personalCalId)).toBe(true);
      },
      { timeout: 5000 }
    );

    let createdFallback: ReturnType<ReturnType<typeof useScheduleStore>['createEvent']> = null;
    let rejectedDirectViewer: ReturnType<ReturnType<typeof useScheduleStore>['createEvent']> = null;
    act(() => {
      createdFallback = storeRef!.createEvent({
        title: '冷啟動過期編號安全回退',
        calendarId: '99999999-9999-4999-8999-999999999999',
        startAt: '2026-12-06T13:00:00.000Z',
        endAt: '2026-12-06T14:00:00.000Z'
      });
      rejectedDirectViewer = storeRef!.createEvent({
        title: '直接指定唯讀日曆應攔截',
        calendarId: viewerCalId,
        startAt: '2026-12-06T14:00:00.000Z',
        endAt: '2026-12-06T15:00:00.000Z'
      });
    });

    expect(createdFallback).not.toBeNull();
    expect(createdFallback!.calendarId).toBe(personalCalId);
    expect(rejectedDirectViewer).toBeNull();
    expect(storeRef!.events).toHaveLength(1);
  });

  it('auto-rebinds EventDetailDrawer to a writable calendar on live viewer demotion and preserves draft when save is rejected', async () => {
    const memberUid = 'e1111111-1111-4111-8111-111111111111';
    const ownerUid = 'e2222222-2222-4222-8222-222222222222';
    const sharedCalId = 'e3333333-3333-4333-8333-333333333333';
    const nowIso = '2026-12-06T08:00:00.000Z';
    let remoteMemberRole: 'editor' | 'viewer' = 'editor';

    saveCurrentMember(
      makeMemberProfile({
        uid: memberUid,
        displayName: '協作降級測試員',
        email: 'demote-test@example.com',
        authProvider: 'email'
      })
    );

    const base = createCleanInitialScheduleState(memberUid, '協作降級測試員');
    const personalCalId = base.snapshot.calendars[0].id;
    base.snapshot.calendars.push({
      id: sharedCalId,
      ownerId: ownerUid,
      name: '協作團隊日曆',
      description: '驗證權限降級自動重綁',
      colorToken: 'violet',
      icon: 'users',
      calendarSet: 'shared',
      isShared: true,
      inviteCode: 'TEAM7788',
      inviteExpiresAt: '2026-12-13T08:00:00.000Z',
      visible: true,
      members: [
        {
          calendarId: sharedCalId,
          userId: ownerUid,
          displayName: '團隊擁有者',
          role: 'owner',
          joinedAt: nowIso
        },
        {
          calendarId: sharedCalId,
          userId: memberUid,
          displayName: '協作降級測試員',
          role: 'editor',
          joinedAt: nowIso
        }
      ],
      createdAt: nowIso,
      updatedAt: nowIso
    });
    await localStore.resetLocalScheduleDataForOwner(base.snapshot, base.preferences, memberUid, {
      broadcast: false
    });

    const remoteCalendars: Array<Record<string, unknown>> = [
      {
        id: personalCalId,
        owner_id: memberUid,
        name: base.snapshot.calendars[0].name,
        description: base.snapshot.calendars[0].description,
        color_token: 'sky',
        icon: 'calendar',
        calendar_set: 'personal',
        is_shared: false,
        invite_code: null,
        invite_expires_at: null,
        created_at: base.snapshot.calendars[0].createdAt,
        updated_at: base.snapshot.calendars[0].updatedAt
      },
      {
        id: sharedCalId,
        owner_id: ownerUid,
        name: '協作團隊日曆',
        description: '驗證權限降級自動重綁',
        color_token: 'violet',
        icon: 'users',
        calendar_set: 'shared',
        is_shared: true,
        invite_code: 'TEAM7788',
        invite_expires_at: '2026-12-13T08:00:00.000Z',
        created_at: nowIso,
        updated_at: nowIso
      }
    ];

    vi.spyOn(supabase!, 'from').mockImplementation((table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const rows =
        table === 'mei_schedule_calendars'
          ? remoteCalendars
          : table === 'mei_schedule_calendar_members'
            ? [
                {
                  calendar_id: sharedCalId,
                  user_id: ownerUid,
                  display_name: '團隊擁有者',
                  role: 'owner',
                  joined_at: nowIso
                },
                {
                  calendar_id: sharedCalId,
                  user_id: memberUid,
                  display_name: '協作降級測試員',
                  role: remoteMemberRole,
                  joined_at: nowIso
                }
              ]
            : [];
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
      return qb as never;
    });

    let storeRef: ReturnType<typeof useScheduleStore> | null = null;
    let toastRef: ReturnType<typeof useToastState> | null = null;
    function DrawerHarness() {
      storeRef = useScheduleStore();
      toastRef = useToastState();
      return <EventDetailDrawer />;
    }

    const firstRender = render(
      <ScheduleProvider>
        <DrawerHarness />
      </ScheduleProvider>
    );

    await waitFor(
      () => {
        expect(storeRef?.hydrated).toBe(true);
        expect(storeRef?.calendars.some((c) => c.id === sharedCalId)).toBe(true);
      },
      { timeout: 5000 }
    );

    act(() => {
      storeRef!.openModal('event-create');
    });

    const drawer = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
    const calendarSelect = drawer.querySelector('select') as HTMLSelectElement;
    expect(calendarSelect).not.toBeNull();

    // Select the shared editor calendar and enter a draft
    fireEvent.change(calendarSelect, { target: { value: sharedCalId } });
    expect(calendarSelect.value).toBe(sharedCalId);
    fireEvent.change(within(drawer).getByTestId('event-detail-title-input'), {
      target: { value: '協作降級自動重綁草稿' }
    });
    fireEvent.change(within(drawer).getByTestId('event-detail-start-input'), {
      target: { value: '2026-12-06T10:00' }
    });

    // Remote demotes current user from editor -> viewer while drawer stays open
    remoteMemberRole = 'viewer';
    await act(async () => {
      await storeRef!.refreshSharedCalendars();
    });

    // Must automatically rebind to writable personal calendar without erasing draft
    await waitFor(
      () => {
        expect((drawer.querySelector('select') as HTMLSelectElement).value).toBe(personalCalId);
      },
      { timeout: 5000 }
    );
    expect((within(drawer).getByTestId('event-detail-title-input') as HTMLInputElement).value).toBe(
      '協作降級自動重綁草稿'
    );

    fireEvent.click(within(drawer).getByTestId('event-detail-save-btn'));
    await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull(), {
      timeout: 5000
    });
    expect(storeRef!.events).toHaveLength(1);
    expect(storeRef!.events[0].calendarId).toBe(personalCalId);
    expect(storeRef!.events[0].title).toBe('協作降級自動重綁草稿');
    firstRender.unmount();

    // Part 2: When NO writable calendar exists, rejected createEvent keeps drawer open & preserves draft
    const viewerOnlyBase = createCleanInitialScheduleState(memberUid, '協作降級測試員');
    viewerOnlyBase.snapshot.calendars = [
      {
        id: sharedCalId,
        ownerId: ownerUid,
        name: '協作團隊日曆',
        description: '僅檢視者權限',
        colorToken: 'violet',
        icon: 'users',
        calendarSet: 'shared',
        isShared: true,
        inviteCode: 'TEAM7788',
        inviteExpiresAt: '2026-12-13T08:00:00.000Z',
        visible: true,
        members: [
          {
            calendarId: sharedCalId,
            userId: ownerUid,
            displayName: '團隊擁有者',
            role: 'owner',
            joinedAt: nowIso
          },
          {
            calendarId: sharedCalId,
            userId: memberUid,
            displayName: '協作降級測試員',
            role: 'viewer',
            joinedAt: nowIso
          }
        ],
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ];
    remoteCalendars.splice(0, 1); // Leave only the viewer shared calendar remotely
    await localStore.resetLocalScheduleDataForOwner(
      viewerOnlyBase.snapshot,
      viewerOnlyBase.preferences,
      memberUid,
      { broadcast: false }
    );

    storeRef = null;
    toastRef = null;
    render(
      <ScheduleProvider>
        <DrawerHarness />
      </ScheduleProvider>
    );

    await waitFor(
      () => {
        expect(storeRef?.hydrated).toBe(true);
        expect(storeRef?.calendars).toHaveLength(1);
        expect(storeRef?.calendars[0].id).toBe(sharedCalId);
      },
      { timeout: 5000 }
    );

    act(() => {
      storeRef!.openModal('event-create');
    });

    const viewerDrawer = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
    fireEvent.change(within(viewerDrawer).getByTestId('event-detail-title-input'), {
      target: { value: '拒存時必須保留的使用者草稿' }
    });
    fireEvent.change(within(viewerDrawer).getByTestId('event-detail-start-input'), {
      target: { value: '2026-12-06T11:30' }
    });

    fireEvent.click(within(viewerDrawer).getByTestId('event-detail-save-btn'));

    // Drawer must stay open with draft intact when createEvent returns null
    expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();
    expect(storeRef!.activeModal).toBe('event-create');
    expect(
      (within(viewerDrawer).getByTestId('event-detail-title-input') as HTMLInputElement).value
    ).toBe('拒存時必須保留的使用者草稿');
    expect(
      (within(viewerDrawer).getByTestId('event-detail-start-input') as HTMLInputElement).value
    ).toBe('2026-12-06T11:30');
    expect(storeRef!.events).toHaveLength(0);
    expect(toastRef!.toast?.message).toContain('檢視者權限');
  });

  it('compares PostgREST +00:00 and JS Z timestamps numerically in LWW merge with zero redundant upserts', async () => {
    // Pure helper checks across microsecond, zero-ms, timezone offset & invalid fallback
    expect(
      isIsoTimestampNewer('2026-12-06T10:00:00.123Z', '2026-12-06T10:00:00.123456+00:00')
    ).toBe(false);
    expect(
      isIsoTimestampNewer('2026-12-06T10:00:00.000Z', '2026-12-06T10:00:00+00:00')
    ).toBe(false);
    expect(
      isIsoTimestampNewer('2026-12-06T18:00:00.000+08:00', '2026-12-06T10:00:00.000Z')
    ).toBe(false);
    expect(
      isIsoTimestampNewer('2026-12-06T10:00:00.124Z', '2026-12-06T10:00:00.123456+00:00')
    ).toBe(true);
    expect(isIsoTimestampNewer('2026-12-06T10:00:00.000Z', null)).toBe(true);
    expect(isIsoTimestampNewer(null, '2026-12-06T10:00:00.000Z')).toBe(false);

    const scenarios = [
      {
        label: 'microsecond +00:00 vs JS .123Z',
        localTs: '2026-12-06T10:00:00.123Z',
        remoteTs: '2026-12-06T10:00:00.123456+00:00',
        remoteCode: 'PGRST123'
      },
      {
        label: 'whole-second +00:00 vs JS .000Z',
        localTs: '2026-12-06T10:00:00.000Z',
        remoteTs: '2026-12-06T10:00:00+00:00',
        remoteCode: 'PGRST000'
      }
    ];

    for (const sc of scenarios) {
      const uid = 'f1111111-1111-4111-8111-111111111111';
      const sharedCalId = 'f2222222-2222-4222-8222-222222222222';
      const evtId = 'f3333333-3333-4333-8333-333333333333';
      const base = createCleanInitialScheduleState(uid, '時間戳測試員');
      const personalCalId = base.snapshot.calendars[0].id;
      base.snapshot.calendars[0].createdAt = sc.localTs;
      base.snapshot.calendars[0].updatedAt = sc.localTs;
      base.snapshot.calendars.push({
        id: sharedCalId,
        ownerId: uid,
        name: '時間戳比對共享群組',
        description: sc.label,
        colorToken: 'violet',
        icon: 'users',
        calendarSet: 'shared',
        isShared: true,
        inviteCode: 'OLD11111',
        inviteExpiresAt: '2026-12-13T10:00:00.000Z',
        visible: true,
        members: [
          {
            calendarId: sharedCalId,
            userId: uid,
            displayName: '時間戳測試員',
            role: 'owner',
            joinedAt: sc.localTs
          }
        ],
        createdAt: sc.localTs,
        updatedAt: sc.localTs
      });
      base.snapshot.events.push({
        id: evtId,
        calendarId: personalCalId,
        creatorId: uid,
        title: '本機舊版事件',
        notes: '',
        location: '',
        startAt: '2026-12-06T09:00:00.000Z',
        endAt: '2026-12-06T10:00:00.000Z',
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
        externalUid: `mei-${evtId}@meischedule.app`,
        createdAt: sc.localTs,
        updatedAt: sc.localTs
      });
      base.preferences.workStartHour = 9;
      base.preferences.updatedAt = sc.localTs;

      const tableRows: Record<string, Array<Record<string, unknown>>> = {
        mei_schedule_calendars: [
          {
            id: personalCalId,
            owner_id: uid,
            name: base.snapshot.calendars[0].name,
            description: base.snapshot.calendars[0].description,
            color_token: 'sky',
            icon: 'calendar',
            calendar_set: 'personal',
            is_shared: false,
            invite_code: null,
            invite_expires_at: null,
            created_at: sc.remoteTs,
            updated_at: sc.remoteTs
          },
          {
            id: sharedCalId,
            owner_id: uid,
            name: '時間戳比對共享群組',
            description: sc.label,
            color_token: 'violet',
            icon: 'users',
            calendar_set: 'shared',
            is_shared: true,
            invite_code: sc.remoteCode,
            invite_expires_at: '2026-12-13T10:00:00+00:00',
            created_at: sc.remoteTs,
            updated_at: sc.remoteTs
          }
        ],
        mei_schedule_calendar_members: [
          {
            calendar_id: sharedCalId,
            user_id: uid,
            display_name: '時間戳測試員',
            role: 'owner',
            joined_at: sc.remoteTs
          }
        ],
        mei_schedule_events: [
          {
            id: evtId,
            calendar_id: personalCalId,
            creator_id: uid,
            title: '遠端最新事件',
            notes: '',
            location: '',
            start_at: '2026-12-06T09:00:00+00:00',
            end_at: '2026-12-06T10:00:00+00:00',
            all_day: false,
            color_token: 'sky',
            category_tag: '工作',
            priority: 2,
            buffer_before_min: 0,
            buffer_after_min: 0,
            is_flexible: false,
            status: 'scheduled',
            completed_at: null,
            recurrence_rule: null,
            subtasks: [],
            reminder_minutes: [15],
            external_uid: `mei-${evtId}@meischedule.app`,
            created_at: sc.remoteTs,
            updated_at: sc.remoteTs
          }
        ],
        mei_schedule_user_preferences: [
          {
            user_id: uid,
            design_theme: 'sky-glass',
            color_mode: 'light',
            auto_wrap_titles: true,
            default_view: 'day',
            work_start_hour: 8,
            work_end_hour: 18,
            default_event_minutes: 45,
            week_starts_on: 1,
            active_calendar_set: 'all',
            updated_at: sc.remoteTs
          }
        ]
      };

      const upsertCounts: Record<string, number> = {};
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
            upsert: async () => {
              upsertCounts[table] = (upsertCounts[table] || 0) + 1;
              return { data: null, error: null };
            },
            then: (resolve: (val: unknown) => void) => resolve({ data: apply(), error: null })
          };
          return qb;
        })
      } as unknown as SupabaseClient;

      const res = await mergeLocalAndCloudOnSignIn(
        uid,
        base.snapshot,
        base.preferences,
        [],
        mockClient
      );

      expect(upsertCounts['mei_schedule_calendars'] || 0).toBe(0);
      expect(upsertCounts['mei_schedule_events'] || 0).toBe(0);
      const mergedShared = res.mergedSnapshot.calendars.find((c) => c.id === sharedCalId);
      expect(mergedShared?.inviteCode).toBe(sc.remoteCode);
      expect(mergedShared?.updatedAt).toBe(sc.remoteTs);
      expect(res.mergedSnapshot.events.find((e) => e.id === evtId)?.title).toBe('遠端最新事件');
      expect(res.mergedPreferences.workStartHour).toBe(8);
    }
  });

  it('verifies Appendix A SQL hardening, shared migration SQL owner/comment guards, strict CSP without unsafe-inline, and Electron webContents hardening', () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/mei_schedule_security_hardening.sql'),
      'utf8'
    );
    expect(sql).toContain('mei_schedule_invite_attempts');
    expect(sql).toContain('ALTER TABLE public.mei_schedule_invite_attempts FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('mei_security_audit_log');
    expect(sql).toContain('ALTER TABLE public.mei_security_audit_log FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('mei_security_alerts_last_hour');
    expect(sql).toContain("USING ERRCODE = 'P0429'");
    expect(sql).toContain("'viewer'");
    expect(sql).toContain('RETURN NULL');
    expect(sql).toContain('IF v_owner_id = v_uid THEN');

    const sharedMigrationSql = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase/mei_schedule_shared_and_cleanup_migration.sql'),
      'utf8'
    );
    expect(sharedMigrationSql).toContain('mei_schedule_ensure_owner_membership');
    expect(sharedMigrationSql).toContain('REPLICA IDENTITY FULL');
    expect(sharedMigrationSql).toContain('IF v_owner_id = v_uid THEN');
    expect(sharedMigrationSql).toContain('mei_schedule_comments_insert_member');
    expect(sharedMigrationSql).toContain('mei_schedule_comments_update_author');
    expect(sharedMigrationSql).toContain('clock_timestamp()');
    expect(sharedMigrationSql).not.toMatch(/\bnow\(\)/i);
    expect(sharedMigrationSql).toContain('NOT EXISTS');

    const vercel = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
    const hdrs = Object.fromEntries(vercel.headers[0].headers.map((h: { key: string; value: string }) => [h.key, h.value]));
    expect(hdrs['Cross-Origin-Opener-Policy']).toBe('same-origin-allow-popups');
    expect(hdrs['Content-Security-Policy']).toContain("script-src 'self';");
    expect(hdrs['Content-Security-Policy']).not.toContain('*.supabase.co');

    const electronMain = fs.readFileSync(path.join(ROOT_DIR, 'electron/main.ts'), 'utf8');
    expect(electronMain).toContain('hardenWebContents');
    expect(electronMain).toContain('setWindowOpenHandler');
    expect(electronMain).toContain("will-navigate");
    expect(electronMain).toContain("will-attach-webview");
  });
});
