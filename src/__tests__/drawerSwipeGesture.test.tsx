import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { atLocalTime, createCleanInitialScheduleState } from '../data/seedData';
import { resetLocalScheduleDataForOwner } from '../services/localStore';
import { toLocalDateKey } from '../services/recurrenceEngine';
import * as notificationBridge from '../services/notificationBridge';
import {
  DRAWER_DISMISS_MIN_PX,
  DRAWER_FLICK_MIN_PX,
  DRAWER_FLICK_VELOCITY_PX_MS,
  shouldDismissDrawer,
  shouldIgnoreSwipeTarget
} from '../utils/useDrawerSwipeGesture';

const ORIG_INNER_WIDTH = window.innerWidth;
const ORIG_INNER_HEIGHT = window.innerHeight;

const GESTURE_EVT_PRIMARY = 'a1000000-0000-4000-8000-000000000011';
const GESTURE_EVT_PRIMARY_TITLE = '側頁手勢互動體驗測試會議';
const GESTURE_EVT_RECURRING = 'a1000000-0000-4000-8000-000000000012';
const GESTURE_TASK_PRIMARY = 'a2000000-0000-4000-8000-000000000021';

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

async function openPrimaryEventDetail(): Promise<{
  wrapper: HTMLElement;
  backdrop: HTMLElement;
  dialog: HTMLElement;
}> {
  const eventCard = await screen.findByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`);
  fireEvent.click(within(eventCard).getByRole('button', { name: GESTURE_EVT_PRIMARY_TITLE }));
  const wrapper = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
  const backdrop = screen.getByTestId('event-detail-backdrop');
  const dialog = within(wrapper).getByRole('dialog');
  return { wrapper, backdrop, dialog };
}

async function seedDrawerSwipeFixture(now: Date = new Date()): Promise<void> {
  const nowIso = now.toISOString();
  const clean = createCleanInitialScheduleState('local-guest', undefined, now);
  const personalCalId = clean.snapshot.calendars[0].id;

  clean.snapshot.events.push(
    {
      id: GESTURE_EVT_PRIMARY,
      calendarId: personalCalId,
      creatorId: 'local-guest',
      title: GESTURE_EVT_PRIMARY_TITLE,
      notes: '用於驗證行程詳情抽屜與邊緣滑動衝突防護',
      location: '工作室',
      startAt: atLocalTime(now, 0, 10, 0),
      endAt: atLocalTime(now, 0, 11, 0),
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
      externalUid: `mei-${GESTURE_EVT_PRIMARY}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: GESTURE_EVT_RECURRING,
      calendarId: personalCalId,
      creatorId: 'local-guest',
      title: '每日例行站會',
      notes: '用於驗證重複刪除彈窗 Portal 防護',
      location: '線上',
      startAt: atLocalTime(now, 0, 14, 0),
      endAt: atLocalTime(now, 0, 14, 30),
      allDay: false,
      colorToken: 'emerald',
      categoryTag: '例行',
      priority: 2,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      isFlexible: false,
      status: 'scheduled',
      completedAt: null,
      recurrenceRule: {
        freq: 'daily',
        interval: 1
      },
      subtasks: [],
      reminderMinutes: [10],
      externalUid: `mei-${GESTURE_EVT_RECURRING}@meischedule.app`,
      createdAt: nowIso,
      updatedAt: nowIso
    }
  );

  clean.snapshot.tasks.push({
    id: GESTURE_TASK_PRIMARY,
    userId: 'local-guest',
    calendarId: personalCalId,
    title: '整理抽屜滑動手勢驗收清單',
    notes: '',
    estimatedMinutes: 30,
    priority: 1,
    dueDate: null,
    categoryTag: '待辦',
    completed: false,
    scheduledEventId: null,
    subtasks: [],
    sortOrder: 0,
    createdAt: nowIso,
    updatedAt: nowIso
  });

  await resetLocalScheduleDataForOwner(clean.snapshot, clean.preferences, 'local-guest', {
    broadcast: false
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
    startY?: number;
    endY?: number;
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
    startY = 240,
    endY = 240,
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

describe('Scheme C Drawer Swipe-to-Dismiss & Safe-Zone Edge-Swipe Open', () => {
  afterEach(() => {
    cleanup();
    setViewport(ORIG_INNER_WIDTH, ORIG_INNER_HEIGHT);
    setReducedMotion(false);
    vi.restoreAllMocks();
  });

  describe('Pure helpers: shouldDismissDrawer & shouldIgnoreSwipeTarget', () => {
    it('evaluates distance ratio, 72px floor, and 0.45 px/ms flick thresholds accurately', () => {
      expect(shouldDismissDrawer(0, 320, 1.2)).toBe(false);
      expect(shouldDismissDrawer(-50, 320, 1.2)).toBe(false);
      expect(shouldDismissDrawer(Number.NaN, 320, 1.2)).toBe(false);

      // Narrow drawer (200px): 30% = 60px < 72px floor -> requires >= 72px
      expect(shouldDismissDrawer(DRAWER_DISMISS_MIN_PX - 1, 200, 0.1)).toBe(false);
      expect(shouldDismissDrawer(DRAWER_DISMISS_MIN_PX, 200, 0.1)).toBe(true);

      // Wider drawer (360px): 30% = 108px > 72px floor
      expect(shouldDismissDrawer(100, 360, 0.1)).toBe(false);
      expect(shouldDismissDrawer(108, 360, 0.1)).toBe(true);

      // Velocity flick (>= 0.45 px/ms AND >= 24px)
      expect(shouldDismissDrawer(DRAWER_FLICK_MIN_PX, 360, DRAWER_FLICK_VELOCITY_PX_MS)).toBe(true);
      expect(shouldDismissDrawer(DRAWER_FLICK_MIN_PX - 1, 360, 0.9)).toBe(false);
      expect(shouldDismissDrawer(40, 360, DRAWER_FLICK_VELOCITY_PX_MS - 0.01)).toBe(false);
    });

    it('filters editable controls, data-swipe-ignore, and direction-aware horizontal scroll containers', () => {
      const boundary = document.createElement('div');
      const input = document.createElement('input');
      const textarea = document.createElement('textarea');
      const select = document.createElement('select');
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      const editableChild = document.createElement('span');
      editable.appendChild(editableChild);
      const ignored = document.createElement('div');
      ignored.setAttribute('data-swipe-ignore', 'true');
      const ignoredBtn = document.createElement('button');
      ignored.appendChild(ignoredBtn);

      const hScroller = document.createElement('div');
      hScroller.className = 'overflow-x-auto';
      const scrollerChild = document.createElement('div');
      hScroller.appendChild(scrollerChild);

      const hiddenBox = document.createElement('div');
      hiddenBox.className = 'overflow-x-hidden';
      const hiddenChild = document.createElement('span');
      hiddenBox.appendChild(hiddenChild);

      boundary.append(input, textarea, select, editable, ignored, hScroller, hiddenBox);
      document.body.appendChild(boundary);

      try {
        expect(shouldIgnoreSwipeTarget(input, boundary, 'right')).toBe(true);
        expect(shouldIgnoreSwipeTarget(textarea, boundary, 'down')).toBe(true);
        expect(shouldIgnoreSwipeTarget(select, boundary, 'left')).toBe(true);
        expect(shouldIgnoreSwipeTarget(editableChild, boundary, 'right')).toBe(true);
        expect(shouldIgnoreSwipeTarget(ignoredBtn, boundary, 'left')).toBe(true);

        // Horizontally scrollable container at scrollLeft = 0 (can scroll right on finger-left, not left on finger-right)
        Object.defineProperty(hScroller, 'scrollWidth', { value: 740, configurable: true });
        Object.defineProperty(hScroller, 'clientWidth', { value: 360, configurable: true });
        Object.defineProperty(hScroller, 'scrollLeft', { value: 0, configurable: true, writable: true });

        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'left')).toBe(true);
        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'right')).toBe(false);
        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'down')).toBe(false);

        // Scrolled halfway: blocks both left and right
        hScroller.scrollLeft = 180;
        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'left')).toBe(true);
        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'right')).toBe(true);

        // Scrolled to far right: allows left, blocks right
        hScroller.scrollLeft = 380;
        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'left')).toBe(false);
        expect(shouldIgnoreSwipeTarget(scrollerChild, boundary, 'right')).toBe(true);

        // overflow-x-hidden is never treated as a horizontal scroller
        Object.defineProperty(hiddenBox, 'scrollWidth', { value: 500, configurable: true });
        Object.defineProperty(hiddenBox, 'clientWidth', { value: 200, configurable: true });
        Object.defineProperty(hiddenBox, 'scrollLeft', { value: 0, configurable: true });
        expect(shouldIgnoreSwipeTarget(hiddenChild, boundary, 'left')).toBe(false);
      } finally {
        document.body.removeChild(boundary);
      }
    });
  });

  describe('AppSidebar swipe-to-dismiss & desktop Mini Rail collapse', () => {
    it('supports mobile >30% drag with mid-drag GPU follow & backdrop fade, fast flick, backdrop swipe, bounce-back with click suppression, vertical lock, opposite direction ignore, and touchcancel', async () => {
      setViewport(390, 844);
      await seedDrawerSwipeFixture();
      const hapticSpy = vi.spyOn(notificationBridge, 'triggerLightHaptic').mockResolvedValue();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      // Open mobile sidebar
      fireEvent.click(screen.getByTestId('toggle-sidebar-btn'));
      const sidebar = screen.getByTestId('app-sidebar');
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');
      expect(screen.getByTestId('mobile-sidebar-overlay')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-swipe-indicator')).toBeInTheDocument();
      mockPanelRect(sidebar, 280, 844);

      // 1. Vertical scroll should NOT dismiss
      swipeTouch(sidebar, clock, {
        startX: 160,
        endX: 148,
        startY: 200,
        endY: 360,
        durationMs: 360
      });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');

      // 2. Opposite-direction right swipe should NOT dismiss
      swipeTouch(sidebar, clock, {
        startX: 60,
        endX: 200,
        startY: 220,
        endY: 220,
        durationMs: 300
      });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');

      // 3. Partial slow drag on backdrop bounces back, keeps settled class, and suppresses accidental click within 260ms
      const overlay = screen.getByTestId('mobile-sidebar-overlay');
      swipeTouch(overlay, clock, {
        startX: 340,
        endX: 300,
        durationMs: 450
      });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');
      expect(sidebar.classList.contains('drawer-swipe-settled')).toBe(true);
      // Trailing click inside 260ms window must be swallowed (must NOT close sidebar!)
      clock.advance(80);
      fireEvent.click(overlay);
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');

      // 4. Drag then idle pause > 100ms before release zeroes velocity -> bounces back
      clock.advance(300);
      swipeTouch(sidebar, clock, {
        startX: 200,
        endX: 156,
        durationMs: 45,
        pauseBeforeEndMs: 150
      });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');

      // 5. touchcancel even past threshold MUST bounce back and never dismiss
      swipeTouch(sidebar, clock, {
        startX: 220,
        endX: 60,
        durationMs: 300,
        cancel: true
      });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');

      // 6. Mid-drag frame check (>30% left swipe) + release dismisses and calls haptic
      swipeTouch(sidebar, clock, {
        startX: 240,
        endX: 110,
        durationMs: 420,
        release: false
      });
      expect(sidebar.classList.contains('drawer-is-swiping')).toBe(true);
      expect(sidebar.style.transform).toContain('translate3d(-130px, 0px, 0px)');
      const midOpacity = Number.parseFloat(overlay.style.opacity);
      expect(midOpacity).toBeGreaterThan(0);
      expect(midOpacity).toBeLessThan(1);

      fireEvent.touchEnd(sidebar, { changedTouches: [{ clientX: 110, clientY: 240 }] });
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail'));
      expect(screen.queryByTestId('mobile-sidebar-overlay')).toBeNull();
      expect(hapticSpy).toHaveBeenCalledTimes(1);

      // 7. Re-open and test fast flick (< 72px, >= 0.45 px/ms)
      clock.advance(400);
      fireEvent.click(screen.getByTestId('toggle-sidebar-btn'));
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');
      swipeTouch(sidebar, clock, {
        startX: 200,
        endX: 156,
        durationMs: 50
      });
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail'));

      // 8. Re-open and test left-swipe directly on mobile-sidebar-overlay backdrop
      clock.advance(400);
      fireEvent.click(screen.getByTestId('toggle-sidebar-btn'));
      const overlay2 = screen.getByTestId('mobile-sidebar-overlay');
      swipeTouch(overlay2, clock, {
        startX: 350,
        endX: 200,
        durationMs: 360
      });
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail'));
    });

    it('collapses docked touch desktop AppSidebar (1280px) cleanly into 64px Mini Rail with damped drag feedback', async () => {
      setViewport(1280, 800);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      const sidebar = screen.getByTestId('app-sidebar');
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded');
      mockPanelRect(sidebar, 264, 800);

      // Mid-drag should apply damped transform (<= 56px) rather than full -120px
      swipeTouch(sidebar, clock, {
        startX: 200,
        endX: 80,
        durationMs: 360,
        release: false
      });
      expect(sidebar.classList.contains('drawer-is-swiping')).toBe(true);
      const match = /translate3d\((-?\d+)px/.exec(sidebar.style.transform);
      expect(match).not.toBeNull();
      expect(Math.abs(Number(match?.[1]))).toBeLessThanOrEqual(56);
      expect(Math.abs(Number(match?.[1]))).toBeGreaterThan(0);

      fireEvent.touchEnd(sidebar, { changedTouches: [{ clientX: 80, clientY: 240 }] });
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail'));
      expect(sidebar.style.transform).toBe('');
    });
  });

  describe('TaskInboxDrawer swipe-to-dismiss & wide desktop docked wing collapse', () => {
    it('supports mobile >30% drag, fast flick, backdrop swipe, input selection guard, and bounce-back', async () => {
      setViewport(390, 844);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      // Open TaskInboxDrawer
      fireEvent.click(screen.getByTestId('toggle-inbox-drawer-btn'));
      const inbox = screen.getByTestId('task-inbox-drawer');
      const overlay = screen.getByTestId('right-inbox-drawer-overlay');
      expect(screen.getByTestId('inbox-swipe-indicator')).toBeInTheDocument();
      mockPanelRect(inbox, 320, 844);

      // 1. Horizontal swipe inside <input> must NOT close drawer
      const taskInput = screen.getByTestId('inbox-add-task-input');
      swipeTouch(taskInput, clock, {
        startX: 100,
        endX: 280,
        durationMs: 250
      });
      expect(screen.getByTestId('task-inbox-drawer')).toBeInTheDocument();

      // 2. Insufficient slow drag bounces back and stays open
      swipeTouch(inbox, clock, {
        startX: 120,
        endX: 160,
        durationMs: 450
      });
      expect(screen.getByTestId('task-inbox-drawer')).toBeInTheDocument();
      expect(inbox.classList.contains('drawer-swipe-settled')).toBe(true);

      // 3. >30% right swipe shows mid-drag GPU follow + backdrop fade and dismisses on release
      clock.advance(400);
      swipeTouch(inbox, clock, {
        startX: 100,
        endX: 230,
        durationMs: 420,
        release: false
      });
      expect(inbox.classList.contains('drawer-is-swiping')).toBe(true);
      expect(inbox.style.transform).toContain('translate3d(130px, 0px, 0px)');
      const midOpacity = Number.parseFloat(overlay.style.opacity);
      expect(midOpacity).toBeGreaterThan(0);
      expect(midOpacity).toBeLessThan(1);

      fireEvent.touchEnd(inbox, { changedTouches: [{ clientX: 230, clientY: 240 }] });
      await waitFor(() => expect(screen.queryByTestId('task-inbox-drawer')).toBeNull());

      // 4. Re-open and test fast right flick
      clock.advance(400);
      fireEvent.click(screen.getByTestId('toggle-inbox-drawer-btn'));
      const inbox2 = screen.getByTestId('task-inbox-drawer');
      mockPanelRect(inbox2, 320, 844);
      swipeTouch(inbox2, clock, {
        startX: 140,
        endX: 184,
        durationMs: 50
      });
      await waitFor(() => expect(screen.queryByTestId('task-inbox-drawer')).toBeNull());

      // 5. Re-open and test right swipe on right-inbox-drawer-overlay backdrop
      clock.advance(400);
      fireEvent.click(screen.getByTestId('toggle-inbox-drawer-btn'));
      const overlay2 = screen.getByTestId('right-inbox-drawer-overlay');
      const inbox3 = screen.getByTestId('task-inbox-drawer');
      mockPanelRect(inbox3, 320, 844);
      swipeTouch(overlay2, clock, {
        startX: 20,
        endX: 180,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('task-inbox-drawer')).toBeNull());
    });

    it('collapses docked right wing TaskInboxDrawer on 1600px wide touchscreen desktop', async () => {
      setViewport(1600, 900);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      fireEvent.click(screen.getByTestId('toggle-inbox-drawer-btn'));
      const inbox = screen.getByTestId('task-inbox-drawer');
      mockPanelRect(inbox, 320, 900);

      swipeTouch(inbox, clock, {
        startX: 1320,
        endX: 1460,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('task-inbox-drawer')).toBeNull());
    });
  });

  describe('EventDetailDrawer & SmartRescheduleDrawer dual-axis (right-or-down) dismiss', () => {
    it('EventDetailDrawer at 1024px: right swipe fades sibling backdrop without fading dialog, ignores input & downward swipe, and supports direct backdrop swipe/click guard', async () => {
      setViewport(1024, 768);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      const { backdrop, dialog } = await openPrimaryEventDetail();
      mockPanelRect(dialog, 480, 768);

      // F03 contract: sibling backdrop directly carries touch-none and no pointer-events-none
      expect(backdrop.className).toContain('touch-none');
      expect(backdrop.className).not.toContain('pointer-events-none');

      // 1. Swipe inside title input must be ignored
      const titleInput = screen.getByTestId('event-detail-title-input');
      swipeTouch(titleInput, clock, {
        startX: 600,
        endX: 850,
        durationMs: 300
      });
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();

      // 2. Downward swipe at >= 640px must be ignored (right-only)
      swipeTouch(dialog, clock, {
        startX: 700,
        endX: 700,
        startY: 120,
        endY: 460,
        durationMs: 360
      });
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();

      // 3. Right swipe fades ONLY sibling backdrop (dialog opacity remains unaffected) & dismisses
      swipeTouch(dialog, clock, {
        startX: 600,
        endX: 800,
        durationMs: 420,
        release: false
      });
      expect(dialog.classList.contains('drawer-is-swiping')).toBe(true);
      expect(dialog.style.transform).toContain('translate3d(200px, 0px, 0px)');
      expect(dialog.style.opacity).toBe('');
      const scrimOpacity = Number.parseFloat(backdrop.style.opacity);
      expect(scrimOpacity).toBeGreaterThan(0);
      expect(scrimOpacity).toBeLessThan(1);

      fireEvent.touchEnd(dialog, { changedTouches: [{ clientX: 800, clientY: 240 }] });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 4. Direct event-detail-backdrop partial drag bounces back & suppresses trailing click within 260ms
      clock.advance(400);
      const { backdrop: backdrop2, dialog: dialog2 } = await openPrimaryEventDetail();
      mockPanelRect(dialog2, 480, 768);

      swipeTouch(backdrop2, clock, {
        startX: 120,
        endX: 160,
        durationMs: 450
      });
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();
      expect(dialog2.classList.contains('drawer-swipe-settled')).toBe(true);
      clock.advance(80);
      fireEvent.click(backdrop2);
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();

      // 5. Direct event-detail-backdrop right-swipe follows finger, fades scrim, and dismisses
      clock.advance(300);
      swipeTouch(backdrop2, clock, {
        startX: 120,
        endX: 320,
        durationMs: 360,
        release: false
      });
      expect(dialog2.classList.contains('drawer-is-swiping')).toBe(true);
      expect(dialog2.style.transform).toContain('translate3d(200px, 0px, 0px)');
      expect(dialog2.style.opacity).toBe('');
      const backdropSwipeOpacity = Number.parseFloat(backdrop2.style.opacity);
      expect(backdropSwipeOpacity).toBeGreaterThan(0);
      expect(backdropSwipeOpacity).toBeLessThan(1);

      fireEvent.touchEnd(backdrop2, { changedTouches: [{ clientX: 320, clientY: 240 }] });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 6. Clean backdropGuard click on event-detail-backdrop still dismisses
      clock.advance(400);
      const { backdrop: backdrop3 } = await openPrimaryEventDetail();
      fireEvent.click(backdrop3);
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());
    });

    it('EventDetailDrawer at 390px: supports drag-handle downward dismiss, blocks scroll-body & nested comments when scrolled, allows top-scrolled downward, right-swipe, and backdrop downward dismiss', async () => {
      setViewport(390, 844);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      const { dialog } = await openPrimaryEventDetail();
      const scrollBody = screen.getByTestId('event-detail-scroll-body');
      const commentsScroll = screen.getByTestId('event-comments-scroll-list');
      const dragHandle = screen.getByTestId('event-drawer-drag-handle');
      mockPanelRect(dialog, 390, 620);

      // 1. Body scrolled (scrollTop = 120): downward swipe inside body must NOT dismiss
      Object.defineProperty(scrollBody, 'scrollTop', { value: 120, configurable: true, writable: true });
      swipeTouch(scrollBody, clock, {
        startX: 195,
        endX: 195,
        startY: 260,
        endY: 520,
        durationMs: 360
      });
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();

      // 2. Body at top (scrollTop = 0) BUT nested comments scrolled (scrollTop = 60): must NOT dismiss
      scrollBody.scrollTop = 0;
      Object.defineProperty(commentsScroll, 'scrollTop', {
        value: 60,
        configurable: true,
        writable: true
      });
      swipeTouch(commentsScroll, clock, {
        startX: 195,
        endX: 195,
        startY: 320,
        endY: 580,
        durationMs: 360
      });
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();

      // 3. Downward swipe from top drag handle dismisses even when body is scrolled
      scrollBody.scrollTop = 140;
      commentsScroll.scrollTop = 0;
      swipeTouch(dragHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 180,
        endY: 420,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 4. Re-open and test top-scrolled body downward dismiss
      clock.advance(400);
      const { dialog: dialog2 } = await openPrimaryEventDetail();
      const scrollBody2 = screen.getByTestId('event-detail-scroll-body');
      mockPanelRect(dialog2, 390, 620);
      Object.defineProperty(scrollBody2, 'scrollTop', { value: 0, configurable: true, writable: true });
      swipeTouch(scrollBody2, clock, {
        startX: 195,
        endX: 195,
        startY: 240,
        endY: 490,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 5. Re-open and test horizontal right-swipe dismiss on <640px mobile sheet
      clock.advance(400);
      const { dialog: dialog3 } = await openPrimaryEventDetail();
      mockPanelRect(dialog3, 390, 620);
      swipeTouch(dialog3, clock, {
        startX: 80,
        endX: 240,
        startY: 300,
        endY: 305,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 6. Re-open and test downward swipe directly on event-detail-backdrop even when body is scrolled
      clock.advance(400);
      const { backdrop: backdrop4, dialog: dialog4 } = await openPrimaryEventDetail();
      const scrollBody4 = screen.getByTestId('event-detail-scroll-body');
      mockPanelRect(dialog4, 390, 620);
      Object.defineProperty(scrollBody4, 'scrollTop', { value: 120, configurable: true, writable: true });
      swipeTouch(backdrop4, clock, {
        startX: 195,
        endX: 195,
        startY: 80,
        endY: 320,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());
    });

    it('SmartRescheduleDrawer: right swipe & backdrop swipe/click guard at 1024px, plus drag-handle, right-swipe & backdrop downward dismiss at 390px', async () => {
      setViewport(1024, 768);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      // Open SmartRescheduleDrawer at 1024px
      fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
      const smartWrapper = await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });
      const smartBackdrop = screen.getByTestId('smart-drawer-backdrop');
      const smartDialog = within(smartWrapper).getByRole('dialog');
      mockPanelRect(smartDialog, 480, 768);

      // F03 contract: sibling backdrop directly carries touch-none and no pointer-events-none
      expect(smartBackdrop.className).toContain('touch-none');
      expect(smartBackdrop.className).not.toContain('pointer-events-none');

      // Downward swipe at 1024px ignored
      swipeTouch(smartDialog, clock, {
        startX: 700,
        endX: 700,
        startY: 120,
        endY: 420,
        durationMs: 360
      });
      expect(screen.getByTestId('smart-reschedule-drawer')).toBeInTheDocument();

      // Right swipe fades sibling backdrop and dismisses
      swipeTouch(smartDialog, clock, {
        startX: 620,
        endX: 820,
        durationMs: 360,
        release: false
      });
      expect(Number.parseFloat(smartBackdrop.style.opacity)).toBeLessThan(1);
      fireEvent.touchEnd(smartDialog, { changedTouches: [{ clientX: 820, clientY: 240 }] });
      await waitFor(() => expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull());

      // Direct smart-drawer-backdrop partial drag bounce-back + 260ms click suppression + right-swipe dismiss
      clock.advance(400);
      fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
      const smartWrapper2 = await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });
      const smartBackdrop2 = screen.getByTestId('smart-drawer-backdrop');
      const smartDialog2 = within(smartWrapper2).getByRole('dialog');
      mockPanelRect(smartDialog2, 480, 768);

      swipeTouch(smartBackdrop2, clock, {
        startX: 120,
        endX: 160,
        durationMs: 450
      });
      expect(screen.getByTestId('smart-reschedule-drawer')).toBeInTheDocument();
      expect(smartDialog2.classList.contains('drawer-swipe-settled')).toBe(true);
      clock.advance(80);
      fireEvent.click(smartBackdrop2);
      expect(screen.getByTestId('smart-reschedule-drawer')).toBeInTheDocument();

      clock.advance(300);
      swipeTouch(smartBackdrop2, clock, {
        startX: 120,
        endX: 320,
        durationMs: 360,
        release: false
      });
      expect(smartDialog2.classList.contains('drawer-is-swiping')).toBe(true);
      expect(smartDialog2.style.transform).toContain('translate3d(200px, 0px, 0px)');
      expect(smartDialog2.style.opacity).toBe('');
      const smartBackdropMid = Number.parseFloat(smartBackdrop2.style.opacity);
      expect(smartBackdropMid).toBeGreaterThan(0);
      expect(smartBackdropMid).toBeLessThan(1);

      fireEvent.touchEnd(smartBackdrop2, { changedTouches: [{ clientX: 320, clientY: 240 }] });
      await waitFor(() => expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull());

      // Clean backdropGuard click on smart-drawer-backdrop still dismisses
      clock.advance(400);
      fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
      await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('smart-drawer-backdrop'));
      await waitFor(() => expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull());

      // Switch to mobile 390x844 and re-open SmartRescheduleDrawer via sidebar
      setViewport(390, 844);
      clock.advance(400);
      fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
      const mobileWrapper = await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });
      const mobileDialog = within(mobileWrapper).getByRole('dialog');
      const mobileScroll = screen.getByTestId('smart-reschedule-scroll-body');
      const mobileHandle = screen.getByTestId('smart-drawer-drag-handle');
      mockPanelRect(mobileDialog, 390, 620);

      // Scrolled body downward drag must NOT dismiss
      Object.defineProperty(mobileScroll, 'scrollTop', { value: 90, configurable: true, writable: true });
      swipeTouch(mobileScroll, clock, {
        startX: 195,
        endX: 195,
        startY: 320,
        endY: 560,
        durationMs: 360
      });
      expect(screen.getByTestId('smart-reschedule-drawer')).toBeInTheDocument();

      // Drag handle downward drag dismisses cleanly
      swipeTouch(mobileHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 160,
        endY: 420,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull());

      // 390px horizontal right-swipe dismiss on dialog (dual-axis right-or-down)
      clock.advance(400);
      fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
      const mobileWrapper2 = await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });
      const mobileBackdrop2 = screen.getByTestId('smart-drawer-backdrop');
      const mobileDialog2 = within(mobileWrapper2).getByRole('dialog');
      mockPanelRect(mobileDialog2, 390, 620);

      swipeTouch(mobileDialog2, clock, {
        startX: 80,
        endX: 240,
        startY: 300,
        endY: 305,
        durationMs: 360,
        release: false
      });
      expect(mobileDialog2.classList.contains('drawer-is-swiping')).toBe(true);
      expect(mobileDialog2.style.transform).toContain('translate3d(160px, 0px, 0px)');
      expect(mobileDialog2.style.opacity).toBe('');
      const mobileScrimMid = Number.parseFloat(mobileBackdrop2.style.opacity);
      expect(mobileScrimMid).toBeGreaterThan(0);
      expect(mobileScrimMid).toBeLessThan(1);

      fireEvent.touchEnd(mobileDialog2, { changedTouches: [{ clientX: 240, clientY: 305 }] });
      await waitFor(() => expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull());

      // 390px downward swipe directly on smart-drawer-backdrop dismisses even when body is scrolled
      clock.advance(400);
      fireEvent.click(screen.getByTestId('open-smart-scheduler-btn'));
      const mobileWrapper3 = await screen.findByTestId('smart-reschedule-drawer', {}, { timeout: 5000 });
      const mobileBackdrop3 = screen.getByTestId('smart-drawer-backdrop');
      const mobileDialog3 = within(mobileWrapper3).getByRole('dialog');
      const mobileScroll3 = screen.getByTestId('smart-reschedule-scroll-body');
      mockPanelRect(mobileDialog3, 390, 620);
      Object.defineProperty(mobileScroll3, 'scrollTop', { value: 90, configurable: true, writable: true });

      swipeTouch(mobileBackdrop3, clock, {
        startX: 195,
        endX: 195,
        startY: 80,
        endY: 320,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('smart-reschedule-drawer')).toBeNull());
    });

    it('EventDetailDrawer in event-create mode: opens via genuine app UI triggers and dismisses via right-swipe (1024px) & drag-handle / backdrop swipe (390px)', async () => {
      setViewport(1024, 768);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      // 1. Desktop (1024px): open blank create form via QuickCaptureBar full-form button
      fireEvent.click(screen.getByTestId('quick-capture-full-form-btn'));
      const createWrapper = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
      expect(createWrapper).toHaveAttribute('data-drawer-mode', 'create');
      expect(within(createWrapper).getByRole('heading', { name: '新增行程' })).toBeInTheDocument();
      const createBackdrop = screen.getByTestId('event-detail-backdrop');
      const createDialog = within(createWrapper).getByRole('dialog');
      mockPanelRect(createDialog, 480, 768);

      // Editable title input inside create form must ignore horizontal swipe
      swipeTouch(screen.getByTestId('event-detail-title-input'), clock, {
        startX: 600,
        endX: 840,
        durationMs: 300
      });
      expect(screen.getByTestId('event-detail-drawer')).toBeInTheDocument();

      // Right swipe on create-mode dialog fades sibling backdrop and calls closeModal()
      swipeTouch(createDialog, clock, {
        startX: 600,
        endX: 800,
        durationMs: 360,
        release: false
      });
      expect(createDialog.classList.contains('drawer-is-swiping')).toBe(true);
      expect(createDialog.style.transform).toContain('translate3d(200px, 0px, 0px)');
      expect(createDialog.style.opacity).toBe('');
      const createScrimMid = Number.parseFloat(createBackdrop.style.opacity);
      expect(createScrimMid).toBeGreaterThan(0);
      expect(createScrimMid).toBeLessThan(1);
      fireEvent.touchEnd(createDialog, { changedTouches: [{ clientX: 800, clientY: 240 }] });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 2. Mobile (390px): open blank create form via MobileBottomNav + FAB & dismiss via drag handle
      setViewport(390, 844);
      clock.advance(400);
      fireEvent.click(screen.getByTestId('mobile-quick-add-fab'));
      const mobileCreateWrapper = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
      expect(mobileCreateWrapper).toHaveAttribute('data-drawer-mode', 'create');
      const mobileCreateDialog = within(mobileCreateWrapper).getByRole('dialog');
      const mobileCreateHandle = screen.getByTestId('event-drawer-drag-handle');
      mockPanelRect(mobileCreateDialog, 390, 620);

      swipeTouch(mobileCreateHandle, clock, {
        startX: 195,
        endX: 195,
        startY: 160,
        endY: 420,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());

      // 3. Mobile (390px): re-open create form via + FAB & dismiss directly on event-detail-backdrop
      clock.advance(400);
      fireEvent.click(screen.getByTestId('mobile-quick-add-fab'));
      const mobileCreateWrapper2 = await screen.findByTestId('event-detail-drawer', {}, { timeout: 5000 });
      expect(mobileCreateWrapper2).toHaveAttribute('data-drawer-mode', 'create');
      const mobileCreateBackdrop2 = screen.getByTestId('event-detail-backdrop');
      const mobileCreateDialog2 = within(mobileCreateWrapper2).getByRole('dialog');
      mockPanelRect(mobileCreateDialog2, 390, 620);

      swipeTouch(mobileCreateBackdrop2, clock, {
        startX: 195,
        endX: 195,
        startY: 80,
        endY: 320,
        durationMs: 360
      });
      await waitFor(() => expect(screen.queryByTestId('event-detail-drawer')).toBeNull());
    });
  });

  describe('Main workspace safe-zone useEdgeSwipeOpen & conflict guards', () => {
    it('opens sidebar/inbox from 22..68px safe zones with GPU edge cue, ignores 0..22px OS back zones, and blocks cross-overlay triggers', async () => {
      setViewport(390, 844);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      const workspace = screen.getByTestId('main-workspace-container');
      const cue = screen.getByTestId('edge-swipe-cue');
      const sidebar = screen.getByTestId('app-sidebar');
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail');

      // 1. OS back zone (startX = 8 and startX = 382) MUST be ignored
      swipeTouch(workspace, clock, { startX: 8, endX: 140, durationMs: 280 });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail');

      swipeTouch(workspace, clock, { startX: 382, endX: 250, durationMs: 280 });
      expect(screen.queryByTestId('task-inbox-drawer')).toBeNull();

      // 2. Left safe zone (startX = 36 -> 120): mid-drag reveals GPU cue, release opens AppSidebar
      swipeTouch(workspace, clock, {
        startX: 36,
        endX: 120,
        durationMs: 280,
        release: false
      });
      expect(cue).toHaveAttribute('data-edge-active', 'true');
      expect(cue).toHaveAttribute('data-edge-side', 'left');
      expect(Number.parseFloat(cue.style.opacity)).toBeGreaterThan(0);

      fireEvent.touchEnd(workspace, { changedTouches: [{ clientX: 120, clientY: 240 }] });
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded'));
      expect(cue.style.opacity).toBe('0');

      // 3. Cross-overlay guard: while mobile sidebar overlay is open, right-edge swipe MUST NOT open inbox
      clock.advance(400);
      swipeTouch(workspace, clock, { startX: 354, endX: 250, durationMs: 280 });
      expect(screen.queryByTestId('task-inbox-drawer')).toBeNull();

      // Close sidebar, then right safe zone (startX = 354 -> 260) opens TaskInboxDrawer
      fireEvent.click(screen.getByTestId('close-mobile-sidebar-btn'));
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail'));

      clock.advance(400);
      swipeTouch(workspace, clock, {
        startX: 354,
        endX: 260,
        durationMs: 280,
        release: false
      });
      expect(cue).toHaveAttribute('data-edge-active', 'true');
      expect(cue).toHaveAttribute('data-edge-side', 'right');
      fireEvent.touchEnd(workspace, { changedTouches: [{ clientX: 260, clientY: 240 }] });
      await waitFor(() => expect(screen.getByTestId('task-inbox-drawer')).toBeInTheDocument());
    });

    it('yields to SwipeableEventCard swipe-to-delete, WeekGridView horizontal scroll, active modals, and portaled RecurringDeleteModal', async () => {
      setViewport(390, 844);
      const anchorNow = new Date();
      const todayKey = toLocalDateKey(anchorNow);
      await seedDrawerSwipeFixture(anchorNow);
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      // 1. SwipeableEventCard right-edge left-swipe MUST reveal delete pill and NOT open TaskInboxDrawer
      const swipeCard = screen.getByTestId(`swipe-card-timeline-${GESTURE_EVT_PRIMARY}-${todayKey}`);
      swipeTouch(swipeCard, clock, {
        startX: 354,
        endX: 280,
        durationMs: 280
      });
      expect(swipeCard).toHaveAttribute('data-swipe-state', 'revealed');
      expect(screen.queryByTestId('task-inbox-drawer')).toBeNull();

      // 2. While SwipeableEventCard is revealed, left-edge right-swipe on that card yields (does NOT open sidebar)
      clock.advance(400);
      swipeTouch(swipeCard, clock, {
        startX: 36,
        endX: 130,
        durationMs: 280
      });
      expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-sidebar-mode', 'rail');

      // 3. Portaled RecurringDeleteModal guard (activeModal is STILL null!)
      clock.advance(400);
      const recurringCard = screen.getByTestId(`swipe-card-timeline-${GESTURE_EVT_RECURRING}-${todayKey}`);
      swipeTouch(recurringCard, clock, {
        startX: 360,
        endX: 80,
        durationMs: 280
      });
      const recurringModal = await screen.findByTestId('recurring-delete-modal');
      expect(recurringModal).toBeInTheDocument();

      // Edge swipe on the portaled modal AND on workspace must BOTH be blocked
      swipeTouch(recurringModal, clock, { startX: 36, endX: 140, durationMs: 280 });
      expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-sidebar-mode', 'rail');
      const workspace = screen.getByTestId('main-workspace-container');
      swipeTouch(workspace, clock, { startX: 354, endX: 240, durationMs: 280 });
      expect(screen.queryByTestId('task-inbox-drawer')).toBeNull();

      // Close RecurringDeleteModal
      fireEvent.click(within(recurringModal).getByRole('button', { name: '取消' }));
      await waitFor(() => expect(screen.queryByTestId('recurring-delete-modal')).toBeNull());

      // 4. WeekGridView horizontal scroll yield
      fireEvent.click(screen.getByTestId('mobile-view-tab-week'));
      const weekView = await screen.findByTestId('week-grid-view');
      const weekScroller = weekView.querySelector('.overflow-x-auto') as HTMLElement;
      expect(weekScroller).not.toBeNull();
      Object.defineProperty(weekScroller, 'scrollWidth', { value: 740, configurable: true });
      Object.defineProperty(weekScroller, 'clientWidth', { value: 360, configurable: true });
      Object.defineProperty(weekScroller, 'scrollLeft', { value: 0, configurable: true, writable: true });

      clock.advance(400);
      swipeTouch(weekScroller, clock, { startX: 354, endX: 250, durationMs: 280 });
      expect(screen.queryByTestId('task-inbox-drawer')).toBeNull();

      weekScroller.scrollLeft = 180;
      clock.advance(400);
      swipeTouch(weekScroller, clock, { startX: 36, endX: 130, durationMs: 280 });
      expect(screen.getByTestId('app-sidebar')).toHaveAttribute('data-sidebar-mode', 'rail');

      // 5. Standard activeModal guard (AppearanceSettingsModal)
      fireEvent.click(screen.getByTestId('open-appearance-modal-btn'));
      await screen.findByTestId('appearance-settings-modal', {}, { timeout: 5000 });
      clock.advance(400);
      swipeTouch(workspace, clock, { startX: 354, endX: 240, durationMs: 280 });
      expect(screen.queryByTestId('task-inbox-drawer')).toBeNull();
    });
  });

  describe('Accessibility: prefers-reduced-motion: reduce', () => {
    it('preserves full swipe-to-dismiss and edge-swipe-open functionality immediately while hiding edge cue', async () => {
      setViewport(390, 844);
      setReducedMotion(true);
      await seedDrawerSwipeFixture();
      const clock = new DeterministicClock();

      render(<App />);
      await waitFor(() =>
        expect(screen.getByTestId(`timeline-event-${GESTURE_EVT_PRIMARY}`)).toBeInTheDocument()
      );

      const workspace = screen.getByTestId('main-workspace-container');
      const cue = screen.getByTestId('edge-swipe-cue');
      const sidebar = screen.getByTestId('app-sidebar');

      // Edge-swipe open works under reduced motion without showing cue animation
      swipeTouch(workspace, clock, {
        startX: 36,
        endX: 120,
        durationMs: 260,
        release: false
      });
      expect(cue).not.toHaveAttribute('data-edge-active', 'true');
      fireEvent.touchEnd(workspace, { changedTouches: [{ clientX: 120, clientY: 240 }] });
      await waitFor(() => expect(sidebar).toHaveAttribute('data-sidebar-mode', 'expanded'));

      // Drawer swipe-to-dismiss works immediately (0ms)
      mockPanelRect(sidebar, 280, 844);
      clock.advance(400);
      swipeTouch(sidebar, clock, {
        startX: 240,
        endX: 90,
        durationMs: 300
      });
      expect(sidebar).toHaveAttribute('data-sidebar-mode', 'rail');
    });
  });
});
