import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react';
import { flushSync } from 'react-dom';
import {
  COLOR_MODE_TRANSITION_MS,
  MOBILE_COLOR_MODE_TRANSITION_MS,
  MOBILE_THEME_TRANSITION_MS,
  THEME_BOOT_STORAGE_KEY,
  THEME_TRANSITION_MS,
  isTestRuntime
} from '../services/preloadEngine';
import { applyThemeMetaSync, syncNativeStatusBar } from '../services/notificationBridge';
import type {
  Calendar,
  CalendarRole,
  CalendarSetId,
  ColorMode,
  ColorToken,
  DesignTheme,
  EventComment,
  FocusSession,
  HistoryEntry,
  ScheduleDataSnapshot,
  ScheduleEvent,
  ScheduleProposal,
  ScheduleTask,
  ScheduleViewMode,
  SettingsModalTab,
  SyncQueueItem,
  SyncStatus,
  ToastState,
  UserPreferences
} from '../types/schedule';
import {
  createCleanInitialScheduleState,
  createCleanPersonalCalendar,
  createDefaultPreferences,
  formatLocalDate,
  normalizeNotificationSettings
} from '../data/seedData';
import * as localStore from '../services/localStore';
import {
  initAuthListener,
  isValidUuid,
  loadCurrentMember,
  sanitizeInputText,
  type MemberProfile
} from '../services/memberAuthService';
import {
  addEventCommentRemote,
  calendarMemberToRow,
  calendarToRow,
  commentToRow,
  createSharedCalendarRemote,
  deleteSharedCalendarRemote,
  eventToRow,
  fetchSharedCalendarsSnapshotRemote,
  flushSyncQueue,
  focusSessionToRow,
  generateUuidV4,
  joinSharedCalendarRemote,
  leaveSharedCalendarRemote,
  mergeLocalAndCloudOnSignIn,
  preferencesToRow,
  rotateSharedInviteCodeRemote,
  sortCalendarsForUser,
  subscribeScheduleRealtime,
  taskToRow,
  updateSharedCalendarMemberRoleRemote
} from '../services/scheduleSyncService';

// ============================================================================
// Constants & Types
// ============================================================================

export const MAX_HISTORY_DEPTH = 50;

export type ActiveModalType =
  | null
  | 'member'
  | 'appearance'
  | 'focus'
  | 'analytics'
  | 'smart'
  | 'shared'
  | 'sync'
  | 'command'
  | 'event-create';

export interface ShowToastOptions {
  icon?: string;
  actionLabel?: string;
  undoEntryId?: string;
  onAction?: () => void;
  durationMs?: number;
}

export interface ScheduleStoreState {
  hydrated: boolean;
  currentMember: MemberProfile | null;
  syncStatus: SyncStatus;
  syncStatusMessage: string;
  lastSyncedAt: string | null;
  syncQueue: SyncQueueItem[];
  present: ScheduleDataSnapshot;
  preferences: UserPreferences;
  resolvedColorMode: 'light' | 'dark';
  past: HistoryEntry[];
  future: HistoryEntry[];
  viewMode: ScheduleViewMode;
  selectedDate: string;
  selectedEventId: string | null;
  selectedInstanceDate: string | null;
  searchQuery: string;
  sidebarOpen: boolean;
  inboxDrawerOpen: boolean;
  activeModal: ActiveModalType;
  settingsTab: SettingsModalTab;
  focusTargetEventId: string | null;
  focusTargetTaskId: string | null;
  toast: ToastState | null;
}

function withNormalizedNotificationPrefs(prefs: UserPreferences): UserPreferences {
  return {
    ...prefs,
    notificationSettings: normalizeNotificationSettings(prefs.notificationSettings)
  };
}

function resolveSystemColorMode(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  try {
    if (window.matchMedia?.('(prefers-color-scheme: dark)')?.matches) {
      return 'dark';
    }
  } catch {
    // Fallback to light
  }
  return 'light';
}

function computeResolvedColorMode(mode: UserPreferences['colorMode']): 'light' | 'dark' {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return resolveSystemColorMode();
}

function readCachedBootTheme(): {
  designTheme?: UserPreferences['designTheme'];
  colorMode?: UserPreferences['colorMode'];
} {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage?.getItem(THEME_BOOT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as {
      designTheme?: string;
      colorMode?: string;
    };
    const validThemes: Array<UserPreferences['designTheme']> = [
      'sky-glass',
      'minimal-linear',
      'warm-journal'
    ];
    const validModes: Array<UserPreferences['colorMode']> = ['system', 'light', 'dark'];
    return {
      designTheme: validThemes.includes(parsed.designTheme as UserPreferences['designTheme'])
        ? (parsed.designTheme as UserPreferences['designTheme'])
        : undefined,
      colorMode: validModes.includes(parsed.colorMode as UserPreferences['colorMode'])
        ? (parsed.colorMode as UserPreferences['colorMode'])
        : undefined
    };
  } catch {
    return {};
  }
}

function buildInitialState(): ScheduleStoreState {
  const member = loadCurrentMember();
  const initialOwner = member?.uid || 'local-guest';
  const clean = createCleanInitialScheduleState(initialOwner, member?.displayName);
  const cachedTheme = readCachedBootTheme();
  const initialPreferences: UserPreferences = withNormalizedNotificationPrefs({
    ...clean.preferences,
    ...(cachedTheme.designTheme ? { designTheme: cachedTheme.designTheme } : {}),
    ...(cachedTheme.colorMode ? { colorMode: cachedTheme.colorMode } : {})
  });
  const isDesktopViewport =
    typeof window === 'undefined' ? true : window.innerWidth >= 1024;
  return {
    hydrated: false,
    currentMember: member,
    syncStatus: 'local-only',
    syncStatusMessage: '',
    lastSyncedAt: null,
    syncQueue: [],
    present: clean.snapshot,
    preferences: initialPreferences,
    resolvedColorMode: computeResolvedColorMode(initialPreferences.colorMode),
    past: [],
    future: [],
    viewMode: 'day',
    selectedDate: formatLocalDate(new Date(), 0),
    selectedEventId: null,
    selectedInstanceDate: null,
    searchQuery: '',
    sidebarOpen: isDesktopViewport,
    inboxDrawerOpen: false,
    activeModal: null,
    settingsTab: 'appearance',
    focusTargetEventId: null,
    focusTargetTaskId: null,
    toast: null
  };
}

// ============================================================================
// Reducer Actions
// ============================================================================

type Action =
  | {
      type: 'HYDRATE';
      snapshot: ScheduleDataSnapshot;
      preferences: UserPreferences;
      syncQueue: SyncQueueItem[];
      lastSyncedAt: string | null;
    }
  | {
      type: 'COMMIT_SNAPSHOT';
      entryId: string;
      label: string;
      timestamp: number;
      nextSnapshot: ScheduleDataSnapshot;
    }
  | {
      type: 'REPLACE_SNAPSHOT_SILENT';
      snapshot: ScheduleDataSnapshot;
      preferences?: UserPreferences;
    }
  | {
      type: 'RESET_FOR_OWNER';
      snapshot: ScheduleDataSnapshot;
      preferences: UserPreferences;
      syncStatus: SyncStatus;
      syncStatusMessage: string;
    }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'SET_PREFERENCES'; preferences: UserPreferences }
  | { type: 'SET_RESOLVED_COLOR_MODE'; mode: 'light' | 'dark' }
  | { type: 'SET_MEMBER'; member: MemberProfile | null }
  | {
      type: 'SET_SYNC_STATE';
      syncStatus: SyncStatus;
      syncStatusMessage?: string;
      lastSyncedAt?: string | null;
      syncQueue?: SyncQueueItem[];
    }
  | { type: 'SET_VIEW_MODE'; viewMode: ScheduleViewMode }
  | { type: 'SET_SELECTED_DATE'; date: string }
  | { type: 'SELECT_EVENT'; eventId: string | null; instanceDate?: string | null }
  | { type: 'SET_SEARCH_QUERY'; query: string }
  | { type: 'SET_SIDEBAR_OPEN'; open: boolean }
  | { type: 'SET_INBOX_DRAWER_OPEN'; open: boolean }
  | { type: 'SET_SETTINGS_TAB'; tab: SettingsModalTab }
  | {
      type: 'OPEN_MODAL';
      modal: ActiveModalType;
      settingsTab?: SettingsModalTab;
      focusTargetEventId?: string | null;
      focusTargetTaskId?: string | null;
    }
  | { type: 'CLOSE_MODAL' }
  | { type: 'SET_TOAST'; toast: ToastState | null }
  | { type: 'MARK_TOAST_EXITING' }
  | { type: 'REMOTE_EVENT_UPSERT'; event: ScheduleEvent }
  | { type: 'REMOTE_EVENT_DELETE'; eventId: string }
  | { type: 'REMOTE_COMMENT_UPSERT'; comment: EventComment }
  | { type: 'REMOTE_COMMENT_DELETE'; commentId: string };

function scheduleReducer(state: ScheduleStoreState, action: Action): ScheduleStoreState {
  switch (action.type) {
    case 'HYDRATE': {
      const normalizedPrefs = withNormalizedNotificationPrefs(action.preferences);
      return {
        ...state,
        hydrated: true,
        present: action.snapshot,
        preferences: normalizedPrefs,
        resolvedColorMode: computeResolvedColorMode(normalizedPrefs.colorMode),
        syncQueue: action.syncQueue,
        lastSyncedAt: action.lastSyncedAt
      };
    }

    case 'COMMIT_SNAPSHOT': {
      const entry: HistoryEntry = {
        id: action.entryId,
        label: action.label,
        timestamp: action.timestamp,
        before: state.present,
        after: action.nextSnapshot
      };
      const nextPast = [...state.past, entry].slice(-MAX_HISTORY_DEPTH);
      return {
        ...state,
        present: action.nextSnapshot,
        past: nextPast,
        future: []
      };
    }

    case 'REPLACE_SNAPSHOT_SILENT': {
      const nextPrefs = action.preferences
        ? withNormalizedNotificationPrefs(action.preferences)
        : state.preferences;
      return {
        ...state,
        present: action.snapshot,
        preferences: nextPrefs,
        resolvedColorMode: computeResolvedColorMode(nextPrefs.colorMode)
      };
    }

    case 'RESET_FOR_OWNER': {
      const normalizedPrefs = withNormalizedNotificationPrefs(action.preferences);
      return {
        ...state,
        present: action.snapshot,
        preferences: normalizedPrefs,
        resolvedColorMode: computeResolvedColorMode(normalizedPrefs.colorMode),
        past: [],
        future: [],
        selectedEventId: null,
        selectedInstanceDate: null,
        syncQueue: [],
        lastSyncedAt: null,
        syncStatus: action.syncStatus,
        syncStatusMessage: action.syncStatusMessage
      };
    }

    case 'UNDO': {
      if (state.past.length === 0) return state;
      const top = state.past[state.past.length - 1];
      return {
        ...state,
        present: top.before,
        past: state.past.slice(0, -1),
        future: [top, ...state.future].slice(0, MAX_HISTORY_DEPTH)
      };
    }

    case 'REDO': {
      if (state.future.length === 0) return state;
      const [nextEntry, ...restFuture] = state.future;
      return {
        ...state,
        present: nextEntry.after,
        past: [...state.past, nextEntry].slice(-MAX_HISTORY_DEPTH),
        future: restFuture
      };
    }

    case 'SET_PREFERENCES': {
      const normalizedPrefs = withNormalizedNotificationPrefs(action.preferences);
      return {
        ...state,
        preferences: normalizedPrefs,
        resolvedColorMode: computeResolvedColorMode(normalizedPrefs.colorMode)
      };
    }

    case 'SET_RESOLVED_COLOR_MODE': {
      return { ...state, resolvedColorMode: action.mode };
    }

    case 'SET_MEMBER': {
      return { ...state, currentMember: action.member };
    }

    case 'SET_SYNC_STATE': {
      return {
        ...state,
        syncStatus: action.syncStatus,
        syncStatusMessage: action.syncStatusMessage ?? state.syncStatusMessage,
        lastSyncedAt: action.lastSyncedAt !== undefined ? action.lastSyncedAt : state.lastSyncedAt,
        syncQueue: action.syncQueue !== undefined ? action.syncQueue : state.syncQueue
      };
    }

    case 'SET_VIEW_MODE':
      return { ...state, viewMode: action.viewMode };

    case 'SET_SELECTED_DATE':
      return { ...state, selectedDate: action.date };

    case 'SELECT_EVENT':
      return {
        ...state,
        selectedEventId: action.eventId,
        selectedInstanceDate: action.instanceDate ?? null,
        activeModal:
          action.eventId !== null && state.activeModal === 'event-create'
            ? null
            : state.activeModal
      };

    case 'SET_SEARCH_QUERY':
      return { ...state, searchQuery: action.query };

    case 'SET_SIDEBAR_OPEN':
      return { ...state, sidebarOpen: action.open };

    case 'SET_INBOX_DRAWER_OPEN':
      return { ...state, inboxDrawerOpen: action.open };

    case 'SET_SETTINGS_TAB':
      return { ...state, settingsTab: action.tab };

    case 'OPEN_MODAL':
      return {
        ...state,
        activeModal: action.modal,
        settingsTab:
          action.modal === 'appearance'
            ? action.settingsTab ?? 'appearance'
            : state.settingsTab,
        selectedEventId: action.modal === 'event-create' ? null : state.selectedEventId,
        selectedInstanceDate: action.modal === 'event-create' ? null : state.selectedInstanceDate,
        focusTargetEventId:
          action.focusTargetEventId !== undefined ? action.focusTargetEventId : state.focusTargetEventId,
        focusTargetTaskId:
          action.focusTargetTaskId !== undefined ? action.focusTargetTaskId : state.focusTargetTaskId
      };

    case 'CLOSE_MODAL':
      return { ...state, activeModal: null };

    case 'SET_TOAST':
      return { ...state, toast: action.toast };

    case 'MARK_TOAST_EXITING':
      if (!state.toast) return state;
      return { ...state, toast: { ...state.toast, isExiting: true } };

    case 'REMOTE_EVENT_UPSERT': {
      const exists = state.present.events.some((e) => e.id === action.event.id);
      const nextEvents = exists
        ? state.present.events.map((e) => (e.id === action.event.id ? action.event : e))
        : [...state.present.events, action.event];
      return {
        ...state,
        present: { ...state.present, events: nextEvents }
      };
    }

    case 'REMOTE_EVENT_DELETE': {
      return {
        ...state,
        present: {
          ...state.present,
          events: state.present.events.filter((e) => e.id !== action.eventId)
        }
      };
    }

    case 'REMOTE_COMMENT_UPSERT': {
      const exists = state.present.comments.some((c) => c.id === action.comment.id);
      const nextComments = exists
        ? state.present.comments.map((c) => (c.id === action.comment.id ? action.comment : c))
        : [...state.present.comments, action.comment];
      nextComments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return {
        ...state,
        present: { ...state.present, comments: nextComments }
      };
    }

    case 'REMOTE_COMMENT_DELETE': {
      return {
        ...state,
        present: {
          ...state.present,
          comments: state.present.comments.filter((c) => c.id !== action.commentId)
        }
      };
    }

    default:
      return state;
  }
}

// ============================================================================
// Context Interface
// ============================================================================

export interface ScheduleStoreContextValue {
  state: ScheduleStoreState;
  // Direct convenience aliases
  hydrated: boolean;
  currentMember: MemberProfile | null;
  syncStatus: SyncStatus;
  syncStatusMessage: string;
  lastSyncedAt: string | null;
  calendars: Calendar[];
  events: ScheduleEvent[];
  tasks: ScheduleTask[];
  comments: EventComment[];
  focusSessions: FocusSession[];
  preferences: UserPreferences;
  resolvedColorMode: 'light' | 'dark';
  viewMode: ScheduleViewMode;
  selectedDate: string;
  selectedEventId: string | null;
  selectedInstanceDate: string | null;
  searchQuery: string;
  sidebarOpen: boolean;
  inboxDrawerOpen: boolean;
  activeModal: ActiveModalType;
  settingsTab: SettingsModalTab;
  focusTargetEventId: string | null;
  focusTargetTaskId: string | null;
  toast: ToastState | null;
  canUndo: boolean;
  canRedo: boolean;
  historyDepth: number;

  // Event CRUD & Workflows
  createEvent: (input: Partial<ScheduleEvent> & { title: string; startAt: string; endAt: string }) => ScheduleEvent | null;
  updateEvent: (eventId: string, updates: Partial<ScheduleEvent>, historyLabel?: string) => void;
  moveOrResizeEvent: (eventId: string, startAt: string, endAt: string) => void;
  deleteEvent: (eventId: string) => void;
  replaceEventsAtomic: (nextEvents: ScheduleEvent[], historyLabel: string) => string;
  toggleEventSubtask: (eventId: string, subtaskId: string) => void;
  completeEventEarly: (eventId: string, now?: Date) => { releasedMinutes: number; entryId: string | null };
  toggleEventComplete: (eventId: string, now?: Date) => void;

  // Smart Scheduler Atomic Commit
  applySmartProposals: (proposals: ScheduleProposal[]) => { appliedCount: number; entryId: string | null };

  // Task Inbox CRUD
  createTask: (input: Partial<ScheduleTask> & { title: string }) => ScheduleTask;
  updateTask: (taskId: string, updates: Partial<ScheduleTask>) => void;
  toggleTaskComplete: (taskId: string) => void;
  deleteTask: (taskId: string) => void;
  scheduleTaskToTimeBlock: (
    taskId: string,
    startAt: string,
    endAt?: string,
    calendarId?: string
  ) => ScheduleEvent | null;

  // Calendars & Shared Collaboration
  createCalendar: (input: Partial<Calendar> & { name: string }) => Calendar;
  createSharedCalendar: (input: {
    name: string;
    description?: string;
    colorToken?: ColorToken;
    validDays?: number;
  }) => Promise<{ success: boolean; calendar?: Calendar; error?: string; requireAuth?: boolean }>;
  updateCalendar: (calendarId: string, updates: Partial<Calendar>) => void;
  deleteCalendar: (calendarId: string) => boolean;
  toggleCalendarVisibility: (calendarId: string) => void;
  setActiveCalendarSet: (setId: CalendarSetId) => void;
  joinSharedCalendar: (inviteCode: string) => Promise<{
    success: boolean;
    calendar?: Calendar;
    alreadyOwner?: boolean;
    requireAuth?: boolean;
    error?: string;
  }>;
  rotateCalendarInviteCode: (
    calendarId: string,
    validDays?: number
  ) => Promise<{ success: boolean; inviteCode?: string; inviteExpiresAt?: string; error?: string }>;
  refreshSharedCalendars: () => Promise<{ success: boolean; error?: string }>;
  leaveSharedCalendar: (calendarId: string) => Promise<{ success: boolean; error?: string }>;
  deleteSharedCalendar: (calendarId: string) => Promise<{ success: boolean; error?: string }>;
  updateCalendarMemberRole: (calendarId: string, userId: string, role: CalendarRole) => void;
  removeCalendarMember: (calendarId: string, userId: string) => boolean;
  getCurrentUserRoleForCalendar: (calendarId: string) => CalendarRole;
  getDefaultWritableCalendar: () => Calendar | null;

  // Comments & Focus Sessions
  addEventComment: (eventId: string, body: string) => EventComment | null;
  updateEventComment: (commentId: string, body: string) => EventComment | null;
  deleteEventComment: (commentId: string) => boolean;
  recordFocusSession: (input: Omit<FocusSession, 'id' | 'userId'>) => FocusSession;

  // Preferences, History, Auth, Navigation & Toast
  updatePreferences: (updates: Partial<UserPreferences>) => void;
  undo: (expectedEntryId?: string) => boolean;
  redo: () => boolean;
  setCurrentMember: (member: MemberProfile | null) => void;
  triggerCloudSync: () => Promise<void>;
  setViewMode: (mode: ScheduleViewMode) => void;
  setSelectedDate: (dateStr: string) => void;
  goToToday: () => void;
  navigateDate: (deltaDays: number) => void;
  navigateMonth: (deltaMonths: number) => void;
  selectEvent: (eventId: string | null, instanceDate?: string | null) => void;
  setSearchQuery: (q: string) => void;
  setSidebarOpen: (open: boolean) => void;
  setInboxDrawerOpen: (open: boolean) => void;
  setSettingsTab: (tab: SettingsModalTab) => void;
  openSettingsModal: (tab?: SettingsModalTab) => void;
  openModal: (
    modal: ActiveModalType,
    ctx?: {
      settingsTab?: SettingsModalTab;
      focusTargetEventId?: string | null;
      focusTargetTaskId?: string | null;
    }
  ) => void;
  closeModal: () => void;
  showToast: (
    message: string,
    iconOrOptions?: string | ShowToastOptions,
    options?: ShowToastOptions
  ) => void;
  dismissToast: () => void;
}

export interface ThemeTransitionPayload {
  key: number;
  kind: 'theme' | 'color-mode';
  targetMode: 'light' | 'dark';
}

export interface VisualThemeContextValue {
  designTheme: DesignTheme;
  colorMode: ColorMode;
  resolvedColorMode: 'light' | 'dark';
}

interface ViewTransitionLike {
  ready?: Promise<void>;
  finished?: Promise<void>;
  skipTransition?: () => void;
}

interface ToastContextValue {
  toast: ToastState | null;
  dismissToast: () => void;
}

const ScheduleStoreContext = createContext<ScheduleStoreContextValue | null>(null);
const ToastStateContext = createContext<ToastContextValue>({
  toast: null,
  dismissToast: () => {}
});
const ThemeTransitionContext = createContext<ThemeTransitionPayload | null>(null);
const VisualThemeContext = createContext<VisualThemeContextValue>({
  designTheme: 'sky-glass',
  colorMode: 'system',
  resolvedColorMode: 'light'
});

// ============================================================================
// Provider Implementation
// ============================================================================

export function ScheduleProvider({ children }: { children: React.ReactNode }) {
  const [state, rawDispatch] = useReducer(scheduleReducer, undefined, buildInitialState);
  const stateRef = useRef<ScheduleStoreState>(state);
  stateRef.current = state;
  const mutatedBeforeHydrateRef = useRef(false);
  const prefsMutatedBeforeHydrateRef = useRef(false);
  const activeOwnerIdRef = useRef<string>(state.currentMember?.uid || 'local-guest');
  const realtimeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Isolated Toast, Theme Transition & Visual Theme states prevent full-tree re-renders on Light/Dark swaps
  const [toastState, setToastState] = useState<ToastState | null>(null);
  const [themeTransition, setThemeTransition] = useState<ThemeTransitionPayload | null>(null);
  const [visualTheme, setVisualTheme] = useState<VisualThemeContextValue>(() => ({
    designTheme: state.preferences.designTheme || 'sky-glass',
    colorMode: state.preferences.colorMode || 'system',
    resolvedColorMode: state.resolvedColorMode
  }));
  const visualThemeRef = useRef<VisualThemeContextValue>(visualTheme);

  const activeViewTransitionRef = useRef<ViewTransitionLike | null>(null);
  const deferredPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingToastArgsRef = useRef<
    [string, (string | ShowToastOptions)?, ShowToastOptions?] | null
  >(null);
  const prevVisualRef = useRef<{
    initialized: boolean;
    designTheme: DesignTheme;
    resolvedColorMode: 'light' | 'dark';
  }>({
    initialized: false,
    designTheme: state.preferences.designTheme || 'sky-glass',
    resolvedColorMode: state.resolvedColorMode
  });
  const themeTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionSeqRef = useRef(0);

  const getEffectivePreferences = useCallback((): UserPreferences => {
    return {
      ...stateRef.current.preferences,
      designTheme: visualThemeRef.current.designTheme,
      colorMode: visualThemeRef.current.colorMode
    };
  }, []);

  const syncVisualThemeState = useCallback((prefs: UserPreferences) => {
    const nextDesignTheme: DesignTheme = prefs.designTheme || 'sky-glass';
    const nextColorMode: ColorMode = prefs.colorMode || 'system';
    const nextResolved = computeResolvedColorMode(nextColorMode);
    const cur = visualThemeRef.current;
    if (
      cur.designTheme === nextDesignTheme &&
      cur.colorMode === nextColorMode &&
      cur.resolvedColorMode === nextResolved
    ) {
      return;
    }
    const nextVisual: VisualThemeContextValue = {
      designTheme: nextDesignTheme,
      colorMode: nextColorMode,
      resolvedColorMode: nextResolved
    };
    visualThemeRef.current = nextVisual;
    setVisualTheme(nextVisual);
  }, []);

  const dispatch = useCallback((action: Action) => {
    if (!stateRef.current.hydrated) {
      if (action.type === 'COMMIT_SNAPSHOT' || action.type === 'REPLACE_SNAPSHOT_SILENT') {
        mutatedBeforeHydrateRef.current = true;
      } else if (action.type === 'SET_PREFERENCES') {
        prefsMutatedBeforeHydrateRef.current = true;
      }
    }
    stateRef.current = scheduleReducer(stateRef.current, action);
    rawDispatch(action);
  }, []);

  const toastTimersRef = useRef<{ stay?: ReturnType<typeof setTimeout>; exit?: ReturnType<typeof setTimeout> }>({});

  const clearToastTimers = useCallback(() => {
    if (toastTimersRef.current.stay) clearTimeout(toastTimersRef.current.stay);
    if (toastTimersRef.current.exit) clearTimeout(toastTimersRef.current.exit);
    toastTimersRef.current = {};
  }, []);

  const dismissToast = useCallback(() => {
    pendingToastArgsRef.current = null;
    clearToastTimers();
    setToastState(null);
  }, [clearToastTimers]);

  const showToastImmediate = useCallback(
    (
      message: string,
      iconOrOptions?: string | ShowToastOptions,
      extraOptions?: ShowToastOptions
    ) => {
      clearToastTimers();
      const opts: ShowToastOptions =
        typeof iconOrOptions === 'string'
          ? { ...(extraOptions || {}), icon: iconOrOptions }
          : iconOrOptions || extraOptions || {};

      const duration = opts.durationMs ?? (opts.actionLabel ? 4600 : 2800);
      const toastPayload: ToastState = {
        id: generateUuidV4(),
        message,
        icon: opts.icon || 'circle-check',
        actionLabel: opts.actionLabel,
        undoEntryId: opts.undoEntryId,
        onAction: opts.onAction,
        isExiting: false,
        durationMs: duration,
        timestamp: Date.now()
      };

      setToastState(toastPayload);

      toastTimersRef.current.stay = setTimeout(() => {
        setToastState((prev) => (prev ? { ...prev, isExiting: true } : null));
        toastTimersRef.current.exit = setTimeout(() => {
          setToastState(null);
        }, 340);
      }, duration);
    },
    [clearToastTimers]
  );

  const showToast = useCallback(
    (
      message: string,
      iconOrOptions?: string | ShowToastOptions,
      extraOptions?: ShowToastOptions
    ) => {
      if (!isTestRuntime() && activeViewTransitionRef.current) {
        pendingToastArgsRef.current = [message, iconOrOptions, extraOptions];
        return;
      }
      showToastImmediate(message, iconOrOptions, extraOptions);
    },
    [showToastImmediate]
  );

  // Enqueue sync items when authenticated with cloud UUID
  const enqueueCloudOps = useCallback((items: SyncQueueItem[]) => {
    const member = stateRef.current.currentMember;
    if (!member || !isValidUuid(member.uid) || items.length === 0) return;

    void localStore.enqueueSyncItems(items).then((nextQueue) => {
      dispatch({ type: 'SET_SYNC_STATE', syncStatus: stateRef.current.syncStatus, syncQueue: nextQueue });
      if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
        void flushSyncQueue(member.uid, nextQueue).then((res) => {
          void localStore.saveSyncQueue(res.remainingQueue);
          dispatch({
            type: 'SET_SYNC_STATE',
            syncStatus: res.status,
            syncQueue: res.remainingQueue,
            ...(res.status === 'synced' ? { lastSyncedAt: new Date().toISOString() } : {})
          });
        });
      } else {
        dispatch({
          type: 'SET_SYNC_STATE',
          syncStatus: 'offline-queued',
          syncStatusMessage: '目前離線，變更已寫入本機佇列'
        });
      }
    });
  }, []);

  const persistSnapshot = useCallback((snapshot: ScheduleDataSnapshot) => {
    void localStore.saveSnapshot(snapshot, { broadcast: true });
  }, []);

  const getActiveUserId = useCallback((): string => {
    return stateRef.current.currentMember?.uid || 'local-guest';
  }, []);

  const getCurrentUserRoleForCalendar = useCallback((calendarId: string): CalendarRole => {
    const cal = stateRef.current.present.calendars.find((c) => c.id === calendarId);
    if (!cal) return 'viewer';
    const uid = stateRef.current.currentMember?.uid || 'local-guest';
    if (cal.ownerId === uid) return 'owner';
    if (!cal.isShared && cal.ownerId === 'local-guest' && uid === 'local-guest') return 'owner';
    const membership = cal.members?.find((m) => m.userId === uid);
    return membership?.role || 'viewer';
  }, []);

  const getDefaultWritableCalendar = useCallback((): Calendar | null => {
    const cals = stateRef.current.present.calendars;
    const uid = stateRef.current.currentMember?.uid || 'local-guest';
    return (
      cals.find((c) => !c.isShared && c.ownerId === uid && c.visible !== false) ||
      cals.find((c) => !c.isShared && c.ownerId === uid) ||
      cals.find((c) => !c.isShared) ||
      cals.find((c) => getCurrentUserRoleForCalendar(c.id) !== 'viewer') ||
      null
    );
  }, [getCurrentUserRoleForCalendar]);

  // ==========================================================================
  // Atomic Undo / Redo Engine (50-Depth Cap + Stale Toast Guard)
  // ==========================================================================

  const undo = useCallback(
    (expectedEntryId?: string): boolean => {
      const cur = stateRef.current;
      if (cur.past.length === 0) return false;
      const top = cur.past[cur.past.length - 1];
      if (expectedEntryId && top.id !== expectedEntryId) {
        showToast('已有後續變更，無法復原該筆舊操作', { icon: 'circle-alert' });
        return false;
      }
      dispatch({ type: 'UNDO' });
      persistSnapshot(top.before);
      showToast(`已復原：${top.label}`, { icon: 'undo-2' });
      return true;
    },
    [persistSnapshot, showToast]
  );

  const redo = useCallback((): boolean => {
    const cur = stateRef.current;
    if (cur.future.length === 0) return false;
    const nextEntry = cur.future[0];
    dispatch({ type: 'REDO' });
    persistSnapshot(nextEntry.after);
    showToast(`已重做：${nextEntry.label}`, { icon: 'redo-2' });
    return true;
  }, [persistSnapshot, showToast]);

  const commitUndoable = useCallback(
    (
      label: string,
      transform: (prev: ScheduleDataSnapshot) => ScheduleDataSnapshot,
      toastOpts?: { toastMessage?: string; icon?: string; silent?: boolean }
    ): { entryId: string; nextSnapshot: ScheduleDataSnapshot } => {
      const entryId = generateUuidV4();
      const nextSnapshot = transform(stateRef.current.present);
      dispatch({ type: 'COMMIT_SNAPSHOT', entryId, label, timestamp: Date.now(), nextSnapshot });
      persistSnapshot(nextSnapshot);

      if (!toastOpts?.silent) {
        showToast(toastOpts?.toastMessage || label, {
          icon: toastOpts?.icon || 'circle-check',
          actionLabel: '復原',
          undoEntryId: entryId,
          onAction: () => {
            undo(entryId);
          }
        });
      }

      return { entryId, nextSnapshot };
    },
    [persistSnapshot, showToast, undo]
  );

  // ==========================================================================
  // 1. Event CRUD & Workflows
  // ==========================================================================

  const createEvent = useCallback(
    (input: Partial<ScheduleEvent> & { title: string; startAt: string; endAt: string }): ScheduleEvent | null => {
      const nowIso = new Date().toISOString();
      const uid = getActiveUserId();
      const defaultCal = getDefaultWritableCalendar();
      const requestedCalExists = Boolean(
        input.calendarId && stateRef.current.present.calendars.some((c) => c.id === input.calendarId)
      );
      const targetCalId = requestedCalExists
        ? input.calendarId!
        : defaultCal?.id || stateRef.current.present.calendars[0]?.id || generateUuidV4();

      const targetCalExists = stateRef.current.present.calendars.some((c) => c.id === targetCalId);
      if (targetCalExists && getCurrentUserRoleForCalendar(targetCalId) === 'viewer') {
        showToast('您在此共享日曆為檢視者權限，無法新增行程', { icon: 'lock' });
        return null;
      }

      const startMs = Date.parse(input.startAt);
      let endIso = input.endAt;
      if (!Number.isNaN(startMs) && (Number.isNaN(Date.parse(endIso)) || Date.parse(endIso) <= startMs)) {
        endIso = new Date(startMs + 30 * 60000).toISOString();
      }

      const newEvent: ScheduleEvent = {
        id: input.id || generateUuidV4(),
        calendarId: targetCalId,
        creatorId: input.creatorId || uid,
        title: sanitizeInputText(input.title).slice(0, 200) || '未命名行程',
        notes: sanitizeInputText(input.notes || ''),
        location: sanitizeInputText(input.location || ''),
        startAt: input.startAt,
        endAt: endIso,
        allDay: Boolean(input.allDay),
        colorToken: input.colorToken || 'sky',
        categoryTag: sanitizeInputText(input.categoryTag || '一般').slice(0, 48) || '一般',
        priority: input.priority || 2,
        bufferBeforeMin: Math.max(0, input.bufferBeforeMin || 0),
        bufferAfterMin: Math.max(0, input.bufferAfterMin || 0),
        isFlexible: Boolean(input.isFlexible),
        status: input.status || 'scheduled',
        completedAt: input.completedAt ?? null,
        recurrenceRule: input.recurrenceRule ?? null,
        subtasks: input.subtasks || [],
        reminderMinutes:
          input.reminderMinutes !== undefined
            ? [...input.reminderMinutes]
            : [
                ...normalizeNotificationSettings(
                  stateRef.current.preferences.notificationSettings
                ).defaultReminderMinutes
              ],
        externalUid: input.externalUid ?? `mei-${generateUuidV4()}@meischedule.app`,
        createdAt: input.createdAt || nowIso,
        updatedAt: nowIso
      };

      commitUndoable(`已新增行程「${newEvent.title}」`, (prev) => ({
        ...prev,
        events: [...prev.events, newEvent]
      }), { icon: 'calendar-plus' });

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'events',
          operation: 'upsert',
          recordId: newEvent.id,
          payload: eventToRow(newEvent),
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);

      return newEvent;
    },
    [
      commitUndoable,
      enqueueCloudOps,
      getActiveUserId,
      getCurrentUserRoleForCalendar,
      getDefaultWritableCalendar,
      showToast
    ]
  );

  const updateEvent = useCallback(
    (eventId: string, updates: Partial<ScheduleEvent>, historyLabel?: string) => {
      const target = stateRef.current.present.events.find((e) => e.id === eventId);
      if (!target) return;
      if (getCurrentUserRoleForCalendar(target.calendarId) === 'viewer') {
        showToast('您在此共享日曆為檢視者權限，無法編輯行程', { icon: 'lock' });
        return;
      }

      const nowIso = new Date().toISOString();
      const updatedEvent: ScheduleEvent = {
        ...target,
        ...updates,
        title: updates.title !== undefined ? sanitizeInputText(updates.title).slice(0, 200) || target.title : target.title,
        notes: updates.notes !== undefined ? sanitizeInputText(updates.notes) : target.notes,
        location: updates.location !== undefined ? sanitizeInputText(updates.location) : target.location,
        updatedAt: nowIso
      };

      commitUndoable(historyLabel || `已更新行程「${updatedEvent.title}」`, (prev) => ({
        ...prev,
        events: prev.events.map((e) => (e.id === eventId ? updatedEvent : e))
      }));

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'events',
          operation: 'upsert',
          recordId: updatedEvent.id,
          payload: eventToRow(updatedEvent),
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
    },
    [commitUndoable, enqueueCloudOps, getCurrentUserRoleForCalendar, showToast]
  );

  const moveOrResizeEvent = useCallback(
    (eventId: string, startAt: string, endAt: string) => {
      const startMs = Date.parse(startAt);
      let endMs = Date.parse(endAt);
      if (Number.isNaN(startMs)) return;
      if (Number.isNaN(endMs) || endMs - startMs < 15 * 60000) {
        endMs = startMs + 15 * 60000;
      }
      updateEvent(
        eventId,
        { startAt: new Date(startMs).toISOString(), endAt: new Date(endMs).toISOString() },
        '已調整行程時間塊'
      );
    },
    [updateEvent]
  );

  const deleteEvent = useCallback(
    (eventId: string) => {
      const target = stateRef.current.present.events.find((e) => e.id === eventId);
      if (!target) return;
      if (getCurrentUserRoleForCalendar(target.calendarId) === 'viewer') {
        showToast('您在此共享日曆為檢視者權限，無法刪除行程', { icon: 'lock' });
        return;
      }

      const nowIso = new Date().toISOString();
      commitUndoable(`已刪除行程「${target.title}」`, (prev) => ({
        ...prev,
        events: prev.events.filter((e) => e.id !== eventId),
        tasks: prev.tasks.map((t) =>
          t.scheduledEventId === eventId ? { ...t, scheduledEventId: null, updatedAt: nowIso } : t
        ),
        comments: prev.comments.filter((c) => c.eventId !== eventId)
      }), { icon: 'trash-2' });

      if (stateRef.current.selectedEventId === eventId) {
        dispatch({ type: 'SELECT_EVENT', eventId: null });
      }

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'events',
          operation: 'delete',
          recordId: eventId,
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
    },
    [commitUndoable, enqueueCloudOps, getCurrentUserRoleForCalendar, showToast]
  );

  const replaceEventsAtomic = useCallback(
    (nextEvents: ScheduleEvent[], historyLabel: string): string => {
      const prevEvents = stateRef.current.present.events;
      const { entryId } = commitUndoable(historyLabel, (prev) => ({
        ...prev,
        events: nextEvents
      }));

      const nowIso = new Date().toISOString();
      const prevById = new Map(prevEvents.map((e) => [e.id, e]));
      const nextById = new Map(nextEvents.map((e) => [e.id, e]));
      const ops: SyncQueueItem[] = [];

      for (const evt of nextEvents) {
        const old = prevById.get(evt.id);
        if (!old || old !== evt) {
          ops.push({
            id: generateUuidV4(),
            entity: 'events',
            operation: 'upsert',
            recordId: evt.id,
            payload: eventToRow(evt),
            queuedAt: nowIso,
            retryCount: 0
          });
        }
      }
      for (const old of prevEvents) {
        if (!nextById.has(old.id)) {
          ops.push({
            id: generateUuidV4(),
            entity: 'events',
            operation: 'delete',
            recordId: old.id,
            queuedAt: nowIso,
            retryCount: 0
          });
        }
      }
      if (ops.length > 0) {
        enqueueCloudOps(ops);
      }

      return entryId;
    },
    [commitUndoable, enqueueCloudOps]
  );

  const toggleEventSubtask = useCallback(
    (eventId: string, subtaskId: string) => {
      const target = stateRef.current.present.events.find((e) => e.id === eventId);
      if (!target) return;
      const nextSubtasks = target.subtasks.map((s) =>
        s.id === subtaskId ? { ...s, done: !s.done } : s
      );
      updateEvent(eventId, { subtasks: nextSubtasks }, '已更新子任務狀態');
    },
    [updateEvent]
  );

  const completeEventEarly = useCallback(
    (eventId: string, now: Date = new Date()): { releasedMinutes: number; entryId: string | null } => {
      const target = stateRef.current.present.events.find((e) => e.id === eventId);
      if (!target) return { releasedMinutes: 0, entryId: null };
      if (getCurrentUserRoleForCalendar(target.calendarId) === 'viewer') {
        showToast('您在此共享日曆為檢視者權限，無法變更行程狀態', { icon: 'lock' });
        return { releasedMinutes: 0, entryId: null };
      }

      const startMs = Date.parse(target.startAt);
      const endMs = Date.parse(target.endAt);
      const nowMs = now.getTime();
      const releasedMinutes =
        !Number.isNaN(startMs) && !Number.isNaN(endMs) && nowMs > startMs && nowMs < endMs
          ? Math.max(1, Math.round((endMs - nowMs) / 60000))
          : 0;

      const completedIso = now.toISOString();
      const updatedEvent: ScheduleEvent = {
        ...target,
        status: 'completed',
        completedAt: completedIso,
        releasedMinutes,
        updatedAt: completedIso
      };

      const label =
        releasedMinutes > 0
          ? `已完成行程，提前釋放 ${releasedMinutes} 分鐘空檔`
          : '已標記行程完成';

      const { entryId } = commitUndoable(
        label,
        (prev) => ({
          ...prev,
          events: prev.events.map((e) => (e.id === eventId ? updatedEvent : e))
        }),
        { icon: 'circle-check' }
      );

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'events',
          operation: 'upsert',
          recordId: updatedEvent.id,
          payload: eventToRow(updatedEvent),
          queuedAt: completedIso,
          retryCount: 0
        }
      ]);

      return { releasedMinutes, entryId };
    },
    [commitUndoable, enqueueCloudOps, getCurrentUserRoleForCalendar, showToast]
  );

  const toggleEventComplete = useCallback(
    (eventId: string, now: Date = new Date()) => {
      const target = stateRef.current.present.events.find((e) => e.id === eventId);
      if (!target) return;
      if (target.status === 'completed') {
        updateEvent(
          eventId,
          { status: 'scheduled', completedAt: null, releasedMinutes: 0 },
          '已重新開啟行程'
        );
      } else {
        completeEventEarly(eventId, now);
      }
    },
    [completeEventEarly, updateEvent]
  );

  // ==========================================================================
  // 2. Atomic Smart Scheduler Commit (F17 + F20)
  // ==========================================================================

  const applySmartProposals = useCallback(
    (proposals: ScheduleProposal[]): { appliedCount: number; entryId: string | null } => {
      const selected = proposals.filter((p) => p.selected);
      if (selected.length === 0) {
        return { appliedCount: 0, entryId: null };
      }

      const nowIso = new Date().toISOString();
      const uid = getActiveUserId();
      const defaultCalId = getDefaultWritableCalendar()?.id || generateUuidV4();
      const queueBatch: SyncQueueItem[] = [];
      let appliedCount = 0;

      const { entryId } = commitUndoable(
        `已套用 ${selected.length} 項智慧排程建議`,
        (prev) => {
          let nextEvents = [...prev.events];
          let nextTasks = [...prev.tasks];

          for (const prop of selected) {
            if (prop.action === 'schedule_task') {
              const task = nextTasks.find((t) => t.id === prop.targetId);
              if (!task) continue;
              const resolvedCalId =
                task.calendarId && getCurrentUserRoleForCalendar(task.calendarId) !== 'viewer'
                  ? task.calendarId
                  : defaultCalId;
              const newEvt: ScheduleEvent = {
                id: generateUuidV4(),
                calendarId: resolvedCalId,
                creatorId: uid,
                title: task.title,
                notes: task.notes,
                location: '',
                startAt: prop.proposedStartAt,
                endAt: prop.proposedEndAt,
                allDay: false,
                colorToken: 'sky',
                categoryTag: task.categoryTag || '工作',
                priority: task.priority,
                bufferBeforeMin: 0,
                bufferAfterMin: 0,
                isFlexible: true,
                status: 'scheduled',
                completedAt: null,
                recurrenceRule: null,
                subtasks: task.subtasks.map((s) => ({ ...s })),
                reminderMinutes: [
                  ...normalizeNotificationSettings(
                    stateRef.current.preferences.notificationSettings
                  ).defaultReminderMinutes
                ],
                externalUid: `mei-${generateUuidV4()}@meischedule.app`,
                createdAt: nowIso,
                updatedAt: nowIso
              };
              nextEvents.push(newEvt);
              const updatedTask: ScheduleTask = {
                ...task,
                scheduledEventId: newEvt.id,
                updatedAt: nowIso
              };
              nextTasks = nextTasks.map((t) => (t.id === task.id ? updatedTask : t));
              queueBatch.push(
                {
                  id: generateUuidV4(),
                  entity: 'events',
                  operation: 'upsert',
                  recordId: newEvt.id,
                  payload: eventToRow(newEvt),
                  queuedAt: nowIso,
                  retryCount: 0
                },
                {
                  id: generateUuidV4(),
                  entity: 'tasks',
                  operation: 'upsert',
                  recordId: updatedTask.id,
                  payload: taskToRow(updatedTask),
                  queuedAt: nowIso,
                  retryCount: 0
                }
              );
              appliedCount++;
            } else if (prop.action === 'reschedule_event') {
              const existing = nextEvents.find((e) => e.id === prop.targetId);
              // Defensive lock guard: NEVER move non-flexible events
              if (!existing || !existing.isFlexible) continue;
              const shifted: ScheduleEvent = {
                ...existing,
                startAt: prop.proposedStartAt,
                endAt: prop.proposedEndAt,
                updatedAt: nowIso
              };
              nextEvents = nextEvents.map((e) => (e.id === existing.id ? shifted : e));
              queueBatch.push({
                id: generateUuidV4(),
                entity: 'events',
                operation: 'upsert',
                recordId: shifted.id,
                payload: eventToRow(shifted),
                queuedAt: nowIso,
                retryCount: 0
              });
              appliedCount++;
            }
          }

          return {
            ...prev,
            events: nextEvents,
            tasks: nextTasks
          };
        },
        {
          icon: 'wand-sparkles',
          toastMessage: `已套用 ${selected.length} 項智慧排程建議`
        }
      );

      enqueueCloudOps(queueBatch);
      return { appliedCount, entryId };
    },
    [
      commitUndoable,
      enqueueCloudOps,
      getActiveUserId,
      getCurrentUserRoleForCalendar,
      getDefaultWritableCalendar
    ]
  );

  // ==========================================================================
  // 3. Task Inbox CRUD & Drag-to-Timeline
  // ==========================================================================

  const createTask = useCallback(
    (input: Partial<ScheduleTask> & { title: string }): ScheduleTask => {
      const nowIso = new Date().toISOString();
      const uid = getActiveUserId();
      const defaultCalId = getDefaultWritableCalendar()?.id ?? null;
      const newTask: ScheduleTask = {
        id: input.id || generateUuidV4(),
        userId: input.userId || uid,
        calendarId: input.calendarId ?? defaultCalId,
        scheduledEventId: input.scheduledEventId ?? null,
        title: sanitizeInputText(input.title).slice(0, 200) || '未命名待辦',
        notes: sanitizeInputText(input.notes || ''),
        estimatedMinutes: Math.max(15, input.estimatedMinutes || 30),
        priority: input.priority || 2,
        dueDate: input.dueDate ?? null,
        categoryTag: sanitizeInputText(input.categoryTag || '待辦').slice(0, 48) || '待辦',
        completed: Boolean(input.completed),
        subtasks: input.subtasks || [],
        sortOrder: input.sortOrder ?? stateRef.current.present.tasks.length,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      commitUndoable(`已新增待辦「${newTask.title}」`, (prev) => ({
        ...prev,
        tasks: [...prev.tasks, newTask]
      }), { icon: 'list-todo' });

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'tasks',
          operation: 'upsert',
          recordId: newTask.id,
          payload: taskToRow(newTask),
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
      return newTask;
    },
    [commitUndoable, enqueueCloudOps, getActiveUserId, getDefaultWritableCalendar]
  );

  const updateTask = useCallback(
    (taskId: string, updates: Partial<ScheduleTask>) => {
      const target = stateRef.current.present.tasks.find((t) => t.id === taskId);
      if (!target) return;
      const nowIso = new Date().toISOString();
      const updatedTask: ScheduleTask = {
        ...target,
        ...updates,
        title: updates.title !== undefined ? sanitizeInputText(updates.title).slice(0, 200) || target.title : target.title,
        notes: updates.notes !== undefined ? sanitizeInputText(updates.notes) : target.notes,
        updatedAt: nowIso
      };

      commitUndoable(`已更新待辦「${updatedTask.title}」`, (prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => (t.id === taskId ? updatedTask : t))
      }));

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'tasks',
          operation: 'upsert',
          recordId: updatedTask.id,
          payload: taskToRow(updatedTask),
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
    },
    [commitUndoable, enqueueCloudOps]
  );

  const toggleTaskComplete = useCallback(
    (taskId: string) => {
      const target = stateRef.current.present.tasks.find((t) => t.id === taskId);
      if (!target) return;
      updateTask(taskId, { completed: !target.completed });
    },
    [updateTask]
  );

  const deleteTask = useCallback(
    (taskId: string) => {
      const target = stateRef.current.present.tasks.find((t) => t.id === taskId);
      if (!target) return;
      const nowIso = new Date().toISOString();
      commitUndoable(`已刪除待辦「${target.title}」`, (prev) => ({
        ...prev,
        tasks: prev.tasks.filter((t) => t.id !== taskId)
      }), { icon: 'trash-2' });

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'tasks',
          operation: 'delete',
          recordId: taskId,
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
    },
    [commitUndoable, enqueueCloudOps]
  );

  const scheduleTaskToTimeBlock = useCallback(
    (taskId: string, startAt: string, endAt?: string, calendarId?: string): ScheduleEvent | null => {
      const task = stateRef.current.present.tasks.find((t) => t.id === taskId);
      if (!task) return null;
      const startMs = Date.parse(startAt);
      if (Number.isNaN(startMs)) return null;
      const resolvedEnd =
        endAt || new Date(startMs + Math.max(15, task.estimatedMinutes || 30) * 60000).toISOString();
      const nowIso = new Date().toISOString();
      const uid = getActiveUserId();
      const candidateCalId = calendarId || task.calendarId || undefined;
      const writableCalId =
        candidateCalId && getCurrentUserRoleForCalendar(candidateCalId) !== 'viewer'
          ? candidateCalId
          : getDefaultWritableCalendar()?.id || generateUuidV4();
      const newEvt: ScheduleEvent = {
        id: generateUuidV4(),
        calendarId: writableCalId,
        creatorId: uid,
        title: task.title,
        notes: task.notes,
        location: '',
        startAt,
        endAt: resolvedEnd,
        allDay: false,
        colorToken: 'sky',
        categoryTag: task.categoryTag || '工作',
        priority: task.priority,
        bufferBeforeMin: 0,
        bufferAfterMin: 0,
        isFlexible: true,
        status: 'scheduled',
        completedAt: null,
        recurrenceRule: null,
        subtasks: task.subtasks.map((s) => ({ ...s })),
        reminderMinutes: [
          ...normalizeNotificationSettings(
            stateRef.current.preferences.notificationSettings
          ).defaultReminderMinutes
        ],
        externalUid: `mei-${generateUuidV4()}@meischedule.app`,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      const updatedTask: ScheduleTask = { ...task, scheduledEventId: newEvt.id, updatedAt: nowIso };
      commitUndoable(`已將待辦「${task.title}」排入時間軸`, (prev) => ({
        ...prev,
        events: [...prev.events, newEvt],
        tasks: prev.tasks.map((t) => (t.id === taskId ? updatedTask : t))
      }), { icon: 'calendar-check' });

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'events',
          operation: 'upsert',
          recordId: newEvt.id,
          payload: eventToRow(newEvt),
          queuedAt: nowIso,
          retryCount: 0
        },
        {
          id: generateUuidV4(),
          entity: 'tasks',
          operation: 'upsert',
          recordId: updatedTask.id,
          payload: taskToRow(updatedTask),
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);

      return newEvt;
    },
    [
      commitUndoable,
      enqueueCloudOps,
      getActiveUserId,
      getCurrentUserRoleForCalendar,
      getDefaultWritableCalendar
    ]
  );

  // ==========================================================================
  // 4. Calendars, Calendar Sets & Shared Collaboration
  // ==========================================================================

  const createCalendar = useCallback(
    (input: Partial<Calendar> & { name: string }): Calendar => {
      const nowIso = new Date().toISOString();
      const uid = getActiveUserId();
      const displayName = stateRef.current.currentMember?.displayName || '我';
      // Shared calendars MUST be created via cloud-confirmed createSharedCalendar; never fabricate fake guest invite codes
      const allowShared = Boolean(input.isShared) && isValidUuid(uid);
      const id = input.id || generateUuidV4();
      const newCal: Calendar = {
        id,
        ownerId: input.ownerId || uid,
        name: sanitizeInputText(input.name).slice(0, 80) || '新行事曆',
        description: sanitizeInputText(input.description || ''),
        colorToken: input.colorToken || 'sky',
        icon: input.icon || (allowShared ? 'users' : 'calendar'),
        calendarSet: input.calendarSet || (allowShared ? 'shared' : 'personal'),
        isShared: allowShared,
        inviteCode: allowShared ? input.inviteCode || null : null,
        inviteExpiresAt: allowShared ? input.inviteExpiresAt || null : null,
        visible: true,
        members: input.members
          ? input.members.map((m) => ({ ...m, calendarId: m.calendarId || id }))
          : [
              {
                calendarId: id,
                userId: uid,
                displayName,
                role: 'owner',
                joinedAt: nowIso
              }
            ],
        createdAt: nowIso,
        updatedAt: nowIso
      };

      commitUndoable(`已建立行事曆「${newCal.name}」`, (prev) => ({
        ...prev,
        calendars: sortCalendarsForUser([...prev.calendars, newCal], uid)
      }), { icon: allowShared ? 'users' : 'calendar' });

      const ops: SyncQueueItem[] = [
        {
          id: generateUuidV4(),
          entity: 'calendars',
          operation: 'upsert',
          recordId: newCal.id,
          payload: calendarToRow(newCal),
          queuedAt: nowIso,
          retryCount: 0
        }
      ];
      if (allowShared && newCal.members?.[0]) {
        ops.push({
          id: generateUuidV4(),
          entity: 'calendar_members',
          operation: 'upsert',
          recordId: `${newCal.id}::${uid}`,
          payload: calendarMemberToRow(newCal.members[0]),
          queuedAt: nowIso,
          retryCount: 0
        });
      }
      enqueueCloudOps(ops);

      return newCal;
    },
    [commitUndoable, enqueueCloudOps, getActiveUserId]
  );

  const createSharedCalendar = useCallback(
    async (input: {
      name: string;
      description?: string;
      colorToken?: ColorToken;
      validDays?: number;
    }): Promise<{ success: boolean; calendar?: Calendar; error?: string; requireAuth?: boolean }> => {
      const member = stateRef.current.currentMember;
      if (!member || !isValidUuid(member.uid)) {
        const msg = '請先登入咩創意雲端會員帳號，才能建立多人共享日曆。';
        showToast(msg, { icon: 'shield-check' });
        return { success: false, requireAuth: true, error: msg };
      }

      const cleanName = sanitizeInputText(input.name).slice(0, 80);
      if (!cleanName) {
        return { success: false, error: '請輸入共享日曆名稱' };
      }

      const remote = await createSharedCalendarRemote(
        {
          ownerId: member.uid,
          name: cleanName,
          description: sanitizeInputText(input.description || '') || '多人協作共享日曆',
          colorToken: input.colorToken || 'violet',
          icon: 'users',
          validDays: input.validDays ?? 7
        },
        member.displayName || '擁有者'
      );

      if (!remote.success || !remote.calendar) {
        const errMsg = remote.error || '建立雲端共享日曆失敗，請稍後再試。';
        showToast(errMsg, { icon: 'circle-alert', durationMs: 4800 });
        return { success: false, error: errMsg };
      }

      const created = remote.calendar;
      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        calendars: sortCalendarsForUser(
          [...stateRef.current.present.calendars.filter((c) => c.id !== created.id), created],
          member.uid
        )
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);
      showToast(`已建立共享日曆「${created.name}」，邀請碼：${created.inviteCode}`, {
        icon: 'users'
      });
      return { success: true, calendar: created };
    },
    [persistSnapshot, showToast]
  );

  const updateCalendar = useCallback(
    (calendarId: string, updates: Partial<Calendar>) => {
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target) return;
      if (getCurrentUserRoleForCalendar(calendarId) !== 'owner') {
        showToast('僅行事曆擁有者可修改日曆設定', { icon: 'lock' });
        return;
      }
      const nowIso = new Date().toISOString();
      const updated: Calendar = {
        ...target,
        ...updates,
        name: updates.name !== undefined ? sanitizeInputText(updates.name).slice(0, 80) || target.name : target.name,
        updatedAt: nowIso
      };
      commitUndoable(`已更新行事曆「${updated.name}」`, (prev) => ({
        ...prev,
        calendars: prev.calendars.map((c) => (c.id === calendarId ? updated : c))
      }));
      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'calendars',
          operation: 'upsert',
          recordId: updated.id,
          payload: calendarToRow(updated),
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
    },
    [commitUndoable, enqueueCloudOps, getCurrentUserRoleForCalendar, showToast]
  );

  const deleteCalendar = useCallback(
    (calendarId: string): boolean => {
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target) return false;
      if (getCurrentUserRoleForCalendar(calendarId) !== 'owner') {
        showToast('僅行事曆擁有者可刪除此行事曆', { icon: 'lock' });
        return false;
      }
      const remainingPersonal = stateRef.current.present.calendars.filter(
        (c) => c.id !== calendarId && !c.isShared
      );
      if (!target.isShared && remainingPersonal.length === 0) {
        showToast('至少需保留一個個人行事曆', { icon: 'circle-alert' });
        return false;
      }
      const nowIso = new Date().toISOString();
      const removedEventIds = new Set(
        stateRef.current.present.events.filter((e) => e.calendarId === calendarId).map((e) => e.id)
      );

      commitUndoable(`已刪除行事曆「${target.name}」`, (prev) => ({
        ...prev,
        calendars: prev.calendars.filter((c) => c.id !== calendarId),
        events: prev.events.filter((e) => e.calendarId !== calendarId),
        comments: prev.comments.filter((c) => !removedEventIds.has(c.eventId)),
        tasks: prev.tasks.map((t) => {
          const unlinkCal = t.calendarId === calendarId;
          const unlinkEvt = Boolean(t.scheduledEventId && removedEventIds.has(t.scheduledEventId));
          if (!unlinkCal && !unlinkEvt) return t;
          return {
            ...t,
            calendarId: unlinkCal ? null : t.calendarId,
            scheduledEventId: unlinkEvt ? null : t.scheduledEventId,
            updatedAt: nowIso
          };
        })
      }), { icon: 'trash-2' });

      if (stateRef.current.selectedEventId && removedEventIds.has(stateRef.current.selectedEventId)) {
        dispatch({ type: 'SELECT_EVENT', eventId: null });
      }

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'calendars',
          operation: 'delete',
          recordId: calendarId,
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
      return true;
    },
    [commitUndoable, enqueueCloudOps, getCurrentUserRoleForCalendar, showToast]
  );

  const toggleCalendarVisibility = useCallback(
    (calendarId: string) => {
      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        calendars: stateRef.current.present.calendars.map((c) =>
          c.id === calendarId ? { ...c, visible: c.visible === false ? true : false } : c
        )
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);
    },
    [persistSnapshot]
  );

  const writeThemeBootCache = useCallback(
    (designTheme: DesignTheme, colorMode: ColorMode, resolvedColorMode: 'light' | 'dark') => {
      try {
        window.localStorage?.setItem(
          THEME_BOOT_STORAGE_KEY,
          JSON.stringify({ designTheme, colorMode, resolvedColorMode })
        );
      } catch {
        // Ignore storage restrictions
      }
    },
    []
  );

  const updatePreferences = useCallback(
    (updates: Partial<UserPreferences>) => {
      const nowIso = new Date().toISOString();
      const nextPrefs: UserPreferences = {
        ...getEffectivePreferences(),
        ...updates,
        updatedAt: nowIso
      };

      const hasNonVisualUpdates = Object.keys(updates).some(
        (key) => key !== 'colorMode' && key !== 'designTheme'
      );
      const nextTheme: DesignTheme = nextPrefs.designTheme || 'sky-glass';
      const nextColorMode: ColorMode = nextPrefs.colorMode || 'system';
      const nextResolvedMode = computeResolvedColorMode(nextColorMode);

      const curVisual = visualThemeRef.current;
      const colorModeChanged = curVisual.resolvedColorMode !== nextResolvedMode;
      const themeChanged = curVisual.designTheme !== nextTheme;
      const colorPrefChanged = curVisual.colorMode !== nextColorMode;

      const persistAndSyncPrefs = () => {
        writeThemeBootCache(nextTheme, nextColorMode, nextResolvedMode);
        void localStore.savePreferences(nextPrefs, { broadcast: true });
        enqueueCloudOps([
          {
            id: generateUuidV4(),
            entity: 'preferences',
            operation: 'upsert',
            recordId: nextPrefs.userId,
            payload: preferencesToRow(nextPrefs),
            queuedAt: nowIso,
            retryCount: 0
          }
        ]);
      };

      if (!stateRef.current.hydrated) {
        prefsMutatedBeforeHydrateRef.current = true;
      }

      if (hasNonVisualUpdates) {
        dispatch({ type: 'SET_PREFERENCES', preferences: nextPrefs });
      }

      if (!colorModeChanged && !themeChanged && !colorPrefChanged) {
        persistAndSyncPrefs();
        return;
      }

      const nextVisual: VisualThemeContextValue = {
        designTheme: nextTheme,
        colorMode: nextColorMode,
        resolvedColorMode: nextResolvedMode
      };
      visualThemeRef.current = nextVisual;

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

      const doc =
        typeof document !== 'undefined'
          ? (document as Document & {
              startViewTransition?: (cb: () => void) => ViewTransitionLike;
            })
          : null;

      const canUseViewTransition =
        Boolean(colorModeChanged || themeChanged) &&
        !isTestRuntime() &&
        !prefersReducedMotion &&
        Boolean(doc && typeof doc.startViewTransition === 'function');

      if (canUseViewTransition && doc && doc.startViewTransition) {
        if (deferredPersistTimerRef.current) {
          clearTimeout(deferredPersistTimerRef.current);
          deferredPersistTimerRef.current = null;
        }
        if (themeTransitionTimerRef.current) {
          clearTimeout(themeTransitionTimerRef.current);
          themeTransitionTimerRef.current = null;
        }
        try {
          activeViewTransitionRef.current?.skipTransition?.();
        } catch {
          // Ignore skip errors from already-settled transitions
        }

        const seq = ++transitionSeqRef.current;
        const html = doc.documentElement;
        const kind: 'color-mode' | 'theme' = colorModeChanged ? 'color-mode' : 'theme';

        // Mark prevVisualRef before updating React state so the fallback CSS effect does not double-fire
        prevVisualRef.current = {
          initialized: true,
          designTheme: nextTheme,
          resolvedColorMode: nextResolvedMode
        };

        html.classList.remove('theme-transitioning', 'color-mode-transitioning');
        html.dataset.vtKind = kind;

        const vt = doc.startViewTransition(() => {
          html.classList.add('vt-active');
          html.setAttribute('data-design-theme', nextTheme);
          html.classList.toggle('dark', nextResolvedMode === 'dark');
          applyThemeMetaSync(nextResolvedMode, nextTheme);
          try {
            flushSync(() => {
              setVisualTheme(nextVisual);
            });
          } catch {
            setVisualTheme(nextVisual);
          }
        });

        activeViewTransitionRef.current = vt;

        // Write tiny boot cache once GPU snapshots are locked in (zero impact on Frame 0)
        void vt.ready?.then(
          () => {
            if (transitionSeqRef.current === seq) {
              writeThemeBootCache(nextTheme, nextColorMode, nextResolvedMode);
            }
          },
          () => {}
        );

        const finishTransition = () => {
          if (transitionSeqRef.current !== seq) return;
          html.classList.remove('vt-active');
          delete html.dataset.vtKind;
          activeViewTransitionRef.current = null;
          if (pendingToastArgsRef.current) {
            const [msg, iconOrOpts, extraOpts] = pendingToastArgsRef.current;
            pendingToastArgsRef.current = null;
            showToastImmediate(msg, iconOrOpts, extraOpts);
          }
          // Defer IndexedDB + cloud sync to an idle slice after the final frame paints
          const scheduleIdle =
            typeof window !== 'undefined' &&
            typeof (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
              .requestIdleCallback === 'function'
              ? (cb: () => void) =>
                  (
                    window as Window & {
                      requestIdleCallback: (fn: () => void, opts?: { timeout: number }) => number;
                    }
                  ).requestIdleCallback(cb, { timeout: 250 })
              : (cb: () => void) => setTimeout(cb, 60);
          scheduleIdle(() => {
            if (transitionSeqRef.current !== seq) return;
            persistAndSyncPrefs();
            void syncNativeStatusBar(nextResolvedMode, nextTheme);
          });
        };

        if (vt.finished) {
          void vt.finished.then(finishTransition, finishTransition);
        } else {
          deferredPersistTimerRef.current = setTimeout(finishTransition, 360);
        }
        return;
      }

      // Fallback path (older mobile Safari/WebViews, Firefox, reduced-motion, or jsdom test runtime)
      setVisualTheme(nextVisual);

      if (isTestRuntime() || (!colorModeChanged && !themeChanged)) {
        persistAndSyncPrefs();
      } else {
        if (deferredPersistTimerRef.current) {
          clearTimeout(deferredPersistTimerRef.current);
        }
        const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
        const delayMs = colorModeChanged
          ? isMobile
            ? MOBILE_COLOR_MODE_TRANSITION_MS + 60
            : COLOR_MODE_TRANSITION_MS + 60
          : isMobile
            ? MOBILE_THEME_TRANSITION_MS + 60
            : THEME_TRANSITION_MS + 60;
        writeThemeBootCache(nextTheme, nextColorMode, nextResolvedMode);
        deferredPersistTimerRef.current = setTimeout(() => {
          deferredPersistTimerRef.current = null;
          persistAndSyncPrefs();
        }, delayMs);
      }
    },
    [enqueueCloudOps, getEffectivePreferences, showToastImmediate, writeThemeBootCache]
  );

  const setActiveCalendarSet = useCallback(
    (setId: CalendarSetId) => {
      updatePreferences({ activeCalendarSet: setId });
    },
    [updatePreferences]
  );

  const removeSharedCalendarLocally = useCallback(
    (calendarId: string) => {
      const prev = stateRef.current.present;
      const uid = getActiveUserId();
      const nowIso = new Date().toISOString();
      const removedEventIds = new Set(
        prev.events.filter((e) => e.calendarId === calendarId).map((e) => e.id)
      );
      let nextCalendars = prev.calendars.filter((c) => c.id !== calendarId);
      if (!nextCalendars.some((c) => !c.isShared)) {
        nextCalendars = [
          createCleanPersonalCalendar(uid, stateRef.current.currentMember?.displayName),
          ...nextCalendars
        ];
      }
      const nextSnapshot: ScheduleDataSnapshot = {
        ...prev,
        calendars: sortCalendarsForUser(nextCalendars, uid),
        events: prev.events.filter((e) => e.calendarId !== calendarId),
        comments: prev.comments.filter((c) => !removedEventIds.has(c.eventId)),
        tasks: prev.tasks.map((t) => {
          const unlinkCal = t.calendarId === calendarId;
          const unlinkEvt = Boolean(t.scheduledEventId && removedEventIds.has(t.scheduledEventId));
          if (!unlinkCal && !unlinkEvt) return t;
          return {
            ...t,
            calendarId: unlinkCal ? null : t.calendarId,
            scheduledEventId: unlinkEvt ? null : t.scheduledEventId,
            updatedAt: nowIso
          };
        })
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);
      if (stateRef.current.selectedEventId && removedEventIds.has(stateRef.current.selectedEventId)) {
        dispatch({ type: 'SELECT_EVENT', eventId: null });
      }
    },
    [getActiveUserId, persistSnapshot]
  );

  const refreshSharedCalendars = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    const member = stateRef.current.currentMember;
    if (!member || !isValidUuid(member.uid)) {
      return { success: false, error: '尚未登入雲端會員' };
    }

    const res = await fetchSharedCalendarsSnapshotRemote(member.uid);
    if (!res.success) {
      return { success: false, error: res.error || '重新整理共享日曆失敗' };
    }

    const prev = stateRef.current.present;
    const visibilityById = new Map(prev.calendars.map((c) => [c.id, c.visible !== false]));
    const personalCalendars = prev.calendars.filter((c) => !c.isShared);
    const freshSharedCalendars = res.calendars.map((c) => ({
      ...c,
      visible: visibilityById.has(c.id) ? visibilityById.get(c.id)! : true
    }));

    const nextCalendars = sortCalendarsForUser(
      [...personalCalendars, ...freshSharedCalendars],
      member.uid
    );
    const personalCalIdSet = new Set(personalCalendars.map((c) => c.id));
    const validCalIdSet = new Set(nextCalendars.map((c) => c.id));

    const keptPersonalEvents = prev.events.filter((e) => personalCalIdSet.has(e.calendarId));
    const mergedEventMap = new Map<string, ScheduleEvent>();
    for (const evt of keptPersonalEvents) mergedEventMap.set(evt.id, evt);
    for (const evt of res.events) mergedEventMap.set(evt.id, evt);
    const nextEvents = Array.from(mergedEventMap.values());
    const validEventIdSet = new Set(nextEvents.map((e) => e.id));
    const personalEventIdSet = new Set(keptPersonalEvents.map((e) => e.id));

    const mergedCommentMap = new Map<string, EventComment>();
    for (const c of prev.comments) {
      if (personalEventIdSet.has(c.eventId)) {
        mergedCommentMap.set(c.id, c);
      }
    }
    for (const c of res.comments) {
      if (validEventIdSet.has(c.eventId)) {
        mergedCommentMap.set(c.id, c);
      }
    }
    const nextComments = Array.from(mergedCommentMap.values()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );

    const nowIso = new Date().toISOString();
    const nextTasks = prev.tasks.map((t) => {
      const invalidCal = Boolean(t.calendarId && !validCalIdSet.has(t.calendarId));
      const invalidEvt = Boolean(t.scheduledEventId && !validEventIdSet.has(t.scheduledEventId));
      if (!invalidCal && !invalidEvt) return t;
      return {
        ...t,
        calendarId: invalidCal ? null : t.calendarId,
        scheduledEventId: invalidEvt ? null : t.scheduledEventId,
        updatedAt: nowIso
      };
    });

    const nextSnapshot: ScheduleDataSnapshot = {
      ...prev,
      calendars: nextCalendars,
      events: nextEvents,
      comments: nextComments,
      tasks: nextTasks
    };
    dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
    persistSnapshot(nextSnapshot);

    if (stateRef.current.selectedEventId && !validEventIdSet.has(stateRef.current.selectedEventId)) {
      dispatch({ type: 'SELECT_EVENT', eventId: null });
    }
    return { success: true };
  }, [persistSnapshot]);

  const joinSharedCalendar = useCallback(
    async (inviteCode: string): Promise<{
      success: boolean;
      calendar?: Calendar;
      alreadyOwner?: boolean;
      requireAuth?: boolean;
      error?: string;
    }> => {
      const member = stateRef.current.currentMember;
      if (!member || !isValidUuid(member.uid)) {
        const msg = '請先登入咩創意雲端會員帳號，才能透過邀請碼加入共享日曆。';
        showToast(msg, { icon: 'shield-check' });
        return { success: false, requireAuth: true, error: msg };
      }

      const cleanCode = inviteCode.trim().toUpperCase();
      if (!cleanCode || cleanCode.length < 6) {
        const msg = '請輸入完整的 6–8 碼共享日曆邀請碼';
        showToast(msg, { icon: 'circle-alert' });
        return { success: false, error: msg };
      }

      const existingLocal = stateRef.current.present.calendars.find(
        (c) => c.isShared && c.inviteCode?.toUpperCase() === cleanCode
      );
      if (existingLocal) {
        const isOwner = existingLocal.ownerId === member.uid;
        showToast(
          isOwner
            ? `您已是共享日曆「${existingLocal.name}」的擁有者`
            : `您已在共享日曆「${existingLocal.name}」中`,
          { icon: 'users' }
        );
        return { success: true, calendar: existingLocal, alreadyOwner: isOwner };
      }

      const displayName = member.displayName || '協作成員';
      const remote = await joinSharedCalendarRemote(cleanCode, displayName, undefined, member.uid);
      if (remote.mode !== 'cloud') {
        const offlineMsg = '目前無法連線至雲端共享服務，請確認網路連線後再試。';
        showToast(offlineMsg, { icon: 'wifi-off' });
        return { success: false, error: offlineMsg };
      }

      if (remote.error || !remote.calendar) {
        const errMsg =
          remote.error || `邀請碼「${cleanCode}」不存在或已過期，請確認後再試。`;
        showToast(errMsg, { icon: 'circle-alert' });
        return { success: false, error: errMsg };
      }

      const joinedCal = remote.calendar;
      const prev = stateRef.current.present;
      const exists = prev.calendars.some((c) => c.id === joinedCal.id);
      const mergedCalendars = sortCalendarsForUser(
        exists
          ? prev.calendars.map((c) => (c.id === joinedCal.id ? joinedCal : c))
          : [...prev.calendars, joinedCal],
        member.uid
      );

      const mergedEventMap = new Map<string, ScheduleEvent>();
      for (const evt of prev.events) mergedEventMap.set(evt.id, evt);
      for (const evt of remote.events) mergedEventMap.set(evt.id, evt);

      const mergedCommentMap = new Map<string, EventComment>();
      for (const cmt of prev.comments) mergedCommentMap.set(cmt.id, cmt);
      for (const cmt of remote.comments) mergedCommentMap.set(cmt.id, cmt);
      const mergedComments = Array.from(mergedCommentMap.values()).sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
      );

      const nextSnapshot: ScheduleDataSnapshot = {
        ...prev,
        calendars: mergedCalendars,
        events: Array.from(mergedEventMap.values()),
        comments: mergedComments
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);

      showToast(
        remote.alreadyOwner
          ? `您已是共享日曆「${joinedCal.name}」的擁有者`
          : `已加入共享日曆「${joinedCal.name}」`,
        { icon: 'users' }
      );
      return { success: true, calendar: joinedCal, alreadyOwner: remote.alreadyOwner };
    },
    [persistSnapshot, showToast]
  );

  const rotateCalendarInviteCode = useCallback(
    async (
      calendarId: string,
      validDays = 7
    ): Promise<{ success: boolean; inviteCode?: string; inviteExpiresAt?: string; error?: string }> => {
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target || !target.isShared) {
        return { success: false, error: '找不到指定的共享日曆' };
      }
      if (getCurrentUserRoleForCalendar(calendarId) !== 'owner') {
        const msg = '僅共享日曆擁有者可輪替邀請碼';
        showToast(msg, { icon: 'lock' });
        return { success: false, error: msg };
      }

      const member = stateRef.current.currentMember;
      if (!member || !isValidUuid(member.uid)) {
        const msg = '請先登入咩創意雲端會員帳號後再輪替邀請碼';
        showToast(msg, { icon: 'shield-check' });
        return { success: false, error: msg };
      }

      const remote = await rotateSharedInviteCodeRemote(calendarId, validDays);
      if (remote.mode !== 'cloud' || remote.error || !remote.inviteCode) {
        const errMsg =
          remote.error || '目前無法連線至雲端輪替邀請碼，請確認網路連線後再試。';
        showToast(errMsg, { icon: 'circle-alert' });
        return { success: false, error: errMsg };
      }

      // Update local state silently — NEVER call updateCalendar (DB already updated by RPC).
      // Keep server-authoritative updatedAt (or existing updatedAt) so subsequent LWW cloud merges
      // never treat a client-clock bump as newer than the DB row and trigger a redundant upsert.
      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        calendars: stateRef.current.present.calendars.map((c) =>
          c.id === calendarId
            ? {
                ...c,
                inviteCode: remote.inviteCode,
                inviteExpiresAt: remote.inviteExpiresAt,
                updatedAt: remote.updatedAt || c.updatedAt
              }
            : c
        )
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);
      showToast(`已更新 8 碼共享邀請碼：${remote.inviteCode}（${validDays} 天有效）`, {
        icon: 'refresh-cw'
      });
      return {
        success: true,
        inviteCode: remote.inviteCode,
        inviteExpiresAt: remote.inviteExpiresAt || undefined
      };
    },
    [getCurrentUserRoleForCalendar, persistSnapshot, showToast]
  );

  const leaveSharedCalendar = useCallback(
    async (calendarId: string): Promise<{ success: boolean; error?: string }> => {
      const member = stateRef.current.currentMember;
      if (!member || !isValidUuid(member.uid)) {
        const msg = '請先登入咩創意雲端會員帳號後再操作';
        showToast(msg, { icon: 'shield-check' });
        return { success: false, error: msg };
      }
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target || !target.isShared) {
        return { success: false, error: '找不到指定的共享日曆' };
      }
      if (target.ownerId === member.uid || getCurrentUserRoleForCalendar(calendarId) === 'owner') {
        const msg = '擁有者無法退出自己建立的共享群組，若要停用請選擇刪除群組。';
        showToast(msg, { icon: 'lock' });
        return { success: false, error: msg };
      }

      const res = await leaveSharedCalendarRemote(calendarId, member.uid);
      if (!res.success) {
        const errMsg = res.error || '退出共享日曆失敗，請稍後再試。';
        showToast(errMsg, { icon: 'circle-alert' });
        return { success: false, error: errMsg };
      }

      removeSharedCalendarLocally(calendarId);
      showToast(`已退出共享日曆「${target.name}」`, { icon: 'log-out' });
      return { success: true };
    },
    [getCurrentUserRoleForCalendar, removeSharedCalendarLocally, showToast]
  );

  const deleteSharedCalendar = useCallback(
    async (calendarId: string): Promise<{ success: boolean; error?: string }> => {
      const member = stateRef.current.currentMember;
      if (!member || !isValidUuid(member.uid)) {
        const msg = '請先登入咩創意雲端會員帳號後再操作';
        showToast(msg, { icon: 'shield-check' });
        return { success: false, error: msg };
      }
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target || !target.isShared) {
        return { success: false, error: '找不到指定的共享日曆' };
      }
      if (target.ownerId !== member.uid || getCurrentUserRoleForCalendar(calendarId) !== 'owner') {
        const msg = '僅共享日曆擁有者可刪除整個共享群組';
        showToast(msg, { icon: 'lock' });
        return { success: false, error: msg };
      }

      const res = await deleteSharedCalendarRemote(calendarId, member.uid);
      if (!res.success) {
        const errMsg = res.error || '刪除共享日曆失敗，請稍後再試。';
        showToast(errMsg, { icon: 'circle-alert' });
        return { success: false, error: errMsg };
      }

      removeSharedCalendarLocally(calendarId);
      showToast(`已刪除共享日曆「${target.name}」`, { icon: 'trash-2' });
      return { success: true };
    },
    [getCurrentUserRoleForCalendar, removeSharedCalendarLocally, showToast]
  );

  const updateCalendarMemberRole = useCallback(
    (calendarId: string, userId: string, role: CalendarRole) => {
      if (role === 'owner') return;
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target) return;
      if (getCurrentUserRoleForCalendar(calendarId) !== 'owner') {
        showToast('僅共享日曆擁有者可變更成員權限', { icon: 'lock' });
        return;
      }
      const member = (target.members || []).find((m) => m.userId === userId);
      if (!member || member.role === 'owner' || member.userId === target.ownerId) return;

      const nowIso = new Date().toISOString();
      const updatedMember = { ...member, role };
      const nextMembers = (target.members || []).map((m) =>
        m.userId === userId ? updatedMember : m
      );

      // Update members silently without triggering redundant mei_schedule_calendars upsert
      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        calendars: stateRef.current.present.calendars.map((c) =>
          c.id === calendarId ? { ...c, members: nextMembers, updatedAt: nowIso } : c
        )
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);
      showToast(
        `已將「${member.displayName}」權限調整為${role === 'editor' ? '可編輯與留言' : '僅檢視與留言'}`,
        { icon: 'user-check' }
      );

      const authMember = stateRef.current.currentMember;
      if (authMember && isValidUuid(authMember.uid) && isValidUuid(calendarId) && isValidUuid(userId)) {
        void updateSharedCalendarMemberRoleRemote(calendarId, userId, role).then((res) => {
          if (!res.success) {
            enqueueCloudOps([
              {
                id: generateUuidV4(),
                entity: 'calendar_members',
                operation: 'upsert',
                recordId: `${calendarId}::${userId}`,
                payload: calendarMemberToRow(updatedMember),
                queuedAt: nowIso,
                retryCount: 0
              }
            ]);
          }
        });
      }
    },
    [enqueueCloudOps, getCurrentUserRoleForCalendar, persistSnapshot, showToast]
  );

  const removeCalendarMember = useCallback(
    (calendarId: string, memberUserId: string): boolean => {
      const target = stateRef.current.present.calendars.find((c) => c.id === calendarId);
      if (!target) return false;

      const member = (target.members || []).find((m) => m.userId === memberUserId);
      if (!member) return false;

      if (member.role === 'owner' || target.ownerId === memberUserId) {
        showToast('無法移除共享日曆擁有者', { icon: 'lock' });
        return false;
      }

      const activeUserId = getActiveUserId();
      const myRole = getCurrentUserRoleForCalendar(calendarId);
      if (myRole !== 'owner' && memberUserId !== activeUserId) {
        showToast('僅共享日曆擁有者可移除成員', { icon: 'lock' });
        return false;
      }

      // If a non-owner removes themselves, cleanly leave and purge the shared calendar locally
      if (memberUserId === activeUserId && myRole !== 'owner') {
        void leaveSharedCalendar(calendarId);
        return true;
      }

      const nowIso = new Date().toISOString();
      const nextMembers = (target.members || []).filter((m) => m.userId !== memberUserId);

      commitUndoable(
        `已移除成員「${member.displayName}」`,
        (prev) => ({
          ...prev,
          calendars: prev.calendars.map((c) =>
            c.id === calendarId ? { ...c, members: nextMembers, updatedAt: nowIso } : c
          )
        }),
        { icon: 'user-minus' }
      );

      if (isValidUuid(calendarId) && isValidUuid(memberUserId)) {
        enqueueCloudOps([
          {
            id: generateUuidV4(),
            entity: 'calendar_members',
            operation: 'delete',
            recordId: `${calendarId}::${memberUserId}`,
            payload: { calendar_id: calendarId, user_id: memberUserId },
            queuedAt: nowIso,
            retryCount: 0
          }
        ]);
      }

      return true;
    },
    [
      commitUndoable,
      enqueueCloudOps,
      getActiveUserId,
      getCurrentUserRoleForCalendar,
      leaveSharedCalendar,
      showToast
    ]
  );

  // ==========================================================================
  // 5. Per-Event Comments & Focus Pomodoro Sessions
  // ==========================================================================

  const addEventComment = useCallback(
    (eventId: string, body: string): EventComment | null => {
      const evt = stateRef.current.present.events.find((e) => e.id === eventId);
      if (!evt) return null;
      const cleanBody = sanitizeInputText(body);
      if (!cleanBody) return null;

      const nowIso = new Date().toISOString();
      const comment: EventComment = {
        id: generateUuidV4(),
        eventId,
        authorId: getActiveUserId(),
        authorName: stateRef.current.currentMember?.displayName || '本機使用者',
        body: cleanBody,
        createdAt: nowIso
      };

      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        comments: [...stateRef.current.present.comments, comment]
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);

      const authMember = stateRef.current.currentMember;
      if (authMember && isValidUuid(authMember.uid)) {
        void addEventCommentRemote(comment).then((res) => {
          if (res.success) return;
          if (res.rlsDenied) {
            const reverted: ScheduleDataSnapshot = {
              ...stateRef.current.present,
              comments: stateRef.current.present.comments.filter((c) => c.id !== comment.id)
            };
            dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: reverted });
            persistSnapshot(reverted);
            showToast(
              res.error ||
                '雲端資料庫尚未開放檢視者留言權限，請執行最新遷移腳本後再試。',
              { icon: 'circle-alert', durationMs: 5200 }
            );
            return;
          }
          enqueueCloudOps([
            {
              id: generateUuidV4(),
              entity: 'event_comments',
              operation: 'upsert',
              recordId: comment.id,
              payload: commentToRow(comment),
              queuedAt: nowIso,
              retryCount: 0
            }
          ]);
        });
      }
      return comment;
    },
    [enqueueCloudOps, getActiveUserId, persistSnapshot, showToast]
  );

  const updateEventComment = useCallback(
    (commentId: string, body: string): EventComment | null => {
      const target = stateRef.current.present.comments.find((c) => c.id === commentId);
      if (!target) return null;
      if (target.authorId !== getActiveUserId()) {
        showToast('僅留言作者可編輯自己的留言', { icon: 'lock' });
        return null;
      }
      const cleanBody = sanitizeInputText(body);
      if (!cleanBody) return null;

      const updated: EventComment = { ...target, body: cleanBody };
      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        comments: stateRef.current.present.comments.map((c) => (c.id === commentId ? updated : c))
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'event_comments',
          operation: 'upsert',
          recordId: updated.id,
          payload: commentToRow(updated),
          queuedAt: new Date().toISOString(),
          retryCount: 0
        }
      ]);
      return updated;
    },
    [enqueueCloudOps, getActiveUserId, persistSnapshot, showToast]
  );

  const deleteEventComment = useCallback(
    (commentId: string): boolean => {
      const target = stateRef.current.present.comments.find((c) => c.id === commentId);
      if (!target) return false;
      const evt = stateRef.current.present.events.find((e) => e.id === target.eventId);
      const activeUserId = getActiveUserId();
      const isAuthor = target.authorId === activeUserId;
      const isCalendarOwner = evt ? getCurrentUserRoleForCalendar(evt.calendarId) === 'owner' : false;
      if (!isAuthor && !isCalendarOwner) {
        showToast('僅留言作者或共享日曆擁有者可刪除此留言', { icon: 'lock' });
        return false;
      }

      const nowIso = new Date().toISOString();
      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        comments: stateRef.current.present.comments.filter((c) => c.id !== commentId)
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);
      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'event_comments',
          operation: 'delete',
          recordId: commentId,
          queuedAt: nowIso,
          retryCount: 0
        }
      ]);
      return true;
    },
    [enqueueCloudOps, getActiveUserId, getCurrentUserRoleForCalendar, persistSnapshot, showToast]
  );

  const recordFocusSession = useCallback(
    (input: Omit<FocusSession, 'id' | 'userId'>): FocusSession => {
      const session: FocusSession = {
        ...input,
        id: generateUuidV4(),
        userId: getActiveUserId(),
        actualMinutes: Math.max(1, Math.round(input.actualMinutes))
      };

      const nextSnapshot: ScheduleDataSnapshot = {
        ...stateRef.current.present,
        focusSessions: [session, ...stateRef.current.present.focusSessions]
      };
      dispatch({ type: 'REPLACE_SNAPSHOT_SILENT', snapshot: nextSnapshot });
      persistSnapshot(nextSnapshot);

      enqueueCloudOps([
        {
          id: generateUuidV4(),
          entity: 'focus_sessions',
          operation: 'upsert',
          recordId: session.id,
          payload: focusSessionToRow(session),
          queuedAt: new Date().toISOString(),
          retryCount: 0
        }
      ]);

      showToast(`已紀錄 ${session.actualMinutes} 分鐘專注時段`, { icon: 'timer' });
      return session;
    },
    [enqueueCloudOps, getActiveUserId, persistSnapshot, showToast]
  );

  // ==========================================================================
  // 6. Cloud Sync Trigger & Navigation Helpers
  // ==========================================================================

  const triggerCloudSync = useCallback(async () => {
    const member = stateRef.current.currentMember;
    if (!member || !isValidUuid(member.uid)) {
      dispatch({
        type: 'SET_SYNC_STATE',
        syncStatus: 'local-only',
        syncStatusMessage: ''
      });
      return;
    }

    dispatch({ type: 'SET_SYNC_STATE', syncStatus: 'syncing', syncStatusMessage: '正在同步雲端排程...' });
    const res = await mergeLocalAndCloudOnSignIn(
      member.uid,
      stateRef.current.present,
      getEffectivePreferences(),
      stateRef.current.syncQueue
    );

    dispatch({
      type: 'REPLACE_SNAPSHOT_SILENT',
      snapshot: res.mergedSnapshot,
      preferences: res.mergedPreferences
    });
    syncVisualThemeState(res.mergedPreferences);
    dispatch({
      type: 'SET_SYNC_STATE',
      syncStatus: res.status,
      syncStatusMessage: res.statusMessage,
      lastSyncedAt: res.lastSyncedAt,
      syncQueue: res.remainingQueue
    });

    await localStore.saveSnapshot(res.mergedSnapshot, { broadcast: false });
    await localStore.savePreferences(res.mergedPreferences, { broadcast: false });
    await localStore.saveSyncQueue(res.remainingQueue);
    await localStore.setLastSyncedAt(res.lastSyncedAt);
    await localStore.setActiveOwnerId(member.uid);
    activeOwnerIdRef.current = member.uid;
  }, [getEffectivePreferences, syncVisualThemeState]);

  const handleMemberTransition = useCallback(
    (member: MemberProfile | null) => {
      const prevOwnerId = activeOwnerIdRef.current || stateRef.current.currentMember?.uid || 'local-guest';
      const nextOwnerId = member?.uid || 'local-guest';

      // Case 1: Signed out (UserA -> null) -> purge UserA local data, undo stack & syncQueue cleanly
      if (!member) {
        dispatch({ type: 'SET_MEMBER', member: null });
        if (prevOwnerId !== 'local-guest') {
          const curPrefs = getEffectivePreferences();
          const cleanGuest = createCleanInitialScheduleState('local-guest');
          const guestPrefs: UserPreferences = {
            ...curPrefs,
            userId: 'local-guest',
            activeCalendarSet: 'all',
            updatedAt: new Date().toISOString()
          };
          activeOwnerIdRef.current = 'local-guest';
          dispatch({
            type: 'RESET_FOR_OWNER',
            snapshot: cleanGuest.snapshot,
            preferences: guestPrefs,
            syncStatus: 'local-only',
            syncStatusMessage: ''
          });
          void localStore.resetLocalScheduleDataForOwner(
            cleanGuest.snapshot,
            guestPrefs,
            'local-guest',
            { broadcast: true }
          );
        } else {
          dispatch({
            type: 'SET_SYNC_STATE',
            syncStatus: 'local-only',
            syncStatusMessage: ''
          });
        }
        return;
      }

      // Case 2: Switched directly between two accounts (UserA -> UserB) -> purge UserA BEFORE syncing UserB
      if (prevOwnerId !== 'local-guest' && prevOwnerId !== nextOwnerId) {
        const curPrefs = getEffectivePreferences();
        const cleanNext = createCleanInitialScheduleState(nextOwnerId, member.displayName);
        const nextPrefs: UserPreferences = {
          ...curPrefs,
          userId: nextOwnerId,
          activeCalendarSet: 'all',
          updatedAt: new Date().toISOString()
        };
        activeOwnerIdRef.current = nextOwnerId;
        dispatch({
          type: 'RESET_FOR_OWNER',
          snapshot: cleanNext.snapshot,
          preferences: nextPrefs,
          syncStatus: 'syncing',
          syncStatusMessage: '正在同步雲端排程...'
        });
        dispatch({ type: 'SET_MEMBER', member });
        void localStore.resetLocalScheduleDataForOwner(
          cleanNext.snapshot,
          nextPrefs,
          nextOwnerId,
          { broadcast: true }
        );
        return;
      }

      // Case 3: Guest -> Member OR refreshing same member profile
      activeOwnerIdRef.current = nextOwnerId;
      dispatch({ type: 'SET_MEMBER', member });
    },
    [getEffectivePreferences]
  );

  const setCurrentMember = useCallback(
    (member: MemberProfile | null) => {
      handleMemberTransition(member);
    },
    [handleMemberTransition]
  );

  const setViewMode = useCallback((viewMode: ScheduleViewMode) => {
    dispatch({ type: 'SET_VIEW_MODE', viewMode });
  }, []);

  const setSelectedDate = useCallback((date: string) => {
    dispatch({ type: 'SET_SELECTED_DATE', date });
  }, []);

  const goToToday = useCallback(() => {
    dispatch({ type: 'SET_SELECTED_DATE', date: formatLocalDate(new Date(), 0) });
  }, []);

  const navigateDate = useCallback((deltaDays: number) => {
    const [y, m, d] = stateRef.current.selectedDate.split('-').map(Number);
    const base = new Date(y, (m || 1) - 1, d || 1);
    dispatch({ type: 'SET_SELECTED_DATE', date: formatLocalDate(base, deltaDays) });
  }, []);

  const navigateMonth = useCallback((deltaMonths: number) => {
    const [y, m, d] = stateRef.current.selectedDate.split('-').map(Number);
    const firstOfTarget = new Date(y, (m || 1) - 1 + deltaMonths, 1);
    const lastDayOfTarget = new Date(
      firstOfTarget.getFullYear(),
      firstOfTarget.getMonth() + 1,
      0
    ).getDate();
    const clamped = new Date(
      firstOfTarget.getFullYear(),
      firstOfTarget.getMonth(),
      Math.min(d || 1, lastDayOfTarget)
    );
    dispatch({ type: 'SET_SELECTED_DATE', date: formatLocalDate(clamped, 0) });
  }, []);

  const selectEvent = useCallback((eventId: string | null, instanceDate?: string | null) => {
    dispatch({ type: 'SELECT_EVENT', eventId, instanceDate });
  }, []);

  const setSearchQuery = useCallback((query: string) => {
    dispatch({ type: 'SET_SEARCH_QUERY', query });
  }, []);

  const setSidebarOpen = useCallback((open: boolean) => {
    dispatch({ type: 'SET_SIDEBAR_OPEN', open });
  }, []);

  const setInboxDrawerOpen = useCallback((open: boolean) => {
    dispatch({ type: 'SET_INBOX_DRAWER_OPEN', open });
  }, []);

  const setSettingsTab = useCallback((tab: SettingsModalTab) => {
    dispatch({ type: 'SET_SETTINGS_TAB', tab });
  }, []);

  const openSettingsModal = useCallback((tab: SettingsModalTab = 'appearance') => {
    dispatch({
      type: 'OPEN_MODAL',
      modal: 'appearance',
      settingsTab: tab
    });
  }, []);

  const openModal = useCallback(
    (
      modal: ActiveModalType,
      ctx?: {
        settingsTab?: SettingsModalTab;
        focusTargetEventId?: string | null;
        focusTargetTaskId?: string | null;
      }
    ) => {
      dispatch({
        type: 'OPEN_MODAL',
        modal,
        settingsTab: ctx?.settingsTab,
        focusTargetEventId: ctx?.focusTargetEventId,
        focusTargetTaskId: ctx?.focusTargetTaskId
      });
    },
    []
  );

  const closeModal = useCallback(() => {
    dispatch({ type: 'CLOSE_MODAL' });
  }, []);

  // ==========================================================================
  // 7. Side Effects: Hydration, Theme DOM Sync, Auth/Realtime, Online, Multi-Tab
  // ==========================================================================

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const initialMember = stateRef.current.currentMember;
    const initialOwnerId = initialMember?.uid || 'local-guest';
    void localStore
      .loadInitialScheduleState(
        () => {
          const activeUid = stateRef.current.currentMember?.uid || 'local-guest';
          const curSnap = stateRef.current.present;
          if (
            curSnap.calendars.length > 0 &&
            curSnap.calendars.every((c) => c.ownerId === activeUid)
          ) {
            return {
              snapshot: curSnap,
              preferences: getEffectivePreferences()
            };
          }
          return createCleanInitialScheduleState(
            activeUid,
            stateRef.current.currentMember?.displayName
          );
        },
        {
          signal: controller.signal,
          ownerId: initialOwnerId,
          ownerDisplayName: initialMember?.displayName
        }
      )
      .then((res) => {
        if (cancelled || controller.signal.aborted) return;

        const currentUid = stateRef.current.currentMember?.uid || 'local-guest';
        const storedOwnerId = res.activeOwnerId || 'local-guest';

        // Cold-boot cross-account isolation: purge previous account's cached data immediately
        if (storedOwnerId !== 'local-guest' && storedOwnerId !== currentUid) {
          const cleanForCurrent = createCleanInitialScheduleState(
            currentUid,
            stateRef.current.currentMember?.displayName
          );
          const preservedPrefs: UserPreferences = {
            ...(res.preferences || createDefaultPreferences(currentUid)),
            userId: currentUid,
            activeCalendarSet: 'all',
            updatedAt: new Date().toISOString()
          };
          activeOwnerIdRef.current = currentUid;
          void localStore.resetLocalScheduleDataForOwner(
            cleanForCurrent.snapshot,
            preservedPrefs,
            currentUid,
            { broadcast: false }
          );
          dispatch({
            type: 'HYDRATE',
            snapshot: cleanForCurrent.snapshot,
            preferences: preservedPrefs,
            syncQueue: [],
            lastSyncedAt: null
          });
          if (transitionSeqRef.current === 0 && !prefsMutatedBeforeHydrateRef.current) {
            syncVisualThemeState(preservedPrefs);
          }
          return;
        }

        activeOwnerIdRef.current = currentUid;
        const effectiveSnapshot = mutatedBeforeHydrateRef.current
          ? stateRef.current.present
          : {
              ...res.snapshot,
              calendars: sortCalendarsForUser(res.snapshot.calendars, currentUid)
            };
        const hydratedPrefs = prefsMutatedBeforeHydrateRef.current
          ? getEffectivePreferences()
          : res.preferences || createDefaultPreferences(currentUid);
        dispatch({
          type: 'HYDRATE',
          snapshot: effectiveSnapshot,
          preferences: hydratedPrefs,
          syncQueue: res.syncQueue,
          lastSyncedAt: res.lastSyncedAt
        });
        // Preserve user's immediate pre-hydration theme toggle if they already interacted
        if (transitionSeqRef.current === 0 && !prefsMutatedBeforeHydrateRef.current) {
          syncVisualThemeState(hydratedPrefs);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [getEffectivePreferences, syncVisualThemeState]);

  // Theme & Color Mode DOM Synchronization + Fallback Cross-Dissolve (when View Transitions API is unavailable)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const html = document.documentElement;
    const nextTheme = visualTheme.designTheme || 'sky-glass';
    const nextMode = visualTheme.resolvedColorMode;

    const prev = prevVisualRef.current;
    if (!prev.initialized) {
      prevVisualRef.current = {
        initialized: true,
        designTheme: nextTheme,
        resolvedColorMode: nextMode
      };
      html.setAttribute('data-design-theme', nextTheme);
      html.classList.toggle('dark', nextMode === 'dark');
      applyThemeMetaSync(nextMode, nextTheme);
      writeThemeBootCache(nextTheme, visualTheme.colorMode, nextMode);
      void syncNativeStatusBar(nextMode, nextTheme);
      return;
    }

    const colorModeChanged = prev.resolvedColorMode !== nextMode;
    const themeChanged = prev.designTheme !== nextTheme;

    // Already handled atomically inside native GPU View Transition
    if (!colorModeChanged && !themeChanged) {
      return;
    }

    prevVisualRef.current = {
      initialized: true,
      designTheme: nextTheme,
      resolvedColorMode: nextMode
    };

    writeThemeBootCache(nextTheme, visualTheme.colorMode, nextMode);

    if (themeTransitionTimerRef.current) {
      clearTimeout(themeTransitionTimerRef.current);
      themeTransitionTimerRef.current = null;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      html.classList.remove('theme-transitioning', 'color-mode-transitioning');
      setThemeTransition(null);
      html.setAttribute('data-design-theme', nextTheme);
      html.classList.toggle('dark', nextMode === 'dark');
      applyThemeMetaSync(nextMode, nextTheme);
      void syncNativeStatusBar(nextMode, nextTheme);
      return;
    }

    const kind: 'color-mode' | 'theme' = colorModeChanged ? 'color-mode' : 'theme';
    const isMobileViewport =
      !isTestRuntime() && typeof window !== 'undefined' && window.innerWidth < 768;
    const durationMs = colorModeChanged
      ? isMobileViewport
        ? MOBILE_COLOR_MODE_TRANSITION_MS
        : COLOR_MODE_TRANSITION_MS
      : isMobileViewport
        ? MOBILE_THEME_TRANSITION_MS
        : THEME_TRANSITION_MS;

    html.classList.remove('theme-transitioning', 'color-mode-transitioning');
    html.classList.add(colorModeChanged ? 'color-mode-transitioning' : 'theme-transitioning');

    transitionSeqRef.current += 1;
    setThemeTransition({
      key: transitionSeqRef.current,
      kind,
      targetMode: nextMode
    });

    themeTransitionTimerRef.current = setTimeout(() => {
      html.classList.remove('theme-transitioning', 'color-mode-transitioning');
      setThemeTransition(null);
      themeTransitionTimerRef.current = null;
    }, durationMs + 50);

    html.setAttribute('data-design-theme', nextTheme);
    html.classList.toggle('dark', nextMode === 'dark');
    applyThemeMetaSync(nextMode, nextTheme);
    void syncNativeStatusBar(nextMode, nextTheme);
  }, [visualTheme.designTheme, visualTheme.colorMode, visualTheme.resolvedColorMode, writeThemeBootCache]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const wrapMode = state.preferences.autoWrapTitles === false ? 'nowrap' : 'wrap';
    document.documentElement.setAttribute('data-title-wrap', wrapMode);
  }, [state.preferences.autoWrapTitles]);

  useEffect(() => {
    return () => {
      if (themeTransitionTimerRef.current) {
        clearTimeout(themeTransitionTimerRef.current);
      }
      if (deferredPersistTimerRef.current) {
        clearTimeout(deferredPersistTimerRef.current);
      }
      try {
        activeViewTransitionRef.current?.skipTransition?.();
      } catch {
        // Ignore
      }
      if (typeof document !== 'undefined') {
        document.documentElement.classList.remove(
          'theme-transitioning',
          'color-mode-transitioning',
          'vt-active'
        );
        delete document.documentElement.dataset.vtKind;
      }
    };
  }, []);

  // Listen to OS prefers-color-scheme when colorMode === 'system'
  useEffect(() => {
    if (visualTheme.colorMode !== 'system' || typeof window === 'undefined') return;
    try {
      const mql = window.matchMedia?.('(prefers-color-scheme: dark)');
      if (!mql) return;
      const syncFromOs = (isDark: boolean) => {
        const nextMode: 'light' | 'dark' = isDark ? 'dark' : 'light';
        if (visualThemeRef.current.resolvedColorMode === nextMode) return;
        const nextVisual: VisualThemeContextValue = {
          ...visualThemeRef.current,
          resolvedColorMode: nextMode
        };
        visualThemeRef.current = nextVisual;
        setVisualTheme(nextVisual);
      };
      syncFromOs(mql.matches);
      const onChange = (e: MediaQueryListEvent) => syncFromOs(e.matches);
      mql.addEventListener?.('change', onChange);
      return () => mql.removeEventListener?.('change', onChange);
    } catch {
      return undefined;
    }
  }, [visualTheme.colorMode]);

  // Auth listener (routes through handleMemberTransition for full sign-out & account-switch isolation)
  useEffect(() => {
    return initAuthListener((member) => {
      handleMemberTransition(member);
    });
  }, [handleMemberTransition]);

  // Cloud merge & Realtime subscription when authenticated & hydrated
  useEffect(() => {
    const uid = state.currentMember?.uid;
    if (!state.hydrated || !uid || !isValidUuid(uid)) return;

    void triggerCloudSync();

    const scheduleSharedRefresh = () => {
      if (realtimeRefreshTimerRef.current) {
        clearTimeout(realtimeRefreshTimerRef.current);
      }
      realtimeRefreshTimerRef.current = setTimeout(() => {
        realtimeRefreshTimerRef.current = null;
        void refreshSharedCalendars();
      }, 300);
    };

    const unsubRealtime = subscribeScheduleRealtime(uid, {
      onEventUpsert: (evt) => {
        dispatch({ type: 'REMOTE_EVENT_UPSERT', event: evt });
      },
      onEventDelete: (eventId) => {
        dispatch({ type: 'REMOTE_EVENT_DELETE', eventId });
      },
      onCommentUpsert: (comment) => {
        dispatch({ type: 'REMOTE_COMMENT_UPSERT', comment });
      },
      onCommentDelete: (commentId) => {
        dispatch({ type: 'REMOTE_COMMENT_DELETE', commentId });
      },
      onCalendarChange: scheduleSharedRefresh,
      onMemberChange: scheduleSharedRefresh
    });

    return () => {
      if (realtimeRefreshTimerRef.current) {
        clearTimeout(realtimeRefreshTimerRef.current);
        realtimeRefreshTimerRef.current = null;
      }
      unsubRealtime();
    };
  }, [state.hydrated, state.currentMember?.uid, triggerCloudSync, refreshSharedCalendars]);

  // Online / Offline Recovery
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      const member = stateRef.current.currentMember;
      if (member && isValidUuid(member.uid)) {
        void flushSyncQueue(member.uid, stateRef.current.syncQueue).then((res) => {
          void localStore.saveSyncQueue(res.remainingQueue);
          dispatch({
            type: 'SET_SYNC_STATE',
            syncStatus: res.status,
            syncStatusMessage: res.status === 'synced' ? '網路已恢復，排程同步完成' : '部分項目待重試',
            syncQueue: res.remainingQueue,
            ...(res.status === 'synced' ? { lastSyncedAt: new Date().toISOString() } : {})
          });
        });
      }
    };
    const onOffline = () => {
      dispatch({
        type: 'SET_SYNC_STATE',
        syncStatus: 'offline-queued',
        syncStatusMessage: '目前處於離線模式，變更將暫存本機'
      });
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Multi-tab / Electron #/tray BroadcastChannel Sync
  useEffect(() => {
    return localStore.subscribeLocalBroadcast(() => {
      void localStore.loadFullLocalState().then((res) => {
        if (!res) return;
        dispatch({
          type: 'REPLACE_SNAPSHOT_SILENT',
          snapshot: res.snapshot,
          preferences: res.preferences ?? undefined
        });
        if (res.preferences) {
          syncVisualThemeState(res.preferences);
        }
      });
    });
  }, [syncVisualThemeState]);

  useEffect(() => {
    return () => clearToastTimers();
  }, [clearToastTimers]);

  const value = useMemo<ScheduleStoreContextValue>(
    () => ({
      state,
      hydrated: state.hydrated,
      currentMember: state.currentMember,
      syncStatus: state.syncStatus,
      syncStatusMessage: state.syncStatusMessage,
      lastSyncedAt: state.lastSyncedAt,
      calendars: state.present.calendars,
      events: state.present.events,
      tasks: state.present.tasks,
      comments: state.present.comments,
      focusSessions: state.present.focusSessions,
      preferences: state.preferences,
      resolvedColorMode: state.resolvedColorMode,
      viewMode: state.viewMode,
      selectedDate: state.selectedDate,
      selectedEventId: state.selectedEventId,
      selectedInstanceDate: state.selectedInstanceDate,
      searchQuery: state.searchQuery,
      sidebarOpen: state.sidebarOpen,
      inboxDrawerOpen: state.inboxDrawerOpen,
      activeModal: state.activeModal,
      settingsTab: state.settingsTab,
      focusTargetEventId: state.focusTargetEventId,
      focusTargetTaskId: state.focusTargetTaskId,
      toast: state.toast,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      historyDepth: state.past.length,
      createEvent,
      updateEvent,
      moveOrResizeEvent,
      deleteEvent,
      replaceEventsAtomic,
      toggleEventSubtask,
      completeEventEarly,
      toggleEventComplete,
      applySmartProposals,
      createTask,
      updateTask,
      toggleTaskComplete,
      deleteTask,
      scheduleTaskToTimeBlock,
      createCalendar,
      createSharedCalendar,
      updateCalendar,
      deleteCalendar,
      toggleCalendarVisibility,
      setActiveCalendarSet,
      joinSharedCalendar,
      rotateCalendarInviteCode,
      refreshSharedCalendars,
      leaveSharedCalendar,
      deleteSharedCalendar,
      updateCalendarMemberRole,
      removeCalendarMember,
      getCurrentUserRoleForCalendar,
      getDefaultWritableCalendar,
      addEventComment,
      updateEventComment,
      deleteEventComment,
      recordFocusSession,
      updatePreferences,
      undo,
      redo,
      setCurrentMember,
      triggerCloudSync,
      setViewMode,
      setSelectedDate,
      goToToday,
      navigateDate,
      navigateMonth,
      selectEvent,
      setSearchQuery,
      setSidebarOpen,
      setInboxDrawerOpen,
      setSettingsTab,
      openSettingsModal,
      openModal,
      closeModal,
      showToast,
      dismissToast
    }),
    [
      state,
      createEvent,
      updateEvent,
      moveOrResizeEvent,
      deleteEvent,
      replaceEventsAtomic,
      toggleEventSubtask,
      completeEventEarly,
      toggleEventComplete,
      applySmartProposals,
      createTask,
      updateTask,
      toggleTaskComplete,
      deleteTask,
      scheduleTaskToTimeBlock,
      createCalendar,
      createSharedCalendar,
      updateCalendar,
      deleteCalendar,
      toggleCalendarVisibility,
      setActiveCalendarSet,
      joinSharedCalendar,
      rotateCalendarInviteCode,
      refreshSharedCalendars,
      leaveSharedCalendar,
      deleteSharedCalendar,
      updateCalendarMemberRole,
      removeCalendarMember,
      getCurrentUserRoleForCalendar,
      getDefaultWritableCalendar,
      addEventComment,
      updateEventComment,
      deleteEventComment,
      recordFocusSession,
      updatePreferences,
      undo,
      redo,
      setCurrentMember,
      triggerCloudSync,
      setViewMode,
      setSelectedDate,
      goToToday,
      navigateDate,
      navigateMonth,
      selectEvent,
      setSearchQuery,
      setSidebarOpen,
      setInboxDrawerOpen,
      setSettingsTab,
      openSettingsModal,
      openModal,
      closeModal,
      showToast,
      dismissToast
    ]
  );

  const toastContextValue = useMemo<ToastContextValue>(
    () => ({
      toast: toastState,
      dismissToast
    }),
    [toastState, dismissToast]
  );

  return (
    <ScheduleStoreContext.Provider value={value}>
      <VisualThemeContext.Provider value={visualTheme}>
        <ToastStateContext.Provider value={toastContextValue}>
          <ThemeTransitionContext.Provider value={themeTransition}>
            {children}
          </ThemeTransitionContext.Provider>
        </ToastStateContext.Provider>
      </VisualThemeContext.Provider>
    </ScheduleStoreContext.Provider>
  );
}

export function useScheduleStore(): ScheduleStoreContextValue {
  const ctx = useContext(ScheduleStoreContext);
  if (!ctx) {
    throw new Error('useScheduleStore must be used within a ScheduleProvider');
  }
  return ctx;
}

export function useVisualTheme(): VisualThemeContextValue {
  return useContext(VisualThemeContext);
}

export function useToastState(): ToastContextValue {
  return useContext(ToastStateContext);
}

export function useThemeTransition(): ThemeTransitionPayload | null {
  return useContext(ThemeTransitionContext);
}
