import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { atLocalTime, createCleanInitialScheduleState } from '../data/seedData';
import { focusAudioEngine } from '../services/focusAudioEngine';
import * as localStore from '../services/localStore';
import { saveCurrentMember, type MemberProfile } from '../services/memberAuthService';
import { clearOnlineMusicCacheForTests } from '../services/onlineMusicService';
import { supabase } from '../services/supabaseClient';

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

class StubAudioElement {
  public src: string;
  public loop = false;
  public preload = 'auto';
  public volume = 1;
  public muted = false;
  public currentTime = 0;
  private listeners = new Map<string, Set<() => void>>();

  constructor(url = '') {
    this.src = url;
  }

  public addEventListener(event: string, cb: () => void): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(cb);
  }

  public removeEventListener(event: string, cb: () => void): void {
    this.listeners.get(event)?.delete(cb);
  }

  public removeAttribute(attr: string): void {
    if (attr === 'src') this.src = '';
  }

  public play(): Promise<void> {
    this.listeners.get('playing')?.forEach((cb) => cb());
    return Promise.resolve();
  }

  public pause(): void {
    this.listeners.get('pause')?.forEach((cb) => cb());
  }
}

function createOnlineFocusFetchMock() {
  return vi.fn(async (rawUrl: string) => {
    const url = String(rawUrl);
    if (url.includes('api.openverse.org/v1/audio/') && url.includes('source=jamendo')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          page_count: 1,
          results: [
            {
              id: 'jam-study-1',
              title: 'Warm Study Lo-Fi',
              creator: 'Mei Beats',
              creator_url: 'https://www.jamendo.com/artist/meibeats',
              url: 'https://prod-1.storage.jamendo.com/?trackid=2037893&format=mp32',
              duration: 195000,
              license: 'by-nc',
              license_version: '4.0',
              license_url: 'https://creativecommons.org/licenses/by-nc/4.0/',
              foreign_landing_url: 'https://www.jamendo.com/track/2037893'
            }
          ]
        })
      } as unknown as Response;
    }

    if (url.includes('api.openverse.org/v1/audio/') && url.includes('source=freesound')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          page_count: 1,
          results: [
            {
              id: 'fs-rain-1',
              title: 'Evening Porch Rain',
              creator: 'NatureLab',
              url: 'https://cdn.freesound.org/previews/531/531497-hq.mp3',
              duration: 620000,
              license: 'cc0',
              license_version: '1.0',
              license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
              foreign_landing_url: 'https://freesound.org/s/531497/'
            },
            {
              id: 'fs-rain-2',
              title: 'Soft Window Rain',
              creator: 'NatureLab',
              url: 'https://cdn.freesound.org/previews/531/531498-hq.mp3',
              duration: 600000,
              license: 'by',
              license_version: '4.0'
            },
            {
              id: 'fs-rain-3',
              title: 'Forest Drizzle',
              creator: 'NatureLab',
              url: 'https://cdn.freesound.org/previews/531/531499-hq.mp3',
              duration: 610000,
              license: 'cc0',
              license_version: '1.0'
            },
            {
              id: 'fs-rain-4',
              title: 'Midnight Rain Loop',
              creator: 'NatureLab',
              url: 'https://cdn.freesound.org/previews/531/531500-hq.mp3',
              duration: 630000,
              license: 'cc0',
              license_version: '1.0'
            }
          ]
        })
      } as unknown as Response;
    }

    if (url.includes('all.api.radio-browser.info/json/servers')) {
      return {
        ok: true,
        status: 200,
        json: async () => [{ name: 'de1.api.radio-browser.info' }]
      } as unknown as Response;
    }

    if (url.includes('api.radio-browser.info/json/stations/search')) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            stationuuid: 'radio-lofi-1',
            name: 'SomaFM Groove Salad',
            url_resolved: 'https://ice2.somafm.com/groovesalad-128-mp3',
            homepage: 'https://somafm.com/groovesalad/',
            country: 'US',
            codec: 'MP3',
            bitrate: 128,
            hls: 0,
            lastcheckok: 1,
            tags: 'lofi,ambient'
          }
        ]
      } as unknown as Response;
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({ results: [] })
    } as unknown as Response;
  });
}

const ROOT_DIR = path.resolve(__dirname, '../..');

function collectTextFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === 'dist-electron' ||
      entry.name === '.git'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTextFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

describe('Flagship Modules: Shared Calendar & Member Removal, Focus Timer Online Audio & Background Mini Pill, Smart Preview & ICS Sync', () => {
  afterEach(() => {
    cleanup();
    focusAudioEngine.__resetForTests();
    clearOnlineMusicCacheForTests();
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      configurable: true,
      writable: true
    });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('supports guest cloud-login gate, cloud shared calendar creation, removing non-owner members with Undo, protecting owner, and posting live comments', async () => {
    // 1. Guest mode shows cloud-login gate in SharedCalendarModal & opens MemberPortalModal
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-shared-modal-btn'));
    const guestModal = await screen.findByTestId('shared-calendar-modal', {}, { timeout: 5000 });
    expect(within(guestModal).getByText('多人共享日曆與協作')).toBeInTheDocument();
    expect(guestModal.textContent).not.toMatch(/TimeTree/i);
    expect(within(guestModal).getByTestId('shared-auth-gate')).toBeInTheDocument();

    fireEvent.click(within(guestModal).getByTestId('shared-open-member-portal-btn'));
    expect(await screen.findByTestId('member-portal-modal', {}, { timeout: 5000 })).toBeInTheDocument();

    cleanup();
    await localStore.clearAllLocalData();

    // 2. Cloud-authenticated owner with 1 real shared calendar + 1 shared event
    const ownerUid = 'a1111111-1111-4111-8111-111111111111';
    const editorUid = 'b2222222-2222-4222-8222-222222222222';
    const viewerUid = 'c3333333-3333-4333-8333-333333333333';
    const sharedCalId = 'd4444444-4444-4444-8444-444444444444';
    const sharedEvtId = 'e5555555-5555-4555-8555-555555555555';
    const now = new Date();
    const nowIso = now.toISOString();

    saveCurrentMember(
      makeMemberProfile({
        uid: ownerUid,
        displayName: '測試擁有者',
        email: 'owner@example.com',
        authProvider: 'email'
      })
    );

    const base = createCleanInitialScheduleState(ownerUid, '測試擁有者', now);
    const sharedCal = {
      id: sharedCalId,
      ownerId: ownerUid,
      name: '產品衝刺群組',
      description: '跨部門排程討論共享日曆',
      colorToken: 'violet' as const,
      icon: 'users',
      calendarSet: 'shared' as const,
      isShared: true,
      inviteCode: 'TEAM8822',
      inviteExpiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      visible: true,
      members: [
        { calendarId: sharedCalId, userId: ownerUid, displayName: '測試擁有者', role: 'owner' as const, joinedAt: nowIso },
        { calendarId: sharedCalId, userId: editorUid, displayName: '林小語', role: 'editor' as const, joinedAt: nowIso },
        { calendarId: sharedCalId, userId: viewerUid, displayName: '陳宇航', role: 'viewer' as const, joinedAt: nowIso }
      ],
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const sharedEvt = {
      id: sharedEvtId,
      calendarId: sharedCalId,
      creatorId: ownerUid,
      title: '跨平台設計評審會',
      notes: '檢視最新迭代進度',
      location: '線上會議室',
      startAt: atLocalTime(now, 0, 14, 0),
      endAt: atLocalTime(now, 0, 15, 0),
      allDay: false,
      colorToken: 'violet' as const,
      categoryTag: '共享',
      priority: 1 as const,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      isFlexible: false,
      status: 'scheduled' as const,
      completedAt: null,
      recurrenceRule: null,
      subtasks: [],
      reminderMinutes: [15],
      externalUid: `mei-${sharedEvtId}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    base.snapshot.calendars.push(sharedCal);
    base.snapshot.events.push(sharedEvt);

    await localStore.resetLocalScheduleDataForOwner(base.snapshot, base.preferences, ownerUid, {
      broadcast: false
    });

    // Mock Supabase remote DB backed by in-memory rows for this test
    const remoteCalendars: Record<string, unknown>[] = [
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
        created_at: nowIso,
        updated_at: nowIso
      },
      {
        id: sharedCalId,
        owner_id: ownerUid,
        name: sharedCal.name,
        description: sharedCal.description,
        color_token: 'violet',
        icon: 'users',
        calendar_set: 'shared',
        is_shared: true,
        invite_code: 'TEAM8822',
        invite_expires_at: sharedCal.inviteExpiresAt,
        created_at: nowIso,
        updated_at: nowIso
      }
    ];
    const remoteMembers: Record<string, unknown>[] = sharedCal.members.map((m) => ({
      calendar_id: m.calendarId,
      user_id: m.userId,
      display_name: m.displayName,
      role: m.role,
      joined_at: m.joinedAt
    }));
    const remoteEvents: Record<string, unknown>[] = [
      {
        id: sharedEvtId,
        calendar_id: sharedCalId,
        creator_id: ownerUid,
        title: sharedEvt.title,
        notes: sharedEvt.notes,
        location: sharedEvt.location,
        start_at: sharedEvt.startAt,
        end_at: sharedEvt.endAt,
        all_day: false,
        color_token: 'violet',
        category_tag: '共享',
        priority: 1,
        buffer_before_min: 0,
        buffer_after_min: 0,
        is_flexible: false,
        status: 'scheduled',
        completed_at: null,
        recurrence_rule: null,
        subtasks: [],
        reminder_minutes: [15],
        external_uid: sharedEvt.externalUid,
        created_at: nowIso,
        updated_at: nowIso
      }
    ];
    const remoteComments: Record<string, unknown>[] = [];

    const makeQueryBuilder = (table: string) => {
      const getRows = () => {
        if (table === 'mei_schedule_calendars') return remoteCalendars;
        if (table === 'mei_schedule_calendar_members') return remoteMembers;
        if (table === 'mei_schedule_events') return remoteEvents;
        if (table === 'mei_schedule_event_comments') return remoteComments;
        return [];
      };
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const applyFilters = () => getRows().filter((r) => filters.every((fn) => fn(r)));
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        maybeSingle: async () => ({ data: applyFilters()[0] ?? null, error: null }),
        insert: async (payload: Record<string, unknown>) => {
          getRows().push(payload);
          return { data: [payload], error: null };
        },
        upsert: async (payload: Record<string, unknown> | Record<string, unknown>[]) => {
          const arr = Array.isArray(payload) ? payload : [payload];
          const rows = getRows();
          for (const row of arr) {
            if (table === 'mei_schedule_calendar_members') {
              const idx = rows.findIndex(
                (r) => r.calendar_id === row.calendar_id && r.user_id === row.user_id
              );
              if (idx >= 0) rows[idx] = row;
              else rows.push(row);
            } else if (row.id) {
              const idx = rows.findIndex((r) => r.id === row.id);
              if (idx >= 0) rows[idx] = row;
              else rows.push(row);
            }
          }
          return { data: arr, error: null };
        },
        update: (patch: Record<string, unknown>) => ({
          eq: (c1: string, v1: unknown) => ({
            eq: async (c2: string, v2: unknown) => {
              for (const r of getRows()) {
                if (r[c1] === v1 && r[c2] === v2) Object.assign(r, patch);
              }
              return { error: null };
            }
          })
        }),
        delete: () => ({
          eq: (c1: string, v1: unknown) => {
            const delBy1 = async () => {
              const rows = getRows();
              for (let i = rows.length - 1; i >= 0; i--) {
                if (rows[i][c1] === v1) rows.splice(i, 1);
              }
              return { error: null };
            };
            return {
              eq: async (c2: string, v2: unknown) => {
                const rows = getRows();
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (rows[i][c1] === v1 && rows[i][c2] === v2) rows.splice(i, 1);
                }
                return { error: null };
              },
              then: (resolve: (val: unknown) => void) => void delBy1().then(resolve)
            };
          }
        }),
        then: (resolve: (val: unknown) => void) => resolve({ data: applyFilters(), error: null })
      };
      return builder;
    };

    vi.spyOn(supabase!, 'from').mockImplementation((table: string) => makeQueryBuilder(table) as never);
    vi.spyOn(supabase!, 'rpc').mockImplementation(((fnName: string, params?: Record<string, unknown>) =>
      (async () => {
        if (fnName === 'mei_schedule_join_by_invite_code') {
          const code = String(params?.p_invite_code || '').toUpperCase();
          const found = remoteCalendars.find(
            (c) => c.is_shared && String(c.invite_code || '').toUpperCase() === code
          );
          return { data: found ? found.id : null, error: null };
        }
        return { data: null, error: null };
      })()) as never);

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-shared-modal-btn'));
    const sharedModal = await screen.findByTestId('shared-calendar-modal', {}, { timeout: 5000 });

    // Shared calendar starts with 3 members; owner has NO remove button, non-owner does
    await waitFor(() => {
      expect(screen.getByTestId(`shared-member-count-${sharedCalId}`)).toHaveTextContent('3 人');
    });
    expect(screen.queryByTestId(`remove-member-${sharedCalId}-${ownerUid}`)).toBeNull();
    const removeLinBtn = screen.getByTestId(`remove-member-${sharedCalId}-${editorUid}`);
    expect(removeLinBtn).toBeInTheDocument();

    // Remove member 林小語 -> count drops to 2 and Undo Toast restores her
    fireEvent.click(removeLinBtn);
    await waitFor(() => {
      expect(screen.getByTestId(`shared-member-count-${sharedCalId}`)).toHaveTextContent('2 人');
      expect(screen.queryByTestId(`shared-member-row-${sharedCalId}-${editorUid}`)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已移除成員「林小語」');
    });

    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`shared-member-count-${sharedCalId}`)).toHaveTextContent('3 人');
      expect(screen.getByTestId(`shared-member-row-${sharedCalId}-${editorUid}`)).toBeInTheDocument();
    });

    // Entering a nonexistent 6-char invite code MUST NOT create a new shared team; must notify user instead
    expect(within(sharedModal).getByText('已參與的共享日曆 (1)')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('shared-join-code-input'), {
      target: { value: 'ZZZZ99' }
    });
    fireEvent.click(screen.getByTestId('shared-join-submit-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('shared-join-error')).toHaveTextContent('邀請碼「ZZZZ99」不存在');
      expect(screen.getByTestId('shared-join-error')).toHaveTextContent('建立新的多人共享日曆');
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('邀請碼「ZZZZ99」不存在');
    });
    expect(within(sharedModal).getByText('已參與的共享日曆 (1)')).toBeInTheDocument();

    // Entering own existing invite code notifies user they are already owner and clears error
    fireEvent.change(screen.getByTestId('shared-join-code-input'), {
      target: { value: 'TEAM8822' }
    });
    fireEvent.click(screen.getByTestId('shared-join-submit-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('shared-join-error')).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('您已是共享日曆「產品衝刺群組」的擁有者');
    });
    expect(within(sharedModal).getByText('已參與的共享日曆 (1)')).toBeInTheDocument();

    // Creating a new shared calendar awaits Supabase insert and appends the real group
    fireEvent.change(screen.getByTestId('shared-create-name-input'), {
      target: { value: '家庭週末旅遊' }
    });
    fireEvent.click(screen.getByTestId('shared-create-submit-btn'));
    await waitFor(() => {
      expect(within(sharedModal).getByText('家庭週末旅遊')).toBeInTheDocument();
      expect(within(sharedModal).getByText('已參與的共享日曆 (2)')).toBeInTheDocument();
    });

    // Close modal and open shared event detail drawer to post a comment
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('shared-calendar-modal')).toBeNull());

    const sharedEventCard = screen.getByTestId(`timeline-event-${sharedEvtId}`);
    fireEvent.click(sharedEventCard.querySelector('button.text-left')!);
    await waitFor(() => expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument(), {
      timeout: 5000
    });
    expect(screen.getByTestId('event-detail-drawer').textContent).not.toContain('免費');

    fireEvent.change(screen.getByTestId('event-comment-input'), {
      target: { value: '我已補充最新進度連結，會議準時開始！' }
    });
    fireEvent.click(screen.getByTestId('event-comment-submit-btn'));

    await waitFor(() => {
      expect(screen.getByText('我已補充最新進度連結，會議準時開始！')).toBeInTheDocument();
    });
  });

  it('searches & mixes online light music + ambient sound, persists favorites & FocusMiniPill track title, handles offline shortcut, and updates Analytics on completion', async () => {
    vi.stubGlobal('Audio', StubAudioElement);
    vi.stubGlobal('fetch', createOnlineFocusFetchMock());

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-focus-modal-btn'));
    await screen.findByTestId('focus-timer-modal', {}, { timeout: 5000 });
    expect(screen.getByTestId('focus-music-panel')).toBeInTheDocument();

    // Auto-fetched Jamendo light music result appears and can be selected + favorited
    const musicPlayBtn = await screen.findByTestId(
      'focus-result-play-ov-jamendo-jam-study-1',
      {},
      { timeout: 5000 }
    );
    fireEvent.click(musicPlayBtn);
    fireEvent.click(screen.getByTestId('focus-favorite-btn-ov-jamendo-jam-study-1'));

    await waitFor(() => {
      expect(focusAudioEngine.getSnapshot().isPlaying).toBe(true);
      expect(focusAudioEngine.getSnapshot().musicTrack?.title).toBe('Warm Study Lo-Fi');
      expect(screen.getByTestId('focus-music-attribution')).toHaveTextContent('CC BY-NC 4.0');
    });

    // Bilingual ZH search shows smart translation indicator
    fireEvent.change(screen.getByTestId('focus-search-input'), { target: { value: '鋼琴' } });
    fireEvent.click(screen.getByTestId('focus-search-submit-btn'));
    expect(
      await screen.findByTestId('focus-translation-badge', {}, { timeout: 5000 })
    ).toHaveTextContent('soft piano relaxing');

    // Switch to Ambient tab and layer Freesound rain ambient simultaneously
    fireEvent.click(screen.getByTestId('focus-tab-ambient'));
    const ambientPlayBtn = await screen.findByTestId(
      'focus-result-play-ov-freesound-fs-rain-1',
      {},
      { timeout: 5000 }
    );
    fireEvent.click(ambientPlayBtn);

    await waitFor(() => {
      expect(focusAudioEngine.getSnapshot().ambientTrack?.title).toBe('Evening Porch Rain');
      expect(screen.getByTestId('focus-ambient-attribution')).toHaveTextContent('CC0 1.0');
    });

    // Switch to Library tab and confirm Favorites + Recent history are listed
    fireEvent.click(screen.getByTestId('focus-tab-library'));
    expect(screen.getByTestId('focus-favorites-list')).toHaveTextContent('Warm Study Lo-Fi');
    expect(screen.getByTestId('focus-recent-list')).toHaveTextContent('Evening Porch Rain');

    // Start Pomodoro timer and close modal -> FocusMiniPill shows active track title & level bars
    fireEvent.click(screen.getByTestId('focus-timer-toggle-btn'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('focus-timer-modal')).toBeNull());
    expect(screen.getByTestId('focus-mini-pill')).toBeInTheDocument();
    expect(screen.getByTestId('focus-mini-track-title')).toHaveTextContent('Warm Study Lo-Fi');

    // Mute directly from mini pill, then re-open modal
    fireEvent.click(screen.getByTestId('focus-mini-mute-btn'));
    expect(focusAudioEngine.getSnapshot().isMuted).toBe(true);

    fireEvent.click(screen.getByTestId('focus-mini-reopen-btn'));
    await screen.findByTestId('focus-timer-modal', {}, { timeout: 5000 });

    // Offline search surfaces error banner + 1-click local file import shortcut
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      configurable: true,
      writable: true
    });
    fireEvent.click(screen.getByTestId('focus-tab-radio'));
    expect(
      await screen.findByTestId('focus-audio-error-banner', {}, { timeout: 5000 })
    ).toHaveTextContent('離線');
    expect(screen.getByTestId('focus-error-import-local-btn')).toBeInTheDocument();

    // Complete focus session -> stops audio & adds 25m to Analytics Dashboard (0m -> 25m on clean state)
    fireEvent.click(screen.getByTestId('focus-complete-record-btn'));
    await waitFor(() => expect(screen.queryByTestId('focus-timer-modal')).toBeNull());
    expect(screen.queryByTestId('focus-mini-pill')).toBeNull();

    fireEvent.click(screen.getByTestId('open-analytics-modal-btn'));
    await screen.findByTestId('analytics-dashboard-modal', {}, { timeout: 5000 });
    expect(screen.getByTestId('analytics-total-focus')).toHaveTextContent('25m');
  });

  it('previews Smart Auto-Fill proposals and applies them atomically with Undo support', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    // Add 1 real unscheduled task inside TaskInboxDrawer (zero sample tasks on fresh boot)
    fireEvent.click(screen.getByTestId('toggle-inbox-drawer-btn'));
    await screen.findByTestId('task-inbox-drawer', {}, { timeout: 5000 });
    fireEvent.change(screen.getByTestId('inbox-add-task-input'), {
      target: { value: '整理智慧排程測試待辦' }
    });
    fireEvent.click(screen.getByTestId('inbox-add-task-btn'));
    await waitFor(() => {
      expect(screen.getByText('整理智慧排程測試待辦')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
    await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });

    const applyBtn = screen.getByTestId('smart-apply-proposals-btn');
    await waitFor(() => expect(applyBtn).not.toBeDisabled(), { timeout: 5000 });
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已套用');
    });
  });

  it('imports external .ics text inside CalendarSyncModal and reports imported count', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('timeline-view')).toBeInTheDocument(), {
      timeout: 5000
    });

    fireEvent.click(screen.getByTestId('open-sync-modal-btn'));
    await screen.findByTestId('calendar-sync-modal', {}, { timeout: 5000 });

    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ext-demo-999@example.com',
      'DTSTART:20261124T080000Z',
      'DTEND:20261124T090000Z',
      'SUMMARY:外部匯入跨國同步會議',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    fireEvent.change(screen.getByTestId('sync-import-paste-textarea'), {
      target: { value: sampleIcs }
    });
    fireEvent.click(screen.getByTestId('sync-import-paste-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('sync-import-report')).toHaveTextContent('成功匯入 1 筆行程');
    });
  });

  it('contains ZERO TimeTree brand labels and ZERO 免費 copy across src/, README.md, docs/, and supabase/', () => {
    const exts = new Set(['.ts', '.tsx', '.css', '.md', '.sql', '.html']);
    const files = [
      ...collectTextFiles(path.join(ROOT_DIR, 'src'), exts),
      ...collectTextFiles(path.join(ROOT_DIR, 'docs'), exts),
      ...collectTextFiles(path.join(ROOT_DIR, 'supabase'), exts),
      path.join(ROOT_DIR, 'README.md')
    ].filter((f) => !f.endsWith('sharedAndFocus.test.tsx'));

    for (const filePath of files) {
      const text = fs.readFileSync(filePath, 'utf8');
      expect(
        /TimeTree/i.test(text),
        `Found forbidden TimeTree text in ${path.relative(ROOT_DIR, filePath)}`
      ).toBe(false);
      expect(
        text.includes('免費'),
        `Found forbidden 免費 text in ${path.relative(ROOT_DIR, filePath)}`
      ).toBe(false);
    }
  });
});
