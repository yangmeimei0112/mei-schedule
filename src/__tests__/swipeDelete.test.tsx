import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import App from '../App';
import {
  atLocalTime,
  createCleanInitialScheduleState,
  formatLocalDate
} from '../data/seedData';
import { resetLocalScheduleDataForOwner } from '../services/localStore';

const SWIPE_CAL_SHARED = 'f1000000-0000-4000-8000-000000000004';
const SWIPE_EVT_DEEP_WORK = 'f2000000-0000-4000-8000-000000000002';
const SWIPE_EVT_SHARED_REVIEW = 'f2000000-0000-4000-8000-000000000003';
const SWIPE_EVT_STUDY = 'f2000000-0000-4000-8000-000000000004';
const SWIPE_EVT_WORKOUT = 'f2000000-0000-4000-8000-000000000005';

async function seedSwipeTestFixture(now: Date = new Date(), viewerMode = false) {
  const nowIso = now.toISOString();
  const clean = createCleanInitialScheduleState('local-guest', undefined, now);
  const personalCalId = clean.snapshot.calendars[0].id;

  clean.snapshot.calendars.push({
    id: SWIPE_CAL_SHARED,
    ownerId: viewerMode ? 'remote-owner-001' : 'local-guest',
    name: '測試共享專案群組',
    description: '滑動刪除與檢視者權限驗證',
    colorToken: 'violet',
    icon: 'users',
    calendarSet: 'shared',
    isShared: true,
    inviteCode: 'SWIP7788',
    inviteExpiresAt: null,
    visible: true,
    members: viewerMode
      ? [
          {
            calendarId: SWIPE_CAL_SHARED,
            userId: 'remote-owner-001',
            displayName: '團隊管理者',
            role: 'owner',
            joinedAt: nowIso
          },
          {
            calendarId: SWIPE_CAL_SHARED,
            userId: 'local-guest',
            displayName: '唯讀檢視者',
            role: 'viewer',
            joinedAt: nowIso
          }
        ]
      : [
          {
            calendarId: SWIPE_CAL_SHARED,
            userId: 'local-guest',
            displayName: '擁有者',
            role: 'owner',
            joinedAt: nowIso
          }
        ],
    createdAt: nowIso,
    updatedAt: nowIso
  });

  clean.snapshot.events.push(
    {
      id: SWIPE_EVT_DEEP_WORK,
      calendarId: personalCalId,
      creatorId: 'local-guest',
      title: '介面原型設計與時間軸打磨',
      notes: '測試單一行程左滑刪除',
      location: '工作室',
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
      externalUid: `mei-${SWIPE_EVT_DEEP_WORK}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: SWIPE_EVT_SHARED_REVIEW,
      calendarId: SWIPE_CAL_SHARED,
      creatorId: viewerMode ? 'remote-owner-001' : 'local-guest',
      title: '跨平台設計評審會',
      notes: '共享行程權限測試',
      location: '線上會議室',
      startAt: atLocalTime(now, 0, 14, 0),
      endAt: atLocalTime(now, 0, 15, 0),
      allDay: false,
      colorToken: 'violet',
      categoryTag: '共享',
      priority: 1,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      isFlexible: false,
      status: 'scheduled',
      completedAt: null,
      recurrenceRule: null,
      subtasks: [],
      reminderMinutes: [15],
      externalUid: `mei-${SWIPE_EVT_SHARED_REVIEW}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: SWIPE_EVT_STUDY,
      calendarId: personalCalId,
      creatorId: 'local-guest',
      title: '系統架構閱讀與筆記整理',
      notes: '深滑直接刪除與復原驗證',
      location: '書房',
      startAt: atLocalTime(now, 0, 15, 30),
      endAt: atLocalTime(now, 0, 16, 30),
      allDay: false,
      colorToken: 'amber',
      categoryTag: '學習',
      priority: 2,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      isFlexible: true,
      status: 'scheduled',
      completedAt: null,
      recurrenceRule: null,
      subtasks: [],
      reminderMinutes: [10],
      externalUid: `mei-${SWIPE_EVT_STUDY}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: SWIPE_EVT_WORKOUT,
      calendarId: personalCalId,
      creatorId: 'local-guest',
      title: '傍晚核心伸展與慢跑',
      notes: '每兩日重複行程刪除範圍測試',
      location: '河濱步道',
      startAt: atLocalTime(now, 0, 18, 30),
      endAt: atLocalTime(now, 0, 19, 30),
      allDay: false,
      colorToken: 'emerald',
      categoryTag: '個人',
      priority: 3,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      isFlexible: true,
      status: 'scheduled',
      completedAt: null,
      recurrenceRule: {
        freq: 'every_n_days',
        interval: 2
      },
      subtasks: [],
      reminderMinutes: [15],
      externalUid: `mei-${SWIPE_EVT_WORKOUT}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    }
  );

  await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
    broadcast: false
  });
}

function swipeElement(
  el: HTMLElement,
  opts: { startX: number; endX: number; startY?: number; endY?: number; release?: boolean }
) {
  const { startX, endX, startY = 100, endY = 100, release = true } = opts;
  const midX = Math.round((startX + endX) / 2);
  const midY = Math.round((startY + endY) / 2);

  fireEvent.touchStart(el, {
    touches: [{ clientX: startX, clientY: startY }]
  });
  fireEvent.touchMove(el, {
    touches: [{ clientX: midX, clientY: midY }]
  });
  fireEvent.touchMove(el, {
    touches: [{ clientX: endX, clientY: endY }]
  });
  if (release) {
    fireEvent.touchEnd(el, {
      changedTouches: [{ clientX: endX, clientY: endY }]
    });
  }
}

describe('v1.5.5 Two-Stage Swipe-to-Delete, Recurring Scope Sheet, Desktop Hover & Viewer Guard', () => {
  it('AgendaListView: supports light swipe reveal, single-card exclusivity, vertical scroll protection, tap-to-close, and delete + Undo', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_DEEP_WORK}`)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

    const deepWorkCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`);
    const studyCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`);

    expect(deepWorkCard).toHaveAttribute('data-swipe-state', 'closed');

    // Vertical scroll must NOT trigger horizontal swipe reveal
    swipeElement(deepWorkCard, { startX: 220, endX: 208, startY: 100, endY: 190 });
    expect(deepWorkCard).toHaveAttribute('data-swipe-state', 'closed');

    // Light left swipe (>= 36px, < 65% width) snaps open to revealed state
    swipeElement(deepWorkCard, { startX: 260, endX: 190 });
    expect(deepWorkCard).toHaveAttribute('data-swipe-state', 'revealed');

    // Swiping a second card closes the first card (single-card exclusivity)
    swipeElement(studyCard, { startX: 260, endX: 190 });
    expect(studyCard).toHaveAttribute('data-swipe-state', 'revealed');
    expect(deepWorkCard).toHaveAttribute('data-swipe-state', 'closed');

    // Tapping Escape snaps it closed without opening EventDetailDrawer
    const studyTitle = screen.getByText('系統架構閱讀與筆記整理');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(studyCard).toHaveAttribute('data-swipe-state', 'closed');
    expect(screen.queryByTestId('event-detail-drawer')).toBeNull();
    expect(studyTitle).toBeInTheDocument();

    // Reveal again and tap the rose-red delete pill -> deletes single event + shows Undo Toast
    swipeElement(deepWorkCard, { startX: 260, endX: 190 });
    expect(deepWorkCard).toHaveAttribute('data-swipe-state', 'revealed');
    fireEvent.click(screen.getByTestId(`swipe-delete-btn-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`));

    await waitFor(() => {
      expect(screen.queryByTestId(`swipe-card-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('介面原型設計與時間軸打磨');
    });

    // Undo restores the deleted event cleanly
    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`)).toBeInTheDocument();
    });
  });

  it('AgendaListView: deep swipe past 65% arms and deletes single event on release with working Undo', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_STUDY}`)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

    const studyCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`);
    swipeElement(studyCard, { startX: 300, endX: 50, release: false });
    expect(studyCard).toHaveAttribute('data-swipe-state', 'armed');
    expect(screen.getByTestId(`swipe-delete-btn-agenda-${SWIPE_EVT_STUDY}-${todayKey}`)).toHaveTextContent('放開移除');

    fireEvent.touchEnd(studyCard, { changedTouches: [{ clientX: 50, clientY: 100 }] });

    await waitFor(() => {
      expect(screen.queryByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('系統架構閱讀與筆記整理');
    });

    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`)).toBeInTheDocument();
    });
  });

  it('Recurring event swipe-delete opens RecurringDeleteModal supporting cancel, single, this_and_following, and all scopes', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_WORKOUT}`)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

    const futureWorkoutKey = formatLocalDate(now, 2);
    const todayWorkoutTestId = `swipe-card-agenda-${SWIPE_EVT_WORKOUT}-${todayKey}`;
    const futureWorkoutTestId = `swipe-card-agenda-${SWIPE_EVT_WORKOUT}-${futureWorkoutKey}`;

    expect(screen.getByTestId(todayWorkoutTestId)).toBeInTheDocument();
    expect(screen.getByTestId(futureWorkoutTestId)).toBeInTheDocument();

    // 1. Deep swipe opens modal -> Cancel preserves everything
    swipeElement(screen.getByTestId(todayWorkoutTestId), { startX: 300, endX: 40 });
    const modal = await screen.findByTestId('recurring-delete-modal');
    expect(modal).toHaveTextContent('傍晚核心伸展與慢跑');

    fireEvent.click(screen.getByTestId('recurring-delete-cancel-btn'));
    await waitFor(() => expect(screen.queryByTestId('recurring-delete-modal')).toBeNull());
    expect(screen.getByTestId(todayWorkoutTestId)).toBeInTheDocument();

    // 2. Scope = single removes ONLY today's occurrence, keeping future occurrences, and Undo restores it
    swipeElement(screen.getByTestId(todayWorkoutTestId), { startX: 300, endX: 40 });
    await screen.findByTestId('recurring-delete-modal');
    fireEvent.click(screen.getByTestId('recurring-delete-scope-single'));

    await waitFor(() => {
      expect(screen.queryByTestId(todayWorkoutTestId)).toBeNull();
      expect(screen.getByTestId(futureWorkoutTestId)).toBeInTheDocument();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已移除單次行程');
    });

    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => expect(screen.getByTestId(todayWorkoutTestId)).toBeInTheDocument());

    // 3. Scope = this_and_following truncates today + future occurrences
    swipeElement(screen.getByTestId(todayWorkoutTestId), { startX: 300, endX: 40 });
    await screen.findByTestId('recurring-delete-modal');
    fireEvent.click(screen.getByTestId('recurring-delete-scope-this_and_following'));

    await waitFor(() => {
      expect(screen.queryByTestId(todayWorkoutTestId)).toBeNull();
      expect(screen.queryByTestId(futureWorkoutTestId)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已移除後續系列');
    });

    // Undo restores series, then test Scope = all
    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => expect(screen.getByTestId(todayWorkoutTestId)).toBeInTheDocument());

    swipeElement(screen.getByTestId(todayWorkoutTestId), { startX: 300, endX: 40 });
    await screen.findByTestId('recurring-delete-modal');
    fireEvent.click(screen.getByTestId('recurring-delete-scope-all'));

    await waitFor(() => {
      expect(screen.queryByTestId(todayWorkoutTestId)).toBeNull();
      expect(screen.queryByTestId(futureWorkoutTestId)).toBeNull();
    });
  });

  it('TimelineView & MonthView: support swipe-to-delete and desktop hover delete while preserving TimelineView HTML5 drag', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_DEEP_WORK}`)).toBeInTheDocument());

    // TimelineView keeps draggable="true" intact alongside SwipeableEventCard
    const timelineArticle = screen.getByTestId(`timeline-event-${SWIPE_EVT_DEEP_WORK}`);
    expect(timelineArticle).toHaveAttribute('draggable', 'true');

    const timelineSwipeCard = screen.getByTestId(`swipe-card-timeline-${SWIPE_EVT_DEEP_WORK}-${todayKey}`);
    swipeElement(timelineSwipeCard, { startX: 260, endX: 190 });
    expect(timelineSwipeCard).toHaveAttribute('data-swipe-state', 'revealed');

    fireEvent.click(screen.getByTestId(`swipe-delete-btn-timeline-${SWIPE_EVT_DEEP_WORK}-${todayKey}`));
    await waitFor(() => {
      expect(screen.queryByTestId(`timeline-event-${SWIPE_EVT_DEEP_WORK}`)).toBeNull();
    });
    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_DEEP_WORK}`)).toBeInTheDocument();
    });

    // Desktop hover delete button works on an unswiped TimelineView card
    fireEvent.click(screen.getByTestId(`desktop-delete-timeline-${SWIPE_EVT_STUDY}-${todayKey}`));
    await waitFor(() => {
      expect(screen.queryByTestId(`timeline-event-${SWIPE_EVT_STUDY}`)).toBeNull();
    });
    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_STUDY}`)).toBeInTheDocument();
    });

    // Switch to MonthView and swipe-delete from the selected-day card strip below the grid
    fireEvent.click(screen.getByTestId('view-tab-month'));
    await waitFor(() => expect(screen.getByTestId('month-view')).toBeInTheDocument());

    const monthSwipeCard = screen.getByTestId(`swipe-card-month-${SWIPE_EVT_DEEP_WORK}-${todayKey}`);
    swipeElement(monthSwipeCard, { startX: 260, endX: 190 });
    expect(monthSwipeCard).toHaveAttribute('data-swipe-state', 'revealed');
    fireEvent.click(screen.getByTestId(`swipe-delete-btn-month-${SWIPE_EVT_DEEP_WORK}-${todayKey}`));

    await waitFor(() => {
      expect(screen.queryByTestId(`swipe-card-month-${SWIPE_EVT_DEEP_WORK}-${todayKey}`)).toBeNull();
    });

    // Desktop hover delete button works on MonthView
    fireEvent.click(screen.getByTestId(`desktop-delete-month-${SWIPE_EVT_STUDY}-${todayKey}`));
    await waitFor(() => {
      expect(screen.queryByTestId(`swipe-card-month-${SWIPE_EVT_STUDY}-${todayKey}`)).toBeNull();
    });
  });

  it('disables swipe-to-delete and hides desktop delete button for read-only shared calendar viewer role', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now, true);

    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_SHARED_REVIEW}`)).toBeInTheDocument());

    // TimelineView: viewer event cannot swipe-delete and has no delete pill or hover delete button
    await waitFor(
      () => {
        expect(screen.queryByTestId(`swipe-delete-btn-timeline-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeNull();
        expect(screen.queryByTestId(`desktop-delete-timeline-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeNull();
      },
      { timeout: 4000 }
    );
    const timelineSharedCard = screen.getByTestId(`swipe-card-timeline-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`);

    swipeElement(timelineSharedCard, { startX: 300, endX: 40 });
    expect(timelineSharedCard).toHaveAttribute('data-swipe-state', 'closed');
    expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_SHARED_REVIEW}`)).toBeInTheDocument();

    // AgendaListView: viewer event also strictly protected
    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

    const agendaSharedCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`);
    expect(screen.queryByTestId(`swipe-delete-btn-agenda-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeNull();
    expect(screen.queryByTestId(`desktop-delete-agenda-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeNull();

    swipeElement(agendaSharedCard, { startX: 300, endX: 40 });
    expect(agendaSharedCard).toHaveAttribute('data-swipe-state', 'closed');
    expect(screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeInTheDocument();

    // MonthView: viewer event also strictly protected
    fireEvent.click(screen.getByTestId('view-tab-month'));
    await waitFor(() => expect(screen.getByTestId('month-view')).toBeInTheDocument());

    const monthSharedCard = screen.getByTestId(`swipe-card-month-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`);
    expect(screen.queryByTestId(`swipe-delete-btn-month-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeNull();
    expect(screen.queryByTestId(`desktop-delete-month-${SWIPE_EVT_SHARED_REVIEW}-${todayKey}`)).toBeNull();

    swipeElement(monthSharedCard, { startX: 300, endX: 40 });
    expect(monthSharedCard).toHaveAttribute('data-swipe-state', 'closed');
  });

  it('v1.6.3 deep-swipe two-phase exit: glides left to -108% then collapses height before removing, while tap delete remains immediate', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_STUDY}`)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

    // 1. Deep-swipe release on single event enters Phase 1 (slide) immediately without snapping back to 0
    const studyCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`);
    const studyForeground = studyCard.querySelector('.swipe-card-foreground') as HTMLElement;
    expect(studyForeground).not.toBeNull();

    swipeElement(studyCard, { startX: 300, endX: 40, release: false });
    expect(studyCard).toHaveAttribute('data-swipe-state', 'armed');
    fireEvent.touchEnd(studyCard, { changedTouches: [{ clientX: 40, clientY: 100 }] });

    expect(studyCard).toHaveAttribute('data-swipe-state', 'exiting');
    expect(studyCard).toHaveAttribute('data-swipe-exit-phase', 'slide');
    expect(studyForeground.style.transform).toBe('translate3d(-108%, 0, 0)');
    expect(studyForeground.style.opacity).toBe('0');
    expect(studyForeground.classList.contains('swipe-card-exiting-slide')).toBe(true);
    // Card is still mounted during Phase 1 (not instantaneously deleted)
    expect(screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`)).toBeInTheDocument();

    // Transitions into Phase 2 (collapse) before unmounting
    await waitFor(() => {
      const el = screen.queryByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`);
      if (el) {
        expect(el).toHaveAttribute('data-swipe-exit-phase', 'collapse');
        expect(el.style.maxHeight).toBe('0px');
        expect(el.classList.contains('swipe-card-exiting-collapse')).toBe(true);
      }
    });

    // After collapse finishes, event is removed & Undo Toast appears; Undo restores clean closed state
    await waitFor(() => {
      expect(screen.queryByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('系統架構閱讀與筆記整理');
    });

    fireEvent.click(screen.getByTestId('studio-toast-action-btn'));
    await waitFor(() => {
      const restored = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`);
      expect(restored).toHaveAttribute('data-swipe-state', 'closed');
      expect(restored).toHaveAttribute('data-swipe-exit-phase', 'none');
    });

    // 2. Light swipe -> tap rose-red delete pill remains immediate (no two-phase exiting delay)
    const deepWorkCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`);
    swipeElement(deepWorkCard, { startX: 260, endX: 190 });
    expect(deepWorkCard).toHaveAttribute('data-swipe-state', 'revealed');
    fireEvent.click(screen.getByTestId(`swipe-delete-btn-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`));
    expect(screen.queryByTestId(`swipe-card-agenda-${SWIPE_EVT_DEEP_WORK}-${todayKey}`)).toBeNull();
  });

  it('v1.6.3 recurring event deep-swipe holds card open during modal, springs back on cancel, and runs two-phase exit upon confirm', async () => {
    const now = new Date();
    const todayKey = formatLocalDate(now);
    await seedSwipeTestFixture(now);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_WORKOUT}`)).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('view-tab-agenda'));
    await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

    const workoutTestId = `swipe-card-agenda-${SWIPE_EVT_WORKOUT}-${todayKey}`;
    const workoutCard = screen.getByTestId(workoutTestId);

    // 1. Deep swipe holds card open in pending-confirm while modal is open
    swipeElement(workoutCard, { startX: 300, endX: 40 });
    expect(await screen.findByTestId('recurring-delete-modal')).toBeInTheDocument();
    expect(workoutCard).toHaveAttribute('data-swipe-state', 'pending-confirm');

    // 2. Canceling modal smoothly returns card to closed without deleting
    fireEvent.click(screen.getByTestId('recurring-delete-cancel-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('recurring-delete-modal')).toBeNull();
      expect(screen.getByTestId(workoutTestId)).toHaveAttribute('data-swipe-state', 'closed');
    });

    // 3. Re-swiping & confirming single scope runs two-phase slide-left exit then removes
    swipeElement(screen.getByTestId(workoutTestId), { startX: 300, endX: 40 });
    expect(await screen.findByTestId('recurring-delete-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('recurring-delete-scope-single'));

    // Modal closes immediately and card enters two-phase exiting slide
    expect(screen.queryByTestId('recurring-delete-modal')).toBeNull();
    const exitingCard = screen.getByTestId(workoutTestId);
    expect(exitingCard).toHaveAttribute('data-swipe-state', 'exiting');
    expect(exitingCard).toHaveAttribute('data-swipe-exit-phase', 'slide');

    await waitFor(() => {
      expect(screen.queryByTestId(workoutTestId)).toBeNull();
      expect(screen.getByTestId('studio-toast')).toHaveTextContent('已移除單次行程');
    });
  });

  it('v1.6.3 reduced-motion deep-swipe removes immediately without animation delay', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;

    try {
      const now = new Date();
      const todayKey = formatLocalDate(now);
      await seedSwipeTestFixture(now);
      render(<App />);
      await waitFor(() => expect(screen.getByTestId(`timeline-event-${SWIPE_EVT_STUDY}`)).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('view-tab-agenda'));
      await waitFor(() => expect(screen.getByTestId('agenda-list-view')).toBeInTheDocument());

      const studyCard = screen.getByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`);
      swipeElement(studyCard, { startX: 300, endX: 40 });
      // Instant synchronous removal under prefers-reduced-motion: reduce
      expect(screen.queryByTestId(`swipe-card-agenda-${SWIPE_EVT_STUDY}-${todayKey}`)).toBeNull();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
