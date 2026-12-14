import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { triggerLightHaptic } from '../services/notificationBridge';
import { isTestRuntime, prefersReducedMotion } from './uiMomentsMotion';

// Gesture recognition & physics thresholds (Scheme C — Native Drawer Swipe System)
export const DRAWER_SWIPE_LOCK_PX = 10;
export const DRAWER_SWIPE_AXIS_RATIO = 1.25;
export const DRAWER_DISMISS_RATIO = 0.30;
export const DRAWER_DISMISS_MIN_PX = 72;
export const DRAWER_FLICK_VELOCITY_PX_MS = 0.45;
export const DRAWER_FLICK_MIN_PX = 24;
export const DRAWER_EXIT_DURATION_MS = 200;
export const DRAWER_BOUNCE_DURATION_MS = 260;
export const DRAWER_CLICK_SUPPRESS_MS = 260;

// Top in-app reminder banner swipe-up-to-dismiss constants
export const BANNER_SWIPE_LOCK_PX = 10;
export const BANNER_SWIPE_AXIS_RATIO = 1.25;
export const BANNER_DISMISS_RATIO = 0.30;
export const BANNER_DISMISS_MIN_PX = 40;
export const BANNER_FLICK_VELOCITY_PX_MS = 0.40;
export const BANNER_FLICK_MIN_PX = 18;

// Main workspace edge-swipe safe-zone constants (avoids 0..22px OS back gestures)
export const EDGE_OS_GUARD_PX = 22;
export const EDGE_OPEN_ZONE_MAX_PX = 68;
export const EDGE_OPEN_THRESHOLD_PX = 56;
export const EDGE_CUE_REVEAL_PX = 14;
export const MOBILE_SHEET_BREAKPOINT_PX = 640;

const MIN_FLICK_ELAPSED_MS = 4;
const VELOCITY_SAMPLE_WINDOW_MS = 60;
const IDLE_PAUSE_RESET_MS = 100;
const DEFAULT_FALLBACK_WIDTH_PX = 320;
const DEFAULT_FALLBACK_HEIGHT_PX = 520;
const DEFAULT_FALLBACK_BANNER_HEIGHT_PX = 112;
const DOCKED_DRAG_DAMPING = 0.4;
const DOCKED_DRAG_MAX_PX = 56;

const SWIPE_CLASSES = [
  'drawer-is-swiping',
  'drawer-is-exiting',
  'drawer-is-bouncing',
  'drawer-backdrop-swiping',
  'drawer-swipe-settled'
] as const;

export type DrawerSwipeDirection = 'left' | 'right' | 'down' | 'right-or-down';
export type SwipeMotionDirection = 'left' | 'right' | 'down';
export type SwipeGestureState = 'idle' | 'swiping' | 'bouncing' | 'exiting';
export type DockedCollapseMode = 'rail' | 'docked-wing' | 'unmount';

export interface DrawerTouchHandlers {
  onTouchStart: React.TouchEventHandler<HTMLElement>;
  onTouchMove: React.TouchEventHandler<HTMLElement>;
  onTouchEnd: React.TouchEventHandler<HTMLElement>;
  onTouchCancel: React.TouchEventHandler<HTMLElement>;
  onClickCapture: React.MouseEventHandler<HTMLElement>;
}

export interface EdgeTouchHandlers {
  onTouchStart: React.TouchEventHandler<HTMLElement>;
  onTouchMove: React.TouchEventHandler<HTMLElement>;
  onTouchEnd: React.TouchEventHandler<HTMLElement>;
  onTouchCancel: React.TouchEventHandler<HTMLElement>;
  onClickCapture: React.MouseEventHandler<HTMLElement>;
}

export interface UseDrawerSwipeDismissOptions {
  isOpen: boolean;
  direction: DrawerSwipeDirection;
  enabled?: boolean;
  isDockedDesktop?: boolean | (() => boolean);
  dockedCollapseMode?: DockedCollapseMode;
  panelRef: React.RefObject<HTMLElement | null>;
  backdropRef?: React.RefObject<HTMLElement | null>;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  onDismiss: () => void;
}

export interface UseDrawerSwipeDismissResult {
  panelHandlers: DrawerTouchHandlers;
  backdropHandlers: DrawerTouchHandlers;
  isDismissing: boolean;
}

export interface UseEdgeSwipeOpenOptions {
  enabled: boolean;
  canOpenLeft: boolean;
  canOpenRight: boolean;
  onOpenLeft: () => void;
  onOpenRight: () => void;
  cueRef?: React.RefObject<HTMLElement | null>;
}

interface VelocitySample {
  offset: number;
  time: number;
}

interface ActiveDrawerGesture {
  active: boolean;
  origin: 'panel' | 'backdrop' | null;
  lockedAxis: 'none' | 'x' | 'y' | 'ignored';
  startX: number;
  startY: number;
  startTarget: EventTarget | null;
  startedOnHandle: boolean;
  initialScrollAtTop: boolean;
  isMobileSheet: boolean;
  isDocked: boolean;
  containerWidth: number;
  containerHeight: number;
  offset: number;
  samples: VelocitySample[];
}

interface ActiveEdgeGesture {
  active: boolean;
  edge: 'left' | 'right' | null;
  locked: 'none' | 'x' | 'ignored';
  startX: number;
  startY: number;
  offset: number;
  samples: VelocitySample[];
}

function toElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== 'undefined' && target instanceof Element) {
    return target;
  }
  const maybeText = target as { nodeType?: number; parentElement?: Element | null };
  if (maybeText.nodeType === 3 && maybeText.parentElement) {
    return maybeText.parentElement;
  }
  return null;
}

function isEditableOrIgnoredTarget(target: EventTarget | null): boolean {
  const el = toElement(target);
  if (!el) return false;
  if (
    el.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [data-swipe-ignore="true"]'
    ) !== null
  ) {
    return true;
  }
  if (typeof HTMLElement !== 'undefined' && el instanceof HTMLElement && el.isContentEditable) {
    return true;
  }
  return false;
}

/**
 * Pure conflict filter:
 * - Always protects editable controls (input/textarea/select/contenteditable) and explicit [data-swipe-ignore="true"].
 * - For horizontal gestures, walks ancestors up to boundaryEl and yields when a horizontally
 *   scrollable container still has scroll room in the gesture's natural scroll direction.
 * - Handles Vitest css:false environments by inspecting both computed overflowX and Tailwind classes.
 */
export function shouldIgnoreSwipeTarget(
  target: EventTarget | null,
  boundaryEl: HTMLElement | null,
  swipeDirection?: SwipeMotionDirection
): boolean {
  if (isEditableOrIgnoredTarget(target)) {
    return true;
  }
  if (swipeDirection === 'down') {
    return false;
  }

  let cur = toElement(target);
  while (
    cur &&
    cur !== boundaryEl &&
    cur !== document.body &&
    cur !== document.documentElement
  ) {
    if (cur.scrollWidth > cur.clientWidth + 2) {
      const overflowX =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(cur).overflowX || ''
          : '';
      const isHorizScrollable =
        overflowX === 'auto' ||
        overflowX === 'scroll' ||
        overflowX === 'overlay' ||
        cur.classList.contains('overflow-x-auto') ||
        cur.classList.contains('overflow-x-scroll') ||
        (overflowX === '' &&
          !cur.classList.contains('overflow-hidden') &&
          !cur.classList.contains('overflow-x-hidden'));

      if (isHorizScrollable) {
        const canScrollRight = cur.scrollLeft + cur.clientWidth < cur.scrollWidth - 2;
        const canScrollLeft = cur.scrollLeft > 1;
        if (swipeDirection === 'left') {
          if (canScrollRight) return true;
        } else if (swipeDirection === 'right') {
          if (canScrollLeft) return true;
        } else if (canScrollRight || canScrollLeft) {
          return true;
        }
      }
    }
    cur = cur.parentElement;
  }

  return false;
}

/**
 * Pure threshold evaluator:
 * Dismisses if offset >= max(72px, 30% of drawer size) OR velocity >= 0.45 px/ms with offset >= 24px.
 */
export function shouldDismissDrawer(
  offsetPx: number,
  containerSizePx: number,
  velocityPxPerMs: number
): boolean {
  if (!Number.isFinite(offsetPx) || offsetPx <= 0) {
    return false;
  }
  const safeSize =
    Number.isFinite(containerSizePx) && containerSizePx > 0
      ? containerSizePx
      : DEFAULT_FALLBACK_WIDTH_PX;
  const distanceThreshold = Math.max(DRAWER_DISMISS_MIN_PX, safeSize * DRAWER_DISMISS_RATIO);
  if (offsetPx >= distanceThreshold) {
    return true;
  }
  return (
    Number.isFinite(velocityPxPerMs) &&
    velocityPxPerMs >= DRAWER_FLICK_VELOCITY_PX_MS &&
    offsetPx >= DRAWER_FLICK_MIN_PX
  );
}

/**
 * Pure threshold evaluator for top In-App Reminder Banner swipe-up-to-dismiss:
 * Dismisses if upward offset >= max(40px, 30% of banner height) OR velocity >= 0.40 px/ms with offset >= 18px.
 */
export function shouldDismissBanner(
  offsetPx: number,
  bannerHeightPx: number,
  velocityPxPerMs: number
): boolean {
  if (!Number.isFinite(offsetPx) || offsetPx <= 0) {
    return false;
  }
  const safeHeight =
    Number.isFinite(bannerHeightPx) && bannerHeightPx > 0
      ? bannerHeightPx
      : DEFAULT_FALLBACK_BANNER_HEIGHT_PX;
  const distanceThreshold = Math.max(BANNER_DISMISS_MIN_PX, safeHeight * BANNER_DISMISS_RATIO);
  if (offsetPx >= distanceThreshold) {
    return true;
  }
  return (
    Number.isFinite(velocityPxPerMs) &&
    velocityPxPerMs >= BANNER_FLICK_VELOCITY_PX_MS &&
    offsetPx >= BANNER_FLICK_MIN_PX
  );
}

function hasVerticalScrollOffset(
  target: EventTarget | null,
  boundaryEl: HTMLElement | null,
  scrollContainerEl: HTMLElement | null
): boolean {
  if (scrollContainerEl && scrollContainerEl.scrollTop > 1) {
    return true;
  }
  let cur = toElement(target);
  while (
    cur &&
    cur !== boundaryEl &&
    cur !== document.body &&
    cur !== document.documentElement
  ) {
    if (cur.scrollTop > 1) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function recordSample(samples: VelocitySample[], offset: number, now: number): void {
  samples.push({ offset, time: now });
  const pruneBefore = now - 240;
  while (samples.length > 2 && samples[0].time < pruneBefore) {
    samples.shift();
  }
}

function computeVelocity(samples: VelocitySample[], now: number): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  if (now - last.time > IDLE_PAUSE_RESET_MS) {
    return 0;
  }

  const cutoff = last.time - VELOCITY_SAMPLE_WINDOW_MS;
  let base: VelocitySample | null = null;
  for (let i = 0; i < samples.length - 1; i++) {
    if (samples[i].time >= cutoff && last.time - samples[i].time >= MIN_FLICK_ELAPSED_MS) {
      base = samples[i];
      break;
    }
  }
  if (!base) {
    base = samples[samples.length - 2];
  }

  const elapsed = last.time - base.time;
  if (elapsed < MIN_FLICK_ELAPSED_MS) {
    return 0;
  }
  return (last.offset - base.offset) / elapsed;
}

function stripAllSwipeClasses(el: HTMLElement | null | undefined): void {
  if (!el) return;
  for (const cls of SWIPE_CLASSES) {
    el.classList.remove(cls);
  }
}

function clearInlineSwipeStyles(el: HTMLElement | null | undefined): void {
  if (!el) return;
  el.style.transform = '';
  el.style.opacity = '';
}

function setSwipeState(el: HTMLElement | null | undefined, state: SwipeGestureState): void {
  if (!el) return;
  el.setAttribute('data-swipe-state', state);
}

function measurePanelDimensions(el: HTMLElement | null): { width: number; height: number } {
  const viewportFallbackHeight =
    typeof window !== 'undefined' && window.innerHeight > 0
      ? Math.min(Math.round(window.innerHeight * 0.9), 640)
      : DEFAULT_FALLBACK_HEIGHT_PX;
  if (!el) {
    return { width: DEFAULT_FALLBACK_WIDTH_PX, height: viewportFallbackHeight };
  }
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  const rawWidth = (rect && rect.width > 0 ? rect.width : el.offsetWidth) || DEFAULT_FALLBACK_WIDTH_PX;
  const rawHeight =
    (rect && rect.height > 0 ? rect.height : el.offsetHeight) || viewportFallbackHeight;
  return {
    width: Math.max(200, rawWidth),
    height: Math.max(200, rawHeight)
  };
}

function createIdleDrawerGesture(): ActiveDrawerGesture {
  return {
    active: false,
    origin: null,
    lockedAxis: 'none',
    startX: 0,
    startY: 0,
    startTarget: null,
    startedOnHandle: false,
    initialScrollAtTop: true,
    isMobileSheet: false,
    isDocked: false,
    containerWidth: DEFAULT_FALLBACK_WIDTH_PX,
    containerHeight: DEFAULT_FALLBACK_HEIGHT_PX,
    offset: 0,
    samples: []
  };
}

/**
 * Unified 60/120fps touch-only drawer swipe-to-dismiss hook.
 * - Zero React re-renders during drag (direct GPU translate3d & scrim opacity DOM mutations).
 * - Zero preventDefault() in React passive onTouchMove (uses CSS touch-action & overscroll-behavior).
 * - Prevents parent-child opacity bleed & touch bubbling double-fire via explicit origin + containment guard.
 * - Keeps .drawer-swipe-settled after bounce-back so entrance keyframes never replay until !isOpen.
 */
export function useDrawerSwipeDismiss(
  options: UseDrawerSwipeDismissOptions
): UseDrawerSwipeDismissResult {
  const {
    isOpen,
    direction,
    enabled = true,
    isDockedDesktop = false,
    dockedCollapseMode,
    panelRef,
    backdropRef,
    scrollContainerRef,
    onDismiss
  } = options;

  const [isDismissing, setIsDismissing] = useState(false);

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const isDockedDesktopRef = useRef(isDockedDesktop);
  isDockedDesktopRef.current = isDockedDesktop;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const directionRef = useRef(direction);
  directionRef.current = direction;

  const dockedModeRef = useRef<DockedCollapseMode>(
    dockedCollapseMode || (direction === 'left' ? 'rail' : 'docked-wing')
  );
  dockedModeRef.current = dockedCollapseMode || (direction === 'left' ? 'rail' : 'docked-wing');

  const gestureRef = useRef<ActiveDrawerGesture>(createIdleDrawerGesture());
  const dismissingRef = useRef(false);
  const suppressClickUntilRef = useRef(0);
  const exitTimerRef = useRef<number | null>(null);
  const bounceTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (bounceTimerRef.current !== null) {
      window.clearTimeout(bounceTimerRef.current);
      bounceTimerRef.current = null;
    }
  }, []);

  const getSafeSiblingBackdrop = useCallback((): HTMLElement | null => {
    const backdrop = backdropRef?.current || null;
    const panel = panelRef.current;
    if (!backdrop) return null;
    // Defensive guard: never fade an ancestor wrapper containing the dialog panel
    if (panel && backdrop.contains(panel)) return null;
    return backdrop;
  }, [backdropRef, panelRef]);

  const resolveDocked = useCallback((): boolean => {
    const docked = isDockedDesktopRef.current;
    return typeof docked === 'function' ? docked() : Boolean(docked);
  }, []);

  // Full DOM & timer reset whenever drawer opens/closes or component unmounts
  useEffect(() => {
    suppressClickUntilRef.current = 0;
    if (!isOpen) {
      clearTimers();
      gestureRef.current = createIdleDrawerGesture();
      dismissingRef.current = false;
      setIsDismissing(false);
      const panel = panelRef.current;
      const backdrop = getSafeSiblingBackdrop();
      stripAllSwipeClasses(panel);
      clearInlineSwipeStyles(panel);
      setSwipeState(panel, 'idle');
      stripAllSwipeClasses(backdrop);
      clearInlineSwipeStyles(backdrop);
    }
    return () => {
      clearTimers();
    };
  }, [isOpen, clearTimers, panelRef, getSafeSiblingBackdrop]);

  const applyDragFrame = useCallback(
    (axis: 'x' | 'y', offsetPx: number, g: ActiveDrawerGesture) => {
      const panel = panelRef.current;
      if (!panel) return;
      const backdrop = g.isDocked ? null : getSafeSiblingBackdrop();

      panel.classList.remove('drawer-is-bouncing', 'drawer-is-exiting');
      panel.classList.add('drawer-is-swiping');
      setSwipeState(panel, 'swiping');

      if (backdrop) {
        backdrop.classList.remove('drawer-is-bouncing', 'drawer-is-exiting');
        backdrop.classList.add('drawer-backdrop-swiping');
      }

      const dir = directionRef.current;
      if (axis === 'y') {
        const clampedY = Math.max(0, Math.round(offsetPx));
        const progress = Math.min(1, clampedY / Math.max(1, g.containerHeight));
        panel.style.transform = `translate3d(0px, ${clampedY}px, 0px)`;
        if (backdrop) {
          backdrop.style.opacity = String(Number(Math.max(0, 1 - progress).toFixed(3)));
        }
        return;
      }

      const clampedX = Math.max(0, offsetPx);
      const progress = Math.min(1, clampedX / Math.max(1, g.containerWidth));

      if (g.isDocked) {
        const damped = Math.min(DOCKED_DRAG_MAX_PX, Math.round(clampedX * DOCKED_DRAG_DAMPING));
        const signed = dir === 'left' ? -damped : damped;
        panel.style.transform = `translate3d(${signed}px, 0px, 0px)`;
        if (dockedModeRef.current === 'docked-wing') {
          panel.style.opacity = String(Number(Math.max(0.45, 1 - progress * 0.55).toFixed(3)));
        }
        return;
      }

      const signed = dir === 'left' ? -Math.round(clampedX) : Math.round(clampedX);
      panel.style.transform = `translate3d(${signed}px, 0px, 0px)`;
      if (backdrop) {
        backdrop.style.opacity = String(Number(Math.max(0, 1 - progress).toFixed(3)));
      }
    },
    [panelRef, getSafeSiblingBackdrop]
  );

  const settleBounceBack = useCallback(
    (g: ActiveDrawerGesture) => {
      const panel = panelRef.current;
      const backdrop = g.isDocked ? null : getSafeSiblingBackdrop();
      const instant = prefersReducedMotion() || isTestRuntime();

      if (instant) {
        if (panel) {
          panel.classList.remove('drawer-is-swiping', 'drawer-is-bouncing', 'drawer-is-exiting');
          clearInlineSwipeStyles(panel);
          panel.classList.add('drawer-swipe-settled');
          setSwipeState(panel, 'idle');
        }
        if (backdrop) {
          backdrop.classList.remove(
            'drawer-backdrop-swiping',
            'drawer-is-bouncing',
            'drawer-is-exiting'
          );
          clearInlineSwipeStyles(backdrop);
          backdrop.classList.add('drawer-swipe-settled');
        }
        return;
      }

      if (panel) {
        panel.classList.remove('drawer-is-swiping');
        panel.classList.add('drawer-is-bouncing');
        setSwipeState(panel, 'bouncing');
        panel.style.transform = 'translate3d(0px, 0px, 0px)';
        panel.style.opacity = '';
      }
      if (backdrop) {
        backdrop.classList.remove('drawer-backdrop-swiping');
        backdrop.classList.add('drawer-is-bouncing');
        backdrop.style.opacity = '1';
      }

      if (bounceTimerRef.current !== null) {
        window.clearTimeout(bounceTimerRef.current);
      }
      bounceTimerRef.current = window.setTimeout(() => {
        bounceTimerRef.current = null;
        if (panelRef.current) {
          panelRef.current.classList.remove('drawer-is-bouncing');
          clearInlineSwipeStyles(panelRef.current);
          panelRef.current.classList.add('drawer-swipe-settled');
          setSwipeState(panelRef.current, 'idle');
        }
        const safeBackdrop = getSafeSiblingBackdrop();
        if (safeBackdrop) {
          safeBackdrop.classList.remove('drawer-is-bouncing');
          clearInlineSwipeStyles(safeBackdrop);
          safeBackdrop.classList.add('drawer-swipe-settled');
        }
      }, DRAWER_BOUNCE_DURATION_MS);
    },
    [panelRef, getSafeSiblingBackdrop]
  );

  const finishGesture = useCallback(
    (expectedOrigin: 'panel' | 'backdrop', cancelled: boolean) => {
      const g = gestureRef.current;
      if (!g.active || g.origin !== expectedOrigin) return;

      const axis = g.lockedAxis;
      const offset = g.offset;
      const samples = g.samples;
      const snapshot: ActiveDrawerGesture = { ...g };

      gestureRef.current = createIdleDrawerGesture();

      if (axis !== 'x' && axis !== 'y') {
        return;
      }

      const now = Date.now();
      suppressClickUntilRef.current = now + DRAWER_CLICK_SUPPRESS_MS;

      const containerSize = axis === 'y' ? snapshot.containerHeight : snapshot.containerWidth;
      const velocity = cancelled ? 0 : computeVelocity(samples, now);

      if (!cancelled && shouldDismissDrawer(offset, containerSize, velocity)) {
        dismissingRef.current = true;
        void triggerLightHaptic();

        const panel = panelRef.current;
        const backdrop = snapshot.isDocked ? null : getSafeSiblingBackdrop();
        const reduced = prefersReducedMotion();
        const instant =
          reduced ||
          isTestRuntime() ||
          (snapshot.isDocked && dockedModeRef.current === 'rail');

        if (instant) {
          clearTimers();
          stripAllSwipeClasses(panel);
          clearInlineSwipeStyles(panel);
          setSwipeState(panel, 'idle');
          stripAllSwipeClasses(backdrop);
          clearInlineSwipeStyles(backdrop);
          dismissingRef.current = false;
          setIsDismissing(false);
          onDismissRef.current();
          return;
        }

        setIsDismissing(true);
        const dir = directionRef.current;
        if (panel) {
          panel.classList.remove('drawer-is-swiping', 'drawer-is-bouncing');
          panel.classList.add('drawer-is-exiting');
          setSwipeState(panel, 'exiting');
          if (axis === 'y') {
            panel.style.transform = 'translate3d(0px, 100%, 0px)';
          } else if (dir === 'left') {
            panel.style.transform = 'translate3d(-100%, 0px, 0px)';
          } else {
            panel.style.transform = 'translate3d(100%, 0px, 0px)';
          }
          if (snapshot.isDocked) {
            panel.style.opacity = '0';
          }
        }
        if (backdrop) {
          backdrop.classList.remove('drawer-backdrop-swiping', 'drawer-is-bouncing');
          backdrop.classList.add('drawer-is-exiting');
          backdrop.style.opacity = '0';
        }

        if (exitTimerRef.current !== null) {
          window.clearTimeout(exitTimerRef.current);
        }
        exitTimerRef.current = window.setTimeout(() => {
          exitTimerRef.current = null;
          dismissingRef.current = false;
          setIsDismissing(false);
          onDismissRef.current();
        }, DRAWER_EXIT_DURATION_MS);
        return;
      }

      settleBounceBack(snapshot);
    },
    [panelRef, getSafeSiblingBackdrop, clearTimers, settleBounceBack]
  );

  const startGesture = useCallback(
    (origin: 'panel' | 'backdrop', e: React.TouchEvent<HTMLElement>) => {
      if (!enabledRef.current || dismissingRef.current) return;
      if (origin === 'backdrop' && panelRef.current?.contains(e.target as Node)) {
        return;
      }
      if (e.touches.length !== 1) {
        if (gestureRef.current.active && gestureRef.current.origin) {
          finishGesture(gestureRef.current.origin, true);
        }
        return;
      }

      if (origin === 'panel' && isEditableOrIgnoredTarget(e.target)) {
        return;
      }

      const isMobileSheet =
        typeof window !== 'undefined' && window.innerWidth < MOBILE_SHEET_BREAKPOINT_PX;
      if (directionRef.current === 'down' && !isMobileSheet) {
        return;
      }

      // Cancel any in-flight bounce-back cleanly so a fresh swipe starts from rest
      if (bounceTimerRef.current !== null) {
        window.clearTimeout(bounceTimerRef.current);
        bounceTimerRef.current = null;
        if (panelRef.current) {
          panelRef.current.classList.remove('drawer-is-bouncing');
          clearInlineSwipeStyles(panelRef.current);
          panelRef.current.classList.add('drawer-swipe-settled');
          setSwipeState(panelRef.current, 'idle');
        }
        const safeBackdrop = getSafeSiblingBackdrop();
        if (safeBackdrop) {
          safeBackdrop.classList.remove('drawer-is-bouncing');
          clearInlineSwipeStyles(safeBackdrop);
          safeBackdrop.classList.add('drawer-swipe-settled');
        }
      }

      const touch = e.touches[0];
      const panel = panelRef.current;
      const { width, height } = measurePanelDimensions(panel);
      const targetEl = toElement(e.target);
      const startedOnHandle =
        origin === 'panel' && Boolean(targetEl?.closest('[data-drawer-drag-handle="true"]'));
      const initialScrollAtTop =
        origin === 'backdrop' ||
        !hasVerticalScrollOffset(e.target, panel, scrollContainerRef?.current || null);
      const isDocked = resolveDocked();
      const now = Date.now();

      gestureRef.current = {
        active: true,
        origin,
        lockedAxis: 'none',
        startX: touch.clientX,
        startY: touch.clientY,
        startTarget: e.target,
        startedOnHandle,
        initialScrollAtTop,
        isMobileSheet,
        isDocked,
        containerWidth: width,
        containerHeight: height,
        offset: 0,
        samples: [{ offset: 0, time: now }]
      };
    },
    [panelRef, scrollContainerRef, getSafeSiblingBackdrop, resolveDocked, finishGesture]
  );

  const moveGesture = useCallback(
    (origin: 'panel' | 'backdrop', e: React.TouchEvent<HTMLElement>) => {
      const g = gestureRef.current;
      if (!g.active || g.origin !== origin) return;

      if (e.touches.length !== 1) {
        finishGesture(origin, true);
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      const dir = directionRef.current;

      if (g.lockedAxis === 'ignored') {
        return;
      }

      if (g.lockedAxis === 'none') {
        if (Math.max(absX, absY) < DRAWER_SWIPE_LOCK_PX) {
          return;
        }

        const allowHorizontal = dir === 'left' || dir === 'right' || dir === 'right-or-down';
        const allowDown = (dir === 'right-or-down' || dir === 'down') && g.isMobileSheet;
        const horizExpectedSign = dir === 'left' ? dx < 0 : dx > 0;
        const horizDir: SwipeMotionDirection = dir === 'left' ? 'left' : 'right';

        if (absX >= DRAWER_SWIPE_LOCK_PX && absX >= absY * DRAWER_SWIPE_AXIS_RATIO) {
          if (
            allowHorizontal &&
            horizExpectedSign &&
            (origin === 'backdrop' || !shouldIgnoreSwipeTarget(g.startTarget, panelRef.current, horizDir))
          ) {
            g.lockedAxis = 'x';
          } else {
            g.lockedAxis = 'ignored';
            return;
          }
        } else if (absY >= DRAWER_SWIPE_LOCK_PX && absY >= absX * DRAWER_SWIPE_AXIS_RATIO) {
          if (
            allowDown &&
            dy > 0 &&
            (origin === 'backdrop' ||
              g.startedOnHandle ||
              (g.initialScrollAtTop &&
                !hasVerticalScrollOffset(
                  g.startTarget,
                  panelRef.current,
                  scrollContainerRef?.current || null
                )))
          ) {
            g.lockedAxis = 'y';
          } else {
            g.lockedAxis = 'ignored';
            return;
          }
        } else {
          return;
        }
      }

      const nextOffset =
        g.lockedAxis === 'y'
          ? Math.max(0, dy)
          : dir === 'left'
            ? Math.max(0, -dx)
            : Math.max(0, dx);

      g.offset = nextOffset;
      recordSample(g.samples, nextOffset, Date.now());
      applyDragFrame(g.lockedAxis, nextOffset, g);
    },
    [panelRef, scrollContainerRef, finishGesture, applyDragFrame]
  );

  const handleClickCapture: React.MouseEventHandler<HTMLElement> = useCallback((e) => {
    if (dismissingRef.current || Date.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const panelHandlers = useMemo<DrawerTouchHandlers>(
    () => ({
      onTouchStart: (e) => startGesture('panel', e),
      onTouchMove: (e) => moveGesture('panel', e),
      onTouchEnd: () => finishGesture('panel', false),
      onTouchCancel: () => finishGesture('panel', true),
      onClickCapture: handleClickCapture
    }),
    [startGesture, moveGesture, finishGesture, handleClickCapture]
  );

  const backdropHandlers = useMemo<DrawerTouchHandlers>(
    () => ({
      onTouchStart: (e) => startGesture('backdrop', e),
      onTouchMove: (e) => moveGesture('backdrop', e),
      onTouchEnd: () => finishGesture('backdrop', false),
      onTouchCancel: () => finishGesture('backdrop', true),
      onClickCapture: handleClickCapture
    }),
    [startGesture, moveGesture, finishGesture, handleClickCapture]
  );

  return { panelHandlers, backdropHandlers, isDismissing };
}

function createIdleEdgeGesture(): ActiveEdgeGesture {
  return {
    active: false,
    edge: null,
    locked: 'none',
    startX: 0,
    startY: 0,
    offset: 0,
    samples: []
  };
}

/**
 * Main-screen safe-zone edge-swipe open hook (Scheme C).
 * - Strictly excludes 0..22px OS back-gesture bands on both sides.
 * - Yields to portaled dialogs (RecurringDeleteModal), modal dialogs, preloader overlay,
 *   opposite open overlays, SwipeableEventCard swipe-to-delete, form inputs, and WeekGridView scroll.
 * - Renders GPU-only edge cue via cueRef with zero React re-renders during drag.
 */
export function useEdgeSwipeOpen(options: UseEdgeSwipeOpenOptions): EdgeTouchHandlers {
  const { enabled, canOpenLeft, canOpenRight, onOpenLeft, onOpenRight, cueRef } = options;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const canOpenLeftRef = useRef(canOpenLeft);
  canOpenLeftRef.current = canOpenLeft;

  const canOpenRightRef = useRef(canOpenRight);
  canOpenRightRef.current = canOpenRight;

  const onOpenLeftRef = useRef(onOpenLeft);
  onOpenLeftRef.current = onOpenLeft;

  const onOpenRightRef = useRef(onOpenRight);
  onOpenRightRef.current = onOpenRight;

  const edgeGestureRef = useRef<ActiveEdgeGesture>(createIdleEdgeGesture());
  const suppressClickUntilRef = useRef(0);

  const resetCue = useCallback(() => {
    const cue = cueRef?.current;
    if (!cue) return;
    cue.removeAttribute('data-edge-active');
    cue.removeAttribute('data-edge-ready');
    cue.removeAttribute('data-edge-side');
    cue.style.opacity = '0';
    cue.style.transform = 'translate3d(0px, 0px, 0px) scaleY(0.72)';
  }, [cueRef]);

  useEffect(() => {
    if (!enabled) {
      edgeGestureRef.current = createIdleEdgeGesture();
      resetCue();
    }
  }, [enabled, resetCue]);

  const onTouchStart: React.TouchEventHandler<HTMLElement> = useCallback(
    (e) => {
      if (!enabledRef.current || e.touches.length !== 1) return;

      const target = e.target;
      // Block React 18 synthetic event bubbling from portaled dialogs (e.g. RecurringDeleteModal)
      if (!target || !(target instanceof Node) || !e.currentTarget.contains(target)) {
        return;
      }

      if (typeof document !== 'undefined') {
        if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) {
          return;
        }
        if (document.querySelector('[data-testid="app-preloader-overlay"]') !== null) {
          return;
        }
      }

      const vw =
        typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 390;
      const touch = e.touches[0];
      const startX = touch.clientX;
      const startY = touch.clientY;

      // Never intercept iOS/Android OS edge-back gesture zones (0..22px and vw-22..vw)
      if (startX < EDGE_OS_GUARD_PX || startX > vw - EDGE_OS_GUARD_PX) {
        return;
      }

      let edge: 'left' | 'right' | null = null;
      if (startX >= EDGE_OS_GUARD_PX && startX <= EDGE_OPEN_ZONE_MAX_PX) {
        const rightOverlayOpen = !canOpenRightRef.current && vw < 1536;
        if (canOpenLeftRef.current && !rightOverlayOpen) {
          edge = 'left';
        }
      } else if (startX >= vw - EDGE_OPEN_ZONE_MAX_PX && startX <= vw - EDGE_OS_GUARD_PX) {
        const leftOverlayOpen = !canOpenLeftRef.current && vw < 1024;
        if (canOpenRightRef.current && !leftOverlayOpen) {
          edge = 'right';
        }
      }

      if (!edge) return;

      // Conflict guard: yield to SwipeableEventCard
      const targetEl = toElement(target);
      const swipeCard = targetEl?.closest?.('[data-swipe-card-id]');
      if (edge === 'right' && swipeCard) {
        return;
      }
      if (edge === 'left' && swipeCard) {
        const swipeState = swipeCard.getAttribute('data-swipe-state');
        if (swipeState === 'revealed' || swipeState === 'armed') {
          return;
        }
      }

      // Conflict guard: yield to inputs & horizontally scrollable grids (e.g. WeekGridView)
      const motionDir: SwipeMotionDirection = edge === 'left' ? 'right' : 'left';
      if (shouldIgnoreSwipeTarget(target, e.currentTarget as HTMLElement, motionDir)) {
        return;
      }

      edgeGestureRef.current = {
        active: true,
        edge,
        locked: 'none',
        startX,
        startY,
        offset: 0,
        samples: [{ offset: 0, time: Date.now() }]
      };
    },
    []
  );

  const onTouchMove: React.TouchEventHandler<HTMLElement> = useCallback(
    (e) => {
      const g = edgeGestureRef.current;
      if (!g.active || !g.edge) return;

      if (e.touches.length !== 1) {
        edgeGestureRef.current = createIdleEdgeGesture();
        resetCue();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (g.locked === 'ignored') return;

      if (g.locked === 'none') {
        if (Math.max(absX, absY) < DRAWER_SWIPE_LOCK_PX) {
          return;
        }
        const expectedSign = g.edge === 'left' ? dx > 0 : dx < 0;
        if (absX >= DRAWER_SWIPE_LOCK_PX && absX >= absY * DRAWER_SWIPE_AXIS_RATIO && expectedSign) {
          g.locked = 'x';
        } else if (
          (absY >= DRAWER_SWIPE_LOCK_PX && absY >= absX * DRAWER_SWIPE_AXIS_RATIO) ||
          (absX >= DRAWER_SWIPE_LOCK_PX && !expectedSign)
        ) {
          g.locked = 'ignored';
          resetCue();
          return;
        } else {
          return;
        }
      }

      const progressPx = g.edge === 'left' ? Math.max(0, dx) : Math.max(0, -dx);
      g.offset = progressPx;
      recordSample(g.samples, progressPx, Date.now());

      const cue = cueRef?.current;
      if (!cue || prefersReducedMotion()) return;

      if (progressPx >= EDGE_CUE_REVEAL_PX) {
        const ratio = Math.min(
          1,
          (progressPx - EDGE_CUE_REVEAL_PX) / Math.max(1, EDGE_OPEN_THRESHOLD_PX - EDGE_CUE_REVEAL_PX)
        );
        const pullPx = Math.round(Math.min(18, ratio * 14));
        const scaleY = Number((0.72 + ratio * 0.48).toFixed(3));
        cue.setAttribute('data-edge-active', 'true');
        cue.setAttribute('data-edge-side', g.edge);
        cue.setAttribute('data-edge-ready', progressPx >= EDGE_OPEN_THRESHOLD_PX ? 'true' : 'false');
        if (g.edge === 'left') {
          cue.style.left = '6px';
          cue.style.right = 'auto';
          cue.style.transform = `translate3d(${pullPx}px, 0px, 0px) scaleY(${scaleY})`;
        } else {
          cue.style.left = 'auto';
          cue.style.right = '6px';
          cue.style.transform = `translate3d(${-pullPx}px, 0px, 0px) scaleY(${scaleY})`;
        }
        cue.style.opacity = String(Number((0.35 + ratio * 0.65).toFixed(3)));
      } else {
        resetCue();
      }
    },
    [cueRef, resetCue]
  );

  const finishEdge = useCallback(
    (cancelled: boolean) => {
      const g = edgeGestureRef.current;
      if (!g.active) return;

      const edge = g.edge;
      const wasLocked = g.locked === 'x';
      const finalOffset = g.offset;
      const samples = g.samples;

      edgeGestureRef.current = createIdleEdgeGesture();
      resetCue();

      if (!wasLocked || !edge) return;

      const now = Date.now();
      suppressClickUntilRef.current = now + DRAWER_CLICK_SUPPRESS_MS;

      if (cancelled) return;

      const velocity = computeVelocity(samples, now);
      const shouldOpen =
        finalOffset >= EDGE_OPEN_THRESHOLD_PX ||
        (velocity >= DRAWER_FLICK_VELOCITY_PX_MS && finalOffset >= DRAWER_FLICK_MIN_PX);

      if (shouldOpen) {
        void triggerLightHaptic();
        if (edge === 'left') {
          onOpenLeftRef.current();
        } else {
          onOpenRightRef.current();
        }
      }
    },
    [resetCue]
  );

  const onClickCapture: React.MouseEventHandler<HTMLElement> = useCallback((e) => {
    if (Date.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  return useMemo<EdgeTouchHandlers>(
    () => ({
      onTouchStart,
      onTouchMove,
      onTouchEnd: () => finishEdge(false),
      onTouchCancel: () => finishEdge(true),
      onClickCapture
    }),
    [onTouchStart, onTouchMove, finishEdge, onClickCapture]
  );
}

export interface UseSwipeUpDismissOptions {
  isOpen: boolean;
  resetKey?: string | number | null;
  enabled?: boolean;
  bannerRef: React.RefObject<HTMLElement | null>;
  onDismiss: () => void;
}

export interface UseSwipeUpDismissResult {
  bannerHandlers: DrawerTouchHandlers;
  isDismissing: boolean;
}

interface ActiveBannerGesture {
  active: boolean;
  locked: 'none' | 'up' | 'ignored';
  startX: number;
  startY: number;
  bannerHeight: number;
  offset: number;
  samples: VelocitySample[];
}

function createIdleBannerGesture(): ActiveBannerGesture {
  return {
    active: false,
    locked: 'none',
    startX: 0,
    startY: 0,
    bannerHeight: DEFAULT_FALLBACK_BANNER_HEIGHT_PX,
    offset: 0,
    samples: []
  };
}

function isBannerTargetIgnored(target: EventTarget | null, bannerEl: HTMLElement | null): boolean {
  let cur = toElement(target);
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const tag = cur.tagName;
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      cur.getAttribute('contenteditable') === 'true' ||
      cur.getAttribute('contenteditable') === '' ||
      (typeof HTMLElement !== 'undefined' && cur instanceof HTMLElement && cur.isContentEditable)
    ) {
      return true;
    }
    if (cur !== bannerEl && cur.getAttribute('data-swipe-ignore') === 'true') {
      return true;
    }
    if (cur === bannerEl) {
      break;
    }
    cur = cur.parentElement;
  }
  return false;
}

function measureBannerHeight(el: HTMLElement | null): number {
  if (!el) return DEFAULT_FALLBACK_BANNER_HEIGHT_PX;
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  const rawHeight =
    (rect && rect.height > 0 ? rect.height : el.offsetHeight) || DEFAULT_FALLBACK_BANNER_HEIGHT_PX;
  return Math.max(48, rawHeight);
}

/**
 * Lightweight 60/120fps touch-only swipe-up-to-dismiss hook for top In-App Reminder Banner.
 * - Only responds to negative vertical drags (dy < 0); ignores downward or horizontal drags.
 * - Zero React re-renders during drag (direct GPU translate3d + opacity + data-swipe-state mutations).
 * - Never suppresses clicks for touches under BANNER_SWIPE_LOCK_PX (10px), protecting all 4 banner buttons.
 * - Resets cleanly whenever isOpen flips false or resetKey (activeAlert.id) changes.
 */
export function useSwipeUpDismiss(options: UseSwipeUpDismissOptions): UseSwipeUpDismissResult {
  const { isOpen, resetKey = null, enabled = true, bannerRef, onDismiss } = options;

  const [isDismissing, setIsDismissing] = useState(false);

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const gestureRef = useRef<ActiveBannerGesture>(createIdleBannerGesture());
  const dismissingRef = useRef(false);
  const suppressClickUntilRef = useRef(0);
  const exitTimerRef = useRef<number | null>(null);
  const bounceTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (bounceTimerRef.current !== null) {
      window.clearTimeout(bounceTimerRef.current);
      bounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearTimers();
    gestureRef.current = createIdleBannerGesture();
    dismissingRef.current = false;
    suppressClickUntilRef.current = 0;
    setIsDismissing(false);
    const banner = bannerRef.current;
    stripAllSwipeClasses(banner);
    clearInlineSwipeStyles(banner);
    setSwipeState(banner, 'idle');
    return () => {
      clearTimers();
    };
  }, [isOpen, resetKey, clearTimers, bannerRef]);

  const settleBounceBack = useCallback(() => {
    const banner = bannerRef.current;
    const instant = prefersReducedMotion() || isTestRuntime();

    if (instant) {
      if (banner) {
        banner.classList.remove('drawer-is-swiping', 'drawer-is-bouncing', 'drawer-is-exiting');
        clearInlineSwipeStyles(banner);
        banner.classList.add('drawer-swipe-settled');
        setSwipeState(banner, 'idle');
      }
      return;
    }

    if (banner) {
      banner.classList.remove('drawer-is-swiping');
      banner.classList.add('drawer-is-bouncing');
      setSwipeState(banner, 'bouncing');
      banner.style.transform = 'translate3d(0px, 0px, 0px)';
      banner.style.opacity = '1';
    }

    if (bounceTimerRef.current !== null) {
      window.clearTimeout(bounceTimerRef.current);
    }
    bounceTimerRef.current = window.setTimeout(() => {
      bounceTimerRef.current = null;
      if (bannerRef.current) {
        bannerRef.current.classList.remove('drawer-is-bouncing');
        clearInlineSwipeStyles(bannerRef.current);
        bannerRef.current.classList.add('drawer-swipe-settled');
        setSwipeState(bannerRef.current, 'idle');
      }
    }, DRAWER_BOUNCE_DURATION_MS);
  }, [bannerRef]);

  const finishGesture = useCallback(
    (cancelled: boolean) => {
      const g = gestureRef.current;
      if (!g.active) return;

      const wasLockedUp = g.locked === 'up';
      const offset = g.offset;
      const bannerHeight = g.bannerHeight;
      const samples = g.samples;

      gestureRef.current = createIdleBannerGesture();

      // Critical button tap guard: touches that never locked into upward drag never suppress clicks
      if (!wasLockedUp) {
        return;
      }

      const now = Date.now();
      suppressClickUntilRef.current = now + DRAWER_CLICK_SUPPRESS_MS;

      const velocity = cancelled ? 0 : computeVelocity(samples, now);
      if (!cancelled && shouldDismissBanner(offset, bannerHeight, velocity)) {
        dismissingRef.current = true;
        void triggerLightHaptic();

        const banner = bannerRef.current;
        const instant = prefersReducedMotion() || isTestRuntime();

        if (instant) {
          clearTimers();
          stripAllSwipeClasses(banner);
          clearInlineSwipeStyles(banner);
          setSwipeState(banner, 'idle');
          dismissingRef.current = false;
          setIsDismissing(false);
          onDismissRef.current();
          return;
        }

        setIsDismissing(true);
        if (banner) {
          banner.classList.remove('drawer-is-swiping', 'drawer-is-bouncing');
          banner.classList.add('drawer-is-exiting');
          setSwipeState(banner, 'exiting');
          banner.style.transform = 'translate3d(0px, -120%, 0px)';
          banner.style.opacity = '0';
        }

        if (exitTimerRef.current !== null) {
          window.clearTimeout(exitTimerRef.current);
        }
        exitTimerRef.current = window.setTimeout(() => {
          exitTimerRef.current = null;
          dismissingRef.current = false;
          setIsDismissing(false);
          onDismissRef.current();
        }, DRAWER_EXIT_DURATION_MS);
        return;
      }

      settleBounceBack();
    },
    [bannerRef, clearTimers, settleBounceBack]
  );

  const onTouchStart: React.TouchEventHandler<HTMLElement> = useCallback(
    (e) => {
      if (!enabledRef.current || dismissingRef.current) return;
      if (e.touches.length !== 1) {
        if (gestureRef.current.active) {
          finishGesture(true);
        }
        return;
      }

      const banner = bannerRef.current;
      if (isBannerTargetIgnored(e.target, banner)) {
        return;
      }

      if (bounceTimerRef.current !== null) {
        window.clearTimeout(bounceTimerRef.current);
        bounceTimerRef.current = null;
        if (banner) {
          banner.classList.remove('drawer-is-bouncing');
          clearInlineSwipeStyles(banner);
          banner.classList.add('drawer-swipe-settled');
          setSwipeState(banner, 'idle');
        }
      }

      const touch = e.touches[0];
      const now = Date.now();
      gestureRef.current = {
        active: true,
        locked: 'none',
        startX: touch.clientX,
        startY: touch.clientY,
        bannerHeight: measureBannerHeight(banner),
        offset: 0,
        samples: [{ offset: 0, time: now }]
      };
    },
    [bannerRef, finishGesture]
  );

  const onTouchMove: React.TouchEventHandler<HTMLElement> = useCallback(
    (e) => {
      const g = gestureRef.current;
      if (!g.active) return;

      if (e.touches.length !== 1) {
        finishGesture(true);
        return;
      }

      if (g.locked === 'ignored') {
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (g.locked === 'none') {
        if (Math.max(absX, absY) < BANNER_SWIPE_LOCK_PX) {
          return;
        }
        if (absY >= BANNER_SWIPE_LOCK_PX && absY >= absX * BANNER_SWIPE_AXIS_RATIO) {
          if (dy < 0) {
            g.locked = 'up';
          } else {
            g.locked = 'ignored';
            return;
          }
        } else if (absX >= BANNER_SWIPE_LOCK_PX && absX >= absY * BANNER_SWIPE_AXIS_RATIO) {
          g.locked = 'ignored';
          return;
        } else {
          return;
        }
      }

      const upOffset = Math.max(0, -dy);
      g.offset = upOffset;
      recordSample(g.samples, upOffset, Date.now());

      const banner = bannerRef.current;
      if (!banner) return;

      const clampedY = Math.round(upOffset);
      const progress = Math.min(1, clampedY / Math.max(1, g.bannerHeight));
      banner.classList.remove('drawer-is-bouncing', 'drawer-is-exiting');
      banner.classList.add('drawer-is-swiping');
      setSwipeState(banner, 'swiping');
      banner.style.transform = `translate3d(0px, ${-clampedY}px, 0px)`;
      banner.style.opacity = String(Number(Math.max(0.15, 1 - progress * 0.85).toFixed(3)));
    },
    [bannerRef, finishGesture]
  );

  const onClickCapture: React.MouseEventHandler<HTMLElement> = useCallback((e) => {
    if (dismissingRef.current || Date.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const bannerHandlers = useMemo<DrawerTouchHandlers>(
    () => ({
      onTouchStart,
      onTouchMove,
      onTouchEnd: () => finishGesture(false),
      onTouchCancel: () => finishGesture(true),
      onClickCapture
    }),
    [onTouchStart, onTouchMove, finishGesture, onClickCapture]
  );

  return { bannerHandlers, isDismissing };
}
